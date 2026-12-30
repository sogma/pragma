// Where a layer draws its image on the canvas, for a brush that moves in
// canvas pixels over an image that may be scaled, stretched or turned.
import { type AreaShape, coveredRows } from "../../src/protocol/canvasArea.ts";
import { rotatePoint } from "../../src/protocol/canvasTransform.ts";
import type { EraserSettings } from "./brushSettings.ts";
import type { Point } from "./canvasArea.ts";
import { boxHeight, boxWidth, brushCoverage, cloneSource, type PaintBox, type PaintedImage } from "./paint.ts";

export interface CanvasRect extends Point {
  width: number;
  height: number;
}

/** A 2D context's `setTransform` numbers. */
export type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number];

export interface PaintPlace {
  /** The canvas pixels one image pixel covers each way. */
  pitch: { x: number; y: number };
  /** A point of the canvas as the brush counts it. */
  toBrush(point: Point): Point;
  /** From canvas pixels to image pixels. */
  matrix: Matrix;
  /** How many image pixels the frame grows by each way; undefined for an
   * image that can't. */
  step: { x: number; y: number } | undefined;
}

// The transparent pixels a frame may take on so the layer's size stays whole.
const MAX_STEP = 64;

const divisor = (a: number, b: number): number => (b ? divisor(b, a % b) : a);

// A layer's place and size are whole canvas pixels, so a scaled image grows
// only by steps that come out whole: at 50%, two at a time. Any other growth
// would scale what is painted already by a hair, once a stroke.
function growthStep(drawn: number, across: number): number | undefined {
  if (!Number.isInteger(drawn) || drawn <= 0) return undefined;
  const step = across / divisor(drawn, across);
  return step <= MAX_STEP ? step : undefined;
}

/** `drawn` is where the canvas draws the image, unrotated, `frame` the
 * image's own pixels. `free` says nothing but the layer's numbers places it. */
export function placePaint(drawn: CanvasRect, rotation: number, frame: PaintBox, free: boolean): PaintPlace {
  const center = { x: drawn.width / 2, y: drawn.height / 2 };
  const pitch = { x: drawn.width / boxWidth(frame), y: drawn.height / boxHeight(frame) };
  const toBrush = (point: Point) => {
    const { x, y } = rotatePoint({ x: point.x - drawn.x, y: point.y - drawn.y }, center, -rotation);
    return { x: x + frame.left * pitch.x, y: y + frame.top * pitch.y };
  };
  const toImage = (x: number, y: number) => {
    const point = toBrush({ x, y });
    return { x: point.x / pitch.x, y: point.y / pitch.y };
  };
  const from = toImage(0, 0);
  const across = toImage(1, 0);
  const down = toImage(0, 1);
  const steps = [growthStep(drawn.width, boxWidth(frame)), growthStep(drawn.height, boxHeight(frame))];
  const [x, y] = steps;
  return {
    pitch,
    toBrush,
    matrix: [across.x - from.x, across.y - from.y, down.x - from.x, down.y - from.y, from.x, from.y],
    step: free && !rotation && x && y ? { x, y } : undefined,
  };
}

/** An image not placed yet, its pixels the canvas's own. */
export const NEW_PAINT: PaintPlace = {
  pitch: { x: 1, y: 1 },
  toBrush: (point) => point,
  matrix: [1, 0, 0, 1, 0, 0],
  step: { x: 1, y: 1 },
};

/** Only the linear part maps a distance. Rotation and unequal scaling both
 * change which source pixel lies under the crosshair. */
export function cloneOffset({ matrix: [a, b, c, d] }: PaintPlace, offset: Point): Point {
  return { x: a * offset.x + c * offset.y, y: b * offset.x + d * offset.y };
}

/** Sample through the ring in screen order. A small brush on a scaled-down
 * layer can cover millions of image pixels. */
export function clonePixels(
  side: number,
  image: PaintedImage,
  place: PaintPlace,
  dab: { point: Point; offset: Point; bounds: PaintBox; brush: EraserSettings; selection?: AreaShape },
): Uint32Array<ArrayBuffer> {
  const { point, offset, brush, selection } = dab;
  const {
    pitch,
    matrix: [a, b, c, d],
  } = place;
  const center = place.toBrush(point);
  const source = cloneSource(image, cloneOffset(place, offset), dab.bounds);
  const { left, top, right, bottom } = source.bounds;
  const { size } = brush;
  const pixel = (pitch.x + pitch.y) / 2;
  const radius = (size + pixel) / 2;
  const step = size / side;
  const pixels = new Uint32Array(side * side);
  const row = (y: number, shares?: Float64Array) => {
    const dy = (y + 0.5) * step - size / 2;
    for (let x = 0; x < side; x++) {
      const dx = (x + 0.5) * step - size / 2;
      const px = Math.floor(center.x / pitch.x + a * dx + c * dy);
      const py = Math.floor(center.y / pitch.y + b * dx + d * dy);
      if (px < left || px >= right || py < top || py >= bottom) continue;
      const u = (px + 0.5) * pitch.x - center.x;
      const v = (py + 0.5) * pitch.y - center.y;
      const cover = Math.floor(brushCoverage(u * u + v * v, radius, brush.hardness / 100, pixel));
      if (!cover) continue;
      const color = source.at(px, py);
      const alpha = Math.round((color >>> 24) * (cover / 255) * (brush.opacity / 100) * (shares?.[x] ?? 1));
      if (alpha) pixels[y * side + x] = (alpha << 24) | (color & 0xffffff);
    }
  };
  if (selection) {
    const box = { x: point.x - size / 2, y: point.y - size / 2, width: size, height: size };
    coveredRows(selection, box, { width: side, height: side }, row);
  } else for (let y = 0; y < side; y++) row(y);
  return pixels;
}

/** The image pixels around a part of the canvas. */
export function boxOnImage({ matrix: [a, b, c, d, e, f] }: PaintPlace, rect: CanvasRect): PaintBox {
  const corners = [
    [rect.x, rect.y],
    [rect.x + rect.width, rect.y],
    [rect.x, rect.y + rect.height],
    [rect.x + rect.width, rect.y + rect.height],
  ];
  const across = corners.map(([x, y]) => a * x + c * y + e);
  const down = corners.map(([x, y]) => b * x + d * y + f);
  // A scale such as 1/3 leaves a whole edge a hair past its pixel.
  const hair = 1e-6;
  return {
    left: Math.floor(Math.min(...across) + hair),
    top: Math.floor(Math.min(...down) + hair),
    right: Math.ceil(Math.max(...across) - hair),
    bottom: Math.ceil(Math.max(...down) - hair),
  };
}

/** Where the canvas draws the image once its frame goes from `before` to
 * `after`, what was painted staying where it is. */
export function regrown(drawn: CanvasRect, { pitch }: PaintPlace, before: PaintBox, after: PaintBox): CanvasRect {
  return {
    x: Math.round(drawn.x + (after.left - before.left) * pitch.x),
    y: Math.round(drawn.y + (after.top - before.top) * pitch.y),
    width: Math.round(boxWidth(after) * pitch.x),
    height: Math.round(boxHeight(after) * pitch.y),
  };
}
