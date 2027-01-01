// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createSelectionBrushPanel } from "../../../web/lib/canvasSelectionBrush.ts";
import { CANVAS_TOOLS } from "../../../web/lib/canvasTools.ts";
import { must } from "../../../web/lib/dom.ts";
import { readSelectionBrush, SELECTION_BRUSH_DEFAULTS } from "../../../web/lib/selectionBrushSettings.ts";
import { memorySetting } from "../support/editorLayout.ts";

globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

describe("the Selection brush", () => {
  it("has its own tool, available even on a canvas that can't add layers", () => {
    const tool = CANVAS_TOOLS.find((entry) => entry.tool === "selectionBrush");
    expect(tool).toMatchObject({ command: "canvas.selectionBrushTool", key: "Q" });
    expect(tool?.shapes).toHaveLength(1);
    expect(tool?.adds).toBeFalsy();
  });

  it("keeps valid settings independently and never hides the overlay", () => {
    const kept = { size: 1000, hardness: 0, opacity: 1, mode: "subtract" };
    expect(readSelectionBrush(JSON.stringify(kept))).toEqual(kept);
    expect(readSelectionBrush(null)).toEqual(SELECTION_BRUSH_DEFAULTS);
    expect(readSelectionBrush("{")).toEqual(SELECTION_BRUSH_DEFAULTS);
    expect(readSelectionBrush('{"mode":"paint","size":1.8,"hardness":100.1,"opacity":0}')).toEqual({
      ...SELECTION_BRUSH_DEFAULTS,
      size: 2,
    });
    expect(readSelectionBrush('{"mode":"subtract","size":1001,"hardness":42.7,"opacity":"50"}')).toEqual({
      ...SELECTION_BRUSH_DEFAULTS,
      hardness: 43,
      mode: "subtract",
    });
  });

  it("previews size in the chosen mode, drops it on Escape or invalid input and keeps it on release", () => {
    const setting = memorySetting(SELECTION_BRUSH_DEFAULTS);
    const preview = vi.fn();
    const panel = createSelectionBrushPanel(setting, preview);
    const size = must<HTMLInputElement>('input[type=text][aria-label="Size"]', panel.element);
    const look = must(".canvas-brush-look", panel.element);
    expect(look.querySelector("canvas.canvas-brush-stroke")).not.toBeNull();
    expect(look.querySelector(".canvas-text-swatch")).toBeNull();
    const mode = must('[aria-label="Selection mode"]', look);
    const [add, subtract] = mode.querySelectorAll("button");
    expect([add, subtract].map((button) => button.getAttribute("aria-label"))).toEqual(["Add", "Subtract"]);
    for (const type of ["text", "range"]) {
      const fields = panel.element.querySelectorAll(`.canvas-brush-numbers .number-box.filled input[type=${type}]`);
      expect([...fields].map((field) => field.getAttribute("aria-label"))).toEqual([
        "Size",
        "Hardness",
        "Overlay opacity",
      ]);
    }
    expect(add.getAttribute("aria-pressed")).toBe("true");
    subtract.click();
    expect(add.getAttribute("aria-pressed")).toBe("false");
    expect(subtract.getAttribute("aria-pressed")).toBe("true");
    const kept = { size: 40, mode: "subtract", hardness: 100, opacity: 45 };
    expect(setting.get()).toEqual(kept);
    for (const key of ["Escape", "Enter"]) {
      size.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" }));
      expect(preview).toHaveBeenLastCalledWith({ ...kept, size: 41 });
      if (key === "Enter") {
        size.value = "invalid";
        size.dispatchEvent(new Event("input"));
      }
      size.dispatchEvent(new KeyboardEvent("keydown", { key }));
      expect(preview).toHaveBeenLastCalledWith(undefined);
      expect(size.value).toBe("40 px");
    }
    const mark = must(".field-mark", panel.element);
    document.body.append(panel.element);
    mark.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, clientX: 10 }));
    mark.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 30 }));
    expect(preview).toHaveBeenLastCalledWith({ ...kept, size: 49 });
    expect(setting.get()).toEqual(kept);
    mark.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 }));
    mark.dispatchEvent(new MouseEvent("dblclick"));
    expect(setting.get()).toEqual({ ...kept, size: 49 });
    expect(preview).toHaveBeenLastCalledWith(undefined);
    for (let i = 0; i < 2; i++) {
      mark.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, clientX: 10 }));
      mark.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientX: 10 }));
    }
    mark.dispatchEvent(new MouseEvent("dblclick"));
    expect(setting.get()).toEqual(kept);
    panel.element.remove();
    panel.dispose();
  });

  it("sets the brush size directly on its track and restores the saved size on cancellation", () => {
    const setting = memorySetting(SELECTION_BRUSH_DEFAULTS);
    const preview = vi.fn();
    const panel = createSelectionBrushPanel(setting, preview);
    const track = must<HTMLInputElement>('input[type=range][aria-label="Size"]', panel.element);
    const field = must<HTMLInputElement>('input[type=text][aria-label="Size"]', panel.element);
    expect([track.min, track.max]).toEqual(["1", "1000"]);
    track.value = "610";
    track.dispatchEvent(new Event("input"));
    expect(preview).toHaveBeenLastCalledWith({ ...SELECTION_BRUSH_DEFAULTS, size: 610 });
    expect(field.value).toBe("610 px");
    expect(setting.get()).toEqual(SELECTION_BRUSH_DEFAULTS);
    track.dispatchEvent(new PointerEvent("pointercancel"));
    expect(preview).toHaveBeenLastCalledWith(undefined);
    expect([track.value, field.value]).toEqual(["40", "40 px"]);
    track.value = "1000";
    track.dispatchEvent(new Event("input"));
    track.dispatchEvent(new Event("change"));
    expect(setting.get()).toEqual({ ...SELECTION_BRUSH_DEFAULTS, size: 1000 });
    panel.dispose();
  });

  it.each([
    ["hardness", "Hardness"],
    ["opacity", "Overlay opacity"],
  ] as const)("previews %s until Escape or Enter and follows other panes until disposal", (name, label) => {
    const setting = memorySetting(SELECTION_BRUSH_DEFAULTS);
    const preview = vi.fn();
    const panel = createSelectionBrushPanel(setting, preview);
    const input = must<HTMLInputElement>(`input[type=text][aria-label="${label}"]`, panel.element);
    const initial = SELECTION_BRUSH_DEFAULTS[name];
    const changed = { ...SELECTION_BRUSH_DEFAULTS, [name]: initial - 10 };
    expect(input.value).toBe(`${initial}%`);
    for (const key of ["Escape", "Enter"]) {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true }));
      expect(input.value).toBe(`${changed[name]}%`);
      expect(preview).toHaveBeenLastCalledWith(changed);
      expect(setting.get()[name]).toBe(initial);
      input.dispatchEvent(new KeyboardEvent("keydown", { key }));
      expect(preview).toHaveBeenLastCalledWith(undefined);
      expect(setting.get()).toEqual(key === "Escape" ? SELECTION_BRUSH_DEFAULTS : changed);
      expect(input.value).toBe(`${setting.get()[name]}%`);
    }
    must(`.field-mark[data-tooltip="${label}"]`, panel.element).dispatchEvent(new MouseEvent("dblclick"));
    expect(setting.get()).toEqual(SELECTION_BRUSH_DEFAULTS);
    setting.set({ ...SELECTION_BRUSH_DEFAULTS, [name]: 10 });
    expect(input.value).toBe("10%");
    panel.dispose();
    setting.set(SELECTION_BRUSH_DEFAULTS);
    expect(input.value).toBe("10%");
  });
});
