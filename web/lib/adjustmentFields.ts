// An adjustment's settings: the panel a canvas shows for a layer's and a Flow
// shows on its node's card, so both look and work alike. Whoever shows it
// draws what it previews and keeps what it changes.
import type {
  AdjustmentLook,
  CanvasBrightnessContrastLayer,
  CanvasChannelMixerLayer,
  CanvasColorGradingLayer,
  CanvasCurvesLayer,
  CanvasFilmLayer,
  CanvasFilterLayer,
  CanvasHueSaturationLayer,
  CanvasLevelsLayer,
  CanvasLutLayer,
  CanvasVignetteLayer,
  SolidColorLook,
} from "../../src/protocol/canvasFile.ts";
import { SOLID_COLOR, VIGNETTE } from "../../src/protocol/newLook.ts";
import { plainVignette, type Vignette } from "../../src/protocol/vignette.ts";
import { createCurvesEditor } from "./canvasCurves.ts";
import { createFilmFields } from "./canvasFilmFields.ts";
import { createGradingFields, type GradingPresets } from "./canvasGrading.ts";
import { adjustmentOf, type LookKind, SLIDERS } from "./canvasLayerFields.ts";
import { createLevelsEditor } from "./canvasLevels.ts";
import { createMixerEditor } from "./canvasMixer.ts";
import { createCanvasSwatch } from "./canvasSwatch.ts";
import { el } from "./dom.ts";
import { createNumberBox } from "./numberBox.ts";
import type { PickerMenus } from "./picker.ts";
import { createSliderRow } from "./sliderRow.ts";

/** What an adjustment's settings change in it. */
export type LookChange =
  | Pick<CanvasFilterLayer, "amount">
  | Partial<Pick<CanvasBrightnessContrastLayer, "brightness" | "contrast">>
  | Partial<Pick<CanvasHueSaturationLayer, "hue" | "saturation" | "lightness">>
  | Pick<SolidColorLook, "color">
  | Pick<CanvasFilmLayer, "film">
  | Pick<CanvasVignetteLayer, "vignette">
  | Pick<CanvasLevelsLayer, "levels">
  | Pick<CanvasCurvesLayer, "curves">
  | Pick<CanvasChannelMixerLayer, "mixer">
  | Pick<CanvasColorGradingLayer, "grading">
  | Pick<CanvasLutLayer, "lut">;

export interface AdjustmentFieldsOptions {
  contextMenu: PickerMenus;
  /** Part of the picture at full size, shown among Film's settings. */
  filmDetail?: HTMLElement;
  gradingPresets?: GradingPresets;
  preview(change: LookChange): void;
  change(change: LookChange): void;
  /** A preview ended with nothing kept. */
  cancel(): void;
}

export interface AdjustmentFields {
  element: HTMLElement;
  show(look: AdjustmentLook, editable: boolean): void;
  /** Counts the levels of the picture the adjustment is given, for Levels. */
  sample?(pixels: Uint8ClampedArray): void;
  dispose?(): void;
}

/** A setting beside its label. */
export function canvasField(label: string, control: HTMLElement): HTMLElement {
  const row = el("div", "canvas-field");
  row.append(el("span", "canvas-field-label", label), control);
  return row;
}

