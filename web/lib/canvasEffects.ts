// A canvas layer's Effects section, under its settings in the Layers tab: a
// stroke, an inner and an outer glow and a shadow, one of each. An effect is listed once added from the
// section's +; its switch draws it and shows its fields, and its trash
// removes it.
import type {
  LayerEffects,
  LayerGlow,
  LayerShadow,
  LayerStroke,
  StrokePosition,
} from "../../src/protocol/canvasFile.ts";
import { openColorPicker } from "./colorPicker.ts";
import { el, iconButton } from "./dom.ts";
import type { PickerMenus } from "./picker.ts";
import { createSegmented, type SegmentedOption } from "./segmented.ts";
import { createSliderField, type SliderField, type SliderFieldOptions } from "./sliderField.ts";
import { createSwitch } from "./toggleRow.ts";

/** What an effect added from the + starts as. */
export const NEW_STROKE: LayerStroke = { width: 3, color: "#000000", position: "outside" };
export const NEW_SHADOW: LayerShadow = { angle: 90, distance: 4, blur: 6, color: "#000000", opacity: 0.5 };
export const NEW_INNER_GLOW: LayerGlow = { size: 6, spread: 0, color: "#ffe680", opacity: 0.75 };
export const NEW_OUTER_GLOW: LayerGlow = { size: 10, spread: 0, color: "#ffe680", opacity: 0.75 };

const POSITIONS: SegmentedOption<StrokePosition>[] = [
  { value: "outside", label: "Outside", className: "canvas-stroke-outside" },
  { value: "center", label: "Center", className: "canvas-stroke-center" },
  { value: "inside", label: "Inside", className: "canvas-stroke-inside" },
];

export interface EffectsOptions {
  contextMenu: PickerMenus;
  /** The widest stroke, largest blur and glow and farthest shadow the file
   * takes. */
  limits: { strokeWidth: number; blur: number; distance: number; glow: number };
  /** Whether the section shows its effects, held across layers. */
  open: { get(): boolean; set(open: boolean): void };
  /** Draw the layer with these effects, keep nothing. */
  preview(effects: LayerEffects): void;
  /** Keep these effects. */
  change(effects: LayerEffects): void;
  /** A preview ended with nothing kept. */
  cancel(): void;
}

export interface EffectsSection {
  element: HTMLElement;
  /** Shows a layer's effects, the fields keeping their focus and typing;
   * undefined hides the section, for what takes none. */
  show(layer: LayerEffects | undefined, editable: boolean): void;
  dispose(): void;
}

