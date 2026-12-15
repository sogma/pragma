// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSliderField, type SliderField, type SliderFieldOptions } from "../../../web/lib/sliderField.ts";

const made: SliderField[] = [];

function field(options: Partial<SliderFieldOptions> = {}, { resets = false } = {}) {
  const made_ = createSliderField({ label: "Opacity", min: 0, max: 100, reset: 100, look: "boxed", ...options });
  made.push(made_);
  document.body.append(made_.element);
  const actions = {
    preview: vi.fn(),
    previewTyped: vi.fn(),
    change: vi.fn(),
    cancel: vi.fn(),
    ...(resets ? { reset: vi.fn() } : {}),
  };
  made_.connect(actions);
  made_.show(80);
  const part = <T extends HTMLElement>(name: string) => made_.element.querySelector(`.slider-field-${name}`) as T;
  return {
    field: made_,
    actions,
    input: part<HTMLInputElement>("input"),
    chevron: part<HTMLButtonElement>("chevron"),
    popover: part<HTMLElement>("popover"),
    slider: part<HTMLInputElement>("slider"),
    reset: part<HTMLButtonElement>("reset"),
  };
}

const type = (input: HTMLInputElement, text: string) => {
  input.value = text;
  input.dispatchEvent(new Event("input"));
};
const key = (target: HTMLElement, name: string, init: KeyboardEventInit = {}) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }));
const slide = (slider: HTMLInputElement, position: number, event = "input") => {
  slider.value = String(position);
  slider.dispatchEvent(new Event(event));
};

afterEach(() => {
  for (const each of made.splice(0)) {
    each.dispose();
    each.element.remove();
  }
});

