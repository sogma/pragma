import { rotatedBox, rotatePoint, rotationAxes, rotationOffset } from "../protocol/canvasTransform.ts";
import { blank, clip, even, grow, handBack, type Placed, type Rect, SLICE, sizeOf, stepIn } from "./pixels.ts";

interface Point {
  x: number;
  y: number;
}

export interface Turn {
  angle: number;
  center: Point;
  offset: Point;
}

/** How pixels turn onto the canvas: how many of them lie along a canvas pixel
 * each way, and the box the turned picture is drawn in. */
export interface Turned {
  turn: Turn;
  scaleX: number;
  scaleY: number;
  area: Rect;
}

export function layerTurn(at: Point, width: number, height: number, angle: number, snap: boolean): Turn {
  const center = { x: at.x + width / 2, y: at.y + height / 2 };
  return { angle, center, offset: snap ? rotationOffset(width, height, angle) : { x: 0, y: 0 } };
}

// The ink, the clipping window and the layout box can all have different centers.
export function turnedBounds(box: Rect, { angle, center, offset }: Turn): Rect {
  const width = box.right - box.left;
  const height = box.bottom - box.top;
  const mid = rotatePoint({ x: box.left + width / 2, y: box.top + height / 2 }, center, angle);
  const x = mid.x - width / 2 + offset.x;
  const y = mid.y - height / 2 + offset.y;
  const turned = rotatedBox({ x, y, width, height }, angle, false);
  return { left: turned.x, top: turned.y, right: turned.x + turned.width, bottom: turned.y + turned.height };
}

export function sourceBounds(within: Rect, { angle, center, offset }: Turn): Rect {
  const box = turnedBounds(within, {
    angle: -angle,
    center: { x: center.x + offset.x, y: center.y + offset.y },
    offset: { x: -offset.x, y: -offset.y },
  });
  return angle % 90 === 0 ? box : grow(box, even(3));
}

function cubic(x: number): number {
  return x < 1 ? 1 + x * x * (1.5 * x - 2.5) : 2 + x * (-4 + x * (2.5 - 0.5 * x));
}

function lanczos(x: number): number {
  if (x >= 3) return 0;
  if (x === 0) return 1;
  const t = Math.PI * x;
  return (3 * Math.sin(t) * Math.sin(t / 3)) / (t * t);
}

// One set of weights for each fraction of a pixel. Enlarge with cubic
// interpolation and widen the Lanczos kernel on each shrinking axis.
const PHASES = 256;
function kernel(scale: number) {
  const spread = Math.max(1, scale);
  const radius = scale < 1 ? 2 : Math.ceil(3 * spread);
  const weight = scale < 1 ? cubic : lanczos;
  const taps = 2 * radius;
  const weights = new Float64Array((PHASES + 1) * taps);
  for (let i = 0; i <= PHASES; i++) {
    const at = i * taps;
    let total = 0;
    for (let j = 0; j < taps; j++) {
      const w = weight(Math.abs(j + 1 - radius - i / PHASES) / spread);
      weights[at + j] = w;
      total += w;
    }
    for (let j = 0; j < taps; j++) weights[at + j] /= total;
  }
  return { radius, taps, weights };
}

// A pixel's coverage at an edge is the area of its unit square on the
// inside. Projecting that square onto a layer axis gives a trapezoid.
function edgeCoverage(distance: number, wide: number, narrow: number): number {
  const end = (wide + narrow) / 2;
  if (distance >= end) return 1;
  if (distance <= -end) return 0;
  if (Math.abs(distance) <= end - narrow) return 0.5 + distance / wide;
  const tip = (end - Math.abs(distance)) ** 2 / (2 * wide * narrow);
  return distance < 0 ? tip : 1 - tip;
}

/** The part of a turned picture in `within`. Output pixel centers map
 * directly to the source, in one step for both axes and the turn, and are
 * counted from the corner of the whole turned area: from any other corner, a
 * center on the edge of a sample could round to the other side. */
