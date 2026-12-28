// A layer mask's pixels as they are painted: a painted image of opaque greys,
// white where the layer shows, on the canvas's own pixel grid. Every pixel of
// every tile it holds is set, those past the frame to the edge's own, since a
// mask runs on past its picture. One flat white or black tile stands for all.
import { type AreaShape, areaBox } from "../../src/protocol/canvasArea.ts";
import type { LayerMask } from "../../src/protocol/canvasMask.ts";
import { rotatePoint } from "../../src/protocol/canvasTransform.ts";
import {
  beginStroke,
  boxHeight,
  boxWidth,
  clipBox,
  isPaintableSize,
  type PaintBox,
  type PaintedImage,
  readPixels,
  TILE,
  tileKey,
} from "./paint.ts";
import { maskOf } from "./paintedCanvas.ts";
import { boxOnImage, type PaintPlace } from "./paintPlace.ts";

interface Size {
  width: number;
  height: number;
}

export type MaskBox = Pick<LayerMask, "x" | "y" | "width" | "height" | "rotation">;

/** A mask's picture and where the canvas draws it. */
export interface PlacedMask {
  image: PaintedImage;
  box: MaskBox;
}

const TILE_PIXELS = TILE * TILE;
const flat = (value: number) => new Uint32Array(TILE_PIXELS).fill(grey(value));
const grey = (value: number) => (0xff000000 | (value * 0x010101)) >>> 0;
const WHITE = flat(255);
const BLACK = flat(0);
const shared = (tile: Uint32Array): Uint32Array => {
  const [first] = tile;
  const same = first === WHITE[0] ? WHITE : first === BLACK[0] ? BLACK : undefined;
  return same && isFlat(tile) ? same : tile;
};
// Tiles of greys that are neither, known so from an earlier look: a stroke
// starts from all of its mask's, and changes few.
const greys = new WeakSet<Uint32Array>();
const clamp = (n: number, least: number, most: number) => Math.max(least, Math.min(n, most));

function eachTile(frame: PaintBox, each: (key: number, box: PaintBox) => void): void {
  for (let row = Math.floor(frame.top / TILE); row * TILE < frame.bottom; row++) {
    for (let column = Math.floor(frame.left / TILE); column * TILE < frame.right; column++) {
      const [left, top] = [column * TILE, row * TILE];
      each(tileKey(column, row), { left, top, right: left + TILE, bottom: top + TILE });
    }
  }
}

/** What `pixel` says shows of a layer: its brightness, less what is clear. */
export function shownBy(pixel: number): number {
  const bright = 0.2126 * (pixel & 255) + 0.7152 * ((pixel >>> 8) & 255) + 0.0722 * ((pixel >>> 16) & 255);
  return Math.round((bright * (pixel >>> 24)) / 255);
}

const isGrey = (pixel: number) => pixel === grey(pixel & 255);

// Loops, not `every`: a photo's worth of pixels goes through at each first
// press on a mask, which a call for each of them would hold up.
function allGrey(tile: Uint32Array): boolean {
  for (let i = 0; i < TILE_PIXELS; i++) if (!isGrey(tile[i])) return false;
  return true;
}

function isFlat(tile: Uint32Array): boolean {
  const [first] = tile;
  for (let i = 1; i < TILE_PIXELS; i++) if (tile[i] !== first) return false;
  return true;
}

/** `image` as a mask's: each pixel the grey of what it shows. */
export function maskPixels({ frame, tiles }: PaintedImage): PaintedImage {
  const next = new Map<number, Uint32Array>();
  eachTile(frame, (key, box) => {
    const held = tiles.get(key);
    const inside = clipBox(box, frame);
    const whole = boxWidth(inside) === TILE && boxHeight(inside) === TILE;
    if (held && (held === WHITE || held === BLACK || (whole && greys.has(held)))) {
      next.set(key, held);
      return;
    }
    if (held && whole && allGrey(held)) {
      const tile = shared(held);
      greys.add(tile);
      next.set(key, tile);
      return;
    }
    if (!held) {
      next.set(key, BLACK);
      return;
    }
    const tile = new Uint32Array(TILE_PIXELS);
    for (let y = 0; y < TILE; y++) {
      const from = (clamp(y + box.top, inside.top, inside.bottom - 1) - box.top) * TILE - box.left;
      for (let x = 0; x < TILE; x++) {
        const pixel = held[from + clamp(x + box.left, inside.left, inside.right - 1)];
        tile[y * TILE + x] = isGrey(pixel) ? pixel : grey(shownBy(pixel));
      }
    }
    // The same tile where nothing changed: what else holds it is the same too.
    next.set(key, tile.every((pixel, index) => pixel === held[index]) ? held : shared(tile));
  });
  return { frame, tiles: next };
}

