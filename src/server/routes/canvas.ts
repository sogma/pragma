// A canvas's flattened image, for its gallery tile and its export: drawn
// on the server and kept in the host's cache (canvasPicture.ts). A read of
// the canvas the user asked for, so a layer in a library located for reading
// is drawn too.
import { randomUUID } from "node:crypto";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type {
  CanvasDigestsResponse,
  CanvasEmbedRequestBody,
  CanvasEmbedResponse,
  CanvasFillRequestBody,
  CanvasFillResponse,
  CanvasFontsResponse,
  CanvasImagesResponse,
  CanvasLayersResponse,
  CanvasMergeLayersRequestBody,
  CanvasTextOutlinesRequestBody,
  CanvasTextOutlinesResponse,
  CanvasTileSources,
  RecentCanvasesResponse,
} from "../../protocol/api.ts";
import { canvasCopySize, isCanvasCopy } from "../../protocol/canvasCopies.ts";
import { canvasExportProblem, canvasExportQuery, readCanvasExport } from "../../protocol/canvasExports.ts";
import { EFFECT_LIMITS, mergeRange, STROKE_POSITIONS, TEXT_ALIGNS, TEXT_LIMITS } from "../../protocol/canvasFile.ts";
import { setupNeedOf } from "../../protocol/setupNeed.ts";
import { WEIGHT_LIMITS } from "../../protocol/textWeight.ts";
import { EXR_MEDIA_TYPE, isCanvasFile, THUMBNAIL_MAX_EDGE } from "../../protocol/types.ts";
import {
  MAX_IMPORT_BYTES,
  MAX_PAINTED_BYTES,
  stageCanvasEmbed,
  stageCanvasImage,
  stagePaintedImage,
} from "../canvasAssets.ts";
import { CanvasFillError, fillCanvas } from "../canvasFill.ts";
import { recentCanvases } from "../canvasListing.ts";
import {
  canvasCopy,
  canvasExport,
  canvasLayerExport,
  canvasLayerReads,
  canvasTextOutlines,
  findCanvas,
  layerFiles,
  matchesTileSources,
  pictureForMerge,
  pictureOfLayer,
  sourceDigests,
  UndrawableCanvas,
  withCanvasTile,
} from "../canvasPicture.ts";
import { bytesReader } from "../headerReader.ts";
import { imageMoves, rasterTypeOf, readImageDimensions } from "../imageHeader.ts";
import { imageProcessor } from "../imageProcessor.ts";
import { formatWithinRoot, resolveRootedPath } from "../rootedFiles.ts";
import { revisionOf } from "../spaceFiles.ts";
import { systemFonts } from "../systemFonts.ts";
import { type RouteContext, sendTextError } from "./shared.ts";

const canvasPathField = z
  .string()
  .min(1)
  .max(4096)
  .refine((path) => !path.includes("\0"));
const layerPath = z.array(z.number().int().nonnegative()).min(1).max(64);
const savedRevision = z.string().min(1).max(256);
const tileSources: z.ZodType<CanvasTileSources> = z.record(
  canvasPathField,
  z.object({ path: canvasPathField, version: savedRevision }),
);

// A noisy tile's alpha alone can take one byte per pixel. Bound both
// dimensions before decoding, since this WebP goes to every gallery.
const MAX_TILE_BYTES = THUMBNAIL_MAX_EDGE * THUMBNAIL_MAX_EDGE * 4;

async function tileSize(data: Buffer) {
  const mediaType = rasterTypeOf(data);
  if (mediaType !== "image/webp") return;
  const read = bytesReader(data);
  if (await imageMoves(read)) return;
  const { width, height } = await readImageDimensions(read);
  if (width < 1 || height < 1 || width > THUMBNAIL_MAX_EDGE || height > THUMBNAIL_MAX_EDGE) return;
  return imageProcessor().inspectImage?.({ data, mediaType });
}

