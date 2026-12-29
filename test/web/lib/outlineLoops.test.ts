import { describe, expect, it } from "vitest";
import {
  boxOf,
  hullOf,
  joinLoops,
  type Loop,
  loopArea,
  loopLength,
  piecesOf,
  windings,
} from "../../../web/lib/outlineLoops.ts";

const square = (x: number, y: number, side: number): Loop => [
  { x, y },
  { x: x + side, y },
  { x: x + side, y: y + side },
  { x, y: y + side },
];
const round = (x: number, y: number, radius: number, steps = 64): Loop =>
  Array.from({ length: steps }, (_, i) => {
    const angle = (2 * Math.PI * i) / steps;
    return { x: x + radius * Math.cos(angle), y: y + radius * Math.sin(angle) };
  });
const hole = (loop: Loop): Loop => [...loop].reverse();
const area = (loops: readonly Loop[]) => loops.reduce((sum, loop) => sum + loopArea(loop), 0);

describe("loops", () => {
  it("have an area with a sign, a length and a box", () => {
    expect(loopArea(square(0, 0, 10))).toBe(100);
    expect(loopArea(hole(square(0, 0, 10)))).toBe(-100);
    expect(loopLength(square(5, 5, 10))).toBe(40);
    expect(boxOf([square(0, 0, 10), square(20, 5, 10)])).toEqual({ left: 0, bottom: 0, right: 30, top: 15 });
  });

  it("go around a point as often as they do", () => {
    expect(windings([square(0, 0, 10), square(5, 5, 10)], { x: 7, y: 7 })).toBe(2);
    expect(windings([square(0, 0, 10), hole(square(2, 2, 4))], { x: 4, y: 4 })).toBe(0);
    expect(windings([square(0, 0, 10)], { x: 11, y: 4 })).toBe(0);
  });
});

describe("joining", () => {
  it("leaves loops that touch nothing alone", () => {
    const joined = joinLoops([square(0, 0, 10), square(20, 0, 10), hole(square(23, 3, 4))]);
    expect(joined).toHaveLength(3);
    expect(area(joined)).toBeCloseTo(184, 6);
  });

  it("makes one outline of two that overlap, with no edge left inside", () => {
    const joined = joinLoops([square(0, 0, 10), square(5, 5, 10)]);
    expect(joined).toHaveLength(1);
    expect(area(joined)).toBeCloseTo(175, 0);
    expect(joined[0]).toHaveLength(8);
  });

  it("drops one that lies in another, and keeps the hole two of them leave open", () => {
    expect(area(joinLoops([square(0, 0, 10), square(3, 3, 4)]))).toBeCloseTo(100, 0);
    // Four bars around a square opening.
    const bar = (x: number, y: number, width: number, height: number): Loop => [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ];
    const joined = joinLoops([bar(0, 0, 30, 10), bar(0, 20, 30, 10), bar(0, 0, 10, 30), bar(20, 0, 10, 30)]);
    expect(joined.map((loop) => Math.sign(loopArea(loop))).sort()).toEqual([-1, 1]);
    expect(area(joined)).toBeCloseTo(800, 0);
  });

  it("takes an outline running either way, and one that crosses itself", () => {
    expect(area(joinLoops([hole(square(0, 0, 10)), hole(square(5, 0, 10))]))).toBeCloseTo(150, 0);
    // A bow tie: its two halves run apart, and both are solid.
    const bow = [
      { x: 0, y: 0 },
      { x: 10, y: 10 },
      { x: 10, y: 0 },
      { x: 0, y: 10 },
    ];
    expect(area(joinLoops([bow]))).toBeCloseTo(50, 0);
  });

  it("drops what is too small to see", () => {
    expect(joinLoops([square(0, 0, 0.5), [{ x: 0, y: 0 }]])).toEqual([]);
  });
});

describe("pieces", () => {
  it("each have the holes in them, an island in a hole being a piece of its own", () => {
    const ring = [round(0, 0, 40), hole(round(0, 0, 30)), round(0, 0, 20), hole(round(0, 0, 10))];
    const pieces = piecesOf([...ring, square(100, 0, 10)]);
    expect(pieces.map((piece) => piece.length).sort()).toEqual([1, 2, 2]);
    const inner = pieces.find(([outline]) => Math.abs(loopArea(outline) - Math.PI * 400) < 10);
    expect(loopLength(inner?.[1] ?? [])).toBeCloseTo(2 * Math.PI * 10, 0);
  });
});

describe("the hull", () => {
  it("has only the outermost points", () => {
    expect(hullOf([square(0, 0, 10), square(3, 3, 2), square(8, 8, 6)])).toHaveLength(6);
    expect(hullOf([])).toEqual([]);
  });
});
