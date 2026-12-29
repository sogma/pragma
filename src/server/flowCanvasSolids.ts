// The editor can draw a replacement's solid, but only the server can
// resolve its inputs and place the result in the canvas.
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  type FlowCanvasPictureResponse,
  type FlowCanvasSolid,
  type FlowReadResult,
  type FlowSolidPicture,
  MAX_FLOW_SOLID_DATA,
} from "../protocol/api.ts";
import {
  type CanvasAssets,
  canvasSizeProblem,
  type LayerReplacement,
  MAX_CANVAS_PIXELS,
  RefusedReplacement,
  type SolidPicture,
  UndrawableCanvas,
} from "../protocol/canvasCompile.ts";
import { type ExtrudedLayer, extrusionLook, shownExtrusion, snapshotPixels } from "../protocol/canvasExtrusion.ts";
import { drawnImages, imageDrawing, isImageLayer } from "../protocol/canvasFile.ts";
import { noSolidRenderer } from "../protocol/loadCanvasNode.ts";
import { type FoundCanvas, outlinesForFace } from "./canvasPicture.ts";
import { rasterTypeOf } from "./imageHeader.ts";
import { imageProcessor } from "./imageProcessor.ts";

type Size = FlowCanvasSolid["flat"];
export type PrepareSolids = (found: FoundCanvas) => Promise<CanvasAssets["solid"]>;

// Only the binding survives between the calls. No canvas, glyphs, pixels
// or grants are held by a request abandoned by a refresh.
const LIFETIME = 60_000;
const MAX_REQUESTS = 128;

const pictureSchema = z.object({
  id: z.string(),
  box: z.object({ left: z.int(), top: z.int(), width: z.int().positive(), height: z.int().positive() }),
  data: z.string().min(1).max(MAX_FLOW_SOLID_DATA),
});
const replySchema = z.object({ request: z.string(), pictures: z.array(pictureSchema) });

function checkedSize({ width, height }: Size, name: string): Size {
  if (!(width > 0 && height > 0 && width * height <= MAX_CANVAS_PIXELS))
    throw new RefusedReplacement(`The 3D picture for "${name}" is too large`);
  return { width, height };
}

