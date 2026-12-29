// The image processor on sharp, the one module that imports an image library
// (imageProcessor.ts). sharp loads on first use, not at start, so a platform
// it has no build for still starts: each call rejects, and its caller sends
// the picture as it is.
import { vectorSize } from "../protocol/canvasCompile.ts";
import { shapeFrame, shapeReach, shapeSvg } from "../protocol/canvasShape.ts";
import { rotatePoint, scaledImage } from "../protocol/canvasTransform.ts";
import type { RegionBox } from "../protocol/pictureRegions.ts";
import { readSvgRoot, svgAtSize } from "../protocol/svgSize.ts";
import { linesLetters } from "../protocol/textWeight.ts";
import type { InlineImageMediaType } from "../protocol/types.ts";
import {
  type Effects,
  effectNeeds,
  lookBox,
  maskReads,
  type PixelMask,
  type PixelNode,
  readByLayer,
} from "./compositing.ts";
import { drawingTurns } from "./drawingTurns.ts";
import type {
  Asked,
  DeepExport,
  EncodeOptions,
  ImageProcessor,
  InlinePicture,
  NamedBox,
  Picture,
  PictureStack,
  StackLayer,
  StackMask,
  StackTextSetting,
  VectorPicture,
} from "./imageProcessor.ts";
import { keptType } from "./keptType.ts";
import { openExr } from "./openExr.ts";
import {
  clip,
  even,
  grow,
  handBack,
  type Pixels,
  type Placed,
  type Rect,
  roundPixels,
  SLICE,
  sizeOf,
  trim,
} from "./pixels.ts";
import { layerTurn, sourceBounds, type Turn, type Turned, turnedBounds } from "./rotateLayer.ts";
import { composite, drawingCost } from "./stackDrawing.ts";
import { type LayerLayout, stackPreview } from "./stackPreview.ts";
import { fontWeights, type TextOutlines, textOutlines } from "./textOutlines.ts";

type Sharp = typeof import("sharp").default;

interface Raster {
  image: import("sharp").Sharp;
  width: number;
  height: number;
  /** Its file holds more than 8 bits a channel. */
  deep?: boolean;
}

/** A layer drawn from pixels: any but a group, an adjustment and a gradient. */
type PictureLayer = Exclude<StackLayer, { kind: "group" } | { kind: "adjustment" } | { kind: "gradient" }>;

/** Values as a file holds them: bytes, or 16 bits where it is deeper. */
type FileData = Uint8Array | Uint16Array;

interface Source extends LayerLayout {
  content: Raster | VectorPicture | TextOutlines;
}

/** Takes pixels whose size and depth are known now and that `read` gets later. */
type ReadLater = (
  size: { width: number; height: number },
  read: () => Promise<Pixels<FileData>>,
  deep?: boolean,
) => Pixels<FileData>;

function outline(layer: StackTextSetting, preview = false) {
  const stroke = layer.effects?.stroke;
  const outlined = stroke && linesLetters(stroke, layer) ? stroke : undefined;
  return textOutlines(layer, outlined, preview ? { shaping: 100_000, paths: 4 * 1024 * 1024 } : undefined);
}

// The boxes take the lime the app draws them in (--highlight-bg), with
// near-black text on their labels and a dark edge that holds on a light
// picture.
const BOX = "#e3ff39";
const INK = "#1c1c1a";
const EDGE = "rgba(0, 0, 0, 0.55)";

// The most a mask's picture is drawn at before it is stretched to its box:
// its pixels in all, and along one side.
const MASK_PIXELS = 0x1fff * 0x1fff;
const MASK_SIDE = 0x3fff;

