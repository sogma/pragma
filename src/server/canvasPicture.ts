// A canvas's flattened picture (docs/protocol.md's "Canvases"), drawn on the
// server from the file and the images its layers link, and kept in the
// host's cache, never beside the canvas. Its version digests the canvas's
// text and each image's version, so a layer a Flow regenerates makes it stale
// though the canvas file never changed.
import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, readSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { CanvasLayerImage, CanvasLayerRead } from "../protocol/api.ts";
import {
  type CanvasImageLayer,
  type CanvasLayer,
  drawnImages,
  everyLayer,
  isIsolated,
  layerAddress,
  type ParsedCanvas,
  parseCanvasFile,
} from "../protocol/canvasFile.ts";
import { formatDeclaredPath, formatRootedPath, parseRootedPath } from "../protocol/rootedPath.ts";
import { scopeOf } from "../protocol/scopes.ts";
import { readSvgRoot, type SvgSize, svgOwnSize } from "../protocol/svgSize.ts";
import { type ImageMediaType, imageMediaTypeForPath } from "../protocol/types.ts";
import type { CanvasPictureStore } from "./canvasPictureStore.ts";
import { imageProcessor, type StackLayer } from "./imageProcessor.ts";
import { resolveHeldPath } from "./rootedFiles.ts";
import { readSpaceFile } from "./spaceFiles.ts";
import { fileVersion } from "./thumbnailStore.ts";
import { rootScopesOnDisk } from "./tree.ts";

/** An image layer with the image its path lands on now; none where
 * it names nothing that is there, which draws as nothing. `drawn` is false
 * for one hidden, or in a hidden group, which the picture leaves out too. */
export interface FoundLayer {
  layer: CanvasImageLayer;
  image?: FoundImage;
  drawn: boolean;
}

/** A layer's image: its rooted path, its file and that file's version, and
 * for a vector image its own size. */
export interface FoundImage {
  path: string;
  filePath: string;
  mediaType: ImageMediaType;
  version: string;
  size?: SvgSize;
}

/** A found image as a canvas's editor is told of it. */
export function layerImage(image: FoundImage): CanvasLayerImage {
  return { path: image.path, version: image.version, ...(image.size ? { size: image.size } : {}) };
}

export interface FoundCanvas {
  canvas: ParsedCanvas;
  /** Every image layer, in groups too, top first. */
  layers: FoundLayer[];
  /** The flattened picture's version. */
  version: string;
}

/** A canvas that can't be drawn at all, saying why. */
export class UndrawableCanvas extends Error {
  readonly detail: string;
  constructor(detail: string) {
    super(`This canvas can't be drawn: ${detail}`);
    this.name = "UndrawableCanvas";
    this.detail = detail;
  }
}

// What an image library decodes by default before calling a picture too
// large: a canvas past it, or a layer sized past it, is refused rather than
// drawn.
const MAX_PIXELS = 0x3fff * 0x3fff;

/** The canvas at the rooted path `canvasPath`, stored at `absolute`, as it is
 * now, each layer's image found; undefined for a file that isn't a canvas.
 * Throws when it can't be read. */
export async function findCanvas(
  spaceRoot: string,
  canvasPath: string,
  absolute: string,
): Promise<FoundCanvas | undefined> {
  const text = await readFile(absolute, "utf8");
  const canvas = parseCanvasFile(text);
  if (!canvas) return undefined;
  const drawn = new Set(drawnImages(canvas.layers));
  const layers = everyLayer(canvas.layers).flatMap((layer) =>
    layer.kind === "group"
      ? []
      : [{ layer, image: findImage(spaceRoot, layer.src, canvasPath), drawn: drawn.has(layer) }],
  );
  const digest = createHash("sha256").update(text);
  for (const { image } of layers) digest.update(image ? `\0${image.filePath}\0${image.version}` : "\0-");
  return { canvas, layers, version: digest.digest("hex").slice(0, 32) };
}

/** Each layer the found canvas's picture draws, top first: its image's
 * address, and that of the scope it sits in, which a grant names. */
export function canvasLayerReads(spaceRoot: string, found: FoundCanvas): CanvasLayerRead[] {
  return drawnLayers(found).map(({ layer, image }) => {
    const rooted = parseRootedPath(image.path);
    const scope = { root: rooted.root, path: scopeOf(rootScopesOnDisk(spaceRoot, image.path), rooted.path) };
    return { name: layer.name, path: formatDeclaredPath(rooted), scope: formatDeclaredPath(scope) };
  });
}

/** The space canvas at `canvasPath` as a reader is shown it: its flattened
 * picture, drawn once `allow` passes each layer that draws an image, which it
 * refuses by throwing, and the images drawn. The space read comes first, so a
 * private canvas is refused as a private note is. Undefined for a file this
 * version can't read as a canvas. */
export async function drawCanvasFor(
  spaceRoot: string,
  canvasPath: string,
  allow: (layer: CanvasLayerRead) => void | Promise<void>,
  store: CanvasPictureStore,
): Promise<{ data: Uint8Array; images: string[] } | undefined> {
  const { filePath, rootDir } = resolveHeldPath(spaceRoot, canvasPath, "read");
  await readSpaceFile(spaceRoot, canvasPath);
  const found = await findCanvas(spaceRoot, canvasPath, filePath);
  if (!found) return undefined;
  for (const layer of canvasLayerReads(spaceRoot, found)) await allow(layer);
  const data = await canvasPicture(found, rootDir, filePath, store);
  return { data, images: pictureImages(found) };
}

