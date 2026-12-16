// The image processor on sharp, the one module that imports an image library
// (imageProcessor.ts). sharp loads on first use, not at start, so a platform
// it has no build for still starts: each call rejects, and its caller sends
// the picture as it is.
import type { RegionBox } from "../protocol/pictureRegions.ts";
import { svgAtSize } from "../protocol/svgSize.ts";
import type { InlineImageMediaType, RasterImageMediaType } from "../protocol/types.ts";
import { composite, type Effects, effectNeeds, grow, type PixelNode, type Rect } from "./compositing.ts";
import type { ImageProcessor, InlinePicture, NamedBox, Picture, StackLayer, VectorPicture } from "./imageProcessor.ts";
import { textOutlines } from "./textOutlines.ts";

type Sharp = typeof import("sharp").default;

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

    // The math is compositing.ts's, so sharp only decodes each layer, sized
    // and then cut to the part inside the stack, or as far past it as the
    // effects on it and its groups read, and encodes the result. An extract
    // after a resize cuts the resized picture.
    async flatten(stack) {
      const sharp = await load();
      // A layer's picture at the size and place it is drawn at; text as the
      // part of its ink in `within`, which may reach past its box, its stroke
      // along its outlines drawn with it.
      const place = async (layer: Exclude<StackLayer, { kind: "group" } | { kind: "adjustment" }>, within: Rect) => {
        if (layer.kind === "text") {
          const stroke = layer.effects?.stroke;
          const outlined =
            stroke && stroke.position !== "inside" ? { ...stroke, position: stroke.position } : undefined;
          const drawn = await textOutlines(layer, outlined);
          if (!drawn) return undefined;
          const left = Math.max(drawn.left, within.left - layer.x);
          const top = Math.max(drawn.top, within.top - layer.y);
          const width = Math.min(drawn.left + drawn.width, within.right - layer.x) - left;
          const height = Math.min(drawn.top + drawn.height, within.bottom - layer.y) - top;
          if (width <= 0 || height <= 0) return undefined;
          const window = { left, top, width, height };
          const svg = { mediaType: "image/svg+xml" as const, data: new TextEncoder().encode(drawn.svg(window)) };
          const opened = await openVector(svg, window);
          return { image: opened.image, x: layer.x + left, y: layer.y + top, width, height };
        }
        const { picture } = layer;
        const opened =
          picture.mediaType === "image/svg+xml"
            ? await openVector(picture, { width: layer.width ?? 0, height: layer.height ?? 0 })
            : await open(picture);
        const width = layer.width ?? opened.width;
        const height = layer.height ?? opened.height;
        const image =
          width === opened.width && height === opened.height
            ? opened.image
            : opened.image.resize({ width, height, fit: "fill" });
        return { image, x: layer.x, y: layer.y, width, height };
      };
      const decode = async (layer: StackLayer, within: Rect): Promise<PixelNode | undefined> => {
        if (layer.opacity <= 0) return undefined;
        if (layer.kind === "group") {
          const { isolated, opacity, blend, effects } = layer;
          const reads = effects ? grow(within, effectNeeds(effects)) : within;
          const layers: PixelNode[] = [];
          for (const each of layer.layers) {
            const decoded = await decode(each, reads);
            if (decoded) layers.push(decoded);
          }
          return { kind: "group", isolated, opacity, blend, effects, layers };
        }
        if (layer.kind === "adjustment") return layer;
        const effects = layer.kind === "text" ? outlinedApart(layer.effects) : layer.effects;
        const reads = effects ? grow(within, effectNeeds(effects)) : within;
        const placed = await place(layer, reads);
        if (!placed) return undefined;
        const { image, x, y, width, height } = placed;
        const left = Math.max(reads.left, x);
        const top = Math.max(reads.top, y);
        const right = Math.min(reads.right, x + width);
        const bottom = Math.min(reads.bottom, y + height);
        if (right <= left || bottom <= top) return undefined;
        const { data, info } = await image
          .extract({ left: left - x, top: top - y, width: right - left, height: bottom - top })
          .toColourspace("srgb")
          .ensureAlpha()
          .raw({ depth: "uchar" })
          .toBuffer({ resolveWithObject: true });
        const pixels = { width: info.width, height: info.height, data };
        return { pixels, x: left, y: top, opacity: layer.opacity, blend: layer.blend, effects };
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
