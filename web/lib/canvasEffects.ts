// A canvas layer's effects: a blur, a stroke, an inner and an outer glow and
// a shadow, one of each. Each is listed under its layer, and the one selected
// there shows its fields in place of the layer's settings.
import type {
  BlurEdges,
  CanvasLayer,
  LayerBlur,
  LayerEffects,
  LayerGlow,
  LayerShadow,
  LayerStroke,
  StrokePosition,
} from "../../src/protocol/canvasFile.ts";
import { createCanvasSwatch } from "./canvasSwatch.ts";
import { el } from "./dom.ts";
import { createNumberBox, type NumberBox, type NumberBoxOptions } from "./numberBox.ts";
import { createSegmented, type SegmentedOption } from "./segmented.ts";

export type EffectKey = keyof LayerEffects;

/** Each effect in the order the list and the add menu show it. */
export const EFFECT_ORDER: readonly EffectKey[] = ["blur", "stroke", "innerGlow", "outerGlow", "shadow"];

/** The effects a layer's list and add menu hold. A shape's stroke is set beside
 * its color instead, so it is never both a setting and an effect there. */
export const effectKeys = (layer: Pick<CanvasLayer, "kind">): readonly EffectKey[] =>
  layer.kind === "shape" ? EFFECT_ORDER.filter((key) => key !== "stroke") : EFFECT_ORDER;

export const EFFECT_NAMES: Record<EffectKey, string> = {
  blur: "Blur",
  stroke: "Stroke",
  innerGlow: "Inner glow",
  outerGlow: "Outer glow",
  shadow: "Shadow",
};

/** What an effect added from the menu starts as. */
const NEW_BLUR: LayerBlur = { radius: 8, edges: "soft" };
export const NEW_STROKE: LayerStroke = { width: 3, color: "#000000", position: "outside" };
const NEW_SHADOW: LayerShadow = { angle: 90, distance: 4, blur: 6, color: "#000000", opacity: 0.5 };
const NEW_INNER_GLOW: LayerGlow = { size: 6, spread: 0, color: "#ffe680", opacity: 0.75 };
const NEW_OUTER_GLOW: LayerGlow = { size: 10, spread: 0, color: "#ffe680", opacity: 0.75 };
const NEW_EFFECTS: Required<LayerEffects> = {
  blur: NEW_BLUR,
  stroke: NEW_STROKE,
  innerGlow: NEW_INNER_GLOW,
  outerGlow: NEW_OUTER_GLOW,
  shadow: NEW_SHADOW,
};

/** The add menu's rows: each of `keys`, unavailable once the layer has it. A
 * blur on a layer covering the canvas starts keeping its edges, since soft
 * ones would turn the canvas's border see-through. */
