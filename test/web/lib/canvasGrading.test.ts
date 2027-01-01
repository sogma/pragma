// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ColorGrading, DEFAULT_GRADING, DEFAULT_WHEEL } from "../../../src/protocol/colorGrading.ts";
import { createGradingFields } from "../../../web/lib/canvasGrading.ts";
import { createCommands } from "../../../web/services/commands.ts";
import { createKeybindings } from "../../../web/services/keybindings.ts";
import { createMenus } from "../../../web/services/menus.ts";
import { createContextMenu } from "../../../web/view/contextMenu.ts";

afterEach(() => {
  document.body.replaceChildren();
});

function setup(initial = DEFAULT_GRADING) {
  const commands = createCommands();
  const contextMenu = createContextMenu({
    commands,
    menus: createMenus(commands),
    keybindings: createKeybindings(commands, { mac: false }),
    context: () => ({ tab: { kind: "empty" }, pane: undefined }),
  });
  const preview = vi.fn();
  const cancel = vi.fn();
  const presets = [{ name: "Snow", grading: { ...DEFAULT_GRADING, temperature: -18 } }];
  const save = vi.fn(async (grading: ColorGrading) => {
    await Promise.resolve();
    presets.push({ name: "Mine", grading });
  });
  let stored = initial;
  const change = vi.fn((next: ColorGrading) => {
    stored = next;
    fields.show(next, true);
  });
  const fields = createGradingFields({
    contextMenu,
    preview,
    change,
    cancel,
    gradingPresets: { list: () => presets, save },
  });
  const { element } = fields;
  document.body.append(element);
  fields.show(initial, true);
  const button = (label: string) =>
    element.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) as HTMLButtonElement;
  const slider = (label: string) =>
    element.querySelector<HTMLInputElement>(`input[type="range"][aria-label="${label}"]`) as HTMLInputElement;
  const wheel = (label: string) => {
    const target = button(`${label} color wheel`);
    target.getBoundingClientRect = () => new DOMRect(0, 0, 140, 140);
    return target;
  };
  const item = (label: string) => {
    const found = [...document.querySelectorAll<HTMLButtonElement>(".context-menu button")].find(
      (b) => b.textContent === label,
    );
    if (!found) throw Error(`Missing preset ${label}`);
    return found;
  };
  return { fields, button, slider, wheel, item, contextMenu, preview, cancel, change, save, saved: () => stored };
}

function point(target: HTMLElement, type: string, clientX = 70, clientY = 70, options: PointerEventInit = {}) {
  target.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX, clientY, ...options }));
}

