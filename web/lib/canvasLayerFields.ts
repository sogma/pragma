// A canvas layer's settings by name: each look and its sliders, and a shape's
// numbers, as the layer's settings, the list and a drawn change say them.
import type { AdjustmentFilter, AdjustmentLayerLook, AdjustmentLook } from "../../src/protocol/canvasFile.ts";
import type { ArrowheadName, LineStyle } from "../../src/protocol/canvasLine.ts";
import type { ObjectSetup } from "../../src/protocol/canvasObject.ts";
import type { ShapeSetting } from "../../src/protocol/canvasShape.ts";
import type { MixerOutput } from "../../src/protocol/channelMixer.ts";
import { VIGNETTE } from "../../src/protocol/newLook.ts";
import { VIGNETTE_LIMITS } from "../../src/protocol/vignette.ts";
import type { SliderTrack } from "./sliderRow.ts";

// The range an adjustment's field takes and the amounts its chevron lists.
// Each list holds the amount that changes nothing, since the field has no Reset.
const MIX = { min: 0, max: 100, presets: [0, 10, 25, 50, 75, 90, 100] };

// Each filter an adjustment applies alone, as + › Adjustment lists it after
// Brightness/Contrast and Hue/Saturation.
const ADJUSTMENTS: readonly {
  filter: AdjustmentFilter;
  label: string;
  glyph: string;
  min: number;
  max: number;
  presets: readonly number[];
}[] = [
  { filter: "grayscale", label: "Grayscale", glyph: "var(--icon-grayscale)", ...MIX },
  { filter: "sepia", label: "Sepia", glyph: "var(--icon-sepia)", ...MIX },
  { filter: "invert", label: "Invert", glyph: "var(--icon-invert)", ...MIX },
];

export const adjustmentOf = (filter: AdjustmentFilter) =>
  ADJUSTMENTS.find((each) => each.filter === filter) ?? ADJUSTMENTS[0];

export type LookKind = AdjustmentLook["filter"];
export const LOOKS = [
  { filter: "brightness-contrast", label: "Brightness/Contrast", glyph: "var(--icon-brightness)", group: "filters" },
  { filter: "hue-saturation", label: "Hue/Saturation", glyph: "var(--icon-hue)", group: "filters" },
  ...ADJUSTMENTS.map(({ filter, label, glyph }) => ({ filter, label, glyph, group: "filters" })),
  { filter: "levels", label: "Levels", glyph: "var(--icon-levels)", group: "looks" },
  { filter: "curves", label: "Curves", glyph: "var(--icon-curves)", group: "looks" },
  { filter: "channel-mixer", label: "Channel mixer", glyph: "var(--icon-sliders)", group: "looks" },
  { filter: "color-grading", label: "Color grading", glyph: "var(--icon-hue)", group: "looks" },
  { filter: "lut", label: "LUT", glyph: "var(--icon-cube)", group: "looks" },
  { filter: "vignette", label: "Vignette", glyph: "var(--icon-vignette)", group: "looks" },
  { filter: "film", label: "Film", glyph: "var(--icon-film)", group: "looks" },
  { filter: "solid-color", label: "Solid color", glyph: "var(--icon-droplet)", group: "fill" },
] as const;
// What an adjustment layer can do. A color over the canvas is a solid layer.
export type LayerLookKind = AdjustmentLayerLook["filter"];
export const LAYER_LOOKS = LOOKS.filter(
  (look): look is Extract<(typeof LOOKS)[number], { filter: LayerLookKind }> => look.filter !== "solid-color",
);
export const lookItem = (kind: LookKind) => LOOKS.find((each) => each.filter === kind) ?? LOOKS[0];

// The looks set on sliders: each slider's range, unit and the value a double
// click puts back, which changes nothing where the slider has one.
interface LookSlider {
  key: string;
  label: string;
  glyph?: string;
  min: number;
  max: number;
  neutral: number;
  unit: string;
  track?: SliderTrack;
}
export const SLIDERS: Record<"brightness-contrast" | "hue-saturation" | "vignette", readonly LookSlider[]> = {
  "brightness-contrast": [
    { key: "brightness", label: "Brightness", min: 0, max: 200, neutral: 100, unit: "%" },
    { key: "contrast", label: "Contrast", min: 0, max: 200, neutral: 100, unit: "%" },
  ],
  "hue-saturation": [
    { key: "hue", label: "Hue", min: -180, max: 180, neutral: 0, unit: "°", track: "hue" },
    { key: "saturation", label: "Saturation", min: -100, max: 100, neutral: 0, unit: "", track: "gray-color" },
    { key: "lightness", label: "Lightness", min: -100, max: 100, neutral: 0, unit: "", track: "black-white" },
  ],
  vignette: [
    { key: "amount", label: "Amount", glyph: "var(--icon-vignette)", ...VIGNETTE_LIMITS.amount, neutral: 0, unit: "%" },
    {
      key: "size",
      label: "Size",
      glyph: "var(--icon-brush-size)",
      ...VIGNETTE_LIMITS.size,
      neutral: VIGNETTE.size,
      unit: "%",
    },
    {
      key: "roundness",
      label: "Roundness",
      glyph: "var(--icon-corner-radius)",
      ...VIGNETTE_LIMITS.roundness,
      neutral: 0,
      unit: "",
    },
    {
      key: "softness",
      label: "Softness",
      glyph: "var(--icon-blur)",
      ...VIGNETTE_LIMITS.softness,
      neutral: VIGNETTE.softness,
      unit: "%",
    },
  ],
};

/** A channel mixer's outputs, and what each is mixed from in its mix's order. */
export const MIXER_OUTPUT_NAMES: Record<MixerOutput, string> = { r: "Red", g: "Green", b: "Blue", gray: "Gray" };
export const MIXER_SOURCES: readonly { label: string; track: SliderTrack }[] = [
  { label: "Red", track: "black-red-white" },
  { label: "Green", track: "black-green-white" },
  { label: "Blue", track: "black-blue-white" },
  { label: "Constant", track: "black-white" },
];

// A shape's own numbers, in the order its panel lists them.
export type NumberSetting = "cornerRadius" | "sides" | "points" | "innerRadius" | "thickness";
export const isNumberSetting = (setting: ShapeSetting): setting is NumberSetting => setting in SHAPE_FIELDS;
export const SHAPE_FIELDS: Record<NumberSetting, { label: string; glyph: string; unit?: string }> = {
  sides: { label: "Sides", glyph: "var(--icon-shape-polygon)" },
  points: { label: "Points", glyph: "var(--icon-star)" },
  innerRadius: { label: "Inner radius", glyph: "var(--icon-inner-radius)", unit: "%" },
  cornerRadius: { label: "Corner radius", glyph: "var(--icon-corner-radius)", unit: " px" },
  thickness: { label: "Thickness", glyph: "var(--icon-line-thickness)", unit: " px" },
};

/** A 3D object's light setups, in the order their menu lists them. */
export const SETUP_NAMES: Record<ObjectSetup, string> = {
  studio: "Studio",
  daylight: "Daylight",
  sunset: "Sunset",
  neon: "Neon",
};

/** A line's styles and heads, in the order their controls list them. */
export const LINE_STYLE_NAMES: Record<LineStyle, string> = { solid: "Solid", dashed: "Dashed", dotted: "Dotted" };
export const ARROWHEAD_NAMES: Record<ArrowheadName, string> = {
  none: "None",
  triangle: "Triangle",
  open: "Open",
  circle: "Circle",
  bar: "Bar",
};
