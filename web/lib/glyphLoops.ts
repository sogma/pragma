// A text's letters as loops, from the outlines the host draws it with
// (docs/protocol.md's "Canvas layers"), so what is made solid of a text is
// what its flat layer shows.
import type { CanvasTextOutlinesResponse } from "../../src/protocol/api.ts";
import { type Loop, loopArea, type Point } from "./outlineLoops.ts";

type Outlines = NonNullable<CanvasTextOutlinesResponse>;

const GLYPH = /<path transform="matrix\(([^)]*)\)" d="([^"]*)"/g;
const COMMAND = /([MLQCZ])([^MLQCZ]*)/g;
const numbers = (text: string): number[] => (text.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);

// How far a curve's straight steps may stray from it.
const SLACK = 0.035;

/** The letters about the middle of the text's box, `scale` times as large. */
export function glyphLoops(
  { svg, boxWidth, boxHeight }: Pick<Outlines, "svg" | "boxWidth" | "boxHeight">,
  scale: number,
): Loop[] {
  return [...svg.matchAll(GLYPH)].flatMap(([, matrix, path]) => {
    const [a, b, c, d, e, f] = numbers(matrix);
    const loops = flattened(path, (x, y) => ({
      x: (a * x + c * y + e - boxWidth / 2) * scale,
      y: (boxHeight / 2 - (b * x + d * y + f)) * scale,
    }));
    // Fonts differ in which way a letter's outline runs, and where two letters
    // overlap, two that run apart would cancel out.
    const area = loops.reduce((sum, loop) => sum + loopArea(loop), 0);
    return area < 0 ? loops.map((loop) => [...loop].reverse()) : loops;
  });
}

function flattened(path: string, placed: (x: number, y: number) => Point): Loop[] {
  const loops: Loop[] = [];
  let loop: Point[] = [];
  const done = () => {
    if (loop.length > 2) loops.push(loop);
    loop = [];
  };
  for (const [, command, rest] of path.matchAll(COMMAND)) {
    const given = numbers(rest);
    if (command === "M") done();
    const points = given.flatMap((x, i) => (i % 2 ? [] : [placed(x, given[i + 1])]));
    const from = loop.at(-1);
    if ((command === "Q" || command === "C") && from) loop.push(...curved([from, ...points]));
    else loop.push(...points);
  }
  done();
  return loops;
}

// The points of a curve with one or two handles after its first, close enough
// together to pass for it.
function curved(curve: readonly Point[]): Point[] {
  const bend = Math.max(
    ...curve
      .slice(2)
      .map((c, i) => Math.hypot(curve[i].x - 2 * curve[i + 1].x + c.x, curve[i].y - 2 * curve[i + 1].y + c.y)),
  );
  const degree = curve.length - 1;
  const steps = Math.max(1, Math.ceil(Math.sqrt((degree * (degree - 1) * bend) / (8 * SLACK))));
  return Array.from({ length: steps }, (_, i) => {
    const t = (i + 1) / steps;
    let points = curve;
    while (points.length > 1)
      points = points
        .slice(1)
        .map((p, k) => ({ x: points[k].x + (p.x - points[k].x) * t, y: points[k].y + (p.y - points[k].y) * t }));
    return points[0];
  });
}