export function createEffectsSection(options: EffectsOptions): EffectsSection {
  const { limits } = options;
  let effects: LayerEffects = {};
  let editable = false;
  const preview = (next: LayerEffects) => options.preview({ ...effects, ...next });
  const change = (next: LayerEffects) => options.change({ ...effects, ...next });
  const stroked = (next: Partial<LayerStroke>): LayerEffects =>
    effects.stroke ? { stroke: { ...effects.stroke, ...next } } : {};
  const shadowed = (next: Partial<LayerShadow>): LayerEffects =>
    effects.shadow ? { shadow: { ...effects.shadow, ...next } } : {};

  const element = el("div", "canvas-effects");
  const head = el("div", "canvas-effects-head");
  const toggle = el("button", "canvas-section-toggle");
  toggle.type = "button";
  toggle.append(el("span", "disclosure"), el("span", "section-label", "Effects"));
  toggle.addEventListener("click", () => {
    options.open.set(!options.open.get());
    applyOpen();
  });
  const add = iconButton("canvas-effects-add", "Add an effect", "Add an effect");
  add.setAttribute("aria-haspopup", "menu");
  add.append(el("span", "canvas-layers-add-glyph"));
  add.addEventListener("click", () => {
    if (options.contextMenu.isOpen(add)) {
      options.contextMenu.close();
      return;
    }
    const added = (next: LayerEffects) => {
      options.open.set(true);
      change(next);
    };
    options.contextMenu.open({
      anchor: add,
      ariaLabel: "Add an effect",
      items: [
        { label: "Stroke", disabled: () => !!effects.stroke, run: () => added({ stroke: { ...NEW_STROKE } }) },
        {
          label: "Inner glow",
          disabled: () => !!effects.innerGlow,
          run: () => added({ innerGlow: { ...NEW_INNER_GLOW } }),
        },
        {
          label: "Outer glow",
          disabled: () => !!effects.outerGlow,
          run: () => added({ outerGlow: { ...NEW_OUTER_GLOW } }),
        },
        { label: "Shadow", disabled: () => !!effects.shadow, run: () => added({ shadow: { ...NEW_SHADOW } }) },
      ],
    });
  });
  head.append(toggle, add);
  const body = el("div", "canvas-effects-body");
  element.append(head, body);

  const slider = (shape: Omit<SliderFieldOptions, "look">, set: (value: number) => LayerEffects): SliderField => {
    const field = createSliderField({ ...shape, look: "boxed" });
    field.connect({
      preview: (value) => preview(set(Math.round(value))),
      change: (value) => change(set(Math.round(value))),
      cancel: () => options.cancel(),
    });
    return field;
  };

  // The stroke: its color, width and where it lies against the edge.
  const stroke = effectRow(
    "Stroke",
    () => change({ stroke: undefined }),
    (on) => change(stroked({ hidden: !on })),
  );
  const strokeColor = swatch(
    "Stroke color",
    () => effects.stroke?.color,
    (color) => change(stroked({ color })),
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
  stroke.fields.classList.add("canvas-effect-stroke");
  stroke.fields.append(strokeColor.element, strokeWidth.element, position.element);

  // A glow: its color, opacity and size, then its spread.
  const glowRow = (key: "innerGlow" | "outerGlow", name: string, fresh: LayerGlow) => {
    const glowed = (next: Partial<LayerGlow>): LayerEffects => {
      const was = effects[key];
      return was ? { [key]: { ...was, ...next } } : {};
    };
    const row = effectRow(
      name,
      () => change({ [key]: undefined }),
      (on) => change(glowed({ hidden: !on })),
    );
    const color = swatch(
      `${name} color`,
      () => effects[key]?.color,
      (value) => change(glowed({ color: value })),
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
    row.fields.classList.add("canvas-effect-glow");
    row.fields.append(color.element, glowOpacity.element, size.element, el("span"), spread.element);
    const fields = [glowOpacity, size, spread];
    return {
      element: row.element,
      fields,
      show(glow: LayerGlow | undefined, canEdit: boolean) {
        row.show(glow, canEdit);
        if (!glow) return;
        color.show(glow.color, canEdit);
        for (const [field, value] of [
          [glowOpacity, Math.round(glow.opacity * 100)],
          [size, glow.size],
          [spread, glow.spread],
        ] as const) {
          field.show(value);
          field.setDisabled(!canEdit);
        }
      },
    };
  };
  const innerGlow = glowRow("innerGlow", "Inner glow", NEW_INNER_GLOW);
  const outerGlow = glowRow("outerGlow", "Outer glow", NEW_OUTER_GLOW);

  // The shadow: its color, opacity and blur, then where it falls.
  const shadow = effectRow(
    "Shadow",
    () => change({ shadow: undefined }),
    (on) => change(shadowed({ hidden: !on })),
  );
  const shadowColor = swatch(
    "Shadow color",
    () => effects.shadow?.color,
    (color) => change(shadowed({ color })),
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
  shadow.fields.classList.add("canvas-effect-shadow");
  shadow.fields.append(shadowColor.element, opacity.element, blur.element, el("span"), angle.element, distance.element);

  body.append(stroke.element, innerGlow.element, outerGlow.element, shadow.element);

  function applyOpen(): void {
    toggle.setAttribute("aria-expanded", String(options.open.get()));
    body.hidden = !options.open.get() || !Object.values(effects).some(Boolean);
  }

  return {
    element,
    show(layer, canEdit) {
      element.hidden = layer === undefined;
      effects = {
        stroke: layer?.stroke,
        innerGlow: layer?.innerGlow,
        outerGlow: layer?.outerGlow,
        shadow: layer?.shadow,
      };
      editable = canEdit;
      add.disabled = !editable;
      stroke.show(effects.stroke, editable);
      innerGlow.show(effects.innerGlow, editable);
      outerGlow.show(effects.outerGlow, editable);
      shadow.show(effects.shadow, editable);
      if (effects.stroke) {
        strokeColor.show(effects.stroke.color, editable);
        strokeWidth.show(effects.stroke.width);
        strokeWidth.setDisabled(!editable);
        position.select(effects.stroke.position);
        for (const button of position.element.querySelectorAll("button")) button.disabled = !editable;
      }
      if (effects.shadow) {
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
      applyOpen();
    },
    dispose() {
      for (const field of [strokeWidth, opacity, blur, angle, distance, ...innerGlow.fields, ...outerGlow.fields]) {
        field.dispose();
      }
    },
  };
}

// An effect's row, its name, trash and switch, over its fields, which show
// while it is switched on.
function effectRow(name: string, remove: () => void, switched: (on: boolean) => void) {
  const element = el("div", "canvas-effect");
  const row = el("div", "canvas-effect-row");
  const trash = iconButton("canvas-effect-remove", `Remove the ${name.toLowerCase()}`, "Remove");
  trash.append(el("span", "canvas-effect-remove-glyph"));
  trash.addEventListener("click", remove);
  const toggle = createSwitch(name, false, switched);
  row.append(el("span", "canvas-effect-name", name), trash, toggle);
  const fields = el("div", "canvas-effect-fields");
  element.append(row, fields);
  return {
    element,
    fields,
    show(effect: { hidden?: boolean } | undefined, editable: boolean) {
      element.hidden = effect === undefined;
      toggle.setAttribute("aria-checked", String(effect !== undefined && !effect.hidden));
      toggle.disabled = !editable;
      trash.disabled = !editable;
      fields.hidden = effect === undefined || effect.hidden === true;
    },
  };
}

// A round swatch of an effect's color, which opens the color picker.
function swatch(label: string, current: () => string | undefined, pick: (color: string) => void) {
  const element = el("button", "form-input canvas-text-swatch");
  element.type = "button";
  element.dataset.tooltip = "Color";
  const fill = el("span", "canvas-text-swatch-fill");
  element.append(fill);
  element.addEventListener("click", () => {
    const value = current();
    if (value === undefined) return;
    openColorPicker({ anchor: element, value, fallback: value, onPick: (hex) => pick(hex || value) });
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
