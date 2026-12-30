// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LEVELS, type Levels } from "../../../src/protocol/levels.ts";
import { createLevelsEditor } from "../../../web/lib/canvasLevels.ts";
import { must } from "../../../web/lib/dom.ts";

afterEach(() => {
  document.body.replaceChildren();
});

function setup(levels: Levels = {}, editable = true) {
  const edits = { preview: vi.fn(), change: vi.fn(), cancel: vi.fn() };
  const editor = createLevelsEditor(edits);
  document.body.append(editor.element);
  editor.show(levels, editable);
  const tracks = editor.element.querySelectorAll<HTMLElement>(".canvas-levels-track");
  for (const track of tracks) track.getBoundingClientRect = () => new DOMRect(20, 30, 255, 25);
  const input = (name: string) => must<HTMLInputElement>(`input[aria-label="${name}"]`);
  const slider = (name: string) => must<HTMLButtonElement>(`[role="slider"][aria-label="${name}"]`);
  const channel = (label: string) => {
    const button = [...editor.element.querySelectorAll("button")].find((each) => each.textContent === label);
    if (!button) throw new Error(`No ${label} button`);
    return button;
  };
  const pointer = (type: string, x: number, target: HTMLElement = tracks[0]) =>
    target.dispatchEvent(
      new PointerEvent(type, { pointerId: 1, button: 0, clientX: x + 20, bubbles: true, cancelable: true }),
    );
  return { edits, editor, tracks, input, slider, channel, pointer };
}

function key(target: HTMLElement, key: string, shiftKey = false) {
  return target.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
}

