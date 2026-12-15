import { describe, expect, it } from "vitest";
import {
  type GrayMix,
  grayLut,
  isBuiltInLook,
  lookLut,
  lookMatrix,
  ORTHOCHROMATIC_MIX,
  PANCHROMATIC_MIX,
} from "../../src/protocol/looks.ts";

describe("grayLut", () => {
  // The gray at a point of a 3-point cube, in each of its three channels.
  function grays(mix: GrayMix) {
    const { size, table } = grayLut(mix, 3);
    expect(size).toBe(3);
    expect(table).toHaveLength(3 ** 3 * 3);
    return (red: number, green: number, blue: number) => {
      const at = ((blue * size + green) * size + red) * 3;
      const [first, ...rest] = Array.from(table.subarray(at, at + 3));
      for (const channel of rest) expect(channel).toBe(first);
      return first;
    };
  }

  it("lists every point of the cube, red fastest, panchromatic's gray 21% of red, 72% of green and 7% of blue", () => {
    const gray = grays(PANCHROMATIC_MIX);
    expect(gray(0, 0, 0)).toBeCloseTo(0, 6);
    expect(gray(2, 2, 2)).toBeCloseTo(1, 6);
    expect(gray(2, 0, 0)).toBeCloseTo(0.21, 6);
    expect(gray(0, 2, 0)).toBeCloseTo(0.72, 6);
    expect(gray(0, 0, 2)).toBeCloseTo(0.07, 6);
    expect(gray(1, 1, 1)).toBeCloseTo(0.5, 6);
  });

  it("gives orthochromatic's gray none of red, 60% of green and 40% of blue", () => {
    const gray = grays(ORTHOCHROMATIC_MIX);
    expect(gray(2, 0, 0)).toBeCloseTo(0, 6);
    expect(gray(0, 2, 0)).toBeCloseTo(0.6, 6);
    expect(gray(0, 0, 2)).toBeCloseTo(0.4, 6);
    expect(gray(2, 2, 2)).toBeCloseTo(1, 6);
  });

  it("holds 33 points along each axis unless told otherwise", () => {
    expect(grayLut(PANCHROMATIC_MIX).size).toBe(33);
  });
});

describe("lookMatrix", () => {
  it("sets every channel to the look's mix of red, green and blue, as its LUT does", () => {
    expect(lookMatrix("panchromatic")).toEqual([0, 1, 2].map(() => [0.21, 0.72, 0.07, 0]));
    expect(lookMatrix("orthochromatic")).toEqual([0, 1, 2].map(() => [0, 0.6, 0.4, 0]));
    expect(lookLut("orthochromatic").table).toEqual(grayLut(ORTHOCHROMATIC_MIX).table);
  });

  it("knows Pragma's looks by name, and nothing else", () => {
    expect(["panchromatic", "orthochromatic", "toString", "Panchromatic"].map(isBuiltInLook)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});
