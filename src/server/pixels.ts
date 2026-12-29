// Pixels and the boxes they lie in, for everything that draws or measures a
// canvas.
import { zeros } from "./workingArrays.ts";

/** What pixels wait in: bytes, the 16 bits of a deeper file, or floats from 0
 * to 255 while they are worked on, so a byte and its float are the same
 * number. */
export type Channels = Uint8Array | Uint16Array | Float32Array;

/** What one step of 255 is in these values. */
export const stepIn = (data: Channels): number => (data instanceof Uint16Array ? 257 : 1);

/** Writes values into floats from 0 to 255, from the place `at`. */
export function toFloats(from: Channels, to: Float32Array, at = 0): void {
  const step = stepIn(from);
  if (step === 1) to.set(from, at);
  else for (let i = 0; i < from.length; i++) to[at + i] = from[i] / step;
}

/** Pixels as RGBA, not premultiplied, row by row. */
export interface Pixels<Data extends Channels = Uint8Array> {
  width: number;
  height: number;
  data: Data;
}

/** Pixels with their top left corner at `x`, `y`. */
export interface Placed<Data extends Channels = Channels> {
  pixels: Pixels<Data>;
  x: number;
  y: number;
}

/** A box in canvas pixels, its right and bottom edges excluded. */
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** How far past a box each way. */
export interface Margins {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const even = (n: number): Margins => ({ left: n, top: n, right: n, bottom: n });

export const sizeOf = (rect: Rect) => ({ width: rect.right - rect.left, height: rect.bottom - rect.top });

export const pixelsIn = (rect: Rect | undefined) => (rect ? sizeOf(rect).width * sizeOf(rect).height : 0);

export function rectOf({ pixels, x, y }: Placed): Rect {
  return { left: x, top: y, right: x + pixels.width, bottom: y + pixels.height };
}

export function grow(rect: Rect, by: Margins): Rect {
  return {
    left: rect.left - by.left,
    top: rect.top - by.top,
    right: rect.right + by.right,
    bottom: rect.bottom + by.bottom,
  };
}

export function clip(rect: Rect | undefined, within: Rect): Rect | undefined {
  if (!rect) return undefined;
  const left = Math.max(rect.left, within.left);
  const top = Math.max(rect.top, within.top);
  const right = Math.min(rect.right, within.right);
  const bottom = Math.min(rect.bottom, within.bottom);
  return right > left && bottom > top ? { left, top, right, bottom } : undefined;
}

export function union(a: Rect | undefined, b: Rect): Rect {
  if (!a) return b;
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  };
}

/** Clear pixels that cover `rect`, at the start of `memory` where it is given. */
export function blank(rect: Rect, memory?: Float32Array): Placed<Float32Array> {
  const { width, height } = sizeOf(rect);
  const values = width * height * 4;
  const data = memory ? memory.subarray(0, values).fill(0) : zeros(values);
  return { pixels: { width, height, data }, x: rect.left, y: rect.top };
}

/** The part of a picture in `within`, as pixels of its own. */
export function cut(placed: Placed, within: Rect): Placed<Float32Array> | undefined {
  const area = clip(rectOf(placed), within);
  if (!area) return undefined;
  const part = blank(area);
  const { width, height, data } = part.pixels;
  const { width: stride, data: from } = placed.pixels;
  for (let row = 0; row < height; row++) {
    const at = ((area.top - placed.y + row) * stride + (area.left - placed.x)) * 4;
    toFloats(from.subarray(at, at + width * 4), data, row * width * 4);
  }
  return part;
}

/** Round only the finished picture, halves up. A pixel that comes out clear
 * holds no color. Lay it over white before rounding for an opaque export. */
export function roundPixels(from: Float32Array, to: Uint8Array | Uint16Array, opaque = false): void {
  const step = stepIn(to);
  for (let at = 0; at < from.length; at += 4) {
    const coverage = opaque ? from[at + 3] / 255 : 1;
    const scale = step * coverage;
    const white = (1 - coverage) * 255 * step;
    const alpha = opaque ? 255 * step : Math.floor(from[at + 3] * step + 0.5);
    to[at] = alpha && Math.floor(from[at] * scale + white + 0.5);
    to[at + 1] = alpha && Math.floor(from[at + 1] * scale + white + 0.5);
    to[at + 2] = alpha && Math.floor(from[at + 2] * scale + white + 0.5);
    to[at + 3] = alpha;
  }
}

/** About how many pixels are worked on before the thread is handed back, so
 * the server still answers while it draws on its own. */
export const SLICE = 1 << 20;
export const handBack = () => new Promise<void>((resolve) => setImmediate(resolve));

// The box of the pixels that show, or undefined when none do. In floats, one
// shows where 16 bits would hold it, or the faint end of a blur would count.
async function shownBox({ width, height, data }: Pixels<Channels>): Promise<Rect | undefined> {
  const least = data instanceof Float32Array ? 0.5 / 257 : 1;
  const shows = (x: number, y: number) => data[(y * width + x) * 4 + 3] >= least;
  const box = { left: width, top: height, right: 0, bottom: 0 };
  for (let y = 0, seen = 0; y < height; y++, seen += width) {
    if (seen >= SLICE) {
      seen = 0;
      await handBack();
    }
    let first = 0;
    while (first < width && !shows(first, y)) first++;
    if (first === width) continue;
    let last = width - 1;
    while (!shows(last, y)) last--;
    box.left = Math.min(box.left, first);
    box.right = Math.max(box.right, last + 1);
    box.top = Math.min(box.top, y);
    box.bottom = y + 1;
  }
  return box.bottom ? box : undefined;
}

/** Cuts a picture to the pixels that show, over the memory it is in, or
 * undefined when none do. */
export async function trim({ width, height, data }: Pixels<Channels>): Promise<Pixels<Channels> | undefined> {
  const box = await shownBox({ width, height, data });
  if (!box) return undefined;
  const size = sizeOf(box);
  const row = size.width * 4;
  for (let y = 0, moved = 0; y < size.height; y++, moved += size.width) {
    if (moved >= SLICE) {
      moved = 0;
      await handBack();
    }
    const from = ((box.top + y) * width + box.left) * 4;
    data.copyWithin(y * row, from, from + row);
  }
  return { ...size, data: data.subarray(0, size.height * row) };
}
