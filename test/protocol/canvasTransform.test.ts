import { describe, expect, it } from "vitest";
import { normalizeRotation, rotatedBox, rotatePoint } from "../../src/protocol/canvasTransform.ts";

describe("canvas layer transforms", () => {
  it("wraps a drag or typed angle to hundredths of a degree", () => {
    expect([-720, -12.25, 359.999, 721.234].map(normalizeRotation)).toEqual([0, 347.75, 0, 1.23]);
  });

  it("keeps whole image pixels on quarter turns without rounding text", () => {
    const box = { x: -1, y: 5, width: 3, height: 2 };
    for (const angle of [90, 270]) {
      const turned = rotatedBox(box, angle);
      expect(turned).toEqual({ x: 0, y: 5, width: 2, height: 3 });
      expect(rotatedBox(turned, angle)).toEqual(box);
      expect(rotatedBox(box, angle, false)).toEqual({ x: -1, y: 4, width: 3, height: 4 });
    }
    expect(rotatedBox(box, 180)).toEqual(box);
  });

  it("rounds outwards after turning and inverts around the same center", () => {
    const box = { x: 10, y: 20, width: 6, height: 2 };
    expect(rotatedBox(box, 45)).toEqual({ x: 10, y: 18, width: 6, height: 6 });
    const center = { x: 13, y: 21 };
    const point = rotatePoint(rotatePoint(box, center, 23.5), center, -23.5);
    expect(point.x).toBeCloseTo(10);
    expect(point.y).toBeCloseTo(20);
  });
});
