import { describe, expect, it } from "vitest";
import { type AreaBox, type AreaShape, areaBox } from "../../src/protocol/canvasArea.ts";
import type { Pixels } from "../../src/server/compositing.ts";
import {
  areaCoverage,
  cutLayer,
  FADE_END,
  type FillWindow,
  fillGround,
  fillWindow,
  layerAlpha,
  maskPixels,
  sentPixels,
} from "../../src/server/fillArea.ts";
import { modelSupport } from "../../src/server/modelSupport.ts";

// A filling model's own limits, from the shipped file.
const limits = modelSupport("gemini-nano-banana-3").fill ?? { shortest: 0, pixels: 0, ratio: 0 };
const box = (x: number, y: number, width: number, height: number): AreaBox => ({ x, y, width, height });
const canvas = (width: number, height: number) => box(0, 0, width, height);
const rectangle = (x: number, y: number, width: number, height: number): AreaShape => ({
  kind: "rectangle",
  ...box(x, y, width, height),
});

function expectAllowed({ sent }: FillWindow): void {
  expect(Math.min(sent.width, sent.height)).toBeGreaterThanOrEqual(limits.shortest);
  expect(sent.width * sent.height).toBeLessThanOrEqual(limits.pixels);
  expect(Math.max(sent.width / sent.height, sent.height / sent.width)).toBeLessThanOrEqual(limits.ratio);
}

describe("the part of a canvas a fill sends", () => {
  it("is all of a canvas the model takes whole, at its own size", () => {
    const window = fillWindow(canvas(1536, 1024), box(400, 300, 200, 200), limits);
    expect(window).toEqual({ ...canvas(1536, 1024), sent: { width: 1536, height: 1024 } });
  });

  it("is a part at the canvas's own pixels around the area on a large one", () => {
    const area = box(5000, 3000, 600, 400);
    const window = fillWindow(canvas(8000, 6000), area, limits);
    expectAllowed(window);
    expect(window.sent).toEqual({ width: window.width, height: window.height });
    expect(window.width * window.height).toBeGreaterThan(3_000_000);
    expect(window.x).toBeLessThan(area.x - FADE_END);
    expect(window.x + window.width).toBeGreaterThan(area.x + area.width + FADE_END);
  });

  it("stays on the canvas beside its edge", () => {
    const window = fillWindow(canvas(8000, 6000), box(7900, 5900, 100, 100), limits);
    expect(window.x + window.width).toBe(8000);
    expect(window.y + window.height).toBe(6000);
  });

  it("shrinks only for an area too large to send, with room for the fade", () => {
    const area = box(1000, 1000, 6000, 4000);
    const window = fillWindow(canvas(8000, 6000), area, limits);
    expectAllowed(window);
    const scale = window.sent.width / window.width;
    expect(scale).toBeLessThan(1);
    expect((area.x - window.x) * scale).toBeGreaterThan(FADE_END);
    expect((area.y - window.y) * scale).toBeGreaterThan(FADE_END);
  });

  it("grows a small canvas by a whole number, so no edge falls between pixels", () => {
    const window = fillWindow(canvas(300, 200), box(10, 10, 50, 50), limits);
    expect(window.sent).toEqual({ width: 900, height: 600 });
  });

  it("reaches past a canvas longer than the model's shape", () => {
    const window = fillWindow(canvas(4000, 100), box(1000, 10, 50, 50), limits);
    expectAllowed(window);
    expect(window.y).toBeLessThan(0);
    expect(window.y + window.height).toBeGreaterThan(100);
  });

  it("keeps to the model's limits whatever the canvas and area", () => {
    for (const width of [1, 40, 511, 513, 2047, 4096, 16000]) {
      for (const height of [1, 90, 700, 2100, 16000]) {
        for (const share of [0.02, 0.5, 1]) {
          const area = box(0, 0, Math.max(1, width * share), Math.max(1, height * share));
          const window = fillWindow(canvas(width, height), area, limits);
          expectAllowed(window);
          expect(window.x).toBeLessThanOrEqual(area.x);
          expect(window.x + window.width).toBeGreaterThanOrEqual(area.x + area.width);
          expect(window.y + window.height).toBeGreaterThanOrEqual(area.y + area.height);
        }
      }
    }
  });

  it("holds an area off an infinite canvas's edge", () => {
    const area = rectangle(-500, 50, 200, 100);
    const ground = fillGround({ width: 1000, height: 800, infinite: true }, area);
    expect(ground.x).toBeLessThan(-500);
    expect(ground.x + ground.width).toBe(1000);
    expect(fillGround({ width: 1000, height: 800 }, area)).toEqual(canvas(1000, 800));
  });
});

const whole = (width: number, height: number): FillWindow => ({ ...canvas(width, height), sent: { width, height } });
const covers = (area: AreaShape, width = 100, height = 100) => {
  const covered = areaCoverage(area, whole(width, height));
  return (x: number, y: number) => covered[y * width + x];
};

