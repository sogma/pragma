import { describe, expect, it } from "vitest";
import {
  curveAt,
  type PathLine,
  type PathPlace,
  parsePath,
  pathCurves,
  pathText,
} from "../../../src/protocol/canvasPath.ts";
import {
  apart,
  asKind,
  curved,
  curvedPoints,
  goesAround,
  kindOf,
  nearestOn,
  openEnds,
  pathCorners,
  reversed,
  traced,
  withHandle,
  withoutPoint,
  withPointOn,
} from "../../../web/lib/pathEdit.ts";

const read = (text: string): PathLine => {
  const line = parsePath(text);
  if (!line) throw new Error(`can't read ${text}`);
  return line;
};
const WAVE = "M0 50 C20 0 30 0 50 50 C70 100 80 100 100 50";
const BOX = "M0 0 L100 0 L100 100 L0 100 Z";

// Every place `of` runs through, how far the farthest lies from `from`.
const strays = (of: PathLine, from: PathLine) =>
  Math.max(
    ...pathCurves(of).flatMap((curve) =>
      Array.from({ length: 21 }, (_, i) => nearestOn(from, curveAt(curve, i / 20))?.away ?? Number.POSITIVE_INFINITY),
    ),
  );

describe("a place on a path", () => {
  it("is found on its nearest curve, and how far along that", () => {
    const line = read(BOX);
    const beside = nearestOn(line, { x: 40, y: -5 });
    expect(beside?.curve).toBe(0);
    expect(beside?.away).toBeCloseTo(5);
    expect(beside?.x).toBeCloseTo(40);
    expect(nearestOn(line, { x: -3, y: 50 })?.curve).toBe(3);
    // An open one has no line back to its start.
    expect(nearestOn({ ...line, closed: false }, { x: -3, y: 50 })?.curve).not.toBe(3);
    const spot = nearestOn(read(WAVE), { x: 25, y: 12.5 });
    expect(spot?.away).toBeLessThan(0.01);
    expect(spot?.t).toBeCloseTo(0.5, 2);
    expect(nearestOn({ points: [{ x: 1, y: 1 }], closed: false }, { x: 1, y: 1 })).toBeUndefined();
  });

  it("is inside where the line goes around it, twice too, an open one closed straight", () => {
    const ring = read(BOX);
    expect([goesAround(ring, { x: 50, y: 50 }), goesAround(ring, { x: 150, y: 50 })]).toEqual([true, false]);
    const twice = { ...ring, points: [...ring.points, ...ring.points] };
    expect(goesAround(twice, { x: 50, y: 50 })).toBe(true);
    const corner = read("M0 0 L100 0 L100 100");
    expect([goesAround(corner, { x: 80, y: 20 }), goesAround(corner, { x: 20, y: 80 })]).toEqual([true, false]);
  });
});

describe("points added and taken away", () => {
  it("adds one that leaves the line exactly as it was", () => {
    const line = read(WAVE);
    const more = withPointOn(line, { curve: 1, t: 0.3 });
    expect(more.points).toHaveLength(4);
    expect(strays(more, line)).toBeLessThan(0.01);
    expect(strays(line, more)).toBeLessThan(0.01);
    expect(kindOf(more, 2)).toBe("smooth");
    // On a straight side it is a corner, the closing side's last.
    const corner = withPointOn(read(BOX), { curve: 3, t: 0.5 });
    expect(corner.points[4]).toEqual({ x: 0, y: 50 });
  });

  it("takes one away and keeps the line near where it ran", () => {
    const line = read(WAVE);
    const added = withPointOn(line, { curve: 0, t: 0.4 });
    expect(strays(withoutPoint(added, 1), line)).toBeLessThan(0.2);
    expect(pathText(withoutPoint(read(BOX), 1))).toBe("M0 0 L100 100 L0 100 Z");
  });

  it("takes an end away with the curve to it, and leaves no handle past the new one", () => {
    expect(pathText(withoutPoint(read(WAVE), 2))).toBe("M0 50 C20 0 30 0 50 50");
    expect(withoutPoint(read(WAVE), 0).points[0]).toEqual({ x: 50, y: 50, out: { x: 20, y: 50 } });
    const loose = {
      closed: false,
      points: [
        { x: 0, y: 0, in: { x: 1, y: 1 } },
        { x: 9, y: 0, out: { x: 1, y: 1 } },
      ],
    };
    expect(openEnds(loose).points).toEqual([
      { x: 0, y: 0 },
      { x: 9, y: 0 },
    ]);
    expect(openEnds({ ...loose, closed: true })).toEqual({ ...loose, closed: true });
  });

  it("runs the other way with its handles turned", () => {
    expect(pathText(reversed(read(WAVE)))).toBe("M100 50 C80 100 70 100 50 50 C30 0 20 0 0 50");
  });
});

