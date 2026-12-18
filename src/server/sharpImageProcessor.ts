// The image processor on sharp, the one module that imports an image library
// (imageProcessor.ts). sharp loads on first use, not at start, so a platform
// it has no build for still starts: each call rejects, and its caller sends
// the picture as it is.
import { rotatePoint } from "../protocol/canvasTransform.ts";
import type { RegionBox } from "../protocol/pictureRegions.ts";
import { readSvgRoot, svgAtSize } from "../protocol/svgSize.ts";
import type { InlineImageMediaType, RasterImageMediaType } from "../protocol/types.ts";
import {
  clip,
  composite,
  type Effects,
  effectNeeds,
  grow,
  type PixelNode,
  type Placed,
  type Rect,
  withChanges,
  withEffects,
} from "./compositing.ts";
import type {
  ImageProcessor,
  InlinePicture,
  NamedBox,
  Picture,
  StackImage,
  StackLayer,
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
  content: Raster | VectorPicture | TextOutlines;
  turn?: Turn;
  frame?: StackImage["frame"];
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
      const turn = rotation ? layerTurn(layer, content.boxWidth, content.boxHeight, rotation, false) : undefined;
      return { box, content, turn };
    }
    const content = layer.picture.mediaType === "image/svg+xml" ? layer.picture : await open(layer.picture);
    const width = layer.width ?? ("width" in content ? content.width : 0);
    const height = layer.height ?? ("height" in content ? content.height : 0);
    const { frame } = layer;
    const turn = rotation
      ? layerTurn(layer, frame?.width ?? width, frame?.height ?? height, rotation, true)
      : undefined;
    return { box: { left: x, top: y, right: x + width, bottom: y + height }, content, turn, frame };
  };

  const draw = async ({ box, content, turn, frame }: Source, within: Rect): Promise<Placed | undefined> => {
    if (frame && !("svg" in content)) {
      const { left, top } = box;
      const area = clip({ left, top, right: left + frame.width, bottom: top + frame.height }, within);
      if (!area) return undefined;
      const native = { width: box.right - left, height: box.bottom - top };
      const fitted = fitBox(box, frame);
      if (frame.fit === "tile") {
        const raster = "mediaType" in content ? await openVector(content, native) : content;
        return tile(raster, fitted, area);
      }
      if ("mediaType" in content) {
        const visible = clip(fitted, area);
        if (!visible) return undefined;
        const scaleX = (fitted.right - fitted.left) / native.width;
        const scaleY = (fitted.bottom - fitted.top) / native.height;
        const transform = `translate(${fitted.left} ${fitted.top}) scale(${scaleX} ${scaleY})`;
        const svg = transformedVector(content, box, transform, visible);
        return draw({ box: visible, content: { mediaType: "image/svg+xml", data: Buffer.from(svg) } }, area);
      }
      return draw({ box: fitted, content }, area);
    }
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
    if (turn) {
      const { angle, center, offset } = turn;
      const transform = `translate(${offset.x} ${offset.y}) rotate(${angle} ${center.x} ${center.y}) translate(${box.left} ${box.top})`;
      svg = transformedVector(content, box, transform, area);
    } else if ("mediaType" in content) {
      const { image } = await openVector(content, { width, height });
      return { x: area.left, y: area.top, pixels: await extract(image, { left, top, ...window }) };
    } else {
      svg = content.svg({ left: content.left + left, top: content.top + top, ...window });
    }
    const { image } = await openVector({ mediaType: "image/svg+xml", data: Buffer.from(svg) }, window);
    return { x: area.left, y: area.top, pixels: await extract(image, { left: 0, top: 0, ...window }) };
  };

  return {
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

    async fit(picture, longest) {
      const { image } = await open(picture);
      const fitted = image.resize({ width: longest, height: longest, fit: "inside", withoutEnlargement: true });
      return encode(fitted, keptType(picture.mediaType));
    },

    async convert(picture, mediaType) {
      const { image } = await open(picture);
      return encode(image, mediaType);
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
          const reads = effects ? grow(within, effectNeeds(effects)) : within;
          const layers: PixelNode[] = [];
          for (const each of layer.layers) {
            const decoded = await decode(each, reads);
            if (decoded) layers.push(decoded);
          }
          return { kind: "group", isolated, opacity, blend, changes, effects, layers };
        }
        if (layer.kind === "adjustment") return layer;
        const source = await sourceOf(layer);
        if (!source) return undefined;
        const { turn } = source;
        const { opacity, blend, changes } = layer;
        let effects = layer.kind === "text" ? outlinedApart(layer.effects) : layer.effects;
        // Clip a replacement to the unturned frame. Stroke and spread use
        // a square aligned with the layer, and colors change before the turn.
        if (turn && (source.frame || changes || effects?.stroke || effects?.innerGlow || effects?.outerGlow)) {
          const local = sourceBounds(within, turn);
          const base = await draw({ ...source, turn: undefined }, effects ? grow(local, effectNeeds(effects)) : local);
          const changed = base && changes ? await withChanges(base, changes) : base;
          const drawn = changed && (effects ? await withEffects(changed, effects, local) : changed);
          const placed = drawn && (await rotatePixels(drawn, turn, within));
          return placed && { ...placed, opacity, blend };
        }
        if (turn && effects?.shadow) {
          const { x, y } = rotatePoint(effects.shadow, { x: 0, y: 0 }, turn.angle);
          effects = { ...effects, shadow: { ...effects.shadow, x: Math.round(x), y: Math.round(y) } };
        }
        const placed = await draw(source, effects ? grow(within, effectNeeds(effects)) : within);
        return placed && { ...placed, opacity, blend, changes, effects };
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

function fitBox(box: Rect, frame: NonNullable<StackImage["frame"]>): Rect {
  const { width, height, fit, anchor } = frame;
  const w = box.right - box.left;
  const h = box.bottom - box.top;
  const scale = fit === "tile" ? 1 : (fit === "fill" ? Math.max : Math.min)(width / w, height / h);
  const scaledWidth = fit === "stretch" ? width : Math.max(1, Math.round(w * scale));
  const scaledHeight = fit === "stretch" ? height : Math.max(1, Math.round(h * scale));
  const left = box.left + Math.round((width - scaledWidth) * anchor[0]);
  const top = box.top + Math.round((height - scaledHeight) * anchor[1]);
  return { left, top, right: left + scaledWidth, bottom: top + scaledHeight };
}

// Repeat only through the visible window. A clipped edge must not restart
// the pattern, even when the first visible pixel precedes the anchor tile.
async function tile(raster: Raster, box: Rect, area: Rect): Promise<Placed> {
  const width = area.right - area.left;
  const height = area.bottom - area.top;
  const axis = (offset: number, period: number, span: number) => {
    const start = ((offset % period) + period) % period;
    return start + span <= period ? { from: start, length: span, shift: 0 } : { from: 0, length: period, shift: start };
  };
  const x = axis(area.left - box.left, raster.width, width);
  const y = axis(area.top - box.top, raster.height, height);
  const source = await extract(raster.image, { left: x.from, top: y.from, width: x.length, height: y.length });
  if (!x.shift && !y.shift && source.width === width && source.height === height) {
    return { x: area.left, y: area.top, pixels: source };
  }
  const data = new Uint8Array(width * height * 4);
  const first = Math.min(width, source.width - x.shift);
  const next = Math.min(width - first, x.shift);
  for (let row = 0; row < Math.min(source.height, height); row++) {
    const start = ((row + y.shift) % source.height) * source.width * 4;
    const to = row * width * 4;
    data.set(source.data.subarray(start + x.shift * 4, start + (x.shift + first) * 4), to);
    if (next) data.set(source.data.subarray(start, start + next * 4), to + first * 4);
    for (let filled = first + next; filled < width; filled *= 2) {
      data.copyWithin(to + filled * 4, to, to + Math.min(filled, width - filled) * 4);
    }
  }
  for (let rows = source.height; rows < height; rows *= 2) {
    data.copyWithin(rows * width * 4, 0, rows * width * 4);
  }
  return { x: area.left, y: area.top, pixels: { width, height, data } };
}

// Resolve the SVG's own aspect ratio and viewBox before the outer transform.
// Stretch must scale the whole viewport, including any empty space.
function transformedVector(content: VectorPicture | TextOutlines, box: Rect, transform: string, area: Rect): string {
  const size = { width: box.right - box.left, height: box.bottom - box.top };
  const svg = "mediaType" in content ? svgAtSize(Buffer.from(content.data).toString("utf8"), size) : content.svg();
  const root = svg && readSvgRoot(svg);
  if (!root || !svg) throw new Error("Invalid SVG");
  const width = area.right - area.left;
  const height = area.bottom - area.top;
  return `${svg.slice(0, root.tag.start)}<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${area.left} ${area.top} ${width} ${height}"><g transform="${transform}">${svg.slice(root.tag.start)}</g></svg>`;
}

// A text layer's effects but a stroke drawn along its outlines.
function outlinedApart(effects: Effects | undefined): Effects | undefined {
  if (!effects?.stroke || effects.stroke.position === "inside") return effects;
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

async function encode(image: import("sharp").Sharp, mediaType: InlineImageMediaType): Promise<InlinePicture> {
  const encoded =
    mediaType === "image/jpeg"
      ? image.jpeg({ quality: 90 })
      : mediaType === "image/webp"
        ? image.webp({ quality: 90 })
        : mediaType === "image/gif"
          ? image.gif()
          : image.png();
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
