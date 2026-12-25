// The math behind the Pen tools: where a path passes nearest a place, a point
// added without changing the line or taken out changing it as little as it can,
// a freehand line as a few curves, and a curve that runs through its points.
// Places are in canvas pixels.
import {
  curveAt,
  isStraight,
  type PathCurve,
  type PathLine,
  type PathPlace,
  type PathPoint,
  pathCurves,
  withHandles,
} from "../../src/protocol/canvasPath.ts";

/** How a point's two handles move together: apart, in line, or in line and
 * equally long. */
export type PointKind = "corner" | "smooth" | "mirrored";
export type HandleSide = "in" | "out";

export const otherSide = (side: HandleSide): HandleSide => (side === "in" ? "out" : "in");
export const plus = (a: PathPlace, b: PathPlace): PathPlace => ({ x: a.x + b.x, y: a.y + b.y });
export const minus = (a: PathPlace, b: PathPlace): PathPlace => ({ x: a.x - b.x, y: a.y - b.y });
export const times = (a: PathPlace, by: number): PathPlace => ({ x: a.x * by, y: a.y * by });
const dot = (a: PathPlace, b: PathPlace) => a.x * b.x + a.y * b.y;
const long = (a: PathPlace) => Math.hypot(a.x, a.y);
export const apart = (a: PathPlace, b: PathPlace) => Math.hypot(a.x - b.x, a.y - b.y);
const unit = (a: PathPlace): PathPlace => (long(a) ? times(a, 1 / long(a)) : { x: 0, y: 0 });
const mixed = (a: PathPlace, b: PathPlace, t: number) => plus(a, times(minus(b, a), t));

/** `line` with its point `index` changed. */
export function withPoint(line: PathLine, index: number, point: PathPoint): PathLine {
  return { ...line, points: line.points.map((each, i) => (i === index ? point : each)) };
}

/** Whether `index` is where an open line begins or ends. */
export const isEnd = ({ points, closed }: PathLine, index: number): boolean =>
  !closed && (index === 0 || index === points.length - 1);

/** `line` drawn from its other end. */
export function reversed({ points, closed }: PathLine): PathLine {
  return {
    closed,
    points: [...points].reverse().map((point) => withHandles(point, { in: point.out, out: point.in })),
  };
}

// ---- Along the line ----

export interface PathSpot extends PathPlace {
  /** The curve it lies on, how far along that, and how far from the place
   * asked about. */
  curve: number;
  t: number;
  away: number;
}

/** The place on the line nearest `to`. */
export function nearestOn(line: PathLine, to: PathPlace): PathSpot | undefined {
  let best: PathSpot | undefined;
  for (const [index, curve] of pathCurves(line).entries()) {
    let t = 0;
    let away = Number.POSITIVE_INFINITY;
    const look = (at: number) => {
      if (at < 0 || at > 1) return;
      const far = apart(curveAt(curve, at), to);
      if (far < away) [t, away] = [at, far];
    };
    for (let step = 0; step <= 32; step++) look(step / 32);
    for (let step = 1 / 64; step > 1e-5; step /= 2) {
      const around = t;
      look(around - step);
      look(around + step);
    }
    if (!best || away < best.away) best = { curve: index, t, away, ...curveAt(curve, t) };
  }
  return best;
}

// Straight steps along a curve, none of which strays from it by more than a
// small part of a pixel.
function steps(curve: PathCurve): PathPlace[] {
  if (isStraight(curve)) return [curve[0], curve[3]];
  const [a, b, c, d] = curve;
  const reach = apart(a, b) + apart(b, c) + apart(c, d);
  const count = Math.min(400, Math.max(8, Math.ceil(Math.sqrt(reach) * 1.5)));
  return Array.from({ length: count + 1 }, (_, i) => curveAt(curve, i / count));
}

/** The line as the corners of a polygon. */
export function pathCorners(line: PathLine): PathPlace[] {
  const corners = pathCurves(line).flatMap((curve, i) => steps(curve).slice(i ? 1 : 0));
  return line.closed ? corners.slice(0, -1) : corners;
}

/** Whether the line, closed, goes around `place`. */
export function goesAround(line: PathLine, place: PathPlace): boolean {
  let turns = 0;
  const corners = pathCorners(line);
  for (const [i, a] of corners.entries()) {
    const b = corners[(i + 1) % corners.length];
    if (a.y <= place.y === b.y <= place.y) continue;
    const side = (b.x - a.x) * (place.y - a.y) - (place.x - a.x) * (b.y - a.y);
    if (b.y > a.y && side > 0) turns++;
    else if (b.y < a.y && side < 0) turns--;
  }
  return turns !== 0;
}

