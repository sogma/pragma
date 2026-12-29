// A text's letters as loops, from the outlines the host draws it with
// (docs/protocol.md's "Canvas layers"), so what is made solid of a text is
// what its flat layer shows.
import type { CanvasTextOutlinesResponse } from "../../src/protocol/api.ts";
import { el } from "./dom.ts";
import { outlinesOf } from "./imageCut.ts";
import { type Loop, loopArea, type Point } from "./outlineLoops.ts";

type Outlines = NonNullable<CanvasTextOutlinesResponse>;

const GLYPH = /<path transform="matrix\(([^)]*)\)" d="([^"]*)"(?: stroke-width="([\d.]+)")?/g;
const COMMAND = /([MLQCZ])([^MLQCZ]*)/g;
const numbers = (text: string): number[] => (text.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);

// How far a curve's straight steps may stray from it.
const SLACK = 0.035;
// How large a thickened letter is drawn to be traced: in pixels for each unit
// of its loops, and along its longer side at most.
const FINE = 3;
const LONGEST = 2048;
// An SVG's miter limit, which the host draws the line along a letter with.
const MITER = 4;

/** The letters about the middle of the text's box, `scale` times as large. */
export function glyphLoops(
  { svg, boxWidth, boxHeight }: Pick<Outlines, "svg" | "boxWidth" | "boxHeight">,
  scale: number,
): Loop[] {
  const letters = new Map<string, Loop[]>();
  // A letter's loops in its font's units, kept for the next one like it.
  const thickened = (path: string, line: string, unit: number): Loop[] => {
    const key = `${unit} ${line} ${path}`;
    const loops = letters.get(key) ?? traced(path, Number(line), unit * FINE);
    letters.set(key, loops);
    return loops;
  };
  return [...svg.matchAll(GLYPH)].flatMap(([, matrix, path, line]) => {
    const [a, b, c, d, e, f] = numbers(matrix);
    const placed = (x: number, y: number): Point => ({
      x: (a * x + c * y + e - boxWidth / 2) * scale,
      y: (boxHeight / 2 - (b * x + d * y + f)) * scale,
    });
    const loops = line
      ? thickened(path, line, a * scale).map((loop) => loop.map(({ x, y }) => placed(x, y)))
      : flattened(path, placed);
    // Fonts differ in which way a letter's outline runs, and where two letters
    // overlap, two that run apart would cancel out.
    const area = loops.reduce((sum, loop) => sum + loopArea(loop), 0);
    return area < 0 ? loops.map((loop) => [...loop].reverse()) : loops;
  });
}

// The outlines of a letter with a line drawn along its own. They are read off
// a picture of it: worked out, a stroke that crosses itself or ends in a hair,
// as a connected script's do, comes out with pieces missing.
function traced(path: string, line: number, pixels: number): Loop[] {
  const given = numbers(path);
  if (!given.length) return [];
  const [xs, ys] = [0, 1].map((axis) => given.filter((_, i) => i % 2 === axis));
  const [left, top, right, bottom] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const around = (MITER * line) / 2 + 2 / pixels;
  const [across, down] = [right - left + 2 * around, bottom - top + 2 * around];
  const by = Math.min(pixels, LONGEST / Math.max(across, down));
  const canvas = el("canvas");
  canvas.width = Math.ceil(across * by);
  canvas.height = Math.ceil(down * by);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("This text's letters couldn't be drawn.");
  context.setTransform(by, 0, 0, by, (around - left) * by, (around - top) * by);
  const letter = new Path2D(path);
  context.lineWidth = line;
  context.miterLimit = MITER;
  context.fill(letter);
  context.stroke(letter);
  const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
  return outlinesOf(new Uint32Array(data.buffer), width, height).map((loop) =>
    loop.map(({ x, y }) => ({
      x: (x + width / 2) / by - around + left,
      y: (height / 2 - y) / by - around + top,
    })),
  );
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
