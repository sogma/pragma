// A canvas's flattened picture, for its gallery tile and its export: drawn
// on the server and kept in the host's cache (canvasPicture.ts). A read of
// the canvas the user asked for, so a layer in a library located for reading
// is drawn too.
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type {
  CanvasFontsResponse,
  CanvasImagesResponse,
  CanvasLayersResponse,
  CanvasTextOutlinesRequestBody,
  CanvasTextOutlinesResponse,
} from "../../protocol/api.ts";
import { EFFECT_LIMITS, STROKE_POSITIONS, TEXT_ALIGNS, TEXT_LIMITS } from "../../protocol/canvasFile.ts";
import { isCanvasFile } from "../../protocol/types.ts";
import { MAX_IMPORT_BYTES, stageCanvasImage } from "../canvasAssets.ts";
import {
  canvasLayerReads,
  canvasPicture,
  canvasTextOutlines,
  findCanvas,
  layerFiles,
  UndrawableCanvas,
} from "../canvasPicture.ts";
import { formatWithinRoot, resolveRootedPath } from "../rootedFiles.ts";
import { revisionOf } from "../spaceFiles.ts";
import { systemFonts } from "../systemFonts.ts";
import type { RouteContext } from "./shared.ts";

// A live layer bypasses the saved canvas parser. Its colors go directly
// into SVG attributes, and a preview must bound the work per request.
const color = z.string().regex(/^#[\da-f]{6}$/i);
const outlinesRequest: z.ZodType<CanvasTextOutlinesRequestBody> = z.object({
  path: z
    .string()
    .min(1)
    .max(4096)
    .refine((path) => !path.includes("\0")),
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

export function mountCanvasRoutes(app: Hono, { spaceRoot, canvasPictures }: RouteContext): void {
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
  // Where each layer path `src` lands, read from the canvas at `path`, the
  // canvas's own unsaved layers among them: what an open canvas asks again
  // when the space changes, so a replaced image draws anew.
  app.get("/api/canvas/images", (c) => {
    const target = c.req.query("path");
    if (!target) return c.text("Missing path query parameter", 400);
    const resolved = resolveRootedPath(spaceRoot, target, "read");
    if (!isCanvasFile(resolved.filePath)) return c.text("Not a canvas", 400);
    const canvasPath = formatWithinRoot(resolved, resolved.filePath);
    return c.json<CanvasImagesResponse>(layerFiles(spaceRoot, canvasPath, c.req.queries("src") ?? []));
  });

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

  // The images the canvas at `path` draws now, each with its scope, which a
  // grant names: what a run asks for before it reads the canvas's picture.
  app.get("/api/canvas/layers", async (c) => {
    const target = c.req.query("path");
    if (!target) return c.text("Missing path query parameter", 400);
    const resolved = resolveRootedPath(spaceRoot, target, "read");
    if (!isCanvasFile(resolved.filePath)) return c.text("Not a canvas", 400);
    const found = await findCanvas(spaceRoot, formatWithinRoot(resolved, resolved.filePath), resolved.filePath);
    if (!found) return c.text("This file isn't a canvas", 422);
    return c.json<CanvasLayersResponse>({ layers: canvasLayerReads(spaceRoot, found) });
  });

  // Answers the picture of the canvas and its images as they are now; its
  // ETag is the picture's version, which the canvas's folder listing names.
  app.get("/api/canvas/picture", async (c) => {
    const target = c.req.query("path");
    if (!target) return c.text("Missing path query parameter", 400);
    const resolved = resolveRootedPath(spaceRoot, target, "read");
    if (!isCanvasFile(resolved.filePath)) return c.text("Not a canvas", 400);
    const found = await findCanvas(spaceRoot, formatWithinRoot(resolved, resolved.filePath), resolved.filePath);
    if (!found) return c.text("This file isn't a canvas", 422);
    const revision = c.req.query("revision");
    if (revision !== undefined && revision !== revisionOf(found.canvas.html)) return c.text("The canvas changed.", 409);
    const etag = `"${found.version}"`;
    const headers = { etag, "cache-control": "no-cache", "content-security-policy": "sandbox" };
    if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);
    try {
      const data = await canvasPicture(found, resolved.rootDir, resolved.filePath, canvasPictures);
      return c.body(Buffer.from(data), 200, { ...headers, "content-type": "image/png" });
    } catch (error) {
      if (error instanceof UndrawableCanvas) return c.text(error.message, 422);
      throw error;
    }
  });
}