describe("a point's kind", () => {
  const between = (handles: { in?: PathPlace; out?: PathPlace }): PathLine => ({
    closed: false,
    points: [
      { x: 0, y: 0 },
      { x: 50, y: 0, ...handles },
      { x: 100, y: 0 },
    ],
  });

  it("is what its handles do", () => {
    const kinds = [
      {},
      { in: { x: -10, y: 0 } },
      { in: { x: -10, y: 0 }, out: { x: 0, y: 10 } },
      { in: { x: -10, y: 5 }, out: { x: 20, y: -10 } },
      { in: { x: -10, y: 5 }, out: { x: 10, y: -5 } },
      // As the file's decimals leave it.
      { in: { x: -10.02, y: 5 }, out: { x: 10, y: -5.01 } },
    ].map((handles) => kindOf(between(handles), 1));
    expect(kinds).toEqual(["corner", "corner", "corner", "smooth", "mirrored", "mirrored"]);
    expect([kindOf(read(WAVE), 0), kindOf(read(BOX), 0)]).toEqual(["smooth", "corner"]);
  });

  it("is set by lining its handles up, evening them or taking them off", () => {
    const line = between({ in: { x: -10, y: 0 }, out: { x: 0, y: 30 } });
    const smooth = asKind(line, 1, "smooth");
    const mirrored = asKind(line, 1, "mirrored");
    expect([kindOf(smooth, 1), kindOf(mirrored, 1)]).toEqual(["smooth", "mirrored"]);
    const lengths = ({ points }: PathLine) =>
      [points[1].in, points[1].out].map((handle) => Math.round(Math.hypot(handle?.x ?? 0, handle?.y ?? 0)));
    expect([lengths(smooth), lengths(mirrored)]).toEqual([
      [10, 30],
      [20, 20],
    ]);
    expect(asKind(line, 1, "corner").points[1]).toEqual({ x: 50, y: 0 });
  });

  it("bends a corner that had no handles along the points beside it", () => {
    const round = asKind(read(BOX), 0, "mirrored");
    expect(kindOf(round, 0)).toBe("mirrored");
    const { out } = round.points[0];
    expect(Math.abs((out?.x ?? 0) + (out?.y ?? 0))).toBeLessThan(0.01);
    // An end has the one handle that bends a curve.
    expect(Object.keys(asKind(between({}), 0, "smooth").points[0])).toEqual(["x", "y", "out"]);
    expect(Object.keys(asKind(between({}), 2, "smooth").points[2])).toEqual(["x", "y", "in"]);
  });

  it("says how the other handle follows one that is pulled", () => {
    const pulled = (handles: { in?: PathPlace; out?: PathPlace }, alone = false) =>
      withHandle(between(handles), 1, "out", { x: 50, y: 20 }, alone).points[1];
    const near = (at: PathPlace | undefined, x: number, y: number) =>
      expect(apart(at ?? { x: NaN, y: 0 }, { x, y })).toBeLessThan(1e-9);
    near(pulled({ in: { x: -10, y: 0 }, out: { x: 30, y: 0 } }).in, 0, -10);
    near(pulled({ in: { x: -10, y: 0 }, out: { x: 10, y: 0 } }).in, 0, -20);
    near(pulled({ in: { x: -10, y: 0 }, out: { x: 0, y: 9 } }).in, -10, 0);
    near(pulled({ in: { x: -10, y: 0 }, out: { x: 10, y: 0 } }, true).in, -10, 0);
    expect(pulled({}).in).toBeUndefined();
  });
});