/** The settings of every adjustment but a LUT, which is picked from a list. */
export function createAdjustmentFields(
  filter: Exclude<LookKind, "lut">,
  { contextMenu, filmDetail, gradingPresets, preview, change, cancel }: AdjustmentFieldsOptions,
): AdjustmentFields {
  if (filter === "color-grading") {
    const fields = createGradingFields({
      contextMenu,
      gradingPresets,
      preview: (grading) => preview({ grading }),
      change: (grading) => change({ grading }),
      cancel,
    });
    return {
      element: fields.element,
      show(look, editable) {
        if (look.filter === "color-grading") fields.show(look.grading, editable);
      },
      dispose: fields.dispose,
    };
  }
  if (filter === "film") {
    const fields = createFilmFields({
      contextMenu,
      detail: filmDetail,
      preview: (film) => preview({ film }),
      change: (film) => change({ film }),
      cancel,
    });
    return {
      element: fields.element,
      show(look, editable) {
        if (look.filter === "film") fields.show(look.film, editable);
      },
    };
  }
  if (filter === "solid-color") {
    const swatch = createCanvasSwatch({
      label: "Solid color",
      fallback: SOLID_COLOR,
      preview: (color) => preview({ color }),
      change: (color) => change({ color }),
      cancel,
    });
    return {
      element: canvasField("Solid color", swatch.element),
      show(look, editable) {
        if (look.filter === "solid-color") swatch.show(look.color, editable);
      },
    };
  }
  if (filter === "levels") {
    const editor = createLevelsEditor({
      preview: (levels) => preview({ levels }),
      change: (levels) => change({ levels }),
      cancel,
    });
    return {
      element: editor.element,
      show(look, editable) {
        if (look.filter === "levels") editor.show(look.levels, editable);
      },
      sample: editor.sample,
      dispose: editor.dispose,
    };
  }
  if (filter === "curves") {
    const editor = createCurvesEditor({
      preview: (curves) => preview({ curves }),
      change: (curves) => change({ curves }),
      cancel,
    });
    return {
      element: editor.element,
      show(look, editable) {
        if (look.filter === "curves") editor.show(look.curves, editable);
      },
      dispose: editor.dispose,
    };
  }
  if (filter === "channel-mixer") {
    const editor = createMixerEditor({
      preview: (mixer) => preview({ mixer }),
      change: (mixer) => change({ mixer }),
      cancel,
    });
    return {
      element: editor.element,
      show(look, editable) {
        if (look.filter === "channel-mixer") editor.show(look.mixer, editable);
      },
    };
  }
  if (filter === "brightness-contrast" || filter === "hue-saturation" || filter === "vignette") {
    const element = el("div", filter === "vignette" ? "canvas-vignette-fields" : "canvas-sliders");
    let shown: Vignette = VIGNETTE;
    const swatch =
      filter === "vignette"
        ? createCanvasSwatch({
            label: "Vignette color",
            fallback: VIGNETTE.color,
            preview: (color) => preview({ vignette: { ...shown, color } }),
            change: (color) => change({ vignette: { ...shown, color } }),
            cancel,
          })
        : undefined;
    if (swatch) element.append(swatch.element);
    const rows = SLIDERS[filter].map(({ key, label, glyph, min, max, neutral, unit, track }) => {
      const set = (value: number) =>
        (filter === "vignette"
          ? { vignette: plainVignette({ ...shown, [key]: value }) }
          : { [key]: value }) as LookChange;
      const row = createSliderRow({
        filled: true,
        label,
        glyph,
        min,
        max,
        neutral,
        reset: neutral,
        unit,
        track,
        preview: (value) => preview(set(value)),
        change: (value) => change(set(value)),
        cancel,
      });
      element.append(row.element);
      return { key, row };
    });
    return {
      element,
      show(look, editable) {
        if (look.filter !== filter) return;
        if (look.filter === "vignette") {
          shown = look.vignette;
          swatch?.show(shown.color, editable);
        }
        const values = look.filter === "vignette" ? look.vignette : look;
        for (const { key, row } of rows) {
          row.show((values as unknown as Record<string, number | undefined>)[key] ?? 0);
          row.setDisabled(!editable);
        }
      },
    };
  }
  const kind = adjustmentOf(filter);
  const amount = createNumberBox({
    label: kind.label,
    filled: true,
    mark: { glyph: kind.glyph },
    min: kind.min,
    max: kind.max,
    step: 1,
    unit: "%",
    presets: { values: kind.presets, menus: contextMenu },
    preview: (value) => preview({ amount: value }),
    change(value) {
      if (value !== undefined) change({ amount: value });
    },
    cancel,
  });
  return {
    element: canvasField(kind.label, amount.element),
    show(look, editable) {
      if (!("amount" in look)) return;
      amount.show(look.amount);
      amount.setDisabled(!editable);
    },
  };
}
