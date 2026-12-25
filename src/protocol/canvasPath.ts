// The line of a canvas's path shape: its words in `data-path`, an SVG path's
// in percent of the layer's box, and the curves it runs along
// (docs/protocol.md's "Canvas layers").

export interface PathPlace {
  x: number;
  y: number;
}

/** A point on the line. A handle is how far from the point the curve before
 * it (`in`) or after it (`out`) is pulled, and absent for no pull. */
export interface PathPoint extends PathPlace {
  in?: PathPlace;
  out?: PathPlace;
}

export interface PathLine {
  points: readonly PathPoint[];
  /** Whether it runs on from its last point to its first. */
  closed: boolean;
}

/** A cubic curve: where it starts, its two controls and where it ends. */
export type PathCurve = readonly [PathPlace, PathPlace, PathPlace, PathPlace];

/** What a number may be, in percent of the box: the controls of a curve that
 * stays inside the box never lie farther out. */
export const PATH_LIMITS = { min: -200, max: 300 } as const;

const plus = (a: PathPlace, b?: PathPlace): PathPlace => (b ? { x: a.x + b.x, y: a.y + b.y } : { x: a.x, y: a.y });
const same = (a: PathPlace, b: PathPlace) => a.x === b.x && a.y === b.y;

/** `line` with every place put through `scale` and `shift`. */
export function movedLine({ points, closed }: PathLine, scale: PathPlace, shift: PathPlace = { x: 0, y: 0 }): PathLine {
  const handle = (at?: PathPlace) => at && { x: at.x * scale.x, y: at.y * scale.y };
  return {
    closed,
    points: points.map((point) =>
      withHandles(plus({ x: point.x * scale.x, y: point.y * scale.y }, shift), {
        in: handle(point.in),
        out: handle(point.out),
      }),
    ),
  };
}

/** A point at `at` with the handles that pull at all. */
export function withHandles({ x, y }: PathPlace, handles: Pick<PathPoint, "in" | "out">): PathPoint {
  const pulls = (handle?: PathPlace) => handle && (handle.x !== 0 || handle.y !== 0);
  return {
    x,
    y,
    ...(pulls(handles.in) && { in: handles.in }),
    ...(pulls(handles.out) && { out: handles.out }),
  };
}

/** The curves between the points, in order, the closing one last. */
export function pathCurves({ points, closed }: PathLine): PathCurve[] {
  return points.slice(0, closed ? undefined : -1).map((from, i) => {
    const to = points[(i + 1) % points.length];
    return [from, plus(from, from.out), plus(to, to.in), to];
  });
}

export const isStraight = ([a, b, c, d]: PathCurve) => same(a, b) && same(c, d);

const NUMBER = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;
const COUNTS: Record<string, number> = { M: 2, L: 2, C: 6, Z: 0 };

/** The line an attribute's text says, or undefined for one this host can't
 * draw. */
export function parsePath(text: string): PathLine | undefined {
  const [before, ...parts] = text.split(/([A-Za-z])/);
  if (before.trim()) return undefined;
  const points: PathPoint[] = [];
  let closed = false;
  for (let i = 0; i < parts.length; i += 2) {
    const command = parts[i];
    const words = parts[i + 1].trim() ? parts[i + 1].trim().split(/\s*,\s*|\s+/) : [];
    const numbers = words.map(Number);
    if (closed || words.length !== COUNTS[command] || (command === "M") !== (i === 0)) return undefined;
    if (!words.every((word, at) => NUMBER.test(word) && inLimits(numbers[at]))) return undefined;
    if (command === "Z") {
      closed = true;
      continue;
    }
    const [x, y] = numbers.slice(-2);
    const last = points.at(-1);
    if (command !== "C" || !last) {
      points.push({ x, y });
      continue;
    }
    const [x1, y1, x2, y2] = numbers;
    points[points.length - 1] = withHandles(last, { in: last.in, out: { x: x1 - last.x, y: y1 - last.y } });
    points.push(withHandles({ x, y }, { in: { x: x2 - x, y: y2 - y } }));
  }
  // A curve that closes the line ends where it began: one point, not two.
  const last = points.at(-1);
  if (closed && last && points.length > 1 && same(points[0], last)) {
    points.pop();
    points[0] = withHandles(points[0], { in: last.in, out: points[0].out });
  }
  return points.length > 1 ? { points, closed } : undefined;
}

const inLimits = (n: number) => n >= PATH_LIMITS.min && n <= PATH_LIMITS.max;

/** A line as its attribute holds it. */
export const pathText = (line: PathLine): string => svgPath(line, 4, " ");

/** The line's SVG path in a box of this size, in the box's pixels. */
export const pathIn = (line: PathLine, { width, height }: { width: number; height: number }): string =>
  svgPath(movedLine(line, { x: width / 100, y: height / 100 }), 3, "");

/** A line in its own units as an SVG path. */
export function svgPath(line: PathLine, decimals = 2, between = ""): string {
  const place = ({ x, y }: PathPlace) => `${Number(x.toFixed(decimals)) + 0} ${Number(y.toFixed(decimals)) + 0}`;
  const curves = pathCurves(line);
  const words = curves.map((curve, i) => {
    const [, one, two, to] = curve;
    if (!isStraight(curve)) return `C${place(one)} ${place(two)} ${place(to)}`;
    // Z itself draws a straight way back to the start.
    return line.closed && i === curves.length - 1 ? "" : `L${place(to)}`;
  });
  return [line.points.length ? `M${place(line.points[0])}` : "", ...words, line.closed ? "Z" : ""]
    .filter(Boolean)
    .join(between);
}

/** Where a curve is `t` of the way along, from 0 to 1. */
export function curveAt([a, b, c, d]: PathCurve, t: number): PathPlace {
  const u = 1 - t;
  const at = (axis: "x" | "y") =>
    u * u * u * a[axis] + 3 * u * u * t * b[axis] + 3 * u * t * t * c[axis] + t * t * t * d[axis];
  return { x: at("x"), y: at("y") };
}

/** The smallest box around the line itself, its handles left out. */
export function pathBounds(line: PathLine): { left: number; top: number; right: number; bottom: number } {
  const xs = line.points.map(({ x }) => x);
  const ys = line.points.map(({ y }) => y);
  for (const curve of pathCurves(line)) {
    if (isStraight(curve)) continue;
    for (const t of turnsOf(curve, "x")) xs.push(curveAt(curve, t).x);
    for (const t of turnsOf(curve, "y")) ys.push(curveAt(curve, t).y);
  }
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}

// Where along a curve one axis turns back: the roots of its slope.
function turnsOf([a, b, c, d]: PathCurve, axis: "x" | "y"): number[] {
  const [p, q, r] = [b[axis] - a[axis], c[axis] - b[axis], d[axis] - c[axis]];
  const [square, linear] = [p - 2 * q + r, 2 * (q - p)];
  if (Math.abs(square) < 1e-12) return linear ? [-p / linear].filter((t) => t > 0 && t < 1) : [];
  const under = linear * linear - 4 * square * p;
  if (under < 0) return [];
  const root = Math.sqrt(under);
  return [(-linear + root) / (2 * square), (-linear - root) / (2 * square)].filter((t) => t > 0 && t < 1);
}
