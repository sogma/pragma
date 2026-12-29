// A text's solid follows the host's letters. An image or a shape is cut out
// along the outline of what it shows.
import type { CanvasLayerFont, CanvasTextOutlinesResponse } from "../../src/protocol/api.ts";
import { shapeAppearance } from "../../src/protocol/canvasExtrusion.ts";
import type { CanvasShapeLayer, CanvasTextLayer } from "../../src/protocol/canvasFile.ts";
import { shapeSvg, shapeViewport } from "../../src/protocol/canvasShape.ts";
import { fetchCanvasTextOutlines } from "../core/apiClient.ts";
import { glyphLoops } from "../lib/glyphLoops.ts";
import { cutImage, type ImageCut } from "../lib/imageCut.ts";
import { boxHeight, boxWidth, type PaintedImage } from "../lib/paint.ts";
import { paintedCanvas } from "../lib/paintedCanvas.ts";
import { IMAGE_UNITS, TEXT_UNITS, WIDEST_BEVEL } from "../lib/solidLimits.ts";
import type { ReadSolid, SolidSource } from "./objectDrawings.ts";

type Size = { width: number; height: number };

/** The image a layer shows. */
export interface SolidImage {
  /** Changes with its pixels. */
  version: string;
  /** Where the page shows it from, or what is painted on it in this window. */
  from: string | PaintedImage;
  /** A vector image's own size, which it is drawn anew for. */
  vector?: Size;
}

export interface LayerSolids {
  /** The letters of a text on the canvas at `canvas`, set in `font`'s file
   * where it names one. */
  text(canvas: string, layer: CanvasTextLayer, font: CanvasLayerFont | undefined): SolidSource;
  /** An image that its layer draws at the size `flat`, to be cut up to `bevel`
   * pixels wide. */
  image(name: string, image: SolidImage, flat: Size, bevel: number): SolidSource;
  /** The shape's fill and visible stroke together, before its other effects. */
  shape(layer: CanvasShapeLayer, bevel: number): SolidSource;
}

export interface LayerSolidsDeps {
  fetchOutlines: typeof fetchCanvasTextOutlines;
  loadImage(url: string): Promise<HTMLImageElement>;
  cut?: typeof cutImage;
}

// The sizes an image's longer side is meshed at. A few steps, not the size its
// layer has: each step of a drag would be another mesh.
const LADDER = [2700, 1900, 1400, 1000, 700, 500, 350, 250, 180, 125, 90, 64];
// How finely a vector image is drawn for its solid to be covered with.
const VECTOR_SIDE = 2048;
// Images cut out last, which a new size of their layer needs again.
const MAX_CUTS = 4;

function detail({ width, height }: Size, bevel: number) {
  const long = Math.max(width, height);
  const fine = Math.max(IMAGE_UNITS.least, Math.min(IMAGE_UNITS.most, long));
  const most = bevel > 0 ? (WIDEST_BEVEL * long) / bevel : Number.POSITIVE_INFINITY;
  const units =
    LADDER.findLast((step) => step >= fine && step <= most) ??
    LADDER.find((step) => step <= most) ??
    (LADDER.at(-1) as number);
  return { units, by: units / long, side: long > VECTOR_SIDE ? 2 * VECTOR_SIDE : VECTOR_SIDE };
}

function placed(
  { loops, cover }: ImageCut,
  flat: Size,
  by: number,
  frame?: Size & { x: number; y: number },
): ReadSolid {
  const width = flat.width * by;
  const height = flat.height * by;
  // A stroke can overhang its box, and a single arrowhead can shift the
  // drawing's middle. The pivot stays at the middle of the flat layer.
  const coverBox = frame && {
    x: (frame.x + (frame.width - flat.width) / 2) * by,
    y: -(frame.y + (frame.height - flat.height) / 2) * by,
    width: frame.width * by,
    height: frame.height * by,
  };
  const box = coverBox ?? { x: 0, y: 0, width, height };
  const across = box.width / cover.width;
  const down = box.height / cover.height;
  const outlines = loops.map((loop) => loop.map(({ x, y }) => ({ x: box.x + x * across, y: box.y + y * down })));
  return { shape: { loops: outlines, width, height, cover, coverBox }, flat };
}

