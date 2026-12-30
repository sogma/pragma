// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { openColorPicker } from "../../../web/lib/colorPicker.ts";
import { openDatePicker } from "../../../web/lib/datePicker.ts";
import { createDateField } from "../../../web/lib/dateTimeField.ts";
import { LOGO_COLORS } from "../../../web/lib/logoColors.ts";

afterEach(() => {
  document.body.replaceChildren();
});

function opener(): HTMLButtonElement {
  const button = document.createElement("button");
  document.body.append(button);
  return button;
}

const shown = () => [...document.querySelectorAll(".popover")].map((popover) => popover.className);

describe("the pickers", () => {
  it("open one at a time, whatever their kinds", () => {
    openColorPicker({ anchor: opener(), value: "", onPick: () => {} });
    expect(shown()).toEqual(["popover color-picker"]);
    openDatePicker({ anchor: opener(), value: "", onPick: () => {} });
    expect(shown()).toEqual(["popover date-picker"]);
    const field = createDateField({ kind: "datetime", value: "", onChange: () => {} });
    document.body.append(field);
    field.click();
    expect(shown()).toEqual(["popover datetime-picker"]);
  });

  it("close on a pick and hand focus back to what opened them", () => {
    const anchor = opener();
    const onPick = vi.fn();
    openColorPicker({ anchor, value: "", onPick });
    document.querySelector<HTMLButtonElement>('.color-picker-swatch[aria-label="Red"]')?.click();
    expect(onPick).toHaveBeenCalledWith(LOGO_COLORS.red.toLowerCase());
    expect(shown()).toEqual([]);
    expect(document.activeElement).toBe(anchor);
  });
});

describe("the color picker's first swatch", () => {
  const first = () => document.querySelector<HTMLButtonElement>(".color-picker-swatch") as HTMLButtonElement;

  it("is No color without a fallback, unpressed while a preset is the value", () => {
    openColorPicker({ anchor: opener(), value: LOGO_COLORS.red, onPick: () => {} });
    expect(first().getAttribute("aria-label")).toBe("No color");
    expect(first().classList.contains("is-empty")).toBe(true);
    expect(first().hasAttribute("aria-pressed")).toBe(false);
    expect(document.querySelector('.color-picker-swatch[aria-pressed="true"]')?.getAttribute("aria-label")).toBe("Red");
  });

  it("is Default with a fallback: filled with it, pressed while there's no value, and picking none", () => {
    const onPick = vi.fn();
    openColorPicker({ anchor: opener(), value: "", fallback: "#7c3aed", onPick });
    expect(first().getAttribute("aria-label")).toBe("Default");
    expect(first().classList.contains("is-empty")).toBe(false);
    expect(first().style.getPropertyValue("--swatch")).toBe("#7c3aed");
    expect(first().getAttribute("aria-pressed")).toBe("true");
    first().click();
    expect(onPick).toHaveBeenCalledWith("");
  });
});

