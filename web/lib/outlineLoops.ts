// The outlines a layer is made solid from: closed loops of points, y pointing
// up, each with what it goes around on its left. One around a hole runs the
// other way.

export interface Point {
  x: number;
  y: number;
}
export type Loop = readonly Point[];

/** One outline and the holes in it. */
export type Piece = readonly [outline: Loop, ...holes: Loop[]];

interface Box {
  left: number;
  bottom: number;
  right: number;
  top: number;
}

// Points closer than this are one, and a loop around less than this is none.
const SAME_POINT = 1e-3;
const LEAST_AREA = 0.5;
// How far beside an edge the solid is looked for.
const BESIDE = 1e-5;

const far = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
const after = (loop: Loop, i: number) => loop[(i + 1) % loop.length];

/** The area a loop goes around, negative for one running clockwise. */
export const loopArea = (loop: Loop): number =>
  loop.reduce((sum, p, i) => sum + p.x * after(loop, i).y - after(loop, i).x * p.y, 0) / 2;

export const loopLength = (loop: Loop): number => loop.reduce((sum, p, i) => sum + far(p, after(loop, i)), 0);

export function boxOf(loops: readonly Loop[]): Box {
  const box = { left: Infinity, bottom: Infinity, right: -Infinity, top: -Infinity };
  for (const loop of loops) {
    for (const { x, y } of loop) {
      box.left = Math.min(box.left, x);
      box.right = Math.max(box.right, x);
      box.bottom = Math.min(box.bottom, y);
      box.top = Math.max(box.top, y);
    }
  }
  return box;
}

const meet = (a: Box, b: Box) => a.left <= b.right && b.left <= a.right && a.bottom <= b.top && b.bottom <= a.top;

/** How many times the loops go around a point. */
export function windings(loops: readonly Loop[], { x, y }: Point): number {
  let count = 0;
  for (const loop of loops) {
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
      const [a, b] = [loop[j], loop[i]];
      if (a.y <= y === b.y <= y) continue;
      if (((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x > x) count += b.y > a.y ? 1 : -1;
    }
  }
  return count;
}

/** How far the way turns at `b`, to the left above 0, in radians. */
export function bendAt(a: Point, b: Point, c: Point): number {
  const turn = Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x);
  return turn > Math.PI ? turn - 2 * Math.PI : turn < -Math.PI ? turn + 2 * Math.PI : turn;
}

/** The edge of everything the loops go around together, whichever way they
 * run. A letter may be drawn in parts that overlap, and tight ones overlap each
 * other: an edge inside the shape would be cut and lit as an outline is. */
export function joinLoops(given: readonly Loop[]): Loop[] {
  const loops = given.map(tidy).filter((loop) => loop.length > 2);
  return clusters(loops).flatMap(joinCluster);
}

const tidy = (loop: Loop): Loop => loop.filter((p, i) => far(p, after(loop, i)) > SAME_POINT);

// The loops whose boxes meet, together: no other can touch or hold them.
function clusters(loops: readonly Loop[]): Loop[][] {
  const order = loops.map((loop) => ({ loop, box: boxOf([loop]) })).sort((a, b) => a.box.left - b.box.left);
  const heads = order.map((_, i) => i);
  const headOf = (i: number): number => {
    let at = i;
    while (heads[at] !== at) at = heads[at] = heads[heads[at]];
    return at;
  };
  order.forEach(({ box }, i) => {
    for (let j = i + 1; j < order.length && order[j].box.left <= box.right; j++) {
      if (meet(box, order[j].box)) heads[headOf(j)] = headOf(i);
    }
  });
  const found = new Map<number, Loop[]>();
  order.forEach(({ loop }, i) => {
    const held = found.get(headOf(i));
    if (held) held.push(loop);
    else found.set(headOf(i), [loop]);
  });
  return [...found.values()];
}

interface Edge {
  loop: number;
  i: number;
  a: Point;
  b: Point;
  left: number;
  right: number;
  cuts: { along: number; crossing: number }[];
}

// A stretch of a loop between two crossings, or all of one nothing crosses.
interface Stretch {
  points: Point[];
  from: number;
  to: number;
}

const NOWHERE = -1;

function joinCluster(loops: Loop[]): Loop[] {
  // Each a hair to the side, so that no edge lies along another.
  const nudge = (share: number) => (share % 1) * 0.006;
  const nudged = loops.map((loop, i) => loop.map(({ x, y }) => ({ x: x + nudge(i * 0.618), y: y + nudge(i * 0.414) })));
  const { edges, crossings } = crossed(nudged);
  const kept: Stretch[] = [];
  const keep = (stretch: Stretch, whole?: Loop) => {
    const side = outsideOf(stretch.points, nudged);
    if (side === undefined) return;
    const points = whole ? [...whole, whole[0]] : stretch.points;
    if (side === "right") kept.push({ ...stretch, points });
    else kept.push({ points: points.reverse(), from: stretch.to, to: stretch.from });
  };
  nudged.forEach((loop, l) => {
    const marks = edges[l].flatMap(({ a, cuts }) => [
      { point: a, crossing: NOWHERE },
      ...cuts.sort((p, q) => p.along - q.along).map(({ crossing }) => ({ point: crossings[crossing], crossing })),
    ]);
    const first = marks.findIndex(({ crossing }) => crossing !== NOWHERE);
    if (first < 0) {
      keep({ points: [...loop, loop[0]], from: NOWHERE, to: NOWHERE }, loops[l]);
      return;
    }
    let points = [marks[first].point];
    let from = marks[first].crossing;
    for (let k = 1; k <= marks.length; k++) {
      const { point, crossing } = marks[(first + k) % marks.length];
      points.push(point);
      if (crossing === NOWHERE) continue;
      keep({ points, from, to: crossing });
      points = [point];
      from = crossing;
    }
  });
  return linked(kept).filter((loop) => loop.length > 2 && Math.abs(loopArea(loop)) > LEAST_AREA);
}

