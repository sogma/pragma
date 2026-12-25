import { describe, expect, it } from "vitest";
import {
  type AreaBox,
  type AreaShape,
  areaBox,
  coveredRows,
  movedArea,
  outlinesOf,
} from "../../src/protocol/canvasArea.ts";

const box = (x: number, y: number, width: number, height: number): AreaBox => ({ x, y, width, height });
const rectangle = (...sides: [number, number, number, number]): AreaShape => ({ kind: "rectangle", ...box(...sides) });
const ring: AreaShape = {
  kind: "outlines",
  outlines: [
    [0, 0, 10, 0, 10, 10, 0, 10],
    [2, 2, 2, 8, 8, 8, 8, 2],
  ],
};

// Each cell's share, a row of the grid to a row.
function covered(shape: AreaShape, over: AreaBox, size: { width: number; height: number } = over): number[][] {
  const rows = Array.from({ length: size.height }, () => new Array<number>(size.width).fill(0));
  coveredRows(shape, over, size, (row, shares) => {
    rows[row] = [...shares].map((share) => Math.round(share * 1000) / 1000);
  });
  return rows;
}
const total = (rows: number[][]) => rows.flat().reduce((sum, share) => sum + share, 0);

describe("an area's cells", () => {
  it("counts a cell for the share of it that lies inside", () => {
    expect(covered(rectangle(0.5, 0.25, 2, 1), box(0, 0, 4, 2))).toEqual([
      [0.375, 0.75, 0.375, 0],
      [0.125, 0.25, 0.125, 0],
    ]);
  });

  it("sums to the area, for a curve and a slope alike", () => {
    expect(total(covered({ kind: "ellipse", ...box(3.3, 5.7, 80, 60) }, box(0, 0, 100, 80)))).toBeCloseTo(
      Math.PI * 40 * 30,
      -1,
    );
    const triangle: AreaShape = { kind: "outlines", outlines: [[5, 5, 55, 20, 12, 47]] };
    const twice = 50 * 42 - 7 * 15;
    expect(total(covered(triangle, box(0, 0, 60, 60)))).toBeCloseTo(twice / 2, 1);
  });

  it("leaves a hole out, and holds all a line went around where it crosses itself", () => {
    expect(total(covered(ring, box(0, 0, 10, 10)))).toBe(64);
    const loop = [
      { x: 0, y: 0 },
      { x: 8, y: 0 },
      { x: 8, y: 8 },
      { x: 0, y: 8 },
    ];
    expect(total(covered({ kind: "polygon", points: [...loop, ...loop] }, box(0, 0, 10, 10)))).toBe(64);
  });

  it("reads a part of the area, and past a band of rows, as the whole does", () => {
    const shape: AreaShape = { kind: "ellipse", ...box(-20, -30, 200, 260) };
    const whole = covered(shape, box(-30, -40, 220, 280));
    const part = covered(shape, box(10, 20, 50, 150));
    expect(part).toEqual(whole.slice(60, 210).map((row) => row.slice(40, 90)));
  });

  it("reads coarser or finer cells than pixels", () => {
    expect(covered(rectangle(0, 0, 3, 2), box(0, 0, 4, 4), { width: 2, height: 2 })).toEqual([
      [1, 0.5],
      [0, 0],
    ]);
  });
});

describe("an area's outlines", () => {
  it("measures the box around all of them", () => {
    expect(
      areaBox({
        kind: "outlines",
        outlines: [
          [5, 6, 9, 6, 9, 8],
          [1, 2, 3, 2, 3, 20],
        ],
      }),
    ).toEqual(box(1, 2, 8, 18));
  });

  it("moves every kind of area", () => {
    const by = { x: 10, y: -2 };
    for (const shape of [ring, rectangle(1, 2, 3, 4), { kind: "polygon", points: [{ x: 1, y: 2 }] } as AreaShape]) {
      const from = areaBox(shape);
      expect(areaBox(movedArea(shape, by))).toEqual({ ...from, x: from.x + 10, y: from.y - 2 });
      expect(movedArea(shape, { x: 0, y: 0 })).toBe(shape);
    }
  });

  it("stays within a fiftieth of a pixel of a large ellipse", () => {
    const [outline] = outlinesOf({ kind: "ellipse", ...box(-4000, -4000, 8000, 8000) });
    const [x, y] = [(outline[0] + outline[2]) / 2, (outline[1] + outline[3]) / 2];
    expect(4000 - Math.hypot(x, y)).toBeLessThanOrEqual(0.0201);
  });
});
