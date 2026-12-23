import { describe, expect, it } from "vitest";
import {
  type CanvasShape,
  SHAPES,
  shapeMarkup,
  shapePath,
  shapeProportion,
  shapeReach,
  shapeSvg,
} from "../../src/protocol/canvasShape.ts";

const box = { width: 200, height: 100, color: "#c0392b" };
const numbers = (path: string) => [...path.matchAll(/-?[\d.]+/g)].map(([n]) => Number(n));
// The corners of a path of straight lines alone.
function cornersOf(path: string): { x: number; y: number }[] {
  const found = numbers(path);
  return Array.from({ length: found.length / 2 }, (_, i) => ({ x: found[i * 2], y: found[i * 2 + 1] }));
}

describe("a shape's outline", () => {
  it("touches all four sides of its box, whatever its sides or points", () => {
    for (const shape of [
      { shape: "triangle" },
      { shape: "polygon", sides: 5 },
      { shape: "polygon", sides: 7 },
      { shape: "star" },
      { shape: "star", points: 8, innerRadius: 100 },
    ] as const) {
      const corners = cornersOf(shapePath({ ...box, ...shape }));
      expect(Math.min(...corners.map(({ x }) => x))).toBe(0);
      expect(Math.max(...corners.map(({ x }) => x))).toBe(200);
      expect(Math.min(...corners.map(({ y }) => y))).toBe(0);
      expect(Math.max(...corners.map(({ y }) => y))).toBe(100);
    }
  });

  it("has a polygon's flat side down and a star's point up, in the middle", () => {
    for (const sides of [3, 4, 5, 6, 9]) {
      const foot = cornersOf(shapePath({ ...box, shape: "polygon", sides })).filter(({ y }) => y === 100);
      expect(foot).toHaveLength(2);
    }
    for (const points of [3, 5, 6]) {
      const top = cornersOf(shapePath({ ...box, shape: "star", points })).filter(({ y }) => y === 0);
      expect(top[0]).toEqual({ x: 100, y: 0 });
    }
    expect(cornersOf(shapePath({ ...box, shape: "star", points: 9 }))).toHaveLength(18);
  });

  it("rounds a rectangle's corners by no more than half its shorter side", () => {
    const rectangle = { ...box, shape: "rectangle" } as const;
    expect(shapePath(rectangle)).toBe("M0 0H200V100H0Z");
    expect(shapePath({ ...rectangle, cornerRadii: [20, 20, 20, 20] })).toBe(
      "M20 0H180A20 20 0 0 1 200 20V80A20 20 0 0 1 180 100H20A20 20 0 0 1 0 80V20A20 20 0 0 1 20 0Z",
    );
    expect(shapePath({ ...rectangle, cornerRadii: [900, 900, 900, 900] })).toBe(
      shapePath({ ...rectangle, cornerRadii: [50, 50, 50, 50] }),
    );
  });

  it("rounds each corner by its own radius, clockwise from the top left, a square one by no arc", () => {
    const rectangle = { ...box, shape: "rectangle" } as const;
    expect(shapePath({ ...rectangle, cornerRadii: [10, 20, 30, 40] })).toBe(
      "M10 0H180A20 20 0 0 1 200 20V70A30 30 0 0 1 170 100H40A40 40 0 0 1 0 60V10A10 10 0 0 1 10 0Z",
    );
    expect(shapePath({ ...rectangle, cornerRadii: [0, 0, 30, 0] })).toBe("M0 0H200V70A30 30 0 0 1 170 100H0Z");
  });

  it("shrinks all four radii by the same share where two don't fit along a side", () => {
    const rectangle = { ...box, shape: "rectangle" } as const;
    expect(shapePath({ ...rectangle, cornerRadii: [150, 20, 0, 50] })).toBe(
      shapePath({ ...rectangle, cornerRadii: [75, 10, 0, 25] }),
    );
    // The arc ends where the square corner starts: no side between them.
    expect(shapePath({ ...rectangle, cornerRadii: [900, 0, 0, 0] })).toBe("M100 0H200V100H0A100 100 0 0 1 100 0Z");
  });

  it("is regular at its proportion: a square, a circle, a polygon of equal sides", () => {
    expect(shapeProportion({ shape: "rectangle" })).toBe(1);
    expect(shapeProportion({ shape: "ellipse" })).toBe(1);
    for (const sides of [3, 5, 6, 8]) {
      const height = 1000;
      const width = height * shapeProportion({ shape: "polygon", sides });
      const corners = cornersOf(shapePath({ shape: "polygon", sides, width, height }));
      const lengths = corners.map(({ x, y }, i) => {
        const next = corners[(i + 1) % corners.length];
        return Math.hypot(next.x - x, next.y - y);
      });
      for (const length of lengths) expect(length).toBeCloseTo(lengths[0], 1);
    }
  });
});

