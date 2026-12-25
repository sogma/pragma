import { describe, expect, it } from "vitest";
import { followBox } from "../../../web/lib/maskFollow.ts";

const LAYER = { x: 100, y: 100, width: 200, height: 100, rotation: 0 };
const MASK = { src: "a.canvas/m.png", x: 0, y: 0, width: 400, height: 300 };

describe("a mask linked to its layer", () => {
  it("moves with it by whole pixels, and keeps everything else", () => {
    const mask = { ...MASK, softness: 8, rotation: 30 };
    expect(followBox(mask, LAYER, { ...LAYER, x: 110.4, y: 95 })).toEqual({ ...mask, x: 10, y: -5 });
  });

  it("scales about where it lies on the layer", () => {
    expect(followBox(MASK, LAYER, { ...LAYER, width: 400, height: 200 })).toMatchObject({
      x: -100,
      y: -100,
      width: 800,
      height: 600,
    });
  });

  it("turns with it, about the layer's middle", () => {
    const own = { ...MASK, x: 100, y: 100, width: 200, height: 100 };
    expect(followBox(own, LAYER, { ...LAYER, rotation: 45 })).toEqual({ ...own, rotation: 45 });
    // One in the layer's right half ends beneath its middle.
    const right = { ...own, x: 250, y: 125, width: 50, height: 50 };
    expect(followBox(right, LAYER, { ...LAYER, rotation: 90 })).toMatchObject({ x: 175, y: 200, rotation: 90 });
  });

  it("drops a turn that comes back to none", () => {
    const turned = { ...MASK, rotation: 45 };
    expect(followBox(turned, { ...LAYER, rotation: 45 }, LAYER).rotation).toBeUndefined();
  });

  it("is stretched along its own sides when it lies across the layer", () => {
    const across = { ...MASK, x: 150, y: 50, width: 100, height: 200, rotation: 90 };
    expect(followBox(across, LAYER, { ...LAYER, width: 400 })).toMatchObject({ width: 100, height: 400 });
  });
});
