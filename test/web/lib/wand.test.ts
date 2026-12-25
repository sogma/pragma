import { describe, expect, it } from "vitest";
import { type AreaShape, areaBox } from "../../../src/protocol/canvasArea.ts";
import type { AreaPart } from "../../../web/lib/areaParts.ts";
import type { Pixels } from "../../../web/lib/wand.ts";
import { MOST_TOLERANCE, readWand, WAND_DEFAULTS } from "../../../web/lib/wandSettings.ts";
import { createWandTaker, type WandLook } from "../../../web/lib/wandTaker.ts";

type Color = readonly [number, number, number, number?];
const SKY: Color = [70, 130, 200];
const WALL: Color = [120, 70, 50];

function picture(width: number, height: number, colorAt: (x: number, y: number) => Color): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [red, green, blue, alpha = 255] = colorAt(x, y);
      data.set([red, green, blue, alpha], (y * width + x) * 4);
    }
  }
  return { data, width, height };
}

const mixed = (one: Color, other: Color, share: number) =>
  [0, 1, 2].map((i) => Math.round((one[i] ?? 0) * share + (other[i] ?? 0) * (1 - share))) as unknown as Color;
const LOOK: WandLook = { tolerance: 40, connected: true };
const box = (shape: AreaShape | undefined) => shape && areaBox(shape);
const rectangle = (x: number, y: number, width: number, height: number): AreaShape => ({
  kind: "rectangle",
  ...{ x, y, width, height },
});

// Two walls on a sky, one 30 pixels wide and one 20.
const houses = (width = 120, height = 80) =>
  picture(width, height, (x, y) => (y >= 40 && ((x >= 10 && x < 40) || (x >= 70 && x < 90)) ? WALL : SKY));

function pressed(copy: Pixels, x: number, y: number, parts: readonly AreaPart[] = [], takes = false) {
  const taker = createWandTaker({ copy, width: copy.width, height: copy.height });
  taker.press({ at: { x, y, layer: { at: [0] } }, parts, takes });
  return taker;
}

