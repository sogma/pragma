// A run binds its pins before the host checks which files it may draw.
// Only compilation asks the host for bytes. The saved layers stay untouched
// so another run can use the same parsed canvas.
import type { CanvasReplacement, CanvasTextSetting } from "./api.ts";
import {
  type AdjustmentLook,
  adjustmentMatrices,
  adjustmentTables,
  type BlendMode,
  brightnessContrastTables,
  type CanvasFile,
  type CanvasImageLayer,
  type CanvasLayer,
  type CanvasTextLayer,
  drawsVignette,
  everyLayer,
  imageScaling,
  isImageLayer,
  isIsolated,
  isLutPath,
  type LayerAdjustments,
  type LayerEffects,
  layerWithId,
  shadowOffset,
  shownEffects,
  takesEffects,
} from "./canvasFile.ts";
import { type LayerMask, maskBlur, shownMask } from "./canvasMask.ts";
import type { Lut } from "./lutFile.ts";
import type {
  CanvasRenderer,
  ColorChange,
  Effects,
  Picture,
  PictureStack,
  StackLayer,
  StackMask,
  StackText,
  StackTextSetting,
  VectorPicture,
} from "./pictureStack.ts";
import { readSvgRoot, type SvgSize, svgOwnSize } from "./svgSize.ts";
import { type ImageMediaType, RASTER_IMAGE_MEDIA_TYPES, type RasterImageMediaType } from "./types.ts";

export class UndrawableCanvas extends Error {
  readonly detail: string;
  constructor(detail: string) {
    super(`This canvas can't be drawn: ${detail}`);
    this.name = "UndrawableCanvas";
    this.detail = detail;
  }
}

export class RefusedReplacement extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RefusedReplacement";
  }
}

export const MAX_CANVAS_PIXELS = 0x3fff * 0x3fff;
export const SVG_HEAD = 64 * 1024;

/** Linked and wired vectors share the same intrinsic size, including when
 * the root tag falls outside the prefix a host reads for a preview. */
export function vectorSize(data: Uint8Array): SvgSize {
  const head = new TextDecoder().decode(data.subarray(0, SVG_HEAD));
  const size = svgOwnSize(readSvgRoot(head) ?? {});
  return { width: Math.max(1, Math.round(size.width)), height: Math.max(1, Math.round(size.height)) };
}

export type LayerReplacement = { picture: Picture | VectorPicture } | { text: string };
export type Replacements = ReadonlyMap<CanvasLayer, LayerReplacement>;

export interface PreparedCanvas {
  canvas: CanvasFile;
  replaced: Replacements;
}

/** A pin must name exactly one layer of the right kind, even if a group
 * hides it. A broken wire must never silently draw the saved value. */
export function prepareCanvas(
  canvas: CanvasFile,
  canvasPath: string,
  replacements: readonly CanvasReplacement[] = [],
): PreparedCanvas {
  const replaced = new Map<CanvasLayer, LayerReplacement>();
  for (const { id, name, image, text } of replacements) {
    const named = `"${name}" (${id})`;
    const layer = layerWithId(canvas.layers, id);
    if (!layer) {
      const shared = everyLayer(canvas.layers).some((each) => each.id === id);
      throw new RefusedReplacement(
        shared
          ? `Two layers of "${canvasPath}" share the id of ${named}, so it names neither`
          : `${named} isn't a layer of "${canvasPath}" now`,
      );
    }
    if (image !== undefined) {
      if (!isImageLayer(layer)) throw new RefusedReplacement(`${named} isn't an image layer of "${canvasPath}"`);
      replaced.set(layer, { picture: replacementPicture(image, named) });
    } else if (text !== undefined) {
      if (layer.kind !== "text") throw new RefusedReplacement(`${named} isn't a text layer of "${canvasPath}"`);
      replaced.set(layer, { text });
    } else {
      throw new RefusedReplacement(`The replacement of "${name}" holds no image or text`);
    }
  }
  return { canvas, replaced };
}

function replacementPicture(image: { mediaType: string; data: string }, named: string): Picture | VectorPicture {
  if (
    image.mediaType !== "image/svg+xml" &&
    !(RASTER_IMAGE_MEDIA_TYPES as readonly string[]).includes(image.mediaType)
  ) {
    throw new RefusedReplacement(`${named} can't take an image of type ${image.mediaType || "unknown"}`);
  }
  let decoded: string;
  try {
    decoded = atob(image.data);
  } catch {
    throw new RefusedReplacement(`${named} needs an image in base64`);
  }
  const data = new Uint8Array(decoded.length);
  for (let i = 0; i < data.length; i++) data[i] = decoded.charCodeAt(i);
  return image.mediaType === "image/svg+xml"
    ? { mediaType: image.mediaType, data }
    : { mediaType: image.mediaType as RasterImageMediaType, data };
}

