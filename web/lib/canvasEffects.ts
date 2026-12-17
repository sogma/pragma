// A canvas layer's effects: a stroke, an inner and an outer glow and a
// shadow, one of each. Each is listed under its layer in the Layers tab, and
// the one selected there shows its fields in place of the layer's settings.
import type {
  LayerEffects,
  LayerGlow,
  LayerShadow,
  LayerStroke,
  StrokePosition,
} from "../../src/protocol/canvasFile.ts";
import { openColorPicker } from "./colorPicker.ts";
import { el } from "./dom.ts";
import { createSegmented, type SegmentedOption } from "./segmented.ts";
import { createSliderField, type SliderField, type SliderFieldOptions } from "./sliderField.ts";

export type EffectKey = keyof LayerEffects;

/** Each effect in the order the list and the add menu show it. */
export const EFFECT_ORDER: readonly EffectKey[] = ["stroke", "innerGlow", "outerGlow", "shadow"];

export const EFFECT_NAMES: Record<EffectKey, string> = {
  stroke: "Stroke",
  innerGlow: "Inner glow",
  outerGlow: "Outer glow",
  shadow: "Shadow",
};

/** What an effect added from the menu starts as. */
export const NEW_STROKE: LayerStroke = { width: 3, color: "#000000", position: "outside" };
export const NEW_SHADOW: LayerShadow = { angle: 90, distance: 4, blur: 6, color: "#000000", opacity: 0.5 };
export const NEW_INNER_GLOW: LayerGlow = { size: 6, spread: 0, color: "#ffe680", opacity: 0.75 };
export const NEW_OUTER_GLOW: LayerGlow = { size: 10, spread: 0, color: "#ffe680", opacity: 0.75 };
const NEW_EFFECTS: Required<LayerEffects> = {
  stroke: NEW_STROKE,
  innerGlow: NEW_INNER_GLOW,
  outerGlow: NEW_OUTER_GLOW,
  shadow: NEW_SHADOW,
};

/** The add menu's rows: each effect, unavailable once the layer has it. */
export function addEffectItems(effects: () => LayerEffects, add: (key: EffectKey, effect: LayerEffects) => void) {
  return EFFECT_ORDER.map((key) => ({
    label: EFFECT_NAMES[key],
    disabled: () => effects()[key] !== undefined,
    run: () => add(key, { [key]: { ...NEW_EFFECTS[key] } }),
  }));
}

/** The names of `keys`, joined for a sentence: "Stroke and Shadow". */
export function effectList(keys: readonly EffectKey[]): string {
  return joinNames(keys.map((key) => EFFECT_NAMES[key]));
}

/** Names joined for a sentence, every one of them. */
export function joinNames(names: readonly string[]): string {
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
}

const POSITIONS: SegmentedOption<StrokePosition>[] = [
  { value: "outside", label: "Outside", className: "canvas-stroke-outside" },
  { value: "center", label: "Center", className: "canvas-stroke-center" },
  { value: "inside", label: "Inside", className: "canvas-stroke-inside" },
];

export interface EffectFieldsOptions {
  /** The widest stroke, largest blur and glow and farthest shadow the file
   * takes. */
  limits: { strokeWidth: number; blur: number; distance: number; glow: number };
  /** Draw the layer with these effects, keep nothing. */
  preview(effects: LayerEffects): void;
  /** Keep these effects. */
  change(effects: LayerEffects): void;
  /** A preview ended with nothing kept. */
  cancel(): void;
}

export interface EffectFields {
  element: HTMLElement;
  /** Shows one of a layer's effects, the fields keeping their focus and
   * typing. */
  show(key: EffectKey, layer: LayerEffects, editable: boolean): void;
  dispose(): void;
}

