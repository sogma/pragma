// A painted image, held as tiles, and the strokes that change one. A tile
// is never written once an image holds it: a version shares every tile its
// stroke left alone with the version before, so an Undo step costs what the
// stroke touched, and a version can be encoded while the next is painted.

/** A tile's side, in pixels. */
export const TILE = 64;
/** The most pixels one painted image holds, 160 MB of them. */
const MAX_PAINTED_PIXELS = 40_000_000;
/** The longest side every browser's <canvas> can show. */
const MAX_PAINTED_SIDE = 16_384;

const TILE_PIXELS = TILE * TILE;

/** Pixels `left` to `right`, `right` itself left out. */
export interface PaintBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** One version of an image. Its pixels are counted from where the first
 * version's top-left corner was, so a frame that grew left or up starts
 * below zero and the tiles stay where they are. */
export interface PaintedImage {
  frame: PaintBox;
  /** RGBA as `ImageData` holds it, by `tileKey`. A missing one is empty. */
  tiles: ReadonlyMap<number, Uint32Array>;
}

/** Where the brush is, in canvas pixels from the image's first corner, along
 * the image's own sides. */
export interface BrushPoint {
  x: number;
  y: number;
  radius: number;
}

export interface StrokeOptions {
  erase: boolean;
  color: readonly [number, number, number];
  /** Source minus destination in image pixels, sampled before the stroke. */
  clone?: { x: number; y: number };
  /** 0 to 1. The most a stroke changes a pixel, however often it crosses it. */
  opacity: number;
  /** 0 to 1: how much of the radius is solid. */
  hardness: number;
  /** The canvas pixels one image pixel covers each way. */
  pitch: { x: number; y: number };
  /** Where the stroke may draw. */
  bounds: PaintBox;
  /** How many pixels the frame grows by each way; one when left out. */
  step?: { x: number; y: number };
  /** How much of each pixel of the tile at `left`, `top` may change, 0 to
   * 255; undefined for all of it. */
  mask?(left: number, top: number): Uint8Array | undefined;
}

export interface BrushStroke {
  /** The image with the stroke so far, as of the last `draw`. */
  readonly live: PaintedImage;
  /** Whether it reached past the largest image there can be. */
  readonly cut: boolean;
  /** The brush moved here, or first touched down here. */
  move(point: BrushPoint): void;
  /** The brush left at its last point, which the stroke now reaches: a last
   * `draw` shows it. */
  lift(): void;
  /** Brings `live` up to date, and says which pixels changed. */
  draw(): PaintBox | undefined;
  /** The version the stroke made; undefined when it changed no pixel. */
  end(): PaintedImage | undefined;
}

interface StrokeTile {
  left: number;
  top: number;
  before: Uint32Array | undefined;
  now: Uint32Array;
  cover: Uint8Array;
  mask: Uint8Array | undefined;
  /** Every pixel is covered as much as it can be. */
  full: boolean;
  stale: boolean;
}

const KEY_SPAN = 65_536;
/** What a tile goes by, counted in tiles from the first version's corner. */
export const tileKey = (column: number, row: number) => (row + KEY_SPAN / 2) * KEY_SPAN + column + KEY_SPAN / 2;
const tileLeft = (key: number) => ((key % KEY_SPAN) - KEY_SPAN / 2) * TILE;
const tileTop = (key: number) => (Math.floor(key / KEY_SPAN) - KEY_SPAN / 2) * TILE;

export const boxWidth = (box: PaintBox) => box.right - box.left;
export const boxHeight = (box: PaintBox) => box.bottom - box.top;
export const isEmpty = (box: PaintBox) => box.right <= box.left || box.bottom <= box.top;

export function joinBoxes(a: PaintBox, b: PaintBox): PaintBox {
  if (isEmpty(a)) return b;
  if (isEmpty(b)) return a;
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  };
}

export function clipBox(a: PaintBox, b: PaintBox): PaintBox {
  return {
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  };
}

