import { describe, expect, it } from "vitest";
import {
  type CanvasExportSettings,
  canvasExportProblem,
  canvasExportQuery,
  isCanvasExport,
  readCanvasExport,
} from "../../src/protocol/canvasExports.ts";

describe("a canvas's export", () => {
  it("is a PNG, a JPEG, a WebP or an OpenEXR", () => {
    expect(["png", "jpeg", "webp", "exr", "jpg", "gif", undefined].map(isCanvasExport)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
  });

  it("carries its settings in an address, and reads them back", () => {
    const all: [CanvasExportSettings, string][] = [
      [{ type: "png" }, "as=png"],
      [{ type: "png", depth: 8 }, "as=png&depth=8"],
      [{ type: "png", depth: 16, opaque: true }, "as=png&depth=16&opaque=1"],
      [{ type: "png", opaque: true }, "as=png&opaque=1"],
      [{ type: "exr" }, "as=exr"],
      [{ type: "exr", depth: 16 }, "as=exr&depth=16"],
      [{ type: "exr", depth: 32, opaque: true }, "as=exr&depth=32&opaque=1"],
      [{ type: "jpeg", quality: 1 }, "as=jpeg&quality=1"],
      [{ type: "webp", quality: 100, opaque: true }, "as=webp&quality=100&opaque=1"],
      [{ type: "png", trimmed: true }, "as=png&trim=1"],
      [{ type: "webp", quality: 90, opaque: true, trimmed: true }, "as=webp&quality=90&opaque=1&trim=1"],
    ];
    for (const [settings, query] of all) {
      expect(canvasExportQuery(settings)).toBe(query);
      expect(readCanvasExport(Object.fromEntries(new URLSearchParams(query)))).toEqual(settings);
    }
    expect(readCanvasExport({})).toEqual({ type: "png" });
  });

  it("refuses a setting its type doesn't take, and a quality out of range", () => {
    for (const query of [
      { as: "gif" },
      { as: "png", quality: "80" },
      { as: "exr", quality: "80" },
      { as: "png", depth: "32" },
      { as: "png", depth: "16.0" },
      { as: "exr", depth: "8" },
      { as: "exr", depth: "" },
      { as: "jpeg", depth: "8" },
      { as: "webp", depth: "16" },
      { quality: "80" },
      { as: "jpeg", opaque: "1" },
      { as: "png", opaque: "yes" },
      { as: "png", trim: "" },
      { as: "exr", trim: "yes" },
      { as: "jpeg", quality: "0" },
      { as: "jpeg", quality: "101" },
      { as: "webp", quality: "8.5" },
      { as: "webp", quality: "" },
    ])
      expect(readCanvasExport(query), JSON.stringify(query)).toBeUndefined();
  });

  it("is refused past the longest side its type can have, a PNG never", () => {
    const long = (width: number) => ({ width, height: 100 });
    expect(canvasExportProblem("webp", long(16383))).toBeUndefined();
    expect(canvasExportProblem("webp", { width: 100, height: 16384 })).toContain("16,383 pixels");
    expect(canvasExportProblem("jpeg", long(65535))).toBeUndefined();
    expect(canvasExportProblem("jpeg", long(65536))).toContain("65,535 pixels");
    expect(canvasExportProblem("png", long(100_000))).toBeUndefined();
    expect(canvasExportProblem("webp", long(16384))).toMatch(/and this canvas is 16384 × 100\. Export it as a PNG/);
    expect(canvasExportProblem("webp", long(16384), "this layer")).toContain("and this layer is 16384 × 100.");
  });
});