export function addEffectItems(
  keys: readonly EffectKey[],
  effects: () => LayerEffects,
  coversCanvas: () => boolean,
  add: (key: EffectKey, effect: LayerEffects) => void,
) {
  const start = (key: EffectKey): LayerEffects =>
    key === "blur" && coversCanvas() ? { blur: { ...NEW_BLUR, edges: "keep" } } : { [key]: { ...NEW_EFFECTS[key] } };
  return keys.map((key) => ({
    label: EFFECT_NAMES[key],
    disabled: () => effects()[key] !== undefined,
    run: () => add(key, start(key)),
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

const EDGES: SegmentedOption<BlurEdges>[] = [
  { value: "soft", label: "Soft", className: "" },
  { value: "keep", label: "Keep", className: "" },
];

export interface StrokeFieldsOptions {
  /** The widest stroke the file takes. */
  maxWidth: number;
  /** Offers no color, which takes the stroke away; a color then starts a new
   * one. */
  optional?: boolean;
  preview(stroke: LayerStroke): void;
  change(stroke: LayerStroke | undefined): void;
  cancel(): void;
}

const NO_STROKE = "none";

/** A stroke's color, width and where it lies against the edge, on one line. */
export function createStrokeFields(options: StrokeFieldsOptions) {
  let current = NEW_STROKE;
  const element = el("div", "canvas-effect-fields canvas-effect-stroke");
  const color = createCanvasSwatch({
    label: "Stroke color",
    none: options.optional ? NO_STROKE : undefined,
    preview: (color) => options.preview({ ...current, color }),
    change: (color) => options.change(color === NO_STROKE ? undefined : { ...current, color }),
    cancel: () => options.cancel(),
  });
  const width = createNumberBox({
    label: "Stroke width",
    min: 1,
    max: options.maxWidth,
    step: 1,
    reset: NEW_STROKE.width,
    unit: " px",
    mark: { glyph: "var(--icon-stroke-width)" },
    preview: (width) => options.preview({ ...current, width }),
    change: (width) => {
      if (width !== undefined) options.change({ ...current, width });
    },
    cancel: () => options.cancel(),
  });
  const position = createSegmented("Stroke position", POSITIONS, (position) =>
    options.change({ ...current, position }),
  );
  position.setCompact(true);
  element.append(color.element, width.element, position.element);
  return {
    element,
    /** `centered` for a line with two ends, which has no side to lie on. */
    show(stroke: LayerStroke | undefined, editable: boolean, centered = false): void {
      // With no eye to switch it back on, a stroke switched off is none.
      const shown = options.optional && stroke?.hidden ? undefined : stroke;
      current = shown ?? NEW_STROKE;
      const disabled = !editable || !shown;
      color.show(shown?.color ?? NO_STROKE, editable);
      width.show(current.width);
      width.setDisabled(disabled);
      position.select(centered ? "center" : current.position);
      for (const button of position.element.querySelectorAll("button")) button.disabled = disabled || centered;
    },
  };
}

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
}

export function createEffectFields(options: EffectFieldsOptions): EffectFields {
  const { limits } = options;
  let effects: LayerEffects = {};
  const preview = (next: LayerEffects) => options.preview({ ...effects, ...next });
  const change = (next: LayerEffects) => options.change({ ...effects, ...next });
  const swatch = (label: string, set: (color: string) => LayerEffects) =>
    createCanvasSwatch({
      label,
      preview: (color) => preview(set(color)),
      change: (color) => change(set(color)),
      cancel: () => options.cancel(),
    });
  const blurred = (next: Partial<LayerBlur>): LayerEffects =>
    effects.blur ? { blur: { ...effects.blur, ...next } } : {};
  const shadowed = (next: Partial<LayerShadow>): LayerEffects =>
    effects.shadow ? { shadow: { ...effects.shadow, ...next } } : {};
  const element = el("div", "canvas-effect-panel");

  const number = (
    shape: Pick<NumberBoxOptions, "label" | "mark" | "min" | "max" | "reset" | "unit">,
    set: (value: number) => LayerEffects,
  ): NumberBox =>
    createNumberBox({
      ...shape,
      step: 1,
      preview: (value) => preview(set(value)),
      change: (value) => {
        if (value !== undefined) change(set(value));
      },
      cancel: () => options.cancel(),
    });
  const grid = (kind: string) => el("div", `canvas-effect-fields canvas-effect-${kind}`);

  // The blur: its radius and what it does at the layer's edge.
  const blurFields = grid("blur");
  const radius = number(
    {
      label: "Blur radius",
      min: 1,
      max: limits.blur,
      reset: NEW_BLUR.radius,
      unit: " px",
      mark: { glyph: "var(--icon-blur)" },
    },
    (value) => blurred({ radius: value }),
  );
  const edges = createSegmented("Blur edges", EDGES, (value) => change(blurred({ edges: value })));
  edges.element.dataset.tooltip = "Blur edges";
  blurFields.append(radius.element, edges.element);

  const stroke = createStrokeFields({
    maxWidth: limits.strokeWidth,
    preview: (stroke) => preview({ stroke }),
    change: (stroke) => change({ stroke }),
    cancel: () => options.cancel(),
  });

  // A glow: its color, opacity and size, then its spread.
  const glowFields = (key: "innerGlow" | "outerGlow") => {
    const name = EFFECT_NAMES[key];
    const fresh = NEW_EFFECTS[key];
    const glowed = (next: Partial<LayerGlow>): LayerEffects => {
      const was = effects[key];
      return was ? { [key]: { ...was, ...next } } : {};
    };
    const fields = grid("glow");
    const color = swatch(`${name} color`, (color) => glowed({ color }));
    const glowOpacity = number(
      {
        label: `${name} opacity`,
        min: 0,
        max: 100,
        reset: fresh.opacity * 100,
        unit: "%",
        mark: { glyph: "var(--icon-opacity)" },
      },
      (value) => glowed({ opacity: value / 100 }),
    );
    const size = number(
      {
        label: `${name} size`,
        min: 1,
        max: limits.glow,
        reset: fresh.size,
        unit: " px",
        mark: { glyph: "var(--icon-blur)" },
      },
      (value) => glowed({ size: value }),
    );
    const spread = number(
      {
        label: `${name} spread`,
        min: 0,
        max: 100,
        reset: fresh.spread,
        unit: "%",
        mark: { glyph: "var(--icon-spread)" },
      },
      (value) => glowed({ spread: value }),
    );
    fields.append(color.element, glowOpacity.element, size.element, el("span"), spread.element);
    return {
      element: fields,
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
  const shadowColor = swatch("Shadow color", (color) => shadowed({ color }));
  const opacity = number(
    {
      label: "Shadow opacity",
      min: 0,
      max: 100,
      reset: NEW_SHADOW.opacity * 100,
      unit: "%",
      mark: { glyph: "var(--icon-opacity)" },
    },
    (value) => shadowed({ opacity: value / 100 }),
  );
  const blur = number(
    {
      label: "Shadow blur",
      min: 0,
      max: limits.blur,
      reset: NEW_SHADOW.blur,
      unit: " px",
      mark: { glyph: "var(--icon-blur)" },
    },
    (value) => shadowed({ blur: value }),
  );
  const angle = number(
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
  const distance = number(
    {
      label: "Shadow distance",
      min: 0,
      max: limits.distance,
      reset: NEW_SHADOW.distance,
      unit: " px",
      mark: { glyph: "var(--icon-distance)" },
    },
    (value) => shadowed({ distance: value }),
  );
  shadow.append(shadowColor.element, opacity.element, blur.element, el("span"), angle.element, distance.element);

  const grids: Record<EffectKey, HTMLElement> = {
    blur: blurFields,
    stroke: stroke.element,
    innerGlow: innerGlow.element,
    outerGlow: outerGlow.element,
    shadow,
  };
  element.append(blurFields, stroke.element, innerGlow.element, outerGlow.element, shadow);

  return {
    element,
    show(key, layer, editable) {
      effects = {
        blur: layer.blur,
        stroke: layer.stroke,
        innerGlow: layer.innerGlow,
        outerGlow: layer.outerGlow,
        shadow: layer.shadow,
      };
      for (const each of EFFECT_ORDER) grids[each].hidden = each !== key;
      if (key === "blur" && effects.blur) {
        radius.show(effects.blur.radius);
        radius.setDisabled(!editable);
        edges.select(effects.blur.edges);
        for (const button of edges.element.querySelectorAll("button")) button.disabled = !editable;
      }
      if (key === "stroke" && effects.stroke) stroke.show(effects.stroke, editable);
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
  };
}