export interface CanvasSources {
  images: { layer: CanvasImageLayer; drawn: boolean }[];
  texts: { layer: CanvasTextLayer; drawn: boolean }[];
  luts: { layer: CanvasLayer; lut: string; drawn: boolean }[];
  masks: { layer: CanvasLayer; mask: LayerMask; drawn: boolean }[];
}

/** Hidden sources count toward a document's version. Only drawn ones need
 * grants. Replacing a picture removes its original image alone, leaving
 * the layer's LUTs in effect and a text replacement's font in use. */
export function canvasSources({ canvas, replaced }: PreparedCanvas): CanvasSources {
  const sources: CanvasSources = { images: [], texts: [], luts: [], masks: [] };
  function visit(layers: readonly CanvasLayer[], shown: boolean): void {
    for (const layer of layers) {
      const drawn = shown && !layer.hidden;
      for (const look of layer.kind === "adjustment" ? [layer] : (takesEffects(layer) && layer.adjustments) || []) {
        if (look.filter === "lut" && isLutPath(look.lut)) {
          sources.luts.push({ layer, lut: look.lut, drawn: drawn && !look.hidden });
        }
      }
      if (layer.mask) sources.masks.push({ layer, mask: layer.mask, drawn: drawn && !layer.mask.hidden });
      if (layer.kind === "group") visit(layer.layers, drawn);
      else if (layer.kind === "text") sources.texts.push({ layer, drawn });
      else if (isImageLayer(layer) && !replaced.has(layer)) sources.images.push({ layer, drawn });
    }
  }
  visit(canvas.layers, true);
  return sources;
}

/** A host with the file's header can defer the full read until the layer
 * passes the size limit. Only a vector needs its intrinsic size. */
export interface CanvasImageSource {
  mediaType: ImageMediaType;
  data: Uint8Array | (() => Promise<Uint8Array>);
  size?: SvgSize;
}

/** Resolve only authorized assets. A missing image draws nothing, a missing
 * mask hides its layer and a missing LUT leaves colors alone. Fonts include
 * the host's default last. */
export interface CanvasAssets {
  image(layer: CanvasImageLayer): Promise<CanvasImageSource | undefined>;
  mask(mask: LayerMask): Promise<CanvasImageSource | undefined>;
  fonts(layer: CanvasTextLayer): Promise<StackText["fonts"]>;
  lut(path: string): Promise<Lut | undefined>;
}

export function canvasSizeProblem({ width, height, readOnly }: CanvasFile): string | undefined {
  if (width <= 0 || height <= 0) return readOnly ?? "It has no size.";
  if (width * height > MAX_CANVAS_PIXELS) return `At ${width} × ${height} pixels it is too large.`;
  return undefined;
}

export async function compileCanvas({ canvas, replaced }: PreparedCanvas, assets: CanvasAssets): Promise<PictureStack> {
  const problem = canvasSizeProblem(canvas);
  if (problem) throw new UndrawableCanvas(problem);
  const { width, height } = canvas;
  return { width, height, layers: await stackOf(canvas.layers, canvas, replaced, assets) };
}

export async function renderCanvas(
  prepared: PreparedCanvas,
  assets: CanvasAssets,
  renderer: CanvasRenderer,
): Promise<Picture<"image/png">> {
  const stack = await compileCanvas(prepared, assets);
  try {
    return await renderer.flatten(stack);
  } catch (error) {
    throw new UndrawableCanvas(error instanceof Error ? error.message : String(error));
  }
}

async function changeOf(
  look: AdjustmentLook,
  assets: CanvasAssets,
  blend?: BlendMode,
): Promise<ColorChange | undefined> {
  if (look.filter === "curves" || look.filter === "levels") {
    const curves = adjustmentTables(look, blend);
    return curves && { curves };
  }
  if (look.filter === "vignette") return drawsVignette(look, blend) ? { vignette: look.vignette } : undefined;
  if (look.filter === "brightness-contrast") return { curves: brightnessContrastTables(look) };
  const matrices = adjustmentMatrices(look);
  if (matrices) return { matrices };
  if (look.filter !== "lut" || !isLutPath(look.lut)) return undefined;
  const lut = await assets.lut(look.lut);
  return lut && { lut };
}

async function changesOf(layer: LayerAdjustments, assets: CanvasAssets): Promise<ColorChange[] | undefined> {
  const changes: ColorChange[] = [];
  for (const look of layer.adjustments ?? []) {
    const change = look.hidden ? undefined : await changeOf(look, assets);
    if (change) changes.push(change);
  }
  return changes.length ? changes : undefined;
}