// A live layer bypasses the saved canvas parser. Its colors go directly
// into SVG attributes, and a preview must bound the work per request.
const color = z.string().regex(/^#[\da-f]{6}$/i);
const outlinesRequest: z.ZodType<CanvasTextOutlinesRequestBody> = z.object({
  path: canvasPathField,
  layer: z.object({
    text: z.string().max(4096),
    size: z.number().min(0.01).max(4000),
    lineHeight: z.number().positive().max(10),
    tracking: z.number().int().min(TEXT_LIMITS.tracking.min).max(TEXT_LIMITS.tracking.max).optional(),
    width: z.number().int().positive().max(16000).optional(),
    align: z.enum(TEXT_ALIGNS),
    color,
    font: z.string().trim().min(1).max(4096).optional(),
    fontFamily: z.string().trim().min(1).max(512).optional(),
    weight: z.number().int().min(WEIGHT_LIMITS.weight.min).max(WEIGHT_LIMITS.weight.max).optional(),
    thicken: z.number().min(WEIGHT_LIMITS.thicken.min).max(WEIGHT_LIMITS.thicken.max).optional(),
    stroke: z
      .object({
        width: z.number().int().positive().max(EFFECT_LIMITS.strokeWidth),
        position: z.enum(STROKE_POSITIONS),
        color,
        hidden: z.boolean().optional(),
      })
      .optional(),
  }),
});

const embedRequest: z.ZodType<CanvasEmbedRequestBody> = z.object({
  path: canvasPathField,
  revision: savedRevision,
  src: z.string().min(1).max(4096),
});

const mergeRequest: z.ZodType<CanvasMergeLayersRequestBody> = z.object({
  path: canvasPathField,
  revision: savedRevision,
  at: layerPath,
  count: z.number().int().min(2),
});

const place = z.number().min(-1e6).max(1e6);
const side = z.number().positive().max(1e6);
const box = { x: place, y: place, width: side, height: side };
const fillRequest: z.ZodType<CanvasFillRequestBody> = z.object({
  path: z.string().min(1).max(4096),
  revision: savedRevision,
  area: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("rectangle"), ...box }),
    z.object({ kind: z.literal("ellipse"), ...box }),
    z.object({
      kind: z.literal("polygon"),
      points: z
        .array(z.object({ x: place, y: place }))
        .min(3)
        .max(20_000),
    }),
    z.object({
      kind: z.literal("outlines"),
      outlines: z
        .array(
          z
            .array(place)
            .min(6)
            .refine(({ length }) => length % 2 === 0),
        )
        .min(1),
    }),
  ]),
  above: layerPath,
  prompt: z.string().trim().min(1).max(20_000),
  model: z.string().max(512).optional(),
  references: z.array(z.string().min(1).max(4096)).max(16).optional(),
});

// A picture's version, as a listing names one (canvasPicture.ts).
const PICTURE_VERSION = /^[0-9a-f]{32}$/;
// A layer's place: its index from the top, after those of the groups it is in.
const LAYER_PLACE = /^\d{1,6}(\.\d{1,6}){0,63}$/;