export function createSharpImageProcessor(): ImageProcessor {
  let loading: Promise<Sharp> | undefined;
  const load = () => {
    loading ??= import("sharp").then((module) => module.default);
    return loading;
  };

  // Its pixels as shown: orientation applied, the first frame of one that
  // moves, and broken data refused rather than drawn.
  async function open(picture: Picture) {
    const sharp = await load();
    const image = sharp(picture.data, { autoOrient: true, failOn: "error" });
    const { autoOrient, ...file } = await image.metadata();
    return { image, width: autoOrient.width, height: autoOrient.height, file };
  }

  // A picture to draw: its file's bytes, or a deeper file at 16 bits.
  //
  // By itself, the library takes a deep file's colors through its profile into
  // a wide space of its own and leaves them there. So it is told to leave the
  // profile alone, and to go from the file's own space to sRGB once. It must not
  // be asked to without one: it would take the colors for that wide space's.
  //
  // It pads 10- and 12-bit values with zeros, which leaves white short of white.
  async function openLayer(picture: Picture): Promise<Raster> {
    const { file, ...opened } = await open(picture);
    if (file.depth === "uchar") return opened;
    const sharp = await load();
    const image = sharp(picture.data, { autoOrient: true, failOn: "error", ignoreIcc: true });
    const { bitsPerSample = 16, channels, space, hasProfile } = file;
    if (bitsPerSample < 16) {
      const each = (value: number) => Array<number>(channels).fill(value);
      image.linear(each(0xffff / (0x10000 - 2 ** (16 - bitsPerSample))), each(0.5));
    }
    if (hasProfile) image.toColourspace(space).withIccProfile("srgb");
    else image.toColourspace("rgb16");
    return { ...opened, image, deep: true };
  }

  // An SVG drawn at `size`. The library reads one at the density asked, which
  // also turns its inches into pixels, and then scales it by that over 72: at
  // 96, the inch a browser uses, its root is written three quarters the size
  // so it comes out at `size`. It loads nothing the SVG names.
  async function openVector(picture: VectorPicture, size: { width: number; height: number }) {
    const sharp = await load();
    const sized = svgAtSize(Buffer.from(picture.data).toString("utf8"), size, 72 / 96);
    const image = sharp(sized === undefined ? picture.data : Buffer.from(sized), {
      density: 96,
      failOn: "error",
      limitInputPixels: Math.max((size.width + 2) * (size.height + 2), 0x3fff * 0x3fff),
    }).resize({ ...size, fit: "fill" });
    return { image, ...size };
  }

  // Text's ink can reach outside its layout box. Only the latter determines
  // the pivot, including lines that draw no ink.
  const sourceOf = async (layer: PictureLayer): Promise<Source | undefined> => {
    const { rotation, x, y } = layer;
    if (layer.kind === "text") {
      const content = await outline(layer);
      if (!content) return undefined;
      const left = x + content.left;
      const top = y + content.top;
      const box = { left, top, right: left + content.width, bottom: top + content.height };
      const framed = content.frame;
      const frame = {
        left: x + framed.x,
        top: y + framed.y,
        right: x + framed.x + framed.width,
        bottom: y + framed.y + framed.height,
      };
      const turn = rotation ? layerTurn(layer, content.boxWidth, content.boxHeight, rotation, false) : undefined;
      return { box, frame, content, turn };
    }
    if (layer.kind === "shape") {
      const { width, height, effects } = layer;
      const by = shapeReach(layer, effects?.stroke);
      const filled = shapeFrame(layer);
      const [left, top] = [x + filled.x, y + filled.y];
      const frame = { left, top, right: left + filled.width, bottom: top + filled.height };
      const box = grow(frame, even(by));
      const content = { mediaType: "image/svg+xml" as const, data: Buffer.from(shapeSvg(layer, effects?.stroke)) };
      const turn = rotation ? layerTurn(layer, width, height, rotation, true) : undefined;
      // With a native size only the part inside the picture is rasterized.
      return { box, frame, content, turn, native: { width: filled.width + 2 * by, height: filled.height + 2 * by } };
    }
    const content = layer.picture.mediaType === "image/svg+xml" ? layer.picture : await openLayer(layer.picture);
    const native = {
      width: layer.width ?? ("width" in content ? content.width : 0),
      height: layer.height ?? ("height" in content ? content.height : 0),
    };
    const drawn = layer.frame ? scaledImage(native, layer.frame) : { ...native, x: 0, y: 0 };
    const left = x + drawn.x;
    const top = y + drawn.y;
    const box = { left, top, right: left + drawn.width, bottom: top + drawn.height };
    const turn = rotation ? layerTurn({ x: left, y: top }, drawn.width, drawn.height, rotation, true) : undefined;
    return { box, frame: box, content, turn, native: layer.frame && "mediaType" in content ? native : undefined };
  };

  // The part of a source in `within`. The library draws text and vector
  // pictures already turned; an image comes with the turn it still needs.
  const draw = (
    { box, content, turn, native }: Source,
    within: Rect,
    later: ReadLater,
  ): (Placed<FileData> & { turned?: Turned }) | undefined => {
    const area = clip(turn ? turnedBounds(box, turn) : box, within);
    if (!area) return undefined;
    const { width, height } = sizeOf(box);
    if ("image" in content) {
      // Bound the sampling footprint for large reductions, leaving up
      // to two source samples per axis for the combined scale and turn.
      const arbitrary = turn && turn.angle % 90 !== 0;
      const w = arbitrary ? Math.min(content.width, 2 * width) : width;
      const h = arbitrary ? Math.min(content.height, 2 * height) : height;
      const image =
        w === content.width && h === content.height
          ? content.image
          : content.image.resize({ width: w, height: h, fit: "fill", fastShrinkOnLoad: !arbitrary });
      const read = turn ? sourceBounds(area, turn) : area;
      const sx = w / width;
      const sy = h / height;
      const extra = arbitrary ? 3 : 0;
      const left = Math.max(0, Math.floor((read.left - box.left) * sx) - extra);
      const top = Math.max(0, Math.floor((read.top - box.top) * sy) - extra);
      const right = Math.min(w, Math.ceil((read.right - box.left) * sx) + extra);
      const bottom = Math.min(h, Math.ceil((read.bottom - box.top) * sy) + extra);
      if (right <= left || bottom <= top) return undefined;
      const window = { left, top, width: right - left, height: bottom - top };
      const [x, y] = [box.left + left / sx, box.top + top / sy];
      const { deep } = content;
      const pixels = later(window, () => (deep ? extractDeep(image, window) : extract(image, window)), deep);
      const placed = { x, y, pixels };
      if (!turn) return placed;
      const drawn = { left: x, top: y, right: x + window.width / sx, bottom: y + window.height / sy };
      const shown = clip(turnedBounds(drawn, turn), area);
      return shown && { ...placed, turned: { turn, scaleX: sx, scaleY: sy, area: shown } };
    }
    const window = sizeOf(area);
    const read = async () => {
      const left = area.left - box.left;
      const top = area.top - box.top;
      let svg: string;
      if (turn || native) {
        const rotation = turn
          ? `translate(${turn.offset.x} ${turn.offset.y}) rotate(${turn.angle} ${turn.center.x} ${turn.center.y}) `
          : "";
        const scale = native ? ` scale(${width / native.width} ${height / native.height})` : "";
        const transform = `${rotation}translate(${box.left} ${box.top})${scale}`;
        svg = transformedVector(content, native ?? { width, height }, transform, area);
      } else if ("mediaType" in content) {
        const { image } = await openVector(content, { width, height });
        return extract(image, { left, top, ...window });
      } else {
        svg = content.svg({ left: content.left + left, top: content.top + top, ...window });
      }
      const { image } = await openVector({ mediaType: "image/svg+xml", data: Buffer.from(svg) }, window);
      return extract(image, { left: 0, top: 0, ...window });
    };
    return { x: area.left, y: area.top, pixels: later(window, read) };
  };

  // A layer's mask where it covers `area`: of a turned layer, in the pixels it
  // has before its turn. A picture is drawn at its box's own size, so a turned
  // box is read between its pixels, as is one drawn smaller: a mask grows with
  // its layer well past what the canvas shows of it.
  const covering = async (
    mask: StackMask | undefined,
    area: Rect,
    later: ReadLater,
    layout: ReturnType<typeof stackPreview>,
    turn?: Turn,
  ): Promise<PixelMask | undefined> => {
    if (!mask) return undefined;
    const { picture, x, y, width, height, rotation = 0, blur, opacity } = layout.mask(mask);
    const held = Math.sqrt(MASK_PIXELS / (width * height));
    const within = (side: number) => Math.max(1, Math.round(side * Math.min(1, held, MASK_SIDE / side)));
    const drawn = { width: within(width), height: within(height) };
    const box = { left: x, top: y, right: x + drawn.width, bottom: y + drawn.height };
    const content = picture && (picture.mediaType === "image/svg+xml" ? picture : await openLayer(picture));
    const viewport = layout.scale === 1 ? drawn : { width: mask.width, height: mask.height };
    const native = content && "mediaType" in content ? viewport : undefined;
    const straight = !rotation && !turn && drawn.width === width && drawn.height === height;
    const place = straight ? undefined : { x, y, width, height, rotation, drawn, turn };
    // Only the part `area` reads, or the edge nearest to it, which runs on.
    const reads = maskReads({ blur, place }, area);
    const window = {
      left: Math.max(box.left, Math.min(box.right - 1, reads.left)),
      top: Math.max(box.top, Math.min(box.bottom - 1, reads.top)),
      right: Math.min(box.right, Math.max(box.left + 1, reads.right)),
      bottom: Math.min(box.bottom, Math.max(box.top + 1, reads.bottom)),
    };
    const shown = content && draw({ box, frame: box, content, native }, window, later);
    return { picture: shown?.pixels, x: window.left, y: window.top, blur, opacity, place };
  };

  return {
    async inspectImage(picture) {
      if (picture.mediaType === "image/svg+xml") {
        const { image } = await openVector(picture, { width: 1, height: 1 });
        await image.raw().toBuffer();
        return vectorSize(picture.data);
      }
      const { image, width, height } = await open(picture);
      await image.resize(1, 1).raw().toBuffer();
      return { width, height };
    },
    async measure(picture) {
      const { width, height } = await open(picture);
      return { width, height };
    },
    async crop(picture, box) {
      const { image, width, height } = await open(picture);
      const area = pixels(box, width, height);
      return encode(image.extract(area), keptType(picture.mediaType));
    },

    async markBoxes(picture, boxes, longest) {
      const sharp = await load();
      const { image } = await open(picture);
      const { data, info } = await image
        .resize({ width: longest, height: longest, fit: "inside", withoutEnlargement: true })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const overlay = Buffer.from(boxesSvg(boxes, info.width, info.height));
      const marked = sharp(data, {
        raw: { width: info.width, height: info.height, channels: info.channels },
      }).composite([{ input: overlay }]);
      return encode(marked, keptType(picture.mediaType));
    },

    async fit(picture, longest, mediaType = keptType(picture.mediaType)) {
      const { image } = await open(picture);
      const fitted = image.resize({ width: longest, height: longest, fit: "inside", withoutEnlargement: true });
      return encode(fitted, mediaType);
    },

    async convert(picture, mediaType, options) {
      const { image } = await open(picture);
      return encode(image, mediaType, options);
    },

    async readPixels(picture, { window, size } = {}) {
      const { image, width, height } = await open(picture);
      const part = window ?? { left: 0, top: 0, width, height };
      const scaled = size ? image.extract(part).resize({ ...size, fit: "fill" }) : image;
      return extract(scaled, size ? { left: 0, top: 0, ...size } : part);
    },

    async writePng({ width, height, data }, as) {
      const sharp = await load();
      const image = sharp(data, { raw: { width, height, channels: 4 } });
      if (as) image.removeAlpha();
      if (as === "mask") image.toColourspace("b-w");
      return { mediaType: "image/png", data: await image.png().toBuffer() };
    },

    async outlineText(layer) {
      const drawn = await outline(layer, true);
      return drawn ? { ...drawn, svg: drawn.svg() } : null;
    },
    fontWeights,

    async flatten(stack, asked) {
      return { mediaType: "image/png", data: await drawStack(stack, asked) };
    },
    exportDeep: (stack, format, asked) => drawStack(stack, asked, format),
  };

  // Size each layer before cutting to the part the stack and its effects read.
  // An extract after a resize cuts the resized picture.
  async function drawStack(stack: PictureStack, asked?: Asked, format?: DeepExport): Promise<Uint8Array> {
    const sharp = await load();
    // Every size is known before any image is read, so a canvas waits for its
    // memory and its turn with nothing loaded.
    const reads: { pixels: Pixels<FileData>; read: () => Promise<Pixels<FileData>> }[] = [];
    const later: ReadLater = ({ width, height }, read, deep) => {
      const pixels = { width, height, data: deep ? new Uint16Array() : new Uint8Array() };
      reads.push({ pixels, read });
      return pixels;
    };
    const layout = stackPreview(stack, !!asked?.preview && !format);
    const { width, height, scale } = layout;
    const canvas = { left: 0, top: 0, right: width, bottom: height };
    const layOut = async (layer: StackLayer, within: Rect): Promise<PixelNode | undefined> => {
      if (layer.opacity <= 0) return undefined;
      const cover = (area: Rect, turn?: Turn) => covering(layer.mask, area, later, layout, turn);
      if (layer.kind === "group") {
        const { isolated, opacity, blend, changes } = layer;
        const effects = layout.effects(layer.effects);
        const mask = await cover(readByEffects(within, effects));
        const layers = await layOutAll(layer.layers, readByLayer(within, effects, changes));
        return { kind: "group", isolated, opacity, blend, changes, mask, effects, layers };
      }
      if (layer.kind === "adjustment") return { ...layer, mask: await cover(within) };
      if (layer.kind === "gradient") {
        return { ...layer, box: canvas, mask: await cover(canvas) };
      }
      const original = await sourceOf(layer);
      if (!original) return undefined;
      const source = layout.source(original);
      const { turn, frame } = source;
      const { opacity, blend, changes } = layer;
      let effects = layout.effects(outlinedApart(layer));
      // Blur, stroke and spread use a square aligned with the layer, and
      // colors change before the turn.
      if (turn && (changes || effects?.blur || effects?.stroke || effects?.innerGlow || effects?.outerGlow)) {
        const local = sourceBounds(within, turn);
        const base = draw({ ...source, turn: undefined }, readByLayer(local, effects, changes), later);
        if (!base) return undefined;
        const mask = await cover(readByEffects(local, effects), turn);
        const own = { ...base, opacity: 1, changes, frame, mask, effects };
        const box = lookBox(own, local);
        const area = box && clip(turnedBounds(box, turn), within);
        return (
          area && { kind: "turned", layer: own, box, turned: { turn, scaleX: 1, scaleY: 1, area }, opacity, blend }
        );
      }
      if (turn && effects?.shadow) {
        const { x, y } = rotatePoint(effects.shadow, { x: 0, y: 0 }, turn.angle);
        effects = { ...effects, shadow: { ...effects.shadow, x: Math.round(x), y: Math.round(y) } };
      }
      const placed = draw(source, readByLayer(within, effects, changes), later);
      if (!placed) return undefined;
      const mask = await cover(readByEffects(within, effects));
      return { ...placed, opacity, blend, changes, frame, mask, effects };
    };
    const layOutAll = async (layers: readonly StackLayer[], within: Rect): Promise<PixelNode[]> => {
      const nodes: PixelNode[] = [];
      for (const layer of layers) {
        const node = await layOut(layer, within);
        if (node) nodes.push(node);
      }
      return nodes;
    };
    const layers = await layOutAll(stack.layers, canvas);
    // Nothing is clear over white. So a deep PNG to trim is drawn in floats, as
    // an EXR is, and only laid over white and rounded once it is cut.
    const drawnAs: DeepExport | undefined =
      format?.type === "png" && asked?.trimmed ? { type: "exr", depth: 16, opaque: false } : format;
    const place = await drawingTurns.enter(drawingCost(width, height, layers, drawnAs), asked);
    const { threads } = place;
    try {
      for (const { pixels, read } of reads) {
        const { data } = await read();
        pixels.data = threads ? await sharedPixels(data) : data;
      }
      const data = await place.draw(() => composite(width, height, layers, { threads, scale }, drawnAs));
      // Encoding takes memory of its own, so the layers go first.
      layers.length = 0;
      reads.length = 0;
      const whole = { width, height, data };
      const picture = asked?.trimmed ? await trim(whole) : whole;
      if (!picture) return new Uint8Array();
      const { data: drawn, ...size } = picture;
      if (format?.type === "exr" && drawn instanceof Float32Array) {
        return await openExr({ ...size, data: drawn }, format.depth, format.opaque);
      }
      const channels = drawn instanceof Float32Array ? await toSixteenBits(drawn, format?.opaque) : drawn;
      const image = sharp(channels, { raw: { ...size, channels: 4 } });
      if (channels instanceof Uint16Array) image.toColourspace("rgb16");
      if (format?.opaque) image.removeAlpha();
      return await image.png().toBuffer();
    } finally {
      place.leave();
    }
  }
}