/** Whether an image this size can be painted on. */
export function isPaintableSize(width: number, height: number): boolean {
  return width * height <= MAX_PAINTED_PIXELS && Math.max(width, height) <= MAX_PAINTED_SIDE;
}

const tileBox = (left: number, top: number): PaintBox => ({ left, top, right: left + TILE, bottom: top + TILE });

export const EMPTY_IMAGE: PaintedImage = { frame: { left: 0, top: 0, right: 0, bottom: 0 }, tiles: new Map() };

/** The image whose pixels are `data`, row by row. */
export function paintedImage(data: Uint32Array, width: number, height: number): PaintedImage {
  const tiles = new Map<number, Uint32Array>();
  for (let top = 0; top < height; top += TILE) {
    for (let left = 0; left < width; left += TILE) {
      const tile = new Uint32Array(TILE_PIXELS);
      const across = Math.min(TILE, width - left);
      let any = 0;
      for (let y = 0; y < Math.min(TILE, height - top); y++) {
        const from = (top + y) * width + left;
        for (let x = 0; x < across; x++) any |= tile[y * TILE + x] = data[from + x];
      }
      if (any) tiles.set(tileKey(left / TILE, top / TILE), tile);
    }
  }
  return { frame: { left: 0, top: 0, right: width, bottom: height }, tiles };
}

/** The pixels of `box`, row by row. */
export function readPixels({ tiles }: PaintedImage, box: PaintBox): Uint32Array<ArrayBuffer> {
  const width = boxWidth(box);
  const pixels = new Uint32Array(width * boxHeight(box));
  for (let row = Math.floor(box.top / TILE); row * TILE < box.bottom; row++) {
    for (let column = Math.floor(box.left / TILE); column * TILE < box.right; column++) {
      const tile = tiles.get(tileKey(column, row));
      if (!tile) continue;
      const part = clipBox(tileBox(column * TILE, row * TILE), box);
      for (let y = part.top; y < part.bottom; y++) {
        const from = (y - row * TILE) * TILE - column * TILE;
        pixels.set(tile.subarray(from + part.left, from + part.right), (y - box.top) * width + part.left - box.left);
      }
    }
  }
  return pixels;
}

/** How many times over `meanPixels` can halve an image. */
export const MAX_HALVINGS = 4;

/** `box`, let out to whole cells of `side` pixels. */
export const wholeCells = (box: PaintBox, side: number): PaintBox => ({
  left: Math.floor(box.left / side) * side,
  top: Math.floor(box.top / side) * side,
  right: Math.ceil(box.right / side) * side,
  bottom: Math.ceil(box.bottom / side) * side,
});

/** The pixels of `box`, whole cells, halved `halvings` times over: each the
 * mean of its cell, clear pixels left out of its color. */
export function meanPixels(image: PaintedImage, box: PaintBox, halvings: number): Uint32Array<ArrayBuffer> {
  if (!halvings) return readPixels(image, box);
  const side = 1 << halvings;
  const count = side * side;
  const width = boxWidth(box) / side;
  const means = new Uint32Array((width * boxHeight(box)) / side);
  for (let row = Math.floor(box.top / TILE); row * TILE < box.bottom; row++) {
    for (let column = Math.floor(box.left / TILE); column * TILE < box.right; column++) {
      const tile = image.tiles.get(tileKey(column, row));
      if (!tile) continue;
      const part = clipBox(tileBox(column * TILE, row * TILE), box);
      for (let top = part.top; top < part.bottom; top += side) {
        for (let left = part.left; left < part.right; left += side) {
          const corner = (top - row * TILE) * TILE + left - column * TILE;
          means[((top - box.top) / side) * width + (left - box.left) / side] = meanOf(tile, corner, side, count);
        }
      }
    }
  }
  return means;
}

