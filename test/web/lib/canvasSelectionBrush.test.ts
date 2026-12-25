// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createSelectionBrushPanel } from "../../../web/lib/canvasSelectionBrush.ts";
import { CANVAS_TOOLS } from "../../../web/lib/canvasTools.ts";
import { must } from "../../../web/lib/dom.ts";
import { readSelectionBrush, SELECTION_BRUSH_DEFAULTS } from "../../../web/lib/selectionBrushSettings.ts";
import { memorySetting } from "../support/editorLayout.ts";

describe("the Selection brush", () => {
  it("has its own tool, available even on a canvas that can't add layers", () => {
    const tool = CANVAS_TOOLS.find((entry) => entry.tool === "selectionBrush");
    expect(tool).toMatchObject({ command: "canvas.selectionBrushTool", key: "Q" });
    expect(tool?.shapes).toHaveLength(1);
    expect(tool?.adds).toBeFalsy();
  });

  it("keeps valid settings independently and never hides the overlay", () => {
    const kept = { size: 1000, opacity: 1, mode: "subtract" };
    expect(readSelectionBrush(JSON.stringify(kept))).toEqual(kept);
    expect(readSelectionBrush(null)).toEqual(SELECTION_BRUSH_DEFAULTS);
    expect(readSelectionBrush("{")).toEqual(SELECTION_BRUSH_DEFAULTS);
    expect(readSelectionBrush('{"mode":"paint","size":1.8,"opacity":0}')).toEqual({
      ...SELECTION_BRUSH_DEFAULTS,
      size: 2,
    });
    expect(readSelectionBrush('{"mode":"subtract","size":1001,"opacity":"50"}')).toEqual({
      ...SELECTION_BRUSH_DEFAULTS,
      mode: "subtract",
    });
  });

  it("previews size in the chosen mode, drops it on Escape or invalid input and keeps it on release", () => {
    const setting = memorySetting(SELECTION_BRUSH_DEFAULTS);
    const preview = vi.fn();
    const panel = createSelectionBrushPanel(setting, preview);
    const size = must<HTMLInputElement>('input[aria-label="Size"]', panel.element);
    const mode = must('[aria-label="Selection mode"]', panel.element);
    const [add, subtract] = mode.querySelectorAll("button");
    expect(add.getAttribute("aria-pressed")).toBe("true");
    subtract.click();
    expect(subtract.getAttribute("aria-pressed")).toBe("true");
    const kept = { size: 40, mode: "subtract", opacity: 45 };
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
    panel.element.remove();
    expect(setting.get()).toEqual({ ...kept, size: 49 });
    expect(preview).toHaveBeenLastCalledWith(undefined);
    panel.dispose();
  });

  it("previews overlay opacity, applies it once, and follows changes from other panes until disposal", () => {
    const setting = memorySetting(SELECTION_BRUSH_DEFAULTS);
    const preview = vi.fn();
    const panel = createSelectionBrushPanel(setting, preview);
    const opacity = must<HTMLInputElement>('input[type="range"][aria-label="Overlay opacity"]', panel.element);
    opacity.value = "75";
    opacity.dispatchEvent(new Event("input"));
    expect(preview).toHaveBeenLastCalledWith({ ...SELECTION_BRUSH_DEFAULTS, opacity: 75 });
    expect(setting.get().opacity).toBe(45);
    opacity.dispatchEvent(new Event("change"));
    expect(setting.get().opacity).toBe(75);
    expect(preview).toHaveBeenLastCalledWith(undefined);
    opacity.dispatchEvent(new MouseEvent("dblclick"));
    expect(setting.get()).toEqual(SELECTION_BRUSH_DEFAULTS);
    setting.set({ ...SELECTION_BRUSH_DEFAULTS, opacity: 10 });
    expect(opacity.value).toBe("10");
    panel.dispose();
    setting.set(SELECTION_BRUSH_DEFAULTS);
    expect(opacity.value).toBe("10");
  });
});