/** `line` with a point `t` of the way along one of its curves, drawn exactly
 * as it was. */
export function withPointOn(line: PathLine, { curve: index, t }: Pick<PathSpot, "curve" | "t">): PathLine {
  const points = [...line.points];
  const curve = pathCurves(line)[index];
  const next = (index + 1) % points.length;
  const place = curveAt(curve, t);
  if (isStraight(curve)) {
    points.splice(index + 1, 0, place);
    return { ...line, points };
  }
  const [a, b, c, d] = curve;
  const [ab, bc, cd] = [mixed(a, b, t), mixed(b, c, t), mixed(c, d, t)];
  points[index] = withHandles(a, { in: points[index].in, out: minus(ab, a) });
  points[next] = withHandles(d, { in: minus(cd, d), out: points[next].out });
  const handles = { in: minus(mixed(ab, bc, t), place), out: minus(mixed(bc, cd, t), place) };
  points.splice(index + 1, 0, withHandles(place, handles));
  return { ...line, points };
}

/** `line` without a point, one curve in place of the two that met there. */
export function withoutPoint(line: PathLine, index: number): PathLine {
  const count = line.points.length;
  const points = [...line.points];
  const [before, after] = [(index + count - 1) % count, (index + 1) % count];
  if (!isEnd(line, index) && before !== after) {
    const curves = pathCurves(line);
    const [one, two] = [curves[before], curves[index]];
    if (!isStraight(one) || !isStraight(two)) {
      const [a, b] = [points[before], points[after]];
      const run = [one, two].flatMap((curve, i) =>
        Array.from({ length: 17 }, (_, step) => curveAt(curve, step / 16)).slice(i),
      );
      const from = unit(a.out ?? minus(run[1], run[0]));
      const to = unit(b.in ?? minus(run[run.length - 2], run[run.length - 1]));
      const [, first, second] = fitted(run, from, to, 0.2).curve;
      points[before] = withHandles(a, { in: a.in, out: minus(first, a) });
      points[after] = withHandles(b, { in: minus(second, b), out: b.out });
    }
  }
  points.splice(index, 1);
  return openEnds({ ...line, points });
}

/** An open line with nothing pulling past its two ends, where no curve
 * follows. */
export function openEnds(line: PathLine): PathLine {
  if (line.closed || !line.points.length) return line;
  const points = [...line.points];
  points[0] = withHandles(points[0], { out: points[0].out });
  const last = points.length - 1;
  points[last] = withHandles(points[last], { in: points[last].in });
  return { ...line, points };
}

// ---- A point's handles ----

// Written handles are rounded, so near enough in line or in length counts.
const IN_LINE = 0.01;
const AS_LONG = 0.02;

/** A point's kind, read from where its handles lie. */
export function kindOf(line: PathLine, index: number): PointKind {
  const point = line.points[index];
  if (isEnd(line, index)) return point.in || point.out ? "smooth" : "corner";
  if (!point.in || !point.out) return "corner";
  const [one, two] = [long(point.in), long(point.out)];
  if (long(plus(unit(point.in), unit(point.out))) > IN_LINE + 0.1 / Math.min(one, two)) return "corner";
  return Math.abs(one - two) <= Math.max(0.1, AS_LONG * Math.max(one, two)) ? "mirrored" : "smooth";
}

/** `line` with a point made a corner, or its handles put in line: its own, or
 * ones that follow the points beside it. */
export function asKind(line: PathLine, index: number, kind: PointKind): PathLine {
  const point = line.points[index];
  if (kind === "corner") return withPoint(line, index, withHandles(point, {}));
  const auto = line.points.map((_, i) => i === index);
  const made = point.in || point.out ? point : curved(line, auto).points[index];
  if (isEnd(line, index)) {
    // Beside a straight neighbor nothing says which way to bend.
    const next = line.points[index ? index - 1 : 1];
    const toward = times(minus(next, point), 1 / 3);
    const handles = index ? { in: made.in ?? toward } : { out: made.out ?? toward };
    return withPoint(line, index, withHandles(point, handles));
  }
  const [one, two] = [made.in && long(made.in), made.out && long(made.out)];
  const along = unit(
    made.in && made.out ? minus(made.out, made.in) : (made.out ?? times(made.in ?? { x: -1, y: 0 }, -1)),
  );
  const longer = Math.max(one ?? 0, two ?? 0);
  const even = one && two ? (one + two) / 2 : longer;
  const mirrored = kind === "mirrored";
  return withPoint(
    line,
    index,
    withHandles(point, {
      in: times(along, -(mirrored ? even : one || longer)),
      out: times(along, mirrored ? even : two || longer),
    }),
  );
}

