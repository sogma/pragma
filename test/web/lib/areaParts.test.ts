import { describe, expect, it } from "vitest";
import { type AreaShape, areaBox, coveredRows } from "../../../src/protocol/canvasArea.ts";
import { traceCover } from "../../../web/lib/areaOutline.ts";
import { type AreaPart, joined, movedSelection, onePart, type SelectedArea } from "../../../web/lib/areaParts.ts";

const rectangle = (x: number, y: number, width: number, height: number): AreaShape => ({
  kind: "rectangle",
  x,
  y,
  width,
  height,
});
const add = (shape: AreaShape): AreaPart => ({ shape });
const take = (shape: AreaShape): AreaPart => ({ shape, takes: true });
const all = (first: AreaShape, ...rest: AreaPart[]) =>
  rest.reduce<SelectedArea | undefined>((area, part) => joined(area, part), onePart(first));
const outlines = (area: SelectedArea | undefined) =>
  area?.shape.kind === "outlines" ? area.shape.outlines : undefined;

function pixels(shape: AreaShape): number {
  const reach = areaBox(shape);
  const box = {
    x: Math.floor(reach.x),
    y: Math.floor(reach.y),
    width: Math.ceil(reach.width) + 1,
    height: Math.ceil(reach.height) + 1,
  };
  let sum = 0;
  coveredRows(shape, box, box, (_, shares) => {
    for (const share of shares) sum += share;
  });
  return sum;
}

describe("a selection's parts", () => {
  it("join at whole pixels exactly", () => {
    const base = rectangle(10, 10, 40, 30);
    expect(outlines(all(base, add(rectangle(30, 20, 40, 40))))).toEqual([
      [10, 10, 50, 10, 50, 20, 70, 20, 70, 60, 30, 60, 30, 40, 10, 40],
    ]);
    expect(outlines(all(base, take(rectangle(30, 20, 40, 40))))).toEqual([
      [10, 10, 50, 10, 50, 20, 30, 20, 30, 40, 10, 40],
    ]);
    // A hole runs the other way.
    expect(outlines(all(base, take(rectangle(20, 15, 10, 10))))).toEqual([
      [10, 10, 50, 10, 50, 40, 10, 40],
      [20, 15, 20, 25, 30, 25, 30, 15],
    ]);
  });

  it("leave no line between two that meet at an edge", () => {
    expect(outlines(all(rectangle(0, 0, 10, 10), add(rectangle(10, 0, 10, 10))))).toEqual([
      [0, 0, 20, 0, 20, 10, 0, 10],
    ]);
  });

  it("stay as drawn while they lie apart, however far", () => {
    const far = all(rectangle(0, 0, 10, 10), add(rectangle(1e6, 1e6, 0.5, 10)));
    expect(outlines(far)).toEqual([
      [0, 0, 10, 0, 10, 10, 0, 10],
      [1e6, 1e6, 1000000.5, 1e6, 1000000.5, 1000010, 1e6, 1000010],
    ]);
  });

  it("change nothing where there is nothing to take, and leave nothing once all is taken", () => {
    const base = onePart(rectangle(0, 0, 10, 10));
    expect(joined(base, take(rectangle(40, 0, 10, 10)))).toBe(base);
    expect(joined(base, take(rectangle(-5, -5, 30, 30)))).toBeUndefined();
    expect(joined(undefined, take(rectangle(0, 0, 10, 10)))).toBeUndefined();
  });

  it("don't wear an edge away, however many join", () => {
    const ellipse: AreaShape = { kind: "ellipse", x: 0.3, y: 0.7, width: 200, height: 120 };
    const inside = Array.from({ length: 40 }, (_, i) => add(rectangle(80 + i, 50, 5, 5)));
    const once = all(ellipse, inside[0]);
    expect(outlines(all(ellipse, ...inside))).toEqual(outlines(once));
    expect(pixels(once?.shape as AreaShape)).toBeCloseTo(Math.PI * 100 * 60, -2);
  });

  it("keep a small part picked on its own, but no speck beside a large one", () => {
    const large = rectangle(0, 0, 100, 100);
    expect(outlines(all(large, take(rectangle(50, 50, 1, 1))))).toHaveLength(2);
    const specked = {
      kind: "outlines",
      outlines: [
        [50, 50, 100, 50, 100, 90, 50, 90],
        [120, 0, 122, 0, 122, 2, 120, 2],
      ],
    };
    expect(outlines(all(large, add(specked as AreaShape)))).toHaveLength(1);
  });

  it("move together, with where the wand was pressed", () => {
    const layer = { id: "a1", at: [2] };
    const pressed = { ...add(rectangle(5, 5, 10, 10)), press: { x: 6, y: 7, layer } };
    const area = joined(onePart(rectangle(0, 0, 10, 10)), pressed);
    const moved = movedSelection(area as SelectedArea, { x: 100, y: 10 });
    expect(moved.parts).toEqual([
      { shape: rectangle(100, 10, 10, 10) },
      { shape: rectangle(105, 15, 10, 10), press: { x: 106, y: 17, layer } },
    ]);
    expect(areaBox(moved.shape)).toEqual({ x: 100, y: 10, width: 15, height: 15 });
  });
});

describe("an outline followed through pixels", () => {
  const cover = (rows: string[]) => Uint8Array.from(rows.join(""), (each) => (each === "#" ? 255 : 0));

  it("goes around each island and hole, and not around specks", () => {
    const rows = ["#####..", "#...#..", "#...#.#", "#####.."];
    const found = traceCover(cover(rows), 7, 4);
    expect(found).toEqual([
      [0, 0, 5, 0, 5, 4, 0, 4],
      [1, 1, 1, 3, 4, 3, 4, 1],
      [6, 2, 7, 2, 7, 3, 6, 3],
    ]);
    expect(traceCover(cover(rows), 7, 4, 2)).toHaveLength(2);
    expect(traceCover(cover(rows), 7, 4, 7)).toHaveLength(1);
  });

  it("holds two pixels apart that touch at a corner", () => {
    expect(traceCover(cover(["#.", ".#"]), 2, 2)).toHaveLength(2);
  });

  it("follows a half covered edge within the pixel", () => {
    const [outline] = traceCover(
      Uint8Array.from({ length: 64 }, (_, i) => [0, 0, 64, 255, 255, 255, 0, 0][i % 8]),
      8,
      8,
    );
    const left = Math.min(...outline.filter((_, i) => i % 2 === 0));
    // The upper half of a ramp from 64 to 255 across one pixel.
    expect(left).toBeCloseTo(2.5 + (127.5 - 64) / (255 - 64), 1);
  });

  it("finds the same outlines wherever they fall among words of four pixels", () => {
    for (let at = 0; at < 9; at++) {
      const rows = Array.from({ length: 6 }, (_, y) =>
        Array.from({ length: 19 }, (_, x) => (y > 0 && y < 5 && x >= at && x < at + 9 ? "#" : ".")).join(""),
      );
      expect(traceCover(cover(rows), 19, 6)).toEqual([[at, 1, at + 9, 1, at + 9, 5, at, 5]]);
    }
  });
});