export function createEffectFields(options: EffectFieldsOptions): EffectFields {
  const { limits } = options;
  let effects: LayerEffects = {};
  const preview = (next: LayerEffects) => options.preview({ ...effects, ...next });
  const change = (next: LayerEffects) => options.change({ ...effects, ...next });
  const keep = { preview, change, cancel: () => options.cancel() };
  const stroked = (next: Partial<LayerStroke>): LayerEffects =>
    effects.stroke ? { stroke: { ...effects.stroke, ...next } } : {};
  const shadowed = (next: Partial<LayerShadow>): LayerEffects =>
    effects.shadow ? { shadow: { ...effects.shadow, ...next } } : {};
  const element = el("div", "canvas-effect-panel");

  const slider = (shape: Omit<SliderFieldOptions, "look">, set: (value: number) => LayerEffects): SliderField => {
    const field = createSliderField({ ...shape, look: "boxed" });
    field.connect({
      preview: (value) => preview(set(Math.round(value))),
      change: (value) => change(set(Math.round(value))),
      cancel: () => options.cancel(),
    });
    return field;
  };
  const grid = (kind: string) => el("div", `canvas-effect-fields canvas-effect-${kind}`);

  // The stroke: its color, width and where it lies against the edge.
  const stroke = grid("stroke");
  const strokeColor = swatch(
    "Stroke color",
    () => effects.stroke?.color,
    (color) => stroked({ color }),
    keep,
  );
  const strokeWidth = slider(
    {
      label: "Stroke width",
      min: 1,
      max: limits.strokeWidth,
      logarithmic: true,
      reset: NEW_STROKE.width,
      unit: " px",
      mark: { glyph: "var(--icon-stroke-width)" },
    },
    (width) => stroked({ width }),
  );
  strokeWidth.element.classList.add("canvas-effect-rightward");
  const position = createSegmented("Stroke position", POSITIONS, (value) => change(stroked({ position: value })));
  position.setCompact(true);
  stroke.append(strokeColor.element, strokeWidth.element, position.element);

  // A glow: its color, opacity and size, then its spread.
  const glowFields = (key: "innerGlow" | "outerGlow") => {
    const name = EFFECT_NAMES[key];
    const fresh = NEW_EFFECTS[key];
    const glowed = (next: Partial<LayerGlow>): LayerEffects => {
      const was = effects[key];
      return was ? { [key]: { ...was, ...next } } : {};
    };
    const fields = grid("glow");
    const color = swatch(
      `${name} color`,
      () => effects[key]?.color,
      (value) => glowed({ color: value }),
      keep,
    );
    const glowOpacity = slider(
      {
        label: `${name} opacity`,
        min: 0,
        max: 100,
        reset: fresh.opacity * 100,
        mark: { glyph: "var(--icon-opacity)" },
      },
      (value) => glowed({ opacity: value / 100 }),
    );
    glowOpacity.element.classList.add("canvas-effect-rightward");
    const size = slider(
      {
        label: `${name} size`,
        min: 1,
        max: limits.glow,
        logarithmic: true,
        reset: fresh.size,
        unit: " px",
        mark: { glyph: "var(--icon-blur)" },
      },
      (value) => glowed({ size: value }),
    );
    const spread = slider(
      { label: `${name} spread`, min: 0, max: 100, reset: fresh.spread, mark: { glyph: "var(--icon-spread)" } },
      (value) => glowed({ spread: value }),
    );
    spread.element.classList.add("canvas-effect-rightward");
    fields.append(color.element, glowOpacity.element, size.element, el("span"), spread.element);
    return {
      element: fields,
      sliders: [glowOpacity, size, spread],
      show(glow: LayerGlow, editable: boolean) {
        color.show(glow.color, editable);
        for (const [field, value] of [
          [glowOpacity, Math.round(glow.opacity * 100)],
          [size, glow.size],
          [spread, glow.spread],
        ] as const) {
          field.show(value);
          field.setDisabled(!editable);
        }
      },
    };
  };
  const innerGlow = glowFields("innerGlow");
  const outerGlow = glowFields("outerGlow");

  // The shadow: its color, opacity and blur, then where it falls.
  const shadow = grid("shadow");
  const shadowColor = swatch(
    "Shadow color",
    () => effects.shadow?.color,
    (color) => shadowed({ color }),
    keep,
  );
  const opacity = slider(
    {
      label: "Shadow opacity",
      min: 0,
      max: 100,
      reset: NEW_SHADOW.opacity * 100,
      mark: { glyph: "var(--icon-opacity)" },
    },
    (value) => shadowed({ opacity: value / 100 }),
  );
  opacity.element.classList.add("canvas-effect-rightward");
  const blur = slider(
    {
      label: "Shadow blur",
      min: 0,
      max: limits.blur,
      logarithmic: true,
      reset: NEW_SHADOW.blur,
      unit: " px",
      mark: { glyph: "var(--icon-blur)" },
    },
    (value) => shadowed({ blur: value }),
  );
  const angle = slider(
    {
      label: "Shadow angle",
      min: 0,
      max: 359,
      reset: NEW_SHADOW.angle,
      unit: "°",
      mark: { glyph: "var(--icon-angle)" },
    },
    (value) => shadowed({ angle: value }),
  );
  angle.element.classList.add("canvas-effect-rightward");
  const distance = slider(
    {
      label: "Shadow distance",
      min: 0,
      max: limits.distance,
      logarithmic: true,
      reset: NEW_SHADOW.distance,
      unit: " px",
      mark: { glyph: "var(--icon-distance)" },
    },
    (value) => shadowed({ distance: value }),
  );
  shadow.append(shadowColor.element, opacity.element, blur.element, el("span"), angle.element, distance.element);

  const grids: Record<EffectKey, HTMLElement> = {
    stroke,
    innerGlow: innerGlow.element,
    outerGlow: outerGlow.element,
    shadow,
  };
  element.append(stroke, innerGlow.element, outerGlow.element, shadow);

  return {
    element,
    show(key, layer, editable) {
      effects = {
        stroke: layer.stroke,
        innerGlow: layer.innerGlow,
        outerGlow: layer.outerGlow,
        shadow: layer.shadow,
      };
      for (const each of EFFECT_ORDER) grids[each].hidden = each !== key;
      if (key === "stroke" && effects.stroke) {
        strokeColor.show(effects.stroke.color, editable);
        strokeWidth.show(effects.stroke.width);
        strokeWidth.setDisabled(!editable);
        position.select(effects.stroke.position);
        for (const button of position.element.querySelectorAll("button")) button.disabled = !editable;
      }
      if (key === "innerGlow" && effects.innerGlow) innerGlow.show(effects.innerGlow, editable);
      if (key === "outerGlow" && effects.outerGlow) outerGlow.show(effects.outerGlow, editable);
      if (key === "shadow" && effects.shadow) {
        shadowColor.show(effects.shadow.color, editable);
        for (const [field, value] of [
          [opacity, Math.round(effects.shadow.opacity * 100)],
          [blur, effects.shadow.blur],
          [angle, effects.shadow.angle],
          [distance, effects.shadow.distance],
        ] as const) {
          field.show(value);
          field.setDisabled(!editable);
        }
      }
    },
    dispose() {
      for (const field of [strokeWidth, opacity, blur, angle, distance, ...innerGlow.sliders, ...outerGlow.sliders]) {
        field.dispose();
      }
    },
  };
}

// A round swatch of an effect's color, which opens the color picker. A
// color dragged in the picker draws as it moves; only its release keeps it.
function swatch(
  label: string,
  current: () => string | undefined,
  set: (color: string) => LayerEffects,
  keep: Pick<EffectFieldsOptions, "preview" | "change" | "cancel">,
) {
  const element = el("button", "form-input canvas-text-swatch");
  element.type = "button";
  element.dataset.tooltip = "Color";
  const fill = el("span", "canvas-text-swatch-fill");
  element.append(fill);
  element.addEventListener("click", () => {
    const value = current();
    if (value === undefined) return;
    openColorPicker({
      anchor: element,
      value,
      fallback: value,
      onPick: (hex) => keep.change(set(hex || value)),
      onPreview: (hex) => {
        fill.style.background = hex;
        keep.preview(set(hex));
      },
      onPreviewEnd: () => {
        fill.style.background = current() ?? value;
        keep.cancel();
      },
    });
  });
  return {
    element,
    show(color: string, editable: boolean) {
      element.setAttribute("aria-label", `${label}: ${color}`);
      fill.style.background = color;
      element.disabled = !editable;
    },
  };
}