export async function rotatePixels(
  source: Placed,
  { turn, scaleX, scaleY, area }: Turned,
  within: Rect,
): Promise<Placed<Float32Array> | undefined> {
  const part = clip(area, within);
  if (!part) return undefined;
  const { width: w, height: h, data: input } = source.pixels;
  const step = stepIn(input);
  const { width, height } = sizeOf(part);
  const drawn = blank(part);
  const { data } = drawn.pixels;
  const { center, offset, angle } = turn;
  const { cos, sin } = rotationAxes(angle);
  const wide = Math.max(Math.abs(cos), Math.abs(sin));
  const narrow = Math.min(Math.abs(cos), Math.abs(sin));
  const across = kernel(scaleX);
  const down = scaleX === scaleY ? across : kernel(scaleY);
  const columns = new Int32Array(across.taps);
  const dx = area.left + 0.5 - center.x - offset.x;
  const dy = area.top + 0.5 - center.y - offset.y;
  const x0 = center.x - source.x + cos * dx + sin * dy;
  const y0 = center.y - source.y - sin * dx + cos * dy;
  const exact = !narrow && scaleX === 1 && scaleY === 1 && Number.isInteger(x0 - 0.5) && Number.isInteger(y0 - 0.5);
  // A large reduction may read 144 samples per output pixel. Yield
  // between slices so other requests can run while the picture draws.
  const slice = exact ? SLICE : Math.floor(SLICE / (across.taps * down.taps));
  let remaining = slice;
  let to = 0;
  const [left, top] = [part.left - area.left, part.top - area.top];
  for (let row = top; row < top + height; row++) {
    const x = x0 + sin * row;
    const y = y0 + cos * row;
    for (let col = left; col < left + width; col++, to += 4) {
      if (--remaining === 0) {
        await handBack();
        remaining = slice;
      }
      const u = x + cos * col;
      const v = y - sin * col;
      if (exact) {
        const at = ((v - 0.5) * w + (u - 0.5)) * 4;
        data[to] = input[at] / step;
        data[to + 1] = input[at + 1] / step;
        data[to + 2] = input[at + 2] / step;
        data[to + 3] = input[at + 3] / step;
        continue;
      }
      const coverage =
        edgeCoverage(Math.min(u, w / scaleX - u), wide, narrow) *
        edgeCoverage(Math.min(v, h / scaleY - v), wide, narrow);
      if (coverage <= 0) continue;
      const sx = u * scaleX - 0.5;
      const sy = v * scaleY - 0.5;
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      const wx = Math.round((sx - ix) * PHASES) * across.taps;
      const wy = Math.round((sy - iy) * PHASES) * down.taps;
      for (let i = 0; i < across.taps; i++) columns[i] = Math.max(0, Math.min(w - 1, ix + i + 1 - across.radius)) * 4;
      // Weight premultiplied channels. Clear pixels may carry arbitrary RGB.
      let a = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let j = 0; j < down.taps; j++) {
        const line = Math.max(0, Math.min(h - 1, iy + j + 1 - down.radius)) * w * 4;
        const vertical = down.weights[wy + j];
        for (let i = 0; i < across.taps; i++) {
          const at = line + columns[i];
          const weight = input[at + 3] * across.weights[wx + i] * vertical;
          a += weight;
          r += input[at] * weight;
          g += input[at + 1] * weight;
          b += input[at + 2] * weight;
        }
      }
      if (a <= 0) continue;
      // Some weights are below 0, so a sum can lie outside what it sums.
      data[to] = held(r / a / step);
      data[to + 1] = held(g / a / step);
      data[to + 2] = held(b / a / step);
      data[to + 3] = coverage * Math.min(255, a / step);
    }
  }
  return drawn;
}

const held = (value: number) => Math.min(255, Math.max(0, value));
