import { describe, expect, it } from "vitest";
import { canvasCopySize, isCanvasCopy, sameCanvasShape } from "../../src/protocol/canvasCopies.ts";

describe("the size of a canvas's copy", () => {
  it("fits a tile's inside a thumbnail's edge, and never enlarges a small canvas", () => {
    expect(canvasCopySize("tile", { width: 1080, height: 1350 })).toEqual({ width: 410, height: 512 });
    expect(canvasCopySize("tile", { width: 3000, height: 1500 })).toEqual({ width: 512, height: 256 });
    expect(canvasCopySize("tile", { width: 64, height: 32 })).toEqual({ width: 64, height: 32 });
  });

  it("holds a preview's to a 4K screen's pixels, whatever its shape", () => {
    expect(canvasCopySize("preview", { width: 3840, height: 2160 })).toEqual({ width: 3840, height: 2160 });
    expect(canvasCopySize("preview", { width: 1080, height: 1350 })).toEqual({ width: 1080, height: 1350 });
    const portrait = canvasCopySize("preview", { width: 4000, height: 5000 });
    expect(portrait).toEqual({ width: 2576, height: 3220 });
    expect((portrait.width * portrait.height) / (3840 * 2160)).toBeCloseTo(1, 2);
  });

  it("keeps a long, thin canvas within the longest side a WebP takes, and at least a pixel wide", () => {
    expect(canvasCopySize("preview", { width: 20000, height: 100 })).toEqual({ width: 16383, height: 82 });
    expect(canvasCopySize("tile", { width: 16000, height: 1 })).toEqual({ width: 512, height: 1 });
  });
});

describe("a canvas's copies", () => {
  it("are the two kinds, and nothing else", () => {
    expect(["tile", "preview", "full", "", undefined].map(isCanvasCopy)).toEqual([true, true, false, false, false]);
  });

  it("stand in for a canvas of their own shape at any size, not for one of another", () => {
    const poster = { width: 1080, height: 1350 };
    expect(sameCanvasShape(poster, { width: 2160, height: 2700 })).toBe(true);
    expect(sameCanvasShape(poster, { width: 1081, height: 1350 })).toBe(true);
    expect(sameCanvasShape(poster, { width: 1080, height: 1080 })).toBe(false);
    expect(sameCanvasShape(poster, { width: 1350, height: 1080 })).toBe(false);
  });
});
