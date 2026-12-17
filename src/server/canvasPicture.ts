// A canvas's flattened picture (docs/protocol.md's "Canvases"), drawn on the
// server from the file, the images its layers link and the fonts its text is
// set in, and kept in the host's cache, never beside the canvas. Its version
// digests the canvas's text and each file's version, so a layer a Flow
// regenerates makes it stale though the canvas file never changed.
import { createHash } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync, readSync } from "node:fs";
import { open, readFile } from "node:fs/promises";
import path from "node:path";
import { PACKAGE_ROOT } from "../config/packageRoot.ts";
import type {
  CanvasImagesResponse,
  CanvasLayerFont,
  CanvasLayerImage,
  CanvasLayerLut,
  CanvasLayerRead,
  CanvasReplacement,
  CanvasTextOutlinesResponse,
  CanvasTextSetting,
} from "../protocol/api.ts";
import {
  type AdjustmentLook,
  adjustmentMatrix,
  type CanvasImageLayer,
  type CanvasLayer,
  type CanvasTextLayer,
  drawnLeaves,
  everyLayer,
  isImageLayer,
  isIsolated,
  isLutPath,
  type LayerAdjustments,
  type LayerEffects,
  layerAddress,
  layerWithId,
  type ParsedCanvas,
  parseCanvasFile,
  shadowOffset,
  shownEffects,
} from "../protocol/canvasFile.ts";
import { curveTables, isIdentityTables } from "../protocol/curves.ts";
import { type Lut, readLutFile } from "../protocol/lutFile.ts";
import { formatDeclaredPath, formatRootedPath, parseRootedPath } from "../protocol/rootedPath.ts";
import { scopeOf } from "../protocol/scopes.ts";
import { readSvgRoot, type SvgSize, svgOwnSize } from "../protocol/svgSize.ts";
import {
  type FontMediaType,
  fontMediaTypeForPath,
  type ImageMediaType,
  imageMediaTypeForPath,
  isLutFile,
  RASTER_IMAGE_MEDIA_TYPES,
  type RasterImageMediaType,
} from "../protocol/types.ts";
import type { CanvasPictureStore } from "./canvasPictureStore.ts";
import type { ColorChange, Effects } from "./compositing.ts";
import {
  imageProcessor,
  type Picture,
  type StackLayer,
  type StackTextSetting,
  type VectorPicture,
} from "./imageProcessor.ts";
import { resolveHeldPath } from "./rootedFiles.ts";
import { readSpaceFile } from "./spaceFiles.ts";
import { type InstalledFont, systemFonts } from "./systemFonts.ts";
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

/** A font file a text layer names: its rooted path, its file and that
 * file's version. */
export interface FoundFont {
  path: string;
  filePath: string;
  mediaType: FontMediaType;
  version: string;
}

/** A found font as a canvas's editor is told of it. */
export function layerFont(font: FoundFont): CanvasLayerFont {
  return { path: font.path, version: font.version };
}

/** A LUT file a LUT layer names: its rooted path, its file and that file's
 * version. */
export interface FoundLut {
  path: string;
  filePath: string;
  version: string;
}

/** A found LUT file as a canvas's editor is told of it. */
export function layerLut(lut: FoundLut): CanvasLayerLut {
  return { path: lut.path, version: lut.version };
}

/** A LUT layer naming a file, or a layer whose own adjustment does, with
 * the path as written and the file it lands on now: none where it names
 * nothing that is there, which changes nothing. */
export interface FoundLutLayer {
  layer: CanvasLayer;
  lut: string;
  file?: FoundLut;
  drawn: boolean;
}

/** A text layer with the font it is set in now: its font file where that is
 * there, else its installed family where that is installed, else neither,
 * when it is set in the host's default font. */
export interface FoundText {
  layer: CanvasTextLayer;
  font?: FoundFont;
  installed?: InstalledFont;
  drawn: boolean;
}

export interface FoundCanvas {
  canvas: ParsedCanvas;
  /** Every image layer, in groups too, top first. */
  layers: FoundLayer[];
  /** Every text layer, in groups too, top first. */
  texts: FoundText[];
  /** Every LUT naming a file, a layer's own included, in groups too, top
   * first. */
  luts: FoundLutLayer[];
  /** The flattened picture's version. */
  version: string;
}

