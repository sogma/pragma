import { describe, expect, it } from "vitest";
import { inpaint } from "../../../web/lib/inpaint.ts";

type Pixel = readonly [number, number, number, number];
const PAPER: Pixel = [198, 154, 90, 255];
const OBJECT: Pixel = [255, 0, 0, 255];

function picture(
  width: number,
  height: number,
  selected: (x: number, y: number) => boolean,
  color: (x: number, y: number) => Pixel = () => PAPER,
) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const mask = new Uint8Array(width * height);
  const expected = new Uint8ClampedArray(rgba.length);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (selected(x, y)) mask[i] = 255;
      const pixel = color(x, y);
      rgba.set(mask[i] ? OBJECT : pixel, 4 * i);
      expected.set(pixel, 4 * i);
    }
  }
  return { width, height, rgba, mask, expected };
}

describe("Content-Aware Fill", () => {
  it("continues a smooth gradient through two holes, including colors absent in the source", () => {
    const input = picture(
      81,
      61,
      (x, y) => (x - 32) ** 2 + (y - 26) ** 2 < 14 ** 2 || (x - 60) ** 2 + (y - 42) ** 2 < 8 ** 2,
      (x, y) => [x + y, 220 - 2 * x, 40 + 3 * y, 255],
    );
    expect(inpaint(input)).toEqual(input.expected);
  });

  it("continues a repeated texture through a large gap at multiple resolutions", () => {
    const input = picture(
      99,
      77,
      (x, y) => Math.abs(x - 48) < 22 && Math.abs(y - 37) < 22,
      (x, y) => ((Math.floor(x / 4) + Math.floor(y / 4)) % 2 ? [40, 40, 40, 255] : [200, 200, 200, 255]),
    );
    const progress: number[] = [];
    const repaired = inpaint(input, (p) => progress.push(p));
    let matched = 0;
    for (let i = 0; i < input.mask.length; i++)
      if (input.mask[i] && Math.abs(repaired[i * 4] - input.expected[i * 4]) < 5) matched++;
    expect(matched / input.mask.filter(Boolean).length).toBeGreaterThan(0.95);
    expect(progress.length).toBeGreaterThan(1);
    expect(progress.every((p, i) => p > (progress[i - 1] ?? -1))).toBe(true);
    expect(progress.at(-1)).toBe(1);
  });

  it("takes no color from the selection, even a partially covered pixel, or from transparency", () => {
    const input = picture(
      67,
      55,
      (x, y) => x < 27 && y >= 16 && y < 44,
      (x, y) => (x >= 27 && x < 34 ? [0, 255, 0, y % 2 ? 0 : 254] : PAPER),
    );
    const original = input.rgba.slice();
    input.mask[16 * input.width] = 1;
    expect(inpaint(input)).toEqual(input.expected);
    expect(input.rgba).toEqual(original);
    expect(input.mask[16 * input.width]).toBe(1);
  });

  it("leaves holes within the selection untouched and fills right up to each edge", () => {
    const input = picture(
      63,
      49,
      (x, y) => x < 6 || x > 51 || y < 7 || y > 43 || (x - 31) ** 2 + (y - 25) ** 2 < 10 ** 2,
    );
    expect(inpaint(input)).toEqual(input.expected);
  });

  it("matches a tiny picture with a smaller source patch or the complete rim of a single pixel", () => {
    const corner = picture(5, 5, (x, y) => x < 2 && y < 2);
    expect(inpaint(corner)).toEqual(corner.expected);
    const center = picture(3, 3, (x, y) => x === 1 && y === 1);
    expect(inpaint(center)).toEqual(center.expected);
  });

  it("makes the same repair from the same seed and a different one on textured ground with another seed", () => {
    const input = picture(
      57,
      45,
      (x, y) => x >= 15 && x < 39 && y >= 11 && y < 35,
      (x, y) => [((x * 117) ^ (y * 23)) % 231, ((x * 17) ^ (y * 49)) % 215, 43, 255],
    );
    const first = inpaint({ ...input, seed: 31 });
    expect(inpaint({ ...input, seed: 31 })).toEqual(first);
    expect(inpaint({ ...input, seed: 38 })).not.toEqual(first);
  });

  it("leaves an empty selection alone and reports missing source pixels", () => {
    const clear = picture(
      20,
      18,
      () => false,
      () => [255, 170, 14, 0],
    );
    expect(inpaint(clear)).toEqual(clear.rgba);
    clear.mask[0] = 255;
    expect(() => inpaint(clear)).toThrow(/opaque/);
    expect(() => inpaint(picture(16, 16, () => true))).toThrow(/unselected/);
  });
});
