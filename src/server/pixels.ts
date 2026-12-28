// Pixels and the boxes they lie in, for everything that draws or measures a
// canvas.

/** Pixels as RGBA, 8 bits a channel, not premultiplied, row by row. */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8Array;
}

/** Pixels with their top left corner at `x`, `y`. */
export interface Placed {
  pixels: Pixels;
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

/** The part of a picture in `within`, as pixels of its own. */
export function cut(placed: Placed, within: Rect): Placed | undefined {
  const area = clip(rectOf(placed), within);
  if (!area) return undefined;
  const { width, height } = sizeOf(area);
  const { width: stride, data: from } = placed.pixels;
  const data = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row++) {
    const at = ((area.top - placed.y + row) * stride + (area.left - placed.x)) * 4;
    data.set(from.subarray(at, at + width * 4), row * width * 4);
  }
  return { pixels: { width, height, data }, x: area.left, y: area.top };
}

/** About how many pixels are worked on before the thread is handed back, so
 * the server still answers while it draws on its own. */
export const SLICE = 1 << 20;
export const handBack = () => new Promise<void>((resolve) => setImmediate(resolve));
