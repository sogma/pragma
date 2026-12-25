import { BRUSH_LIMITS } from "./brushSettings.ts";

export interface SelectionBrushSettings {
  size: number;
  mode: "add" | "subtract";
  /** How much of the overlay shows, in percent. The selection keeps full coverage. */
  opacity: number;
}

export const SELECTION_BRUSH_DEFAULTS: SelectionBrushSettings = { size: 40, mode: "add", opacity: 45 };

export function readSelectionBrush(stored: string | null): SelectionBrushSettings {
  const value = { ...SELECTION_BRUSH_DEFAULTS };
  let held: Partial<Record<string, unknown>>;
  try {
    held = JSON.parse(stored ?? "{}") ?? {};
  } catch {
    return value;
  }
  if (held.mode === "add" || held.mode === "subtract") value.mode = held.mode;
  for (const name of ["size", "opacity"] as const) {
    const { min, max } = BRUSH_LIMITS[name];
    const number = held[name];
    if (typeof number === "number" && number >= min && number <= max) value[name] = Math.round(number);
  }
  return value;
}
