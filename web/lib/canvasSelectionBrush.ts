import type { Setting } from "../services/settings.ts";
import { createBrushControls } from "./canvasBrush.ts";
import { createSegmented } from "./segmented.ts";
import { SELECTION_BRUSH_DEFAULTS, type SelectionBrushSettings } from "./selectionBrushSettings.ts";

export function createSelectionBrushPanel(
  setting: Setting<SelectionBrushSettings>,
  preview?: (settings: SelectionBrushSettings | undefined) => void,
) {
  const mode = createSegmented<SelectionBrushSettings["mode"]>(
    "Selection mode",
    [
      { value: "add", label: "Add", className: "canvas-selection-add" },
      { value: "subtract", label: "Subtract", className: "canvas-selection-subtract" },
    ],
    (mode) => setting.set({ ...setting.get(), mode }),
  );
  mode.setCompact(true);

  let tried: SelectionBrushSettings | undefined;
  function attempt(value?: SelectionBrushSettings): void {
    tried = value;
    controls.drawStroke();
    preview?.(value);
  }

  const controls = createBrushControls(
    mode.element,
    () => tried ?? setting.get(),
    (name) => ({
      ...(name === "opacity" && { label: "Overlay opacity" }),
      reset: SELECTION_BRUSH_DEFAULTS[name],
      preview: (value) => attempt({ ...setting.get(), [name]: value }),
      change(value) {
        if (value === undefined) attempt();
        else setting.set({ ...setting.get(), [name]: value });
      },
      cancel: () => attempt(),
    }),
  );
  controls.element.classList.add("canvas-selection-brush");
  const off = setting.subscribe((value) => {
    tried = undefined;
    mode.select(value.mode);
    controls.element.classList.toggle("is-subtracting", value.mode === "subtract");
    controls.show();
    preview?.(undefined);
  });
  return {
    element: controls.element,
    showMode(active: SelectionBrushSettings["mode"]) {
      const subtract = active === "subtract";
      if (controls.element.classList.contains("is-subtracting") === subtract) return;
      controls.element.classList.toggle("is-subtracting", subtract);
      controls.drawStroke();
    },
    dispose() {
      off();
      controls.dispose();
    },
  };
}