async function maskOf(layer: CanvasLayer, assets: CanvasAssets): Promise<StackMask | undefined> {
  const mask = shownMask(layer);
  if (!mask) return undefined;
  const { x, y, width, height, rotation, opacity = 1 } = mask;
  const source = await assets.mask(mask);
  const picture = source && {
    mediaType: source.mediaType,
    data: typeof source.data === "function" ? await source.data() : source.data,
  };
  return { picture, x, y, width, height, rotation, blur: maskBlur(mask), opacity };
}

async function stackOf(
  layers: readonly CanvasLayer[],
  canvas: CanvasFile,
  replaced: Replacements,
  assets: CanvasAssets,
): Promise<StackLayer[]> {
  const stack: StackLayer[] = [];
  for (const layer of layers) {
    if (layer.hidden) continue;
    const { blend, opacity } = layer;
    const mask = await maskOf(layer, assets);
    if (layer.kind === "group") {
      const inner = await stackOf(layer.layers, canvas, replaced, assets);
      const changes = await changesOf(layer, assets);
      const effects = drawnEffects(layer);
      stack.push({ kind: "group", isolated: isIsolated(layer), opacity, blend, changes, mask, effects, layers: inner });
      continue;
    }
    if (layer.kind === "adjustment") {
      const change = await changeOf(layer, assets, blend);
      if (change) stack.push({ kind: "adjustment", change, opacity, blend, mask });
      continue;
    }
    if (layer.kind === "gradient") {
      const { width, height } = canvas;
      const { gradient } = layer;
      stack.push({
        kind: "shape",
        shape: "rectangle",
        x: 0,
        y: 0,
        width,
        height,
        color: "none",
        gradient,
        opacity,
        blend,
        mask,
      });
      continue;
    }
    const swap = replaced.get(layer);
    const { x, y, rotation } = layer;
    if (layer.kind === "text") {
      const text = swap && "text" in swap ? swap.text : layer.text;
      const setting = textSetting({ ...layer, text }, await assets.fonts(layer));
      const changes = await changesOf(layer, assets);
      stack.push({ kind: "text", ...setting, x, y, rotation, opacity, blend, changes, mask });
      continue;
    }
    if (layer.kind === "shape") {
      const { shape, width, height, color, gradient, cornerRadii, cornerRadius, sides, points, innerRadius } = layer;
      if (width * height > MAX_CANVAS_PIXELS) throw tooLarge(layer, { width, height });
      const drawn = { shape, width, height, color, gradient, cornerRadii, cornerRadius, sides, points, innerRadius };
      const changes = await changesOf(layer, assets);
      const effects = drawnEffects(layer);
      stack.push({ kind: "shape", ...drawn, x, y, rotation, opacity, blend, changes, mask, effects });
      continue;
    }
    const source: CanvasImageSource | undefined = swap && "picture" in swap ? swap.picture : await assets.image(layer);
    if (!source) continue;
    const { mediaType } = source;
    const frame = imageScaling(layer, canvas);
    const sized =
      layer.width !== undefined && layer.height !== undefined
        ? checkLayerSize(layer, { width: layer.width, height: layer.height })
        : undefined;
    if (frame) checkLayerSize(layer, frame);
    const size = !frame && !swap && sized ? sized : source.size;
    if (size) checkLayerSize(layer, size);
    const data = typeof source.data === "function" ? await source.data() : source.data;
    const picture = { mediaType, data };
    const { width, height } = size ?? (mediaType === "image/svg+xml" ? checkLayerSize(layer, vectorSize(data)) : {});
    const changes = await changesOf(layer, assets);
    const effects = drawnEffects(layer);
    stack.push({ picture, x, y, width, height, frame, rotation, opacity, blend, changes, mask, effects });
  }
  return stack;
}

function checkLayerSize(layer: CanvasImageLayer, size: SvgSize): SvgSize {
  const { width, height } = size;
  if (width * height > MAX_CANVAS_PIXELS) throw tooLarge(layer, size);
  return size;
}

function tooLarge(layer: CanvasLayer, { width, height }: SvgSize): UndrawableCanvas {
  return new UndrawableCanvas(`Layer "${layer.name}" at ${width} × ${height} pixels is too large.`);
}

export function textSetting(layer: CanvasTextSetting, fonts: StackText["fonts"]): StackTextSetting {
  const { text, size, lineHeight, tracking, color, align, width } = layer;
  return { text, fonts, size, lineHeight, tracking, color, align, width, effects: drawnEffects(layer) };
}

function drawnEffects(layer: LayerEffects): Effects | undefined {
  const shown = shownEffects(layer);
  if (!shown) return undefined;
  const { shadow, ...rest } = shown;
  if (!shadow) return rest;
  return {
    ...rest,
    shadow: { ...shadowOffset(shadow), blur: shadow.blur, color: shadow.color, opacity: shadow.opacity },
  };
}