// The font a text layer is set in where it names none that is there, and
// in which any character its own font lacks is set. The interface's readout
// font, which the editor serves at /fonts/: packaged builds hold the built
// app, and a checkout run straight from source may not.
const DEFAULT_FONT = "fonts/dinish/DINish-Regular.woff2";
const DEFAULT_FONT_FILES = [
  path.join(PACKAGE_ROOT, "dist/web", DEFAULT_FONT),
  path.join(PACKAGE_ROOT, "web/public", DEFAULT_FONT),
];

function defaultFontFile(): string {
  const found = DEFAULT_FONT_FILES.find((file) => existsSync(file));
  if (!found) throw new UndrawableCanvas("Pragma's default font isn't installed with it.");
  return found;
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
  const drawn = new Set<CanvasLayer>(drawnLeaves(canvas.layers));
  const all = everyLayer(canvas.layers);
  const layers = all.flatMap((layer) =>
    isImageLayer(layer) ? [{ layer, image: findImage(spaceRoot, layer.src, canvasPath), drawn: drawn.has(layer) }] : [],
  );
  const texts: FoundText[] = [];
  for (const layer of all) {
    if (layer.kind !== "text") continue;
    texts.push({ layer, ...(await textFace(spaceRoot, canvasPath, layer)), drawn: drawn.has(layer) });
  }
  const luts = lutLayers(canvas.layers).map((each) => ({ ...each, file: findLut(spaceRoot, each.lut, canvasPath) }));
  const digest = createHash("sha256").update(text);
  // Readers that omit rotated layers or Curves must never share a cached
  // picture with a reader that draws them.
  if (layers.some(({ layer }) => layer.rotation) || texts.some(({ layer }) => layer.rotation)) {
    digest.update("\0rotation:1");
  }
  if (all.some((layer) => layer.kind === "adjustment" && layer.filter === "curves")) {
    digest.update("\0curves:1");
  }
  if (all.some((layer) => layer.kind !== "adjustment" && layer.adjustments)) digest.update("\0adjust:1");
  for (const { image } of layers) digest.update(image ? `\0${image.filePath}\0${image.version}` : "\0-");
  for (const { font, installed } of texts) {
    const file = font ?? installed;
    digest.update(file ? `\0${"filePath" in file ? file.filePath : file.path}\0${file.version}` : "\0-");
  }
  for (const { file } of luts) digest.update(file ? `\0${file.filePath}\0${file.version}` : "\0-");
  return { canvas, layers, texts, luts, version: digest.digest("hex").slice(0, 32) };
}

// Each LUT naming a file, a LUT layer's or a layer's own, with whether the
// picture draws it: shown, in groups that are shown.
function lutLayers(layers: readonly CanvasLayer[], shown = true): Omit<FoundLutLayer, "file">[] {
  return layers.flatMap((layer) => {
    const drawn = shown && !layer.hidden;
    const named = (look: AdjustmentLook & { hidden?: boolean }) =>
      look.filter === "lut" && isLutPath(look.lut) ? [{ layer, lut: look.lut, drawn: drawn && !look.hidden }] : [];
    if (layer.kind === "adjustment") return named(layer);
    const own = (layer.adjustments ?? []).flatMap(named);
    return layer.kind === "group" ? [...own, ...lutLayers(layer.layers, drawn)] : own;
  });
}

/** A layer a run draws in place of the canvas's own: an image layer's
 * picture, a vector one with its own size, or a text layer's text. */
export type LayerReplacement = { picture: Picture | VectorPicture; size?: SvgSize } | { text: string };

export type Replacements = ReadonlyMap<CanvasLayer, LayerReplacement>;

const NO_REPLACEMENTS: Replacements = new Map();

/** A replacement the canvas as it is now can't take, saying why. */
export class RefusedReplacement extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RefusedReplacement";
  }
}

/** Each replacement by the layer it names: an id names exactly one layer,
 * of the kind it replaces, or the whole draw is refused. */