export function mountCanvasRoutes(app: Hono, { spaceRoot, canvasPictures, canvasCopies }: RouteContext): void {
  app.post(
    "/api/canvas/import",
    bodyLimit({ maxSize: MAX_IMPORT_BYTES, onError: (c) => c.text("Choose an image up to 64 MiB", 413) }),
    async (c) => {
      const { path, name, baseRevision } = c.req.query();
      if (!path || !name || !baseRevision) return c.text("Expected a canvas, revision and image name", 400);
      const target = resolveRootedPath(spaceRoot, path, "write");
      return c.json(await stageCanvasImage(target, name, baseRevision, Buffer.from(await c.req.arrayBuffer())));
    },
  );
  app.post(
    "/api/canvas/embed",
    bodyLimit({ maxSize: 32 * 1024, onError: (c) => c.text("Invalid canvas file", 413) }),
    async (c) => {
      const request = embedRequest.safeParse(await c.req.json().catch(() => undefined));
      if (!request.success) return c.text("Expected a canvas, its revision and a file it links", 400);
      const { path, revision, src } = request.data;
      const target = resolveRootedPath(spaceRoot, path, "write");
      return c.json<CanvasEmbedResponse>(await stageCanvasEmbed(spaceRoot, target, src, revision));
    },
  );
  app.post(
    "/api/canvas/merge",
    bodyLimit({ maxSize: 32 * 1024, onError: (c) => c.text("Invalid canvas merge", 413) }),
    async (c) => {
      const request = mergeRequest.safeParse(await c.req.json().catch(() => undefined));
      if (!request.success) return c.text("Invalid canvas merge", 400);
      const { path, revision, at, count } = request.data;
      const target = resolveRootedPath(spaceRoot, path, "write");
      if (!isCanvasFile(target.filePath)) return c.text("Not a canvas", 400);
      const found = await findCanvas(spaceRoot, formatWithinRoot(target, target.filePath), target.filePath);
      if (!found || found.canvas.readOnly) return c.text("Open an editable canvas to merge layers.", 422);
      if (revision !== revisionOf(found.canvas.html)) return c.text("The canvas changed. Try again.", 409);
      const layers = mergeRange(found.canvas.layers, at, count);
      if (typeof layers === "string") return c.text(layers, 422);
      try {
        const data = await pictureForMerge(found, layers);
        if (data.byteLength > MAX_IMPORT_BYTES) return c.text("The merged image exceeds 64 MiB.", 413);
        const name = `${randomUUID().replaceAll("-", "")}.png`;
        return c.json(await stageCanvasImage(target, name, revision, Buffer.from(data), "merge"));
      } catch (error) {
        if (error instanceof UndrawableCanvas) return c.text(error.message, 422);
        throw error;
      }
    },
  );
  // Holds a painted image until the save that names it in `canvasPixels`.
  app.post(
    "/api/canvas/pixels",
    bodyLimit({ maxSize: MAX_PAINTED_BYTES, onError: (c) => c.text("This painted image is too large", 413) }),
    async (c) => {
      const { path, name } = c.req.query();
      if (!path || !name) return c.text("Expected a canvas and an image name", 400);
      const target = resolveRootedPath(spaceRoot, path, "write");
      await stagePaintedImage(target, name, Buffer.from(await c.req.arrayBuffer()));
      return c.body(null, 204);
    },
  );

  // A masked edit of the canvas as it is saved, for a layer the editor then
  // adds. A caller that stops waiting ends the provider's work where it can.
  app.post(
    "/api/canvas/fill",
    bodyLimit({ maxSize: 2 * 1024 * 1024, onError: (c) => c.text("That selection has too many points.", 413) }),
    async (c) => {
      const request = fillRequest.safeParse(await c.req.json().catch(() => undefined));
      if (!request.success) return c.text("Invalid canvas fill", 400);
      if (!isCanvasFile(request.data.path)) return c.text("Not a canvas", 400);
      try {
        return c.json<CanvasFillResponse>(await fillCanvas(spaceRoot, request.data, c.req.raw.signal));
      } catch (error) {
        if (error instanceof CanvasFillError) return c.text(error.message, error.status);
        if (setupNeedOf(error)) return sendTextError(c, error);
        throw error;
      }
    },
  );
  // Where each layer path `src` lands, read from the canvas at `path`, the
  // canvas's own unsaved layers among them: what an open canvas asks again
  // when the space changes, so a replaced image draws anew. `digest` names
  // those drawn in 3D.
  app.get("/api/canvas/images", async (c) => {
    const target = c.req.query("path");
    if (!target) return c.text("Missing path query parameter", 400);
    const resolved = resolveRootedPath(spaceRoot, target, "read");
    if (!isCanvasFile(resolved.filePath)) return c.text("Not a canvas", 400);
    const extruded = c.req.queries("digest");
    return c.json<CanvasImagesResponse>(
      await layerFiles(spaceRoot, resolved, c.req.queries("src") ?? [], { extruded }),
    );
  });

  app.get("/api/canvas/digests", async (c) => {
    const target = c.req.query("path");
    if (!target) return c.text("Missing path query parameter", 400);
    const resolved = resolveRootedPath(spaceRoot, target, "read");
    if (!isCanvasFile(resolved.filePath)) return c.text("Not a canvas", 400);
    const digests = await sourceDigests(
      spaceRoot,
      formatWithinRoot(resolved, resolved.filePath),
      c.req.queries("src") ?? [],
    );
    return c.json<CanvasDigestsResponse>({ digests });
  });

  // The space's canvases edited last, for the Canvas app's list.
  app.get("/api/canvas/recent", async (c) =>
    c.json<RecentCanvasesResponse>({ canvases: await recentCanvases(spaceRoot, canvasCopies) }),
  );

  // The installed font families a text layer can be set in: those the
  // picture is drawn with, not the browser's, which may list others.
  app.get("/api/canvas/fonts", async (c) => c.json<CanvasFontsResponse>({ families: await systemFonts().families() }));

  app.all(
    "/api/canvas/text-outlines",
    bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.text("Text preview too large", 413) }),
    async (c) => {
      if (c.req.method !== "POST") return c.body(null, 405);
      const request = outlinesRequest.safeParse(await c.req.json().catch(() => undefined));
      if (!request.success) return c.text("Invalid canvas text setting", 400);
      const { path, layer } = request.data;
      const resolved = resolveRootedPath(spaceRoot, path, "read");
      if (!isCanvasFile(resolved.filePath)) return c.text("Not a canvas", 400);
      const canvasPath = formatWithinRoot(resolved, resolved.filePath);
      try {
        const outlines = await canvasTextOutlines(spaceRoot, canvasPath, layer);
        return c.json<CanvasTextOutlinesResponse>(outlines);
      } catch {
        return c.text("Unable to preview text outlines", 422);
      }
    },
  );

  // Include the files a wire would need so the run can ask for them together.
  app.get("/api/canvas/layers", async (c) => {
    const target = c.req.query("path");
    if (!target) return c.text("Missing path query parameter", 400);
    const resolved = resolveRootedPath(spaceRoot, target, "read");
    if (!isCanvasFile(resolved.filePath)) return c.text("Not a canvas", 400);
    const canvasPath = formatWithinRoot(resolved, resolved.filePath);
    const found = await findCanvas(spaceRoot, canvasPath, resolved.filePath);
    if (!found) return c.text("This file isn't a canvas", 422);
    return c.json<CanvasLayersResponse>({ layers: canvasLayerReads(spaceRoot, found, canvasPath) });
  });

  // Resolve against kept files. An older tile can show in any gallery, so
  // a capture of pending work must stay in its editor.
  app.put(
    "/api/canvas/tile",
    bodyLimit({ maxSize: 2 * MAX_TILE_BYTES, onError: (c) => c.text("Canvas tile too large", 413) }),
    async (c) => {
      const { path, revision } = c.req.query();
      if (!path || !revision) return c.text("Expected a canvas and revision", 400);
      const target = resolveRootedPath(spaceRoot, path, "read");
      const { rootDir, filePath } = target;
      if (!isCanvasFile(filePath)) return c.text("Not a canvas", 400);
      const form = await c.req.formData().catch(() => undefined);
      const tile = form?.get("tile");
      const sources = form?.get("sources");
      if (!(tile instanceof Blob) || typeof sources !== "string") return c.text("Expected a tile and its sources", 400);
      if (tile.size > MAX_TILE_BYTES) return c.text("Canvas tile too large", 413);
      let files: CanvasTileSources;
      try {
        files = tileSources.parse(JSON.parse(sources));
      } catch {
        return c.text("Invalid tile sources", 400);
      }
      const data = Buffer.from(await tile.arrayBuffer());
      const size = await tileSize(data).catch(() => undefined);
      if (!size) return c.text("Expected a WebP tile", 422);
      return withCanvasTile(filePath, async () => {
        const found = await findCanvas(spaceRoot, formatWithinRoot(target, filePath), filePath);
        if (!found || found.canvas.readOnly) return c.text("Expected a readable canvas", 422);
        if (revision !== revisionOf(found.canvas.html) || !matchesTileSources(found, files))
          return c.text("The canvas or its sources changed", 409);
        const { width, height } = found.canvas;
        const expected = canvasCopySize("tile", { width, height });
        if (size.width !== expected.width || size.height !== expected.height) return c.text("Wrong tile size", 422);
        const key = { root: rootDir, file: filePath, version: found.version };
        if (!(await canvasCopies.tile.facts(key))) await canvasCopies.tile.write(key, data, { width, height });
        return c.body(null, 204);
      });
    },
  );

  // The picture's ETag carries the version its folder listing names.
  // `copy` asks for a smaller one. With `held` it may only come from the
  // cache. A gallery can show an older version, but an opening canvas
  // asks for `current` so a changed layer rules the tile out too.
  //
  // `as`, `depth`, `quality` and `opaque` ask for the picture as an export offers
  // it. `layer`, a place such as `2.0`, asks for one layer alone: as an export,
  // which `trim` cuts to what shows, or with none of these as the editor reads
  // its colors.
  app.get("/api/canvas/picture", async (c) => {
    const target = c.req.query("path");
    if (!target) return c.text("Missing path query parameter", 400);
    const resolved = resolveRootedPath(spaceRoot, target, "read");
    if (!isCanvasFile(resolved.filePath)) return c.text("Not a canvas", 400);
    const copy = c.req.query("copy");
    if (copy !== undefined && !isCanvasCopy(copy)) return c.text("Not a copy of a canvas", 400);
    const asked = readCanvasExport(c.req.query());
    if (!asked) return c.text("A canvas can't be exported as that", 400);
    const plain = asked.type === "png" && asked.depth !== 16 && !asked.opaque;
    if (copy && !plain) return c.text("A copy has a type of its own", 400);
    const layer = c.req.query("layer");
    if (layer !== undefined && !LAYER_PLACE.test(layer)) return c.text("Not a layer's place", 400);
    if (layer !== undefined && copy) return c.text("A copy is of the whole canvas", 400);
    if (asked.trimmed && layer === undefined) return c.text("Only one layer's export is trimmed", 400);
    // What the editor shows or reads names nothing an export does.
    const exporting = c.req.query("as") !== undefined || !plain || asked.trimmed === true;
    const held = c.req.query("held");
    const guarded = {
      "cache-control": held === "current" ? "no-store" : "no-cache",
      "content-security-policy": "sandbox",
    };
    const revision = c.req.query("revision");
    const find = () => findCanvas(spaceRoot, formatWithinRoot(resolved, resolved.filePath), resolved.filePath);
    if (held !== undefined) {
      if (!copy) return c.text("Not a held copy", 400);
      const key = { root: resolved.rootDir, file: resolved.filePath };
      const miss = () => c.body(null, 204, guarded);
      let version = held;
      if (held === "current") {
        if (copy !== "tile" || !revision) return c.text("Expected a tile and a canvas revision", 400);
        const tile = await canvasCopies.tile.held(key);
        if (!tile) return miss();
        const found = await find().catch(() => undefined);
        if (!found || tile.version !== found.version || revision !== revisionOf(found.canvas.html)) return miss();
        version = found.version;
      } else if (!PICTURE_VERSION.test(held)) return c.text("Not a held copy", 400);
      const data = await canvasCopies[copy].read({ ...key, version });
      if (!data) return held === "current" ? miss() : c.text("That copy is gone", 404);
      return c.body(Buffer.from(data), 200, { ...guarded, "content-type": "image/webp" });
    }
    const found = await find();
    if (!found) return c.text("This file isn't a canvas", 422);
    if (revision !== undefined && revision !== revisionOf(found.canvas.html)) return c.text("The canvas changed.", 409);
    const problem = asked.trimmed ? undefined : canvasExportProblem(asked.type, found.canvas);
    if (problem) return c.text(problem, 422);
    const as = canvasExportQuery(asked);
    const alone = layer === undefined ? undefined : `layer-${layer}${exporting ? `-${as}` : ""}`;
    const variant = alone ?? copy ?? (plain ? undefined : as);
    const etag = variant ? `"${found.version}-${variant}"` : `"${found.version}"`;
    const headers = { ...guarded, etag };
    if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);
    try {
      if (copy) {
        const stores = { pictures: canvasPictures, copies: canvasCopies, find };
        const data = await canvasCopy(copy, found, resolved.rootDir, resolved.filePath, stores);
        return c.body(Buffer.from(data), 200, { ...headers, "content-type": "image/webp" });
      }
      const at = layer?.split(".").map(Number);
      const { rootDir, filePath } = resolved;
      const data = at
        ? await (exporting ? canvasLayerExport(asked, found, at) : pictureOfLayer(found, at))
        : await canvasExport(asked, found, rootDir, filePath, canvasPictures, { onScreen: !exporting });
      if (!data) return c.text("The canvas has no such layer", 404);
      if (typeof data === "string") return c.text(data, 422);
      const mediaType = asked.type === "exr" ? EXR_MEDIA_TYPE : `image/${asked.type}`;
      const bytes =
        data.buffer instanceof ArrayBuffer
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : Buffer.from(data);
      return c.body(bytes, 200, { ...headers, "content-type": mediaType });
    } catch (error) {
      if (error instanceof UndrawableCanvas) return c.text(error.message, 422);
      throw error;
    }
  });
}
