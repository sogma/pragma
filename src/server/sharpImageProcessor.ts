// The image processor on sharp, the one module that imports an image library
// (imageProcessor.ts). sharp loads on first use, not at start, so a platform
// it has no build for still starts: each call rejects, and its caller sends
// the picture as it is.
import { vectorSize } from "../protocol/canvasCompile.ts";
import { shapeFrame, shapeReach, shapeSvg } from "../protocol/canvasShape.ts";
import { rotatePoint, scaledImage } from "../protocol/canvasTransform.ts";
import type { RegionBox } from "../protocol/pictureRegions.ts";
import { readSvgRoot, svgAtSize } from "../protocol/svgSize.ts";
import type { InlineImageMediaType, RasterImageMediaType } from "../protocol/types.ts";
import {
  type Coverage,
  clip,
  composite,
  type Effects,
  effectNeeds,
  grow,
  maskCoverage,
  maskReads,
  type PixelNode,
  type Placed,
  type Rect,
  readByLayer,
  withChanges,
  withMaskAndEffects,
} from "./compositing.ts";
import type {
  EncodeOptions,
  ImageProcessor,
  InlinePicture,
  NamedBox,
  Picture,
  StackLayer,
  StackMask,
  StackTextSetting,
  VectorPicture,
} from "./imageProcessor.ts";
import { layerTurn, rotatePixels, sourceBounds, type Turn, turnedBounds } from "./rotateLayer.ts";
import { type TextOutlines, textOutlines } from "./textOutlines.ts";

type Sharp = typeof import("sharp").default;

interface Raster {
  image: import("sharp").Sharp;
  width: number;
  height: number;
}

interface Source {
  box: Rect;
  /** The uncropped box that anchors Film and the vignette. */
  frame: Rect;
  content: Raster | VectorPicture | TextOutlines;
  turn?: Turn;
  native?: { width: number; height: number };
}