describe("Color grading", () => {
  it("folds Color & tone without changing the grade and keeps its reset available", () => {
    const { fields, button, slider, change, saved } = setup({ ...DEFAULT_GRADING, balance: 20, temperature: 32 });
    const toggle = fields.element.querySelector<HTMLButtonElement>(".canvas-section-toggle");
    if (!toggle) throw new Error("Missing Color & tone toggle");
    expect(toggle.textContent).toBe("Color & tone");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    toggle.click();
    expect(slider("Temperature").closest("[hidden]")).not.toBeNull();
    expect(slider("Balance").closest("[hidden]")).toBeNull();
    expect(change).not.toHaveBeenCalled();
    expect(saved().temperature).toBe(32);
    const reset = button("Reset color & tone");
    expect(reset.closest("[hidden]")).toBeNull();
    reset.click();
    expect(saved()).toEqual({ ...DEFAULT_GRADING, balance: 20 });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    expect(slider("Temperature").closest("[hidden]")).toBeNull();
    expect(slider("Temperature").value).toBe("0");
  });

  it("moves relative to the press at four pixels per percent, previewing the selected wheel until release", () => {
    const { wheel, slider, change, preview, saved } = setup();
    const target = wheel("Shadows");
    point(target, "pointerdown", 50, 55);
    point(target, "pointermove", 53, 55);
    expect(preview).not.toHaveBeenCalled();
    point(target, "pointermove", 54, 55);
    expect(slider("Tint strength").value).toBe("1");
    point(target, "pointermove", 55, 55);
    expect(preview).toHaveBeenCalledOnce();
    point(target, "pointermove", 90, 55);
    expect(slider("Hue").value).toBe("240");
    expect(slider("Tint strength").value).toBe("10");
    const grade = { ...DEFAULT_GRADING, shadows: { ...DEFAULT_WHEEL, hue: 240, strength: 10 } };
    expect(preview).toHaveBeenLastCalledWith(grade);
    expect(change).not.toHaveBeenCalled();
    point(target, "pointerup", 90, 55);
    expect(change).toHaveBeenCalledOnce();
    expect(saved()).toEqual(grade);
  });

  it("changes hue at the rim and luminance along the outer arc independently of saturation", () => {
    const global = { ...DEFAULT_WHEEL, strength: 45, saturation: 70 };
    const { wheel, saved } = setup({ ...DEFAULT_GRADING, global });
    const target = wheel("Global");
    point(target, "pointerdown", 70, 13);
    point(target, "pointerup", 70, 13);
    expect(saved().global).toEqual({ ...global, hue: 330 });
    point(target, "pointerdown", 137, 70);
    point(target, "pointermove", 110, 15);
    point(target, "pointerup", 110, 15);
    expect(saved().global).toEqual({ ...global, hue: 330, luminance: 100 });
    target.dispatchEvent(new MouseEvent("dblclick", { clientX: 137, clientY: 70 }));
    expect(saved().global).toEqual({ ...global, hue: 330 });
  });

  it("restores the selected wheel after a canceled drag and stops dragging when locked", () => {
    const { wheel, slider, cancel, fields, change } = setup();
    const target = wheel("Highlights");
    point(target, "pointerdown");
    point(target, "pointermove", 70, 30);
    expect(slider("Tint strength").value).toBe("10");
    point(target, "pointercancel");
    expect(slider("Tint strength").value).toBe("0");
    expect(cancel).toHaveBeenCalledOnce();
    point(target, "pointerdown");
    point(target, "pointermove", 70, 50);
    fields.show(DEFAULT_GRADING, false);
    point(target, "pointerup");
    expect(slider("Tint strength").disabled).toBe(true);
    expect(change).not.toHaveBeenCalled();
    expect(document.documentElement.classList.contains("dragging-grading-wheel")).toBe(false);
  });

  it("releases the hidden cursor and preview if a drag loses its wheel", () => {
    const { wheel, cancel, fields, change } = setup();
    const target = wheel("Midtones");
    point(target, "pointerdown");
    point(target, "pointermove", 90, 70);
    fields.element.remove();
    document.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 1 }));
    expect(document.documentElement.classList.contains("dragging-grading-wheel")).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
    expect(change).not.toHaveBeenCalled();
  });

  it("edits the active wheel with keys and sliders, then resets each group in isolation", () => {
    const { wheel, slider, button, saved, change } = setup({ ...DEFAULT_GRADING, balance: -20, pivot: 0.35 });
    const target = wheel("Highlights");
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", shiftKey: true }));
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true }));
    const saturation = slider("Saturation");
    saturation.value = "125";
    saturation.dispatchEvent(new Event("input"));
    saturation.dispatchEvent(new Event("change"));
    expect(saved().highlights).toEqual({ hue: 60, strength: 10, saturation: 125, luminance: 1 });
    expect(change).toHaveBeenCalledTimes(3);
    button("Reset tonal ranges").click();
    expect(saved().balance).toBe(0);
    expect(saved().pivot).toBe(0.35);
    expect(saved().highlights.strength).toBe(10);
    button("Reset highlights").click();
    expect(saved()).toEqual({ ...DEFAULT_GRADING, pivot: 0.35 });
    button("Reset color & tone").click();
    expect(saved()).toEqual(DEFAULT_GRADING);
  });

  it("holds a range preview by mouse or keyboard without changing selection or writing a mask", () => {
    const { button, wheel, preview, cancel, change, fields } = setup();
    const dot = button("Preview shadows");
    point(dot, "pointerdown");
    expect(preview).toHaveBeenLastCalledWith({ ...DEFAULT_GRADING, preview: "shadows" });
    expect(dot.ariaPressed).toBe("true");
    point(dot, "pointerup");
    expect(dot.ariaPressed).toBe("false");
    expect(wheel("Midtones").ariaPressed).toBe("true");
    dot.dispatchEvent(new KeyboardEvent("keydown", { key: " " }));
    dot.dispatchEvent(new KeyboardEvent("keyup", { key: " " }));
    expect(preview).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledTimes(2);
    point(dot, "pointerdown");
    fields.dispose();
    expect(cancel).toHaveBeenCalledTimes(3);
    expect(change).not.toHaveBeenCalled();
  });

  it("restores a preset preview on close and saves only the applied grading", () => {
    const { button, slider, item, contextMenu, change, saved, save } = setup();
    const picker = button("Color grading preset: Neutral");
    picker.click();
    item("Teal & gold").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(slider("Hue").value).toBe("21");
    contextMenu.close();
    expect(slider("Hue").value).toBe("0");
    expect(change).not.toHaveBeenCalled();
    picker.click();
    item("Snow").click();
    expect(saved()).toEqual({ ...DEFAULT_GRADING, temperature: -18 });
    picker.click();
    item("Save preset…").click();
    expect(save).toHaveBeenCalledWith(saved());
    button("Reset color grading").click();
    expect(saved()).toEqual(DEFAULT_GRADING);
  });

  it("distinguishes named presets with identical settings without writing the layer", async () => {
    const { button, item, save, change } = setup({ ...DEFAULT_GRADING, temperature: -18 });
    const picker = button("Color grading preset: Snow");
    picker.click();
    item("Save preset…").click();
    await save.mock.results[0].value;
    expect(picker.textContent).toBe("Mine");
    picker.click();
    item("Snow").click();
    expect(picker.textContent).toBe("Snow");
    expect(change).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "renames a custom grading on save only while its picker is alive (disposed %s)",
    async (dispose) => {
      const { button, item, save, fields, change } = setup({ ...DEFAULT_GRADING, temperature: 10 });
      const picker = button("Color grading preset: Custom");
      picker.click();
      item("Save preset…").click();
      if (dispose) fields.dispose();
      await save.mock.results[0].value;
      expect(picker.textContent).toBe(dispose ? "Custom" : "Mine");
      expect(change).not.toHaveBeenCalled();
    },
  );
});