/** A mask that shows all of its layer, or none of it, over a canvas. */
export function flatMask(canvas: Size, shows: boolean): PlacedMask {
  const step = gridStep(canvas);
  const frame = { left: 0, top: 0, right: Math.ceil(canvas.width / step), bottom: Math.ceil(canvas.height / step) };
  const tiles = new Map<number, Uint32Array>();
  eachTile(frame, (key) => tiles.set(key, shows ? WHITE : BLACK));
  return { image: { frame, tiles }, box: { x: 0, y: 0, width: frame.right * step, height: frame.bottom * step } };
}

/** How many canvas pixels one of a mask's covers each way: one, but on a
 * canvas with more of them than a painted image holds. */
function gridStep({ width, height }: Size): number {
  let step = 1;
  while (!isPaintableSize(Math.ceil(width / step), Math.ceil(height / step))) step++;
  return step;
}

/** The mask with a pixel for each of the canvas's, over all of it, so a brush
 * paints as fine as the canvas is and wherever the layer shows. It looks as it
 * did: a mask that keeps its pixels gains only the edge's own around them, and
 * one scaled or turned with its layer is drawn anew. */
export function onCanvasGrid({ image, box }: PlacedMask, canvas: Size): PlacedMask {
  const step = gridStep(canvas);
  const { frame } = image;
  if (!box.rotation && box.width === boxWidth(frame) * step && box.height === boxHeight(frame) * step) {
    const past = (n: number) => Math.max(0, Math.ceil(n / step));
    const grown = {
      left: frame.left - past(box.x),
      top: frame.top - past(box.y),
      right: frame.right + past(canvas.width - box.x - box.width),
      bottom: frame.bottom + past(canvas.height - box.y - box.height),
    };
    if (isPaintableSize(boxWidth(grown), boxHeight(grown))) {
      return {
        image: runOn(image, grown),
        box: {
          x: box.x + (grown.left - frame.left) * step,
          y: box.y + (grown.top - frame.top) * step,
          width: boxWidth(grown) * step,
          height: boxHeight(grown) * step,
        },
      };
    }
  }
  const { image: blank, box: whole } = flatMask(canvas, false);
  return { image: redrawn(image, box, blank, step), box: whole };
}

// The image in a larger frame, its edge's pixels run on over the new room.
function runOn(image: PaintedImage, frame: PaintBox): PaintedImage {
  const was = image.frame;
  if (was.left === frame.left && was.top === frame.top && was.right === frame.right && was.bottom === frame.bottom) {
    return image;
  }
  const tiles = new Map<number, Uint32Array>();
  eachTile(frame, (key, box) => {
    const inside = clipBox(box, was);
    const held = image.tiles.get(key);
    if (held && (held === WHITE || held === BLACK || (boxWidth(inside) === TILE && boxHeight(inside) === TILE))) {
      tiles.set(key, held);
      return;
    }
    // One row and one column of its own at the least, for a tile past an edge.
    const near = {
      left: clamp(box.left, was.left, was.right - 1),
      top: clamp(box.top, was.top, was.bottom - 1),
      right: clamp(box.right, was.left + 1, was.right),
      bottom: clamp(box.bottom, was.top + 1, was.bottom),
    };
    const pixels = readPixels(image, near);
    const across = boxWidth(near);
    const tile = new Uint32Array(TILE_PIXELS);
    for (let y = 0; y < TILE; y++) {
      const from = (clamp(y + box.top, near.top, near.bottom - 1) - near.top) * across - near.left;
      for (let x = 0; x < TILE; x++) tile[y * TILE + x] = pixels[from + clamp(x + box.left, near.left, near.right - 1)];
    }
    tiles.set(key, shared(tile));
  });
  return { frame, tiles };
}