function outline(layer: StackTextSetting, preview = false) {
  const stroke = layer.effects?.stroke;
  const outlined = stroke && stroke.position !== "inside" ? { ...stroke, position: stroke.position } : undefined;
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
    const { autoOrient } = await image.metadata();
    return { image, width: autoOrient.width, height: autoOrient.height };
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
  const sourceOf = async (
    layer: Exclude<StackLayer, { kind: "group" } | { kind: "adjustment" }>,
  ): Promise<Source | undefined> => {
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
      const box = grow(frame, { left: by, top: by, right: by, bottom: by });
      const content = { mediaType: "image/svg+xml" as const, data: Buffer.from(shapeSvg(layer, effects?.stroke)) };
      const turn = rotation ? layerTurn(layer, width, height, rotation, true) : undefined;
      // With a native size only the part inside the picture is rasterized.
      return { box, frame, content, turn, native: { width: filled.width + 2 * by, height: filled.height + 2 * by } };
    }
    const content = layer.picture.mediaType === "image/svg+xml" ? layer.picture : await open(layer.picture);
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

  const draw = async ({ box, content, turn, native }: Source, within: Rect): Promise<Placed | undefined> => {
    const area = clip(turn ? turnedBounds(box, turn) : box, within);
    if (!area) return undefined;
    const width = box.right - box.left;
    const height = box.bottom - box.top;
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
      const pixels = await extract(image, { left, top, width: right - left, height: bottom - top });
      const source = { pixels, x: box.left + left / sx, y: box.top + top / sy };
      return turn ? rotatePixels(source, turn, area, sx, sy) : source;
    }
    const window = { width: area.right - area.left, height: area.bottom - area.top };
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
      return { x: area.left, y: area.top, pixels: await extract(image, { left, top, ...window }) };
    } else {
      svg = content.svg({ left: content.left + left, top: content.top + top, ...window });
    }
    const { image } = await openVector({ mediaType: "image/svg+xml", data: Buffer.from(svg) }, window);
    return { x: area.left, y: area.top, pixels: await extract(image, { left: 0, top: 0, ...window }) };
  };

  // What a layer's mask shows over `area`: of a turned layer, in the pixels it
  // has before its turn. A picture is drawn at its box's own size, so a turned
  // box is read between its pixels, as is one drawn smaller: a mask grows with
  // its layer well past what the canvas shows of it.
  const covering = async (mask: StackMask | undefined, area: Rect, turn?: Turn): Promise<Coverage | undefined> => {
    if (!mask) return undefined;
    const { picture, x, y, width, height, rotation = 0 } = mask;
    const held = Math.sqrt(MASK_PIXELS / (width * height));
    const within = (side: number) => Math.max(1, Math.round(side * Math.min(1, held, MASK_SIDE / side)));
    const size = { width: within(width), height: within(height) };
    const box = { left: x, top: y, right: x + size.width, bottom: y + size.height };
    const content = picture && (picture.mediaType === "image/svg+xml" ? picture : await open(picture));
    const native = content && "mediaType" in content ? size : undefined;
    const center = { x: x + width / 2, y: y + height / 2 };
    const whole = size.width === width && size.height === height;
    const straight = !rotation && !turn && whole;
    const turned = (px: number, py: number) => {
      const placed = turn ? rotatePoint({ x: px, y: py }, turn.center, turn.angle) : { x: px, y: py };
      const { x: dx, y: dy } = turn?.offset ?? { x: 0, y: 0 };
      const point = rotatePoint({ x: placed.x + dx, y: placed.y + dy }, center, -rotation);
      return { x: x + ((point.x - x) * size.width) / width, y: y + ((point.y - y) * size.height) / height };
    };
    const placed = { ...mask, turned: straight ? undefined : turned };
    // Only the part `area` reads, or the edge nearest to it, which runs on.
    const reads = maskReads(placed, area);
    const window = {
      left: Math.max(box.left, Math.min(box.right - 1, reads.left)),
      top: Math.max(box.top, Math.min(box.bottom - 1, reads.top)),
      right: Math.min(box.right, Math.max(box.left + 1, reads.right)),
      bottom: Math.min(box.bottom, Math.max(box.top + 1, reads.bottom)),
    };
    const drawn = content && (await draw({ box, frame: box, content, native }, window));
    return maskCoverage(drawn?.pixels, { ...placed, x: window.left, y: window.top }, area);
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

    // The math is compositing.ts's, so sharp only decodes each layer, sized
    // and then cut to the part inside the stack, or as far past it as the
    // effects on it and its groups read, and encodes the result. An extract
    // after a resize cuts the resized picture.
    async flatten(stack) {
      const sharp = await load();
      const decode = async (layer: StackLayer, within: Rect): Promise<PixelNode | undefined> => {
        if (layer.opacity <= 0) return undefined;
        if (layer.kind === "group") {
          const { isolated, opacity, blend, changes, effects } = layer;
          const mask = await covering(layer.mask, readByEffects(within, effects));
          const reads = readByLayer(within, effects, changes);
          const layers: PixelNode[] = [];
          for (const each of layer.layers) {
            const decoded = await decode(each, reads);
            if (decoded) layers.push(decoded);
          }
          return { kind: "group", isolated, opacity, blend, changes, mask, effects, layers };
        }
        if (layer.kind === "adjustment") return { ...layer, mask: await covering(layer.mask, within) };
        const source = await sourceOf(layer);
        if (!source) return undefined;
        const { turn, frame } = source;
        const { opacity, blend, changes } = layer;
        let effects = outlinedApart(layer);
        // Blur, stroke and spread use a square aligned with the layer, and
        // colors change before the turn.
        if (turn && (changes || effects?.blur || effects?.stroke || effects?.innerGlow || effects?.outerGlow)) {
          const local = sourceBounds(within, turn);
          const base = await draw({ ...source, turn: undefined }, readByLayer(local, effects, changes));
          const changed = base && changes ? await withChanges(base, changes, frame) : base;
          const mask = await covering(layer.mask, readByEffects(local, effects), turn);
          const drawn = changed && (await withMaskAndEffects(changed, { mask, effects }, local));
          const placed = drawn && (await rotatePixels(drawn, turn, within));
          return placed && { ...placed, opacity, blend };
        }
        if (turn && effects?.shadow) {
          const { x, y } = rotatePoint(effects.shadow, { x: 0, y: 0 }, turn.angle);
          effects = { ...effects, shadow: { ...effects.shadow, x: Math.round(x), y: Math.round(y) } };
        }
        const placed = await draw(source, readByLayer(within, effects, changes));
        const mask = placed && (await covering(layer.mask, readByEffects(within, effects)));
        return placed && { ...placed, opacity, blend, changes, frame, mask, effects };
      };
      const canvas = { left: 0, top: 0, right: stack.width, bottom: stack.height };
      const layers: PixelNode[] = [];
      for (const layer of stack.layers) {
        const decoded = await decode(layer, canvas);
        if (decoded) layers.push(decoded);
      }
      const data = await composite(stack.width, stack.height, layers);
      const raw = { width: stack.width, height: stack.height, channels: 4 as const };
      return { mediaType: "image/png", data: await sharp(data, { raw }).png().toBuffer() };
    },
  };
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
// and a text layer's outside or centered.
function outlinedApart({ kind, effects }: Exclude<StackLayer, { kind: "adjustment" }>): Effects | undefined {
  if (!effects?.stroke) return effects;
  if (kind !== "shape" && (kind !== "text" || effects.stroke.position === "inside")) return effects;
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

// What a crop or a marked copy is encoded as: a photo stays a JPEG, a WebP
// or an AVIF becomes a WebP, a type a model takes; anything else becomes a
// PNG, which keeps clear parts clear, a GIF's included.
function keptType(from: RasterImageMediaType): InlineImageMediaType {
  if (from === "image/jpeg") return "image/jpeg";
  return from === "image/webp" || from === "image/avif" ? "image/webp" : "image/png";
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
