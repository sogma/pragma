// A line's outline on a canvas, its dashes and arrowheads part of it, so a
// color or a gradient fills it and a stroke runs around it as on any other
// shape (docs/protocol.md's "Canvas layers").

export interface Point {
  x: number;
  y: number;
}

/** A corner's arc: around `middle` from `start` by `turn` radians, clockwise
 * above 0. A square corner's starts and ends at the corner. */
export interface Arc {
  start: Point;
  end: Point;
  middle: Point;
  radius: number;
  turn: number;
}

/** Which way a line runs through its box: level or upright through the
 * middle, or from corner to corner. */
export const LINE_DIRECTIONS = {
  right: { x: 1, y: 0 },
  left: { x: -1, y: 0 },
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  "up-left": { x: -1, y: -1 },
  "up-right": { x: 1, y: -1 },
  "down-left": { x: -1, y: 1 },
  "down-right": { x: 1, y: 1 },
} as const;
export type LineDirection = keyof typeof LINE_DIRECTIONS;

export const LINE_STYLES = ["solid", "dashed", "dotted"] as const;
export type LineStyle = (typeof LINE_STYLES)[number];

export const ARROWHEADS = ["none", "triangle", "open", "circle", "bar"] as const;
export type ArrowheadName = (typeof ARROWHEADS)[number];

/** What a line ends in, `size` in percent of 4 times its thickness. */
export interface Arrowheads {
  start: ArrowheadName;
  end: ArrowheadName;
  size: number;
}

/** What a line sets besides its color. A setting at its default is absent. */
export interface LineSettings {
  direction?: LineDirection;
  /** In whole pixels. */
  thickness?: number;
  lineStyle?: LineStyle;
  arrowheads?: Arrowheads;
}

export const LINE_DEFAULTS = {
  direction: "right",
  thickness: 4,
  lineStyle: "solid",
  arrowheads: { start: "none", end: "none", size: 100 },
} as const satisfies Required<LineSettings>;

export const LINE_LIMITS = {
  thickness: { min: 1, max: 1000 },
  arrowheadSize: { min: 25, max: 1000 },
} as const;

export interface LineEnds {
  from: Point;
  to: Point;
}

type LineBox = { width: number; height: number; direction?: LineDirection };

/** Where a line starts and ends, in whole pixels from its box's corner. */
export function lineEnds({ width, height, direction }: LineBox): LineEnds {
  const { x, y } = LINE_DIRECTIONS[direction ?? LINE_DEFAULTS.direction];
  const ends = (way: number, side: number) => {
    if (way === 0) return [Math.floor(side / 2), Math.floor(side / 2)];
    return way > 0 ? [0, side] : [side, 0];
  };
  const [[fromX, toX], [fromY, toY]] = [ends(x, width), ends(y, height)];
  return { from: { x: fromX, y: fromY }, to: { x: toX, y: toY } };
}

/** The box and direction of a line between two places on whole pixels, or
 * undefined where they are one place. */
export function lineBetween({ from, to }: LineEnds): (Point & Required<LineBox>) | undefined {
  const [x, y] = [Math.sign(to.x - from.x), Math.sign(to.y - from.y)];
  const names = Object.keys(LINE_DIRECTIONS) as LineDirection[];
  const direction = names.find((name) => LINE_DIRECTIONS[name].x === x && LINE_DIRECTIONS[name].y === y);
  if (!direction) return undefined;
  return {
    x: Math.min(from.x, to.x),
    y: Math.min(from.y, to.y),
    width: Math.abs(to.x - from.x) || 1,
    height: Math.abs(to.y - from.y) || 1,
    direction,
  };
}

// A point of a line's upper half, how far along the line and how far out from
// it. One with `around` ends an arc about that place on the line.
interface Step {
  along: number;
  out: number;
  around?: number;
}

// Each head is one half of its outline from the tip back: `joined` to where
// the line leaves it, `alone` with no line behind it, whose first dot then
// starts at `clear`.
interface Head {
  joined: readonly Step[];
  alone: readonly Step[];
  clear: number;
}