// Floats rounded to 16 bits in the memory they are in. A value takes half the
// room it had, so none is written over one still to be read.
async function toSixteenBits(from: Float32Array, opaque?: boolean): Promise<Uint16Array> {
  const to = new Uint16Array(from.buffer, from.byteOffset, from.length);
  for (let at = 0; at < from.length; at += 4 * SLICE) {
    if (at > 0) await handBack();
    roundPixels(from.subarray(at, at + 4 * SLICE), to.subarray(at, at + 4 * SLICE), opaque);
  }
  return to;
}

// Pixels moved to memory that threads share, where any other is copied to each
// of them. The library's memory is freed at once: a collector that runs late
// would hold every image twice.
async function sharedPixels(data: FileData): Promise<FileData> {
  const { buffer, byteOffset, byteLength } = data;
  const from = new Uint8Array(buffer, byteOffset, byteLength);
  const shared = new Uint8Array(new SharedArrayBuffer(byteLength));
  for (let at = 0; at < byteLength; at += 4 * SLICE) {
    if (at > 0) await handBack();
    shared.set(from.subarray(at, at + 4 * SLICE), at);
  }
  if (buffer instanceof ArrayBuffer && buffer.byteLength === byteLength) buffer.transfer(0);
  return data instanceof Uint16Array ? new Uint16Array(shared.buffer) : shared;
}