/** Keep the same mesh detail for a layer whether its outlines came from
 * the canvas or a Flow's granted read. */
export function solidLetters(outlines: CanvasTextOutlinesResponse, flat: Size, size: number): ReadSolid {
  const by = Math.max(1, TEXT_UNITS / size);
  const loops = outlines ? glyphLoops(outlines, by) : [];
  return { shape: { loops, width: flat.width * by, height: flat.height * by }, flat };
}

export function createLayerSolids({ fetchOutlines, loadImage, cut = cutImage }: LayerSolidsDeps): LayerSolids {
  const cuts = new Map<string, Promise<ImageCut>>();

  function cutOf(key: string, read: () => Promise<ImageCut>): Promise<ImageCut> {
    const made = cuts.get(key) ?? read();
    // Used last, so it is let go last.
    cuts.delete(key);
    cuts.set(key, made);
    made.catch(() => cuts.get(key) === made && cuts.delete(key));
    for (const oldest of cuts.keys()) {
      if (cuts.size <= MAX_CUTS) break;
      cuts.delete(oldest);
    }
    return made;
  }

  async function cutOut({ from, vector }: SolidImage, side: number): Promise<ImageCut> {
    if (typeof from !== "string") return cut(paintedCanvas(from), boxWidth(from.frame), boxHeight(from.frame));
    const image = await loadImage(from);
    if (!vector) return cut(image, image.naturalWidth, image.naturalHeight);
    const by = side / Math.max(vector.width, vector.height);
    return cut(image, vector.width * by, vector.height * by);
  }

  return {
    text(canvas, layer, font) {
      const { text, size, lineHeight, tracking, width, align, fontFamily, weight, thicken } = layer;
      const set = { text, font: layer.font, fontFamily, weight, thicken, align, lineHeight, tracking };
      const like = JSON.stringify([canvas, font?.path, font?.version, set, width === undefined]);
      return {
        ...{ key: `${size}/${width}/${like}`, like, name: layer.name, flat: { letters: size } },
        async read() {
          // Its color covers the solid, so a new one needs no new letters.
          const setting = { ...set, size, width, color: "#000000" };
          const outlines = await fetchOutlines({ path: canvas, layer: setting }, new AbortController().signal);
          const flat = outlines
            ? { width: outlines.boxWidth, height: outlines.boxHeight }
            : { width: width ?? 1, height: size * lineHeight };
          return solidLetters(outlines, flat, size);
        },
      };
    },
    image(name, image, flat, bevel) {
      const { units, by, side } = detail(flat, bevel);
      const like = `${image.version}/${image.vector ? side : 0}`;
      return {
        ...{ key: `${(flat.width / flat.height).toFixed(4)}/${units}/${like}`, like, name, flat },
        async read() {
          return placed(await cutOf(like, () => cutOut(image, side)), flat, by);
        },
      };
    },
    shape(layer, bevel) {
      const { name, width, height } = layer;
      const flat = { width, height };
      const stroke = layer.stroke?.hidden ? undefined : layer.stroke;
      const frame = shapeViewport(layer, stroke);
      const { units, by, side } = detail(frame, bevel);
      const like = `shape/${shapeAppearance(layer)}`;
      const version = `${like}/${width}x${height}`;
      return {
        key: `${version}/${units}`,
        like,
        name,
        flat,
        async read() {
          const cut = await cutOf(version, () => {
            const from = `data:image/svg+xml,${encodeURIComponent(shapeSvg(layer, stroke))}`;
            return cutOut({ version, from, vector: frame }, side);
          });
          return placed(cut, flat, by, frame);
        },
      };
    },
  };
}

/** This window's own. */
export const layerSolids = createLayerSolids({
  fetchOutlines: fetchCanvasTextOutlines,
  async loadImage(url) {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  },
});