function meanOf(tile: Uint32Array, corner: number, side: number, count: number): number {
  let redBlue = 0;
  let green = 0;
  let alpha = 0;
  for (let from = corner; from < corner + side * TILE; from += TILE) {
    for (let i = from; i < from + side; i++) {
      const pixel = tile[i];
      // Two sums in one number: a cell is too small for either to overflow.
      redBlue += pixel & 0xff00ff;
      green += (pixel >>> 8) & 255;
      alpha += pixel >>> 24;
    }
  }
  if (!alpha) return 0;
  if (alpha === 255 * count) {
    const red = Math.round((redBlue % 65536) / count);
    const blue = Math.round(Math.floor(redBlue / 65536) / count);
    return ((255 << 24) | (blue << 16) | (Math.round(green / count) << 8) | red) >>> 0;
  }
  let red = 0;
  let blue = 0;
  green = 0;
  for (let from = corner; from < corner + side * TILE; from += TILE) {
    for (let i = from; i < from + side; i++) {
      const pixel = tile[i];
      const own = pixel >>> 24;
      red += (pixel & 255) * own;
      green += ((pixel >>> 8) & 255) * own;
      blue += ((pixel >>> 16) & 255) * own;
    }
  }
  const color = (Math.round(blue / alpha) << 16) | (Math.round(green / alpha) << 8) | Math.round(red / alpha);
  return ((Math.round(alpha / count) << 24) | color) >>> 0;
}

/** The part of either image that may look different in the other. */
export function changedBox(a: PaintedImage, b: PaintedImage): PaintBox | undefined {
  let changed: PaintBox | undefined;
  const add = (key: number) => {
    const box = tileBox(tileLeft(key), tileTop(key));
    changed = changed ? joinBoxes(changed, box) : box;
  };
  for (const [key, tile] of a.tiles) if (b.tiles.get(key) !== tile) add(key);
  for (const key of b.tiles.keys()) if (!a.tiles.has(key)) add(key);
  return changed;
}

/** Whether a tile of `box` isn't the same one in both images. */
export function tilesDiffer(a: PaintedImage, b: PaintedImage, box: PaintBox): boolean {
  for (let row = Math.floor(box.top / TILE); row * TILE < box.bottom; row++) {
    for (let column = Math.floor(box.left / TILE); column * TILE < box.right; column++) {
      const key = tileKey(column, row);
      if (a.tiles.get(key) !== b.tiles.get(key)) return true;
    }
  }
  return false;
}

/** The bytes `image` holds that `before` doesn't. One tile can stand in many
 * places. */
export function addedBytes(image: PaintedImage, before?: PaintedImage): number {
  const tiles = new Set<Uint32Array>();
  for (const [key, tile] of image.tiles) if (before?.tiles.get(key) !== tile) tiles.add(tile);
  return tiles.size * TILE_PIXELS * 4;
}

function pixelAt(tiles: PaintedImage["tiles"], x: number, y: number): number {
  const column = Math.floor(x / TILE);
  const row = Math.floor(y / TILE);
  return tiles.get(tileKey(column, row))?.[(y - row * TILE) * TILE + x - column * TILE] ?? 0;
}