describe("a shape's stroke", () => {
  const star: CanvasShape = { ...box, shape: "star" };
  const stroke = { width: 6, color: "#ffffff" };

  it("lies twice as wide beneath the fill outside, once over it centered, and clipped to the shape inside", () => {
    const path = shapePath(star);
    const fill = `<path d="${path}" fill="#c0392b"/>`;
    const line = (width: number) => `<path d="${path}" fill="none" stroke="#ffffff" stroke-width="${width}"`;
    expect(shapeMarkup(star)).toBe(fill);
    expect(shapeMarkup(star, { ...stroke, position: "outside" })).toBe(`${line(12)}/>${fill}`);
    expect(shapeMarkup(star, { ...stroke, position: "center" })).toBe(`${fill}${line(6)}/>`);
    const inside = shapeMarkup(star, { ...stroke, position: "inside" });
    expect(inside).toContain(`<path d="${path}"/></clipPath>${fill}${line(12)} clip-path="url(#`);
  });

  it("keeps an outside one off a shape with no fill, which draws nothing without a stroke", () => {
    const clear = { ...star, color: "none" };
    expect(shapeMarkup(clear)).toBe("");
    const outside = shapeMarkup(clear, { ...stroke, position: "outside" });
    expect(outside).toContain('clip-rule="evenodd"');
    expect(outside).not.toContain('fill="none"/>');
    expect(outside).toContain('stroke-width="12" clip-path="url(#');
  });

  it("clips by an id of its own for each shape, size and stroke", () => {
    const idOf = (shape: CanvasShape, width = 6) =>
      shapeMarkup(shape, { ...stroke, width, position: "inside" }).match(/clipPath id="([^"]*)"/)?.[1];
    const card = (...cornerRadii: [number, number, number, number]) =>
      idOf({ ...box, shape: "rectangle", cornerRadii }) ?? "";
    const ids = [
      idOf(star),
      idOf(star, 7),
      idOf({ ...star, points: 6 }),
      idOf({ ...star, width: 201 }),
      card(1, 2, 3, 4),
      card(4, 3, 2, 1),
    ];
    expect(new Set(ids).size).toBe(ids.length);
    expect(card(1, 2, 3, 4)).toMatch(/^[\w-]+$/);
    expect(idOf({ ...star, points: 5 })).toBe(idOf(star));
  });

  it("reaches past the box as far as a corner's miter, which its picture leaves room for", () => {
    expect(shapeReach(star, { ...stroke, position: "inside" })).toBe(0);
    expect(shapeReach(star, { ...stroke, position: "outside" })).toBe(24);
    expect(shapeReach(star, { ...stroke, position: "center" })).toBe(12);
    expect(shapeReach({ shape: "ellipse" }, { ...stroke, position: "outside" })).toBe(6);
    expect(shapeSvg(star, { ...stroke, position: "outside" })).toContain(
      'width="248" height="148" viewBox="-24 -24 248 148"',
    );
  });

  it("writes nothing but numbers and the colors it is given", () => {
    for (const shape of SHAPES) {
      expect(shapeMarkup({ ...box, shape }, { ...stroke, position: "outside" })).not.toMatch(/NaN|undefined|Infinity/);
    }
  });
});
