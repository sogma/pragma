import { describe, expect, it } from "vitest";
import {
  BRUSH_DEFAULTS,
  ERASER_DEFAULTS,
  feelsPressure,
  pressureShare,
  readBrush,
  steppedSize,
} from "../../../web/lib/brushSettings.ts";

describe("a brush's settings", () => {
  it("reads back what was kept, and the default for what can't be read", () => {
    const kept = { size: 12, hardness: 0, opacity: 5, pressure: false, color: "#102030" };
    expect(readBrush(JSON.stringify(kept), BRUSH_DEFAULTS)).toEqual(kept);
    expect(readBrush(null, BRUSH_DEFAULTS)).toEqual(BRUSH_DEFAULTS);
    expect(readBrush("{", BRUSH_DEFAULTS)).toEqual(BRUSH_DEFAULTS);
    expect(readBrush("null", BRUSH_DEFAULTS)).toEqual(BRUSH_DEFAULTS);
    expect(readBrush('{"size":4000,"hardness":"x","color":"red"}', BRUSH_DEFAULTS)).toEqual(BRUSH_DEFAULTS);
    expect(readBrush('{"color":"#102030"}', ERASER_DEFAULTS)).toEqual(ERASER_DEFAULTS);
  });

  it("steps a small size by a pixel and a large one by a share of it", () => {
    expect([steppedSize(3, 1), steppedSize(3, -1), steppedSize(100, 1), steppedSize(100, -1)]).toEqual([4, 2, 115, 87]);
    expect([steppedSize(1, -1), steppedSize(990, 1)]).toEqual([1, 1000]);
  });

  it("tells a pen that feels pressure from one that doesn't, and from a mouse", () => {
    expect(feelsPressure({ pointerType: "pen", pressure: 0.2 })).toBe(true);
    expect(feelsPressure({ pointerType: "pen", pressure: 0.5 })).toBe(false);
    expect(feelsPressure({ pointerType: "pen", pressure: 0 })).toBe(false);
    expect(feelsPressure({ pointerType: "mouse", pressure: 0.2 })).toBe(false);
    expect([pressureShare(0), pressureShare(0.3), pressureShare(1)]).toEqual([0.04, 0.3, 1]);
  });
});
