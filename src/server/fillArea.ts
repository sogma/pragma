// The geometry of a canvas fill: which part of the canvas a model is sent and
// at what size, the mask that says where it may paint, and the clear edge
// Pragma gives what comes back. A model's masked edit answers with a whole
// opaque picture, so the layer's transparency is made here, from the area.
import { type AreaBox, type AreaShape, areaBox } from "../protocol/canvasArea.ts";
import type { Pixels } from "./compositing.ts";
import type { FillLimits } from "./modelSupport.ts";

/** The part of the canvas a fill sends, in canvas pixels, and the size it is
 * sent at. It can reach past the canvas, where there is nothing to draw. */
export interface FillWindow extends AreaBox {
  sent: { width: number; height: number };
}

// A model paints a little past its mask, up to about 16 pixels, and matches
// what it was sent by 48. The layer holds all it painted, then fades out
// where the two are alike. In pixels of the sent picture, at any size.
const SOLID = 16;
export const FADE_END = 48;
// What a model sees around the area at the least, in the same pixels.
const AROUND = 64;
// A side rounded to whole pixels must not pass a model's limit.
const HEADROOM = 0.95;
const GRAY = 128;
// Rows a pixel's coverage is read at.
const SUBROWS = 4;

/** What a fill of `area` sends of `ground`, the canvas and, on an infinite
 * one, wherever else the area lies: all of it where the model takes that
 * much, else as much around the area as fits at the canvas's own pixels.
 * Only an area too large for that is sent smaller, and only a picture under
 * the model's shortest side is sent larger. */
export function fillWindow(ground: AreaBox, area: AreaBox, limits: FillLimits): FillWindow {
  const pixels = limits.pixels * HEADROOM;
  const ratio = limits.ratio * HEADROOM;
  const shaped = (width: number, height: number) => ({
    width: Math.ceil(Math.max(width, height / ratio)),
    height: Math.ceil(Math.max(height, width / ratio)),
  });
  const whole = shaped(ground.width, ground.height);
  let size = whole;
  if (whole.width * whole.height > pixels) {
    const least = shaped(area.width, area.height);
    const around = (2 * AROUND) / scaleOf(least, pixels);
    const need = { width: Math.ceil(least.width + around), height: Math.ceil(least.height + around) };
    const side = Math.sqrt(pixels);
    let width = Math.min(ground.width, Math.max(need.width, side));
    let height = Math.min(ground.height, Math.max(need.height, side));
    if (width * height > pixels) height = Math.min(height, Math.max(need.height, pixels / width));
    if (width * height > pixels) width = Math.min(width, Math.max(need.width, pixels / height));
    size = shaped(Math.floor(width), Math.floor(height));
  }
  const { width, height } = size;
  const shrunk = Math.min(1, Math.sqrt(pixels / (width * height)));
  const short = limits.shortest / (Math.min(width, height) * shrunk);
  // Twice or three times the size keeps every edge on a whole pixel.
  const grown = Math.ceil(short) ** 2 * width * height <= pixels ? Math.ceil(short) : short;
  const scale = short > 1 ? shrunk * grown : shrunk;
  const sent = { width: Math.round(width * scale), height: Math.round(height * scale) };
  if (short > 1) {
    sent.width = Math.max(sent.width, limits.shortest);
    sent.height = Math.max(sent.height, limits.shortest);
  }
  return {
    x: placed(ground.x, ground.width, area.x + area.width / 2, width),
    y: placed(ground.y, ground.height, area.y + area.height / 2, height),
    width,
    height,
    sent,
  };
}

// How far an area shrinks for itself and what is around it, a fixed number of
// sent pixels a side, to come to `pixels`.
function scaleOf({ width, height }: { width: number; height: number }, pixels: number): number {
  const a = width * height;
  const b = 2 * AROUND * (width + height);
  const c = (2 * AROUND) ** 2 - pixels;
  return Math.min(1, (-b + Math.sqrt(b * b - 4 * a * c)) / (2 * a));
}

// Around the area's middle and inside the ground; around the ground's own
// middle where the window is the larger.
function placed(start: number, length: number, middle: number, size: number): number {
  if (size >= length) return start - Math.floor((size - length) / 2);
  return Math.min(start + length - size, Math.max(start, Math.round(middle - size / 2)));
}