/** The rooted paths of the images the found canvas's picture draws, top
 * first. */
export function pictureImages(found: FoundCanvas): string[] {
  return drawnLayers(found).map(({ image }) => image.path);
}

// The layers the picture holds: each drawn one whose image is there. A hidden
// layer's image never reaches it, so a read of the picture never needs it.
function drawnLayers(found: FoundCanvas): (FoundLayer & { image: FoundImage })[] {
  return found.layers.flatMap((each) => (each.image && each.drawn ? [{ ...each, image: each.image }] : []));
}

/** Where each layer path in `srcs` lands, read from the canvas at the
 * rooted path `canvasPath`: absent for one naming nothing that is there. */
export function findLayerImages(
  spaceRoot: string,
  canvasPath: string,
  srcs: readonly string[],
): Record<string, FoundImage> {
  const found: Record<string, FoundImage> = {};
  for (const src of new Set(srcs)) {
    const image = findImage(spaceRoot, src, canvasPath);
    if (image) found[src] = image;
  }
  return found;
}

function findImage(spaceRoot: string, src: string, canvasPath: string): FoundImage | undefined {
  const target = layerAddress(src, canvasPath)?.target;
  if (!target) return undefined;
  try {
    const path = formatRootedPath(target);
    const { filePath } = resolveHeldPath(spaceRoot, path, "read");
    const mediaType = imageMediaTypeForPath(filePath);
    const stats = mediaType && lstatSync(filePath, { throwIfNoEntry: false });
    if (!mediaType || !stats?.isFile()) return undefined;
    const found = { path, filePath, mediaType, version: fileVersion(stats) };
    return mediaType === "image/svg+xml" ? { ...found, size: ownSizeOf(filePath) } : found;
  } catch {
    return undefined;
  }
}

// Where an SVG's root sits, past any doctype, without reading a large file
// whole.
const SVG_HEAD = 64 * 1024;

// An SVG's own size in whole pixels: one whose root isn't found early is
// given the size of one that sets none.
function ownSizeOf(filePath: string): SvgSize {
  const head = Buffer.alloc(SVG_HEAD);
  const file = openSync(filePath, "r");
  let read: number;
  try {
    read = readSync(file, head, 0, SVG_HEAD, 0);
  } finally {
    closeSync(file);
  }
  const size = svgOwnSize(readSvgRoot(head.subarray(0, read).toString("utf8")) ?? {});
  return { width: Math.max(1, Math.round(size.width)), height: Math.max(1, Math.round(size.height)) };
}

// The pictures being drawn, by canvas and version: a flatten can take
// seconds, so a second ask for the same version waits on the first.
const drawing = new Map<string, Promise<Uint8Array>>();

/** The found canvas's flattened picture as a PNG, from the store or drawn now
 * and kept there under its version. `root` is the canvas's root's directory
 * and `file` the canvas, absolute. */
export async function canvasPicture(
  found: FoundCanvas,
  root: string,
  file: string,
  store: CanvasPictureStore,
): Promise<Uint8Array> {
  const key = { root, file, version: found.version };
  const held = await store.read(key);
  if (held) return held;
  const id = `${file}\0${found.version}`;
  const pending = drawing.get(id);
  if (pending) return pending;
  const drawn = drawPicture(found, key, store).finally(() => drawing.delete(id));
  drawing.set(id, drawn);
  return drawn;
}

async function drawPicture(
  found: FoundCanvas,
  key: Parameters<CanvasPictureStore["write"]>[0],
  store: CanvasPictureStore,
): Promise<Uint8Array> {
  const { width, height, readOnly } = found.canvas;
  if (width <= 0 || height <= 0) throw new UndrawableCanvas(readOnly ?? "It has no size.");
  if (width * height > MAX_PIXELS) throw new UndrawableCanvas(`At ${width} × ${height} pixels it is too large.`);
  const images = new Map(drawnLayers(found).map(({ layer, image }) => [layer, image]));
  const layers = await stackOf(found.canvas.layers, images);
  let data: Uint8Array;
  try {
    ({ data } = await imageProcessor().flatten({ width, height, layers }));
  } catch (error) {
    throw new UndrawableCanvas(error instanceof Error ? error.message : String(error));
  }
  await store.write(key, data, { width, height });
  return data;
}

// The layers as the image processor draws them, each image read: a hidden
// layer, and one whose image isn't there, draw as nothing.
async function stackOf(layers: readonly CanvasLayer[], images: Map<CanvasLayer, FoundImage>): Promise<StackLayer[]> {
  const stack: StackLayer[] = [];
  for (const layer of layers) {
    if (layer.hidden) continue;
    const blend = layer.blend;
    if (layer.kind === "group") {
      const inner = await stackOf(layer.layers, images);
      stack.push({ kind: "group", isolated: isIsolated(layer), opacity: layer.opacity, blend, layers: inner });
      continue;
    }
    const image = images.get(layer);
    if (!image) continue;
    const { width, height } = layer.width !== undefined && layer.height !== undefined ? layer : (image.size ?? {});
    if (width !== undefined && height !== undefined && width * height > MAX_PIXELS) {
      throw new UndrawableCanvas(`Layer "${layer.name}" at ${width} × ${height} pixels is too large.`);
    }
    const picture = { mediaType: image.mediaType, data: await readFile(image.filePath) };
    stack.push({ picture, x: layer.x, y: layer.y, width, height, opacity: layer.opacity, blend });
  }
  return stack;
}
