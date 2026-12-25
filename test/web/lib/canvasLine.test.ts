// A line by its two ends: what a pull makes of its box, its direction and its
// gradient, and which presses are on it.
import { describe, expect, it } from "vitest";
import { gradientAs } from "../../../web/lib/canvasGradient.ts";
import {
  endAt,
  endsOf,
  isOnLine,
  type LineLayer,
  lineAcross,
  lineBox,
  movedEnd,
  placeBetween,
  sayLine,
} from "../../../web/lib/canvasLine.ts";

const LINE: LineLayer = {
  kind: "shape",
  shape: "line",
  name: "Line",
  x: 100,
  y: 50,
  width: 200,
  height: 1,
  color: "#000000",
  opacity: 1,
};
const line = (over: Partial<LineLayer> = {}): LineLayer => ({ ...LINE, ...over });

describe("an end pulled to the pointer", () => {
  it("lands on a whole pixel, or on an eighth of a turn, no farther than a line may reach", () => {
    const fixed = { x: 10, y: 10 };
    expect(endAt(fixed, { x: 40.4, y: 19.6 }, false, 1000)).toEqual({ x: 40, y: 20 });
    expect(endAt(fixed, { x: 60, y: 15 }, true, 1000)).toEqual({ x: 60, y: 10 });
    // A slanted one stays at 45° above and below 0 alike.
    for (const y of [40.5, -20.5]) {
      const { x: dx, y: dy } = endAt({ x: 0, y: 0 }, { x: 33.5, y }, true, 1000);
      expect(Math.abs(dx)).toBe(Math.abs(dy));
    }
    expect(endAt(fixed, { x: 5000, y: -5000 }, false, 1000)).toEqual({ x: 1010, y: -990 });
  });

  it("keeps the other in place, turning the box about as it passes", () => {
    const moved = movedEnd(line(), "to", { x: 40, y: 20 });
    expect(moved).toEqual({ x: 40, y: 20, width: 60, height: 30, direction: "up-left" });
    expect(endsOf(moved)).toEqual({ from: { x: 100, y: 50 }, to: { x: 40, y: 20 } });
    expect(movedEnd(line(), "from", { x: 300, y: 0 })).toMatchObject({ x: 300, y: 0, height: 50, direction: "down" });
  });

  it("stops a pixel short of the other, on the side it came from", () => {
    expect(endsOf(movedEnd(line(), "to", { x: 100, y: 50 })).to).toEqual({ x: 101, y: 50 });
    expect(endsOf(movedEnd(line(), "from", { x: 300, y: 50 })).from).toEqual({ x: 299, y: 50 });
  });

  it("carries a gradient along, one nobody drew from the new start to the new end", () => {
    const linear = line({ gradient: gradientAs("linear", line()) });
    expect(linear.gradient).toMatchObject({ from: { x: 0, y: 50 }, to: { x: 100, y: 50 } });
    const down = movedEnd(linear, "to", { x: 300, y: 150 });
    expect(down.gradient).toMatchObject({ from: { x: 0, y: 0 }, to: { x: 100, y: 100 } });
    const drawn = { ...gradientAs("linear", line()), from: { x: 25, y: 50 }, to: { x: 75, y: 50 } };
    const { gradient } = movedEnd(line({ gradient: drawn }), "to", { x: 300, y: 250 });
    expect([gradient?.from.x, gradient?.from.y].map((n) => Math.round(n ?? 0))).toEqual([25, 25]);
    expect([gradient?.to.x, gradient?.to.y].map((n) => Math.round(n ?? 0))).toEqual([75, 75]);
  });

  it("says its length and the way it runs", () => {
    expect(sayLine({ from: { x: 0, y: 0 }, to: { x: 30, y: 40 } })).toBe("50 px · 53°");
    expect(sayLine({ from: { x: 0, y: 0 }, to: { x: 0, y: -10 } })).toBe("10 px · 270°");
    expect(sayLine({ from: { x: 0, y: 0 }, to: { x: 1000, y: -1 } })).toBe("1000 px · 0°");
  });
});

describe("a press on a line", () => {
  const on = (layer: LineLayer, x: number, y: number, slack = 6) => isOnLine(layer, { x, y }, slack);

  it("is near it, or anywhere on a thick one, its stroke or its heads, but not beside them", () => {
    expect([on(line(), 200, 56), on(line(), 200, 57), on(line(), 95, 50), on(line(), 93, 50)]).toEqual([
      true,
      false,
      true,
      false,
    ]);
    const thick = line({ thickness: 40 });
    expect([on(thick, 200, 69), on(thick, 200, 71)]).toEqual([true, false]);
    const stroked = line({ thickness: 40, stroke: { width: 10, color: "#ffffff", position: "outside" } });
    expect([on(stroked, 200, 79), on(stroked, 200, 81)]).toEqual([true, false]);
    const headed = line({ thickness: 10, arrowheads: { start: "none", end: "circle", size: 100 } });
    expect([on(headed, 280, 68), on(headed, 200, 68)]).toEqual([true, false]);
  });

  it("is nowhere else in the box of a slanted one", () => {
    const slanted = line({ height: 200, direction: "down-right" });
    expect([on(slanted, 200, 150), on(slanted, 290, 60)]).toEqual([true, false]);
  });
});

describe("a line's box laid along it", () => {
  it("is as wide as its widest head, whichever way it runs", () => {
    const place = placeBetween({ from: { x: 0, y: 0 }, to: { x: 30, y: 40 } });
    const { across } = lineAcross(line({ arrowheads: { start: "open", end: "triangle", size: 100 } }));
    expect(across).toBe(24);
    const box = lineBox(endsOf(place), across);
    expect(box).toMatchObject({ x: -10, y: 8, width: 50, height: 24 });
    expect(box.rotation).toBeCloseTo(53.13);
  });
});