// `image` as the canvas shows it in `box`, into the frame of `blank`. Within
// the box each pixel is the mean of a few where the picture is finer.
function redrawn(image: PaintedImage, box: MaskBox, { frame }: PaintedImage, step: number): PaintedImage {
  const from = image.frame;
  const [across, down] = [boxWidth(from), boxHeight(from)];
  const pixels = readPixels(image, from);
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const toPicture = (x: number, y: number) => {
    const at = rotatePoint({ x, y }, center, -(box.rotation ?? 0));
    return { x: ((at.x - box.x) * across) / box.width, y: ((at.y - box.y) * down) / box.height };
  };
  const start = toPicture(0, 0);
  const right = toPicture(1, 0);
  const below = toPicture(0, 1);
  const [ax, ay] = [right.x - start.x, right.y - start.y];
  const [bx, by] = [below.x - start.x, below.y - start.y];
  const finer = Math.max(Math.hypot(ax, ay), Math.hypot(bx, by)) * step;
  const taps = clamp(Math.round(finer), 1, 8);
  const at = (x: number, y: number) => pixels[clamp(y, 0, down - 1) * across + clamp(x, 0, across - 1)] & 255;
  const value = (x: number, y: number) => {
    const [px, py] = [clamp(x - 0.5, 0, across - 1), clamp(y - 0.5, 0, down - 1)];
    const [left, top] = [Math.floor(px), Math.floor(py)];
    const [u, v] = [px - left, py - top];
    const upper = at(left, top) * (1 - u) + at(left + 1, top) * u;
    return upper * (1 - v) + (at(left, top + 1) * (1 - u) + at(left + 1, top + 1) * u) * v;
  };
  const tiles = new Map<number, Uint32Array>();
  eachTile(frame, (key, area) => {
    const tile = new Uint32Array(TILE_PIXELS);
    for (let row = 0; row < TILE; row++) {
      for (let column = 0; column < TILE; column++) {
        const [x, y] = [(area.left + column + 0.5) * step, (area.top + row + 0.5) * step];
        const [px, py] = [start.x + ax * x + bx * y, start.y + ay * x + by * y];
        let sum = 0;
        let count = 1;
        if (taps > 1 && px > -finer && py > -finer && px < across + finer && py < down + finer) {
          count = taps * taps;
          for (let tap = 0; tap < count; tap++) {
            const right = (((tap % taps) + 0.5) / taps - 0.5) * step;
            const under = ((Math.floor(tap / taps) + 0.5) / taps - 0.5) * step;
            sum += value(px + ax * right + bx * under, py + ay * right + by * under);
          }
        } else sum = value(px, py);
        tile[row * TILE + column] = grey(Math.round(sum / count));
      }
    }
    tiles.set(key, shared(tile));
  });
  return { frame, tiles };
}

/** The mask with what it shows and what it hides exchanged. */
export function invertedMask({ frame, tiles }: PaintedImage): PaintedImage {
  const next = new Map<number, Uint32Array>();
  for (const [key, tile] of tiles) {
    next.set(key, tile === WHITE ? BLACK : tile === BLACK ? WHITE : tile.map((pixel) => pixel ^ 0xffffff));
  }
  return { frame, tiles: next };
}

/** Where a mask on the canvas's grid lies, for a brush. It never grows under
 * one: it covers the canvas already. */
export function placeMask({ image: { frame }, box }: PlacedMask): PaintPlace {
  const pitch = box.width / boxWidth(frame);
  const [x, y] = [frame.left - box.x / pitch, frame.top - box.y / pitch];
  return {
    pitch: { x: pitch, y: pitch },
    toBrush: (point) => ({ x: point.x + x * pitch, y: point.y + y * pitch }),
    matrix: [1 / pitch, 0, 0, 1 / pitch, x, y],
    step: undefined,
  };
}