function headOf(name: ArrowheadName, thick: number, size: number): Head {
  const half = thick / 2;
  const tip = { along: 0, out: 0 };
  if (name === "triangle") {
    const alone = [tip, { along: size, out: size / 2 }];
    return { joined: [...alone, { along: size, out: half }], alone, clear: size + thick };
  }
  if (name === "circle") {
    const around = size / 2;
    const leaves = around + Math.sqrt(Math.max(0, around ** 2 - half ** 2));
    return {
      joined: [tip, { along: leaves, out: half, around }],
      alone: [tip, { along: size, out: 0, around }],
      clear: size + thick,
    };
  }
  if (name === "bar") {
    const alone = [
      { along: 0, out: size / 2 },
      { along: thick, out: size / 2 },
    ];
    return { joined: [...alone, { along: thick, out: half }], alone, clear: 2 * thick };
  }
  if (name === "open") {
    // Two arms as thick as the line, at right angles, half as wide again as
    // a triangle: at its width they read as a blob.
    const cut = (thick * Math.SQRT2) / 4;
    const arm = Math.max(0.2 * thick, 0.75 * size - cut);
    const end = { along: arm + cut, out: arm + cut };
    const inner = { along: arm + 3 * cut, out: arm - cut };
    const joint =
      inner.out > half
        ? [inner, { along: half + 4 * cut, out: half }]
        : [{ along: 2 * arm + 2 * cut - half, out: half }];
    return {
      joined: [tip, end, ...joint],
      alone: [tip, end, inner, { along: 4 * cut, out: 0 }],
      clear: 2.7 * thick,
    };
  }
  return { joined: [{ along: 0, out: half }], alone: [], clear: 0 };
}

const reachOf = ({ joined }: Head) => Math.max(...joined.map(({ along }) => along));

// The same points the other way, each arc still between the same two.
const reversed = (steps: readonly Step[]): Step[] =>
  steps.map((step, i) => ({ ...step, around: steps[i + 1]?.around })).reverse();

const placed = (steps: readonly Step[], at: number, way: 1 | -1): Step[] =>
  steps.map(({ along, out, around }) => ({
    along: at + way * along,
    out,
    around: around === undefined ? undefined : at + way * around,
  }));

// `half` and its mirror image as a closed ring. No point is doubled or lies on
// the way between its neighbors, where a stroke's corner could be a spike.
function ringOf(half: readonly Step[]): Step[] {
  const ring = [...half, ...reversed(half).map((step) => ({ ...step, out: -step.out }))];
  for (let i = 0; i < ring.length && ring.length > 2; ) {
    const [before, step, after] = [ring.at(i - 1) as Step, ring[i], ring[(i + 1) % ring.length]];
    const [x, y] = [step.along - before.along, step.out - before.out];
    const straight = step.around === undefined && after.around === undefined;
    const lean = Math.abs(x * (after.out - step.out) - y * (after.along - step.along));
    if (Math.hypot(x, y) < 0.001 || (straight && lean < 0.0001)) {
      ring.splice(i, 1);
      i = Math.max(0, i - 2);
    } else i++;
  }
  return ring;
}

/** A line's outline from its box's corner, a list of arcs for each of its
 * pieces: a whole line is one, a dashed or dotted one many. */
