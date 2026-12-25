import type { Setting } from "../services/settings.ts";
import { BRUSH_LIMITS } from "./brushSettings.ts";
import { createBrushBox } from "./canvasBrush.ts";
import { el } from "./dom.ts";
import { createSegmented } from "./segmented.ts";
import { SELECTION_BRUSH_DEFAULTS, type SelectionBrushSettings } from "./selectionBrushSettings.ts";
import { createSliderRow } from "./sliderRow.ts";

export function createSelectionBrushPanel(
  setting: Setting<SelectionBrushSettings>,
  preview?: (settings: SelectionBrushSettings | undefined) => void,
) {
  const element = el("div", "canvas-brush canvas-selection-brush");
  const actions = (name: "size" | "opacity") => ({
    preview: (value: number) => preview?.({ ...setting.get(), [name]: value }),
    change(value: number | undefined) {
      if (value === undefined) preview?.(undefined);
      else setting.set({ ...setting.get(), [name]: value });
    },
    cancel: () => preview?.(undefined),
  });
  const size = createBrushBox("size", actions("size"));
  const mode = createSegmented<SelectionBrushSettings["mode"]>(
    "Selection mode",
    [
      { value: "add", label: "Add", className: "" },
      { value: "subtract", label: "Subtract", className: "" },
    ],
    (mode) => setting.set({ ...setting.get(), mode }),
  );
  const row = el("div", "canvas-brush-numbers");
  row.append(size.element, mode.element);
  const opacity = createSliderRow({
    label: "Overlay opacity",
    ...BRUSH_LIMITS.opacity,
    reset: SELECTION_BRUSH_DEFAULTS.opacity,
    ...actions("opacity"),
  });
  element.append(row, opacity.element);
  const dispose = setting.subscribe((value) => {
    size.show(value.size);
    mode.select(value.mode);
    opacity.show(value.opacity);
    preview?.(undefined);
  });
  return { element, dispose };
}