describe("a line bent through its points", () => {
  it("is a near circle through four on one, and straight through points in a row", () => {
    const ring = curved({ ...read("M50 0 L100 50 L50 100 L0 50 Z") }, [true, true, true, true]);
    for (const at of pathCorners(ring)) expect(Math.abs(apart(at, { x: 50, y: 50 }) - 50)).toBeLessThan(0.1);
    const row = curved(read("M0 0 L30 0 L100 0"), [true, true, true]);
    for (const at of pathCorners(row)) expect(Math.abs(at.y)).toBeLessThan(1e-9);
  });

  it("leaves a point held as a corner alone, and knows its own points again", () => {
    const auto = [true, false, true, true];
    const line = curved(read("M0 0 L50 40 L100 0 L150 60"), auto);
    expect(line.points[1]).toEqual({ x: 50, y: 40 });
    expect(curvedPoints(line, auto)).toEqual(auto);
    // As a file keeps it, where an end beside a corner is a corner itself.
    expect(curvedPoints(read(pathText(line)))).toEqual([false, false, true, true]);
    // A handle pulled by hand is no longer the line's own.
    const pulled = withHandle(line, 2, "out", { x: 100, y: 90 }, false);
    expect(curvedPoints(pulled, auto)[2]).toBe(false);
  });
});

describe("a freehand line", () => {
  const drag = (of: (t: number) => PathPlace, count = 120) =>
    Array.from({ length: count + 1 }, (_, i) => of(i / count));
  const wave = (t: number) => ({ x: t * 600, y: 200 + 60 * Math.sin(t * 12) });

  it("is followed closely by few points, and by fewer the more it may stray", () => {
    const drawn = drag(wave);
    const [close, loose] = [traced(drawn, 1, false), traced(drawn, 20, false)];
    if (!close || !loose) throw new Error("no line");
    for (const at of drawn) expect(nearestOn(close, at)?.away).toBeLessThan(3);
    expect(close.points.length).toBeLessThan(16);
    expect(loose.points.length).toBeLessThan(close.points.length);
    expect([close.points[0], close.points[close.points.length - 1]].map(({ x }) => x)).toEqual([0, 600]);
  });

  it("closes smoothly where it began, and keeps a sharp corner sharp", () => {
    const ring = traced(
      drag((t) => ({ x: 200 + 100 * Math.cos(t * 2 * Math.PI), y: 200 + 100 * Math.sin(t * 2 * Math.PI) })),
      2,
      true,
    );
    expect(ring?.closed).toBe(true);
    for (const at of pathCorners(ring as PathLine))
      expect(Math.abs(apart(at, { x: 200, y: 200 }) - 100)).toBeLessThan(4);
    const bent = traced(
      drag((t) => (t < 0.5 ? { x: t * 400, y: 0 } : { x: 200, y: (t - 0.5) * 400 })),
      2,
      false,
    );
    expect(Math.min(...(bent?.points ?? []).map((at) => apart(at, { x: 200, y: 0 })))).toBeLessThan(6);
  });

  it("is none for a drag that went nowhere", () => {
    expect(traced([], 1, false)).toBeUndefined();
    expect(
      traced(
        drag(() => ({ x: 5, y: 5 })),
        1,
        false,
      ),
    ).toBeUndefined();
  });
});
