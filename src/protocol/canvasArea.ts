// An area selected on a canvas, in its pixels: what the Marquee, Lasso and
// Magic wand tools take and a fill is asked for.

export interface AreaPoint {
  x: number;
  y: number;
}

export interface AreaBox extends AreaPoint {
  width: number;
  height: number;
}

/** An outline's corners, the x and y of each in turn. */
export type AreaOutline = number[];

/** A soft selection's full extent and coverage. The outline alone describes
 * only the edge at half strength. */
export interface AreaCoverage {
  box: AreaBox;
  width: number;
  height: number;
  rows: readonly { offset: number; values: Uint8Array }[];
}

export type AreaShape =
  | ({ kind: "rectangle" | "ellipse" } & AreaBox)
  | { kind: "polygon"; points: AreaPoint[] }
  /** Closed outlines, one around a hole running the other way. */
  | { kind: "outlines"; outlines: AreaOutline[]; coverage?: AreaCoverage };

/** The smallest box the area fits in. */
export function areaBox(shape: AreaShape): AreaBox {
  if (shape.kind === "outlines" && shape.coverage) return shape.coverage.box;
  if (shape.kind === "rectangle" || shape.kind === "ellipse") {
    return { x: shape.x, y: shape.y, width: shape.width, height: shape.height };
  }
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const outline of outlinesOf(shape)) {
    for (let i = 0; i < outline.length; i += 2) {
      left = Math.min(left, outline[i]);
      top = Math.min(top, outline[i + 1]);
      right = Math.max(right, outline[i]);
      bottom = Math.max(bottom, outline[i + 1]);
    }
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function movedArea(shape: AreaShape, by: AreaPoint): AreaShape {
  if (by.x === 0 && by.y === 0) return shape;
  if (shape.kind === "polygon") {
    return { ...shape, points: shape.points.map(({ x, y }) => ({ x: x + by.x, y: y + by.y })) };
  }
  if (shape.kind === "outlines") {
    const outlines = shape.outlines.map((outline) => outline.map((at, i) => at + (i % 2 ? by.y : by.x)));
    const { coverage } = shape;
    if (!coverage) return { ...shape, outlines };
    const box = { ...coverage.box, x: coverage.box.x + by.x, y: coverage.box.y + by.y };
    return { kind: "outlines", outlines, coverage: { ...coverage, box } };
  }
  return { ...shape, x: shape.x + by.x, y: shape.y + by.y };
}

// How far a drawn ellipse's sides may lie inside the true curve, in pixels.
const CURVE_ERROR = 0.02;

/** Any area as its outlines. */
export function outlinesOf(shape: AreaShape): AreaOutline[] {
  if (shape.kind === "outlines") return shape.outlines;
  if (shape.kind === "polygon") return [shape.points.flatMap(({ x, y }) => [x, y])];
  const { x, y, width, height } = shape;
  if (shape.kind === "rectangle") return [[x, y, x + width, y, x + width, y + height, x, y + height]];
  const [across, down] = [width / 2, height / 2];
  const radius = Math.max(across, down, CURVE_ERROR);
  const sides = Math.max(8, Math.ceil(Math.PI / Math.acos(1 - CURVE_ERROR / radius)));
  return [
    Array.from({ length: sides }, (_, i) => (i / sides) * 2 * Math.PI).flatMap((turn) => [
      x + across + across * Math.cos(turn),
      y + down + down * Math.sin(turn),
    ]),
  ];
}

// Rows held at once: enough to pass over the outlines a few times only, and
// few enough that a large canvas's need little memory.
const BAND = 64;

/** Reads how much of each cell the area covers, from 0 to 1, in a grid of
 * `size` cells laid over `box`, a row at a time. Rows it doesn't reach are
 * left out. An area that crosses itself holds everything it went around. */
export function coveredRows(
  shape: AreaShape,
  box: AreaBox,
  { width, height }: { width: number; height: number },
  visit: (row: number, shares: Float64Array) => void,
): void {
  if (shape.kind === "outlines" && shape.coverage) {
    softRows(shape.coverage, box, width, height, visit);
    return;
  }
  const across = width / box.width;
  const down = height / box.height;
  const outlines = outlinesOf(shape);
  const reach = areaBox(shape);
  const first = Math.max(0, Math.floor((reach.y - box.y) * down));
  const last = Math.min(height, Math.ceil((reach.y + reach.height - box.y) * down));
  const wide = width + 2;
  const turns = new Float64Array(wide * BAND);
  for (let top = first; top < last; top += BAND) {
    const bottom = Math.min(last, top + BAND);
    turns.fill(0);
    for (const outline of outlines) {
      let x0 = (outline[outline.length - 2] - box.x) * across;
      let y0 = (outline[outline.length - 1] - box.y) * down;
      for (let i = 0; i < outline.length; i += 2) {
        const x1 = (outline[i] - box.x) * across;
        const y1 = (outline[i + 1] - box.y) * down;
        if (y0 !== y1 && Math.max(y0, y1) > top && Math.min(y0, y1) < bottom) {
          if (y0 < y1) addSide(turns, wide, top, bottom, width, x0, y0, x1, y1, 1);
          else addSide(turns, wide, top, bottom, width, x1, y1, x0, y0, -1);
        }
        x0 = x1;
        y0 = y1;
      }
    }
    for (let row = top; row < bottom; row++) {
      const shares = turns.subarray((row - top) * wide, (row - top) * wide + width);
      let sum = 0;
      let share = 0;
      for (let x = 0; x < width; x++) {
        // Only the cells a side crosses differ from the one before.
        if (shares[x] !== 0) {
          sum += shares[x];
          share = Math.abs(sum);
          if (share > 1 - 1e-9) share = 1;
          else if (share < 1e-9) share = 0;
        }
        shares[x] = share;
      }
      visit(row, shares);
    }
  }
}

// Average the overlap with each source cell. A fine brush may have several
// samples inside one destination pixel, all away from its center.
function softRows(
  { box: from, width, height, rows }: AreaCoverage,
  box: AreaBox,
  across: number,
  down: number,
  visit: (row: number, shares: Float64Array) => void,
): void {
  const dx = (from.width * across) / (width * box.width);
  const dy = (from.height * down) / (height * box.height);
  const left = ((from.x - box.x) * across) / box.width;
  const top = ((from.y - box.y) * down) / box.height;
  if (left >= across || left + width * dx <= 0) return;
  const shares = new Float64Array(across);
  const bottom = Math.min(down, Math.ceil(top + height * dy));
  for (let row = Math.max(0, Math.floor(top)); row < bottom; row++) {
    shares.fill(0);
    if (dx === 1 && dy === 1 && Number.isInteger(left) && Number.isInteger(top)) {
      const { offset, values } = rows[row - top];
      const start = left + offset;
      const stop = Math.min(across - start, values.length);
      for (let x = Math.max(0, -start); x < stop; x++) shares[start + x] = values[x] / 255;
      visit(row, shares);
      continue;
    }
    const end = Math.min(height, Math.ceil((row + 1 - top) / dy));
    for (let y = Math.max(0, Math.floor((row - top) / dy)); y < end; y++) {
      const low = top + y * dy;
      const weight = (Math.min(row + 1, low + dy) - Math.max(row, low)) / 255;
      const { offset, values } = rows[y];
      const first = Math.max(0, Math.floor(-left / dx) - offset);
      const last = Math.min(values.length, Math.ceil((across - left) / dx) - offset);
      for (let x = first; x < last; x++) {
        const value = values[x];
        if (!value) continue;
        const start = left + (x + offset) * dx;
        const stop = Math.min(across, start + dx);
        for (let i = Math.max(0, Math.floor(start)); i < stop; i++) {
          shares[i] += value * weight * (Math.min(i + 1, stop) - Math.max(i, start));
        }
      }
    }
    visit(row, shares);
  }
}

// Adds what one side of an outline, drawn downward, changes in each cell from
// the one to its left: summed along a row, the share of each cell to its
// right, `turn` its direction.
function addSide(
  turns: Float64Array,
  wide: number,
  top: number,
  bottom: number,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  turn: number,
): void {
  const slope = (x1 - x0) / (y1 - y0);
  const from = Math.max(y0, top);
  const to = Math.min(y1, bottom);
  for (let row = Math.floor(from); row < to; row++) {
    const start = (row - top) * wide;
    const upper = Math.max(from, row);
    const lower = Math.min(to, row + 1);
    const a = x0 + (upper - y0) * slope;
    const b = x0 + (lower - y0) * slope;
    const [left, right] = a < b ? [a, b] : [b, a];
    const tall = (lower - upper) * turn;
    // Past the left edge it covers the whole row, past the right none of it.
    if (right <= 0) turns[start] += tall;
    else if (left < width) {
      const per = right > left ? tall / (right - left) : 0;
      if (left < 0) turns[start] += per * -left;
      const [begin, end] = [Math.max(0, left), Math.min(width, right)];
      if (per === 0) addPart(turns, start, begin, begin, tall);
      else
        for (let x = begin; x < end; x = Math.floor(x) + 1) {
          const next = Math.min(end, Math.floor(x) + 1);
          addPart(turns, start, x, next, per * (next - x));
        }
    }
  }
}

// A part of a side within one cell: it covers what lies to its right there,
// and all of the cells after.
function addPart(turns: Float64Array, start: number, from: number, to: number, tall: number): void {
  const cell = Math.floor(from);
  const past = 1 - ((from + to) / 2 - cell);
  turns[start + cell] += tall * past;
  turns[start + cell + 1] += tall * (1 - past);
}