/** The image shrunk to fit `side`, each pixel the mean of a few it covers. */
export function shrunkPixels(image: PaintedImage, side: number) {
  const { frame, tiles } = image;
  const across = boxWidth(frame);
  const down = boxHeight(frame);
  const scale = Math.max(1, Math.max(across, down) / side);
  const width = Math.max(1, Math.round(across / scale));
  const height = Math.max(1, Math.round(down / scale));
  const data = new Uint8ClampedArray(width * height * 4);
  const steps = Math.min(4, Math.ceil(scale));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let red = 0;
      let green = 0;
      let blue = 0;
      let alpha = 0;
      for (let step = 0; step < steps * steps; step++) {
        const px = frame.left + Math.floor(((x + ((step % steps) + 0.5) / steps) * across) / width);
        const py = frame.top + Math.floor(((y + (Math.floor(step / steps) + 0.5) / steps) * down) / height);
        const pixel = pixelAt(tiles, px, py);
        const own = pixel >>> 24;
        red += (pixel & 255) * own;
        green += ((pixel >>> 8) & 255) * own;
        blue += ((pixel >>> 16) & 255) * own;
        alpha += own;
      }
      if (alpha) data.set([red / alpha, green / alpha, blue / alpha, alpha / (steps * steps)], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

const between = (a: BrushPoint, b: BrushPoint, at: number): BrushPoint => ({
  x: a.x + (b.x - a.x) * at,
  y: a.y + (b.y - a.y) * at,
  radius: a.radius + (b.radius - a.radius) * at,
});

/** Round the distance once so the preview and every dab sample the same grid. */
export function cloneSource(before: PaintedImage, offset: { x: number; y: number }, bounds: PaintBox) {
  const x = Math.round(offset.x);
  const y = Math.round(offset.y);
  const { left, top, right, bottom } = before.frame;
  return {
    x,
    y,
    bounds: clipBox(bounds, { left: left - x, top: top - y, right: right - x, bottom: bottom - y }),
    at: (px: number, py: number) => pixelAt(before.tiles, px + x, py + y),
  };
}

/** Coverage at a squared distance, allowing at least one pixel for the edge. */
export function brushCoverage(far: number, radius: number, hardness: number, pixel: number): number {
  if (far >= radius * radius) return 0;
  const inner = Math.min(radius - pixel, radius * hardness);
  if (inner >= 0 && far <= inner * inner) return 255;
  const u = (radius - Math.sqrt(far)) / (radius - inner);
  return (radius - inner <= pixel * 1.01 ? u : u * u * (3 - 2 * u)) * 255;
}

export function beginStroke(before: PaintedImage, options: StrokeOptions): BrushStroke {
  const { erase, opacity, pitch } = options;
  const clone = options.clone && cloneSource(before, options.clone, options.bounds);
  const bounds = clone?.bounds ?? options.bounds;
  const [red, green, blue] = options.color;
  const ink = (blue << 16) | (green << 8) | red;
  const hardness = Math.min(1, Math.max(0, options.hardness));
  // One image pixel, in the brush's own units: what an edge fades over at
  // the least, or it would look jagged.
  const pixel = (pitch.x + pitch.y) / 2;
  const reachOfTile = Math.hypot(pitch.x, pitch.y) * (TILE / 2);

  const tiles = new Map(before.tiles);
  const live = { frame: before.frame, tiles };
  const touched = new Map<number, StrokeTile>();
  // `box` let out to whole steps from the frame there was.
  const stepped = (box: PaintBox): PaintBox => {
    const { x, y } = options.step ?? { x: 1, y: 1 };
    const { left, top, right, bottom } = before.frame;
    return {
      left: left + Math.floor((box.left - left) / x) * x,
      top: top + Math.floor((box.top - top) / y) * y,
      right: right + Math.ceil((box.right - right) / x) * x,
      bottom: bottom + Math.ceil((box.bottom - bottom) / y) * y,
    };
  };
  let cut = false;
  let last: BrushPoint | undefined;
  let middle: BrushPoint | undefined;
  let waiting: BrushPoint | undefined;

  function grow(left: number, top: number): boolean {
    const frame = stepped(joinBoxes(live.frame, clipBox(tileBox(left, top), bounds)));
    if (!isPaintableSize(boxWidth(frame), boxHeight(frame))) {
      cut = true;
      return false;
    }
    live.frame = frame;
    return true;
  }

  function touch(column: number, row: number): StrokeTile | undefined {
    const key = tileKey(column, row);
    const known = touched.get(key);
    if (known) return known;
    const held = before.tiles.get(key);
    if (erase && !held) return undefined;
    const left = column * TILE;
    const top = row * TILE;
    if (clone && !tilesDiffer(before, EMPTY_IMAGE, tileBox(left + clone.x, top + clone.y))) return undefined;
    if (!erase && !clone && !grow(left, top)) return undefined;
    const tile: StrokeTile = {
      left,
      top,
      before: held,
      now: held ? held.slice() : new Uint32Array(TILE_PIXELS),
      cover: new Uint8Array(TILE_PIXELS),
      mask: options.mask?.(left, top),
      full: false,
      stale: false,
    };
    touched.set(key, tile);
    tiles.set(key, tile.now);
    return tile;
  }

  // Covers what lies between two places of the brush. A pixel keeps the most
  // any part of the stroke covers it, so crossing itself never darkens one.
  function cover(a: BrushPoint, b: BrushPoint): void {
    const reach = Math.max(a.radius, b.radius) + pixel;
    const area = clipBox(
      {
        left: Math.floor((Math.min(a.x, b.x) - reach) / pitch.x),
        top: Math.floor((Math.min(a.y, b.y) - reach) / pitch.y),
        right: Math.ceil((Math.max(a.x, b.x) + reach) / pitch.x),
        bottom: Math.ceil((Math.max(a.y, b.y) + reach) / pitch.y),
      },
      bounds,
    );
    if (isEmpty(area)) return;
    const across = b.x - a.x;
    const down = b.y - a.y;
    const length = across * across + down * down;
    const perLength = length ? 1 / length : 0;
    const growth = b.radius - a.radius;
    const least = Math.min(a.radius, b.radius) + pixel / 2;
    const solid = Math.min(least - pixel, least * hardness);
    for (let row = Math.floor(area.top / TILE); row * TILE < area.bottom; row++) {
      for (let column = Math.floor(area.left / TILE); column * TILE < area.right; column++) {
        const box = tileBox(column * TILE, row * TILE);
        const middleX = (box.left + TILE / 2) * pitch.x - a.x;
        const middleY = (box.top + TILE / 2) * pitch.y - a.y;
        const along = Math.min(1, Math.max(0, (middleX * across + middleY * down) * perLength));
        const away = Math.hypot(middleX - along * across, middleY - along * down);
        if (away > reach + reachOfTile) continue;
        const tile = touch(column, row);
        if (!tile || tile.full) continue;
        const part = clipBox(box, area);
        if (away + reachOfTile <= solid && boxWidth(part) === TILE && boxHeight(part) === TILE) {
          tile.cover.fill(255);
          tile.full = tile.stale = true;
          continue;
        }
        const { cover } = tile;
        for (let y = part.top; y < part.bottom; y++) {
          const py = (y + 0.5) * pitch.y - a.y;
          let i = (y - box.top) * TILE + part.left - box.left;
          for (let x = part.left; x < part.right; x++, i++) {
            const had = cover[i];
            if (had === 255) continue;
            const px = (x + 0.5) * pitch.x - a.x;
            let t = (px * across + py * down) * perLength;
            if (t < 0) t = 0;
            else if (t > 1) t = 1;
            const dx = px - t * across;
            const dy = py - t * down;
            const far = dx * dx + dy * dy;
            const radius = a.radius + t * growth + pixel / 2;
            const covered = brushCoverage(far, radius, hardness, pixel);
            if (covered > had) {
              cover[i] = covered;
              tile.stale = true;
            }
          }
        }
      }
    }
  }

  function blend({ left, top, before: under, now, cover, mask }: StrokeTile): boolean {
    let active = !clone;
    for (let i = 0; i < TILE_PIXELS; i++) {
      if (!cover[i]) continue;
      let share = (cover[i] / 255) * opacity * (mask ? mask[i] / 255 : 1);
      const old = under ? under[i] : 0;
      const oldAlpha = old >>> 24;
      if (erase) {
        const alpha = Math.round(oldAlpha * (1 - share));
        now[i] = alpha ? (alpha << 24) | (old & 0xffffff) : 0;
        continue;
      }
      let color = ink;
      if (clone) {
        // Read the original even when a drag crosses its own paint. A clear
        // sample must leave the destination and the live frame alone.
        const sample = clone.at(left + (i % TILE), top + Math.floor(i / TILE));
        share *= (sample >>> 24) / 255;
        if (!share) continue;
        if (!active && !grow(left, top)) return false;
        active = true;
        color = sample & 0xffffff;
      }
      if (!oldAlpha) {
        const alpha = Math.round(share * 255);
        now[i] = alpha ? (alpha << 24) | color : 0;
        continue;
      }
      const kept = (oldAlpha / 255) * (1 - share);
      const total = share + kept;
      const add = share / total;
      const keep = kept / total;
      now[i] =
        (Math.round(total * 255) << 24) |
        (Math.round((color >>> 16) * add + ((old >>> 16) & 255) * keep) << 16) |
        (Math.round(((color >>> 8) & 255) * add + ((old >>> 8) & 255) * keep) << 8) |
        Math.round((color & 255) * add + (old & 255) * keep);
    }
    return active;
  }

  function lift(): void {
    if (last && middle) cover(middle, last);
    if (last && waiting) cover(last, waiting);
    last = middle = waiting = undefined;
  }

  function draw(): PaintBox | undefined {
    let changed: PaintBox | undefined;
    for (const tile of touched.values()) {
      if (!tile.stale) continue;
      tile.stale = false;
      if (!blend(tile)) continue;
      const box = tileBox(tile.left, tile.top);
      changed = changed ? joinBoxes(changed, box) : box;
    }
    return changed && clipBox(changed, live.frame);
  }

  return {
    live,
    get cut() {
      return cut;
    },
    // Each step is a curve between the middles of the pointer's own steps,
    // so a fast circle isn't drawn as a polygon.
    move(point) {
      if (!last || !middle) {
        last = middle = point;
        cover(point, point);
        return;
      }
      // Every step costs the brush's whole area, so a large one takes only
      // the steps that show.
      const moved = Math.hypot(point.x - last.x, point.y - last.y) + Math.abs(point.radius - last.radius);
      waiting = moved < Math.max(pixel / 4, point.radius / 40) ? point : undefined;
      if (waiting) return;
      const next = between(last, point, 0.5);
      const bend = Math.hypot(middle.x - 2 * last.x + next.x, middle.y - 2 * last.y + next.y);
      const parts = Math.min(10, Math.ceil(Math.sqrt(bend / (pixel + point.radius / 50))) || 1);
      let from = middle;
      for (let i = 1; i <= parts; i++) {
        const to = between(between(middle, last, i / parts), between(last, next, i / parts), i / parts);
        cover(from, to);
        from = to;
      }
      last = point;
      middle = next;
    },
    draw,
    lift,
    end() {
      lift();
      draw();
      let changed: PaintBox | undefined;
      for (const [key, { left, top, before: held, now }] of touched) {
        const box = { left: TILE, top: TILE, right: 0, bottom: 0 };
        let any = 0;
        for (let i = 0; i < TILE_PIXELS; i++) {
          any |= now[i];
          if (now[i] === (held ? held[i] : 0)) continue;
          const x = i % TILE;
          const y = (i - x) / TILE;
          if (x < box.left) box.left = x;
          if (y < box.top) box.top = y;
          if (x >= box.right) box.right = x + 1;
          if (y >= box.bottom) box.bottom = y + 1;
        }
        if (isEmpty(box)) {
          if (held) tiles.set(key, held);
          else tiles.delete(key);
          continue;
        }
        if (!any) tiles.delete(key);
        const here = { left: left + box.left, top: top + box.top, right: left + box.right, bottom: top + box.bottom };
        changed = changed ? joinBoxes(changed, here) : here;
      }
      live.frame = changed && !erase ? stepped(joinBoxes(before.frame, changed)) : before.frame;
      return changed && live;
    },
  };
}