function type(field: HTMLInputElement, value: string) {
  field.focus();
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("Levels editor", () => {
  it("keeps the gray point relative to both input points and commits a drag once", () => {
    const rgb = { ...DEFAULT_LEVELS, black: 20, white: 220 };
    const { edits, input, slider, pointer } = setup({ rgb });
    const gamma = slider("Gamma");
    pointer("pointerdown", 122, gamma);
    pointer("pointermove", 102);
    pointer("pointermove", 72);
    expect(document.activeElement).toBe(gamma);
    expect(input("Gamma").value).toBe("2");
    expect(edits.preview).toHaveBeenLastCalledWith({ rgb: { ...rgb, gamma: 2 } });
    expect(edits.change).not.toHaveBeenCalled();
    pointer("pointerup", 72);
    expect(edits.change).toHaveBeenCalledExactlyOnceWith({ rgb: { ...rgb, gamma: 2 } });
    expect(gamma.getAttribute("aria-valuenow")).toBe("2");
    pointer("pointerdown", 72, gamma);
    pointer("pointerup", 72);
    expect(edits.change).toHaveBeenCalledTimes(1);
  });

  it("previews the field track on the histogram and scrubs from a tone mark by relative steps", () => {
    const { edits, input, slider, pointer } = setup();
    const gamma = input("Gamma field");
    expect(gamma.type).toBe("range");
    type(gamma, "1.75");
    expect(input("Gamma").value).toBe("1.75");
    expect(slider("Gamma").getAttribute("aria-valuenow")).toBe("1.75");
    expect(edits.change).not.toHaveBeenCalled();
    gamma.dispatchEvent(new Event("change"));
    const rgb = { ...DEFAULT_LEVELS, gamma: 1.75 };
    expect(edits.change).toHaveBeenCalledExactlyOnceWith({ rgb });
    const mark = must<HTMLElement>('.number-box[data-level="black"] .field-mark');
    pointer("pointerdown", 15, mark);
    pointer("pointermove", 25, mark);
    expect(input("Input black field").value).toBe("5");
    pointer("pointerup", 25, mark);
    expect(edits.change).toHaveBeenLastCalledWith({ rgb: { ...rgb, black: 5 } });
  });

  it("clips inputs a byte apart, keeps gamma, and allows reversed output levels", () => {
    const rgb = { ...DEFAULT_LEVELS, black: 10, gamma: 0.75, white: 140 };
    const { edits, input, slider, tracks, pointer } = setup({ rgb });
    type(input("Input black"), "201");
    key(input("Input black"), "Enter");
    expect(input("Input black").value).toBe("139");
    expect(input("Input black field").max).toBe("139");
    expect(input("Input white field").min).toBe("140");
    expect(slider("Input white").getAttribute("aria-valuemin")).toBe("140");
    key(slider("Input white"), "Home");
    expect(edits.change).toHaveBeenCalledExactlyOnceWith({ rgb: { ...rgb, black: 139 } });
    pointer("pointerdown", 255, slider("Output white"));
    pointer("pointermove", 35, tracks[1]);
    pointer("pointerup", -30, tracks[1]);
    key(slider("Output black"), "End");
    expect(edits.change).toHaveBeenLastCalledWith({ rgb: { ...rgb, black: 139, outWhite: 0, outBlack: 255 } });
  });

  it("moves the nearest handle on a track press and supports arrows and Shift on each channel", () => {
    const { edits, channel, input, slider, pointer } = setup();
    pointer("pointerdown", 32);
    pointer("pointerup", 32);
    const rgb = { ...DEFAULT_LEVELS, black: 32 };
    expect(edits.change).toHaveBeenCalledExactlyOnceWith({ rgb });
    channel("B").click();
    expect(input("Input black").value).toBe("0");
    expect(key(slider("Gamma"), "ArrowLeft", true)).toBe(false);
    key(slider("Input white"), "ArrowDown");
    expect(edits.change).toHaveBeenLastCalledWith({ rgb, b: { ...DEFAULT_LEVELS, gamma: 1.1, white: 254 } });
    expect(channel("B").classList.contains("edited")).toBe(true);
    key(slider("Gamma"), "ArrowRight", true);
    key(slider("Input white"), "ArrowUp");
    expect(edits.change).toHaveBeenLastCalledWith({ rgb });
    expect(channel("B").classList.contains("edited")).toBe(false);
  });

  it("restores the preview on Escape, capture loss, a channel switch or disposal", () => {
    const { editor, edits, pointer, slider, channel } = setup();
    const black = slider("Input black");
    for (const stop of [
      () => key(black, "Escape"),
      () => pointer("lostpointercapture", 50),
      () => pointer("pointercancel", 50),
      () => channel("G").click(),
      () => editor.dispose(),
    ]) {
      pointer("pointerdown", 0, black);
      pointer("pointermove", 50);
      stop();
      pointer("pointerup", 50);
      expect(black.getAttribute("aria-valuenow")).toBe("0");
    }
    expect(edits.change).not.toHaveBeenCalled();
    expect(edits.cancel).toHaveBeenCalledTimes(5);
  });

  it("keeps pending numbers through redraws and discards them or a drag when undo replaces the settings", () => {
    const initial = { rgb: { ...DEFAULT_LEVELS, gamma: 2 } };
    const { editor, edits, input, pointer } = setup(initial);
    const gamma = input("Gamma");
    type(gamma, "1.45");
    editor.show(initial, true);
    expect(input("Gamma").value).toBe("1.45");
    editor.show({}, true);
    gamma.dispatchEvent(new Event("blur"));
    expect(input("Gamma").value).toBe("1");
    const black = input("Input black");
    key(black, "ArrowUp", true);
    editor.show(initial, true);
    black.dispatchEvent(new Event("blur"));
    pointer("pointerdown", 43);
    editor.show({}, true);
    pointer("pointerup", 43);
    expect(edits.change).not.toHaveBeenCalled();
    expect(edits.cancel).toHaveBeenCalledTimes(2);
  });

  it("allows channel inspection but no changes in a read-only canvas", () => {
    const { input, slider, channel, edits, pointer } = setup({ g: { ...DEFAULT_LEVELS, gamma: 2 } }, false);
    channel("G").click();
    expect(input("Gamma").value).toBe("2");
    expect(input("Gamma").disabled).toBe(true);
    expect(input("Gamma field").disabled).toBe(true);
    expect(slider("Gamma").disabled).toBe(true);
    key(slider("Gamma"), "ArrowLeft");
    pointer("pointerdown", 50);
    pointer("pointerup", 50);
    must<HTMLButtonElement>('[aria-label="Reset all channels"]').click();
    expect(edits.preview).not.toHaveBeenCalled();
    expect(edits.change).not.toHaveBeenCalled();
  });

  it("weights the input histogram by opacity, applying color channels before the master", () => {
    const { editor, channel } = setup({
      r: { ...DEFAULT_LEVELS, outBlack: 255, outWhite: 0 },
      rgb: { ...DEFAULT_LEVELS, outWhite: 16 },
    });
    const bars = must<SVGPathElement>(".canvas-levels-group path");
    const peaks = () =>
      [...(bars.getAttribute("d") ?? "").matchAll(/V(\d+)h1/g)].flatMap(([, y], byte) =>
        Number(y) === 100 ? [] : [byte],
      );
    editor.sample(new Uint8ClampedArray([10, 30, 90, 255, 120, 37, 42, 64, 0, 0, 0, 0]));
    expect(peaks()).toEqual([30, 37, 42, 90, 135, 245]);
    channel("R").click();
    expect(peaks()).toEqual([10, 120]);
    expect(bars.getAttribute("d")).toContain("V49h1");
    editor.sample(new Uint8ClampedArray());
    expect(peaks()).toEqual([]);
  });
});
