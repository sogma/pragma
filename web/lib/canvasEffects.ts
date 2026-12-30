// A canvas layer's effects: 3D, a blur, a stroke, an inner and an outer glow
// and a shadow, one of each. Each is listed under its layer, and has its fields
// in a section under the layer's settings.
import { extrusionOf, takesExtrusion } from "../../src/protocol/canvasExtrusion.ts";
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
import type { MenuItem } from "../services/menus.ts";
import { createCanvasSwatch } from "./canvasSwatch.ts";
import { el } from "./dom.ts";
import { createNumberBox, type NumberBox, type NumberBoxOptions } from "./numberBox.ts";
import { createSegmented, type SegmentedOption } from "./segmented.ts";

type DrawnEffect = keyof LayerEffects;
export type EffectKey = DrawnEffect | "extrusion";

/** Each effect in the order the list and the add menu show it. 3D comes first:
 * the others are drawn on its picture. */
export const EFFECT_ORDER: readonly EffectKey[] = ["extrusion", "blur", "stroke", "innerGlow", "outerGlow", "shadow"];

/** The effects a layer's list and add menu hold. A shape's stroke is set beside
 * its color instead, so it is never both a setting and an effect there. */
export const effectKeys = (layer: CanvasLayer): readonly EffectKey[] =>
  EFFECT_ORDER.filter((key) => {
    if (key === "extrusion") return takesExtrusion(layer);
    return key !== "stroke" || layer.kind !== "shape";
  });

/** The effect a layer has by this name, switched off or not. */
export const effectOf = (layer: CanvasLayer, key: EffectKey): { hidden?: boolean } | undefined =>
  key === "extrusion" ? extrusionOf(layer) : (layer as LayerEffects)[key];

export const EFFECT_NAMES: Record<EffectKey, string> = {
  extrusion: "3D",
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

/** The add menu's rows: each effect `layer` takes, unavailable once it has it.
 * `extrude` is what 3D's does, which has a picture to draw first. A blur on a
 * layer covering the canvas starts keeping its edges, since soft ones would turn
 * the canvas's border see-through. */
export function addEffectItems(
  layer: CanvasLayer,
  coversCanvas: () => boolean,
  add: (key: EffectKey, effect: LayerEffects) => void,
  extrude: Pick<MenuItem, "disabled" | "tooltip" | "run">,
): MenuItem[] {
  const start = (key: DrawnEffect): LayerEffects =>
    key === "blur" && coversCanvas() ? { blur: { ...NEW_BLUR, edges: "keep" } } : { [key]: { ...NEW_EFFECTS[key] } };
  return effectKeys(layer).map((key) => {
    const label = EFFECT_NAMES[key];
    if (key === "extrusion") return { label, ...extrude };
    return { label, disabled: () => effectOf(layer, key) !== undefined, run: () => add(key, start(key)) };
  });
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
    filled: true,
    range: { min: 1, max: Math.min(100, options.maxWidth) },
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
  /** Draw the layer with this in place of the effect it has, keep nothing. */
  preview(effect: LayerEffects): void;
  /** Keep it. */
  change(effect: LayerEffects): void;
  /** A preview ended with nothing kept. */
  cancel(): void;
}

export interface EffectFields {
  element: HTMLElement;
  /** Shows the effect as the layer has it, the fields keeping their focus and
   * typing. */
  show(layer: LayerEffects, editable: boolean): void;
}

/** The fields of one effect, which change no other. */
export function createEffectFields(
  key: DrawnEffect,
  { limits, preview, change, cancel }: EffectFieldsOptions,
): EffectFields {
  if (key === "stroke") {
    const fields = createStrokeFields({
      maxWidth: limits.strokeWidth,
      preview: (stroke) => preview({ stroke }),
      change: (stroke) => change({ stroke }),
      cancel,
    });
    return { element: fields.element, show: ({ stroke }, editable) => fields.show(stroke, editable) };
  }

  const element = el("div", "canvas-effect-fields");
  const swatch = (label: string, set: (color: string) => LayerEffects) =>
    createCanvasSwatch({
      label,
      preview: (color) => preview(set(color)),
      change: (color) => change(set(color)),
      cancel,
    });
  const number = (
    shape: Pick<NumberBoxOptions, "label" | "mark" | "min" | "max" | "reset" | "unit">,
    set: (value: number) => LayerEffects,
  ): NumberBox =>
    createNumberBox({
      ...shape,
      filled: true,
      step: 1,
      preview: (value) => preview(set(value)),
      change: (value) => {
        if (value !== undefined) change(set(value));
      },
      cancel,
    });
  const showNumbers = (fields: readonly (readonly [NumberBox, number])[], editable: boolean) => {
    for (const [field, value] of fields) {
      field.show(value);
      field.setDisabled(!editable);
    }
  };

  // The blur: its radius and what it does at the layer's edge.
  if (key === "blur") {
    let current = NEW_BLUR;
    const blurred = (next: Partial<LayerBlur>): LayerEffects => ({ blur: { ...current, ...next } });
    element.classList.add("canvas-effect-blur");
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
    element.append(radius.element, edges.element);
    return {
      element,
      show({ blur }, editable) {
        if (!blur) return;
        current = blur;
        showNumbers([[radius, blur.radius]], editable);
        edges.select(blur.edges);
        for (const button of edges.element.querySelectorAll("button")) button.disabled = !editable;
      },
    };
  }

  // The shadow: its color, opacity and blur, then where it falls.
  if (key === "shadow") {
    let current = NEW_SHADOW;
    const shadowed = (next: Partial<LayerShadow>): LayerEffects => ({ shadow: { ...current, ...next } });
    element.classList.add("canvas-effect-shadow");
    const color = swatch("Shadow color", (color) => shadowed({ color }));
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
    element.append(color.element, opacity.element, blur.element, el("span"), angle.element, distance.element);
    return {
      element,
      show({ shadow }, editable) {
        if (!shadow) return;
        current = shadow;
        color.show(shadow.color, editable);
        showNumbers(
          [
            [opacity, Math.round(shadow.opacity * 100)],
            [blur, shadow.blur],
            [angle, shadow.angle],
            [distance, shadow.distance],
          ],
          editable,
        );
      },
    };
  }

  // A glow: its color, opacity and size, then its spread.
  const name = EFFECT_NAMES[key];
  const fresh = NEW_EFFECTS[key];
  let current = fresh;
  const glowed = (next: Partial<LayerGlow>): LayerEffects => ({ [key]: { ...current, ...next } });
  element.classList.add("canvas-effect-glow");
  const color = swatch(`${name} color`, (color) => glowed({ color }));
  const opacity = number(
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
  element.append(color.element, opacity.element, size.element, el("span"), spread.element);
  return {
    element,
    show(layer, editable) {
      const glow = layer[key];
      if (!glow) return;
      current = glow;
      color.show(glow.color, editable);
      showNumbers(
        [
          [opacity, Math.round(glow.opacity * 100)],
          [size, glow.size],
          [spread, glow.spread],
        ],
        editable,
      );
    },
  };
}