async function extract(image: Raster["image"], window: { left: number; top: number; width: number; height: number }) {
  const { data, info } = await image
    .extract(window)
    .toColourspace("srgb")
    .ensureAlpha()
    .raw({ depth: "uchar" })
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data };
}

// The same at 16 bits, of a deeper file.
async function extractDeep(
  image: Raster["image"],
  window: { left: number; top: number; width: number; height: number },
): Promise<Pixels<Uint16Array>> {
  const { data, info } = await image
    .extract(window)
    .ensureAlpha()
    .raw({ depth: "ushort" })
    .toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  return { width, height, data: new Uint16Array(data.buffer, data.byteOffset, data.length / 2) };
}

// Resolve the SVG's own aspect ratio and viewBox before the outer transform.
// Stretch must scale the whole viewport, including any empty space.
function transformedVector(
  content: VectorPicture | TextOutlines,
  size: { width: number; height: number },
  transform: string,
  area: Rect,
): string {
  const svg = "mediaType" in content ? svgAtSize(Buffer.from(content.data).toString("utf8"), size) : content.svg();
  const root = svg && readSvgRoot(svg);
  if (!root || !svg) throw new Error("Invalid SVG");
  const width = area.right - area.left;
  const height = area.bottom - area.top;
  return `${svg.slice(0, root.tag.start)}<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${area.left} ${area.top} ${width} ${height}"><g transform="${transform}">${svg.slice(root.tag.start)}</g></svg>`;
}

