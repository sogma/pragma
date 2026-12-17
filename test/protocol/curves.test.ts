import { describe, expect, it } from "vitest";
import {
  type CurvePoint,
  curveSamples,
  curveTables,
  formatCurves,
  IDENTITY_CURVE,
  isIdentityTables,
  parseCurves,
  sampleCurve,
} from "../../src/protocol/curves.ts";

describe("curve points", () => {
  it("writes the master first and keeps diagonal anchors but omits default channels", () => {
    const curves = parseCurves(" g(0 0, 255 255) b(0 5, 255 200)\n rgb(0 0, 128 128, 255 255) ");
    expect(curves).toEqual({
      g: IDENTITY_CURVE,
      b: [
        [0, 5],
        [255, 200],
      ],
      rgb: [
        [0, 0],
        [128, 128],
        [255, 255],
      ],
    });
    expect(formatCurves(curves ?? {})).toBe("rgb(0 0, 128 128, 255 255) b(0 5, 255 200)");
    expect(formatCurves({})).toBe("rgb(0 0, 255 255)");
  });

  it("accepts up to 16 points with distinct, increasing byte inputs", () => {
    const list = Array.from({ length: 16 }, (_, i) => `${i} ${255 - i}`).join(",");
    expect(parseCurves(`r(${list})`)?.r).toHaveLength(16);
    for (const value of [
      "",
      "  ",
      "rgb()",
      "r(0 0)",
      `r(${list},16 239)`,
      "red(0 0, 255 255)",
      "rgb(10 0, 9 100)",
      "rgb(0 0,0 1)",
      "b(-1 0,100 100)",
      "g(0 0,256 0)",
      "r(0 0,255 256)",
      "r(0.5 0,255 0)",
      "r(0 0,255 0,)",
      "r(0 0,255 0) trailing",
      "r(0 0,255 0) r(0 0,255 1)",
      "r(0 0,255 0)b(0 0,255 1)",
    ])
      expect(parseCurves(value), value).toBeUndefined();
  });
});

describe("8-bit sRGB curves", () => {
  it("extends either endpoint flat and draws a line between two points", () => {
    const values = sampleCurve([
      [50, 200],
      [150, 0],
    ]);
    expect([0, 50, 100, 150, 255].map((x) => values[x])).toEqual([200, 200, 100, 0, 0]);
  });

  it("rounds half steps up even when the input fraction has no exact binary representation", () => {
    expect(
      sampleCurve([
        [0, 0],
        [10, 45],
      ])[7],
    ).toBe(32);
  });

  it("interpolates an S curve through its anchors with shape-preserving cubic slopes", () => {
    const table = sampleCurve([
      [0, 0],
      [64, 48],
      [192, 208],
      [255, 255],
    ]);
    expect([0, 32, 64, 96, 128, 160, 192, 224, 255].map((x) => table[x])).toEqual([
      0, 21, 48, 84, 128, 172, 208, 234, 255,
    ]);
  });

  it("never overshoots a peak, a valley or a plateau, even beside a short segment", () => {
    const points: CurvePoint[] = [
      [0, 0],
      [8, 250],
      [11, 100],
      [140, 100],
      [200, 130],
      [201, 0],
      [255, 4],
    ];
    const samples = curveSamples(points);
    for (let i = 1; i < points.length; i++) {
      const [left, a] = points[i - 1];
      const [right, b] = points[i];
      expect(samples[left]).toBe(a);
      for (let x = left; x < right; x++) {
        expect(samples[x]).toBeGreaterThanOrEqual(Math.min(a, b));
        expect(samples[x]).toBeLessThanOrEqual(Math.max(a, b));
      }
    }
  });

  it("passes each byte through its channel and then RGB, detecting neutral combinations", () => {
    const invert = [
      [0, 255],
      [255, 0],
    ] as const;
    const tables = curveTables({
      r: [
        [0, 0],
        [255, 128],
      ],
      g: invert,
      rgb: invert,
    });
    expect(tables.map((table) => table[100])).toEqual([205, 100, 155]);
    expect(isIdentityTables(tables)).toBe(false);
    expect(isIdentityTables(curveTables({}))).toBe(true);
    expect(isIdentityTables(curveTables({ rgb: invert, r: invert, g: invert, b: invert }))).toBe(true);
  });
});