export function replacedLayers(
  found: FoundCanvas,
  canvasPath: string,
  replacements: readonly CanvasReplacement[],
): Replacements {
  const replaced = new Map<CanvasLayer, LayerReplacement>();
  for (const { id, name, image, text } of replacements) {
    const named = `"${name}" (${id})`;
    const layer = layerWithId(found.canvas.layers, id);
    if (!layer) {
      const shared = everyLayer(found.canvas.layers).some((each) => each.id === id);
      throw new RefusedReplacement(
        shared
          ? `Two layers of "${canvasPath}" share the id of ${named}, so it names neither`
          : `${named} isn't a layer of "${canvasPath}" now`,
      );
    }
    if (image !== undefined) {
      if (!isImageLayer(layer)) throw new RefusedReplacement(`${named} isn't an image layer of "${canvasPath}"`);
      replaced.set(layer, replacementPicture(image, named));
    } else if (text !== undefined) {
      if (layer.kind !== "text") throw new RefusedReplacement(`${named} isn't a text layer of "${canvasPath}"`);
      replaced.set(layer, { text });
    }
  }
  return replaced;
}

function replacementPicture(image: { mediaType: string; data: string }, named: string): LayerReplacement {
  const data = Buffer.from(image.data, "base64");
  if (image.mediaType === "image/svg+xml") {
    const size = svgOwnSize(readSvgRoot(data.subarray(0, SVG_HEAD).toString("utf8")) ?? {});
    const whole = { width: Math.max(1, Math.round(size.width)), height: Math.max(1, Math.round(size.height)) };
    return { picture: { mediaType: "image/svg+xml", data }, size: whole };
  }
  if (!(RASTER_IMAGE_MEDIA_TYPES as readonly string[]).includes(image.mediaType)) {
    throw new RefusedReplacement(`${named} can't take an image of type ${image.mediaType || "unknown"}`);
  }
  return { picture: { mediaType: image.mediaType as RasterImageMediaType, data } };
}

/** Each layer the found canvas's picture draws a file for, top first: the
 * file's address, and that of the scope it sits in, which a grant names. An
 * image layer `replaced` draws in place of its own reads no file. */
export function canvasLayerReads(
  spaceRoot: string,
  found: FoundCanvas,
  replaced: Replacements = NO_REPLACEMENTS,
): CanvasLayerRead[] {
  const files = [
    ...drawnLayers(found, replaced).map(({ layer, image }) => ({ layer, file: image.path })),
    ...found.texts.flatMap(({ layer, font, drawn }) => (font && drawn ? [{ layer, file: font.path }] : [])),
    ...found.luts.flatMap(({ layer, file, drawn }) => (file && drawn ? [{ layer, file: file.path }] : [])),
  ];
  return files.map(({ layer, file }) => {
    const rooted = parseRootedPath(file);
    const scope = { root: rooted.root, path: scopeOf(rootScopesOnDisk(spaceRoot, file), rooted.path) };
    const read = { name: layer.name, path: formatDeclaredPath(rooted), scope: formatDeclaredPath(scope) };
    return layer.id === undefined ? read : { ...read, id: layer.id };
  });
}

/** The space canvas at `canvasPath` as a reader is shown it: its flattened
 * picture, drawn once `allow` passes each layer that draws an image, which it
 * refuses by throwing, and the images drawn. The space read comes first, so a
 * private canvas is refused as a private note is. Undefined for a file this
 * version can't read as a canvas.
 *
 * With `replacements`, those layers are drawn in their place, for this read
 * alone: the picture is never kept, so a run drawing one per row doesn't
 * fill the store. */
export async function drawCanvasFor(
  spaceRoot: string,
  canvasPath: string,
  allow: (layer: CanvasLayerRead) => void | Promise<void>,
  store: CanvasPictureStore,
  replacements: readonly CanvasReplacement[] = [],
): Promise<{ data: Uint8Array; images: string[] } | undefined> {
  const { filePath, rootDir } = resolveHeldPath(spaceRoot, canvasPath, "read");
  await readSpaceFile(spaceRoot, canvasPath);
  const found = await findCanvas(spaceRoot, canvasPath, filePath);
  if (!found) return undefined;
  const replaced = replacedLayers(found, canvasPath, replacements);
  for (const layer of canvasLayerReads(spaceRoot, found, replaced)) await allow(layer);
  const data =
    replaced.size > 0 ? await flattenFound(found, replaced) : await canvasPicture(found, rootDir, filePath, store);
  return { data, images: pictureImages(found, replaced) };
}

