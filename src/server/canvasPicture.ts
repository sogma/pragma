// A canvas's flattened image (docs/protocol.md's "Canvases"), drawn on the
// server from the file, the images its layers link and the fonts its text is
// set in, and kept in the host's cache, never beside the canvas. Its version
// digests the canvas's text and each file's version, so a layer a Flow
// regenerates makes it stale though the canvas file never changed.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { open, readFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { PACKAGE_ROOT } from "../config/packageRoot.ts";
import type {
  CanvasDigestsResponse,
  CanvasImagesResponse,
  CanvasLayerFont,
  CanvasLayerImage,
  CanvasLayerLut,
  CanvasLayerModel,
  CanvasLayerRead,
  CanvasReplacement,
  CanvasTextOutlinesResponse,
  CanvasTextSetting,
  CanvasTileSources,
} from "../protocol/api.ts";
import {
  type CanvasAssets,
  canvasSources,
  compileCanvas,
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
import { type CanvasExportSettings, canvasExportProblem } from "../protocol/canvasExports.ts";
import { extrusionOf, pictureSrc } from "../protocol/canvasExtrusion.ts";
import {
  type AdjustmentLook,
  type CanvasLayer,
  type CanvasPictureLayer,
  type CanvasTextLayer,
  everyLayer,
  isIsolated,
  layerAddress,
  type ParsedCanvas,
  parseCanvasFile,
  takesEffects,
} from "../protocol/canvasFile.ts";
import type { LayerMask } from "../protocol/canvasMask.ts";
import { MAX_MODEL_BYTES } from "../protocol/canvasObject.ts";
import { entryNameKey } from "../protocol/entryName.ts";
import { type Lut, readLutFile } from "../protocol/lutFile.ts";
import { dirnameOf, formatDeclaredPath, formatRootedPath, parseRootedPath } from "../protocol/rootedPath.ts";
import { scopeOf } from "../protocol/scopes.ts";
import type { SvgSize } from "../protocol/svgSize.ts";
import { defaultFontFile, type TextWeight, weightValue } from "../protocol/textWeight.ts";
import {
  type FontMediaType,
  fontMediaTypeForPath,
  type ImageMediaType,
  imageMediaTypeForPath,
  isLutFile,
  isModelFile,
  rasterImageMediaTypeForPath,
} from "../protocol/types.ts";
import { canvasCompanion, companionDir } from "./canvasCompanion.ts";
import type { CanvasCopyStores, CanvasPictureStore } from "./canvasPictureStore.ts";
import { contentFiles } from "./contentFiles.ts";
import {
  type Asked,
  CANVAS_PREVIEW_EDGE,
  type DeepExport,
  imageProcessor,
  type StackText,
  shownSize,
} from "./imageProcessor.ts";
import { formatWithinRoot, type ResolvedRootedPath, resolveHeldPath } from "./rootedFiles.ts";
import { readSpaceFile, withFileLock } from "./spaceFiles.ts";
import { type InstalledFont, systemFonts } from "./systemFonts.ts";
import { fileVersion } from "./thumbnailStore.ts";
import { rootScopesOnDisk } from "./tree.ts";

export { RefusedReplacement, UndrawableCanvas } from "../protocol/canvasCompile.ts";

/** A layer that draws a picture file with the image its path lands on now;
 * none where it names nothing that is there, which draws as nothing. `drawn` is false
 * for one hidden, or in a hidden group, which the picture leaves out too. */
export interface FoundLayer {
  layer: CanvasPictureLayer;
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
  solid?: CanvasAssets["solid"];
  /** Every layer that draws a picture file, in groups too, top first. */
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
// in which any character its own font lacks is set: files the editor is
// served too. Packaged builds hold the built app, and a checkout run straight
// from source may not.
const SERVED = ["dist/web", "web/public"].map((folder) => path.join(PACKAGE_ROOT, folder));

function defaultFont({ weight }: TextWeight): string {
  const files = SERVED.map((folder) => path.join(folder, defaultFontFile(weight)));
  const found = files.find((file) => existsSync(file));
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
    image: findImage(spaceRoot, pictureSrc(layer), canvasPath),
  }));
  const texts: FoundText[] = [];
  for (const { layer, drawn } of sources.texts) {
    texts.push({ layer, drawn, ...(await textFace(spaceRoot, canvasPath, layer)) });
  }
  const luts = sources.luts.map((each) => ({ ...each, file: findLut(spaceRoot, each.lut, canvasPath) }));
  const masks = sources.masks.map((each) => ({ ...each, image: findImage(spaceRoot, each.mask.src, canvasPath) }));
  // Readers that disagree on which layers to draw must not share a picture
  // for the same file. Mark both omissions and settings another reader skips.
  const digest = createHash("sha256").update(text).update("\0floats:1");
  if (canvas.undrawn.length) digest.update("\0undrawn").update(JSON.stringify(canvas.undrawn));
  const all = everyLayer(canvas.layers);
  if (all.some((layer) => layer.kind === "shape" && layer.extrusion)) digest.update("\0shape-extrusion");
  if (all.some((layer) => (layer.kind === "object" ? layer.unlit : extrusionOf(layer)?.unlit)))
    digest.update("\0unlit");
  if (all.some((layer) => layer.kind === "object" && layer.shine)) digest.update("\0object-shine");
  const hasLook = (filter: AdjustmentLook["filter"]) =>
    all.some((layer) =>
      layer.kind === "adjustment"
        ? layer.filter === filter
        : takesEffects(layer) && layer.adjustments?.some((look) => look.filter === filter),
    );
  if (hasLook("vignette")) digest.update("\0vignette-color");
  if (hasLook("color-grading")) digest.update("\0color-grading");
  for (const { image } of layers) digest.update(image ? `\0${image.filePath}\0${image.version}` : "\0-");
  for (const { layer, font, installed } of texts) {
    const file = font ?? installed;
    digest.update(file ? `\0${"filePath" in file ? file.filePath : file.path}\0${file.version}` : "\0-");
    if (weightValue(layer)) digest.update("\0weight:1");
  }
  for (const { file } of luts) digest.update(file ? `\0${file.filePath}\0${file.version}` : "\0-");
  for (const { image } of masks) digest.update(image ? `\0${image.filePath}\0${image.version}` : "\0-");
  const version = digest.digest("hex").slice(0, 32);
  return { canvas, replaced: prepared.replaced, layers, texts, luts, masks, version };
}