// Where the loops' edges cross each other or their own.
function crossed(loops: readonly Loop[]): { edges: Edge[][]; crossings: Point[] } {
  const edges = loops.map((loop, l) =>
    loop.map((a, i): Edge => {
      const b = after(loop, i);
      return { loop: l, i, a, b, left: Math.min(a.x, b.x), right: Math.max(a.x, b.x), cuts: [] };
    }),
  );
  const crossings: Point[] = [];
  const order = edges.flat().sort((p, q) => p.left - q.left);
  const besides = (p: Edge, q: Edge) => {
    const { length } = loops[p.loop];
    return p.loop === q.loop && ((p.i + 1) % length === q.i || (q.i + 1) % length === p.i);
  };
  order.forEach((p, k) => {
    const [low, high] = p.a.y < p.b.y ? [p.a.y, p.b.y] : [p.b.y, p.a.y];
    const [ux, uy] = [p.b.x - p.a.x, p.b.y - p.a.y];
    for (let m = k + 1; m < order.length && order[m].left <= p.right; m++) {
      const q = order[m];
      if (high < Math.min(q.a.y, q.b.y) || low > Math.max(q.a.y, q.b.y) || besides(p, q)) continue;
      const [vx, vy] = [q.b.x - q.a.x, q.b.y - q.a.y];
      const turn = ux * vy - uy * vx;
      if (Math.abs(turn) < 1e-12) continue;
      const [wx, wy] = [q.a.x - p.a.x, q.a.y - p.a.y];
      const along = (wx * vy - wy * vx) / turn;
      const across = (wx * uy - wy * ux) / turn;
      if (along < 0 || along >= 1 || across < 0 || across >= 1) continue;
      p.cuts.push({ along, crossing: crossings.length });
      q.cuts.push({ along: across, crossing: crossings.length });
      crossings.push({ x: p.a.x + ux * along, y: p.a.y + uy * along });
    }
  });
  return { edges, crossings };
}

// The side of a stretch with nothing on it. None for one inside the shape, or
// beside it.
function outsideOf(points: readonly Point[], loops: readonly Loop[]): "left" | "right" | undefined {
  let [length, at] = [0, 0];
  for (let i = 0; i + 1 < points.length; i++) {
    const long = far(points[i], points[i + 1]);
    if (long > length) [length, at] = [long, i];
  }
  if (!length) return undefined;
  const [a, b] = [points[at], points[at + 1]];
  const [nx, ny] = [((a.y - b.y) / length) * BESIDE, ((b.x - a.x) / length) * BESIDE];
  const [x, y] = [(a.x + b.x) / 2, (a.y + b.y) / 2];
  const left = windings(loops, { x: x + nx, y: y + ny }) !== 0;
  const right = windings(loops, { x: x - nx, y: y - ny }) !== 0;
  return left === right ? undefined : left ? "right" : "left";
}

// The stretches end to end, as loops again.
function linked(stretches: readonly Stretch[]): Loop[] {
  const waiting = new Map<number, Stretch[]>();
  const loops: Loop[] = [];
  for (const stretch of stretches) {
    if (stretch.from === NOWHERE) loops.push(stretch.points.slice(0, -1));
    else waiting.set(stretch.from, [...(waiting.get(stretch.from) ?? []), stretch]);
  }
  for (const start of stretches) {
    const held = waiting.get(start.from);
    if (!held?.includes(start)) continue;
    held.splice(held.indexOf(start), 1);
    const loop = start.points.slice(0, -1);
    for (let at = start.to; at !== start.from; ) {
      const next = waiting.get(at)?.shift();
      if (!next) break;
      loop.push(...next.points.slice(0, -1));
      at = next.to;
    }
    loops.push(tidy(loop));
  }
  return loops;
}

/** Joined loops as pieces, each hole with the outline around it. */
export function piecesOf(loops: readonly Loop[]): Piece[] {
  const outer = loops
    .filter((loop) => loopArea(loop) > 0)
    .map((loop) => ({ loop, box: boxOf([loop]), area: loopArea(loop), holes: [] as Loop[] }))
    .sort((a, b) => a.area - b.area);
  for (const hole of loops) {
    if (loopArea(hole) > 0) continue;
    const box = boxOf([hole]);
    // The smallest around it: an island in a hole can have a hole of its own.
    outer.find((each) => meet(each.box, box) && windings([each.loop], hole[0]) !== 0)?.holes.push(hole);
  }
  return outer.map(({ loop, holes }): Piece => [loop, ...holes]);
}

/** The points of the loops that no other lies beyond, whichever way they are
 * looked at from. */
export function hullOf(loops: readonly Loop[]): Point[] {
  const points = loops.flat().sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (order: readonly Point[]) => {
    const kept: Point[] = [];
    for (const p of order) {
      while (kept.length > 1) {
        const [a, b] = kept.slice(-2);
        if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) > 0) break;
        kept.pop();
      }
      kept.push(p);
    }
    return kept.slice(0, -1);
  };
  return points.length < 3 ? points : [...half(points), ...half(points.reverse())];
}