describe("the pixels an area covers", () => {
  it("counts a pixel an edge crosses for its share", () => {
    const at = covers(rectangle(10.5, 10, 20, 20));
    expect(at(10, 15)).toBeCloseTo(0.5);
    expect(at(11, 15)).toBe(1);
    expect(at(30, 15)).toBeCloseTo(0.5);
    expect(at(31, 15)).toBe(0);
    expect(at(20, 30)).toBe(0);
  });

  it("follows an ellipse", () => {
    const at = covers({ kind: "ellipse", ...box(10, 20, 80, 40) });
    expect(at(50, 40)).toBe(1);
    expect(at(12, 40)).toBe(1);
    expect(at(12, 22)).toBe(0);
  });

  it("holds everything a lasso went around, where it crosses itself too", () => {
    const loop = [
      { x: 10, y: 10 },
      { x: 90, y: 10 },
      { x: 90, y: 90 },
      { x: 10, y: 90 },
    ];
    const at = covers({ kind: "polygon", points: [...loop, ...loop] });
    expect(at(50, 50)).toBe(1);
    expect(at(5, 50)).toBe(0);
  });

  it("measures a lasso's box", () => {
    const points = [
      { x: 10, y: 40 },
      { x: 60, y: 5 },
      { x: 30, y: 90 },
    ];
    expect(areaBox({ kind: "polygon", points })).toEqual(box(10, 5, 50, 85));
  });

  it("marks white inside and black outside, and never nothing for a thin area", () => {
    const size = { width: 100, height: 100 };
    const mask = maskPixels(areaCoverage(rectangle(10, 10, 20, 20), whole(100, 100)), size);
    expect([...mask.data.subarray((15 * 100 + 15) * 4, (15 * 100 + 15) * 4 + 4)]).toEqual([255, 255, 255, 255]);
    expect([...mask.data.subarray(0, 4)]).toEqual([0, 0, 0, 255]);
    const thin = maskPixels(areaCoverage(rectangle(10.4, 10, 0.2, 20), whole(100, 100)), size);
    expect(thin.data[(15 * 100 + 10) * 4]).toBe(255);
  });
});

const flat = (width: number, height: number, color: number[]): Pixels => ({
  width,
  height,
  data: Uint8Array.from({ length: width * height * 4 }, (_, i) => color[i % 4]),
});

describe("the layer cut from what a model made", () => {
  const size = 200;
  const area = rectangle(80, 80, 40, 40);
  const covered = areaCoverage(area, whole(size, size));
  const red = flat(size, size, [200, 10, 10, 255]);
  const solid = new Uint8Array(size * size).fill(255);
  const clear = new Uint8Array(size * size);

  it("is solid past the area, then fades out before the picture's end", () => {
    const layer = cutLayer(red, layerAlpha(covered, solid, whole(size, size)), whole(size, size));
    if (!layer) throw new Error("no layer");
    const { pixels, place } = layer;
    expect({ width: pixels.width, height: pixels.height }).toEqual({ width: place.width, height: place.height });
    expect(place.x).toBeGreaterThanOrEqual(80 - FADE_END);
    expect(place.x).toBeLessThan(80 - FADE_END + 4);
    const alphaAt = (x: number) => pixels.data[((100 - place.y) * pixels.width + x - place.x) * 4 + 3];
    expect(alphaAt(100)).toBe(255);
    expect(alphaAt(80 - 16)).toBe(255);
    expect(alphaAt(80 - 32)).toBeGreaterThan(110);
    expect(alphaAt(80 - 32)).toBeLessThan(145);
    expect(alphaAt(80 - 45)).toBeLessThan(15);
    const middle = ((100 - place.y) * pixels.width + 100 - place.x) * 4;
    expect([...pixels.data.subarray(middle, middle + 4)]).toEqual([200, 10, 10, 255]);
  });

  it("ends at the area where nothing lies beneath, leaving no gray around it", () => {
    const layer = cutLayer(red, layerAlpha(covered, clear, whole(size, size)), whole(size, size));
    expect(layer?.place).toEqual(box(80, 80, 40, 40));
    expect(layer?.pixels.data.every((value, i) => i % 4 !== 3 || value === 255)).toBe(true);
  });

  it("keeps a larger picture's pixels and gives the canvas's own box", () => {
    const window = { ...canvas(100, 100), sent: { width: 600, height: 600 } };
    const covered = areaCoverage(rectangle(40, 40, 20, 20), window);
    const layer = cutLayer(
      flat(600, 600, [1, 2, 3, 255]),
      layerAlpha(covered, new Uint8Array(360_000), window),
      window,
    );
    expect(layer?.place).toEqual(box(40, 40, 20, 20));
    expect(layer?.pixels).toMatchObject({ width: 120, height: 120 });
  });

  it("places a window's layer on the canvas, not on the window", () => {
    const window = { ...box(1000, 2000, size, size), sent: { width: size, height: size } };
    const covered = areaCoverage(rectangle(1080, 2080, 40, 40), window);
    const layer = cutLayer(red, layerAlpha(covered, clear, window), window);
    expect(layer?.place).toEqual(box(1080, 2080, 40, 40));
    expect(layer).not.toHaveProperty("mask");
  });

  it("cuts a mask's picture to the same box, in opaque grays", () => {
    const shown = new Uint8Array(size * size);
    shown[90 * size + 85] = 200;
    const layer = cutLayer(red, layerAlpha(covered, clear, whole(size, size)), whole(size, size), shown);
    expect(layer?.mask).toMatchObject({ width: 40, height: 40 });
    const at = (10 * 40 + 5) * 4;
    expect([...(layer?.mask?.data.subarray(at, at + 8) ?? [])]).toEqual([200, 200, 200, 255, 0, 0, 0, 255]);
  });
});

describe("what a model is sent", () => {
  it("lays the canvas over gray and keeps what was clear", () => {
    const drawn = { pixels: flat(2, 2, [255, 255, 255, 0]), x: 1, y: 1 };
    drawn.pixels.data.set([10, 20, 30, 255], 0);
    const { opaque, alpha } = sentPixels({ width: 4, height: 4 }, drawn);
    expect([...opaque.data.subarray(5 * 4, 5 * 4 + 4)]).toEqual([10, 20, 30, 255]);
    expect([...opaque.data.subarray(6 * 4, 6 * 4 + 4)]).toEqual([128, 128, 128, 255]);
    expect(alpha[5]).toBe(255);
    expect(alpha[6]).toBe(0);
    expect(alpha[0]).toBe(0);
  });
});
