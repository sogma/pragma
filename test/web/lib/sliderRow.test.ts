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
  return { row, typed, slider, preview, change, cancel, press, type };
}

describe("a slider row", () => {
  it("centers a neutral midpoint while a preset at the midpoint keeps a left fill", () => {
    const { row, slider } = setup({ filled: true, min: 0, max: 200, neutral: 100, reset: 100 });
    const state = () => [row.element.classList.contains("centered"), row.element.style.getPropertyValue("--amount")];
    row.show(100);
    expect(state()).toEqual([true, "0.5"]);
    slider.value = "50";
    slider.dispatchEvent(new Event("input"));
    expect(state()).toEqual([true, "0.25"]);
    slider.value = "150";
    slider.dispatchEvent(new Event("input"));
    expect(state()).toEqual([true, "0.75"]);
    slider.dispatchEvent(new PointerEvent("pointercancel"));
    expect(state()).toEqual([true, "0.5"]);

    const absolute = setup({ filled: true, min: 0, max: 100, reset: 50 });
    absolute.row.show(50);
    expect(absolute.row.element.classList.contains("centered")).toBe(false);
  });

  it("keeps a filled slider's name and double-click reset on an icon", () => {
    const { row, typed, slider, change } = setup({ filled: true, glyph: "var(--icon-vignette)" });
    row.show(-20);
    const mark = row.element.querySelector<HTMLElement>(".field-mark");
    expect(mark?.dataset.tooltip).toBe("Gain");
    expect([typed, slider].map((input) => input.getAttribute("aria-label"))).toEqual(["Gain", "Gain"]);
    mark?.querySelector(".field-mark-glyph")?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(change).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("drags only the label relatively and restores the fill on cancel", () => {
    const { row, typed, slider, preview, change, cancel } = setup({ filled: true, min: -100, max: 100 });
    document.body.append(row.element);
    row.show(0);
    const mark = row.element.querySelector<HTMLElement>(".field-mark");
    if (!mark) throw new Error("Missing drag label");
    const pointer = (type: string, clientX: number) =>
      mark.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX, button: 0 }));
    const amount = () => row.element.style.getPropertyValue("--amount");
    expect(amount()).toBe("0.5");
    pointer("pointerdown", 12);
    expect(preview).not.toHaveBeenCalled();
    pointer("pointermove", 32);
    expect(preview).toHaveBeenLastCalledWith(10);
    expect([slider.value, typed.value, amount()]).toEqual(["10", "10%", "0.55"]);
    pointer("pointercancel", 32);
    expect(cancel).toHaveBeenCalledOnce();
    expect([slider.value, amount()]).toEqual(["0", "0.5"]);
    pointer("pointerdown", 40);
    pointer("pointermove", 20);
    pointer("pointerup", 20);
    expect(change).toHaveBeenCalledExactlyOnceWith(-10);
    slider.value = "100";
    slider.dispatchEvent(new Event("input"));
    expect([typed.value, amount()]).toEqual(["100%", "1"]);
    slider.dispatchEvent(new Event("change"));
    expect(change).toHaveBeenLastCalledWith(100);
    row.setDisabled(true);
    pointer("pointerdown", 20);
    pointer("pointermove", 12);
    pointer("pointerup", 12);
    expect(change).toHaveBeenCalledTimes(2);
    row.element.remove();
  });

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

describe("a double click on a slider", () => {
  it("goes back to its first value, or to the one it has by then, held at the ends", () => {
    const back = (slider: HTMLInputElement) => slider.dispatchEvent(new MouseEvent("dblclick"));
    const plain = setup({ reset: -10 });
    plain.row.show(5);
    back(plain.slider);
    expect(plain.change).toHaveBeenLastCalledWith(-10);
    let side = 8;
    const asked = setup({ reset: () => side });
    asked.row.show(5);
    side = 20;
    back(asked.slider);
    expect(asked.change).toHaveBeenLastCalledWith(20);
    side = 900;
    back(asked.slider);
    expect(asked.change).toHaveBeenLastCalledWith(24);
    asked.row.setDisabled(true);
    back(asked.slider);
    expect(asked.change).toHaveBeenCalledTimes(2);
  });
});

describe("a logarithmic slider", () => {
  function setup() {
    const calls = { preview: vi.fn(), change: vi.fn(), cancel: vi.fn() };
    const row = createSliderRow({
      ...{ label: "Lens", min: 18, max: 200, reset: 50, unit: " mm", logarithmic: true, filled: true },
      ...calls,
    });
    const slider = row.element.querySelector("input[type=range]") as HTMLInputElement;
    return { row, slider, ...calls };
  }

  it("goes from end to end, its middle the ends' geometric mean", () => {
    const { row, slider, change } = setup();
    row.show(60);
    expect(Number(row.element.style.getPropertyValue("--amount"))).toBeCloseTo(0.5);
    for (const [place, value] of [
      ["0", 18],
      ["500", 60],
      ["1000", 200],
    ] as const) {
      slider.value = place;
      slider.dispatchEvent(new Event("change"));
      expect(change).toHaveBeenLastCalledWith(value);
    }
  });

  it("moves by one with an arrow key, where a step of the track would round back", () => {
    const { row, slider, change } = setup();
    row.show(20);
    slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", cancelable: true }));
    expect(change).toHaveBeenLastCalledWith(21);
  });
});
