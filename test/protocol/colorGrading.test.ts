import { describe, expect, it } from "vitest";
import {
  type ColorGrading,
  DEFAULT_GRADING,
  DEFAULT_WHEEL,
  drawsGrading,
  formatGrading,
  GRADING_PRESETS,
  parseGrading,
} from "../../src/protocol/colorGrading.ts";
import { gradingRow } from "../../src/protocol/gradingPixels.ts";

function pixels(grade: ColorGrading, ...values: number[]) {
  const data = new Uint8ClampedArray(values);
  gradingRow(grade, values.length / 4)(data, 0);
  return Array.from(data);
}

describe("Color grading", () => {
  it("omits default sections, preserves exact values and never writes a range preview", () => {
    const grade = parseGrading(" tone(1.05 -0.12 -51 0.021) midtones(360 1 200 -100) ranges(50 0) color(4 -5 180) ");
    expect(grade).toEqual({
      ...DEFAULT_GRADING,
      midtones: { hue: 360, strength: 1, saturation: 200, luminance: -100 },
      contrast: 1.05,
      pivot: -0.12,
      detail: -51,
      black: 0.021,
      temperature: 4,
      tint: -5,
      rotation: 180,
    });
    if (!grade) throw new Error("expected a grade");
    const written = formatGrading({ ...grade, preview: "midtones" });
    expect(written).toBe("midtones(360 1 200 -100) color(4 -5 180) tone(1.05 -0.12 -51 0.021)");
    expect(parseGrading(written)).toEqual(grade);
    for (const preset of GRADING_PRESETS) expect(parseGrading(formatGrading(preset.grading))).toEqual(preset.grading);
  });

  it("rejects duplicate, partial, unknown, overprecise and out-of-range settings", () => {
    for (const value of [
      "",
      "neutral color(1 2 3)",
      "ranges(20 20) ranges(30 30)",
      "preview(midtones)",
      "global(0 10 100)",
      "shadows(-1 30 30 0)",
      "midtones(22 50 201 0)",
      "global(0 101 100 0)",
      "highlights(0 0 0 0.1)",
      "ranges(0 -101)",
      "color(0 0 -181)",
      "tone(1 0 0 0.251)",
      "tone(1.005 0 0 0)",
      "tone(1 0 0 0.0001)",
      "tone(1 0 0 NaN)",
      "color(0 0 0)junk",
      "color(0 0 0)ranges(30 0)",
    ]) {
      expect(parseGrading(value), value).toBeUndefined();
    }
  });

  it("keeps a chosen hue, balance and pivot without changing pixels until they apply", () => {
    const grade = { ...DEFAULT_GRADING, global: { ...DEFAULT_WHEEL, hue: 210 }, balance: 15, pivot: 0.2 };
    expect(drawsGrading(grade)).toBe(false);
    expect(formatGrading(grade)).toBe("global(210 0 100 0) ranges(50 15) tone(1 0.2 0 0)");
    expect(drawsGrading({ ...grade, preview: "global" })).toBe(true);
    expect(drawsGrading({ ...grade, contrast: 1.2 })).toBe(true);
  });

  it("desaturates the source before applying the orange halfway between red and yellow, keeping alpha", () => {
    const gray = { ...DEFAULT_GRADING, global: { ...DEFAULT_WHEEL, saturation: 0 } };
    expect(pixels(gray, 150, 107, 82, 177)).toEqual([114, 114, 114, 177]);
    const orange = { ...gray, global: { ...gray.global, hue: 30, strength: 100 } };
    expect(pixels(orange, 128, 128, 128, 127, 150, 107, 82, 177, 10, 20, 30, 0)).toEqual([
      170, 121, 73, 127, 156, 108, 59, 177, 10, 20, 30, 0,
    ]);
  });

  it("weights the original luma and shows the same range in gray regardless of the grade", () => {
    const grade = { ...DEFAULT_GRADING, shadows: { ...DEFAULT_WHEEL, hue: 240, strength: 50 } };
    expect(pixels(grade, 30, 30, 30, 255, 230, 230, 230, 255)).toEqual([28, 28, 59, 255, 230, 230, 230, 255]);
    const masks = (settings: ColorGrading) =>
      (["shadows", "midtones", "highlights"] as const).map(
        (preview) => pixels({ ...settings, preview }, 128, 128, 128, 100)[0],
      );
    expect(masks({ ...grade, blending: 0 })).toEqual([0, 255, 0]);
    expect(masks({ ...grade, blending: 0, balance: 100 })).toEqual([0, 152, 103]);
    const [shadow, mid, light] = masks({ ...grade, blending: 100, temperature: 100, contrast: 0.5 });
    expect(Math.abs(shadow + mid + light - 255)).toBeLessThanOrEqual(1);
    expect(Math.min(shadow, light)).toBeGreaterThan(0);
  });
});
