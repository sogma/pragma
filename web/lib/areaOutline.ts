// The outlines of an area given as how much of each pixel it covers, 0 to 255.
import type { AreaOutline } from "../../src/protocol/canvasArea.ts";

// How far a point may lie from the line that leaves it out, in pixels.
const SLACK = 0.35;

// A cell lies between four pixels' middles, and its code has a bit for each
// one at least half covered: 8 the upper left, 4 the upper right, 2 the lower
// right, 1 the lower left. Sides count from the top, clockwise. An outline
// runs from one side to another with the area on its right.
const TURNS: readonly (readonly (readonly [number, number])[])[] = [
  [],
  [[3, 2]],
  [[2, 1]],
  [[3, 1]],
  [[1, 0]],
  [
    [1, 0],
    [3, 2],
  ],
  [[2, 0]],
  [[3, 0]],
  [[0, 3]],
  [[0, 2]],
  [
    [0, 3],
    [2, 1],
  ],
  [[0, 1]],
  [[1, 3]],
  [[1, 2]],
  [[2, 3]],
  [],
];
const EXIT = Int8Array.from(
  { length: 64 },
  (_, key) => TURNS[key >> 2].find(([from]) => from === (key & 3))?.[1] ?? -1,
);
// One corner in, or one out: the outline turns there.
const BENDS = Uint8Array.from({ length: 16 }, (_, code) => Number([1, 2, 4, 7, 8, 11, 13, 14].includes(code)));

const isWhole = (share: number) => share === 0 || share === 255;

/** The outlines at half coverage of a cover of `width` by `height` pixels, in
 * those pixels, one around a hole running the other way. One around less than
 * `speck` pixels is noise and left out. */
export function traceCover(cover: Uint8Array, width: number, height: number, speck = 0): AreaOutline[] {
  // An empty pixel all around closes every outline. Rows start on a whole
  // word, so four pixels can be compared at once.
  const row = (width + 5) & ~3;
  const cells = width + 1;
  const padded = new Uint8Array(row * (height + 2));
  const words = new Uint32Array(padded.buffer);
  for (let y = 0; y < height; y++) padded.set(cover.subarray(y * width, (y + 1) * width), (y + 1) * row + 1);
  // The sides each cell's outlines were already followed in from.
  const done = new Uint8Array(cells * (height + 1));
  const outlines: AreaOutline[] = [];

  function follow(cellX: number, cellY: number, start: number): void {
    const points: number[] = [];
    let [x, y, from] = [cellX, cellY, start];
    let twice = 0;
    const add = (nextX: number, nextY: number) => {
      const { length } = points;
      if (length) twice += points[length - 2] * nextY - nextX * points[length - 1];
      points.push(nextX, nextY);
    };
    do {
      const at = y * row + x;
      const a = padded[at];
      const b = padded[at + 1];
      const c = padded[at + row + 1];
      const d = padded[at + row];
      const code = ((a >> 7) << 3) | ((b >> 7) << 2) | ((c >> 7) << 1) | (d >> 7);
      if (from === 0) add(x - 0.5 + (127.5 - a) / (b - a), y - 0.5);
      else if (from === 1) add(x + 0.5, y - 0.5 + (127.5 - b) / (c - b));
      else if (from === 2) add(x - 0.5 + (127.5 - d) / (c - d), y + 0.5);
      else add(x - 0.5, y - 0.5 + (127.5 - a) / (d - a));
      // Whole pixels meet at a square corner: cut across, each time an area
      // joined another one it would lose a little there.
      if (BENDS[code] && isWhole(a) && isWhole(b) && isWhole(c) && isWhole(d)) add(x, y);
      done[y * cells + x] |= 1 << from;
      const to = EXIT[code * 4 + from];
      if (to === 0) y--;
      else if (to === 1) x++;
      else if (to === 2) y++;
      else x--;
      from = to ^ 2;
    } while (x !== cellX || y !== cellY || from !== start);
    const last = points.length - 2;
    twice += points[last] * points[1] - points[0] * points[last + 1];
    if (Math.abs(twice) / 2 >= speck) outlines.push(thinned(points));
  }

  for (let y = 0; y <= height; y++) {
    for (let x = 0, at = y * row; x <= width; x++, at++) {
      if ((x & 3) === 0) {
        // Four cells within the area or outside it, as most are.
        const four = words[at >> 2];
        const same = four === words[(at + row) >> 2] && (four === 0 || four === 0xffffffff);
        const next = four & 255;
        if (same && x + 4 <= width && padded[at + 4] === next && padded[at + row + 4] === next) {
          x += 3;
          at += 3;
          continue;
        }
      }
      const code =
        ((padded[at] >> 7) << 3) |
        ((padded[at + 1] >> 7) << 2) |
        ((padded[at + row + 1] >> 7) << 1) |
        (padded[at + row] >> 7);
      if (code === 0 || code === 15) continue;
      for (const [from] of TURNS[code]) if (!(done[y * cells + x] & (1 << from))) follow(x, y, from);
    }
  }
  return outlines;
}

/** The outline without the points a straight line between two others passes
 * close by, to a hundredth of a pixel. */
function thinned(points: readonly number[]): AreaOutline {
  const count = points.length / 2;
  const half = count >> 1;
  const keep = new Uint8Array(count);
  keep[0] = keep[half] = 1;
  const spans = [0, half, half, count];
  while (spans.length) {
    const to = spans.pop() as number;
    const from = spans.pop() as number;
    const end = (to % count) * 2;
    const [x, y] = [points[from * 2], points[from * 2 + 1]];
    const [across, down] = [points[end] - x, points[end + 1] - y];
    const length = Math.hypot(across, down) || 1;
    let far = SLACK;
    let farthest = 0;
    for (let i = from + 1; i < to; i++) {
      const away = Math.abs((points[i * 2] - x) * down - (points[i * 2 + 1] - y) * across) / length;
      if (away > far) {
        far = away;
        farthest = i;
      }
    }
    if (!farthest) continue;
    keep[farthest] = 1;
    spans.push(from, farthest, farthest, to);
  }
  const kept: AreaOutline = [];
  for (let i = 0; i < count; i++) {
    if (keep[i]) kept.push(Math.round(points[i * 2] * 100) / 100, Math.round(points[i * 2 + 1] * 100) / 100);
  }
  // The two it was split at may lie partway along a side.
  return kept.filter((_, i) => !isOnSide(kept, i - (i % 2)));
}

// Whether the point at `at` lies on the line between those beside it.
function isOnSide(points: AreaOutline, at: number): boolean {
  const before = (at || points.length) - 2;
  const after = (at + 2) % points.length;
  const [x, y] = [points[at], points[at + 1]];
  return (x - points[before]) * (points[after + 1] - y) === (points[after] - x) * (y - points[before + 1]);
}
