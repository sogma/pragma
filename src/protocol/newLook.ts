// The settings an adjustment starts with, on a canvas layer and on a Flow's
// node alike.
import type { AdjustmentLayerLook, AdjustmentLook } from "./canvasFile.ts";
import { DEFAULT_FILM } from "./canvasFilm.ts";
import { DEFAULT_GRADING } from "./colorGrading.ts";
import type { Vignette } from "./vignette.ts";

export const SOLID_COLOR = "#000000";
export const VIGNETTE: Vignette = { color: "#000000", amount: 50, size: 75, softness: 50 };

export function newLook(kind: AdjustmentLayerLook["filter"]): AdjustmentLayerLook;
export function newLook(kind: AdjustmentLook["filter"]): AdjustmentLook;
export function newLook(kind: AdjustmentLook["filter"]): AdjustmentLook {
  switch (kind) {
    case "solid-color":
      return { filter: kind, color: SOLID_COLOR };
    case "levels":
      return { filter: kind, levels: {} };
    case "curves":
      return { filter: kind, curves: {} };
    case "channel-mixer":
      return { filter: kind, mixer: {} };
    case "color-grading":
      return { filter: kind, grading: DEFAULT_GRADING };
    case "lut":
      return { filter: kind, lut: "" };
    case "vignette":
      return { filter: kind, vignette: VIGNETTE };
    case "film":
      return { filter: kind, film: DEFAULT_FILM };
    case "brightness-contrast":
      return { filter: kind, brightness: 100, contrast: 100 };
    case "hue-saturation":
      return { filter: kind, hue: 0, saturation: 0, lightness: 0 };
    default:
      return { filter: kind, amount: 100 };
  }
}