/** The mask showing its layer in all of `area`, or hiding it there. */
export function withArea(placed: PlacedMask, area: AreaShape, shows: boolean): PaintedImage | undefined {
  const { image } = placed;
  const place = placeMask(placed);
  const bounds = clipBox(boxOnImage(place, areaBox(area)), image.frame);
  const value = shows ? 255 : 0;
  // One press of a brush so wide that all of the area lies in its solid part.
  const stroke = beginStroke(image, {
    erase: false,
    color: [value, value, value],
    opacity: 1,
    hardness: 1,
    pitch: place.pitch,
    bounds,
    mask: maskOf(area, place.matrix),
  });
  const { x } = place.pitch;
  stroke.move({ x: bounds.left * x, y: bounds.top * x, radius: (boxWidth(bounds) + boxHeight(bounds) + 2) * x });
  return stroke.end();
}

// ---- The picture a browser draws ----

const HEADER = 54 + 1024;

/** A mask's picture for the stage, an uncompressed bitmap: it is made anew at
 * each step of a stroke, and packing it as a PNG would take longer than
 * painting it. A pixel of it is the mean of `side` × `side` of the mask's. */
export interface MaskSheet {
  readonly side: number;
  /** The pixels it covers, let out to whole cells. */
  readonly area: PaintBox;
  write(image: PaintedImage, box?: PaintBox): void;
  bitmap(): Blob;
}

export function createMaskSheet(frame: PaintBox, side: number): MaskSheet {
  const area = {
    left: Math.floor(frame.left / side) * side,
    top: Math.floor(frame.top / side) * side,
    right: Math.ceil(frame.right / side) * side,
    bottom: Math.ceil(frame.bottom / side) * side,
  };
  const across = boxWidth(area) / side;
  const down = boxHeight(area) / side;
  const line = Math.ceil(across / 4) * 4;
  const bytes = new Uint8Array(HEADER + line * down);
  const header = new DataView(bytes.buffer);
  header.setUint16(0, 0x424d);
  header.setUint32(2, bytes.length, true);
  header.setUint32(10, HEADER, true);
  header.setUint32(14, 40, true);
  header.setInt32(18, across, true);
  // Below zero: its rows run from the top down.
  header.setInt32(22, -down, true);
  header.setUint16(26, 1, true);
  header.setUint16(28, 8, true);
  header.setUint32(34, line * down, true);
  header.setUint32(46, 256, true);
  for (let value = 0; value < 256; value++) header.setUint32(54 + value * 4, value * 0x010101, true);

  function write({ tiles }: PaintedImage, box: PaintBox = area): void {
    const part = {
      left: Math.max(area.left, Math.floor(box.left / side) * side),
      top: Math.max(area.top, Math.floor(box.top / side) * side),
      right: Math.min(area.right, Math.ceil(box.right / side) * side),
      bottom: Math.min(area.bottom, Math.ceil(box.bottom / side) * side),
    };
    eachTile(part, (key, whole) => {
      const tile = tiles.get(key);
      const inside = clipBox(whole, part);
      const width = boxWidth(inside) / side;
      for (let top = inside.top; top < inside.bottom; top += side) {
        let to = HEADER + ((top - area.top) / side) * line + (inside.left - area.left) / side;
        if (!tile || tile === WHITE || tile === BLACK) {
          bytes.fill(tile === WHITE ? 255 : 0, to, to + width);
          continue;
        }
        let from = (top - whole.top) * TILE + inside.left - whole.left;
        for (let cell = 0; cell < width; cell++, from += side) {
          if (side === 1) {
            bytes[to++] = tile[from] & 255;
            continue;
          }
          let sum = 0;
          for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) sum += tile[from + y * TILE + x] & 255;
          bytes[to++] = Math.round(sum / (side * side));
        }
      }
    });
  }

  return { side, area, write, bitmap: () => new Blob([bytes], { type: "image/bmp" }) };
}
