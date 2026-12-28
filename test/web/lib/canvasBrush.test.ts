// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrushRing } from "../../../web/lib/canvasBrush.ts";
import { must } from "../../../web/lib/dom.ts";

afterEach(() => vi.unstubAllGlobals());

describe("the brush ring", () => {
  const stage = { left: 200.25, top: 40 } as DOMRect;
  const pointer = { x: 300, y: 140 };

  it("hides a circle too small to see, but not the sign beside it, and all of it with no pointer", () => {
    const ring = createBrushRing();
    const circle = must<HTMLElement>(".canvas-brush-circle", ring.element);
    const sign = must<HTMLElement>(".canvas-brush-sign", ring.element);
    // Where the sign starts, from the pointer: up and left of it, or clear of it.
    const seen = (across: number) => {
      const drawn = ring.place(pointer, stage, across);
      const from = Number.parseFloat(sign.style.transform.slice("translate(".length));
      return [drawn, ring.element.hidden, circle.hidden, from - Number.parseFloat(ring.element.style.width) / 2];
    };
    expect(seen(40)).toEqual([true, false, false, -4]);
    expect(seen(12)).toEqual([true, false, false, 11]);
    expect(seen(5)).toEqual([false, false, true, 11]);
    ring.place(undefined, stage, 40);
    expect(ring.element.hidden).toBe(true);
    // No brush tool is picked.
    ring.place(pointer, stage, 0);
    expect(ring.element.hidden).toBe(true);
  });

  it.each([1, 1.5, 2])("lies on whole screen pixels at %sx, whatever its size", (sharp) => {
    vi.stubGlobal("devicePixelRatio", sharp);
    const ring = createBrushRing();
    for (const across of [30.04, 45.06, 60.22]) {
      ring.place(pointer, stage, across);
      const { width, height, transform } = ring.element.style;
      const sign = must<HTMLElement>(".canvas-brush-sign", ring.element).style;
      expect(height).toBe(width);
      expect(Math.abs(Number.parseFloat(width) - across)).toBeLessThanOrEqual(1);
      const sizes = [width, sign.getPropertyValue("--line"), sign.getPropertyValue("--arm")].join(" ");
      const placed = (`${sizes} ${transform} ${sign.transform}`.match(/-?[\d.]+(?=px)/g) ?? []).map(Number);
      expect(placed).toHaveLength(7);
      for (const value of placed) expect(value * sharp).toBeCloseTo(Math.round(value * sharp), 2);
    }
  });
});
