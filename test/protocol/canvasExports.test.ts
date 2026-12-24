import { describe, expect, it } from "vitest";
import {
  type CanvasExportSettings,
  canvasExportProblem,
  canvasExportQuery,
  isCanvasExport,
  readCanvasExport,
} from "../../src/protocol/canvasExports.ts";

describe("a canvas's export", () => {
  it("is a PNG, a JPEG or a WebP", () => {
    expect(["png", "jpeg", "webp", "jpg", "gif", undefined].map(isCanvasExport)).toEqual([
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
      [{ type: "png", opaque: true }, "as=png&opaque=1"],
      [{ type: "jpeg", quality: 1 }, "as=jpeg&quality=1"],
      [{ type: "webp", quality: 100, opaque: true }, "as=webp&quality=100&opaque=1"],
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
      { quality: "80" },
      { as: "jpeg", opaque: "1" },
      { as: "png", opaque: "yes" },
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
  });
});
