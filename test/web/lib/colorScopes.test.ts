import { describe, expect, it } from "vitest";
import { chroma, columnLevels, levelCounts, type Pixels } from "../../../web/lib/colorScopes.ts";

const pixels = (width: number, ...colors: number[][]): Pixels => ({
  pixels: new Uint8ClampedArray(colors.flat()),
  width,
  height: colors.length / width,
});

describe("color scopes", () => {
  it("counts each channel's levels by how opaque the pixel is", () => {
    const bins = levelCounts(pixels(3, [10, 20, 30, 255], [10, 0, 30, 51], [10, 20, 30, 0]).pixels);
    expect(bins.r[10]).toBe(306);
    expect([bins.g[0], bins.g[20]]).toEqual([51, 255]);
    expect(bins.b[30]).toBe(306);
  });

  it("gives each column its own share of pixels at a level, the brightest on top", () => {
    const picture = pixels(2, [255, 0, 0, 255], [0, 0, 0, 255], [255, 0, 0, 255], [255, 0, 0, 255]);
    const shares = columnLevels(picture, 2, (r) => r);
    // Row 0 is level 255, the last row level 0.
    expect([...shares.slice(0, 2)]).toEqual([1, 0.5]);
    expect([...shares.slice(-2)]).toEqual([0, 0.5]);
  });

  it("measures the same picture alike in fewer columns, and nothing where it is clear", () => {
    const row = [
      [100, 0, 0, 255],
      [100, 0, 0, 255],
      [100, 0, 0, 0],
      [100, 0, 0, 0],
    ];
    const shares = columnLevels(pixels(4, ...row), 2, (r) => r);
    expect([...shares.slice(155 * 2, 155 * 2 + 2)]).toEqual([1, 0]);
    expect(shares.reduce((sum, share) => sum + share)).toBe(1);
  });

  it("places a gray in the vectorscope's middle and opposite colors across from each other", () => {
    for (const part of chroma(128, 128, 128)) expect(part).toBeCloseTo(0);
    const red = chroma(255, 0, 0);
    const cyan = chroma(0, 255, 255);
    expect(red[1]).toBeCloseTo(0.5, 2);
    expect(chroma(0, 0, 255)[0]).toBeCloseTo(0.5, 2);
    expect(cyan[0]).toBeCloseTo(-red[0]);
    expect(cyan[1]).toBeCloseTo(-red[1]);
  });
});