describe("the color picker's custom section", () => {
  const popover = () => document.querySelector(".color-picker");
  const hex = () => document.querySelector<HTMLInputElement>(".color-picker-hex") as HTMLInputElement;
  const channel = (name: string, type: "text" | "range" = "text") =>
    document.querySelector<HTMLInputElement>(
      `.color-picker input[type=${type}][aria-label="${name}"]`,
    ) as HTMLInputElement;
  const fields = () =>
    [...document.querySelectorAll<HTMLInputElement>('.color-picker .filled input[type="text"]')].map((input) => [
      input.getAttribute("aria-label"),
      input.value,
    ]);
  const selectModel = (model: "HSB" | "HSL" | "RGB") =>
    [...document.querySelectorAll<HTMLButtonElement>(".color-picker .segmented-option")]
      .find((b) => b.textContent === model)
      ?.click();
  const type = (input: HTMLInputElement, text: string) => {
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const leave = (input: HTMLInputElement) => input.dispatchEvent(new Event("change", { bubbles: true }));
  const press = (target: Element, key: string) =>
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

  it("opens on a custom value, showing it in the hex field and as hue, saturation and brightness", () => {
    openColorPicker({ anchor: opener(), value: "#2F8F83", onPick: () => {} });
    expect(document.querySelector<HTMLElement>(".color-picker-custom")?.hidden).toBe(false);
    expect(document.querySelector<HTMLElement>(".color-picker-custom-toggle")?.hidden).toBe(true);
    expect(hex().value).toBe("#2f8f83");
    expect(fields()).toEqual([
      ["Hue", "173°"],
      ["Saturation", "67%"],
      ["Brightness", "56%"],
    ]);
  });

  it("stays shut on a preset until Set custom color opens it", () => {
    openColorPicker({ anchor: opener(), value: LOGO_COLORS.red, onPick: () => {} });
    const custom = document.querySelector<HTMLElement>(".color-picker-custom");
    expect(custom?.hidden).toBe(true);
    document.querySelector<HTMLButtonElement>(".color-picker-custom-toggle")?.click();
    expect(custom?.hidden).toBe(false);
    expect(document.activeElement).toBe(hex());
  });

  it("picks each settled change and stays open, marking a preset it lands on", () => {
    const onPick = vi.fn();
    openColorPicker({ anchor: opener(), value: "#2f8f83", onPick });
    type(hex(), "#123456");
    expect(onPick).not.toHaveBeenCalled();
    leave(hex());
    expect(onPick).toHaveBeenLastCalledWith("#123456");
    expect(popover()).not.toBeNull();
    type(hex(), LOGO_COLORS.red);
    leave(hex());
    expect(document.querySelector('.color-picker-swatch[aria-pressed="true"]')?.getAttribute("aria-label")).toBe("Red");
  });

  it("puts back the value it opened with on Escape", () => {
    const onPick = vi.fn();
    openColorPicker({ anchor: opener(), value: "#2f8f83", onPick });
    type(hex(), "#123456");
    leave(hex());
    press(hex(), "Escape");
    expect(onPick).toHaveBeenLastCalledWith("#2f8f83");
    expect(popover()).toBeNull();
  });

  it("shows no selection for mixed colors and restores them together on Escape", () => {
    const onPick = vi.fn();
    const restoreMixed = vi.fn();
    openColorPicker({ anchor: opener(), value: "", onPick, restoreMixed });
    expect(document.querySelector('.color-picker-swatch[aria-pressed="true"]')).toBeNull();
    document.querySelector<HTMLButtonElement>(".color-picker-custom-toggle")?.click();
    type(hex(), "#123456");
    leave(hex());
    press(hex(), "Escape");
    expect(onPick).toHaveBeenCalledExactlyOnceWith("#123456");
    expect(restoreMixed).toHaveBeenCalledOnce();
  });

  it("closes on Escape without a pick when nothing changed", () => {
    const onPick = vi.fn();
    openColorPicker({ anchor: opener(), value: "#2f8f83", onPick });
    press(hex(), "Escape");
    expect(onPick).not.toHaveBeenCalled();
    expect(popover()).toBeNull();
  });

  it("keeps the color and closes on Enter, but not on a hex that isn't one yet", () => {
    const onPick = vi.fn();
    openColorPicker({ anchor: opener(), value: "#2f8f83", onPick });
    type(hex(), "#12");
    press(hex(), "Enter");
    expect(popover()).not.toBeNull();
    type(hex(), "#abc");
    press(hex(), "Enter");
    expect(onPick).toHaveBeenLastCalledWith("#aabbcc");
    expect(popover()).toBeNull();
  });

  it("previews typed channels, picks on blur and closes on Enter after switching to RGB", () => {
    const onPick = vi.fn();
    const onPreview = vi.fn();
    openColorPicker({ anchor: opener(), value: "#ff0000", onPick, onPreview });
    selectModel("HSB");
    const hue = channel("Hue");
    hue.focus();
    type(hue, "240");
    expect([hue.value, channel("Hue", "range").value, hex().value]).toEqual(["240", "240", "#0000ff"]);
    expect(onPreview).toHaveBeenCalledExactlyOnceWith("#0000ff");
    expect(onPick).not.toHaveBeenCalled();
    hue.blur();
    expect(onPick).toHaveBeenCalledExactlyOnceWith("#0000ff");
    selectModel("RGB");
    expect(fields()).toEqual([
      ["Red", "0"],
      ["Green", "0"],
      ["Blue", "255"],
    ]);
    const green = channel("Green");
    green.focus();
    type(green, "255");
    press(green, "Enter");
    expect(onPick.mock.calls).toEqual([["#0000ff"], ["#00ffff"]]);
    expect(popover()).toBeNull();
  });

  it("ends a typed channel preview and closes on Escape without picking on blur", () => {
    const onPick = vi.fn();
    const onPreviewEnd = vi.fn();
    openColorPicker({ anchor: opener(), value: "#2f8f83", onPick, onPreview: () => {}, onPreviewEnd });
    selectModel("RGB");
    const green = channel("Green");
    green.focus();
    type(green, "255");
    expect(hex().value).toBe("#2fff83");
    press(green, "Escape");
    green.dispatchEvent(new Event("blur"));
    expect(onPreviewEnd).toHaveBeenCalledOnce();
    expect(onPick).not.toHaveBeenCalled();
    expect(popover()).toBeNull();
  });

  it("tracks the hex color in HSL, discards a canceled drag and picks once on release", () => {
    const onPick = vi.fn();
    const onPreview = vi.fn();
    const onPreviewEnd = vi.fn();
    openColorPicker({ anchor: opener(), value: "#ff0000", onPick, onPreview, onPreviewEnd });
    selectModel("HSL");
    const lightness = channel("Lightness", "range");
    expect([lightness.min, lightness.max, lightness.value]).toEqual(["0", "100", "50"]);
    type(lightness, "0");
    expect(hex().value).toBe("#000000");
    expect(channel("Lightness").value).toBe("0%");
    lightness.dispatchEvent(new PointerEvent("pointercancel"));
    expect([hex().value, lightness.value, channel("Saturation").value]).toEqual(["#ff0000", "50", "100%"]);
    expect(onPreviewEnd).toHaveBeenCalledOnce();
    type(lightness, "100");
    type(lightness, "75");
    expect(onPreview.mock.calls).toEqual([["#000000"], ["#ffffff"], ["#ff8080"]]);
    expect(onPick).not.toHaveBeenCalled();
    leave(lightness);
    expect(onPick).toHaveBeenCalledExactlyOnceWith("#ff8080");
    expect(popover()).not.toBeNull();
    type(hex(), "#00ff00");
    expect([channel("Hue", "range").value, lightness.value]).toEqual(["120", "50"]);
  });

  it("restores the exact color when a drag returns to its rounded starting value", () => {
    const onPick = vi.fn();
    openColorPicker({ anchor: opener(), value: "#fe0000", onPick });
    selectModel("HSB");
    const brightness = channel("Brightness", "range");
    expect(brightness.value).toBe("100");
    type(brightness, "75");
    type(brightness, "100");
    expect(hex().value).toBe("#fe0000");
    leave(brightness);
    expect(onPick).not.toHaveBeenCalled();
  });

  it("previews each change as it is made, picks it once settled, and ends a preview no pick replaced", () => {
    const onPick = vi.fn();
    const onPreview = vi.fn();
    const onPreviewEnd = vi.fn();
    openColorPicker({ anchor: opener(), value: "#2f8f83", onPick, onPreview, onPreviewEnd });
    expect(onPreview).not.toHaveBeenCalled();
    type(hex(), "#12");
    type(hex(), "#123456");
    expect(onPreview.mock.calls).toEqual([["#123456"]]);
    expect(onPick).not.toHaveBeenCalled();
    leave(hex());
    expect(onPick.mock.calls).toEqual([["#123456"]]);
    type(hex(), "#abcdef");
    press(hex(), "Escape");
    expect(onPick).toHaveBeenLastCalledWith("#2f8f83");
    expect(onPreviewEnd).not.toHaveBeenCalled();
  });

  it("previews a field label's drag at each move and picks it on release", () => {
    const onPick = vi.fn();
    const onPreview = vi.fn();
    openColorPicker({ anchor: opener(), value: "#ff0000", onPick, onPreview });
    selectModel("HSB");
    const hue = document.querySelector<HTMLElement>(".color-picker .field-mark") as HTMLElement;
    const pointer = (type: string, clientX: number) =>
      hue.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true, cancelable: true, button: 0, clientX }));
    pointer("pointerdown", 100);
    pointer("pointermove", 340);
    pointer("pointermove", 580);
    expect(onPreview.mock.calls).toEqual([["#00ff00"], ["#0000ff"]]);
    expect(onPick).not.toHaveBeenCalled();
    pointer("pointerup", 580);
    expect(onPick.mock.calls).toEqual([["#0000ff"]]);
  });

  it("ends a preview left unpicked as it closes, or settled back on the color the target holds", () => {
    const onPick = vi.fn();
    const onPreviewEnd = vi.fn();
    openColorPicker({ anchor: opener(), value: "#2f8f83", onPick, onPreview: () => {}, onPreviewEnd });
    type(hex(), "#123456");
    leave(hex());
    type(hex(), "#2f8f83");
    type(hex(), "#123456");
    leave(hex());
    expect(onPreviewEnd).toHaveBeenCalledTimes(1);
    type(hex(), "#654321");
    press(hex(), "Escape");
    expect(onPick).toHaveBeenLastCalledWith("#2f8f83");
    openColorPicker({ anchor: opener(), value: "#2f8f83", onPick, onPreview: () => {}, onPreviewEnd });
    const field = hex();
    type(field, "#123456");
    press(field, "Escape");
    leave(field);
    expect(onPick).toHaveBeenCalledTimes(2);
    expect(onPreviewEnd).toHaveBeenCalledTimes(2);
    expect(popover()).toBeNull();
  });

  it("tells its opener each way it closes, after the pick or the preview it ends", () => {
    const heard: string[] = [];
    const options = {
      anchor: opener(),
      value: "#2f8f83",
      onPick: (value: string) => heard.push(`pick ${value}`),
      onPreview: () => {},
      onPreviewEnd: () => heard.push("preview end"),
      onClose: () => heard.push("close"),
    };
    openColorPicker(options);
    document.querySelector<HTMLButtonElement>('.color-picker-swatch[aria-label="Red"]')?.click();
    expect(heard).toEqual([`pick ${LOGO_COLORS.red}`, "close"]);
    heard.length = 0;
    openColorPicker(options);
    type(hex(), "#123456");
    press(hex(), "Escape");
    expect(heard).toEqual(["preview end", "close"]);
  });

  it("goes back to the color it opened with from Before, none included", () => {
    const onPick = vi.fn();
    openColorPicker({ anchor: opener(), value: "", onPick });
    document.querySelector<HTMLButtonElement>(".color-picker-custom-toggle")?.click();
    type(hex(), "#123456");
    leave(hex());
    document.querySelector<HTMLButtonElement>(".color-picker-before")?.click();
    expect(onPick).toHaveBeenLastCalledWith("");
  });
});
