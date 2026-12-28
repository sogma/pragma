import { describe, expect, it } from "vitest";
import { isIdentityTables } from "../../src/protocol/curves.ts";
import { DEFAULT_LEVELS, formatLevels, levelSamples, levelTables, parseLevels } from "../../src/protocol/levels.ts";

describe("levels settings", () => {
  it("writes RGB first, omits default channels and keeps the extremes of gamma", () => {
    const levels = parseLevels(" b(1 .10 220 255 10)  g(0 1.00 255 0 255)\n rgb( 4 9.99 255 20 20 ) ");
    expect(levels).toEqual({
      b: { black: 1, gamma: 0.1, white: 220, outBlack: 255, outWhite: 10 },
      g: DEFAULT_LEVELS,
      rgb: { black: 4, gamma: 9.99, white: 255, outBlack: 20, outWhite: 20 },
    });
    expect(formatLevels(levels ?? {})).toBe("rgb(4 9.99 255 20 20) b(1 0.1 220 255 10)");
    expect(formatLevels({})).toBe("rgb(0 1 255 0 255)");
  });

  it("requires five values, ordered input bytes and gamma in hundredths on each distinct channel", () => {
    for (const value of [
      "",
      "r()",
      "r(0 1 255)",
      "r(0 1 255 0 255 1)",
      "red(0 1 255 0 255)",
      "r(-1 1 255 0 255)",
      "r(0 1 256 0 255)",
      "r(0 1 255 1.5 255)",
      "r(0 1 255 0 256)",
      "r(123 1 123 0 255)",
      "r(124 1 123 0 255)",
      "r(0 0.09 255 0 255)",
      "r(0 10 255 0 255)",
      "r(0 1.001 255 0 255)",
      "r(0 1e0 255 0 255)",
      "r(0 1 255 0 255) r(0 1 255 5 255)",
      "r(0 1 255 0 255)b(0 1 255 5 255)",
      "r(0 1 255 0 255) trailing",
    ])
      expect(parseLevels(value), value).toBeUndefined();
  });
});

describe("8-bit sRGB levels", () => {
  it("clips at both input points and applies inverse gamma before scaling to output", () => {
    const [red, green, blue] = levelTables({
      r: { black: 20, gamma: 2, white: 220, outBlack: 10, outWhite: 210 },
      g: { black: 20, gamma: 0.5, white: 220, outBlack: 210, outWhite: 10 },
      b: { ...DEFAULT_LEVELS, outBlack: 42, outWhite: 42 },
    });
    expect([0, 20, 70, 220, 255].map((x) => red[x])).toEqual([10, 10, 110, 210, 210]);
    expect([0, 20, 120, 220, 255].map((x) => green[x])).toEqual([210, 210, 160, 10, 10]);
    expect(blue.every((value) => value === 42)).toBe(true);
  });

  it("keeps the decimals of each output", () => {
    const samples = levelSamples({ ...DEFAULT_LEVELS, white: 10, outWhite: 45 });
    expect([0, 1, 7, 10, 255].map((x) => samples[x])).toEqual([0, 4.5, 31.499999999999996, 45, 45]);
  });

  it("rounds each channel half up before RGB and detects cancelling mappings", () => {
    const invert = { ...DEFAULT_LEVELS, outBlack: 255, outWhite: 0 };
    const tables = levelTables({ r: { ...DEFAULT_LEVELS, white: 10, outWhite: 45 }, g: invert, rgb: invert });
    expect(tables.map((table) => table[7])).toEqual([223, 7, 248]);
    expect(isIdentityTables(tables)).toBe(false);
    expect(isIdentityTables(levelTables({}))).toBe(true);
    expect(isIdentityTables(levelTables({ rgb: invert, r: invert, g: invert, b: invert }))).toBe(true);
  });
});