async function prepare(found: FoundCanvas, layer: ExtrudedLayer, id: string, replacement: LayerReplacement) {
  const { name } = layer;
  const look = extrusionLook(layer, found.canvas.light);
  if (layer.kind === "text" && "text" in replacement) {
    const face = found.texts.find((each) => each.layer === layer);
    if (!face || (layer.font && !face.font) || (!layer.font && layer.fontFamily && !face.installed))
      throw new RefusedReplacement(`The font for "${name}" is missing`);
    const outlines = await outlinesForFace(face, { ...layer, text: replacement.text, stroke: undefined }).catch(() => {
      throw new RefusedReplacement(`Couldn't draw the letters of "${name}" in 3D`);
    });
    if (!outlines) return;
    const flat = checkedSize({ width: outlines.boxWidth, height: outlines.boxHeight }, name);
    const key = createHash("sha256")
      .update(JSON.stringify([flat, layer.size, outlines.svg]))
      .digest("hex");
    return { solid: { id, name, key, look, flat, size: layer.size, outlines }, native: undefined };
  }
  if (isImageLayer(layer) && "picture" in replacement) {
    const { picture } = replacement;
    const { mediaType, data } = picture;
    if (4 * Math.ceil(data.byteLength / 3) > MAX_FLOW_SOLID_DATA)
      throw new RefusedReplacement(`Too much data to draw "${name}" in 3D`);
    const size = await imageProcessor()
      .inspectImage?.(picture)
      .catch(() => undefined);
    if (!size) throw new RefusedReplacement(`Couldn't read the image for "${name}" in 3D`);
    const native = checkedSize(size, name);
    const placed = imageDrawing({ ...layer, ...native }, found.canvas);
    const flat = checkedSize({ width: placed.width ?? native.width, height: placed.height ?? native.height }, name);
    const key = createHash("sha256").update(mediaType).update(data).digest("hex");
    const image = { mediaType, data: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64") };
    const vector = mediaType === "image/svg+xml" ? native : undefined;
    return { solid: { id, name, key, look, flat, image, vector }, native };
  }
  throw new RefusedReplacement(`Wrong replacement for "${name}"`);
}

async function checkedPicture(solid: FlowCanvasSolid, drawn: FlowSolidPicture): Promise<SolidPicture> {
  const { name, flat } = solid;
  const { box } = drawn;
  const { width, height, left, top } = box;
  checkedSize(box, name);
  if (
    width + 2 * left !== Math.max(1, Math.round(flat.width)) ||
    height + 2 * top !== Math.max(1, Math.round(flat.height))
  )
    throw new RefusedReplacement(`The 3D picture of "${name}" has the wrong bounds`);
  const data = Buffer.from(drawn.data, "base64");
  const picture = { mediaType: "image/png" as const, data };
  const pixels = snapshotPixels(box);
  if (
    rasterTypeOf(data) === "image/png" &&
    data.length >= 24 &&
    data.readUInt32BE(16) === pixels.width &&
    data.readUInt32BE(20) === pixels.height
  ) {
    const size = await imageProcessor()
      .inspectImage?.(picture)
      .catch(() => undefined);
    if (size?.width === pixels.width && size.height === pixels.height) return { picture, box };
  }
  throw new RefusedReplacement(`Invalid 3D picture for "${name}"`);
}

type Drawing = (version: string, solids: FlowCanvasSolid[]) => FlowSolidPicture[];

export async function flowSolids(found: FoundCanvas, draw?: Drawing): Promise<CanvasAssets["solid"]> {
  const problem = canvasSizeProblem(found.canvas);
  if (problem) throw new UndrawableCanvas(problem);
  const pictures = new Map<string, SolidPicture | null>();
  const native = new Map<string, Size | undefined>();
  const solids: FlowCanvasSolid[] = [];
  let bytes = 0;
  for (const layer of drawnImages(found.canvas.layers)) {
    const { id } = layer;
    const replacement = found.replaced.get(layer);
    if (!id || !replacement || !shownExtrusion(layer)) continue;
    if ("text" in replacement && !replacement.text.trim()) {
      pictures.set(id, null);
      continue;
    }
    if (!draw) throw new RefusedReplacement(noSolidRenderer(layer.name));
    const next = await prepare(found, layer as ExtrudedLayer, id, replacement);
    if (!next) {
      pictures.set(id, null);
      continue;
    }
    const { solid } = next;
    bytes += solid.outlines ? Buffer.byteLength(solid.outlines.svg) : solid.image.data.length;
    if (bytes > MAX_FLOW_SOLID_DATA) throw new RefusedReplacement(`Too much data to draw "${layer.name}" in 3D`);
    native.set(id, next.native);
    solids.push(solid);
  }
  const results = draw?.(found.version, solids) ?? [];
  if (!solids.length && !pictures.size) return;
  const byId = new Map(results.map((picture) => [picture.id, picture]));
  if (results.length !== solids.length || byId.size !== results.length)
    throw new RefusedReplacement("Expected one picture per 3D layer");
  let encoded = 0;
  for (const solid of solids) {
    const result = byId.get(solid.id);
    if (!result) throw new RefusedReplacement(`Missing 3D picture for "${solid.name}"`);
    encoded += result.data.length;
    if (encoded > MAX_FLOW_SOLID_DATA) throw new RefusedReplacement(`Too much picture data for "${solid.name}"`);
    pictures.set(solid.id, { ...(await checkedPicture(solid, result)), native: native.get(solid.id) });
  }
  return async (layer) => {
    const picture = layer.id ? pictures.get(layer.id) : undefined;
    if (picture === undefined) throw new RefusedReplacement(`Missing 3D picture for "${layer.name}"`);
    return picture;
  };
}

// The first pass stops before compositing. The second goes through the
// same permission checks, even when the file versions still match.
class NeedDrawings extends Error {
  readonly response: Extract<FlowCanvasPictureResponse, { kind: "solids" }>;
  constructor(response: NeedDrawings["response"]) {
    super("The editor needs to draw these layers");
    this.response = response;
  }
}

export function createFlowSolidRequests() {
  const pending = new Map<string, { key: string; expires: number }>();
  return async (
    identity: readonly unknown[],
    reply: unknown,
    read: (prepare: PrepareSolids) => Promise<FlowReadResult>,
  ): Promise<FlowCanvasPictureResponse> => {
    const response = reply === undefined ? undefined : replySchema.safeParse(reply).data;
    if (reply !== undefined && !response) throw new RefusedReplacement("Invalid reply for 3D layers");
    const held = response && pending.get(response.request);
    if (response) pending.delete(response.request);
    const changed = () => new RefusedReplacement("The 3D request expired or its inputs changed. Refresh the Flow.");
    if (response && (!held || held.expires <= Date.now())) throw changed();
    function draw(version: string, solids: FlowCanvasSolid[]): FlowSolidPicture[] {
      if (!solids.length && !response) return [];
      const key = createHash("sha256")
        .update(JSON.stringify([identity, version, solids.map(({ id, key }) => [id, key])]))
        .digest("hex");
      if (response) {
        if (held?.key !== key || held.expires <= Date.now()) throw changed();
        return response.pictures;
      }
      const request = randomUUID();
      const now = Date.now();
      for (const [id, item] of pending) {
        if (item.expires > now && pending.size < MAX_REQUESTS) break;
        pending.delete(id);
      }
      pending.set(request, { key, expires: now + LIFETIME });
      throw new NeedDrawings({ kind: "solids", request, solids });
    }
    try {
      return await read((found) => flowSolids(found, draw));
    } catch (error) {
      if (error instanceof NeedDrawings) return error.response;
      throw error;
    }
  };
}
