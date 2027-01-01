import { rgbOf } from "./canvasColor.ts";
import { type ChannelCurves, curveAt } from "./curves.ts";
import { gradingRow } from "./gradingPixels.ts";
import type { Lut } from "./lutFile.ts";
import type { ColorChange } from "./pictureStack.ts";
import { type Vignette, vignetteDistance, vignetteShare } from "./vignette.ts";

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Midtone detail needs its neighborhood prepared before this pass. */
export type Recoloring = Exclude<ColorChange, { film: unknown }>;

/** What changed pixels are written to: floats from 0 to 255, or a browser's
 * own bytes, which round. A plain byte array would cut the decimals off. */
export type Drawn = Float32Array | Uint8ClampedArray;

/** Changes one row of `data` in place, from the value `at`: row `y` of the box
 * it was made for. Clear pixels keep what they hold. */
type RecolorRow = (data: Drawn, at: number, y: number) => void;

export function recolorFor(change: Recoloring, pixels: Rect, frame: Rect): RecolorRow {
  if ("vignette" in change) return tintEdges(change.vignette, pixels, frame);
  if ("grading" in change) {
    const row = gradingRow(change.grading, pixels.right - pixels.left);
    return (data, at) => row(data, at);
  }
  const values = (pixels.right - pixels.left) * 4;
  if ("lut" in change) return lookUp(change.lut, values);
  if ("matrices" in change) return multiply(change.matrices, values);
  return bend(change.curves, values);
}

const unit = (value: number) => Math.min(1, Math.max(0, value));

function bend(turns: readonly ChannelCurves[], values: number): RecolorRow {
  return (data, start) => {
    for (const [red, green, blue] of turns) {
      for (let at = start; at < start + values; at += 4) {
        if (data[at + 3] === 0) continue;
        data[at] = curveAt(red, data[at]);
        data[at + 1] = curveAt(green, data[at + 1]);
        data[at + 2] = curveAt(blue, data[at + 2]);
      }
    }
  };
}

function multiply(matrices: readonly (readonly (readonly number[])[])[], values: number): RecolorRow {
  return (data, start) => {
    for (let at = start; at < start + values; at += 4) {
      if (data[at + 3] === 0) continue;
      let r = data[at] / 255;
      let g = data[at + 1] / 255;
      let b = data[at + 2] / 255;
      for (const [red, green, blue] of matrices) {
        const nextRed = unit(red[0] * r + red[1] * g + red[2] * b + red[3]);
        const nextGreen = unit(green[0] * r + green[1] * g + green[2] * b + green[3]);
        b = unit(blue[0] * r + blue[1] * g + blue[2] * b + blue[3]);
        r = nextRed;
        g = nextGreen;
      }
      data[at] = r * 255;
      data[at + 1] = g * 255;
      data[at + 2] = b * 255;
    }
  };
}

// Each pixel's center is measured from the middle of `frame`.
function tintEdges(vignette: Vignette, pixels: Rect, frame: Rect): RecolorRow {
  const squares = (from: number, to: number, start: number, end: number) =>
    Float64Array.from({ length: to - from }, (_, i) => ((2 * (from + i + 0.5) - start - end) / (end - start)) ** 2);
  const size = { width: frame.right - frame.left, height: frame.bottom - frame.top };
  const across = squares(pixels.left, pixels.right, frame.left, frame.right);
  const down = squares(pixels.top, pixels.bottom, frame.top, frame.bottom);
  const color = rgbOf(vignette.color);
  const amount = vignette.amount / 100;
  return (data, start, y) => {
    for (let x = 0, at = start; x < across.length; x++, at += 4) {
      if (data[at + 3] === 0) continue;
      const share = amount * vignetteShare(vignette, vignetteDistance(vignette, across[x], down[y], size));
      for (let c = 0; c < 3; c++) data[at + c] = data[at + c] * (1 - share) + color[c] * share;
    }
  };
}

// How a channel's values fall on the cube's points along its axis, one
// outside the input range taking the nearest edge's.
function axis(lut: Lut, channel: number) {
  const last = lut.size - 1;
  const min = lut.domainMin[channel];
  const span = lut.domainMax[channel] - min;
  return (value: number) => unit((value / 255 - min) / span) * last;
}

// The color between the eight points of the cube around it, weighed by how
// near each lies: trilinear, as a GPU reads the players' cube.
function lookUp(lut: Lut, values: number): RecolorRow {
  const { size, table } = lut;
  const [red, green, blue] = [0, 1, 2].map((channel) => axis(lut, channel));
  const greenStep = size * 3;
  const blueStep = size * size * 3;
  // The point below a place, which has one above it even at the far edge.
  const below = (place: number) => Math.min(Math.floor(place), size - 2);
  return (data, start) => {
    for (let at = start; at < start + values; at += 4) {
      if (data[at + 3] === 0) continue;
      const r = red(data[at]);
      const g = green(data[at + 1]);
      const b = blue(data[at + 2]);
      const [ir, ig, ib] = [below(r), below(g), below(b)];
      const [fr, fg, fb] = [r - ir, g - ig, b - ib];
      const base = ib * blueStep + ig * greenStep + ir * 3;
      for (let c = 0; c < 3; c++) {
        const p = base + c;
        const near = lerp(
          lerp(table[p], table[p + 3], fr),
          lerp(table[p + greenStep], table[p + greenStep + 3], fr),
          fg,
        );
        const farBase = p + blueStep;
        const far = lerp(
          lerp(table[farBase], table[farBase + 3], fr),
          lerp(table[farBase + greenStep], table[farBase + greenStep + 3], fr),
          fg,
        );
        data[at + c] = unit(lerp(near, far, fb)) * 255;
      }
    }
  };
}

const lerp = (from: number, to: number, share: number) => from + (to - from) * share;
