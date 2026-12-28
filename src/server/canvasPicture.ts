// A canvas's flattened image (docs/protocol.md's "Canvases"), drawn on the
// server from the file, the images its layers link and the fonts its text is
// set in, and kept in the host's cache, never beside the canvas. Its version
// digests the canvas's text and each file's version, so a layer a Flow
// regenerates makes it stale though the canvas file never changed.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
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
  canvasSources,
  MAX_CANVAS_PIXELS,
  type PreparedCanvas,
  prepareCanvas,
  renderCanvas,
  SVG_HEAD,
  textSetting,
  UndrawableCanvas,
  vectorSize,
} from "../protocol/canvasCompile.ts";
import { type CanvasCopy, canvasCopySize } from "../protocol/canvasCopies.ts";
import type { CanvasExportSettings } from "../protocol/canvasExports.ts";
import {
  type CanvasImageLayer,
  type CanvasLayer,
  type CanvasTextLayer,
  everyLayer,
  isIsolated,
  layerAddress,
  type ParsedCanvas,
  parseCanvasFile,
  takesEffects,
} from "../protocol/canvasFile.ts";
import type { LayerMask } from "../protocol/canvasMask.ts";
import { entryNameKey } from "../protocol/entryName.ts";
import { type Lut, readLutFile } from "../protocol/lutFile.ts";
import { formatDeclaredPath, formatRootedPath, parseRootedPath } from "../protocol/rootedPath.ts";
import { scopeOf } from "../protocol/scopes.ts";
import type { SvgSize } from "../protocol/svgSize.ts";
import {
  type FontMediaType,
  fontMediaTypeForPath,
  type ImageMediaType,
  imageMediaTypeForPath,
  isLutFile,
  type MetadataEntry,
} from "../protocol/types.ts";
import { canvasCompanion, companionDir } from "./canvasCompanion.ts";
import type { CanvasCopyStores, CanvasPictureStore } from "./canvasPictureStore.ts";
import { contentFiles } from "./contentFiles.ts";
import { type Asked, imageProcessor, type StackText } from "./imageProcessor.ts";
import { formatWithinRoot, type ResolvedRootedPath, resolveHeldPath } from "./rootedFiles.ts";
import { readSpaceFile } from "./spaceFiles.ts";
import { type InstalledFont, systemFonts } from "./systemFonts.ts";
import { fileVersion } from "./thumbnailStore.ts";
import { rootScopesOnDisk } from "./tree.ts";

export { RefusedReplacement, UndrawableCanvas } from "../protocol/canvasCompile.ts";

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

/** A layer's mask with the picture its path lands on now: none where it
 * names nothing that is there, which hides the layer. */