/** `line` with a point's handle pulled to `to`, its other one following as the
 * point's kind says, or staying where `alone`. */
export function withHandle(line: PathLine, index: number, side: HandleSide, to: PathPlace, alone: boolean): PathLine {
  const point = line.points[index];
  const held = minus(to, point);
  const facing = point[otherSide(side)];
  const kind = alone ? "corner" : kindOf(line, index);
  const follows =
    facing && kind !== "corner" ? times(unit(held), -(kind === "mirrored" ? long(held) : long(facing))) : facing;
  return withPoint(line, index, withHandles(point, { [side]: held, [otherSide(side)]: follows }));
}

// ---- Through the points ----

/** `line` with every point marked in `auto` bent so the line runs through it:
 * it leaves along the circle through the point and the two beside it. */
export function curved(line: PathLine, auto: readonly boolean[]): PathLine {
  const { points, closed } = line;
  const count = points.length;
  const before = (i: number) => (i || closed ? points[(i + count - 1) % count] : undefined);
  const after = (i: number) => (i < count - 1 || closed ? points[(i + 1) % count] : undefined);
  const ways = points.map((point, i) => {
    const [a, b] = [before(i), after(i)];
    if (!a || !b || a === b) return undefined;
    const way = plus(times(unit(minus(point, a)), apart(point, b)), times(unit(minus(b, point)), apart(a, point)));
    return unit(way);
  });
  // An open line's end takes the direction of the point beside it, mirrored
  // across the middle of the line between them.
  const mirrored = (from: number, beside: number) => {
    const way = auto[beside] ? ways[beside] : undefined;
    const across = unit(minus(points[beside], points[from]));
    return way && minus(times(across, 2 * dot(way, across)), way);
  };
  const pull = (point: PathPlace, to: PathPlace, way: PathPlace) => {
    const span = minus(to, point);
    const cos = long(span) ? dot(way, span) / long(span) : 1;
    return times(way, (2 * long(span)) / (3 * (1 + Math.max(cos, -0.2))));
  };
  return {
    closed,
    points: points.map((point, i) => {
      if (!auto[i]) return point;
      const [a, b] = [before(i), after(i)];
      const way = ways[i] ?? (count > 1 && isEnd(line, i) ? mirrored(i, i ? count - 2 : 1) : undefined);
      return withHandles(point, {
        in: way && a && pull(point, a, times(way, -1)),
        out: way && b && pull(point, b, way),
      });
    }),
  };
}

/** Which points lie as `curved` puts them: those `held` says, or in a path
 * nothing is held of, any that bend. */
export function curvedPoints(line: PathLine, held?: readonly boolean[]): boolean[] {
  const near = (a?: PathPlace, b?: PathPlace) => (a && b ? apart(a, b) <= Math.max(0.1, long(b) * AS_LONG) : a === b);
  const { points } = line;
  const plain = points.every((point) => !point.in && !point.out);
  // Two points alone are a straight line however they were meant.
  const bent = points.map((point) => (points.length < 3 && plain) || !!point.in || !!point.out);
  const auto = held?.length === points.length ? held : bent;
  const made = curved(line, auto);
  return points.map((point, i) => auto[i] && near(point.in, made.points[i].in) && near(point.out, made.points[i].out));
}

// ---- Freehand ----

// The curve from the first of `run` to its last, leaving along `from` and
// arriving along `to`, that lies closest to it by least squares.
function closest(run: readonly PathPlace[], places: readonly number[], from: PathPlace, to: PathPlace): PathCurve {
  const [a, d] = [run[0], run[run.length - 1]];
  let [c00, c01, c11, x0, x1] = [0, 0, 0, 0, 0];
  for (const [i, point] of run.entries()) {
    const u = places[i];
    const v = 1 - u;
    const [b0, b1, b2, b3] = [v * v * v, 3 * u * v * v, 3 * u * u * v, u * u * u];
    const [one, two] = [times(from, b1), times(to, b2)];
    const rest = minus(point, plus(times(a, b0 + b1), times(d, b2 + b3)));
    c00 += dot(one, one);
    c01 += dot(one, two);
    c11 += dot(two, two);
    x0 += dot(one, rest);
    x1 += dot(two, rest);
  }
  const under = c00 * c11 - c01 * c01;
  let first = under ? (x0 * c11 - x1 * c01) / under : 0;
  let second = under ? (c00 * x1 - c01 * x0) / under : 0;
  const whole = apart(a, d);
  const wild = (pull: number) => pull < whole * 0.01 || pull > whole * 3;
  if (wild(first) || wild(second)) first = second = whole / 3;
  return [a, plus(a, times(from, first)), plus(d, times(to, second)), d];
}

