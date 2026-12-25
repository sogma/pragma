import { describe, expect, it } from "vitest";
import {
  type CanvasShape,
  isFilled,
  isOpen,
  SHAPES,
  type ShapeStroke,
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
    expect(shapePath(rectangle)).toBe("M0 0L200 0L200 100L0 100Z");
    expect(shapePath({ ...rectangle, cornerRadii: [20, 20, 20, 20] })).toBe(
      "M0 20A20 20 0 0 1 20 0L180 0A20 20 0 0 1 200 20L200 80A20 20 0 0 1 180 100L20 100A20 20 0 0 1 0 80Z",
    );
    expect(shapePath({ ...rectangle, cornerRadii: [900, 900, 900, 900] })).toBe(
      shapePath({ ...rectangle, cornerRadii: [50, 50, 50, 50] }),
    );
  });

  it("rounds each corner by its own radius, clockwise from the top left, a square one by no arc", () => {
    const rectangle = { ...box, shape: "rectangle" } as const;
    expect(shapePath({ ...rectangle, cornerRadii: [10, 20, 30, 40] })).toBe(
      "M0 10A10 10 0 0 1 10 0L180 0A20 20 0 0 1 200 20L200 70A30 30 0 0 1 170 100L40 100A40 40 0 0 1 0 60Z",
    );
    expect(shapePath({ ...rectangle, cornerRadii: [0, 0, 30, 0] })).toBe(
      "M0 0L200 0L200 70A30 30 0 0 1 170 100L0 100Z",
    );
  });

  it("shrinks all four radii by the same share where two don't fit along a side", () => {
    const rectangle = { ...box, shape: "rectangle" } as const;
    expect(shapePath({ ...rectangle, cornerRadii: [150, 20, 0, 50] })).toBe(
      shapePath({ ...rectangle, cornerRadii: [75, 10, 0, 25] }),
    );
    // The arc ends where the square corner starts: no side between them.
    expect(shapePath({ ...rectangle, cornerRadii: [900, 0, 0, 0] })).toBe(
      "M0 100A100 100 0 0 1 100 0L200 0L200 100L0 100Z",
    );
  });

  it("rounds every corner of a triangle, a polygon and a star by an arc that meets both its edges", () => {
    // Its top corner is a right angle, so an arc of 10 starts 10 along each edge.
    expect(shapePath({ ...box, shape: "triangle", cornerRadius: 10 })).toBe(
      "M24.142 100A10 10 0 0 1 17.071 82.929L92.929 7.071A10 10 0 0 1 107.071 7.071L182.929 82.929A10 10 0 0 1 175.858 100Z",
    );
    const arcs = (shape: Omit<CanvasShape, "color" | "width" | "height">) =>
      [...shapePath({ ...box, ...shape }).matchAll(/A5 5 0 0 ([01])/g)].map(([, sweep]) => sweep).join("");
    expect(arcs({ shape: "polygon", sides: 8, cornerRadius: 5 })).toBe("11111111");
    // A star's inner corners turn the other way.
    expect(arcs({ shape: "star", cornerRadius: 5 })).toBe("1010101010");
    // At this inner radius they lie straight between two points, with nothing to round.
    expect(arcs({ shape: "star", points: 3, innerRadius: 50, cornerRadius: 5 })).toBe("111");
  });

  it("shrinks a radius that doesn't fit until two arcs meet on an edge, and stays within its box", () => {
    for (const shape of [
      { shape: "triangle" },
      { shape: "polygon" },
      { shape: "polygon", sides: 100 },
      { shape: "star" },
      { shape: "star", points: 100, innerRadius: 1 },
    ] as const) {
      const path = shapePath({ ...box, ...shape, cornerRadius: 900 });
      expect(path).toBe(shapePath({ ...box, ...shape, cornerRadius: 90_000 }));
      expect(path).toMatch(/^M[\d.]+ [\d.]+(?:L[\d.]+ [\d.]+|A[\d.]+ [\d.]+ 0 0 [01] [\d.]+ [\d.]+)*Z$/);
      const ends = [...path.matchAll(/([\d.]+) ([\d.]+)(?=[LAZ])/g)].map(([, x, y]) => [Number(x), Number(y)]);
      expect(Math.max(...ends.map(([x]) => x))).toBeLessThanOrEqual(200);
      expect(Math.max(...ends.map(([, y]) => y))).toBeLessThanOrEqual(100);
    }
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

  it("fills with a gradient over any color, an outside stroke beneath it cut off only where it is clear", () => {
    const stop = (opacity: number, place: number) => ({ color: "#ff8000", opacity, place });
    const fading = (opacity: number): CanvasShape => ({
      ...star,
      color: "none",
      gradient: { type: "linear", from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, stops: [stop(1, 0), stop(opacity, 100)] },
    });
    const drawn = shapeMarkup(fading(1));
    const id = drawn.match(/^<linearGradient id="([^"]+)"/)?.[1];
    expect(drawn).toContain(`</linearGradient><path d="${shapePath(star)}" fill="url(#${id})"/>`);
    expect([isFilled(fading(1)), isFilled(star), isFilled({ ...star, color: "none" })]).toEqual([true, true, false]);
    const outside = { ...stroke, position: "outside" } as const;
    expect(shapeMarkup(fading(1), outside)).toMatch(/^<path [^>]*stroke-width="12"\/><linearGradient/);
    const cut = shapeMarkup(fading(0.99), outside);
    expect(cut).toContain('clip-rule="evenodd"');
    expect(cut).toMatch(/stroke-width="12" clip-path="url\(#[\w-]+\)"\/>$/);
  });

  it("follows an outline's arcs in straight steps once it is wider than the outline, whose fill and clip keep them", () => {
    const lineOf = (shape: CanvasShape, width: number, position: ShapeStroke["position"]) =>
      shapeMarkup(shape, { ...stroke, width, position }).match(/<path d="([^"]+)" fill="none"/)?.[1] ?? "";
    const disc: CanvasShape = { ...box, width: 100, shape: "ellipse" };
    for (const [position, most] of [
      ["inside", 50],
      ["outside", 50],
      ["center", 100],
    ] as const) {
      expect(lineOf(disc, most, position)).toBe(shapePath(disc));
      expect(lineOf(disc, most + 1, position)).toMatch(/^M[\d.]+ [\d.]+(?:L[\d.]+ [\d.]+)+Z$/);
    }
    expect(shapeMarkup(disc, { ...stroke, width: 60, position: "inside" }).split(shapePath(disc))).toHaveLength(3);
    // Its own size counts, which rounding takes far below its box's.
    const pebble: CanvasShape = { ...box, width: 100, shape: "triangle", cornerRadius: 30 };
    expect([lineOf(pebble, 30, "inside"), lineOf(pebble, 40, "inside")].map((path) => path.includes("A"))).toEqual([
      true,
      false,
    ]);
    expect(lineOf(star, 250, "inside")).toBe(shapePath(star));
  });

  it("steps along the arcs themselves, never turning far at once, at a flat ellipse's ends too", () => {
    const stepsOf = (shape: Partial<CanvasShape>) => {
      const markup = shapeMarkup({ ...box, shape: "ellipse", ...shape }, { ...stroke, width: 250, position: "inside" });
      return cornersOf(markup.match(/<path d="([^"]+)" fill="none"/)?.[1] ?? "");
    };
    const turnsOf = (steps: { x: number; y: number }[]) =>
      steps.map((point, i) => {
        const [before, next] = [steps.at(i - 1) ?? point, steps[(i + 1) % steps.length]];
        const turn =
          Math.atan2(next.y - point.y, next.x - point.x) - Math.atan2(point.y - before.y, point.x - before.x);
        return Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) * (180 / Math.PI);
      });
    for (const height of [200, 100, 10]) {
      const steps = stepsOf({ height });
      for (const { x, y } of steps) expect(Math.hypot(x / 100 - 1, (2 * y) / height - 1)).toBeCloseTo(1, 3);
      expect(steps).toHaveLength(120);
      expect(Math.max(...turnsOf(steps))).toBeLessThan(6);
    }
    const card = stepsOf({ shape: "rectangle", cornerRadii: [40, 40, 40, 40] });
    for (const { x, y } of card.filter((point) => point.x < 40 && point.y < 40))
      expect(Math.hypot(x - 40, y - 40)).toBeCloseTo(40, 2);
    expect(Math.max(...turnsOf(card))).toBeLessThan(4);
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
      idOf({ ...star, cornerRadius: 3 }),
    ];
    expect(new Set(ids).size).toBe(ids.length);
    expect(card(1, 2, 3, 4)).toMatch(/^[\w-]+$/);
    expect(idOf({ ...star, points: 5 })).toBe(idOf(star));
  });

  it("reaches past the box as far as a corner's miter, which its picture leaves room for", () => {
    expect(shapeReach(star, { ...stroke, position: "inside" })).toBe(0);
    expect(shapeReach(star, { ...stroke, position: "outside" })).toBe(24);
    expect(shapeReach(star, { ...stroke, position: "center" })).toBe(12);
    expect(shapeReach({ ...star, shape: "ellipse" }, { ...stroke, position: "outside" })).toBe(6);
    expect(shapeSvg(star, { ...stroke, position: "outside" })).toContain(
      'width="248" height="148" viewBox="-24 -24 248 148"',
    );
  });

  it("writes nothing but numbers and the colors it is given", () => {
    for (const shape of SHAPES) {
      const path = shape === "path" ? "M0 0 L100 50 L0 100 Z" : undefined;
      expect(shapeMarkup({ ...box, shape, path }, { ...stroke, position: "outside" })).not.toMatch(
        /NaN|undefined|Infinity/,
      );
    }
  });
});