export function lineOutline(line: LineBox & LineSettings): Arc[][] {
  const thickness = line.thickness ?? LINE_DEFAULTS.thickness;
  const arrowheads = line.arrowheads ?? LINE_DEFAULTS.arrowheads;
  const ends = lineEnds(line);
  const [dx, dy] = [ends.to.x - ends.from.x, ends.to.y - ends.from.y];
  const length = Math.hypot(dx, dy);
  // The edges of a level or an upright line lie on whole pixels.
  const shift = thickness % 2 ? 0.5 : 0;
  const start = { x: ends.from.x + (dx === 0 ? shift : 0), y: ends.from.y + (dy === 0 ? shift : 0) };
  const headSize = (4 * thickness * arrowheads.size) / 100;
  const headsAt = (share: number) =>
    [arrowheads.start, arrowheads.end].map((name) => headOf(name, thickness * share, headSize * share));
  // A line too short for its heads is drawn smaller until they fit.
  const share = Math.min(1, length / (headsAt(1).reduce((sum, head) => sum + reachOf(head), 0) || 1));
  const [first, last] = headsAt(share);
  const thick = thickness * share;

  const place = ({ along, out }: Step): Point => ({
    x: start.x + (dx * along - dy * out) / length,
    y: start.y + (dy * along + dx * out) / length,
  });
  const drawn = (half: readonly Step[]): Arc[] => {
    const ring = ringOf(half);
    const arcs = ring.map((step, i): Arc => {
      const end = place(step);
      if (step.around === undefined) return { start: end, end, middle: end, radius: 0, turn: 0 };
      const before = ring.at(i - 1) as Step;
      const [a, b] = [before, step].map(({ along, out }) => Math.atan2(out, along - (step.around as number)));
      const middle = place({ along: step.around, out: 0 });
      // Every ring runs counterclockwise.
      const turn = -((a - b + 2 * Math.PI) % (2 * Math.PI));
      return { start: place(before), end, middle, radius: Math.hypot(step.along - step.around, step.out), turn };
    });
    // One that starts with an arc starts where that arc ends.
    return ring[0].around === undefined ? arcs : [...arcs.slice(1), arcs[0]];
  };
  const flat = headOf("none", thick, 0);
  const piece = (at: number, to: number, one = flat, other = flat) =>
    drawn([...placed(one.joined, at, 1), ...reversed(placed(other.joined, to, -1))]);
  const solid = () => [piece(0, length, first, last)];

  if (line.lineStyle === "dashed") {
    // Dashes 3 times as long as they are thick, and gaps of 2 stretched to
    // fit, so both ends match. The first and the last are one with their
    // heads. Two with less than the thickness between them would touch.
    const front = reachOf(first);
    const run = length - front - reachOf(last);
    const count = Math.round((run + 2 * thick) / (5 * thick));
    if (run < 7 * thick) return solid();
    const step = (run - 3 * thick) / (count - 1);
    return Array.from({ length: count }, (_, i) => {
      const at = front + i * step;
      if (i === 0) return piece(0, at + 3 * thick, first);
      return i === count - 1 ? piece(at, length, flat, last) : piece(at, at + 3 * thick);
    });
  }
  if (line.lineStyle === "dotted") {
    const run = length - first.clear - last.clear - thick;
    if (run < 0) return solid();
    const count = Math.round(run / (2 * thick));
    const dots = Array.from({ length: count + 1 }, (_, i) => {
      const at = first.clear + (count ? (i * run) / count : run / 2);
      return drawn([
        { along: at, out: 0 },
        { along: at + thick, out: 0, around: at + thick / 2 },
      ]);
    });
    const heads = [placed(first.alone, 0, 1), reversed(placed(last.alone, length, -1))];
    return [...heads.filter((half) => half.length).map(drawn), ...dots];
  }
  return solid();
}

/** The whole pixels a line's outline draws in. */
export function outlineFrame(outline: readonly (readonly Arc[])[]): Point & { width: number; height: number } {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  const take = (x: number, y: number) => {
    [left, top] = [Math.min(left, x), Math.min(top, y)];
    [right, bottom] = [Math.max(right, x), Math.max(bottom, y)];
  };
  for (const { start, end, middle, radius, turn } of outline.flat()) {
    take(start.x, start.y);
    take(end.x, end.y);
    // The arc's farthest right, down, left and up, where it passes them.
    const angle = Math.atan2(start.y - middle.y, start.x - middle.x);
    for (let quarter = 0; radius && quarter < 4; quarter++) {
      const by = (angle - (quarter * Math.PI) / 2 + 4 * Math.PI) % (2 * Math.PI);
      if (by <= -turn) take(middle.x + radius * [1, 0, -1, 0][quarter], middle.y + radius * [0, 1, 0, -1][quarter]);
    }
  }
  // An edge a rounding error past a whole pixel draws nothing beyond it.
  const [x, y] = [Math.floor(left + 0.001), Math.floor(top + 0.001)];
  return { x, y, width: Math.ceil(right - 0.001) - x, height: Math.ceil(bottom - 0.001) - y };
}
