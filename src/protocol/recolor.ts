import type { Lut } from "./lutFile.ts";
import type { ColorChange } from "./pictureStack.ts";
import { type Vignette, vignetteDistance, vignetteShare } from "./vignette.ts";

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const UNIT = Float64Array.from({ length: 256 }, (_, i) => i / 255);

// Each writes the color at `at` in `from`, changed, into `to`. None writes a
// channel before reading those it needs, so `from` may be `to`.
type Recolor = (from: Uint8Array, to: Uint8Array, at: number) => void;

export function recolorFor(change: Exclude<ColorChange, { film: unknown }>, pixels: Rect, frame: Rect): Recolor {
  if ("vignette" in change) return darkenEdges(change.vignette, pixels, frame);
  if ("lut" in change) return lookUp(change.lut);
  if ("matrices" in change) return multiply(change.matrices);
  const [red, green, blue] = change.curves;
  return (from, to, at) => {
    to[at] = red[from[at]];
    to[at + 1] = green[from[at + 1]];
    to[at + 2] = blue[from[at + 2]];
  };
}

const byte = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 255);

const unit = (value: number) => Math.min(1, Math.max(0, value));

function multiply(matrices: readonly (readonly (readonly number[])[])[]): Recolor {
  return (from, to, at) => {
    let r = UNIT[from[at]];
    let g = UNIT[from[at + 1]];
    let b = UNIT[from[at + 2]];
    for (const [red, green, blue] of matrices) {
      const nextRed = unit(red[0] * r + red[1] * g + red[2] * b + red[3]);
      const nextGreen = unit(green[0] * r + green[1] * g + green[2] * b + green[3]);
      b = unit(blue[0] * r + blue[1] * g + blue[2] * b + blue[3]);
      r = nextRed;
      g = nextGreen;
    }
    to[at] = Math.round(r * 255);
    to[at + 1] = Math.round(g * 255);
    to[at + 2] = Math.round(b * 255);
  };
}

// Each pixel's center is measured from the middle of `frame`.
function darkenEdges(vignette: Vignette, pixels: Rect, frame: Rect): Recolor {
  const squares = (from: number, to: number, start: number, end: number) =>
    Float64Array.from({ length: to - from }, (_, i) => ((2 * (from + i + 0.5) - start - end) / (end - start)) ** 2);
  const size = { width: frame.right - frame.left, height: frame.bottom - frame.top };
  const across = squares(pixels.left, pixels.right, frame.left, frame.right);
  const down = squares(pixels.top, pixels.bottom, frame.top, frame.bottom);
  const width = across.length;
  const color = vignette.amount < 0 ? 0 : 255;
  const amount = Math.abs(vignette.amount) / 100;
  return (from, to, at) => {
    const index = at / 4;
    const row = Math.floor(index / width);
    const share =
      amount * vignetteShare(vignette, vignetteDistance(vignette, across[index - row * width], down[row], size));
    for (let c = 0; c < 3; c++) to[at + c] = Math.round(from[at + c] * (1 - share) + color * share);
  };
}

// Each 8-bit value of a channel placed in the cube's input range, one
// outside it taking the nearest edge's: the point below it along the axis,
// and how far it lies toward the next.
function axis(lut: Lut, channel: number): { below: Int32Array; toward: Float64Array } {
  const last = lut.size - 1;
  const min = lut.domainMin[channel];
  const span = lut.domainMax[channel] - min;
  const below = new Int32Array(256);
  const toward = new Float64Array(256);
  for (let value = 0; value < 256; value++) {
    const placed = Math.min(1, Math.max(0, (UNIT[value] - min) / span)) * last;
    const point = Math.min(Math.floor(placed), last - 1);
    below[value] = point;
    toward[value] = placed - point;
  }
  return { below, toward };
}

// The color between the eight points of the cube around it, weighed by how
// near each lies: trilinear, as a GPU reads the players' cube.
function lookUp(lut: Lut): Recolor {
  const { size, table } = lut;
  const [red, green, blue] = [0, 1, 2].map((channel) => axis(lut, channel));
  const greenStep = size * 3;
  const blueStep = size * size * 3;
  return (from, to, at) => {
    const r = from[at];
    const g = from[at + 1];
    const b = from[at + 2];
    const fr = red.toward[r];
    const fg = green.toward[g];
    const fb = blue.toward[b];
    const base = blue.below[b] * blueStep + green.below[g] * greenStep + red.below[r] * 3;
    for (let c = 0; c < 3; c++) {
      const p = base + c;
      const near = lerp(lerp(table[p], table[p + 3], fr), lerp(table[p + greenStep], table[p + greenStep + 3], fr), fg);
      const farBase = p + blueStep;
      const far = lerp(
        lerp(table[farBase], table[farBase + 3], fr),
        lerp(table[farBase + greenStep], table[farBase + greenStep + 3], fr),
        fg,
      );
      to[at + c] = byte(lerp(near, far, fb));
    }
  };
}

const lerp = (from: number, to: number, share: number) => from + (to - from) * share;