/** How much of each sent pixel the area covers, from 0 to 1. */
export function areaCoverage(area: AreaShape, window: FillWindow): Float32Array {
  const { width, height } = window.sent;
  const across = width / window.width;
  const covered = new Float32Array(width * height);
  for (let row = 0; row < height * SUBROWS; row++) {
    const y = window.y + ((row + 0.5) / SUBROWS) * (window.height / height);
    const start = Math.floor(row / SUBROWS) * width;
    for (const [from, to] of spansAt(area, y)) {
      const left = Math.max(0, (from - window.x) * across);
      const right = Math.min(width, (to - window.x) * across);
      for (let x = Math.floor(left); x < right; x++) {
        covered[start + x] += Math.max(0, Math.min(right, x + 1) - Math.max(left, x)) / SUBROWS;
      }
    }
  }
  return covered.map((share) => Math.min(1, share));
}

// The parts of the row at `y` inside the area. A lasso that crosses itself
// holds everything it went around.
function spansAt(area: AreaShape, y: number): [number, number][] {
  if (area.kind !== "polygon") {
    const { x, width, height } = area;
    const from = (y - area.y) / height;
    if (from < 0 || from > 1) return [];
    if (area.kind === "rectangle") return [[x, x + width]];
    const half = Math.sqrt(Math.max(0, 1 - (2 * from - 1) ** 2)) * (width / 2);
    return [[x + width / 2 - half, x + width / 2 + half]];
  }
  const crossings: { x: number; turn: number }[] = [];
  area.points.forEach((a, index) => {
    const b = area.points[(index + 1) % area.points.length];
    if (a.y <= y === b.y <= y) return;
    crossings.push({ x: a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x), turn: b.y > a.y ? 1 : -1 });
  });
  crossings.sort((a, b) => a.x - b.x);
  const spans: [number, number][] = [];
  let turns = 0;
  crossings.forEach(({ x, turn }, index) => {
    if (turns !== 0) spans.push([crossings[index - 1].x, x]);
    turns += turn;
  });
  return spans;
}

/** The mask as a model takes one: white where it may paint, black elsewhere.
 * An area thinner than a pixel still marks the pixels it touches most. */
export function maskPixels(covered: Float32Array, { width, height }: { width: number; height: number }): Pixels {
  const most = covered.reduce((max, share) => Math.max(max, share), 0);
  const enough = Math.min(0.5, most);
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < covered.length; i++) {
    data.fill(covered[i] > 0 && covered[i] >= enough ? 255 : 0, i * 4, i * 4 + 3);
    data[i * 4 + 3] = 255;
  }
  return { width, height, data };
}

/** What a model is sent: `drawn`, the canvas beneath the new layer, at `x`,
 * `y`, over gray, since a model takes no clear pixels. */
export function sentPixels(
  { width, height }: { width: number; height: number },
  drawn: { pixels: Pixels; x: number; y: number } | undefined,
): { opaque: Pixels; alpha: Uint8Array } {
  const data = new Uint8Array(width * height * 4).fill(GRAY);
  const alpha = new Uint8Array(width * height);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  if (drawn) {
    const { pixels, x, y } = drawn;
    for (let row = 0; row < pixels.height; row++) {
      for (let column = 0; column < pixels.width; column++) {
        const from = (row * pixels.width + column) * 4;
        const at = (row + y) * width + column + x;
        const share = pixels.data[from + 3] / 255;
        for (let c = 0; c < 3; c++) data[at * 4 + c] = Math.round(pixels.data[from + c] * share + GRAY * (1 - share));
        alpha[at] = pixels.data[from + 3];
      }
    }
  }
  return { opaque: { width, height, data }, alpha };
}

/** How much of each pixel a model made the layer holds: all of the area, and
 * past it only as much as what lies beneath shows, fading out, so the gray a
 * clear part was sent as never lands on the canvas. */
export function layerAlpha(
  covered: Float32Array,
  beneath: Uint8Array,
  { sent: { width, height } }: FillWindow,
): Uint8Array {
  const distances = distancesFrom(covered, width, height);
  const alpha = new Uint8Array(width * height);
  for (let i = 0; i < alpha.length; i++) {
    const past = 1 - covered[i];
    alpha[i] = Math.round(255 * (covered[i] + past * fade(distances[i]) * (beneath[i] / 255)));
  }
  return alpha;
}

/** The layer cut from what a model made, and the picture of a mask of its
 * size where `shown` says how much of each pixel shows. Undefined when nothing
 * is left. */