export interface FoundMask {
  layer: CanvasLayer;
  mask: LayerMask;
  image?: FoundImage;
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

export interface FoundCanvas extends PreparedCanvas {
  canvas: ParsedCanvas;
  /** Every image layer, in groups too, top first. */
  layers: FoundLayer[];
  /** Every text layer, in groups too, top first. */
  texts: FoundText[];
  /** Every LUT naming a file, a layer's own included, in groups too, top
   * first. */
  luts: FoundLutLayer[];
  /** Every mask, in groups too, top first. */
  masks: FoundMask[];
  /** The flattened image's version. */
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

/** The canvas at the rooted path `canvasPath`, stored at `absolute`, as it is
 * now, each layer's image found; undefined for a file that isn't a canvas.
 * Throws when it can't be read. */
export async function findCanvas(
  spaceRoot: string,
  canvasPath: string,
  absolute: string,
  replacements: readonly CanvasReplacement[] = [],
): Promise<FoundCanvas | undefined> {
  return findCanvasInText(spaceRoot, canvasPath, await contentFiles.readText(absolute), replacements);
}

/** Plan and version the exact text the caller checked for privacy.
 * Reopening the file could draw a different revision. */
export async function findCanvasInText(
  spaceRoot: string,
  canvasPath: string,
  text: string,
  replacements: readonly CanvasReplacement[] = [],
): Promise<FoundCanvas | undefined> {
  const canvas = parseCanvasFile(text);
  if (!canvas) return undefined;
  const prepared = prepareCanvas(canvas, canvasPath, replacements);
  const sources = canvasSources(prepared);
  const layers = sources.images.map(({ layer, drawn }) => ({
    layer,
    drawn,
    image: findImage(spaceRoot, layer.src, canvasPath),
  }));
  const texts: FoundText[] = [];
  for (const { layer, drawn } of sources.texts) {
    texts.push({ layer, drawn, ...(await textFace(spaceRoot, canvasPath, layer)) });
  }
  const luts = sources.luts.map((each) => ({ ...each, file: findLut(spaceRoot, each.lut, canvasPath) }));
  const masks = sources.masks.map((each) => ({ ...each, image: findImage(spaceRoot, each.mask.src, canvasPath) }));
  const all = everyLayer(canvas.layers);
  const digest = createHash("sha256").update(text);
  // Readers that omit a layer must never share a cached picture with a
  // reader that draws it, even when the layer needs no extra files.
  if (layers.some(({ layer }) => layer.rotation) || texts.some(({ layer }) => layer.rotation)) {
    digest.update("\0rotation:1");
  }
  if (layers.some(({ layer }) => layer.width !== undefined)) digest.update("\0canvas-scaling:1");
  // Where a line wider than its box starts.
  if (texts.some(({ layer }) => layer.width !== undefined && layer.align !== "left")) digest.update("\0text-overrun:1");
  if (all.some((layer) => layer.kind === "adjustment" && layer.filter === "curves")) {
    digest.update("\0curves:1");
  }
  if (all.some((layer) => layer.kind === "shape")) digest.update("\0shape:1");
  if (all.some((layer) => layer.kind === "shape" && layer.shape === "line")) digest.update("\0line:1");
  if (all.some((layer) => layer.kind === "shape" && layer.shape === "path")) digest.update("\0path:1");
  // Where a stroke wider than its shape has no hole.
  if (all.some((layer) => layer.kind === "shape" && layer.stroke)) digest.update("\0shape-stroke:1");
  if (all.some((layer) => (layer.kind === "shape" || layer.kind === "gradient") && layer.gradient)) {
    digest.update("\0gradient:1");
  }
  if (all.some((layer) => layer.kind === "solid")) digest.update("\0solid:1");
  if (all.some((layer) => takesEffects(layer) && layer.adjustments)) digest.update("\0adjust:1");
  if (all.some((layer) => takesEffects(layer) && layer.blur)) digest.update("\0blur:1");
  if (masks.length) digest.update("\0mask:1");
  for (const filter of ["levels", "solid-color", "vignette", "film"]) {
    const used = all.some((layer) => {
      if (layer.kind === "adjustment") return layer.filter === filter;
      return takesEffects(layer) && layer.adjustments?.some((look) => look.filter === filter);
    });
    if (used) digest.update(`\0${filter}:1`);
  }
  for (const { image } of layers) digest.update(image ? `\0${image.filePath}\0${image.version}` : "\0-");
  for (const { font, installed } of texts) {
    const file = font ?? installed;
    digest.update(file ? `\0${"filePath" in file ? file.filePath : file.path}\0${file.version}` : "\0-");
  }
  for (const { file } of luts) digest.update(file ? `\0${file.filePath}\0${file.version}` : "\0-");
  for (const { image } of masks) digest.update(image ? `\0${image.filePath}\0${image.version}` : "\0-");
  const version = digest.digest("hex").slice(0, 32);
  return { canvas, replaced: prepared.replaced, layers, texts, luts, masks, version };
}

/** Only drawn assets reach a grant check, before any cached picture or
 * asset bytes go to the reader. */
export function canvasLayerReads(spaceRoot: string, found: FoundCanvas): CanvasLayerRead[] {
  const files = [
    ...drawnLayers(found).map(({ layer, image }) => ({ layer, file: image.path })),
    ...found.texts.flatMap(({ layer, font, drawn }) => (font && drawn ? [{ layer, file: font.path }] : [])),
    ...found.luts.flatMap(({ layer, file, drawn }) => (file && drawn ? [{ layer, file: file.path }] : [])),
    ...found.masks.flatMap(({ layer, image, drawn }) => (image && drawn ? [{ layer, file: image.path }] : [])),
  ];
  return files.map(({ layer, file }) => {
    const rooted = parseRootedPath(file);
    const scope = { root: rooted.root, path: scopeOf(rootScopesOnDisk(spaceRoot, file), rooted.path) };
    const read = { name: layer.name, path: formatDeclaredPath(rooted), scope: formatDeclaredPath(scope) };
    return layer.id === undefined ? read : { ...read, id: layer.id };
  });
}

/** The space canvas at `canvasPath` as a reader is shown it: its flattened
 * image, drawn once `allow` passes each layer that draws an image, which it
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
): Promise<{ data: Uint8Array; images: string[]; metadata: MetadataEntry[] } | undefined> {
  const { filePath, rootDir } = resolveHeldPath(spaceRoot, canvasPath, "read");
  const text = await readSpaceFile(spaceRoot, canvasPath);
  const found = await findCanvasInText(spaceRoot, canvasPath, text, replacements);
  if (!found) return undefined;
  for (const layer of canvasLayerReads(spaceRoot, found)) await allow(layer);
  const data = await canvasPicture(found, rootDir, filePath, store);
  return { data, images: pictureImages(found), metadata: found.canvas.metadata };
}

/** The rooted paths of the images the found canvas's picture draws, top
 * first. */
export function pictureImages(found: FoundCanvas): string[] {
  return drawnLayers(found).map(({ image }) => image.path);
}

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

/** A live layer can name another canvas's asset or an unverified folder.
 * Only the saved owner can establish which images belong to this canvas. */
export async function layerFiles(
  spaceRoot: string,
  canvas: ResolvedRootedPath,
  paths: readonly string[],
  content?: string,
): Promise<CanvasImagesResponse> {
  const canvasPath = formatRootedPath(canvas.rooted);
  const images = findLayerImages(spaceRoot, canvasPath, paths);
  const dir = entryNameKey(companionDir(canvas.filePath));
  const pair = Object.values(images).some((image) => entryNameKey(path.dirname(image.filePath)) === dir)
    ? await canvasCompanion(canvas.filePath, content).catch(() => undefined)
    : undefined;
  const owned = new Set(pair?.files.map((name) => formatWithinRoot(canvas, contentFiles.path(pair.dir, name))));
  const fonts = findLayerFonts(spaceRoot, canvasPath, paths);
  const luts: Record<string, CanvasLayerLut> = {};
  for (const lut of new Set(paths)) {
    const file = findLut(spaceRoot, lut, canvasPath);
    if (file) luts[lut] = layerLut(file);
  }
  return {
    images: Object.fromEntries(
      Object.entries(images).map(([src, image]) => {
        const details = layerImage(image);
        if (owned.has(image.path)) details.owned = true;
        return [src, details];
      }),
    ),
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
    const stats = mediaType && contentFiles.lstatSync(filePath, { throwIfNoEntry: false });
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

async function textFonts(
  face: TextFace | undefined,
  bytes: (file: string, source: "content" | "host") => Promise<Uint8Array>,
): Promise<StackText["fonts"]> {
  const own = face?.font
    ? [{ data: await bytes(face.font.filePath, "content") }]
    : face?.installed
      ? [{ data: await bytes(face.installed.path, "host"), postscriptName: face.installed.postscriptName }]
      : [];
  return [...own, { data: await bytes(defaultFontFile(), "host") }];
}

/** A layer being edited may already name a different font from the saved file.
 * Resolve its link in the canvas's root, just as for the flattened image. */
export async function canvasTextOutlines(
  spaceRoot: string,
  canvasPath: string,
  layer: CanvasTextSetting,
): Promise<CanvasTextOutlinesResponse> {
  const processor = imageProcessor();
  if (!processor.outlineText) throw new UndrawableCanvas("This host can't preview text outlines.");
  const face = await textFace(spaceRoot, canvasPath, layer);
  const fonts = await textFonts(face, async (file, source) => {
    const handle = source === "host" ? await open(file, "r") : await contentFiles.open(file);
    try {
      const stats = await handle.stat();
      if (!stats.isFile() || stats.size > 64 * 1024 * 1024) throw new Error("Font too large for a preview");
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  });
  const result = await processor.outlineText(textSetting(layer, fonts));
  if (result && result.width * result.height > MAX_CANVAS_PIXELS) throw new UndrawableCanvas("Text preview too large.");
  return result;
}

function findLut(spaceRoot: string, lut: string, canvasPath: string): FoundLut | undefined {
  const target = layerAddress(lut, canvasPath)?.target;
  if (!target) return undefined;
  try {
    const { filePath, rooted } = resolveHeldPath(spaceRoot, formatRootedPath(target), "read");
    const stats = isLutFile(filePath) ? contentFiles.lstatSync(filePath, { throwIfNoEntry: false }) : undefined;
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
    const stats = mediaType && contentFiles.lstatSync(filePath, { throwIfNoEntry: false });
    if (!mediaType || !stats?.isFile()) return undefined;
    const found = { path: formatRootedPath(rooted), filePath, mediaType, version: fileVersion(stats) };
    return mediaType === "image/svg+xml" ? { ...found, size: ownSizeOf(filePath) } : found;
  } catch {
    return undefined;
  }
}

// An SVG's own size in whole pixels: one whose root isn't found early is
// given the size of one that sets none.
function ownSizeOf(filePath: string): SvgSize {
  return vectorSize(contentFiles.readHeadSync(filePath, SVG_HEAD));
}

const ON_SCREEN: Asked = { onScreen: true };

// The pictures being drawn and the copies being made, by canvas and version:
// a flatten can take seconds, so a second ask for the same one waits on the
// first. When the second is on screen, both are.
const drawing = new Map<string, { drawn: Promise<Uint8Array>; asked: Asked }>();

function drawnOnce(id: string, { onScreen }: Asked, draw: (asked: Asked) => Promise<Uint8Array>): Promise<Uint8Array> {
  const pending = drawing.get(id);
  if (pending) {
    pending.asked.onScreen ||= onScreen;
    return pending.drawn;
  }
  const asked: Asked = { onScreen };
  const drawn = draw(asked).finally(() => drawing.delete(id));
  drawing.set(id, { drawn, asked });
  return drawn;
}

/** The found canvas's flattened image as a PNG, from the store or drawn now
 * and kept there under its version. `root` is the canvas's root's directory
 * and `file` the canvas, absolute. */
export async function canvasPicture(
  found: FoundCanvas,
  root: string,
  file: string,
  store: CanvasPictureStore,
  asked: Asked = {},
): Promise<Uint8Array> {
  if (found.replaced.size) return flattenFound(found, asked);
  const key = { root, file, version: found.version };
  const held = await store.read(key);
  if (held) return held;
  return drawnOnce(`${file}\0${found.version}`, asked, (asked) => drawPicture(found, key, store, asked));
}

/** A smaller copy of the found canvas's flattened image as a WebP, kept as
 * the picture is, in a store of its own, and always asked for by something on
 * screen. `root` and `file` are as above. */
export async function canvasCopy(
  copy: CanvasCopy,
  found: FoundCanvas,
  root: string,
  file: string,
  { pictures, copies }: { pictures: CanvasPictureStore; copies: CanvasCopyStores },
): Promise<Uint8Array> {
  const key = { root, file, version: found.version };
  const held = await copies[copy].read(key);
  if (held) return held;
  return drawnOnce(`${file}\0${found.version}\0${copy}`, ON_SCREEN, async (asked) => {
    const data = await canvasPicture(found, root, file, pictures, asked);
    const { width, height } = found.canvas;
    const size = canvasCopySize(copy, { width, height });
    const longest = Math.max(size.width, size.height);
    const made = await imageProcessor().fit({ mediaType: "image/png", data }, longest, "image/webp");
    await copies[copy].write(key, made.data, { width, height });
    return made.data;
  });
}

/** The found canvas's flattened image as an export asks for it, at full
 * size. Only the picture is kept, so each quality tried costs an encode and
 * no drawing. `root`, `file` and `store` are as above. */
export async function canvasExport(
  { type, quality, opaque }: CanvasExportSettings,
  found: FoundCanvas,
  root: string,
  file: string,
  store: CanvasPictureStore,
  asked?: Asked,
): Promise<Uint8Array> {
  const data = await canvasPicture(found, root, file, store, asked);
  if (type === "png" && !opaque) return data;
  return (await imageProcessor().convert({ mediaType: "image/png", data }, `image/${type}`, { quality, opaque })).data;
}

/** What the found canvas shows beneath a layer placed at the path `above`,
 * drawn now and never kept. A group the layer would join is drawn without its
 * own opacity, blending, mask, effects and adjustments, which apply to the new
 * layer too. Undefined for a path the canvas doesn't have. */
export async function pictureBeneath(found: FoundCanvas, above: readonly number[]): Promise<Uint8Array | undefined> {
  const layers = layersBeneath(found.canvas.layers, above);
  return layers && flattenFound({ ...found, canvas: { ...found.canvas, layers } }, ON_SCREEN);
}

function layersBeneath(layers: readonly CanvasLayer[], [index, ...rest]: readonly number[]): CanvasLayer[] | undefined {
  if (index === undefined || index > layers.length) return undefined;
  if (!rest.length) return layers.slice(index);
  const group = layers[index];
  const inner = group?.kind === "group" ? layersBeneath(group.layers, rest) : undefined;
  if (group?.kind !== "group" || !inner) return undefined;
  const { name, hidden } = group;
  const isolation = isIsolated(group) ? "isolate" : "pass-through";
  return [{ kind: "group", name, hidden, opacity: 1, isolation, layers: inner }, ...layers.slice(index + 1)];
}

/** The layer at the path `at` as it shows with every other layer hidden, on
 * the whole canvas; undefined for a path the canvas doesn't have. Opacity and
 * blending are set aside, its groups' too: a faint layer's colors would read
 * closer to each other than they are. Drawn now and never kept. */
export async function pictureOfLayer(found: FoundCanvas, at: readonly number[]): Promise<Uint8Array | undefined> {
  const only = onlyLayer(found.canvas.layers, at);
  if (!only) return undefined;
  // The files are found by layer, so the changed one takes its own along.
  const own = <Each extends { layer: CanvasLayer }>(each: Each): Each =>
    each.layer === only.was ? { ...each, layer: only.now } : each;
  const { canvas, layers, texts } = found;
  const alone = { canvas: { ...canvas, layers: [only.tree] }, layers: layers.map(own), texts: texts.map(own) };
  return flattenFound({ ...found, ...alone }, ON_SCREEN);
}

function onlyLayer(
  layers: readonly CanvasLayer[],
  [index, ...rest]: readonly number[],
): { was: CanvasLayer; now: CanvasLayer; tree: CanvasLayer } | undefined {
  const was = index === undefined ? undefined : layers[index];
  if (!was) return undefined;
  const now = { ...was, opacity: 1, blend: undefined };
  if (!rest.length) return { was, now, tree: now };
  const inner = now.kind === "group" ? onlyLayer(now.layers, rest) : undefined;
  return inner && now.kind === "group" ? { ...inner, tree: { ...now, layers: [inner.tree] } } : undefined;
}

async function drawPicture(
  found: FoundCanvas,
  key: Parameters<CanvasPictureStore["write"]>[0],
  store: CanvasPictureStore,
  asked: Asked,
): Promise<Uint8Array> {
  const data = await flattenFound(found, asked);
  await store.write(key, data, { width: found.canvas.width, height: found.canvas.height });
  return data;
}

// Cache font bytes and parsed lookup tables by resolved file for one draw.
// Two different paths in a canvas can name the same file.
async function flattenFound(found: FoundCanvas, asked: Asked): Promise<Uint8Array> {
  const images = new Map(drawnLayers(found).map(({ layer, image }) => [layer, image]));
  const texts = new Map(found.texts.map((text) => [text.layer, text]));
  const masks = new Map(found.masks.flatMap(({ mask, image }) => (image ? [[mask, image] as const] : [])));
  const luts = new Map(found.luts.flatMap(({ lut, file }) => (file ? [[lut, file] as const] : [])));
  const fonts = new Map<string, Promise<Uint8Array>>();
  const cubes = new Map<string, Promise<Lut | undefined>>();
  const bytes = (file: string, source: "content" | "host") => {
    const key = `${source}\0${file}`;
    const held = fonts.get(key) ?? (source === "host" ? readFile(file) : contentFiles.readBytes(file));
    fonts.set(key, held);
    return held;
  };
  const source = (image: FoundImage | undefined) =>
    image && { mediaType: image.mediaType, size: image.size, data: () => contentFiles.readBytes(image.filePath) };
  const picture = await renderCanvas(
    found,
    {
      image: async (layer) => source(images.get(layer)),
      mask: async (mask) => source(masks.get(mask)),
      fonts: (layer) => textFonts(texts.get(layer), bytes),
      async lut(path) {
        const file = luts.get(path);
        if (!file) return undefined;
        const held =
          cubes.get(file.filePath) ??
          contentFiles.readText(file.filePath).then(
            (text) => {
              const read = readLutFile(text);
              return "lut" in read ? read.lut : undefined;
            },
            () => undefined,
          );
        cubes.set(file.filePath, held);
        return held;
      },
    },
    { flatten: (stack) => imageProcessor().flatten(stack, asked) },
  );
  return picture.data;
}
