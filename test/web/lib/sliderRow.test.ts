// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createSliderRow, type SliderRowOptions } from "../../../web/lib/sliderRow.ts";

function setup(options: Partial<SliderRowOptions> = {}) {
  const [preview, change, cancel] = [vi.fn(), vi.fn(), vi.fn()];
  const row = createSliderRow({ label: "Gain", min: -60, max: 24, reset: 0, preview, change, cancel, ...options });
  const typed = row.element.querySelector(".slider-row-value") as HTMLInputElement;
  const slider = row.element.querySelector(".slider-row-slider") as HTMLInputElement;
  const press = (key: string, more: KeyboardEventInit = {}) =>
    typed.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true, ...more }));
  const type = (text: string) => {
    typed.value = text;
    typed.dispatchEvent(new Event("input"));
    press("Enter");
  };
  return { row, typed, slider, preview, change, press, type };
}

describe("a slider row", () => {
  it("keeps whole numbers by default", () => {
    const { row, typed, slider, change, press, type } = setup();
    row.show(-6.4);
    expect([typed.value, typed.inputMode, slider.step]).toEqual(["\u22126%", "numeric", "1"]);
    type("-7.6");
    expect(change).toHaveBeenLastCalledWith(-8);
    press("ArrowUp");
    expect(change).toHaveBeenLastCalledWith(-7);
  });

  it("keeps a decimal at a step of a tenth, typed, stepped or dragged", () => {
    const { row, typed, slider, preview, change, press, type } = setup({ step: 0.1, unit: " dB" });
    row.show(-6.4);
    expect([typed.value, typed.inputMode, slider.step]).toEqual(["\u22126.4 dB", "decimal", "0.1"]);
    type("-7.66 dB");
    expect(change).toHaveBeenLastCalledWith(-7.7);
    press("ArrowUp");
    expect(change).toHaveBeenLastCalledWith(-7.6);
    press("ArrowDown", { shiftKey: true });
    expect(change).toHaveBeenLastCalledWith(-8.6);
    slider.value = "0.3";
    slider.dispatchEvent(new Event("input"));
    expect(preview).toHaveBeenLastCalledWith(0.3);
    expect(typed.value).toBe("0.3 dB");
    type("90");
    expect(change).toHaveBeenLastCalledWith(24);
  });
});