describe("a path", () => {
  const closed: CanvasShape = { ...box, shape: "path", path: "M0 0 L100 0 L100 100 L0 100 Z" };
  const open: CanvasShape = { ...box, shape: "path", path: "M0 100 C20 0 80 0 100 100" };
  const stroke = { width: 6, color: "#ffffff" };

  it("runs along its line in its box's pixels, joined and ended round", () => {
    expect(shapePath(open)).toBe("M0 100C40 0 160 0 200 100");
    expect([isOpen(open), isOpen(closed), isOpen({ ...box, shape: "star" } as CanvasShape)]).toEqual([
      true,
      false,
      false,
    ]);
    expect(shapeMarkup({ ...closed, color: "none" }, { ...stroke, position: "center" })).toBe(
      `<path d="${shapePath(closed)}" fill="none" stroke="#ffffff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`,
    );
  });

  it("has its stroke centered while it is open, wherever that is set to lie", () => {
    const centered = shapeMarkup(open, { ...stroke, position: "center" });
    expect(shapeMarkup(open, { ...stroke, position: "outside" })).toBe(centered);
    expect(shapeMarkup(open, { ...stroke, position: "inside" })).toBe(centered);
    expect([
      shapeReach(open, { ...stroke, position: "outside" }),
      shapeReach(open, { ...stroke, position: "inside" }),
    ]).toEqual([3, 3]);
  });

  it("keeps an outside one off what an unfilled path goes around by a mask, whose id is its line's", () => {
    const outside = { ...stroke, position: "outside" } as const;
    const clear = shapeMarkup({ ...closed, color: "none" }, outside);
    expect(clear).toMatch(/^<mask id="([^"]+)" maskUnits="userSpaceOnUse" x="-6" y="-6" width="212" height="112">/);
    expect(clear).toContain('stroke-width="12"');
    const idOf = (markup: string) => markup.match(/id="([^"]+)"/)?.[1];
    expect(idOf(shapeMarkup({ ...closed, color: "none", path: "M0 0 L100 0 L0 100 Z" }, outside))).not.toBe(
      idOf(clear),
    );
    expect(shapeMarkup(closed, outside)).not.toContain("<mask");
  });

  it("makes room for a line that leaves its box", () => {
    const past = { ...closed, path: "M-10 0 L100 0 L100 120 Z" };
    expect(shapeReach(past)).toBe(20);
    expect(shapeReach(past, { ...stroke, position: "outside" })).toBe(26);
    expect(shapeReach(closed)).toBe(0);
    expect(shapeSvg(past)).toContain('width="240" height="140" viewBox="-20 -20 240 140"');
  });
});