// What a layer's effects but its blur, which its mask comes after, read to
// draw the part in `within`.
function readByEffects(within: Rect, effects: Effects | undefined): Rect {
  return effects ? grow(within, effectNeeds({ ...effects, blur: undefined })) : within;
}

// A layer's effects but a stroke drawn along its outlines: any of a shape's,
// and the one along a text layer's letters.
function outlinedApart(layer: PictureLayer): Effects | undefined {
  const { kind, effects } = layer;
  if (!effects?.stroke) return effects;
  if (kind !== "shape" && (kind !== "text" || !linesLetters(effects.stroke, layer))) return effects;
  const { stroke: _outlined, ...rest } = effects;
  return Object.keys(rest).length ? rest : undefined;
}

// A box in whole pixels, at least one each way and inside the picture.
function pixels(box: RegionBox, width: number, height: number) {
  const left = Math.min(width - 1, Math.round(box[0] * width));
  const top = Math.min(height - 1, Math.round(box[1] * height));
  return {
    left,
    top,
    width: Math.max(1, Math.min(width - left, Math.round(box[2] * width))),
    height: Math.max(1, Math.min(height - top, Math.round(box[3] * height))),
  };
}

// A JPEG has no transparency, and the library turns clear parts black unless
// they are laid over a color first.
async function encode(
  image: import("sharp").Sharp,
  mediaType: InlineImageMediaType,
  { quality = 90, opaque = false }: EncodeOptions = {},
): Promise<InlinePicture> {
  const laid = opaque || mediaType === "image/jpeg" ? image.flatten({ background: "#ffffff" }) : image;
  const encoded =
    mediaType === "image/jpeg"
      ? laid.jpeg({ quality })
      : mediaType === "image/webp"
        ? laid.webp({ quality })
        : mediaType === "image/gif"
          ? laid.gif()
          : laid.png();
  return { mediaType, data: await encoded.toBuffer() };
}

