// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { BRUSH_DEFAULTS, CLONE_STAMP_DEFAULTS, ERASER_DEFAULTS } from "../../../web/lib/brushSettings.ts";
import { createBrushPanel, createBrushRing } from "../../../web/lib/canvasBrush.ts";
import { must } from "../../../web/lib/dom.ts";
import { memorySetting } from "../support/editorLayout.ts";

afterEach(() => vi.unstubAllGlobals());

it("keeps Clone Stamp settings separate from Brush and Eraser and hides the color picker", () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const brush = memorySetting(BRUSH_DEFAULTS);
  const eraser = memorySetting(ERASER_DEFAULTS);
  const cloneStamp = memorySetting(CLONE_STAMP_DEFAULTS);
  const panel = createBrushPanel({ brush, eraser, cloneStamp, penPressure: memorySetting(true) });
  const swatch = must<HTMLElement>(".canvas-text-swatch", panel.element);
  const hardness = must<HTMLInputElement>('input[type=range][aria-label="Hardness"]', panel.element);
  const pressure = must<HTMLButtonElement>('[role="switch"]', panel.element);
  panel.show("cloneStamp", true, false);
  expect(swatch.hidden).toBe(true);
  expect(hardness.valueAsNumber).toBe(CLONE_STAMP_DEFAULTS.hardness);
  hardness.value = "47";
  hardness.dispatchEvent(new Event("input"));
  expect(cloneStamp.get()).toEqual(CLONE_STAMP_DEFAULTS);
  hardness.dispatchEvent(new Event("change"));
  pressure.click();
  expect(cloneStamp.get()).toEqual({ ...CLONE_STAMP_DEFAULTS, hardness: 47, pressure: false });
  expect(brush.get()).toEqual(BRUSH_DEFAULTS);
  expect(eraser.get()).toEqual(ERASER_DEFAULTS);
  panel.show("brush", true, false);
  expect(swatch.hidden).toBe(false);
  expect(hardness.valueAsNumber).toBe(BRUSH_DEFAULTS.hardness);
  panel.show("cloneStamp", false, false);
  expect(hardness.valueAsNumber).toBe(47);
  expect(hardness.disabled).toBe(true);
  expect(pressure.disabled).toBe(true);
  panel.dispose();
});

describe("the brush ring", () => {
  const stage = { left: 200.25, top: 40 } as DOMRect;
  const pointer = { x: 300, y: 140 };

  it("fits the clone crosshair inside even a small ring while choosing a source", () => {
    const ring = createBrushRing();
    const sign = must<HTMLElement>(".canvas-brush-sign", ring.element);
    for (const size of [10, 40]) {
      ring.place(pointer, stage, size, "center");
      const line = Number.parseFloat(sign.style.getPropertyValue("--line"));
      const arm = Number.parseFloat(sign.style.getPropertyValue("--arm"));
      const inset = (size - line) / 2 - arm;
      expect(inset).toBeGreaterThan(0);
      expect(sign.style.transform).toBe(`translate(${inset}px, ${inset}px)`);
    }
  });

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