/** A link may change without an edit to the canvas. Compare the files the
 * saved layers draw, including links made or lost since the editor's read. */
export function matchesTileSources(found: FoundCanvas, sources: CanvasTileSources): boolean {
  function matches(src: string, file?: { path: string; version: string }) {
    const shown = sources[src];
    return shown?.path === file?.path && shown?.version === file?.version;
  }
  return (
    found.layers.every(({ layer, image }) => matches(pictureSrc(layer), image)) &&
    found.masks.every(({ mask, image }) => matches(mask.src, image)) &&
    found.texts.every(({ layer, font }) => !layer.font || matches(layer.font, font)) &&
    found.luts.every(({ lut, file }) => matches(lut, file))
  );
}

/** Planning from the saved canvas needs a pin's two possible reads.
 * At draw time the prepared canvas already holds just the ones to check,
 * before any cached picture or asset bytes go to the reader. */
export function canvasLayerReads(spaceRoot: string, found: FoundCanvas, planFor?: string): CanvasLayerRead[] {
  const files: { layer: CanvasLayer; file: string; when?: CanvasLayerRead["when"] }[] = [
    ...drawnLayers(found).map(({ layer, image }) => ({
      layer,
      file: image.path,
      when: planFor && layer.kind !== "object" && layer.id ? ("saved" as const) : undefined,
    })),
    ...found.texts.flatMap(({ layer, font, drawn }) => (font && drawn ? [{ layer, file: font.path }] : [])),
    ...found.luts.flatMap(({ layer, file, drawn }) => (file && drawn ? [{ layer, file: file.path }] : [])),
    ...found.masks.flatMap(({ layer, image, drawn }) => (image && drawn ? [{ layer, file: image.path }] : [])),
  ];
  if (planFor) {
    for (const { layer, drawn } of found.layers) {
      if (!drawn || !layer.id || layer.kind !== "text" || !layer.font) continue;
      const font = findFont(spaceRoot, layer.font, planFor);
      if (font) files.push({ layer, file: font.path, when: "replaced" });
    }
  }
  return files.map(({ layer, file, when }) => {
    const rooted = parseRootedPath(file);
    const scope = { root: rooted.root, path: scopeOf(rootScopesOnDisk(spaceRoot, file), rooted.path) };
    const read = { name: layer.name, path: formatDeclaredPath(rooted), scope: formatDeclaredPath(scope) };
    return layer.id === undefined ? read : { ...read, id: layer.id, ...(when && { when }) };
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
  card = false,
  prepareSolids?: (found: FoundCanvas) => Promise<CanvasAssets["solid"]>,
) {
  const { filePath, rootDir } = resolveHeldPath(spaceRoot, canvasPath, "read");
  const text = await readSpaceFile(spaceRoot, canvasPath);
  const found = await findCanvasInText(spaceRoot, canvasPath, text, replacements);
  if (!found) return undefined;
  const reads = canvasLayerReads(spaceRoot, found);
  for (const layer of reads) await allow(layer);
  if (prepareSolids) found.solid = await prepareSolids(found);
  const { width, height, metadata } = found.canvas;
  // Only a replacement bypasses the shared full-size cache.
  const preview = card && found.replaced.size > 0 && Math.max(width, height) > CANVAS_PREVIEW_EDGE;
  const data = await canvasPicture(found, rootDir, filePath, store, { preview, onScreen: card });
  return {
    data,
    images: pictureImages(found),
    reads,
    metadata,
    canvas: { width, height, version: found.version, preview },
  };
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
 * Only the saved owner can establish which files belong to this canvas.
 * The images and the fonts among `extruded` come with a digest, and an image
 * with its size; reading every file for them would hold a canvas of large
 * images up. */
export async function layerFiles(
  spaceRoot: string,
  canvas: ResolvedRootedPath,
  paths: readonly string[],
  { content, extruded = [] }: { content?: string; extruded?: readonly string[] } = {},
): Promise<CanvasImagesResponse> {
  const canvasPath = formatRootedPath(canvas.rooted);
  const images = findLayerImages(spaceRoot, canvasPath, paths);
  const fonts = findLayerFonts(spaceRoot, canvasPath, paths);
  const luts: Record<string, CanvasLayerLut> = {};
  for (const lut of new Set(paths)) {
    const file = findLut(spaceRoot, lut, canvasPath);
    if (file) luts[lut] = layerLut(file);
  }
  const models: Record<string, CanvasLayerModel> = {};
  for (const src of new Set(paths)) {
    const model = await findModel(spaceRoot, src, canvasPath);
    if (model) models[src] = model;
  }
  const dir = entryNameKey(companionDir(canvasPath));
  const files = [images, luts, models].flatMap((found) => Object.values(found));
  const pair = files.some((file) => entryNameKey(dirnameOf(file.path)) === dir)
    ? await canvasCompanion(canvas.filePath, content).catch(() => undefined)
    : undefined;
  const owned = new Set(pair?.files.map((name) => formatWithinRoot(canvas, contentFiles.path(pair.dir, name))));
  for (const file of [...Object.values(luts), ...Object.values(models)]) if (owned.has(file.path)) file.owned = true;
  const weights: Record<string, Pick<CanvasLayerFont, "weights">> = {};
  for (const [src, { filePath, version }] of Object.entries(fonts)) {
    const held = await fontWeights(filePath, version).catch(() => undefined);
    if (held) weights[src] = { weights: held };
  }
  const digests: Record<string, Pick<CanvasLayerImage, "digest" | "size">> = {};
  for (const src of new Set(extruded)) {
    const image = images[src];
    const file = image ?? fonts[src];
    const digest = file && (await contentDigest(file.filePath, file.version).catch(() => undefined));
    const size = image && !image.size && (await imageSize(image.filePath, image.version).catch(() => undefined));
    digests[src] = { ...(digest ? { digest } : {}), ...(size ? { size } : {}) };
  }
  return {
    images: Object.fromEntries(
      Object.entries(images).map(([src, image]) => {
        const details = { ...layerImage(image), ...digests[src] };
        if (owned.has(image.path)) details.owned = true;
        return [src, details];
      }),
    ),
    fonts: Object.fromEntries(
      Object.entries(fonts).map(([src, font]) => [src, { ...layerFont(font), ...weights[src], ...digests[src] }]),
    ),
    luts,
    models,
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
  const installed = !font && layer.fontFamily ? await systemFonts().find(layer.fontFamily, layer.weight) : undefined;
  return { font, installed };
}

async function textFonts(
  layer: TextWeight,
  face: TextFace | undefined,
  bytes: (file: string, source: "content" | "host") => Promise<Uint8Array>,
): Promise<StackText["fonts"]> {
  const own = face?.font
    ? [{ data: await bytes(face.font.filePath, "content") }]
    : face?.installed
      ? [{ data: await bytes(face.installed.path, "host"), postscriptName: face.installed.postscriptName }]
      : [];
  return [...own, { data: await bytes(defaultFont(layer), "host") }];
}

/** A layer being edited may already name a different font from the saved file.
 * Resolve its link in the canvas's root, just as for the flattened image. */
export async function canvasTextOutlines(
  spaceRoot: string,
  canvasPath: string,
  layer: CanvasTextSetting,
): Promise<CanvasTextOutlinesResponse> {
  return outlinesForFace(await textFace(spaceRoot, canvasPath, layer), layer);
}

/** Use the same resolved face the run checked. Looking the path up again
 * could give a replacement access to a different font. */
export async function outlinesForFace(face: TextFace, layer: CanvasTextSetting): Promise<CanvasTextOutlinesResponse> {
  const processor = imageProcessor();
  if (!processor.outlineText) throw new UndrawableCanvas("This host can't preview text outlines.");
  const fonts = await textFonts(layer, face, async (file, source) => {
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

// What a whole file has to be read for, kept while its version stays: a canvas
// asks for it again at every change to the space.
function keptByVersion<T>(read: (filePath: string) => Promise<T>) {
  const kept = new Map<string, { version: string; value: Promise<T> }>();
  return (filePath: string, version: string): Promise<T> => {
    const held = kept.get(filePath);
    if (held?.version === version) return held.value;
    const entry = { version, value: read(filePath) };
    kept.set(filePath, entry);
    entry.value.catch(() => {
      if (kept.get(filePath) === entry) kept.delete(filePath);
    });
    return entry.value;
  };
}

const fileDigest = keptByVersion(async (filePath) => {
  const hash = createHash("sha256");
  await pipeline(contentFiles.stream(filePath), hash);
  return hash.digest("hex");
});

// Half of it, which is what a snapshot's mark is made from.
const contentDigest = async (filePath: string, version: string): Promise<string> =>
  (await fileDigest(filePath, version)).slice(0, 32);

/** The digest a layer drawn from each of `srcs` accepts it by, for the images
 * and LUT files that are there. One at a time: each is read whole. */
export async function sourceDigests(
  spaceRoot: string,
  canvasPath: string,
  srcs: readonly string[],
): Promise<CanvasDigestsResponse["digests"]> {
  const digests: CanvasDigestsResponse["digests"] = {};
  for (const src of new Set(srcs)) {
    const file = findImage(spaceRoot, src, canvasPath) ?? findLut(spaceRoot, src, canvasPath);
    const digest = file && (await fileDigest(file.filePath, file.version).catch(() => undefined));
    if (file && digest) digests[src] = { version: file.version, digest };
  }
  return digests;
}

const fontWeights = keptByVersion(async (filePath) =>
  imageProcessor().fontWeights?.(await contentFiles.readBytes(filePath)),
);

const imageSize = keptByVersion(async (filePath) => {
  const mediaType = rasterImageMediaTypeForPath(filePath);
  return mediaType && shownSize({ mediaType, data: await contentFiles.readBytes(filePath) });
});

async function findModel(spaceRoot: string, src: string, canvasPath: string): Promise<CanvasLayerModel | undefined> {
  const target = layerAddress(src, canvasPath)?.target;
  if (!target) return undefined;
  try {
    const { filePath, rooted } = resolveHeldPath(spaceRoot, formatRootedPath(target), "read");
    const stats = isModelFile(filePath) ? contentFiles.lstatSync(filePath, { throwIfNoEntry: false }) : undefined;
    if (!stats?.isFile()) return undefined;
    const found = { path: formatRootedPath(rooted), version: fileVersion(stats), bytes: stats.size };
    return stats.size > MAX_MODEL_BYTES ? found : { ...found, digest: await contentDigest(filePath, found.version) };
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
  if (found.replaced.size || asked.preview) return flattenFound(found, asked);
  const key = { root, file, version: found.version };
  const held = await store.read(key);
  if (held) return held;
  return drawnOnce(`${file}\0${found.version}`, asked, (asked) => drawPicture(found, key, store, asked));
}

// The tile store drops other versions on write. Check the version inside
// this lock so a slow draw or upload can't evict a newer picture.
export function withCanvasTile<T>(file: string, update: () => Promise<T>): Promise<T> {
  return withFileLock(`canvas-tile\0${file}`, update);
}

/** A smaller copy of the found canvas's flattened image as a WebP, kept as
 * the picture is, in a store of its own, and always asked for by something on
 * screen. `root` and `file` are as above. */
export async function canvasCopy(
  copy: CanvasCopy,
  found: FoundCanvas,
  root: string,
  file: string,
  {
    pictures,
    copies,
    find,
  }: { pictures: CanvasPictureStore; copies: CanvasCopyStores; find: () => Promise<FoundCanvas | undefined> },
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
    if (copy === "tile") {
      return withCanvasTile(file, async () => {
        const uploaded = await copies.tile.read(key);
        if (uploaded) return uploaded;
        if ((await find())?.version === key.version) await copies.tile.write(key, made.data, { width, height });
        return made.data;
      });
    }
    await copies[copy].write(key, made.data, { width, height });
    return made.data;
  });
}

/** Only eight-bit exports can use the cached picture. A deeper export must
 * draw from the layers even when the cache is warm. */
export async function canvasExport(
  settings: CanvasExportSettings,
  found: FoundCanvas,
  root: string,
  file: string,
  store: CanvasPictureStore,
  asked: Asked = {},
): Promise<Uint8Array> {
  const deep = deepExport(settings);
  if (deep) return flattenFound(found, asked, deep);
  return encodeExport(settings, await canvasPicture(found, root, file, store, asked));
}

/** The layer at the path `at` as an export of its own: over nothing, hidden or
 * not, without what its groups do to it. Drawn now and never kept. A text says
 * why it has no picture; undefined for a path the canvas doesn't have. */
export async function canvasLayerExport(
  settings: CanvasExportSettings,
  found: FoundCanvas,
  at: readonly number[],
): Promise<Uint8Array | string | undefined> {
  const was = onlyLayer(found.canvas.layers, at)?.was;
  if (!was) return undefined;
  if (was.kind === "adjustment") return "An adjustment layer has no picture of its own.";
  const { type, trimmed } = settings;
  const deep = deepExport(settings);
  const alone = foundAlone(found, was, { ...was, hidden: undefined });
  const data = await flattenFound(alone, { trimmed }, deep);
  const named = was.kind === "group" ? "this group" : "this layer";
  if (!data.length) return `Nothing of ${named} shows on the canvas.`;
  if (deep) return data;
  const size = trimmed && (await shownSize({ mediaType: "image/png", data }));
  return (size && canvasExportProblem(type, size, named)) || encodeExport(settings, data);
}

// How an export of more than 8 bits a channel is drawn.
function deepExport({ type, depth, opaque = false }: CanvasExportSettings): DeepExport | undefined {
  if (type === "exr") return { type, depth: depth === 32 ? 32 : 16, opaque };
  return type === "png" && depth === 16 ? { type, opaque } : undefined;
}

// An export of 8 bits a channel, from its PNG.
async function encodeExport(
  { type, quality, opaque = false }: CanvasExportSettings,
  data: Uint8Array,
): Promise<Uint8Array> {
  if (type === "exr" || (type === "png" && !opaque)) return data;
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

/** Composite siblings over transparency at canvas size. Their parent's
 * settings will apply to the merged image, so leave them out here. */
export function pictureForMerge(found: FoundCanvas, layers: CanvasLayer[]): Promise<Uint8Array> {
  return flattenFound({ ...found, canvas: { ...found.canvas, layers } }, ON_SCREEN, "merge");
}

/** The layer at the path `at` as it shows with every other layer hidden, on
 * the whole canvas; undefined for a path the canvas doesn't have. Opacity and
 * blending are set aside, its groups' too: a faint layer's colors would read
 * closer to each other than they are. Drawn now and never kept. */
export async function pictureOfLayer(found: FoundCanvas, at: readonly number[]): Promise<Uint8Array | undefined> {
  const only = onlyLayer(found.canvas.layers, at);
  return only && flattenFound(foundAlone(found, only.was, only.now, only.tree), ON_SCREEN);
}

// The canvas with nothing on it but `tree`, where `now` stands for the layer
// `was`. Files are found by layer, so it takes that one's along. `drawn` says
// what the whole canvas hides, which a layer drawn by itself may not be.
function foundAlone(found: FoundCanvas, was: CanvasLayer, now: CanvasLayer, tree = now): FoundCanvas {
  const own = <Each extends { layer: CanvasLayer }>(each: Each): Each => ({
    ...each,
    layer: each.layer === was ? now : each.layer,
    drawn: true,
  });
  const { canvas, layers, texts } = found;
  return { ...found, canvas: { ...canvas, layers: [tree] }, layers: layers.map(own), texts: texts.map(own) };
}

function onlyLayer(
  layers: readonly CanvasLayer[],
  [index, ...rest]: readonly number[],
): { was: CanvasLayer; now: CanvasLayer; tree: CanvasLayer } | undefined {
  const was = index === undefined ? undefined : layers[index];
  if (!was) return undefined;
  if (was.kind === "unsupported") throw new UndrawableCanvas(was.problem);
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
async function flattenFound(found: FoundCanvas, asked: Asked, output?: DeepExport | "merge"): Promise<Uint8Array> {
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
  // A merge replaces the layers. A missing file would leave a permanent
  // gap where reconnecting its link could have restored the picture.
  function required<T>(value: T | undefined, kind: string, name: string): T | undefined {
    if (output === "merge" && !value) throw new UndrawableCanvas(`Missing or unreadable ${kind} “${name}”.`);
    return value;
  }
  const assets: CanvasAssets = {
    solid: found.solid,
    image: async (layer) => source(required(images.get(layer), "image", pictureSrc(layer))),
    mask: async (mask) => source(required(masks.get(mask), "mask", mask.src)),
    fonts(layer) {
      const face = texts.get(layer);
      if (layer.font) required(face?.font, "font", layer.font);
      else if (layer.fontFamily) required(face?.installed, "font", layer.fontFamily);
      return textFonts(layer, face, bytes);
    },
    async lut(path) {
      const file = required(luts.get(path), "LUT", path);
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
      return required(await held, "LUT", path);
    },
  };
  const processor = imageProcessor();
  if (!output || output === "merge")
    return (await renderCanvas(found, assets, { flatten: (stack) => processor.flatten(stack, asked) })).data;
  if (!processor.exportDeep) throw new UndrawableCanvas("This host can't export at that bit depth.");
  const stack = await compileCanvas(found, assets);
  try {
    return await processor.exportDeep(stack, output, asked);
  } catch (error) {
    throw new UndrawableCanvas(error instanceof Error ? error.message : String(error));
  }
}