// How wide a mention's characters are, in ems of the widest bold sans-serif
// the label may fall back on. The text is measured here, not by the font, so
// a label's box holds its widest likely spelling.
const NARROW = new Set("fijlrt_");
const WIDE = new Set("mw@");
const textWidth = (text: string) =>
  [...text].reduce((sum, char) => sum + (WIDE.has(char) ? 1.05 : NARROW.has(char) ? 0.5 : 0.72), 0);

const escapeXml = (text: string) => text.replace(/[<>&"']/g, (char) => `&#${char.charCodeAt(0)};`);

// Each box drawn on a picture `width` by `height`, its name on a label under
// its bottom left corner, or above its top one, or inside along its bottom,
// whichever first fits. Sizes follow the picture's longer side.
function boxesSvg(boxes: readonly NamedBox[], width: number, height: number): string {
  const unit = Math.max(width, height);
  const stroke = Math.max(2, Math.round(unit / 400));
  const font = Math.max(12, Math.round(unit / 56));
  const padding = Math.round(font * 0.35);
  const tall = font + 2 * padding;
  const gap = stroke * 2;
  const shapes = boxes.map(({ name, box }) => {
    const { left, top, width: wide, height: high } = pixels(box, width, height);
    const label = escapeXml(name);
    const long = Math.ceil(textWidth(name) * font) + 2 * padding;
    const x = Math.max(0, Math.min(width - long, left));
    const below = top + high + gap;
    const above = top - gap - tall;
    const y = below + tall <= height ? below : above >= 0 ? above : Math.max(0, top + high - tall - stroke);
    return [
      `<rect x="${left}" y="${top}" width="${wide}" height="${high}" fill="none" stroke="${EDGE}" stroke-width="${stroke + 2}"/>`,
      `<rect x="${left}" y="${top}" width="${wide}" height="${high}" fill="none" stroke="${BOX}" stroke-width="${stroke}"/>`,
      `<rect x="${x}" y="${y}" width="${long}" height="${tall}" rx="${padding}" fill="${BOX}"/>`,
      `<text x="${x + padding}" y="${y + padding + font * 0.82}" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-weight="700" font-size="${font}" fill="${INK}">${label}</text>`,
    ].join("");
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${shapes.join("")}</svg>`;
}
