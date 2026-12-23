import { describe, expect, it } from "vitest";
import { formatVignette, parseVignette, vignetteShare, vignetteSteps } from "../../src/protocol/vignette.ts";

describe("a vignette's values", () => {
  it("reads three whole numbers and writes them back", () => {
    expect(parseVignette("  -50 75   50 ")).toEqual({ amount: -50, size: 75, softness: 50 });
    for (const text of ["-100 0 1", "0 75 50", "100 100 100"]) {
      const read = parseVignette(text);
      expect(read && formatVignette(read)).toBe(text);
    }
    expect(parseVignette("-0 75 50")).toEqual({ amount: 0, size: 75, softness: 50 });
  });

  it("refuses a value out of range, missing, extra or not whole", () => {
    for (const text of ["", "1 2", "1 2 3 4", "-101 0 1", "101 0 1", "0 -1 1", "0 101 1", "0 0 0", "0 0 101"]) {
      expect(parseVignette(text), text).toBeUndefined();
    }
    for (const text of ["0.5 0 1", "50% 0 1", "+5 0 1", "a 0 1"]) expect(parseVignette(text), text).toBeUndefined();
  });
});

describe("how a vignette draws", () => {
  it("shows none of it within the oval and all of it past the edge, half at its size", () => {
    const share = (distance: number) => vignetteShare({ amount: -50, size: 75, softness: 50 }, distance);
    expect([0, 0.5, 0.75, 1].map(share)).toEqual([0, 0, 0.5, 1]);
    expect(share(0.625)).toBeCloseTo(0.15625, 6);
    // A wide edge around a small oval has begun at the center.
    expect(vignetteShare({ amount: -50, size: 0, softness: 100 }, 0)).toBe(0.5);
  });

  it("darkens with black below 0 and lightens with white above", () => {
    const steps = (amount: number) => vignetteSteps({ amount, size: 75, softness: 50 }, "SourceGraphic");
    expect(steps(-40)).toContain('<feFlood flood-color="#000000" flood-opacity="0.4"/>');
    expect(steps(40)).toContain('<feFlood flood-color="#ffffff" flood-opacity="0.4"/>');
  });
});
