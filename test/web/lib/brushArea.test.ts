import { describe, expect, it } from "vitest";
import { type AreaShape, areaBox, coveredRows, outlinesOf } from "../../../src/protocol/canvasArea.ts";
import { joined, movedSelection, onePart } from "../../../web/lib/areaParts.ts";
import { brushArea } from "../../../web/lib/brushArea.ts";
import { contentSample } from "../../../web/lib/contentFillPixels.ts";
import { TILE } from "../../../web/lib/paint.ts";
import { maskOf } from "../../../web/lib/paintedCanvas.ts";

const at = (x: number, y: number) => ({ x, y });

function stroke(...args: Parameters<typeof brushArea>): AreaShape {
  const shape = brushArea(...args);
  if (!shape) throw new Error("Expected a brush selection");
  return shape;
}

function share(shape: AreaShape, x: number, y: number): number {
  const pixel = { x, y, width: 1, height: 1 };
  let amount = 0;
  coveredRows(shape, pixel, pixel, (_, row) => {
    amount = row[0];
  });
  return amount;
}

describe("a round selection brush", () => {
  it("fades smoothly outside the hard core and keeps a crossing at its strongest pass", () => {
    const a = at(20.5, 40.5);
    const b = at(80.5, 40.5);
    const soft = stroke([a, b], 40, undefined, 0);
    const firm = stroke([a, b], 40, undefined, 50);
    expect(stroke([a, b, a, b], 40, undefined, 0)).toEqual(soft);
    expect(share(soft, 50, 40)).toBe(1);
    expect(share(soft, 50, 45)).toBeCloseTo(0.844, 2);
    expect(share(soft, 50, 50)).toBeCloseTo(0.5, 2);
    expect(share(soft, 50, 55)).toBeCloseTo(0.156, 2);
    expect(share(firm, 50, 50)).toBe(1);
    expect(share(firm, 50, 55)).toBeCloseTo(0.5, 2);
    expect(share(firm, 50, 60)).toBe(0);
    expect(share(firm, 5, 40)).toBeCloseTo(0.5, 2);
  });

  it("keeps a soft subtraction after a move, a worker copy and an addition elsewhere", () => {
    const sheet = onePart({ kind: "rectangle", x: 0, y: 0, width: 40, height: 40 });
    const tap = stroke([at(20.5, 20.5)], 40, { width: 40, height: 40 }, 0);
    const cut = joined(sheet, { shape: tap, takes: true });
    if (!cut) throw new Error("Expected a soft cut");
    const next = joined(cut, { shape: stroke([at(90, 90)], 10) });
    if (!next) throw new Error("Expected the extra tap");
    const moved = structuredClone(movedSelection(next, at(5, 20))).shape;
    expect(share(moved, 25, 40)).toBe(0);
    expect(share(moved, 35, 40)).toBeCloseTo(0.5, 2);
    expect(share(moved, 95, 110)).toBe(1);
    const taken = joined(next, { shape: stroke([at(90, 90)], 20), takes: true });
    expect(taken?.shape && areaBox(taken.shape)).toEqual(areaBox(sheet.shape));
    expect(joined(cut, { shape: sheet.shape, takes: true })).toBeUndefined();
  });

  it("doesn't change a hard seam when a soft stroke joins it", () => {
    const half = (x: number): AreaShape => ({ kind: "rectangle", x, y: 0, width: 3.5, height: 10 });
    const base = joined(onePart(half(0)), { shape: half(3.5) });
    const area = joined(base, { shape: stroke([at(40, 40)], 16, undefined, 20) });
    if (!area) throw new Error("Expected both parts");
    expect(share(area.shape, 3, 5)).toBe(1);
    expect(share(area.shape, 46, 40)).toBeGreaterThan(0);
  });

  it("keeps the same fine coverage for paint, masks and a local fill", () => {
    const tap = stroke([at(12, 12)], 1, undefined, 0);
    const mask = maskOf(tap, [1, 0, 0, 1, 0, 0])?.(0, 0);
    const sample = contentSample(tap, TILE, TILE);
    expect(mask).toEqual(sample.mask);
    expect(sample.mask[11 * TILE + 11]).toBeGreaterThan(0);
    expect(sample.mask[11 * TILE + 11]).toBeLessThan(30);
    const smaller = maskOf(tap, [0.5, 0, 0, 0.5, 1, 2])?.(0, 0);
    expect(smaller?.[8 * TILE + 7]).toBeCloseTo(sample.mask[12 * TILE + 12] / 4, 0);
  });

  it("leaves nothing for an empty gesture or a brush with no size", () => {
    expect(brushArea([], 5)).toBeUndefined();
    expect(brushArea([at(5, 5)], 0)).toBeUndefined();
    expect(brushArea([at(5, 5)], Number.NaN)).toBeUndefined();
    expect(brushArea([at(5, Infinity)], 5)).toBeUndefined();
  });

  it("takes a round tap of the given diameter, even at a negative canvas position", () => {
    const center = at(-10, -20);
    const tap = stroke([center], 20);
    const box = areaBox(tap);
    expect(box.x).toBeCloseTo(-20, 0);
    expect(box.y).toBeCloseTo(-30, 0);
    expect(box.width).toBeCloseTo(20, 0);
    expect(box.height).toBeCloseTo(20, 0);
    expect(share(tap, -11, -29)).toBe(1);
    expect(share(tap, -19, -29)).toBe(0);
    expect(stroke([center, center], 20)).toEqual(tap);
  });

  it("sweeps the full distance between samples and rounds both ends", () => {
    const from = at(10, 10);
    const to = at(2010, 10);
    const line = stroke([from, to], 12);
    expect(share(line, 5, 10)).toBe(1);
    expect(share(line, 2014, 10)).toBe(1);
    expect(share(line, 4, 4)).toBe(0);
    expect(share(line, 2015, 15)).toBe(0);
    expect(share(line, 1000, 5)).toBe(1);
    expect(share(line, 1000, 16)).toBe(0);
    expect(stroke([to, from, to, from], 12)).toEqual(line);
  });

  it("keeps a single hard edge at a bend and a crossing", () => {
    const points = [at(5, 5), at(55, 55), at(5, 55), at(55, 5)];
    const crossed = stroke(points, 8);
    expect(share(crossed, 30, 30)).toBe(1);
    expect(share(crossed, 30, 20)).toBe(0);
    expect(share(crossed, 30, 45)).toBe(0);
    expect(share(crossed, 57, 55)).toBe(1);
    expect(stroke([...points, ...points.toReversed()], 8)).toEqual(crossed);
  });

  it("keeps the hole inside a closed gesture and joins it as a single part", () => {
    const ring = stroke([at(5, 5), at(35, 5), at(35, 35), at(5, 35), at(5, 5)], 6);
    expect(outlinesOf(ring)).toHaveLength(2);
    expect(share(ring, 20, 20)).toBe(0);
    expect(share(ring, 5, 20)).toBe(1);
    const sheet = onePart({ kind: "rectangle", x: 0, y: 0, width: 40, height: 40 });
    const cut = joined(sheet, { shape: ring, takes: true });
    expect(cut?.parts).toHaveLength(2);
    if (!cut) throw new Error("Expected the center to remain");
    expect(share(cut.shape, 20, 20)).toBe(1);
    expect(share(cut.shape, 5, 20)).toBe(0);
    expect(share(cut.shape, 0, 0)).toBe(1);
  });

  it("clips the swept area to the canvas without drawing along the frame outside it", () => {
    const bounds = { width: 10, height: 20 };
    expect(brushArea([at(-4, 0), at(-4, 20)], 4, bounds)).toBeUndefined();
    expect(brushArea([at(-4, 2), at(2, -4)], 2, bounds)).toBeUndefined();
    expect(brushArea([at(13.9, 2)], 9, bounds)).toBeUndefined();
    const bands = stroke([at(-5, 4), at(16, 4), at(16, 14), at(-5, 14)], 4, bounds);
    expect(outlinesOf(bands)).toHaveLength(2);
    expect(areaBox(bands)).toEqual({ x: 0, y: 2, width: 10, height: 14 });
    expect(share(bands, 9, 9)).toBe(0);
    expect(areaBox(stroke([at(5, 10)], 50, bounds))).toEqual({ x: 0, y: 0, ...bounds });
    expect(share(stroke([at(-1, 0)], 8, bounds), 0, 0)).toBe(1);
  });

  it("holds a one-pixel tap between pixel centers and a narrow diagonal together", () => {
    const tap = areaBox(stroke([at(2, 4)], 1));
    expect(tap.width).toBeCloseTo(1, 1);
    expect(tap.height).toBeCloseTo(1, 1);
    const line = stroke([at(0.5, 0.5), at(100.5, 100.5)], 1);
    expect(outlinesOf(line)).toHaveLength(1);
    for (let i = 1; i < 100; i++) {
      expect(share(line, i, i)).toBeGreaterThan(0.8);
      expect(share(line, i, i + 2)).toBe(0);
    }
  });

  it("keeps the ends of strokes too large to hold as pixels", () => {
    const long = stroke([at(-1e9, 0), at(1e9, 0)], 4);
    expect(areaBox(long).width).toBeGreaterThanOrEqual(2e9);
    expect(areaBox(long).height).toBeCloseTo(4, 0);
    const diagonal = stroke([at(-1e6, -1e6), at(1e6, 1e6)], 10);
    expect(outlinesOf(diagonal)).toHaveLength(1);
    expect(areaBox(diagonal).width).toBeGreaterThanOrEqual(2e6);
    expect(share(diagonal, 0, 0)).toBe(1);
    expect(share(diagonal, 0, 10)).toBe(0);
    const bent = stroke([at(0, 0), at(1e6, 1e6), at(2e6, 0)], 10);
    expect(outlinesOf(bent)).toHaveLength(1);
    expect(share(bent, 1e6, 0)).toBe(0);
  });
});
