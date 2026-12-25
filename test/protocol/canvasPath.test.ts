import { describe, expect, it } from "vitest";
import {
  curveAt,
  movedLine,
  type PathLine,
  parsePath,
  pathBounds,
  pathCurves,
  pathIn,
  pathText,
} from "../../src/protocol/canvasPath.ts";

const read = (text: string): PathLine => {
  const line = parsePath(text);
  if (!line) throw new Error(`can't read ${text}`);
  return line;
};

describe("a path's text", () => {
  it("reads points, the pull of the curves beside each, and whether the line closes", () => {
    expect(read("M0 100 L50 0")).toEqual({
      closed: false,
      points: [
        { x: 0, y: 100 },
        { x: 50, y: 0 },
      ],
    });
    expect(read("M0 100 C20 40 60 0 100 0 L100 100 Z")).toEqual({
      closed: true,
      points: [
        { x: 0, y: 100, out: { x: 20, y: -60 } },
        { x: 100, y: 0, in: { x: -40, y: 0 } },
        { x: 100, y: 100 },
      ],
    });
  });

  it("reads one point where a curve closes the line, with the pull on both its sides", () => {
    const line = read("M0 50 C0 20 20 0 50 0 C80 0 0 80 0 50 Z");
    expect(line.points).toEqual([
      { x: 0, y: 50, out: { x: 0, y: -30 }, in: { x: 0, y: 30 } },
      { x: 50, y: 0, in: { x: -30, y: 0 }, out: { x: 30, y: 0 } },
    ]);
    expect(pathText(line)).toBe("M0 50 C0 20 20 0 50 0 C80 0 0 80 0 50 Z");
  });

  it("is written one way however it was spelled, with no more than 4 decimals", () => {
    expect(pathText(read(" M 0,0L 10.123456 , 5\n C 1. .5 2 2 50 50Z "))).toBe("M0 0 L10.1235 5 C1 0.5 2 2 50 50 Z");
    expect(pathText(read("M0 0 L50 0 L50 50 L0 0 Z"))).toBe("M0 0 L50 0 L50 50 Z");
    expect(
      pathText({
        closed: false,
        points: [
          { x: -0.00001, y: 0 },
          { x: 1 / 3, y: 1 },
        ],
      }),
    ).toBe("M0 0 L0.3333 1");
  });

  it("is refused where it says what no path of a canvas does", () => {
    for (const text of [
      "",
      "M0 0",
      "M0 0 Z",
      "M0 0 L0 0 Z",
      "L0 0 L1 1",
      "0 0 M0 0 L1 1",
      "M0 0 M1 1 L2 2",
      "M0 0 L1 1 Z L2 2",
      "M0 0 L1 1 Z Z",
      "M0 0 l1 1",
      "M0 0 H5",
      "M0 0 Q1 1 2 2",
      "M0 0 L1",
      "M0 0 L1 1 2 2",
      "M0 0 L1e1 1",
      "M0 0 L+1 1",
      "M0 0 L1,,1 1",
      "M0 0 L301 1",
      "M0 0 L1 -201",
      "M0 0 C1 1 2 2 NaN 3",
    ]) {
      expect(parsePath(text), text).toBeUndefined();
    }
  });
});

describe("a path's line", () => {
  it("runs through its curves in order, the closing one last", () => {
    const line = read("M0 0 L100 0 C100 50 50 100 0 100 Z");
    expect(pathCurves(line)).toHaveLength(3);
    expect(pathCurves({ ...line, closed: false })).toHaveLength(2);
    expect(pathCurves(line)[2].map(({ x, y }) => [x, y])).toEqual([
      [0, 100],
      [0, 100],
      [0, 0],
      [0, 0],
    ]);
    expect(curveAt(pathCurves(line)[1], 0.5)).toEqual({ x: 68.75, y: 68.75 });
  });

  it("stretches with its box, its handles too", () => {
    const line = read("M0 100 C20 40 60 0 100 0");
    expect(pathIn(line, { width: 300, height: 50 })).toBe("M0 50C60 20 180 0 300 0");
    expect(movedLine(line, { x: 1, y: 1 }, { x: 10, y: -5 }).points[0]).toEqual({
      x: 10,
      y: 95,
      out: { x: 20, y: -60 },
    });
  });

  it("is bounded by itself, not by its handles", () => {
    expect(pathBounds(read("M0 0 C0 -40 100 -40 100 0"))).toEqual({ left: 0, top: -30, right: 100, bottom: 0 });
    // One that turns back past its ends along both axes.
    const wide = pathBounds(read("M50 0 C150 50 -50 100 50 150"));
    expect([wide.left, wide.right].map(Math.round)).toEqual([21, 79]);
    expect([wide.top, wide.bottom]).toEqual([0, 150]);
    expect(pathBounds(read("M10 20 L30 5"))).toEqual({ left: 10, top: 5, right: 30, bottom: 20 });
  });
});