/** The rooted paths of the images the found canvas's picture draws, top
 * first. */
export function pictureImages(found: FoundCanvas, replaced: Replacements = NO_REPLACEMENTS): string[] {
  return drawnLayers(found, replaced).map(({ image }) => image.path);
}

// The layers the picture holds: each drawn one whose image is there. A hidden
// layer's image never reaches it, so a read of the picture never needs it,
// nor does one drawn with another picture in its place.
function drawnLayers(
  found: FoundCanvas,
  replaced: Replacements = NO_REPLACEMENTS,
): (FoundLayer & { image: FoundImage })[] {
  return found.layers.flatMap((each) =>
    each.image && each.drawn && !replaced.has(each.layer) ? [{ ...each, image: each.image }] : [],
  );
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

/** Where each of `paths` lands, read from the canvas at the rooted path
 * `canvasPath`, as its editor is told: an image, a font file, a LUT file, or
 * absent for one naming none. */
export function layerFiles(spaceRoot: string, canvasPath: string, paths: readonly string[]): CanvasImagesResponse {
  const images = findLayerImages(spaceRoot, canvasPath, paths);
  const fonts = findLayerFonts(spaceRoot, canvasPath, paths);
  const luts: Record<string, CanvasLayerLut> = {};
  for (const lut of new Set(paths)) {
    const file = findLut(spaceRoot, lut, canvasPath);
    if (file) luts[lut] = layerLut(file);
  }
  return {
    images: Object.fromEntries(Object.entries(images).map(([src, image]) => [src, layerImage(image)])),
    fonts: Object.fromEntries(Object.entries(fonts).map(([font, file]) => [font, layerFont(file)])),
    luts,
  };
}

/** Where each font path in `fonts` lands, read from the canvas at the
 * rooted path `canvasPath`: absent for one naming no font file that is
 * there. */
export function findLayerFonts(
  spaceRoot: string,
  canvasPath: string,
  fonts: readonly string[],
): Record<string, FoundFont> {
  const found: Record<string, FoundFont> = {};
  for (const font of new Set(fonts)) {
    const file = findFont(spaceRoot, font, canvasPath);
    if (file) found[font] = file;
  }
  return found;
}

function findFont(spaceRoot: string, font: string, canvasPath: string): FoundFont | undefined {
  const target = layerAddress(font, canvasPath)?.target;
  if (!target) return undefined;
  try {
    const { filePath, rooted } = resolveHeldPath(spaceRoot, formatRootedPath(target), "read");
    const mediaType = fontMediaTypeForPath(filePath);
    const stats = mediaType && lstatSync(filePath, { throwIfNoEntry: false });
    if (!mediaType || !stats?.isFile()) return undefined;
    return { path: formatRootedPath(rooted), filePath, mediaType, version: fileVersion(stats) };
  } catch {
    return undefined;
  }
}

type TextFace = Pick<FoundText, "font" | "installed">;

async function textFace(spaceRoot: string, canvasPath: string, layer: CanvasTextSetting): Promise<TextFace> {
  const font = layer.font === undefined ? undefined : findFont(spaceRoot, layer.font, canvasPath);
  const installed = !font && layer.fontFamily ? await systemFonts().find(layer.fontFamily) : undefined;
  return { font, installed };
}

async function textSetting(
  layer: CanvasTextSetting,
  face: TextFace | undefined,
  bytes: (file: string) => Promise<Uint8Array>,
): Promise<StackTextSetting> {
  const own = face?.font
    ? [{ data: await bytes(face.font.filePath) }]
    : face?.installed
      ? [{ data: await bytes(face.installed.path), postscriptName: face.installed.postscriptName }]
      : [];
  const fonts = [...own, { data: await bytes(defaultFontFile()) }];
  const { text, size, lineHeight, tracking, color, align, width } = layer;
  return { text, fonts, size, lineHeight, tracking, color, align, width, effects: drawnEffects(layer) };
}

/** A layer being edited may already name a different font from the saved file.
 * Resolve its link in the canvas's root, just as for the flattened picture. */
export async function canvasTextOutlines(
  spaceRoot: string,
  canvasPath: string,
  layer: CanvasTextSetting,
): Promise<CanvasTextOutlinesResponse> {
  const processor = imageProcessor();
  if (!processor.outlineText) throw new UndrawableCanvas("This host can't preview text outlines.");
  const face = await textFace(spaceRoot, canvasPath, layer);
  const setting = await textSetting(layer, face, async (file) => {
    const handle = await open(file, "r");
    try {
      const stats = await handle.stat();
      if (!stats.isFile() || stats.size > 64 * 1024 * 1024) throw new Error("Font too large for a preview");
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  });
  const result = await processor.outlineText(setting);
  if (result && result.width * result.height > MAX_PIXELS) throw new UndrawableCanvas("Text preview too large.");
  return result;
}

function findLut(spaceRoot: string, lut: string, canvasPath: string): FoundLut | undefined {
  const target = layerAddress(lut, canvasPath)?.target;
  if (!target) return undefined;
  try {
    const { filePath, rooted } = resolveHeldPath(spaceRoot, formatRootedPath(target), "read");
    const stats = isLutFile(filePath) ? lstatSync(filePath, { throwIfNoEntry: false }) : undefined;
    if (!stats?.isFile()) return undefined;
    return { path: formatRootedPath(rooted), filePath, version: fileVersion(stats) };
  } catch {
    return undefined;
  }
}

function findImage(spaceRoot: string, src: string, canvasPath: string): FoundImage | undefined {
  const target = layerAddress(src, canvasPath)?.target;
  if (!target) return undefined;
  try {
    const { filePath, rooted } = resolveHeldPath(spaceRoot, formatRootedPath(target), "read");
    const mediaType = imageMediaTypeForPath(filePath);
    const stats = mediaType && lstatSync(filePath, { throwIfNoEntry: false });
    if (!mediaType || !stats?.isFile()) return undefined;
    const found = { path: formatRootedPath(rooted), filePath, mediaType, version: fileVersion(stats) };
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
  const data = await flattenFound(found, NO_REPLACEMENTS);
  await store.write(key, data, { width: found.canvas.width, height: found.canvas.height });
  return data;
}

// The found canvas flattened as a PNG, `replaced` drawn in place of those
// layers' own.
async function flattenFound(found: FoundCanvas, replaced: Replacements): Promise<Uint8Array> {
  const { width, height, readOnly } = found.canvas;
  if (width <= 0 || height <= 0) throw new UndrawableCanvas(readOnly ?? "It has no size.");
  if (width * height > MAX_PIXELS) throw new UndrawableCanvas(`At ${width} × ${height} pixels it is too large.`);
  const images = new Map(drawnLayers(found, replaced).map(({ layer, image }) => [layer, image]));
  const texts = new Map(found.texts.map((text) => [text.layer, text]));
  const luts = new Map(found.luts.flatMap(({ lut, file }) => (file ? [[lut, file] as const] : [])));
  const known = { images, texts, luts, replaced, fonts: new Map(), cubes: new Map() };
  const layers = await stackOf(found.canvas.layers, known);
  try {
    return (await imageProcessor().flatten({ width, height, layers })).data;
  } catch (error) {
    throw new UndrawableCanvas(error instanceof Error ? error.message : String(error));
  }
}

interface Found {
  images: Map<CanvasLayer, FoundImage>;
  replaced: Replacements;
  texts: Map<CanvasLayer, FoundText>;
  /** Each LUT file by its path as written, which every layer reads from the
   * same folder. */
  luts: Map<string, FoundLut>;
  /** Each font file's bytes, read once however many layers are set in it. */
  fonts: Map<string, Promise<Uint8Array>>;
  /** Each LUT file's table, read once; undefined for one that can't be. */
  cubes: Map<string, Promise<Lut | undefined>>;
}

// A look's change, none where it changes nothing. A neutral curve is kept
// only on an adjustment layer in another blend mode, where it still
// matters: in normal mode even an unchanged copy laid over a translucent
// pixel would increase its coverage.
async function changeOf(look: AdjustmentLook, found: Found, keepNeutral = false): Promise<ColorChange | undefined> {
  if (look.filter === "curves") {
    const curves = curveTables(look.curves);
    if (!keepNeutral && isIdentityTables(curves)) return undefined;
    return { curves };
  }
  const matrix = adjustmentMatrix(look);
  if (matrix) return { matrix };
  const file = look.filter === "lut" ? found.luts.get(look.lut) : undefined;
  if (!file) return undefined;
  const held =
    found.cubes.get(file.filePath) ??
    readFile(file.filePath, "utf8").then(
      (text) => {
        const read = readLutFile(text);
        return "lut" in read ? read.lut : undefined;
      },
      () => undefined,
    );
  found.cubes.set(file.filePath, held);
  const lut = await held;
  return lut && { lut };
}

// A layer's shown adjustments as the changes made to its own pixels, in
// order.
async function changesOf(layer: LayerAdjustments, found: Found): Promise<ColorChange[] | undefined> {
  const changes: ColorChange[] = [];
  for (const look of layer.adjustments ?? []) {
    const change = look.hidden ? undefined : await changeOf(look, found);
    if (change) changes.push(change);
  }
  return changes.length ? changes : undefined;
}

// The layers as the image processor draws them, each file read: a hidden
// layer, and one whose image isn't there, draw as nothing.
async function stackOf(layers: readonly CanvasLayer[], found: Found): Promise<StackLayer[]> {
  const stack: StackLayer[] = [];
  const bytes = (file: string) => {
    const held = found.fonts.get(file) ?? readFile(file);
    found.fonts.set(file, held);
    return held;
  };
  for (const layer of layers) {
    if (layer.hidden) continue;
    const blend = layer.blend;
    if (layer.kind === "group") {
      const inner = await stackOf(layer.layers, found);
      const { opacity } = layer;
      const [changes, effects] = [await changesOf(layer, found), drawnEffects(layer)];
      stack.push({ kind: "group", isolated: isIsolated(layer), opacity, blend, changes, effects, layers: inner });
      continue;
    }
    const swap = found.replaced.get(layer);
    if (layer.kind === "text") {
      const text = swap && "text" in swap ? swap.text : layer.text;
      const setting = await textSetting({ ...layer, text }, found.texts.get(layer), bytes);
      const { x, y, rotation, opacity } = layer;
      stack.push({ kind: "text", ...setting, x, y, rotation, opacity, blend, changes: await changesOf(layer, found) });
      continue;
    }
    if (layer.kind === "adjustment") {
      const change = await changeOf(layer, found, (layer.blend ?? "normal") !== "normal");
      if (change) stack.push({ kind: "adjustment", change, opacity: layer.opacity, blend });
      continue;
    }
    const [changes, effects] = [await changesOf(layer, found), drawnEffects(layer)];
    const { x, y, rotation, opacity } = layer;
    if (swap && "picture" in swap) {
      const { picture, size } = swap;
      const { width, height } = size ?? {};
      stack.push({ picture, x, y, width, height, rotation, opacity, blend, changes, effects });
      continue;
    }
    const image = found.images.get(layer);
    if (!image) continue;
    const { width, height } = layer.width !== undefined && layer.height !== undefined ? layer : (image.size ?? {});
    if (width !== undefined && height !== undefined && width * height > MAX_PIXELS) {
      throw new UndrawableCanvas(`Layer "${layer.name}" at ${width} × ${height} pixels is too large.`);
    }
    const picture = { mediaType: image.mediaType, data: await readFile(image.filePath) };
    stack.push({ picture, x, y, width, height, rotation, opacity, blend, changes, effects });
  }
  return stack;
}

// A layer's shown effects as the image library draws them, its shadow moved
// by the offsets its angle and distance come to.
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