describe("createSliderField", () => {
  it("shows its value as a percent in a field named for it, its slider and Reset closed under a chevron", () => {
    const { field: made_, input, chevron, popover, slider, reset } = field();
    expect(made_.element.className).toBe("slider-field slider-field-boxed form-input");
    expect([input.value, input.getAttribute("aria-label")]).toEqual(["80%", "Opacity"]);
    expect([chevron.getAttribute("aria-label"), chevron.getAttribute("aria-expanded")]).toEqual([
      "Show the opacity slider",
      "false",
    ]);
    expect(popover.hidden).toBe(true);
    expect([slider.type, slider.min, slider.max, slider.value]).toEqual(["range", "0", "100", "80"]);
    expect([reset.getAttribute("aria-label"), reset.disabled]).toEqual(["Reset opacity to 100%", false]);
  });

  it("opens on a press on the number, which it selects to type over, and on its chevron, which also closes it", () => {
    const { field: made_, input, chevron } = field();
    input.dispatchEvent(new PointerEvent("pointerdown"));
    input.focus();
    expect(made_.isOpen()).toBe(true);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 3]);
    expect(made_.element.classList.contains("open")).toBe(true);
    chevron.click();
    expect([made_.isOpen(), chevron.getAttribute("aria-expanded")]).toEqual([false, "false"]);
    chevron.click();
    expect(made_.isOpen()).toBe(true);
    document.body.click();
    expect(made_.isOpen()).toBe(false);
  });

  it("draws a number as it is typed, and applies it on Enter, held to its ends, closing the slider", () => {
    const { field: made_, actions, input, slider } = field();
    input.dispatchEvent(new PointerEvent("pointerdown"));
    input.focus();
    type(input, "45");
    expect([actions.previewTyped.mock.calls.at(-1)?.[0], actions.preview.mock.calls.length]).toEqual([45, 0]);
    expect(slider.value).toBe("45");
    made_.show(80);
    expect(input.value).toBe("45");
    key(input, "Enter");
    expect(actions.change).toHaveBeenLastCalledWith(45);
    expect([input.value, made_.isOpen()]).toEqual(["45%", false]);

    type(input, "250%");
    key(input, "Enter");
    expect(actions.change).toHaveBeenLastCalledWith(100);
    expect(input.value).toBe("100%");
  });

  it("puts the value back for what isn't a number or changes nothing, and on Escape", () => {
    const { field: made_, actions, input } = field();
    type(input, "lots");
    key(input, "Enter");
    expect([input.value, actions.change.mock.calls.length, actions.cancel.mock.calls.length]).toEqual(["80%", 0, 1]);
    type(input, "80");
    input.dispatchEvent(new Event("blur"));
    expect(actions.change).not.toHaveBeenCalled();

    input.dispatchEvent(new PointerEvent("pointerdown"));
    type(input, "20");
    const pressEscape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    const outside = vi.fn();
    document.body.addEventListener("keydown", outside);
    input.dispatchEvent(pressEscape);
    document.body.removeEventListener("keydown", outside);
    expect([input.value, made_.isOpen(), outside.mock.calls.length]).toEqual(["80%", false, 0]);
    expect(actions.cancel).toHaveBeenCalledTimes(3);
  });

  it("applies what was typed when the number loses focus", () => {
    const { actions, input } = field();
    input.focus();
    type(input, "30");
    input.blur();
    expect(actions.change).toHaveBeenLastCalledWith(30);
  });

  it("steps by 1, or 10 with Shift, from the arrow keys, and opens on Alt+Down", () => {
    const { field: made_, actions, input } = field();
    key(input, "ArrowUp");
    expect([actions.change.mock.calls.at(-1)?.[0], input.value]).toEqual([81, "81%"]);
    key(input, "ArrowDown", { shiftKey: true });
    expect(actions.change).toHaveBeenLastCalledWith(71);
    key(input, "ArrowDown", { altKey: true });
    expect([made_.isOpen(), actions.change.mock.calls.length]).toEqual([true, 2]);
    type(input, "70");
    key(input, "ArrowUp");
    expect([actions.change.mock.calls.length, actions.cancel.mock.calls.length, input.value]).toEqual([2, 1, "71%"]);
  });

  it("draws the slider as it moves, applies where it stops, and Reset changes to its value", () => {
    const { actions, input, slider, reset } = field();
    slide(slider, 30);
    expect([actions.preview.mock.calls.at(-1)?.[0], input.value]).toEqual([30, "30%"]);
    expect(actions.change).not.toHaveBeenCalled();
    slide(slider, 30, "change");
    expect(actions.change).toHaveBeenLastCalledWith(30);
    reset.click();
    expect(actions.change).toHaveBeenLastCalledWith(100);
    expect([input.value, reset.disabled]).toEqual(["100%", true]);
  });

  it("hands Reset to its own action when it has one", () => {
    const { actions, reset } = field({}, { resets: true });
    reset.click();
    expect([actions.reset?.mock.calls.length, actions.change.mock.calls.length]).toEqual([1, 0]);
  });

  it("shows no value and takes nothing while disabled", () => {
    const { field: made_, input, chevron, slider } = field();
    made_.show(undefined);
    made_.setDisabled(true);
    expect([input.value, input.disabled, chevron.disabled, slider.disabled]).toEqual(["", true, true, true]);
    input.dispatchEvent(new PointerEvent("pointerdown"));
    expect(made_.isOpen()).toBe(false);
  });

  it("multiplies the value alike for equal travel on a logarithmic slider, a value past its ends pinning the thumb", () => {
    const {
      field: made_,
      actions,
      slider,
      input,
    } = field({ label: "Zoom", min: 10, max: 800, logarithmic: true, look: "flat" });
    expect([made_.element.className, slider.min, slider.max]).toEqual(["slider-field slider-field-flat", "0", "1000"]);
    made_.show(100);
    expect(Number(slider.value)).toBeGreaterThan(500);
    slide(slider, 1000);
    expect(actions.preview.mock.calls.at(-1)?.[0]).toBeCloseTo(800);
    made_.show(1200);
    expect([input.value, slider.value, slider.getAttribute("aria-valuetext")]).toEqual(["1200%", "1000", "1200%"]);
  });

  it("stops listening for outside clicks once disposed", () => {
    const { field: made_, chevron } = field();
    chevron.click();
    made_.dispose();
    document.body.click();
    expect(made_.isOpen()).toBe(true);
  });
});