export function cutLayer(
  made: Pixels,
  alpha: Uint8Array,
  window: FillWindow,
  shown?: Uint8Array,
): { pixels: Pixels; mask?: Pixels; place: AreaBox } | undefined {
  const { width, height } = made;
  let [left, top, right, bottom] = [width, height, 0, 0];
  for (let i = 0; i < alpha.length; i++) {
    if (alpha[i] === 0) continue;
    const x = i % width;
    const y = (i - x) / width;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + 1);
    bottom = Math.max(bottom, y + 1);
  }
  if (right <= left || bottom <= top) return undefined;
  const across = onCanvasPixels(left, right, width, window.width);
  const down = onCanvasPixels(top, bottom, height, window.height);
  const cut = { width: across.to - across.from, height: down.to - down.from };
  const data = new Uint8Array(cut.width * cut.height * 4);
  const mask = shown && new Uint8Array(data.length).fill(255);
  for (let row = 0; row < cut.height; row++) {
    for (let column = 0; column < cut.width; column++) {
      const from = (row + down.from) * width + column + across.from;
      const at = (row * cut.width + column) * 4;
      mask?.fill(shown?.[from] ?? 0, at, at + 3);
      if (alpha[from] === 0) continue;
      data.set(made.data.subarray(from * 4, from * 4 + 3), at);
      data[at + 3] = alpha[from];
    }
  }
  return {
    pixels: { ...cut, data },
    ...(mask && { mask: { ...cut, data: mask } }),
    place: { x: window.x + across.start, y: window.y + down.start, width: across.length, height: down.length },
  };
}

// A layer's place is in whole canvas pixels, so a cut grows to the nearest
// sent pixels that fall on them.
function onCanvasPixels(from: number, to: number, sent: number, canvas: number) {
  const start = Math.floor((from * canvas) / sent);
  const end = Math.min(canvas, Math.ceil((to * canvas) / sent));
  return {
    from: Math.round((start * sent) / canvas),
    to: Math.round((end * sent) / canvas),
    start,
    length: end - start,
  };
}

function fade(distance: number): number {
  const along = Math.min(1, Math.max(0, (distance - SOLID) / (FADE_END - SOLID)));
  return 1 - along * along * (3 - 2 * along);
}

// Each pixel's distance to the nearest one at least half covered, exact up to
// the fade's end and at least that beyond it.
function distancesFrom(covered: Float32Array, width: number, height: number): Float32Array {
  const far = FADE_END + 1;
  const down = new Uint8Array(width * height).fill(far);
  for (let x = 0; x < width; x++) {
    let since = far;
    for (let i = x; i < down.length; i += width) {
      since = covered[i] >= 0.5 ? 0 : Math.min(far, since + 1);
      down[i] = since;
    }
    since = far;
    for (let i = down.length - width + x; i >= 0; i -= width) {
      since = Math.min(down[i], since + 1);
      down[i] = since;
    }
  }
  const distances = new Float32Array(width * height).fill(far);
  for (let y = 0; y < height; y++) {
    const start = y * width;
    // Only what is near a row's nearest pixels can be nearer than the fade.
    const row = down.subarray(start, start + width);
    const first = row.findIndex((each) => each < far);
    if (first < 0) continue;
    const last = row.findLastIndex((each) => each < far);
    for (let x = Math.max(0, first - far); x < Math.min(width, last + far); x++) {
      let best = down[start + x] ** 2;
      const reach = Math.min(far, Math.ceil(Math.sqrt(best)));
      for (let by = 1; by <= reach && by * by < best; by++) {
        if (x >= by) best = Math.min(best, by * by + down[start + x - by] ** 2);
        if (x + by < width) best = Math.min(best, by * by + down[start + x + by] ** 2);
      }
      distances[start + x] = Math.sqrt(best);
    }
  }
  return distances;
}

/** The canvas's own box, grown on an infinite one to hold the area and what
 * is sent around it. */
export function fillGround(canvas: { width: number; height: number; infinite?: boolean }, area: AreaShape): AreaBox {
  const { width, height } = canvas;
  if (!canvas.infinite) return { x: 0, y: 0, width, height };
  const box = areaBox(area);
  const left = Math.min(0, Math.floor(box.x) - AROUND);
  const top = Math.min(0, Math.floor(box.y) - AROUND);
  const right = Math.max(width, Math.ceil(box.x + box.width) + AROUND);
  const bottom = Math.max(height, Math.ceil(box.y + box.height) + AROUND);
  return { x: left, y: top, width: right - left, height: bottom - top };
}