function shares(run: readonly PathPlace[]): number[] {
  let along = 0;
  const so = run.map((point, i) => {
    if (i) along += apart(point, run[i - 1]);
    return along;
  });
  return so.map((each) => each / (along || 1));
}

// One curve through `run`. Each round moves every point's place along the
// curve to where the curve comes nearest, which the first guess by length
// misses by several pixels on a tight bend.
function fitted(run: readonly PathPlace[], from: PathPlace, to: PathPlace, slack: number) {
  let places = shares(run);
  let best = { curve: closest(run, places, from, to), worst: Number.POSITIVE_INFINITY, at: run.length >> 1 };
  for (let round = 0; round < 12; round++) {
    const curve = closest(run, places, from, to);
    let [worst, at] = [0, run.length >> 1];
    for (const [i, point] of run.entries()) {
      const away = apart(curveAt(curve, places[i]), point);
      if (away > worst) [worst, at] = [away, i];
    }
    if (worst < best.worst) best = { curve, worst, at };
    // Too far off for more rounds to help: it is split instead.
    if (worst <= slack || (slack > 0.5 && worst > slack * 8)) break;
    places = places.map((u, i) => nearer(curve, u, run[i]));
  }
  return best;
}

// One step of Newton's method toward where the curve passes nearest `point`.
function nearer(curve: PathCurve, u: number, point: PathPlace): number {
  const [a, b, c, d] = curve;
  const v = 1 - u;
  const [p, q, r] = [minus(b, a), minus(c, b), minus(d, c)];
  const slope = plus(plus(times(p, 3 * v * v), times(q, 6 * u * v)), times(r, 3 * u * u));
  const bend = plus(times(minus(q, p), 6 * v), times(minus(r, q), 6 * u));
  const off = minus(curveAt(curve, u), point);
  const under = dot(slope, slope) + dot(off, bend);
  return under ? Math.min(1, Math.max(0, u - dot(off, slope) / under)) : u;
}

// As few curves as stay within `slack` of `run`.
function fitAll(
  run: readonly PathPlace[],
  slack: number,
  from = unit(minus(run[Math.min(3, run.length - 1)], run[0])),
  to = unit(minus(run[Math.max(0, run.length - 4)], run[run.length - 1])),
): PathCurve[] {
  const [first, last] = [run[0], run[run.length - 1]];
  if (run.length < 3) {
    const third = apart(first, last) / 3;
    return [[first, plus(first, times(from, third)), plus(last, times(to, third)), last]];
  }
  const { curve, worst, at } = fitted(run, from, to, slack);
  if (worst <= slack) return [curve];
  const split = Math.min(run.length - 2, Math.max(1, at));
  const back = unit(minus(run[Math.max(0, split - 2)], run[Math.min(run.length - 1, split + 2)]));
  return [
    ...fitAll(run.slice(0, split + 1), slack, from, back),
    ...fitAll(run.slice(split), slack, times(back, -1), to),
  ];
}

/** A line drawn freehand as a path that stays within `slack` of it. */
export function traced(drawn: readonly PathPlace[], slack: number, closed: boolean): PathLine | undefined {
  const run = drawn.filter((place, i) => !i || apart(place, drawn[i - 1]) > 0.01);
  if (run.length < 2) return undefined;
  if (closed) run[run.length - 1] = run[0];
  // Evened out first, so a hand's shake isn't followed.
  const even = run.map((place, i) =>
    i && i < run.length - 1 ? times(plus(plus(run[i - 1], run[i + 1]), times(place, 2)), 1 / 4) : place,
  );
  const curves = fitAll(even, slack);
  const points = curves.map(([a, b], i) =>
    withHandles(a, { in: i ? minus(curves[i - 1][2], a) : undefined, out: minus(b, a) }),
  );
  const [, , pulled, end] = curves[curves.length - 1];
  if (closed && points.length > 1) points[0] = withHandles(points[0], { in: minus(pulled, end), out: points[0].out });
  else points.push(withHandles(end, { in: minus(pulled, end) }));
  return { points, closed: closed && curves.length > 1 };
}