describe("the wand on a picture", () => {
  it("takes what touches the press, up to its edges", () => {
    const area = pressed(houses(), 25.5, 60.5).take(LOOK);
    expect(box(area?.shape)).toEqual({ x: 10, y: 40, width: 30, height: 40 });
    expect(area?.parts).toEqual([{ shape: area?.shape, press: { x: 25.5, y: 60.5, layer: { at: [0] } } }]);
  });

  it("takes its color everywhere when it needn't touch", () => {
    const area = pressed(houses(), 25, 60).take({ ...LOOK, connected: false });
    expect(area?.shape.kind === "outlines" && area.shape.outlines).toHaveLength(2);
    expect(box(area?.shape)).toEqual({ x: 10, y: 40, width: 80, height: 40 });
  });

  it("crosses a slow change of color and stops at a sharp one", () => {
    const dusk = picture(200, 100, (x, y) => (y >= 70 ? WALL : mixed([255, 150, 80], SKY, x / 200)));
    expect(box(pressed(dusk, 5, 20).take(LOOK)?.shape)).toEqual({ x: 0, y: 0, width: 200, height: 70 });
    // Told to be strict, it stays near the pressed color.
    const strict = box(pressed(dusk, 5, 20).take({ ...LOOK, tolerance: 0 })?.shape);
    expect(strict?.width).toBeLessThan(60);
  });

  it("takes more with each tolerance, and all of it at the last", () => {
    const steps = picture(100, 20, (x) => mixed(SKY, WALL, 1 - Math.floor(x / 20) / 5));
    const taker = pressed(steps, 5, 10);
    const widths = [0, 20, 40, 60, 80, MOST_TOLERANCE].map(
      (tolerance) => box(taker.take({ ...LOOK, tolerance })?.shape)?.width ?? 0,
    );
    expect(widths).toEqual([...widths].sort((a, b) => a - b));
    expect(widths[0]).toBe(20);
    expect(widths.at(-1)).toBe(100);
  });

  it("covers a soft edge by its share of the color", () => {
    // Half a pixel of wall in the column at 50.
    const soft = picture(100, 60, (x) => (x < 50 ? WALL : x === 50 ? mixed(WALL, SKY, 0.5) : SKY));
    expect(box(pressed(soft, 20, 30).take(LOOK)?.shape)?.width).toBeCloseTo(50.5, 0);
  });

  it("keeps a line one pixel wide, and what is clear apart from what isn't", () => {
    const wire = picture(100, 40, (_, y) => (y === 20 ? [30, 30, 30] : SKY));
    expect(box(pressed(wire, 50, 20).take(LOOK)?.shape)).toMatchObject({ x: 0, width: 100, height: 1 });
    const cut = picture(60, 60, (x) => (x < 30 ? [0, 0, 0, 0] : [0, 0, 0, 255]));
    expect(box(pressed(cut, 10, 10).take(LOOK)?.shape)).toEqual({ x: 0, y: 0, width: 30, height: 60 });
  });

  it("joins what was selected, and takes from it", () => {
    const parts = [{ shape: rectangle(0, 0, 25, 80) }];
    expect(box(pressed(houses(), 80, 60, parts).take(LOOK)?.shape)).toEqual({ x: 0, y: 0, width: 90, height: 80 });
    const less = pressed(houses(), 25, 60, [{ shape: rectangle(0, 40, 60, 40) }], true).take(LOOK);
    expect(less?.parts.at(-1)).toMatchObject({ takes: true, press: { x: 25, y: 60 } });
    expect(less?.shape.kind === "outlines" && less.shape.outlines).toEqual([
      [0, 40, 10, 40, 10, 80, 0, 80],
      [40, 40, 60, 40, 60, 80, 40, 80],
    ]);
    expect(pressed(houses(), 25, 60, [{ shape: rectangle(12, 45, 10, 10) }], true).take(LOOK)).toBeUndefined();
  });

  it("shows as a drag goes what it takes in the end", () => {
    const parts = [{ shape: rectangle(0, 0, 25, 80) }];
    const taker = pressed(houses(), 80, 60, parts);
    expect(taker.show(LOOK)).toEqual(taker.take(LOOK)?.shape);
    // Reaching past the canvas, what was selected is drawn beside it.
    const past = pressed(houses(), 80, 60, [{ shape: rectangle(-50, 0, 75, 80) }]);
    expect(box(past.show(LOOK))).toEqual({ x: -50, y: 0, width: 140, height: 80 });
    expect(box(past.take(LOOK)?.shape)).toEqual({ x: -50, y: 0, width: 140, height: 80 });
  });

  it("reads a large picture's edges at full size, and answers in the canvas's pixels", () => {
    // The wall ends within a pixel of the copy, a third of the way across.
    const wall = (x: number) => (x < 151 ? WALL : SKY);
    const full = picture(300, 240, wall);
    const copy = picture(100, 80, (x) => (x === 50 ? mixed(WALL, SKY, 1 / 3) : wall(x * 3)));
    const taker = createWandTaker({ copy, full, width: 600, height: 480 });
    taker.press({ at: { x: 100, y: 100, layer: { at: [0] } }, parts: [], takes: false });
    expect(box(taker.take(LOOK)?.shape)).toEqual({ x: 0, y: 0, width: 302, height: 480 });
  });
});

describe("the wand's stored settings", () => {
  it("come back as they were set", () => {
    const look = { tolerance: 12, connected: false };
    expect(readWand(JSON.stringify(look))).toEqual(look);
  });

  it("give way to the defaults where they can't be read", () => {
    for (const stored of [null, "", "{", "[]", "null", '{"tolerance":101,"connected":1}', '{"tolerance":"9"}']) {
      expect(readWand(stored)).toEqual(WAND_DEFAULTS);
    }
  });
});
