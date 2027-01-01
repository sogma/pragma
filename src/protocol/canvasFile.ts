// A Canvas's markup (docs/protocol.md's "Canvases"): layers listed top first
// in `<ol data-role="layers">`, each an image linked from a file elsewhere,
// text, a shape, a gradient, an adjustment, or a group listing its own.
//
// A save patches the file's own text and re-serializes nothing: an element
// it didn't change keeps its bytes, and an edited one every attribute it
// didn't change, unknown ones included. Only `data-*` values, a text layer's
// text and what derives from them (styles, `<img>`s, `<svg>`s, the
// stylesheet and the font faces) are ever rewritten.
import { decodeHTML } from "entities/decode";
import { type HTMLElement, parse } from "node-html-parser";
import type { DocumentLock } from "./api.ts";
import { rgbOf } from "./canvasColor.ts";
import {
  drawsPicture,
  extrusionValue,
  type LayerExtrusion,
  parseExtrusion,
  parseSnapshotBox,
  pictureSrc,
  type SolidLayer,
  shownExtrusion,
  snapshotBoxValue,
  snapshotOf,
  takesLight,
} from "./canvasExtrusion.ts";
import { filmValue, type LayerFilm, parseFilm } from "./canvasFilm.ts";
import { gradientText, type LayerGradient, parseGradient } from "./canvasGradient.ts";
import {
  ARROWHEADS,
  type ArrowheadName,
  LINE_DEFAULTS,
  LINE_DIRECTIONS,
  LINE_LIMITS,
  LINE_STYLES,
  type LineDirection,
  type LineSettings,
  type LineStyle,
} from "./canvasLine.ts";
import {
  type DrawnMask,
  drawMask,
  type LayerMask,
  MASK_ATTRIBUTES,
  type MaskPicture,
  maskValues,
  readMask,
  type ShownArea,
  shownMask,
} from "./canvasMask.ts";
import {
  DEFAULT_LIGHT,
  DEFAULT_VIEW,
  type GroundShadow,
  groundShadowValue,
  isSnapshotMark,
  lightValue,
  type ObjectLight,
  type ObjectShading,
  type ObjectView,
  type OwnLight,
  ownLightValue,
  parseGroundShadow,
  parseLight,
  parseOwnLight,
  parseShading,
  parseView,
  shadingValue,
  viewValue,
} from "./canvasObject.ts";
import { parsePath, pathText } from "./canvasPath.ts";
import {
  arrowheadWords,
  type CanvasShape,
  SHAPE_DEFAULTS,
  SHAPE_LIMITS,
  SHAPE_SETTINGS,
  SHAPES,
  type ShapeName,
  type ShapeSetting,
  shapeElement,
  shapeFrame,
} from "./canvasShape.ts";
import { type ImageScaling, rotationOffset, scaledImage } from "./canvasTransform.ts";
import { type ChannelMixer, formatMixer, isDefaultMixer, mixerMatrix, parseMixer } from "./channelMixer.ts";
import { type ColorGrading, drawsGrading, formatGrading, parseGrading } from "./colorGrading.ts";
import {
  type Curves,
  type CurveTables,
  channelCurves,
  curveSamples,
  curveTables,
  formatCurves,
  IDENTITY_CURVE,
  isIdentityTables,
  parseCurves,
} from "./curves.ts";
import { filmId, filmSteps } from "./filmFilter.ts";
import { drawsFilm, filmReach } from "./filmPixels.ts";
import { GRADING_REACH } from "./gradingDetail.ts";
import { gradingId, gradingSteps } from "./gradingFilter.ts";
import { DEFAULT_LEVELS, formatLevels, type Levels, levelSamples, levelTables, parseLevels } from "./levels.ts";
import { isBuiltInLook, lookMatrix } from "./looks.ts";
import type { ColorChange } from "./pictureStack.ts";
import { formatRelativePath, readWrittenPath } from "./relativeReference.ts";
import { dirnameOf, isLibraryRoot, parseRootedPath, sameRoot } from "./rootedPath.ts";
import { readStartTag, type StartTag } from "./startTag.ts";
import { escapeHtml, metadataBlock } from "./tableHtml.ts";
import { readMetadataBlock } from "./tableReader.ts";
import { linesLetters, parseWeight, type TextWeight, weightValue } from "./textWeight.ts";
import { imageMediaTypeForPath, isLutFile, isModelFile, type MetadataEntry } from "./types.ts";
import { formatVignette, parseVignette, type Vignette, type VignetteFrame, vignetteSteps } from "./vignette.ts";

/** The blend modes a layer composites with, by their W3C names: CSS's
 * `mix-blend-mode` keywords. `plus-lighter` adds. */
export const BLEND_MODES = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
  "plus-lighter",
] as const;
export type BlendMode = (typeof BLEND_MODES)[number];

interface LayerFields {
  name: string;
  /** 0 to 1. */
  opacity: number;
  /** Absent is normal. */
  blend?: BlendMode;
  /** Drawn as nothing, its other fields kept. */
  hidden?: boolean;
  /** Held as it is: an editor changes only its name, visibility, lock,
   * label color and place among the layers. A locked group holds its layers
   * too. */
  locked?: boolean;
  /** A lowercase `#rrggbb` an editor marks the layer with. It draws nothing. */
  labelColor?: string;
  /** What hides part of the layer. */
  mask?: LayerMask;
  /** Which layer of the file as read this one is, so a save patches its
   * element. A new layer has none. */
  readonly key?: number;
  /** Its `data-id`, as read: what a Flow names it by, so a rename keeps
   * the Flow's wires. A save never adds, changes or drops one on a layer
   * already there, and gives every layer it adds a new one. */
  readonly id?: string;
}

/** Where a stroke lies against the edge of what its layer draws. */
export const STROKE_POSITIONS = ["outside", "center", "inside"] as const;
export type StrokePosition = (typeof STROKE_POSITIONS)[number];

/** A line `width` pixels wide along the edge of what its layer draws. */
export interface LayerStroke {
  width: number;
  /** `#rrggbb`. */
  color: string;
  position: StrokePosition;
  /** Switched off: drawn as nothing, its values kept. */
  hidden?: boolean;
}

/** What its layer draws, stroke included, as a shadow beneath it: its
 * coverage blurred by `blur`, a Gaussian's standard deviation in pixels,
 * moved `distance` pixels away from a light at `angle`, in `color` at
 * `opacity` from 0 to 1. */
export interface LayerShadow {
  /** Whole degrees from 0 to 359, counterclockwise from the right. */
  angle: number;
  distance: number;
  blur: number;
  /** `#rrggbb`. */
  color: string;
  opacity: number;
  /** Switched off: drawn as nothing, its values kept. */
  hidden?: boolean;
}

/** A soft light from what its layer draws: its coverage, or for an inner
 * glow the clear around it, grown by `spread` percent of `size` and blurred
 * by the rest, in `color` at `opacity`. An outer glow lies beneath the layer
 * and around it; an inner one over it, along the inside of its edge. */
export interface LayerGlow {
  size: number;
  /** Whole percent from 0 to 100. */
  spread: number;
  /** `#rrggbb`. */
  color: string;
  opacity: number;
  /** Switched off: drawn as nothing, its values kept. */
  hidden?: boolean;
}

/** What a blur does at the edge of what its layer draws: `soft` spreads it
 * past the edge, `keep` holds the layer's own coverage. */
export const BLUR_EDGES = ["soft", "keep"] as const;
export type BlurEdges = (typeof BLUR_EDGES)[number];

/** Its layer's pixels blurred by `radius`, a Gaussian's standard deviation in
 * pixels, before its other effects draw. In normal blending it fades in from
 * the layer, taking its place at full opacity; in any other mode it draws
 * over the layer. */
export interface LayerBlur {
  radius: number;
  edges: BlurEdges;
  /** 0 to 1. Absent is 1. */
  opacity?: number;
  /** Absent is normal. */
  blend?: BlendMode;
  /** Switched off: drawn as nothing, its values kept. */
  hidden?: boolean;
}

/** The effects an image, a text layer, a shape or a group draws, one of
 * each. */
export interface LayerEffects {
  blur?: LayerBlur;
  stroke?: LayerStroke;
  innerGlow?: LayerGlow;
  outerGlow?: LayerGlow;
  shadow?: LayerShadow;
}

/** Each effect, in the order a layer draws them. */
export const EFFECT_KEYS = ["blur", "innerGlow", "stroke", "outerGlow", "shadow"] as const;

/** The widest stroke, the largest blur and glow the file takes: a browser
 * draws no wider a dilation. A shadow's distance keeps to the same reach. */
export const EFFECT_LIMITS = { strokeWidth: 250, blur: 250, distance: 250, glow: 250 } as const;

export const REPLACEMENT_FITS = ["crop", "fit", "fill", "stretch"] as const;
export const DEFAULT_IMAGE_FIT = "crop";
export type ReplacementFit = (typeof REPLACEMENT_FITS)[number];
export const REPLACEMENT_ANCHORS = {
  "top-left": [0, 0],
  top: [0.5, 0],
  "top-right": [1, 0],
  left: [0, 0.5],
  center: [0.5, 0.5],
  right: [1, 0.5],
  "bottom-left": [0, 1],
  bottom: [0.5, 1],
  "bottom-right": [1, 1],
} as const;
export type ReplacementAlign = keyof typeof REPLACEMENT_ANCHORS;

/** X and Y place a free image or offset an aligned image from its anchor.
 * The saved dimensions give standalone HTML the source size for scaling. */
/** A layer drawn from a file that others may change. */
interface LinkedSource {
  /** The SHA-256 of the file as it was when last accepted, as hex. Another
   * value than the file's own means it changed since. */
  srcDigest?: string;
}

export interface CanvasImageLayer extends LayerFields, LayerEffects, LayerAdjustments, LinkedSource {
  kind?: "image";
  /** The image's path as the file writes it, read from the canvas's folder. */
  src: string;
  x: number;
  y: number;
  rotation?: number;
  /** Set together, or neither. */
  width?: number;
  height?: number;
  replacementFit?: ReplacementFit;
  replacementAlign?: ReplacementAlign;
  scaleX?: number;
  scaleY?: number;
  /** Infinite bounds depend on the drawing. Keep the reference size fixed
   * so refitting the canvas cannot recursively resize the image. */
  scaleCanvas?: Size;
  /** What makes it a box, or a plate cut to the picture's own outline. */
  extrusion?: LayerExtrusion;
}

/** Layers drawn as one. A pass-through group's layers blend with what lies
 * beneath the group, which holds only at full opacity and normal blending;
 * otherwise a group is isolated. */
export interface CanvasGroup extends LayerFields, LayerEffects, LayerAdjustments {
  kind: "group";
  isolation: "isolate" | "pass-through";
  /** Top first. */
  layers: CanvasLayer[];
}

/** How a text layer's lines line up in its box. */
export const TEXT_ALIGNS = ["left", "center", "right"] as const;
export type TextAlign = (typeof TEXT_ALIGNS)[number];

/** Text set in a font, its box's top left corner at `x`, `y`: `width` wide
 * with lines breaking to fit, or without one as wide as its longest line. */
export interface CanvasTextLayer extends LayerFields, LayerEffects, LayerAdjustments, TextWeight {
  kind: "text";
  text: string;
  x: number;
  y: number;
  rotation?: number;
  width?: number;
  /** A font file's path as the file writes it, read from the canvas's
   * folder as an image's is. */
  font?: string;
  /** An installed font's family, drawn when no font file is set or found. */
  fontFamily?: string;
  /** In pixels. */
  size: number;
  /** A multiple of the size. */
  lineHeight: number;
  /** Space after each character, in thousandths of an em; absent is 0. */
  tracking?: number;
  /** `#rrggbb`. */
  color: string;
  align: TextAlign;
  /** What makes its letters solid. */
  extrusion?: LayerExtrusion;
}

/** What a text layer's file leaves out takes. */
export const TEXT_DEFAULTS = { size: 48, lineHeight: 1.2, color: "#000000", align: "left" } as const;

/** The tracking a text layer may set, in thousandths of an em. */
export const TEXT_LIMITS = { tracking: { min: -1000, max: 10000 } } as const;

/** A shape stretched to its box, whose top left corner is at `x`, `y`. A line
 * is placed by its ends, and never turned. */
export interface CanvasShapeLayer extends LayerFields, LayerEffects, LayerAdjustments, CanvasShape {
  kind: "shape";
  x: number;
  y: number;
  rotation?: number;
  /** Its fill and visible stroke form one solid. */
  extrusion?: LayerExtrusion;
}

/** A 3D model shown through a snapshot of it, a PNG the canvas owns. Every
 * drawing stretches that snapshot to the box; only a host that draws 3D reads
 * the model, to make a new one. */
export interface CanvasObjectLayer extends LayerFields, LayerEffects, LayerAdjustments, ObjectShading {
  kind: "object";
  /** The model's path as the file writes it, read from the canvas's folder. */
  model: string;
  /** The snapshot's path, read the same way. */
  snapshot: string;
  /** What the snapshot was drawn from. One that no longer matches says the
   * snapshot is out of date. */
  mark?: string;
  x: number;
  y: number;
  /** Equal, so no turn of the object changes its box. */
  width: number;
  height: number;
  rotation?: number;
  view: ObjectView;
  /** Used in place of the canvas's light, unless switched off. */
  light?: OwnLight;
  groundShadow?: GroundShadow;
}

/** A text layer drawn as its snapshot. */
export type CanvasSolidText = CanvasTextLayer & { extrusion: LayerExtrusion };

/** A shape layer drawn as its snapshot. */
export type CanvasSolidShape = CanvasShapeLayer & { extrusion: LayerExtrusion };

/** A layer that draws a picture file: an image's own, or a snapshot. */
export type CanvasPictureLayer = CanvasImageLayer | CanvasObjectLayer | CanvasSolidText | CanvasSolidShape;

/** A gradient over the whole canvas. It has no box: it follows the canvas's
 * size, and never sets an infinite one's. */
export interface CanvasGradientLayer extends LayerFields {
  kind: "gradient";
  gradient: LayerGradient;
}

/** One color over the whole canvas, clear parts included, with no box as a
 * gradient has none. */
export interface CanvasSolidLayer extends LayerFields {
  kind: "solid";
  /** `#rrggbb`. */
  color: string;
}

/** A layer that fills the canvas whatever lies beneath it. */
export type CanvasFillLayer = CanvasGradientLayer | CanvasSolidLayer;

/** The filter functions an adjustment applies alone, by their CSS names. */
export const ADJUSTMENT_FILTERS = ["grayscale", "sepia", "invert"] as const;
export type AdjustmentFilter = (typeof ADJUSTMENT_FILTERS)[number];

/** What lies beneath it, up to its nearest isolated group or the canvas,
 * changed by one filter function, `amount` in percent. */
export interface CanvasFilterLayer extends LayerFields {
  kind: "adjustment";
  filter: AdjustmentFilter;
  amount: number;
}

/** What lies beneath it, as a filter's, through `brightness()` then
 * `contrast()`, each amount in percent. */
export interface CanvasBrightnessContrastLayer extends LayerFields {
  kind: "adjustment";
  filter: "brightness-contrast";
  brightness: number;
  contrast: number;
}

/** What lies beneath it, as a filter's, turned in hue and scaled in
 * saturation, then lightened or darkened: `hue` in degrees, `saturation` and
 * `lightness` from -100 to 100, each 0 changing nothing. */
export interface CanvasHueSaturationLayer extends LayerFields {
  kind: "adjustment";
  filter: "hue-saturation";
  hue: number;
  saturation: number;
  lightness: number;
}

/** The ends of a hue and saturation's values. */
export const HUE_SATURATION_LIMITS = {
  hue: { min: -180, max: 180 },
  saturation: { min: -100, max: 100 },
  lightness: { min: -100, max: 100 },
} as const;

/** What lies beneath it, as a filter's, looked up in a LUT: `lut` is a
 * `.cube` file's path as the file writes it, one of Pragma's looks by name,
 * or empty for none, which changes nothing. */
export interface CanvasLutLayer extends LayerFields, LinkedSource {
  kind: "adjustment";
  filter: "lut";
  lut: string;
}

export interface CanvasCurvesLayer extends LayerFields {
  kind: "adjustment";
  filter: "curves";
  curves: Curves;
}

export interface CanvasLevelsLayer extends LayerFields {
  kind: "adjustment";
  filter: "levels";
  levels: Levels;
}

export interface CanvasChannelMixerLayer extends LayerFields {
  kind: "adjustment";
  filter: "channel-mixer";
  mixer: ChannelMixer;
}

export interface CanvasColorGradingLayer extends LayerFields {
  kind: "adjustment";
  filter: "color-grading";
  grading: ColorGrading;
}

export interface CanvasVignetteLayer extends LayerFields {
  kind: "adjustment";
  filter: "vignette";
  vignette: Vignette;
}

export interface CanvasFilmLayer extends LayerFields {
  kind: "adjustment";
  filter: "film";
  film: LayerFilm;
}

export type CanvasAdjustmentLayer =
  | CanvasFilterLayer
  | CanvasBrightnessContrastLayer
  | CanvasHueSaturationLayer
  | CanvasLutLayer
  | CanvasCurvesLayer
  | CanvasLevelsLayer
  | CanvasChannelMixerLayer
  | CanvasColorGradingLayer
  | CanvasFilmLayer
  | CanvasVignetteLayer;

type TableLook = Pick<CanvasCurvesLayer, "filter" | "curves"> | Pick<CanvasLevelsLayer, "filter" | "levels">;

/** A look CSS draws as written, with filter functions. */
export type FunctionLook =
  | Pick<CanvasFilterLayer, "filter" | "amount">
  | Pick<CanvasBrightnessContrastLayer, "filter" | "brightness" | "contrast">;

type MixerLook = Pick<CanvasChannelMixerLayer, "filter" | "mixer">;

type VignetteLook = Pick<CanvasVignetteLayer, "filter" | "vignette">;

/** Every pixel's color replaced with one, its alpha kept. A look of a layer's
 * own alone: over the whole canvas, a color is a solid layer. */
export interface SolidColorLook {
  filter: "solid-color";
  /** `#rrggbb`. */
  color: string;
}

type HueSaturationLook = Pick<CanvasHueSaturationLayer, "filter" | "hue" | "saturation" | "lightness">;

export type AdjustmentLook =
  | FunctionLook
  | HueSaturationLook
  | Pick<CanvasLutLayer, "filter" | "lut">
  | SolidColorLook
  | Pick<CanvasFilmLayer, "filter" | "film">
  | Pick<CanvasColorGradingLayer, "filter" | "grading">
  | MixerLook
  | VignetteLook
  | TableLook;

/** A look an adjustment layer can have. */
export type AdjustmentLayerLook = Exclude<AdjustmentLook, SolidColorLook>;

/** A look whose values `data-settings` holds: every one but a LUT, which is a
 * file or one of Pragma's looks. */
type SettingsLook = Exclude<AdjustmentLayerLook, Pick<CanvasLutLayer, "filter" | "lut">>;

/** One of a layer's own adjustments: a look its pixels go through, as an
 * adjustment layer's goes through what lies beneath it. Switched off, it
 * draws as nothing and keeps its values. */
export type LayerAdjustment = AdjustmentLook & { hidden?: boolean };

/** The adjustments an image, a text layer, a shape or a group draws its own
 * pixels through, in order, before its effects. */
export interface LayerAdjustments {
  adjustments?: LayerAdjustment[];
}

/** A layer the reader can locate but can't draw. Its original element
 * moves whole and is never interpreted as a supported layer. */
export interface UnsupportedLayer extends LayerFields {
  kind: "unsupported";
  readonly problem: string;
  readonly key: number;
  readonly markup: string;
  /** Links in the element and any layers inside it still hold their files. */
  readonly references: readonly LayerReference[];
}

interface LayerReference {
  kind: "picture" | "font" | "lut";
  path: string;
}

export type CanvasLayer =
  | CanvasImageLayer
  | CanvasTextLayer
  | CanvasShapeLayer
  | CanvasObjectLayer
  | CanvasFillLayer
  | CanvasGroup
  | UnsupportedLayer
  | CanvasAdjustmentLayer;

export interface CanvasFile {
  version: string;
  /** The `<title>`. */
  name?: string;
  metadata: MetadataEntry[];
  width: number;
  height: number;
  /** The pixels per inch it prints at, which change no pixel. */
  ppi?: number;
  /** Its size follows what its layers draw, which every save refits. */
  infinite?: true;
  /** What lights its objects and the layers given depth. Absent is
   * `DEFAULT_LIGHT`. */
  light?: ObjectLight;
  /** Top layer first. */
  layers: CanvasLayer[];
  /** Why this host can't safely patch the file. */
  readOnly?: string;
}

/** What a save changes: the size, the resolution and the layers, top first. */
export interface CanvasEdit {
  width: number;
  height: number;
  /** Left out keeps the file's resolution; null clears it. */
  ppi?: number | null;
  /** Left out keeps the file's extent. The writer refits nothing: the
   * caller hands it the size and layers an infinite canvas's bounds give. */
  infinite?: boolean;
  /** Left out keeps the file's light. The file holds one only while a layer
   * is an object or has depth, so a canvas without any stays open to hosts
   * that know none. */
  light?: ObjectLight;
  layers: readonly CanvasLayer[];
}

/** The size a blank canvas takes. */
export const DEFAULT_CANVAS_SIZE = { width: 1920, height: 1080 } as const;

/** The stylesheet every canvas carries, so the file draws its layers in a
 * browser. Each layer's own numbers are its inline `style`. */
export const CANVAS_STYLESHEET = [
  'ol[data-role="layers"] { position: relative; overflow: hidden; margin: 0; padding: 0; list-style: none; isolation: isolate; }',
  'ol[data-role="layers"] ol { margin: 0; padding: 0; list-style: none; }',
  'ol[data-role="layers"] li { position: absolute; left: 0; top: 0; margin: 0; padding: 0; }',
  'ol[data-role="layers"] li > img { display: block; max-width: none; }',
  'ol[data-role="layers"] li[data-type="text"] { white-space: pre-line; font-weight: 400; font-style: normal; font-synthesis: none; font-feature-settings: normal; font-variation-settings: normal; letter-spacing: normal; word-spacing: normal; text-transform: none; text-indent: 0; }',
].join("\n");

const LAYER_TYPES = new Set(["image", "text", "shape", "object", "gradient", "solid", "group"]);
const SETTINGS_TYPES = [
  ...ADJUSTMENT_FILTERS,
  "brightness-contrast",
  "hue-saturation",
  "levels",
  "curves",
  "channel-mixer",
  "color-grading",
  "vignette",
  "film",
] as const satisfies readonly SettingsLook["filter"][];
const ADJUSTMENT_TYPES: ReadonlySet<string> = new Set<AdjustmentLayerLook["filter"]>([...SETTINGS_TYPES, "lut"]);
const LIST_ATTRIBUTES = new Set(["data-role", "data-width", "data-height", "data-ppi", "data-extent", "data-light"]);
const EXTENTS = new Set(["fixed", "infinite"]);
// What `data-extrusion` needs or takes beside it, read with it alone.
const EXTRUSION_ATTRIBUTES = [
  "data-view",
  "data-light",
  "data-ground-shadow",
  "data-snapshot",
  "data-snapshot-mark",
  "data-snapshot-box",
];
const LAYER_ATTRIBUTES = new Set([
  "data-id",
  "data-type",
  "data-name",
  "data-src",
  "data-src-digest",
  "data-x",
  "data-y",
  "data-width",
  "data-height",
  "data-replacement-fit",
  "data-replacement-align",
  "data-scale-x",
  "data-scale-y",
  "data-scale-canvas",
  "data-rotation",
  "data-opacity",
  "data-visibility",
  "data-lock",
  "data-label-color",
  "data-blend",
  "data-extrusion",
  ...EXTRUSION_ATTRIBUTES,
  "data-blur",
  "data-stroke",
  "data-inner-glow",
  "data-outer-glow",
  "data-shadow",
  "data-adjust",
  ...MASK_ATTRIBUTES,
]);
const TEXT_ATTRIBUTES = new Set([
  "data-id",
  "data-type",
  "data-name",
  "data-x",
  "data-y",
  "data-width",
  "data-rotation",
  "data-opacity",
  "data-visibility",
  "data-lock",
  "data-label-color",
  "data-blend",
  "data-font",
  "data-font-family",
  "data-weight",
  "data-size",
  "data-line-height",
  "data-tracking",
  "data-color",
  "data-align",
  "data-extrusion",
  ...EXTRUSION_ATTRIBUTES,
  "data-blur",
  "data-stroke",
  "data-inner-glow",
  "data-outer-glow",
  "data-shadow",
  "data-adjust",
  ...MASK_ATTRIBUTES,
]);
const SHAPE_ATTRIBUTES = new Set([
  "data-id",
  "data-type",
  "data-name",
  "data-shape",
  "data-x",
  "data-y",
  "data-width",
  "data-height",
  "data-rotation",
  "data-color",
  "data-gradient",
  "data-opacity",
  "data-visibility",
  "data-lock",
  "data-label-color",
  "data-blend",
  "data-extrusion",
  ...EXTRUSION_ATTRIBUTES,
  "data-blur",
  "data-stroke",
  "data-inner-glow",
  "data-outer-glow",
  "data-shadow",
  "data-adjust",
  ...MASK_ATTRIBUTES,
]);
const OBJECT_ATTRIBUTES = new Set([
  "data-id",
  "data-type",
  "data-name",
  "data-src",
  "data-x",
  "data-y",
  "data-width",
  "data-height",
  "data-rotation",
  "data-view",
  "data-light",
  "data-shading",
  "data-ground-shadow",
  "data-snapshot",
  "data-snapshot-mark",
  "data-opacity",
  "data-visibility",
  "data-lock",
  "data-label-color",
  "data-blend",
  "data-blur",
  "data-stroke",
  "data-inner-glow",
  "data-outer-glow",
  "data-shadow",
  "data-adjust",
  ...MASK_ATTRIBUTES,
]);
// Each taken by the shapes that have the setting alone. No shape has both of
// the corner settings, which share one attribute.
const SHAPE_SETTING_ATTRIBUTES: Record<ShapeSetting, string> = {
  cornerRadii: "data-corner-radius",
  cornerRadius: "data-corner-radius",
  sides: "data-sides",
  points: "data-points",
  innerRadius: "data-inner-radius",
  direction: "data-direction",
  thickness: "data-thickness",
  lineStyle: "data-line-style",
  arrowheads: "data-arrowheads",
  path: "data-path",
};
const FILL_ATTRIBUTES = [
  "data-id",
  "data-type",
  "data-name",
  "data-opacity",
  "data-visibility",
  "data-lock",
  "data-label-color",
  "data-blend",
  ...MASK_ATTRIBUTES,
];
const GRADIENT_ATTRIBUTES = new Set(["data-gradient", ...FILL_ATTRIBUTES]);
const SOLID_ATTRIBUTES = new Set(["data-color", ...FILL_ATTRIBUTES]);
const ADJUSTMENT_ATTRIBUTES = new Set(["data-settings", ...FILL_ATTRIBUTES]);
const LUT_ATTRIBUTES = new Set(["data-src", "data-src-digest", "data-look", ...FILL_ATTRIBUTES]);
const GROUP_ATTRIBUTES = new Set([
  "data-id",
  "data-type",
  "data-name",
  "data-opacity",
  "data-visibility",
  "data-lock",
  "data-label-color",
  "data-blend",
  "data-isolation",
  "data-blur",
  "data-stroke",
  "data-inner-glow",
  "data-outer-glow",
  "data-shadow",
  "data-adjust",
  ...MASK_ATTRIBUTES,
]);
const INTEGER = /^-?\d+$/;
const POSITIVE = /^[1-9]\d*$/;
const OPACITY = /^(?:0|1|0?\.\d+|[01]\.\d*)$/;
const VISIBILITY = /^(?:visible|hidden)$/;
const LOCK = /^(?:unlocked|locked)$/;
const BLEND = new RegExp(`^(?:${BLEND_MODES.join("|")})$`);
const ISOLATION = /^(?:isolate|pass-through)$/;
const DECIMAL = /^(?:\d+(?:\.\d*)?|\.\d+)$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const FILL = /^(?:none|#[0-9a-fA-F]{6})$/;
const SHAPE = new RegExp(`^(?:${SHAPES.join("|")})$`);
const DIRECTION = new RegExp(`^(?:${Object.keys(LINE_DIRECTIONS).join("|")})$`);
const LINE_STYLE = new RegExp(`^(?:${LINE_STYLES.join("|")})$`);
const ARROWHEAD = new RegExp(`^(?:${ARROWHEADS.join("|")})$`);
const ALIGN = new RegExp(`^(?:${TEXT_ALIGNS.join("|")})$`);
const REPLACEMENT_FIT = new RegExp(`^(?:${REPLACEMENT_FITS.join("|")})$`);
const REPLACEMENT_ALIGN = new RegExp(`^(?:${Object.keys(REPLACEMENT_ANCHORS).join("|")})$`);
const WHOLE = /^\d+$/;
const POSITION = new RegExp(`^(?:${STROKE_POSITIONS.join("|")})$`);
const EDGES = new RegExp(`^(?:${BLUR_EDGES.join("|")})$`);
// No dot, so a Flow's pin id, the layer's id, a dot and what the pin sets,
// splits one way only.
const LAYER_ID = /^[A-Za-z0-9_-]{1,64}$/;
// A filter function as CSS writes it: an amount as a number or a percentage.
// Brightness and contrast come only as a pair, in that order: either alone
// is a value this host can't draw.
const AMOUNT = String.raw`(\d+(?:\.\d*)?|\.\d+)(%?)`;
const AMOUNT_FILTER = new RegExp(`^(grayscale|sepia|invert)\\(${AMOUNT}\\)$`);
const BRIGHTNESS_CONTRAST = new RegExp(`^brightness\\(${AMOUNT}\\)\\s+contrast\\(${AMOUNT}\\)$`);
const HUE_SATURATION = /^\s*(-?\d+)\s+(-?\d+)\s+(-?\d+)\s*$/;

interface LayerSource {
  start: number;
  end: number;
  tag: StartTag;
  image?: StartTag;
  /** A shape's drawing. */
  svg?: { start: number; end: number };
  /** A group's own list of layers. */
  list?: ListSource;
  /** A text layer's text, as written. */
  text?: { start: number; end: number };
  /** Where an `<img>`, an `<svg>` or a group's list goes when the layer has
   * none. */
  contentEnd: number;
  /** The start and end tags of the two boxes a mask draws in. */
  boxes?: { open: { start: number; end: number }; close: { start: number; end: number } };
}

interface ListSource {
  tag: StartTag;
  contentStart: number;
  contentEnd: number;
  /** The layers listed in it, its groups' own not included. */
  layers: LayerSource[];
}

/** A canvas as read, with what a save patches. */
export interface ParsedCanvas extends CanvasFile {
  readonly html: string;
  /** Document issues that prevent writes and problems confined to a layer. */
  readonly problems: readonly string[];
  /** The names of the layers this host can't draw, which a picture leaves
   * out and an export names. */
  readonly undrawn: readonly string[];
  readonly source?: {
    list: ListSource;
    /** Every layer's element, by its key. */
    layers: LayerSource[];
    style?: { start: number; end: number };
    /** The font faces' `<style data-role="fonts">`. */
    fonts?: { start: number; end: number };
    /** The adjustments' `<svg data-role="filters">`. */
    filters?: { start: number; end: number };
    /** The `<dl data-role="metadata">`. */
    metadata?: { start: number; end: number };
    /** Where the layer list's element ends. */
    listEnd: number;
    /** Where a missing head can be inserted. */
    headAt: number;
    headEnd?: number;
  };
}

/** The canvas format version this build writes. */
export const CANVAS_FORMAT_VERSION = "0.5";

/** How a canvas's format version stands to the target. Below
 * 1.0 a new minor can break, so minors are compared too. 1.x, which a file
 * naming no version has, is an older format than 0.5. One that isn't a number
 * is taken for this build's own, so a typo never locks a canvas. */
export function canvasVersionAge(version: string, target = CANVAS_FORMAT_VERSION): "older" | "current" | "newer" {
  const [major, minor] = version.split(".").map((part) => Number.parseInt(part, 10));
  if (!Number.isInteger(major)) return "current";
  if (major > 0) return major === 1 ? "older" : "newer";
  const [, own] = target.split(".").map(Number);
  if (minor > own) return "newer";
  return minor < own ? "older" : "current";
}

/** Why a canvas can't be saved, as documentLockFor says it of the documents
 * that share a version. */
export function canvasLockFor(canvas: ParsedCanvas | undefined): DocumentLock | undefined {
  if (!canvas) return "unreadable";
  if (canvasVersionAge(canvas.version) === "newer") return "newer-format";
  return canvas.readOnly === undefined ? undefined : "unsupported-content";
}

/** Reads a canvas: blank text is a new, empty one; non-blank text that isn't
 * a canvas is undefined, never an empty canvas, which a save would write
 * over it (docs/protocol.md's "Reading and write protection"). */
export function parseCanvasFile(html: string): ParsedCanvas | undefined {
  return parseCanvasFileAtVersion(html, CANVAS_FORMAT_VERSION);
}

/** A migration checks its output against its own target even if another
 * migration would take it further. Editor writes use the build's format. */
export function parseCanvasFileAtVersion(html: string, target: string): ParsedCanvas | undefined {
  if (!html.trim())
    return {
      version: target,
      metadata: [],
      ...DEFAULT_CANVAS_SIZE,
      layers: [],
      html,
      problems: [],
      undrawn: [],
    };
  let root: HTMLElement;
  try {
    root = parse(html);
  } catch {
    return undefined;
  }
  const page = root.querySelector("html");
  if (page?.getAttribute("data-format") !== "canvas") return undefined;
  const version = page.getAttribute("data-format-version") || "1.0";
  const name = root.querySelector("head > title")?.textContent.trim() || undefined;
  const metadata = readMetadataBlock(root);
  const found = root.querySelector("head");
  const head = written(html, found) ? found : undefined;
  const styles = (head?.childNodes ?? []).filter(
    (node): node is HTMLElement => isElement(node) && node.tagName === "STYLE",
  );
  const style = styles.find((each) => each.getAttribute("data-role") === undefined);
  const fonts = styles.find((each) => each.getAttribute("data-role") === "fonts");

  const list = root.querySelector('ol[data-role="layers"]');
  if (!list) {
    const readOnly = "It has no layer list.";
    return {
      version,
      name,
      metadata,
      width: 0,
      height: 0,
      layers: [],
      readOnly,
      html,
      problems: [readOnly],
      undrawn: [],
    };
  }

  const listTag = readStartTag(html, list.range[0]);
  const problems: string[] = [];
  const age = canvasVersionAge(version, target);
  if (age === "newer") problems.push(`It is format version ${version}, newer than this Pragma writes.`);
  if (age === "older") {
    problems.push("It is in an older canvas format. Pragma 0.7.1 and 0.7.2 can update it.");
  }
  const unknownOnList = listTag.attributes.find((a) => a.name.startsWith("data-") && !LIST_ATTRIBUTES.has(a.name));
  if (unknownOnList)
    problems.push(`Its layer list uses ${unknownOnList.name}, which this version of Pragma can't draw.`);
  const width = value(listTag, "data-width");
  const height = value(listTag, "data-height");
  if (!POSITIVE.test(width ?? "") || !POSITIVE.test(height ?? ""))
    problems.push("Its size isn't two whole numbers of pixels.");
  const ppi = value(listTag, "data-ppi")?.trim();
  if (ppi !== undefined && !POSITIVE.test(ppi))
    problems.push(`Its layer list sets data-ppi to "${ppi}", which this version of Pragma can't read.`);
  const extent = value(listTag, "data-extent");
  if (extent !== undefined && !EXTENTS.has(extent))
    problems.push(`Its layer list sets data-extent to "${extent}", which this version of Pragma can't draw.`);
  const lit = value(listTag, "data-light");
  const light = lit === undefined ? undefined : parseLight(lit);
  if (lit !== undefined && !light)
    problems.push(`Its layer list sets data-light to "${lit}", which this version of Pragma can't draw.`);

  const undrawn: string[] = [];
  const sources: LayerSource[] = [];
  let readOnly = problems[0];
  const block = (problem: string) => {
    readOnly ??= problem;
    problems.push(problem);
  };
  const read = readList(html, list, { problems, undrawn, sources, block });
  const outsideList = (node: HTMLElement) => node.range[0] < list.range[0] || node.range[0] >= list.range[1];
  const svg = root.querySelectorAll('svg[data-role="filters"]').find(outsideList);
  const filters = written(html, svg) ? svg : undefined;
  const dl = root.querySelectorAll("dl[data-role=metadata]").find(outsideList);
  const metadataList = written(html, dl) ? dl : undefined;

  return {
    version,
    name,
    metadata,
    width: Number(width) || 0,
    height: Number(height) || 0,
    ...(ppi !== undefined && POSITIVE.test(ppi) ? { ppi: Number(ppi) } : {}),
    ...(extent === "infinite" ? { infinite: true as const } : {}),
    ...(light && !isDefaultLight(light) ? { light } : {}),
    layers: read.layers,
    readOnly,
    problems,
    html,
    undrawn,
    source: {
      list: read.list,
      layers: sources,
      style: style && { start: style.range[0], end: style.range[1] },
      fonts: fonts && { start: fonts.range[0], end: fonts.range[1] },
      filters: filters && { start: filters.range[0], end: filters.range[1] },
      metadata: metadataList && { start: metadataList.range[0], end: metadataList.range[1] },
      listEnd: list.range[1],
      headAt: readStartTag(html, page.range[0]).end,
      headEnd:
        head && (closingTagStart(html, readStartTag(html, head.range[0]).end, head.range[1], "head") ?? head.range[1]),
    },
  };
}

function groupListProblem(tag: StartTag): string | undefined {
  const unknown = tag.attributes.find((a) => a.name.startsWith("data-"));
  return unknown && `A group's layer list uses ${unknown.name}, which this version of Pragma can't draw.`;
}

// A list's layers, each element's key its place among every layer element
// in the file, a group's before its own layers'. What can't be drawn is
// named in `found`, and a group that can't be drawn isn't read into.
function readList(
  html: string,
  list: HTMLElement,
  found: { problems: string[]; undrawn: string[]; sources: LayerSource[]; block: (problem: string) => void },
): { list: ListSource; layers: CanvasLayer[] } {
  const tag = readStartTag(html, list.range[0]);
  const listEnd = closingTagStart(html, tag.end, list.range[1], "ol");
  if (listEnd === undefined) found.block("A layer list leaves out its </ol> end tag.");
  const problem = found.sources.length && groupListProblem(tag);
  if (problem) found.block(problem);
  const source: ListSource = {
    tag,
    contentStart: tag.end,
    contentEnd: listEnd ?? list.range[1],
    layers: [],
  };
  const layers: CanvasLayer[] = [];
  for (const item of list.childNodes.filter((node): node is HTMLElement => isElement(node) && node.tagName === "LI")) {
    const key = found.sources.length;
    const itemTag = readStartTag(html, item.range[0]);
    const closed = closingTagStart(html, itemTag.end, item.range[1], "li");
    const boxes = closed === undefined ? undefined : maskBoxes(html, item);
    const holder = boxes?.holder ?? item;
    const img = holder.childNodes.find((node): node is HTMLElement => isElement(node) && node.tagName === "IMG");
    const svg = holder.childNodes.find((node): node is HTMLElement => isElement(node) && node.tagName === "SVG");
    const contentStart = boxes?.open.end ?? itemTag.end;
    const contentEnd = boxes?.close.start ?? closed ?? item.range[1];
    const layer: LayerSource = {
      start: item.range[0],
      end: item.range[1],
      tag: itemTag,
      image: img && readStartTag(html, img.range[0]),
      svg: svg && { start: svg.range[0], end: svg.range[1] },
      contentEnd,
      text: { start: contentStart, end: contentEnd },
      ...(boxes ? { boxes: { open: boxes.open, close: boxes.close } } : {}),
    };
    found.sources.push(layer);
    source.layers.push(layer);
    const marked = holder.childNodes.some(isElement);
    const read = readLayer(
      itemTag,
      key,
      closed === undefined ? undefined : decodeHTML(html.slice(contentStart, contentEnd)).replace(/\r\n?/g, "\n"),
      marked,
    );
    const id = value(itemTag, "data-id");
    if ("problem" in read) {
      if (closed === undefined) found.block(read.problem);
      else found.problems.push(read.problem);
      found.undrawn.push(read.name);
      const references = layerReferences(itemTag);
      let locked = value(itemTag, "data-lock")?.trim() === "locked";
      for (const node of item.querySelectorAll("ol, li")) {
        const nested = readStartTag(html, node.range[0]);
        const name = node.tagName.toLowerCase();
        if (closingTagStart(html, nested.end, node.range[1], name) === undefined)
          found.block(`Layer "${read.name}" leaves out a </${name}> end tag.`);
        if (name === "li") {
          locked ||= value(nested, "data-lock")?.trim() === "locked";
          references.push(...layerReferences(nested));
        } else {
          const problem = groupListProblem(nested);
          if (problem) found.block(problem);
        }
      }
      layers.push({
        kind: "unsupported",
        key,
        ...(id && LAYER_ID.test(id) ? { id } : {}),
        name: read.name,
        opacity: 1,
        ...(locked ? { locked: true } : {}),
        ...(value(itemTag, "data-visibility")?.trim() === "hidden" ? { hidden: true } : {}),
        problem: read.problem,
        markup: html.slice(layer.start, layer.end),
        references,
      });
      continue;
    }
    if (read.kind === "group") {
      const inner = holder.childNodes.find((node): node is HTMLElement => isElement(node) && node.tagName === "OL");
      if (inner) {
        const within = readList(html, inner, found);
        layer.list = within.list;
        read.layers = within.layers;
      }
    }
    layers.push(id === undefined ? read : { ...read, id });
  }
  return { list: source, layers };
}

// The two boxes a layer's content is drawn in while it has a mask, and the
// inner one's element: derived, so read through. Anything else written beside
// or between them leaves the layer's content as it is.
function maskBoxes(html: string, item: HTMLElement) {
  const sole = (parent: HTMLElement): HTMLElement | undefined => {
    const [only, ...others] = parent.childNodes.filter((node) => isElement(node) || node.textContent.trim() !== "");
    return isElement(only) && only.tagName === "DIV" && !others.length ? only : undefined;
  };
  const outer = sole(item);
  const holder = outer?.getAttribute("data-role") === "mask" ? sole(outer) : undefined;
  if (!outer || !holder) return undefined;
  const open = { start: outer.range[0], end: readStartTag(html, holder.range[0]).end };
  const start = closingTagStart(html, open.end, holder.range[1], "div");
  if (start === undefined || closingTagStart(html, holder.range[1], outer.range[1], "div") === undefined)
    return undefined;
  return { holder, open, close: { start, end: outer.range[1] } };
}

// A layer's element as a layer, or why the host can't draw it, with the
// name it goes by. A group's layers are read apart; `content` is what a text
// layer says, undefined when its end tag is left out, and `marked` whether
// elements sit in it.
function readLayer(
  tag: StartTag,
  key: number,
  content: string | undefined,
  marked: boolean,
): CanvasLayer | { problem: string; name: string } {
  const named = value(tag, "data-name");
  const src = value(tag, "data-src")?.trim();
  const type = value(tag, "data-type")?.trim();
  const fallback = type === "text" ? textName(content ?? "") : src ? imageName(src) : undefined;
  const name = named || fallback || `Layer ${key + 1}`;
  const label = named ? `Layer "${named}"` : `Layer ${key + 1}`;
  const refuse = (problem: string) => ({ problem, name });
  // The parser ends such an element at its start tag, so its content and
  // where the next layer starts aren't known.
  if (content === undefined) return refuse(`${label} leaves out its </li> end tag.`);
  if (type !== undefined && !LAYER_TYPES.has(type) && !ADJUSTMENT_TYPES.has(type)) {
    return refuse(`${label} is a ${type} layer, which this version of Pragma can't draw.`);
  }
  const id = value(tag, "data-id");
  if (id !== undefined && !LAYER_ID.test(id)) {
    return refuse(`${label} sets data-id to "${id}", which this version of Pragma can't read.`);
  }
  const { mask, problem } = readMask((attribute) => value(tag, attribute));
  if (problem) return refuse(maskProblem(tag, label, problem));
  const read = readType(tag, key, { named, name, label, refuse, content, marked, type, src });
  return mask && !("problem" in read) ? { ...read, mask } : read;
}

function maskProblem(tag: StartTag, label: string, attribute: string): string {
  const written = value(tag, attribute);
  if (written === undefined)
    return `${label} sets data-mask without ${attribute}, which this version of Pragma can't draw.`;
  if (value(tag, "data-mask") === undefined) {
    return `${label} sets ${attribute} without data-mask, which this version of Pragma can't draw.`;
  }
  return `${label} sets ${attribute} to "${written}", which this version of Pragma can't draw.`;
}

// What a layer's element says as its type, or why the host can't draw it.
function readType(
  tag: StartTag,
  key: number,
  read: {
    named: string | undefined;
    name: string;
    label: string;
    refuse: (problem: string) => { problem: string; name: string };
    content: string;
    marked: boolean;
    type: string | undefined;
    src: string | undefined;
  },
): CanvasLayer | { problem: string; name: string } {
  const { named, name, label, refuse, content, marked, type, src } = read;
  if (type === "lut") return readLut(tag, key, { name, label, refuse, marked });
  const settings = SETTINGS_TYPES.find((each) => each === type);
  if (settings) return readAdjustment(tag, key, { name, label, refuse, marked, filter: settings });
  if (type === "gradient") return readGradient(tag, key, { name, label, refuse });
  if (type === "solid") return readSolid(tag, key, { name, label, refuse });
  const angle = value(tag, "data-rotation") ?? "0";
  const rotation = Number(angle);
  if (!DECIMAL.test(angle.trim()) || rotation >= 360) {
    return refuse(`${label} sets data-rotation to "${angle}", which this version of Pragma can't draw.`);
  }
  if (type === "text") return readText(tag, key, { name, label, refuse, content, marked, rotation });
  if (type === "shape") return readShape(tag, key, { name, label, refuse, rotation });
  if (type === "object") return readObject(tag, key, { name, label, refuse, rotation });
  const group = type === "group";
  const known = group ? GROUP_ATTRIBUTES : LAYER_ATTRIBUTES;
  const unknown = tag.attributes.find((a) => a.name.startsWith("data-") && !known.has(a.name));
  if (unknown) return refuse(`${label} uses ${unknown.name}, which this version of Pragma can't draw.`);
  if (!group && !src) return refuse(`${label} names no image.`);
  const x = value(tag, "data-x") ?? "0";
  const y = value(tag, "data-y") ?? "0";
  const opacity = value(tag, "data-opacity") ?? "1";
  const visibility = value(tag, "data-visibility") ?? "visible";
  const lock = value(tag, "data-lock") ?? "unlocked";
  const labelColor = value(tag, "data-label-color");
  const blend = value(tag, "data-blend") ?? "normal";
  const isolation = value(tag, "data-isolation") ?? "isolate";
  const width = value(tag, "data-width");
  const height = value(tag, "data-height");
  const scaling = value(tag, "data-replacement-fit")?.trim();
  const fit = scaling === "original" || scaling === "tile" ? undefined : scaling;
  const align = value(tag, "data-replacement-align")?.trim() ?? "center";
  if ((width === undefined) !== (height === undefined)) {
    const [set, unset] = width === undefined ? ["data-height", "data-width"] : ["data-width", "data-height"];
    return refuse(`${label} sets ${set} without ${unset}, which this version of Pragma can't draw.`);
  }
  for (const [attribute, written, valid] of [
    ["data-x", x, INTEGER],
    ["data-y", y, INTEGER],
    ["data-opacity", opacity, OPACITY],
    ["data-visibility", visibility, VISIBILITY],
    ["data-lock", lock, LOCK],
    ["data-label-color", labelColor ?? "#000000", COLOR],
    ["data-blend", blend, BLEND],
    ["data-isolation", isolation, ISOLATION],
    ["data-width", width ?? "1", POSITIVE],
    ["data-height", height ?? "1", POSITIVE],
    ["data-replacement-fit", fit ?? DEFAULT_IMAGE_FIT, REPLACEMENT_FIT],
    ["data-replacement-align", align, REPLACEMENT_ALIGN],
  ] as const) {
    if (!valid.test(written.trim()) || (attribute === "data-opacity" && Number(written) > 1)) {
      return refuse(`${label} sets ${attribute} to "${written}", which this version of Pragma can't draw.`);
    }
  }
  const effects = readEffects(tag, label);
  if ("problem" in effects) return refuse(effects.problem);
  const adjustments = readAdjustments(tag, label);
  if ("problem" in adjustments) return refuse(adjustments.problem);
  const depth = group ? {} : readExtrusion(tag, label);
  if ("problem" in depth) return refuse(depth.problem);
  const fields = {
    name,
    opacity: Number(opacity),
    ...(blend.trim() === "normal" ? {} : { blend: blend.trim() as BlendMode }),
    ...(visibility.trim() === "hidden" ? { hidden: true } : {}),
    ...(lock.trim() === "locked" ? { locked: true } : {}),
    ...labelColorField(tag),
    key,
    ...adjustments,
    ...effects,
  };
  if (group) {
    const mode = isolation.trim() === "pass-through" ? "pass-through" : "isolate";
    return { kind: "group", ...fields, isolation: mode, layers: [] };
  }
  const scaleX = value(tag, "data-scale-x")?.trim();
  const scaleY = value(tag, "data-scale-y")?.trim();
  const reference = value(tag, "data-scale-canvas")?.trim();
  const scaleCanvas = reference?.split(/\s+/).map(Number);
  if (scaleCanvas && (scaleCanvas.length !== 2 || scaleCanvas.some((n) => !Number.isSafeInteger(n) || n < 1))) {
    return refuse(`${label} sets an invalid data-scale-canvas.`);
  }
  for (const [axis, scale] of [
    ["x", scaleX],
    ["y", scaleY],
  ] as const) {
    if (scale !== undefined && (!DECIMAL.test(scale) || !(Number(scale) > 0 && Number(scale) <= 1600000))) {
      return refuse(`${label} sets an invalid data-scale-${axis}.`);
    }
  }
  const scaled = fit || scaleX || scaleY || scaleCanvas || align !== "center";
  if (scaled && width === undefined) {
    return refuse(`${label} needs data-width and data-height for scaling.`);
  }
  const size = width === undefined ? {} : { width: Number(width), height: Number(height) };
  return {
    ...fields,
    name: named ?? imageName(src as string),
    src: src as string,
    ...digestField(tag),
    x: Number(x),
    y: Number(y),
    ...(rotation ? { rotation } : {}),
    ...(scaled ? { replacementFit: (fit ?? DEFAULT_IMAGE_FIT) as ReplacementFit } : {}),
    ...(align === "center" ? {} : { replacementAlign: align as ReplacementAlign }),
    ...(scaleX ? { scaleX: Number(scaleX) } : {}),
    ...(scaleY ? { scaleY: Number(scaleY) } : {}),
    ...(scaleCanvas ? { scaleCanvas: { width: scaleCanvas[0], height: scaleCanvas[1] } } : {}),
    ...size,
    ...depth,
  };
}

// A text layer's element as one, or why the host can't draw it.
function readText(
  tag: StartTag,
  key: number,
  read: {
    name: string;
    label: string;
    refuse: (problem: string) => { problem: string; name: string };
    content: string;
    marked: boolean;
    rotation: number;
  },
): CanvasTextLayer | { problem: string; name: string } {
  const { label, refuse } = read;
  const unknown = tag.attributes.find((a) => a.name.startsWith("data-") && !TEXT_ATTRIBUTES.has(a.name));
  if (unknown) return refuse(`${label} uses ${unknown.name}, which this version of Pragma can't draw.`);
  if (read.marked) return refuse(`${label} holds markup, which this version of Pragma can't draw.`);
  const written = (name: string, fallback: string) => (value(tag, name) ?? fallback).trim();
  const fields = {
    "data-x": written("data-x", "0"),
    "data-y": written("data-y", "0"),
    "data-width": written("data-width", "1"),
    "data-opacity": written("data-opacity", "1"),
    "data-visibility": written("data-visibility", "visible"),
    "data-lock": written("data-lock", "unlocked"),
    "data-label-color": written("data-label-color", "#000000"),
    "data-blend": written("data-blend", "normal"),
    "data-size": written("data-size", String(TEXT_DEFAULTS.size)),
    "data-line-height": written("data-line-height", String(TEXT_DEFAULTS.lineHeight)),
    "data-tracking": written("data-tracking", "0"),
    "data-color": written("data-color", TEXT_DEFAULTS.color),
    "data-align": written("data-align", TEXT_DEFAULTS.align),
  };
  for (const [attribute, valid] of [
    ["data-x", INTEGER],
    ["data-y", INTEGER],
    ["data-width", POSITIVE],
    ["data-opacity", OPACITY],
    ["data-visibility", VISIBILITY],
    ["data-lock", LOCK],
    ["data-label-color", COLOR],
    ["data-blend", BLEND],
    ["data-size", DECIMAL],
    ["data-line-height", DECIMAL],
    ["data-tracking", INTEGER],
    ["data-color", COLOR],
    ["data-align", ALIGN],
  ] as const) {
    const text = fields[attribute];
    const n = Number(text);
    const out =
      attribute === "data-opacity"
        ? n > 1
        : attribute === "data-tracking"
          ? n < TEXT_LIMITS.tracking.min || n > TEXT_LIMITS.tracking.max
          : DECIMAL === valid && !(n > 0);
    if (!valid.test(text) || out) {
      return refuse(
        `${label} sets ${attribute} to "${value(tag, attribute)}", which this version of Pragma can't draw.`,
      );
    }
  }
  const effects = readEffects(tag, label);
  if ("problem" in effects) return refuse(effects.problem);
  const adjustments = readAdjustments(tag, label);
  if ("problem" in adjustments) return refuse(adjustments.problem);
  const depth = readExtrusion(tag, label);
  if ("problem" in depth) return refuse(depth.problem);
  const font = value(tag, "data-font")?.trim();
  const fontFamily = value(tag, "data-font-family")?.trim();
  const heavy = value(tag, "data-weight");
  const weight = heavy === undefined ? {} : parseWeight(heavy);
  if (!weight) return refuse(`${label} sets data-weight to "${heavy}", which this version of Pragma can't draw.`);
  const blend = fields["data-blend"];
  const tracking = Number(fields["data-tracking"]);
  return {
    kind: "text",
    name: read.name,
    opacity: Number(fields["data-opacity"]),
    ...(blend === "normal" ? {} : { blend: blend as BlendMode }),
    ...(fields["data-visibility"] === "hidden" ? { hidden: true } : {}),
    ...(fields["data-lock"] === "locked" ? { locked: true } : {}),
    ...labelColorField(tag),
    key,
    text: read.content,
    x: Number(fields["data-x"]),
    y: Number(fields["data-y"]),
    ...(read.rotation ? { rotation: read.rotation } : {}),
    ...(value(tag, "data-width") === undefined ? {} : { width: Number(fields["data-width"]) }),
    ...(font ? { font } : {}),
    ...(fontFamily ? { fontFamily } : {}),
    ...weight,
    size: Number(fields["data-size"]),
    lineHeight: Number(fields["data-line-height"]),
    ...(tracking ? { tracking } : {}),
    color: fields["data-color"].toLowerCase(),
    align: fields["data-align"] as TextAlign,
    ...depth,
    ...adjustments,
    ...effects,
  };
}

// What a line sets in words, left out at its default, or undefined for a value
// the host can't draw.
function readLineSetting(
  setting: Exclude<keyof LineSettings, "thickness">,
  text: string,
): Partial<LineSettings> | undefined {
  if (setting === "direction") {
    if (!DIRECTION.test(text)) return undefined;
    return text === LINE_DEFAULTS.direction ? {} : { direction: text as LineDirection };
  }
  if (setting === "lineStyle") {
    if (!LINE_STYLE.test(text)) return undefined;
    return text === LINE_DEFAULTS.lineStyle ? {} : { lineStyle: text as LineStyle };
  }
  const [start, end, size = String(LINE_DEFAULTS.arrowheads.size), ...rest] = text.split(/\s+/);
  const { min, max } = LINE_LIMITS.arrowheadSize;
  if (rest.length || end === undefined || ![start, end].every((name) => ARROWHEAD.test(name))) return undefined;
  if (!WHOLE.test(size) || Number(size) < min || Number(size) > max) return undefined;
  const arrowheads = { start: start as ArrowheadName, end: end as ArrowheadName, size: Number(size) };
  return arrowheadText(arrowheads) ? { arrowheads } : {};
}

// The size follows only where it isn't the usual one, or nothing at all does.
function arrowheadText(arrowheads: NonNullable<LineSettings["arrowheads"]>): string | undefined {
  const [start, end, size] = arrowheadWords(arrowheads);
  const usual = LINE_DEFAULTS.arrowheads;
  if (size !== usual.size) return `${start} ${end} ${size}`;
  return start === usual.start && end === usual.end ? undefined : `${start} ${end}`;
}

// A shape's drawing, an SVG or a snapshot, is derived and never read.
function readShape(
  tag: StartTag,
  key: number,
  read: {
    name: string;
    label: string;
    refuse: (problem: string) => { problem: string; name: string };
    rotation: number;
  },
): CanvasShapeLayer | { problem: string; name: string } {
  const { label, refuse } = read;
  const cant = (attribute: string) =>
    refuse(`${label} sets ${attribute} to "${value(tag, attribute)}", which this version of Pragma can't draw.`);
  const shape = value(tag, "data-shape")?.trim();
  if (shape === undefined) return refuse(`${label} names no shape.`);
  if (!SHAPE.test(shape)) return cant("data-shape");
  const settings = SHAPE_SETTINGS[shape as ShapeName];
  const taken = new Set([...SHAPE_ATTRIBUTES, ...settings.map((setting) => SHAPE_SETTING_ATTRIBUTES[setting])]);
  // Its two ends already say which way it lies.
  if (shape === "line") taken.delete("data-rotation");
  const unknown = tag.attributes.find(({ name }) => name.startsWith("data-") && !taken.has(name));
  if (unknown) return refuse(`${label} uses ${unknown.name}, which this version of Pragma can't draw.`);
  if (value(tag, "data-width") === undefined || value(tag, "data-height") === undefined) {
    return refuse(`${label} needs data-width and data-height.`);
  }
  const fields = {
    "data-x": "0",
    "data-y": "0",
    "data-width": "",
    "data-height": "",
    "data-opacity": "1",
    "data-visibility": "visible",
    "data-lock": "unlocked",
    "data-label-color": "#000000",
    "data-blend": "normal",
    "data-color": SHAPE_DEFAULTS.color as string,
  };
  for (const [attribute, valid] of [
    ["data-x", INTEGER],
    ["data-y", INTEGER],
    ["data-width", POSITIVE],
    ["data-height", POSITIVE],
    ["data-opacity", OPACITY],
    ["data-visibility", VISIBILITY],
    ["data-lock", LOCK],
    ["data-label-color", COLOR],
    ["data-blend", BLEND],
    ["data-color", FILL],
  ] as const) {
    const text = (value(tag, attribute) ?? fields[attribute]).trim();
    if (!valid.test(text) || (attribute === "data-opacity" && Number(text) > 1)) return cant(attribute);
    fields[attribute] = text;
  }
  const filling = value(tag, "data-gradient");
  const gradient = filling === undefined ? undefined : parseGradient(filling);
  if (filling !== undefined && !gradient) return cant("data-gradient");
  const set: { -readonly [setting in ShapeSetting]?: CanvasShape[setting] } = {};
  for (const setting of settings) {
    const text = value(tag, SHAPE_SETTING_ATTRIBUTES[setting])?.trim();
    if (setting === "path") {
      if (text === undefined) return refuse(`${label} needs data-path.`);
      const line = parsePath(text);
      if (!line) return cant("data-path");
      set.path = pathText(line);
      continue;
    }
    if (text === undefined) continue;
    if (setting === "direction" || setting === "lineStyle" || setting === "arrowheads") {
      const read = readLineSetting(setting, text);
      if (!read) return cant(SHAPE_SETTING_ATTRIBUTES[setting]);
      Object.assign(set, read);
      continue;
    }
    const { min, max } = SHAPE_LIMITS[setting];
    const words = text.split(/\s+/);
    const numbers = words.map(Number);
    const counted = words.length === 1 || (setting === "cornerRadii" && words.length === 4);
    if (!counted || !words.every((word, i) => WHOLE.test(word) && numbers[i] >= min && numbers[i] <= max)) {
      return cant(SHAPE_SETTING_ATTRIBUTES[setting]);
    }
    const [n, topRight = n, bottomRight = n, bottomLeft = n] = numbers;
    if (setting === "cornerRadii") {
      if (numbers.some(Boolean)) set.cornerRadii = [n, topRight, bottomRight, bottomLeft];
    } else if (n !== SHAPE_DEFAULTS[setting]) set[setting] = n;
  }
  const effects = readEffects(tag, label);
  if ("problem" in effects) return refuse(effects.problem);
  const adjustments = readAdjustments(tag, label);
  if ("problem" in adjustments) return refuse(adjustments.problem);
  const depth = readExtrusion(tag, label);
  if ("problem" in depth) return refuse(depth.problem);
  const blend = fields["data-blend"];
  return {
    kind: "shape",
    name: read.name,
    opacity: Number(fields["data-opacity"]),
    ...(blend === "normal" ? {} : { blend: blend as BlendMode }),
    ...(fields["data-visibility"] === "hidden" ? { hidden: true } : {}),
    ...(fields["data-lock"] === "locked" ? { locked: true } : {}),
    ...labelColorField(tag),
    key,
    shape: shape as ShapeName,
    x: Number(fields["data-x"]),
    y: Number(fields["data-y"]),
    width: Number(fields["data-width"]),
    height: Number(fields["data-height"]),
    ...(read.rotation ? { rotation: read.rotation } : {}),
    color: fields["data-color"].toLowerCase(),
    ...(gradient ? { gradient } : {}),
    ...set,
    ...depth,
    ...adjustments,
    ...effects,
  };
}

// An object layer's element as one, or why the host can't draw it. The
// `<img>` in it is derived, and never read.
function readObject(
  tag: StartTag,
  key: number,
  read: {
    name: string;
    label: string;
    refuse: (problem: string) => { problem: string; name: string };
    rotation: number;
  },
): CanvasObjectLayer | { problem: string; name: string } {
  const { label, refuse } = read;
  const written = (attribute: string) => value(tag, attribute)?.trim();
  const cant = (attribute: string) =>
    refuse(`${label} sets ${attribute} to "${value(tag, attribute)}", which this version of Pragma can't draw.`);
  const fields = readUnboxed(tag, key, read, OBJECT_ATTRIBUTES);
  if ("problem" in fields) return fields;
  const model = written("data-src");
  if (!model) return refuse(`${label} names no 3D model.`);
  const snapshot = written("data-snapshot");
  if (!snapshot) return refuse(`${label} names no picture of its 3D model.`);
  const [width, height] = [written("data-width"), written("data-height")];
  if (width === undefined || height === undefined) return refuse(`${label} needs data-width and data-height.`);
  if (!POSITIVE.test(width)) return cant("data-width");
  if (!POSITIVE.test(height)) return cant("data-height");
  if (Number(width) !== Number(height)) return refuse(`${label} needs a data-width and a data-height that are equal.`);
  const [x, y] = [written("data-x") ?? "0", written("data-y") ?? "0"];
  if (!INTEGER.test(x)) return cant("data-x");
  if (!INTEGER.test(y)) return cant("data-y");
  const drawn = readDrawnIn3D(tag);
  if (typeof drawn === "string") return cant(drawn);
  const shading = parseShading(written("data-shading") ?? "lit");
  if (!shading) return cant("data-shading");
  const effects = readEffects(tag, label);
  if ("problem" in effects) return refuse(effects.problem);
  const adjustments = readAdjustments(tag, label);
  if ("problem" in adjustments) return refuse(adjustments.problem);
  return {
    kind: "object",
    ...fields,
    model,
    snapshot,
    x: Number(x),
    y: Number(y),
    width: Number(width),
    height: Number(height),
    ...(read.rotation ? { rotation: read.rotation } : {}),
    ...drawn,
    ...shading,
    ...adjustments,
    ...effects,
  };
}

type DrawnIn3D = Pick<CanvasObjectLayer, "view" | "light" | "groundShadow" | "mark">;

// How a snapshot shows what it is of, or the attribute the host can't draw.
function readDrawnIn3D(tag: StartTag): DrawnIn3D | string {
  const written = (attribute: string) => value(tag, attribute)?.trim();
  const mark = written("data-snapshot-mark");
  if (mark !== undefined && !isSnapshotMark(mark)) return "data-snapshot-mark";
  const [seen, lit, shade] = [written("data-view"), written("data-light"), written("data-ground-shadow")];
  const view = seen === undefined ? DEFAULT_VIEW : parseView(seen);
  if (!view) return "data-view";
  const light = lit === undefined ? undefined : parseOwnLight(lit);
  if (lit !== undefined && !light) return "data-light";
  const groundShadow = shade === undefined ? undefined : parseGroundShadow(shade);
  if (shade !== undefined && !groundShadow) return "data-ground-shadow";
  return {
    ...(mark === undefined ? {} : { mark }),
    view,
    ...(light ? { light } : {}),
    ...(groundShadow ? { groundShadow } : {}),
  };
}

// What gives a text's or an image's element depth, nothing for a flat one, or
// why the host can't draw it. One switched off names its snapshot too, so
// switching it on needs no 3D drawing.
function readExtrusion(tag: StartTag, label: string): { extrusion?: LayerExtrusion } | { problem: string } {
  const cant = (attribute: string) => ({
    problem: `${label} sets ${attribute} to "${value(tag, attribute)}", which this version of Pragma can't draw.`,
  });
  const written = value(tag, "data-extrusion");
  if (written === undefined) {
    const stray = EXTRUSION_ATTRIBUTES.find((attribute) => value(tag, attribute) !== undefined);
    if (!stray) return {};
    return { problem: `${label} sets ${stray} without data-extrusion, which this version of Pragma can't draw.` };
  }
  const extruded = parseExtrusion(written);
  if (!extruded) return cant("data-extrusion");
  const [snapshot, placed] = [value(tag, "data-snapshot")?.trim(), value(tag, "data-snapshot-box")];
  if (!snapshot || placed === undefined) return { problem: `${label} names no picture of itself in 3D.` };
  const box = parseSnapshotBox(placed);
  if (!box) return cant("data-snapshot-box");
  const drawn = readDrawnIn3D(tag);
  return typeof drawn === "string" ? cant(drawn) : { extrusion: { ...extruded, ...drawn, snapshot, box } };
}

const isDefaultLight = (light: ObjectLight) => lightValue(light) === lightValue(DEFAULT_LIGHT);

// The model holds the lowercase form, as a text layer's color does, and a
// save writes the attribute only when that changes: a file written in
// capitals keeps its bytes. Each reader checks the value first.
function labelColorField(tag: StartTag): { labelColor?: string } {
  const written = value(tag, "data-label-color")?.trim();
  return written ? { labelColor: written.toLowerCase() } : {};
}

// A layer's effects as written, or why the host can't draw them:
// each value's words in order, `hidden` last when switched off.
function readEffects(tag: StartTag, label: string): LayerEffects | { problem: string } {
  const effects: LayerEffects = {};
  const cant = (attribute: string) => ({
    problem: `${label} sets ${attribute} to "${value(tag, attribute)}", which this version of Pragma can't draw.`,
  });
  const words = (attribute: string, count: number) => {
    const written = value(tag, attribute)?.trim().split(/\s+/);
    if (!written) return undefined;
    const hidden = written.length === count + 1 && written[count] === "hidden";
    return written.length === count || hidden ? { said: written.slice(0, count), hidden } : null;
  };
  const blurred = words("data-blur", 2) ?? words("data-blur", 4);
  if (blurred === null) return cant("data-blur");
  if (blurred) {
    const [radius, edges, opacity = "1", blend = "normal"] = blurred.said;
    if (!POSITIVE.test(radius) || Number(radius) > EFFECT_LIMITS.blur || !EDGES.test(edges)) return cant("data-blur");
    if (!OPACITY.test(opacity) || Number(opacity) > 1 || !BLEND.test(blend)) return cant("data-blur");
    effects.blur = {
      radius: Number(radius),
      edges: edges as BlurEdges,
      ...(Number(opacity) === 1 ? {} : { opacity: Number(opacity) }),
      ...(blend === "normal" ? {} : { blend: blend as BlendMode }),
      ...(blurred.hidden ? { hidden: true } : {}),
    };
  }
  const stroke = words("data-stroke", 3);
  if (stroke === null) return cant("data-stroke");
  if (stroke) {
    const [width, color, position] = stroke.said;
    if (!POSITIVE.test(width) || Number(width) > EFFECT_LIMITS.strokeWidth) return cant("data-stroke");
    if (!COLOR.test(color) || !POSITION.test(position)) return cant("data-stroke");
    effects.stroke = {
      width: Number(width),
      color: color.toLowerCase(),
      position: position as StrokePosition,
      ...(stroke.hidden ? { hidden: true } : {}),
    };
  }
  for (const [key, attribute] of [
    ["innerGlow", "data-inner-glow"],
    ["outerGlow", "data-outer-glow"],
  ] as const) {
    const glow = words(attribute, 4);
    if (glow === null) return cant(attribute);
    if (!glow) continue;
    const [size, spread, color, opacity] = glow.said;
    if (!POSITIVE.test(size) || Number(size) > EFFECT_LIMITS.glow) return cant(attribute);
    if (!WHOLE.test(spread) || Number(spread) > 100 || !COLOR.test(color)) return cant(attribute);
    if (!OPACITY.test(opacity) || Number(opacity) > 1) return cant(attribute);
    effects[key] = {
      size: Number(size),
      spread: Number(spread),
      color: color.toLowerCase(),
      opacity: Number(opacity),
      ...(glow.hidden ? { hidden: true } : {}),
    };
  }
  const shadow = words("data-shadow", 5);
  if (shadow === null) return cant("data-shadow");
  if (shadow) {
    const [angle, distance, blur, color, opacity] = shadow.said;
    if (!WHOLE.test(angle) || Number(angle) > 359 || !COLOR.test(color)) return cant("data-shadow");
    if (!WHOLE.test(distance) || Number(distance) > EFFECT_LIMITS.distance) return cant("data-shadow");
    if (!WHOLE.test(blur) || Number(blur) > EFFECT_LIMITS.blur) return cant("data-shadow");
    if (!OPACITY.test(opacity) || Number(opacity) > 1) return cant("data-shadow");
    effects.shadow = {
      angle: Number(angle),
      distance: Number(distance),
      blur: Number(blur),
      color: color.toLowerCase(),
      opacity: Number(opacity),
      ...(shadow.hidden ? { hidden: true } : {}),
    };
  }
  return effects;
}

/** Whether a blur draws together with the layer it blurs, not in its place. */
export function mixesBlur({ opacity = 1, blend = "normal" }: Pick<LayerBlur, "opacity" | "blend">): boolean {
  return opacity < 1 || blend !== "normal";
}

/** A blur's `data-blur`, its opacity and mode left out at their defaults. */
export function blurValue(blur: LayerBlur): string {
  const { radius, edges, opacity = 1, blend = "normal" } = blur;
  const mix = mixesBlur(blur) ? [formatNumber(opacity), blend] : [];
  return [radius, edges, ...mix, ...(blur.hidden ? ["hidden"] : [])].join(" ");
}

/** A stroke's `data-stroke`. */
export function strokeValue(stroke: LayerStroke): string {
  return [stroke.width, stroke.color, stroke.position, ...(stroke.hidden ? ["hidden"] : [])].join(" ");
}

/** A glow's `data-inner-glow` or `data-outer-glow`. */
export function glowValue(glow: LayerGlow): string {
  const { size, spread, color, opacity } = glow;
  return [size, spread, color, formatNumber(opacity), ...(glow.hidden ? ["hidden"] : [])].join(" ");
}

/** How a glow's size parts: grown by its spread's share, rounded half up,
 * and blurred by the rest as a Gaussian's standard deviation. */
export function glowParts(glow: Pick<LayerGlow, "size" | "spread">): { grow: number; blur: number } {
  const grow = Math.floor((glow.size * glow.spread) / 100 + 0.5);
  return { grow, blur: glow.size - grow };
}

/** A shadow's `data-shadow`. */
export function shadowValue(shadow: LayerShadow): string {
  const { angle, distance, blur, color, opacity } = shadow;
  return [angle, distance, blur, color, formatNumber(opacity), ...(shadow.hidden ? ["hidden"] : [])].join(" ");
}

/** Where a shadow lies from its layer, in whole pixels, y down. Each is
 * rounded half away from zero once a millionth's float error is dropped,
 * so a reader computing it in other floats lands on the same pixel. */
export function shadowOffset(shadow: Pick<LayerShadow, "angle" | "distance">): { x: number; y: number } {
  const turn = (shadow.angle * Math.PI) / 180;
  const whole = (value: number) => {
    const near = Math.round(value * 1e6) / 1e6;
    return Math.sign(near) * Math.round(Math.abs(near)) + 0;
  };
  return { x: whole(-shadow.distance * Math.cos(turn)), y: whole(shadow.distance * Math.sin(turn)) };
}

/** The effects a layer draws, those it holds switched on; undefined for
 * none. */
export function shownEffects(layer: LayerEffects): LayerEffects | undefined {
  const shown: Record<string, unknown> = {};
  for (const key of EFFECT_KEYS) {
    const effect = layer[key];
    if (effect && !effect.hidden) shown[key] = effect;
  }
  return Object.keys(shown).length ? (shown as LayerEffects) : undefined;
}

/** Whether the layer draws an effect. */
export function drawsEffects(layer: LayerEffects): boolean {
  return shownEffects(layer) !== undefined;
}

// A layer's own adjustments as written, or why the host can't draw them.
function readAdjustments(tag: StartTag, label: string): LayerAdjustments | { problem: string } {
  const written = value(tag, "data-adjust");
  if (written === undefined) return {};
  const adjustments = parseAdjustments(written);
  if (!adjustments) {
    return { problem: `${label} sets data-adjust to "${written}", which this version of Pragma can't draw.` };
  }
  return { adjustments };
}

/** Looks apart by `;`, each as an adjustment layer's attribute gives it, or
 * undefined where the host can't draw one of them. */
export function parseAdjustments(written: string): LayerAdjustment[] | undefined {
  const looks = written.split(";").map(readLook);
  return looks.every((look) => look !== undefined) ? looks : undefined;
}

// A last word `hidden` switches one off. A look ends at its closing
// parenthesis, so a LUT path holding spaces never reads as switched off.
const SWITCHED_OFF = /^([\s\S]*\))\s+hidden$/;

function readLook(entry: string): LayerAdjustment | undefined {
  const text = entry.trim();
  const off = SWITCHED_OFF.exec(text);
  const written = off ? off[1] : text;
  const [, name, inside] = /^([a-z-]+)\(([\s\S]*)\)$/.exec(written) ?? [];
  let look: AdjustmentLook | undefined;
  const settings = SETTINGS_TYPES.find((each) => each === name);
  if (name === "solid-color") {
    look = COLOR.test(inside.trim()) ? { filter: name, color: inside.trim().toLowerCase() } : undefined;
  } else if (name === "lut") {
    const lut = inside
      .trim()
      .replace(/%(25|28|29|3B)/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
    look = lut === "" || isBuiltInLook(lut) || isLutFile(lut) ? { filter: name, lut } : undefined;
  } else if (settings && settings !== "brightness-contrast") {
    look = readSettings(settings, inside);
  } else {
    look = readFilter(written);
  }
  return look && (off ? { ...look, hidden: true } : look);
}

/** A layer's `data-adjust` keeps hidden looks in their original order. */
export function adjustValue(adjustments: readonly LayerAdjustment[]): string {
  return adjustments.map((each) => `${lookValue(each)}${each.hidden ? " hidden" : ""}`).join("; ");
}

// A LUT's path keeps no `(`, `)` or `;` of its own, which would end its
// look or the list early: each is percent-encoded, as a link's may be, and
// so is `%`, so a path naming `%28` reads back as written.
function lookValue(look: AdjustmentLook): string {
  if (look.filter === "solid-color") return `solid-color(${look.color})`;
  if (isFunctionLook(look)) return filterCss(look);
  if (look.filter !== "lut") return `${look.filter}(${settingsValue(look)})`;
  const path = look.lut.replace(/[%();]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `lut(${path})`;
}

/** Whether the layer draws its pixels through an adjustment of its own. */
export function drawsAdjustments(layer: LayerAdjustments): boolean {
  return (
    layer.adjustments?.some((each) => {
      if (each.hidden) return false;
      if (each.filter === "film") return drawsFilm(each.film);
      if (each.filter === "color-grading") return drawsGrading(each.grading);
      return true;
    }) ?? false
  );
}

// What a layer the canvas's size says besides what it draws, as an adjustment
// and a fill do, or why the host can't draw it. `known` is what its kind
// takes.
function readUnboxed(
  tag: StartTag,
  key: number,
  read: { name: string; label: string; refuse: (problem: string) => { problem: string; name: string } },
  known: ReadonlySet<string>,
): LayerFields | { problem: string; name: string } {
  const { name, label, refuse } = read;
  const unknown = tag.attributes.find((a) => a.name.startsWith("data-") && !known.has(a.name));
  if (unknown) return refuse(`${label} uses ${unknown.name}, which this version of Pragma can't draw.`);
  const opacity = (value(tag, "data-opacity") ?? "1").trim();
  const visibility = (value(tag, "data-visibility") ?? "visible").trim();
  const lock = (value(tag, "data-lock") ?? "unlocked").trim();
  const blend = (value(tag, "data-blend") ?? "normal").trim();
  const cant = (attribute: string) =>
    refuse(`${label} sets ${attribute} to "${value(tag, attribute)}", which this version of Pragma can't draw.`);
  if (!OPACITY.test(opacity) || Number(opacity) > 1) return cant("data-opacity");
  if (!VISIBILITY.test(visibility)) return cant("data-visibility");
  if (!LOCK.test(lock)) return cant("data-lock");
  const labelColor = value(tag, "data-label-color");
  if (labelColor !== undefined && !COLOR.test(labelColor.trim())) return cant("data-label-color");
  if (!BLEND.test(blend)) return cant("data-blend");
  return {
    name,
    opacity: Number(opacity),
    ...(blend === "normal" ? {} : { blend: blend as BlendMode }),
    ...(visibility === "hidden" ? { hidden: true } : {}),
    ...(lock === "locked" ? { locked: true } : {}),
    ...labelColorField(tag),
    key,
  };
}

// A gradient layer's element as one, or why the host can't draw it.
function readGradient(
  tag: StartTag,
  key: number,
  read: { name: string; label: string; refuse: (problem: string) => { problem: string; name: string } },
): CanvasGradientLayer | { problem: string; name: string } {
  const { label, refuse } = read;
  const unboxed = readUnboxed(tag, key, read, GRADIENT_ATTRIBUTES);
  if ("problem" in unboxed) return unboxed;
  const written = value(tag, "data-gradient");
  if (written === undefined) return refuse(`${label} names no gradient.`);
  const gradient = parseGradient(written);
  if (!gradient) return refuse(`${label} sets data-gradient to "${written}", which this version of Pragma can't draw.`);
  return { kind: "gradient", ...unboxed, gradient };
}

// A solid layer's element as one, or why the host can't draw it.
function readSolid(
  tag: StartTag,
  key: number,
  read: { name: string; label: string; refuse: (problem: string) => { problem: string; name: string } },
): CanvasSolidLayer | { problem: string; name: string } {
  const { label, refuse } = read;
  const unboxed = readUnboxed(tag, key, read, SOLID_ATTRIBUTES);
  if ("problem" in unboxed) return unboxed;
  const color = (value(tag, "data-color") ?? "#000000").trim();
  if (!COLOR.test(color))
    return refuse(`${label} sets data-color to "${color}", which this version of Pragma can't draw.`);
  return { kind: "solid", ...unboxed, color: color.toLowerCase() };
}

type AdjustmentRead = {
  name: string;
  label: string;
  refuse: (problem: string) => { problem: string; name: string };
  marked: boolean;
};

// An adjustment layer's element as one, or why the host can't draw it.
function readAdjustment(
  tag: StartTag,
  key: number,
  read: AdjustmentRead & { filter: SettingsLook["filter"] },
): CanvasAdjustmentLayer | { problem: string; name: string } {
  const { label, refuse, filter } = read;
  const covering = readCovering(tag, key, read, ADJUSTMENT_ATTRIBUTES);
  if ("problem" in covering) return covering;
  const written = value(tag, "data-settings");
  if (written === undefined) return refuse(`${label} has no data-settings.`);
  const look = readSettings(filter, written);
  if (!look) {
    return refuse(`${label} sets data-settings to "${written}", which this version of Pragma can't draw.`);
  }
  return { ...covering, ...look };
}

// A LUT layer's element as one, or why the host can't draw it: one naming
// both a file and a look is refused, never drawn as either.
function readLut(tag: StartTag, key: number, read: AdjustmentRead): CanvasLutLayer | { problem: string; name: string } {
  const { label, refuse } = read;
  const covering = readCovering(tag, key, read, LUT_ATTRIBUTES);
  if ("problem" in covering) return covering;
  const src = value(tag, "data-src")?.trim();
  const look = value(tag, "data-look")?.trim();
  if (src && look !== undefined) return refuse(`${label} sets both data-src and data-look.`);
  const cant = (attribute: string, written: string) =>
    refuse(`${label} sets ${attribute} to "${written}", which this version of Pragma can't draw.`);
  if (src && !isLutFile(src)) return cant("data-src", src);
  if (look !== undefined && !isBuiltInLook(look)) return cant("data-look", look);
  return { ...covering, filter: "lut", lut: src || (look ?? ""), ...(src ? digestField(tag) : {}) };
}

// What every adjustment layer says besides its look, or why the host can't
// draw it.
function readCovering(
  tag: StartTag,
  key: number,
  read: AdjustmentRead,
  known: ReadonlySet<string>,
): (LayerFields & { kind: "adjustment" }) | { problem: string; name: string } {
  const { label, refuse } = read;
  const unboxed = readUnboxed(tag, key, read, known);
  if ("problem" in unboxed) return unboxed;
  if (read.marked) return refuse(`${label} holds markup, which this version of Pragma can't draw.`);
  if (unboxed.blend === "plus-lighter") {
    return refuse(`${label} sets data-blend to "plus-lighter", which this version of Pragma can't draw.`);
  }
  return { kind: "adjustment", ...unboxed };
}

function digestField(tag: StartTag): LinkedSource {
  const srcDigest = value(tag, "data-src-digest")?.trim();
  return srcDigest ? { srcDigest } : {};
}

// A look's values as `data-settings` and a layer's own adjustments write
// them, or undefined for any this host can't draw.
function readSettings(filter: SettingsLook["filter"], written: string): SettingsLook | undefined {
  if (filter === "color-grading") {
    const grading = parseGrading(written);
    return grading && { filter, grading };
  }
  if (filter === "curves") {
    const curves = parseCurves(written);
    return curves && { filter, curves };
  }
  if (filter === "levels") {
    const levels = parseLevels(written);
    return levels && { filter, levels };
  }
  if (filter === "channel-mixer") {
    const mixer = parseMixer(written);
    return mixer && { filter, mixer };
  }
  if (filter === "vignette") {
    const vignette = parseVignette(written);
    return vignette && { filter, vignette };
  }
  if (filter === "film") {
    const film = parseFilm(written);
    return film && { filter, film };
  }
  if (filter === "hue-saturation") return readHueSaturation(written);
  if (filter !== "brightness-contrast") return readFilter(`${filter}(${written.trim()})`);
  const amounts = written.trim().split(/\s+/);
  return amounts.length === 2 ? readFilter(`brightness(${amounts[0]}) contrast(${amounts[1]})`) : undefined;
}

function settingsValue(look: SettingsLook): string {
  if (look.filter === "color-grading") return formatGrading(look.grading);
  if (look.filter === "curves") return formatCurves(look.curves);
  if (look.filter === "levels") return formatLevels(look.levels);
  if (look.filter === "channel-mixer") return formatMixer(look.mixer);
  if (look.filter === "vignette") return formatVignette(look.vignette);
  if (look.filter === "film") return filmValue(look.film);
  if (look.filter === "hue-saturation") return hueSaturationValue(look);
  if (look.filter === "brightness-contrast") {
    return `${formatNumber(look.brightness)}% ${formatNumber(look.contrast)}%`;
  }
  return `${formatNumber(look.amount)}%`;
}

// Whole numbers within their ends, or undefined. Adding 0 reads "-0" as 0,
// so it writes back as 0.
function readHueSaturation(text: string): HueSaturationLook | undefined {
  const found = HUE_SATURATION.exec(text);
  if (!found) return undefined;
  const [hue, saturation, lightness] = found.slice(1).map((each) => Number(each) + 0);
  const look = { filter: "hue-saturation" as const, hue, saturation, lightness };
  const keys = ["hue", "saturation", "lightness"] as const;
  return keys.every((key) => Math.abs(look[key]) <= HUE_SATURATION_LIMITS[key].max) ? look : undefined;
}

/** A hue and saturation as `data-settings` writes it. */
export function hueSaturationValue(look: Omit<HueSaturationLook, "filter">): string {
  return `${look.hue} ${look.saturation} ${look.lightness}`;
}

/** Whether a LUT layer's `lut` names a LUT file, not one of Pragma's looks
 * or none. */
export function isLutPath(lut: string): boolean {
  return lut !== "" && isLutFile(lut);
}

// Filter functions as written, or undefined for any this host can't draw:
// grayscale, sepia and invert go no further than 100%.
function readFilter(text: string): FunctionLook | undefined {
  const percent = (number: string, sign: string) => (sign ? Number(number) : Number(number) * 100);
  const pair = BRIGHTNESS_CONTRAST.exec(text);
  if (pair) {
    return {
      filter: "brightness-contrast",
      brightness: percent(pair[1], pair[2]),
      contrast: percent(pair[3], pair[4]),
    };
  }
  const found = AMOUNT_FILTER.exec(text);
  if (!found) return undefined;
  const amount = percent(found[2], found[3]);
  return amount > 100 ? undefined : { filter: found[1] as AdjustmentFilter, amount };
}

/** Whether CSS draws the look as written, with filter functions. */
export function isFunctionLook(look: AdjustmentLook): look is FunctionLook {
  return "amount" in look || look.filter === "brightness-contrast";
}

/** An adjustment's filter functions as CSS writes them. */
export function filterCss(look: FunctionLook): string {
  if (look.filter === "brightness-contrast") {
    return `brightness(${formatNumber(look.brightness)}%) contrast(${formatNumber(look.contrast)}%)`;
  }
  return `${look.filter}(${formatNumber(look.amount)}%)`;
}

/** The name a text layer goes by without one of its own: its first line
 * with words in it, shortened. */
export function textName(text: string): string | undefined {
  const line = text
    .split("\n")
    .map((each) => each.replace(/\s+/g, " ").trim())
    .find(Boolean);
  if (!line) return undefined;
  return line.length > TEXT_NAME_LENGTH ? `${line.slice(0, TEXT_NAME_LENGTH - 1).trimEnd()}…` : line;
}

const TEXT_NAME_LENGTH = 40;

/** Every layer, groups included, each group before its own layers. */
export function everyLayer(layers: readonly CanvasLayer[]): CanvasLayer[] {
  return layers.flatMap((layer) => (layer.kind === "group" ? [layer, ...everyLayer(layer.layers)] : [layer]));
}

/** The image, text, shape and object layers a picture of the canvas draws,
 * top first: each shown, in groups that are shown. */
export function drawnLeaves(
  layers: readonly CanvasLayer[],
): (CanvasPictureLayer | CanvasTextLayer | CanvasShapeLayer)[] {
  return layers.flatMap((layer) => {
    if (layer.hidden || !takesEffects(layer)) return [];
    return layer.kind === "group" ? drawnLeaves(layer.layers) : [layer];
  });
}

/** The layers of a drawn canvas that draw a picture file, top first. */
export function drawnImages(layers: readonly CanvasLayer[]): CanvasPictureLayer[] {
  return drawnLeaves(layers).filter(drawsPicture);
}

/** The pictures a layer names, as the file writes their paths: an image's own,
 * a snapshot, one it shows only once its depth is switched on included, then
 * its mask's. An object's model is no picture. */
export function layerPictures(layer: CanvasLayer): string[] {
  if (layer.kind === "unsupported")
    return layer.references.flatMap(({ kind, path }) => (kind === "picture" ? [path] : []));
  const snapshot = snapshotOf(layer)?.snapshot;
  return [
    ...(isImageLayer(layer) ? [layer.src] : []),
    ...(snapshot === undefined ? [] : [snapshot]),
    ...(layer.mask ? [layer.mask.src] : []),
  ];
}

/** The files a layer names that its canvas can own, as the file writes their
 * paths: its pictures, an object's model, and the LUT files it or its own
 * adjustments look colors up in. A font file is always linked. */
export function ownableFiles(layer: CanvasLayer): string[] {
  if (layer.kind === "unsupported")
    return layer.references.flatMap(({ kind, path }) => (kind === "font" ? [] : [path]));
  const looks = layer.kind === "adjustment" ? [layer] : (takesEffects(layer) && layer.adjustments) || [];
  return [
    ...layerPictures(layer),
    ...(layer.kind === "object" ? [layer.model] : []),
    ...looks.flatMap((look) => (look.filter === "lut" && isLutPath(look.lut) ? [look.lut] : [])),
  ];
}

/** Whether a canvas can own a file of this name: an image, a LUT file or a 3D
 * model. */
export function isOwnableFile(name: string): boolean {
  return imageMediaTypeForPath(name) !== undefined || isLutFile(name) || isModelFile(name);
}

export function isImageLayer(layer: CanvasLayer): layer is CanvasImageLayer {
  return layer.kind === undefined || layer.kind === "image";
}

export function isFillLayer(layer: CanvasLayer): layer is CanvasFillLayer {
  return layer.kind === "gradient" || layer.kind === "solid";
}

/** Whether a drawable layer carries effects and adjustments of its own. */
export function takesEffects(
  layer: CanvasLayer,
): layer is Exclude<CanvasLayer, CanvasAdjustmentLayer | CanvasFillLayer | UnsupportedLayer> {
  return layer.kind !== "unsupported" && layer.kind !== "adjustment" && !isFillLayer(layer);
}

/** Whether an adjustment among `layers` reaches what lies beneath them: one
 * of them, or one in a group that passes through. */
export function holdsAdjustment(layers: readonly CanvasLayer[]): boolean {
  return layers.some(
    (layer) =>
      layer.kind === "adjustment" || (layer.kind === "group" && !isIsolated(layer) && holdsAdjustment(layer.layers)),
  );
}

/** Rewrite the paths of supported layers, inside groups too. Unsupported
 * elements must stay intact. A LUT path keeps its value if the replacement
 * isn't a LUT, which would make its layer undrawable. */
export function mapLayerPaths(layers: readonly CanvasLayer[], next: (path: string) => string): CanvasLayer[] {
  const nextLut = <Look extends AdjustmentLook>(look: Look): Look => {
    const lut = look.filter === "lut" && isLutPath(look.lut) ? next(look.lut) : undefined;
    return lut !== undefined && isLutPath(lut) ? { ...look, lut } : look;
  };
  const masked = ({ mask }: LayerFields) => (mask ? { mask: { ...mask, src: next(mask.src) } } : {});
  const own = (layer: LayerFields & LayerAdjustments) => ({
    ...(layer.adjustments ? { adjustments: layer.adjustments.map(nextLut) } : {}),
    ...masked(layer),
  });
  const solid = ({ extrusion }: SolidLayer) =>
    extrusion ? { extrusion: { ...extrusion, snapshot: next(extrusion.snapshot) } } : {};
  return layers.map((layer) => {
    if (layer.kind === "unsupported") return layer;
    if (layer.kind === "adjustment") return { ...nextLut(layer), ...masked(layer) };
    if (isFillLayer(layer)) return { ...layer, ...masked(layer) };
    if (layer.kind === "group") return { ...layer, ...own(layer), layers: mapLayerPaths(layer.layers, next) };
    if (layer.kind === "text") {
      const font = layer.font === undefined ? {} : { font: next(layer.font) };
      return { ...layer, ...own(layer), ...solid(layer), ...font };
    }
    if (layer.kind === "shape") return { ...layer, ...own(layer), ...solid(layer) };
    if (layer.kind === "object")
      return { ...layer, ...own(layer), model: next(layer.model), snapshot: next(layer.snapshot) };
    return { ...layer, ...own(layer), ...solid(layer), src: next(layer.src) };
  });
}

/** Whether a group draws as one picture blended into what lies beneath it:
 * when marked so, and whenever its opacity, blending, mask, adjustments or
 * effects need it to. */
export function isIsolated(
  group: Pick<CanvasGroup, "isolation" | "opacity" | "blend" | "mask" | keyof LayerEffects | "adjustments">,
): boolean {
  return (
    group.isolation === "isolate" ||
    group.opacity < 1 ||
    (group.blend ?? "normal") !== "normal" ||
    shownMask(group) !== undefined ||
    drawsAdjustments(group) ||
    drawsEffects(group)
  );
}

/** Siblings to flatten over transparency, or why replacing them with one
 * normal image would lose a layer or change how they blend. */
export function mergeRange(
  layers: readonly CanvasLayer[],
  at: readonly number[],
  count: number,
): CanvasLayer[] | string {
  const start = at.at(-1);
  const invalid = "Select adjacent layers in the same group.";
  if (start === undefined || start < 0 || count < 2) return invalid;
  const locked = "Unlock the layers and their groups before merging.";
  const hidden = "Show the layers and their groups before merging.";
  const shown = (layer: CanvasLayer) => layer.kind !== "unsupported" && !layer.hidden;
  let backdrop = false;
  for (const index of at.slice(0, -1)) {
    const group = layers[index];
    if (group?.kind !== "group") return invalid;
    if (group.locked) return locked;
    if (group.hidden) return hidden;
    if (groupReach(group) > 0) return "Select the whole group to preserve effects that read beyond the canvas.";
    backdrop = !isIsolated(group) && (backdrop || layers.slice(index + 1).some(shown));
    layers = group.layers;
  }
  const range = layers.slice(start, start + count);
  if (range.length !== count) return invalid;
  const all = everyLayer(range);
  if (all.some((layer) => layer.kind === "unsupported")) return "Can't merge layers Pragma can't draw.";
  if (all.some((layer) => layer.locked)) return locked;
  if (all.some((layer) => layer.hidden)) return hidden;
  if (!all.some((layer) => layer.kind !== "adjustment" && layer.kind !== "group"))
    return "Include a layer with a picture to merge.";
  if ((backdrop || layers.slice(start + count).some(shown)) && needsBackdrop(range))
    return "Include the layers underneath this blend or adjustment.";
  return range;
}

// An opaque fill cuts off the backdrop. Only a pass-through group can
// expose the adjustments and blends inside it to layers outside it.
function needsBackdrop(layers: readonly CanvasLayer[]): boolean {
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i];
    if (layer.kind === "adjustment" || (layer.blend ?? "normal") !== "normal") return true;
    if (layer.kind === "group" && !isIsolated(layer) && needsBackdrop(layer.layers)) return true;
    if (layer.kind === "solid" && layer.opacity === 1 && !shownMask(layer)) return false;
  }
  return false;
}

// A path's file name without its extension: a layer's name when it has none.
function imageName(src: string): string {
  const file = src.split(/[/\\]/).at(-1) ?? src;
  const dot = file.lastIndexOf(".");
  return decodeURIComponentSafe(dot > 0 ? file.slice(0, dot) : file);
}

function decodeURIComponentSafe(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Every layer's `data-src`, `data-snapshot`, `data-mask`, `data-font` and LUT
 * file's `lut()` in `data-adjust` as written, one this host can't draw
 * included: the paths the canvas holds, as a delete's warning and a move read
 * them. */
export function canvasPaths(canvas: ParsedCanvas): string[] {
  const tags = canvas.source?.layers;
  if (!tags) return [];
  return everyLayer(canvas.layers).flatMap((layer) => {
    if (layer.kind === "unsupported") return unsupportedPaths(layer);
    return layer.key === undefined ? [] : layerReferences(tags[layer.key].tag).map(({ path }) => path);
  });
}

/** Whether a layer is drawn from the file `data-src-digest` speaks of: an
 * image, or a LUT layer with a LUT file. */
export function drawsSource(layer: CanvasLayer): layer is CanvasImageLayer | CanvasLutLayer {
  return isImageLayer(layer) || (layer.kind === "adjustment" && layer.filter === "lut" && isLutPath(layer.lut));
}

export function sourcePath(layer: CanvasImageLayer | CanvasLutLayer): string {
  return layer.kind === "adjustment" ? layer.lut : layer.src;
}

export function unsupportedPaths(layer: UnsupportedLayer): string[] {
  return layer.references.map(({ path }) => path);
}

function layerReferences(tag: StartTag): LayerReference[] {
  const source = value(tag, "data-type")?.trim() === "lut" ? "lut" : "picture";
  return [
    ...(
      [
        ["data-src", source],
        ["data-snapshot", "picture"],
        ["data-mask", "picture"],
        ["data-font", "font"],
      ] as const
    ).flatMap<LayerReference>(([name, kind]) => {
      const path = value(tag, name)?.trim();
      return path ? [{ kind, path }] : [];
    }),
    ...(value(tag, "data-adjust")?.split(";") ?? []).flatMap<LayerReference>((entry) => {
      const look = readLook(entry);
      return look?.filter === "lut" && isLutPath(look.lut) ? [{ kind: "lut", path: look.lut }] : [];
    }),
  ];
}

/** Where a layer's image is, read from the canvas at `canvasPath`, or
 * undefined when its path names nothing. */
export function layerAddress(src: string, canvasPath: string): ReturnType<typeof readWrittenPath> {
  return readWrittenPath(dirnameOf(canvasPath), src, "markdown");
}

/** The URL a layer's path derives, an `<img src>` or a font face's: relative
 * from the canvas's folder for a file in the canvas's own root, so the file
 * opened from disk finds it wherever it sits; none for a library's file or a
 * path naming nothing. */
export function derivedSrc(src: string, canvasPath: string): string | undefined {
  const target = layerAddress(src, canvasPath)?.target;
  const canvas = parseRootedPath(canvasPath);
  if (!target || !sameRoot(target.root, canvas.root) || isLibraryRoot(target.root)) return undefined;
  return formatRelativePath(dirnameOf(canvas.path), target.path.split("/"), "markdown");
}

function imageTransform({
  rotation,
  width,
  height,
}: Pick<CanvasImageLayer, "rotation" | "width" | "height">): string[] {
  if (!rotation) return [];
  const turn = `rotate(${rotation}deg)`;
  if (rotation !== 90 && rotation !== 270) return [`transform: ${turn}`];
  if (width !== undefined && height !== undefined) {
    const shift = rotationOffset(width, height, rotation);
    const by = shift.x ? `translate(${shift.x}px, ${shift.y}px) ` : "";
    return [`transform: ${by}${turn}`];
  }
  // For a linked image at its intrinsic size only the browser knows
  // which sides are odd. Round the half-sizes before and after the
  // turn so the result starts on a whole pixel.
  const back = `round(${rotation === 90 ? "up" : "down"}, -50%, 1px)`;
  return [
    "transform-origin: 0 0",
    `transform: translate(round(up, 50%, 1px), round(down, 50%, 1px)) ${turn} translate(${back}, ${back})`,
  ];
}

export function layerStyle(
  layer: Pick<
    CanvasImageLayer,
    | "x"
    | "y"
    | "width"
    | "height"
    | "rotation"
    | "opacity"
    | "blend"
    | "hidden"
    | "mask"
    | keyof LayerEffects
    | "adjustments"
  >,
  stack: number,
): string {
  return [
    `left: ${layer.x}px`,
    `top: ${layer.y}px`,
    ...imageTransform(layer),
    ...effectStyle(layer),
    ...drawing(layer, stack),
  ].join("; ");
}

/** A shape layer's inline `style`: its place, turned on whole pixels as an
 * image is, and its adjustments and effects but a stroke, which its `<svg>`
 * draws. */
export function shapeStyle(layer: Omit<CanvasShapeLayer, "kind" | "name">, stack: number): string {
  return [
    `left: ${layer.x}px`,
    `top: ${layer.y}px`,
    ...imageTransform(layer),
    ...effectStyle(layer, { outlined: "shape", frame: shapeFrame(layer) }),
    ...drawing(layer, stack),
  ].join("; ");
}

/** A gradient or a solid layer's inline `style`, its `mask` in the canvas's
 * pixels as the element's are. */
export function fillStyle(
  layer: Pick<LayerFields, "opacity" | "blend" | "hidden">,
  stack: number,
  mask?: DrawnMask,
): string {
  return [...maskStyle(mask), ...drawing(layer, stack)].join("; ");
}

const maskStyle = (mask: DrawnMask | undefined): string[] => (mask ? [`mask: url('#${mask.id}')`] : []);

/** The styles of the two boxes a layer with a shown mask draws its content
 * in: the outer one undoes the layer's turn and takes the mask, the inner one
 * turns back and draws the layer's adjustments and blur. */
export function maskBoxStyles(
  layer: Exclude<CanvasLayer, CanvasAdjustmentLayer | CanvasFillLayer | UnsupportedLayer>,
  mask: DrawnMask,
  canvas: Size,
): { outer: string; inner: string } {
  const { forth, back } = turnStyles(layer, canvas);
  const filters = pixelFilters(layer, vignetteFrame(layer, canvas));
  return {
    outer: [`padding: ${mask.padding}px`, `margin: -${mask.padding}px`, ...maskStyle(mask), ...back].join("; "),
    inner: [...forth, ...(filters.length ? [`filter: ${filters.join(" ")}`] : [])].join("; "),
  };
}

// A layer's turn and what undoes it, each as its box's own `transform`. The
// two undo each other whatever the box's size, which only a browser knows for
// text and for an image at its own size.
function turnStyles(layer: CanvasLayer, canvas: Size): { forth: string[]; back: string[] } {
  if (layer.kind === "group" || !takesEffects(layer) || !layer.rotation) return { forth: [], back: [] };
  const { rotation } = layer;
  const turned = [`transform: rotate(-${rotation}deg)`];
  const drawn = drawsPicture(layer) ? pictureDrawing(layer, canvas) : layer;
  if (drawn.kind === "text") return { forth: [`transform: rotate(${rotation}deg)`], back: turned };
  const forth = imageTransform(drawn);
  if (rotation !== 90 && rotation !== 270) return { forth, back: turned };
  if (drawn.width !== undefined && drawn.height !== undefined) {
    const { x, y } = rotationOffset(drawn.width, drawn.height, rotation);
    return { forth, back: x ? [`transform: rotate(-${rotation}deg) translate(${-x}px, ${-y}px)`] : turned };
  }
  const shift = `round(${rotation === 90 ? "down" : "up"}, 50%, 1px)`;
  return {
    forth,
    back: [
      "transform-origin: 0 0",
      `transform: translate(${shift}, ${shift}) rotate(-${rotation}deg) translate(round(down, -50%, 1px), round(up, -50%, 1px))`,
    ],
  };
}

/** Each shown mask as its layer's element draws it. `pictureOf` gives what a
 * mask draws from. `area` is what shows of the canvas, all of it when left
 * out: an editor drags a layer past an infinite one's edge. */
export function layerMasks(
  layers: readonly CanvasLayer[],
  canvas: Size,
  pictureOf: (mask: LayerMask) => MaskPicture,
  area: ShownArea = canvas,
): Map<CanvasLayer, DrawnMask> {
  const masks = new Map<CanvasLayer, DrawnMask>();
  const walk = (list: readonly CanvasLayer[], reach: number) => {
    for (const layer of list) {
      if (layer.kind === "unsupported") continue;
      const mask = shownMask(layer);
      if (mask) {
        const at = boxCorner(layer, canvas);
        const around = reach + (takesEffects(layer) ? effectsRead({ ...layer, blur: undefined }) : 0);
        masks.set(layer, drawMask(mask, pictureOf(mask), area, around, at));
      }
      if (layer.kind === "group") walk(layer.layers, reach + groupReach(layer));
    }
  };
  walk(layers, 0);
  return masks;
}

function groupReach(group: CanvasGroup): number {
  let reach = effectsRead(group);
  for (const look of group.adjustments ?? []) {
    if (look.filter === "film" && !look.hidden) reach += filmReach(look.film);
    if (look.filter === "color-grading" && !look.hidden && look.grading.detail && !look.grading.preview)
      reach += GRADING_REACH;
  }
  return reach;
}

// Where the element of a layer that draws in a mask's boxes starts, before
// its turn.
function boxCorner(layer: CanvasLayer, canvas: Size): { x: number; y: number } | undefined {
  if (!takesEffects(layer)) return undefined;
  if (layer.kind === "group") return { x: 0, y: 0 };
  const { x, y } = drawsPicture(layer) ? pictureDrawing(layer, canvas) : layer;
  return { x, y };
}

/** At most how far past a pixel a layer's shown effects read what it draws: a
 * browser's blur reaches just under three deviations. */
export function effectsRead(layer: LayerEffects): number {
  const { blur, innerGlow, stroke, outerGlow, shadow } = shownEffects(layer) ?? {};
  const blurred = (blur?.radius ?? 0) + (innerGlow?.size ?? 0) + (outerGlow?.size ?? 0) + (shadow?.blur ?? 0);
  return 3 * blurred + (stroke?.width ?? 0) + (shadow?.distance ?? 0);
}

/** The rectangle the size of the canvas that a gradient or a solid layer
 * draws, filled as a shape is. */
export function fillShape(layer: CanvasFillLayer, { width, height }: Size) {
  const filled = layer.kind === "solid" ? { color: layer.color } : { color: "none", gradient: layer.gradient };
  return { shape: "rectangle" as const, width, height, ...filled };
}

/** The `<svg>` its element holds. */
export function fillHtml(layer: CanvasFillLayer, size: Size): string {
  return shapeElement(fillShape(layer, size));
}

/** The `<svg>` a shape layer's element holds, with the stroke it shows. */
export function shapeHtml(layer: CanvasShape & LayerEffects): string {
  return shapeElement(layer, shownEffects(layer)?.stroke);
}

/** A text layer's inline `style`: its box, its type set in `family`, a CSS
 * font-family list, and its effects, opacity, blending, visibility and
 * stacking position. */
export function textStyle(
  layer: Omit<CanvasTextLayer, "kind" | "name" | "text">,
  stack: number,
  family: string,
): string {
  return [
    `left: ${layer.x}px`,
    `top: ${layer.y}px`,
    `width: ${layer.width === undefined ? "max-content" : `${layer.width}px`}`,
    `font-family: ${family}`,
    ...(layer.weight ? [`font-weight: ${layer.weight}`] : []),
    `font-size: ${formatNumber(layer.size)}px`,
    `line-height: ${formatNumber(layer.lineHeight)}`,
    ...(layer.tracking ? [`letter-spacing: ${formatNumber(layer.tracking / 1000)}em`] : []),
    `color: ${layer.color}`,
    ...(layer.thicken ? [`-webkit-text-stroke: ${Number((layer.thicken / 50).toFixed(5))}em ${layer.color}`] : []),
    `text-align: ${layer.align}`,
    ...(layer.rotation ? [`transform: rotate(${layer.rotation}deg)`] : []),
    ...effectStyle(layer, { outlined: "text" }),
    ...drawing(layer, stack),
  ].join("; ");
}

// The filters that draw a layer's shown adjustments and blur, which its mask
// hides part of.
function pixelFilters(layer: LayerEffects & LayerAdjustments, frame?: VignetteFrame): string[] {
  const { blur } = shownEffects(layer) ?? {};
  const filters = ownFilters(layer, frame);
  if (blur) filters.push(filtersBlur(blur) ? `url('#${blurId(blur)}')` : `blur(${blur.radius}px)`);
  return filters;
}

// What draws a layer's shown adjustments and effects, in order: its
// adjustments, its blur, its stroke as the filter its id names in the filters
// block, then its shadow. While it has a mask, the first two draw inside it.
//
// A text layer's stroke outside or centered on its edge is the text's own,
// unless it is thickened, and a shape's is in its `<svg>`: each follows the
// outline and takes the adjustments and the blur too.
//
// `backdrop` asks for the filter that bounds an adjustment's backdrop,
// which any filter already does. `frame` is the canvas, for a group, or a
// shape's box, which its stroke may draw past.
function effectStyle(
  layer: LayerEffects & LayerAdjustments & TextWeight & Pick<LayerFields, "mask">,
  {
    outlined,
    backdrop = false,
    frame,
  }: { outlined?: "text" | "shape"; backdrop?: boolean; frame?: VignetteFrame } = {},
): string[] {
  const { stroke, innerGlow, outerGlow, shadow } = shownEffects(layer) ?? {};
  const parts: string[] = [];
  const filters: string[] = shownMask(layer) ? [] : pixelFilters(layer, frame);
  if (innerGlow) filters.push(`url('#${glowId("inner", innerGlow)}')`);
  if (stroke && outlined === "text" && linesLetters(stroke, layer)) {
    const outside = stroke.position === "outside";
    parts.push(`-webkit-text-stroke: ${outside ? stroke.width * 2 : stroke.width}px ${stroke.color}`);
    if (outside) parts.push("paint-order: stroke fill");
  } else if (stroke && outlined !== "shape") {
    filters.push(`url('#${strokeId(stroke)}')`);
  }
  if (outerGlow) filters.push(`url('#${glowId("outer", outerGlow)}')`);
  if (shadow) {
    const { x, y } = shadowOffset(shadow);
    filters.push(`drop-shadow(${x}px ${y}px ${shadow.blur}px ${shadowColor(shadow)})`);
  }
  if (!filters.length && backdrop) filters.push("opacity(1)");
  if (filters.length) parts.push(`filter: ${filters.join(" ")}`);
  return parts;
}

function shadowColor(shadow: LayerShadow): string {
  if (shadow.opacity === 1) return shadow.color;
  return `rgb(${rgbOf(shadow.color).join(" ")} / ${formatNumber(shadow.opacity)})`;
}

// Whether the stroke draws through a filter in the filters block: every
// stroke but a shape's and one along the letters of a text layer that draws
// its words.
function filtersStroke(layer: CanvasLayer): LayerStroke | undefined {
  if (!takesEffects(layer) || layer.kind === "shape" || !layer.stroke || layer.stroke.hidden) return undefined;
  const outlined = layer.kind === "text" && !shownExtrusion(layer);
  return outlined && linesLetters(layer.stroke, layer) ? undefined : layer.stroke;
}

// Named by what it draws, as an adjustment's filter is.
function strokeId(stroke: LayerStroke): string {
  return `stroke-${stroke.position}-${stroke.width}-${stroke.color.slice(1).toLowerCase()}`;
}

// The layer's coverage grown, shrunk or both by the stroke's width, the band
// between in its color, then drawn beneath the layer for an outside stroke
// and over it otherwise. The region spans any layer, a group's empty box
// included.
function strokeFilter(stroke: LayerStroke): string {
  const { width, position } = stroke;
  const grow = (radius: number, result: string) =>
    `<feMorphology in="SourceAlpha" operator="dilate" radius="${radius}" result="${result}"/>`;
  const shrink = (radius: number) =>
    `<feMorphology in="SourceAlpha" operator="erode" radius="${radius}" result="shrunk"/>`;
  const out = (from: string, by: string) => `<feComposite in="${from}" in2="${by}" operator="out" result="band"/>`;
  const inner = Math.floor(width / 2);
  const band =
    position === "outside"
      ? grow(width, "band")
      : position === "inside"
        ? shrink(width) + out("SourceAlpha", "shrunk")
        : grow(Math.ceil(width / 2), "grown") +
          (inner ? shrink(inner) + out("grown", "shrunk") : out("grown", "SourceAlpha"));
  const [r, g, b] = rgbOf(stroke.color).map((channel) => formatNumber(channel / 255));
  const paint = `<feColorMatrix in="band" type="matrix" values="0 0 0 0 ${r} 0 0 0 0 ${g} 0 0 0 0 ${b} 0 0 0 1 0" result="stroke"/>`;
  const order = position === "outside" ? ["stroke", "SourceGraphic"] : ["SourceGraphic", "stroke"];
  const merge = `<feMerge>${order.map((each) => `<feMergeNode in="${each}"/>`).join("")}</feMerge>`;
  return `<filter id="${strokeId(stroke)}" filterUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000" color-interpolation-filters="sRGB">${band}${paint}${merge}</filter>`;
}

// Whether the blur draws through a filter in the filters block: every blur
// but a soft one taking its layer's place, which `blur()` says.
function filtersBlur(blur: LayerBlur): boolean {
  return blur.edges === "keep" || mixesBlur(blur);
}

// Named by what it draws, as a stroke's is.
function blurId(blur: LayerBlur): string {
  const { radius, edges, opacity = 1, blend = "normal" } = blur;
  const mix = mixesBlur(blur) ? `-${formatNumber(opacity).replace(".", "_")}-${blend}` : "";
  return `blur-${edges}-${radius}${mix}`;
}

// A kept blur is the blurred color at the layer's own coverage. A blur fades
// to clear at the layer's edge, so its alpha is raised to full first:
// `edgeMode` would say this in one step, but a browser may ignore it. `atop`
// leaves the layer as it was where the blurred alpha rounds to 0, where `in`
// would drop it.
//
// In a mode of its own a kept blur blends with the layer raised to full
// alpha too: blending it with a translucent pixel would let some of its
// color past the mode, and square the pixel's alpha.
//
// A soft blur in normal blending is a share of each picture, not the blur
// laid over the layer, whose edge would show through it at full opacity.
function blurFilter(blur: LayerBlur): string {
  const { radius, edges, opacity = 1, blend = "normal" } = blur;
  const keep = edges === "keep";
  const raise = (from: string, slope: string, result: string) =>
    `<feComponentTransfer in="${from}" result="${result}"><feFuncA type="linear" slope="${slope}"/></feComponentTransfer>`;
  const steps = [`<feGaussianBlur in="SourceGraphic" stdDeviation="${radius}" result="soft"/>`];
  let from = "soft";
  if (keep) {
    steps.push(raise(from, "255", "full"));
    from = "full";
  }
  const share = formatNumber(opacity);
  if (!keep && blend === "normal") {
    const rest = formatNumber(1 - opacity);
    steps.push(`<feComposite in="soft" in2="SourceGraphic" operator="arithmetic" k2="${share}" k3="${rest}"/>`);
  } else {
    if (opacity < 1) {
      steps.push(raise(from, share, "faded"));
      from = "faded";
    }
    if (blend === "normal") {
      steps.push(`<feComposite in="${from}" in2="SourceGraphic" operator="atop"/>`);
    } else {
      if (keep) steps.push(raise("SourceGraphic", "255", "whole"));
      const inputs = `in="${from}" in2="${keep ? "whole" : "SourceGraphic"}"`;
      steps.push(
        blend === "plus-lighter"
          ? `<feComposite ${inputs} operator="arithmetic" k2="1" k3="1" result="mixed"/>`
          : `<feBlend ${inputs} mode="${blend}" result="mixed"/>`,
      );
      if (keep) steps.push(`<feComposite in="mixed" in2="SourceGraphic" operator="in"/>`);
    }
  }
  return `<filter id="${blurId(blur)}" filterUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000" color-interpolation-filters="sRGB">${steps.join("")}</filter>`;
}

type GlowKind = "inner" | "outer";

// Named by what it draws, as a stroke's is.
function glowId(kind: GlowKind, glow: LayerGlow): string {
  const opacity = formatNumber(glow.opacity).replace(".", "_");
  return `${kind}-glow-${glow.size}-${glow.spread}-${glow.color.slice(1).toLowerCase()}-${opacity}`;
}

// The coverage, or for an inner glow the clear around it, grown and blurred,
// in the glow's color at its opacity: an outer glow merged beneath the layer,
// an inner one kept to its coverage and merged over it. The region spans any
// layer, as a stroke's does.
function glowFilter(kind: GlowKind, glow: LayerGlow): string {
  const { grow, blur } = glowParts(glow);
  const inner = kind === "inner";
  const steps: string[] = [];
  let from = "SourceAlpha";
  if (inner) {
    steps.push(
      `<feComponentTransfer in="SourceAlpha" result="clear"><feFuncA type="table" tableValues="1 0"/></feComponentTransfer>`,
    );
    from = "clear";
  }
  if (grow) {
    steps.push(`<feMorphology in="${from}" operator="dilate" radius="${grow}" result="grown"/>`);
    from = "grown";
  }
  if (blur) {
    steps.push(`<feGaussianBlur in="${from}" stdDeviation="${blur}" result="soft"/>`);
    from = "soft";
  }
  if (inner) {
    steps.push(`<feComposite in="${from}" in2="SourceAlpha" operator="in" result="edge"/>`);
    from = "edge";
  }
  const [r, g, b] = rgbOf(glow.color).map((channel) => formatNumber(channel / 255));
  const values = `0 0 0 0 ${r} 0 0 0 0 ${g} 0 0 0 0 ${b} 0 0 0 ${formatNumber(glow.opacity)} 0`;
  steps.push(`<feColorMatrix in="${from}" type="matrix" values="${values}" result="glow"/>`);
  const order = inner ? ["SourceGraphic", "glow"] : ["glow", "SourceGraphic"];
  const merge = `<feMerge>${order.map((each) => `<feMergeNode in="${each}"/>`).join("")}</feMerge>`;
  return `<filter id="${glowId(kind, glow)}" filterUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000" color-interpolation-filters="sRGB">${steps.join("")}${merge}</filter>`;
}

/** The font-family list a text layer's file writes: its font file's face,
 * named by its path as written, then its installed family, then the
 * browser's sans-serif. */
export function fileFontFamily(layer: Pick<CanvasTextLayer, "font" | "fontFamily">): string {
  return [layer.font, layer.fontFamily]
    .flatMap((name) => (name ? [cssString(name)] : []))
    .concat("sans-serif")
    .join(", ");
}

/** `text` as a CSS string, which neither an attribute's quotes nor a style
 * element's end can break out of. */
export function cssString(text: string): string {
  return `'${text.replace(/['\\]/g, "\\$&").replace(/\n/g, "\\a ").replace(/</g, "\\3c ")}'`;
}

/** The `<style data-role="fonts">` a canvas's text layers derive: a face for
 * each font file they name, at the URL `urlOf` gives it, or the file's
 * derived one; none when no face has a URL. */
export function fontFaces(
  layers: readonly CanvasLayer[],
  canvasPath: string,
  urlOf: (font: string) => string | undefined = (font) => derivedSrc(font, canvasPath),
): string | undefined {
  const fonts = new Set(
    everyLayer(layers).flatMap((layer) => {
      if (layer.kind === "unsupported")
        return layer.references.flatMap(({ kind, path }) => (kind === "font" ? [path] : []));
      return layer.kind === "text" && layer.font ? [layer.font] : [];
    }),
  );
  const faces = [...fonts].flatMap((font) => {
    const url = urlOf(font);
    return url === undefined ? [] : [`@font-face { font-family: ${cssString(font)}; src: url(${cssString(url)}); }`];
  });
  return faces.length ? `<style data-role="fonts">\n${faces.join("\n")}\n</style>` : undefined;
}

/** A group's inline `style`, empty for a pass-through one that is shown. A
 * pass-through group takes no stacking position, which would isolate it,
 * and draws no effects, which isolate a group. */
export function groupStyle(
  group: Pick<
    CanvasGroup,
    "isolation" | "opacity" | "blend" | "hidden" | "layers" | "mask" | keyof LayerEffects | "adjustments"
  >,
  stack: number | undefined,
  canvas: Size,
): string {
  if (!isIsolated(group)) return group.hidden ? "visibility: hidden" : "";
  const filters = effectStyle(group, { backdrop: holdsAdjustment(group.layers), frame: boxFrame(canvas) });
  return [...filters, ...drawing(group, stack)].join("; ");
}

// What stops an adjustment's backdrop at the canvas or an isolated group
// holding it. A stacking context doesn't: without this the backdrop reaches
// on into the page, or into what lies beneath the group.
function backdropRoot(layers: readonly CanvasLayer[]): string[] {
  return holdsAdjustment(layers) ? ["filter: opacity(1)"] : [];
}

/** An adjustment layer's inline `style`: a box the canvas's size whose
 * backdrop filter draws it, then its mask, opacity, visibility and stacking
 * position. A browser may not blend a backdrop-filtered element by
 * `mix-blend-mode`, so it has none. */
export function adjustmentStyle(
  layer: AdjustmentLayerLook & Pick<LayerFields, "opacity" | "blend" | "hidden">,
  stack: number,
  width: number,
  height: number,
  mask?: DrawnMask,
): string {
  const backdrop = backdropFilter(layer);
  return [
    `width: ${width}px`,
    `height: ${height}px`,
    ...(backdrop ? [`backdrop-filter: ${backdrop}`] : []),
    ...maskStyle(mask),
    ...drawing({ ...layer, blend: undefined }, stack),
  ].join("; ");
}

function backdropFilter(layer: AdjustmentLayerLook & Pick<LayerFields, "blend">): string | undefined {
  const filter = svgAdjustment(layer);
  if (filter) return `url('#${filter.id}')`;
  return isFunctionLook(layer) ? filterCss(layer) : undefined;
}

// Named by what it draws, so two canvases on one page that hold the same
// filter share an id without either drawing the other's.
function svgAdjustment(
  layer: AdjustmentLayerLook & Pick<LayerFields, "blend">,
): { id: string; tables?: CurveTables } | undefined {
  const blend = layer.blend ?? "normal";
  if (layer.filter === "lut") {
    return isBuiltInLook(layer.lut) ? { id: `adjustment-lut-${layer.lut}-${blend}` } : undefined;
  }
  if (layer.filter === "curves" || layer.filter === "levels") return svgTables(layer, blend);
  if (layer.filter === "color-grading") {
    return drawsGrading(layer.grading) || blend !== "normal"
      ? { id: `adjustment-${gradingId(layer.grading)}-${blend}` }
      : undefined;
  }
  if (layer.filter === "film") {
    return drawsFilm(layer.film) ? { id: `adjustment-${filmId(layer.film)}-${blend}` } : undefined;
  }
  if (layer.filter === "channel-mixer") {
    return drawsMixer(layer, blend) ? { id: `adjustment-${mixerId(layer)}-${blend}` } : undefined;
  }
  if (layer.filter === "vignette") {
    return drawsVignette(layer, blend) ? { id: `adjustment-${vignetteId(layer)}-${blend}` } : undefined;
  }
  if (layer.filter === "hue-saturation") return { id: `adjustment-hue-saturation-${hueSaturationKey(layer)}-${blend}` };
  if (blend === "normal") return undefined;
  if (layer.filter === "brightness-contrast") {
    const key = `${formatNumber(layer.brightness)}-${formatNumber(layer.contrast)}`.replace(/\./g, "_");
    return { id: `adjustment-brightness-contrast-${key}-${blend}`, tables: brightnessContrastTables(layer) };
  }
  return { id: `adjustment-${layer.filter}-${formatNumber(layer.amount).replace(".", "_")}-${blend}` };
}

// Whether a mixer changes anything. One that leaves every channel as it is
// can, blended.
const drawsMixer = ({ mixer }: MixerLook, blend: BlendMode = "normal") => !isDefaultMixer(mixer) || blend !== "normal";

const mixerId = (look: MixerLook) =>
  `channel-mixer-${formatMixer(look.mixer).replace(/-/g, "m").replace(/\)/g, "").replace(/[( ]/g, "-")}`;

/** Whether a vignette changes anything. One of no amount can, blended. */
export function drawsVignette({ vignette }: VignetteLook, blend: BlendMode = "normal"): boolean {
  return vignette.amount !== 0 || blend !== "normal";
}

const vignetteId = (look: VignetteLook) =>
  `vignette-${formatVignette(look.vignette).slice(1).replace(/-/g, "m").replace(/ /g, "-")}`;

const hueSaturationKey = (look: HueSaturationLook) => hueSaturationValue(look).replace(/-/g, "m").replace(/ /g, "-");

// One table a channel. A browser holds brightness's result to [0, 1]
// before contrast reads it, so one matrix for the pair would draw apart
// wherever brightness passes white.
function brightnessContrastTables(look: Pick<CanvasBrightnessContrastLayer, "brightness" | "contrast">): CurveTables {
  const brightness = look.brightness / 100;
  const contrast = look.contrast / 100;
  const table = Uint8Array.from({ length: 256 }, (_, byte) => {
    const lit = Math.min(1, (byte / 255) * brightness);
    return Math.round(Math.min(1, Math.max(0, (lit - 0.5) * contrast + 0.5)) * 255);
  });
  return [table, table, table];
}

// Repainting an unchanged backdrop increases translucent pixels' coverage.
// A non-normal blend can still change their color.
export function adjustmentTables(look: TableLook, blend: BlendMode = "normal"): CurveTables | undefined {
  const tables = look.filter === "curves" ? curveTables(look.curves) : levelTables(look.levels);
  return blend === "normal" && isIdentityTables(tables) ? undefined : tables;
}

function svgTables(look: TableLook, blend?: BlendMode): { id: string; tables: CurveTables } | undefined {
  const tables = adjustmentTables(look, blend);
  if (!tables) return undefined;
  const settings = look.filter === "curves" ? formatCurves(look.curves) : formatLevels(look.levels);
  const key = settings
    .replace(/\)/g, "")
    .replace(/\./g, "_")
    .replace(/[(, ]+/g, "-");
  const id = `${look.filter}-${key}`;
  return { id: blend ? `adjustment-${id}-${blend}` : id, tables };
}

// A layer's own look doesn't blend. A CSS function needs no SVG filter,
// and a browser draws no LUT file.
//
// A vignette's id names a `frame` it is given, or two frames would share the
// one filter.
function svgLook(look: AdjustmentLook, frame?: VignetteFrame): { id: string; tables?: CurveTables } | undefined {
  if (look.filter === "color-grading") return drawsGrading(look.grading) ? { id: gradingId(look.grading) } : undefined;
  if (look.filter === "film") return drawsFilm(look.film) ? { id: filmId(look.film) } : undefined;
  if (look.filter === "vignette") {
    if (!drawsVignette(look)) return undefined;
    const box = frame && [frame.x, frame.y, frame.width, frame.height].map(formatNumber).join("_");
    return { id: box ? `${vignetteId(look)}-${box}` : vignetteId(look) };
  }
  if (look.filter === "lut") return isBuiltInLook(look.lut) ? { id: `look-${look.lut}` } : undefined;
  if (look.filter === "channel-mixer") return drawsMixer(look) ? { id: mixerId(look) } : undefined;
  if (look.filter === "solid-color") return { id: `solid-color-${look.color.slice(1)}` };
  if (look.filter === "hue-saturation") return { id: `hue-saturation-${hueSaturationKey(look)}` };
  return isFunctionLook(look) ? undefined : svgTables(look);
}

const boxFrame = ({ width, height }: Size): VignetteFrame => ({ x: 0, y: 0, width, height });

/** What a vignette of a layer's own fills, where that isn't its element and
 * all it paints: the canvas for a group, whose element is an empty box, and
 * its frame for a shape, whose stroke may paint past it. */
export function vignetteFrame(layer: CanvasLayer, canvas: Size): VignetteFrame | undefined {
  if (layer.kind === "group") return boxFrame(canvas);
  return layer.kind === "shape" && !shownExtrusion(layer) ? shapeFrame(layer) : undefined;
}

/** A layer's shown adjustments as its `filter` lists them, in order. `frame`
 * is what a vignette fills where the element's box won't do. */
export function ownFilters(layer: LayerAdjustments, frame?: VignetteFrame): string[] {
  return (layer.adjustments ?? []).flatMap((look) => {
    if (look.hidden) return [];
    const svg = svgLook(look, frame);
    if (svg) return [`url('#${svg.id}')`];
    return isFunctionLook(look) ? [filterCss(look)] : [];
  });
}

/** Only a file LUT needs the host to supply its table. */
export function adjustmentChange(look: AdjustmentLook, blend?: BlendMode): ColorChange | undefined {
  if (look.filter === "color-grading") {
    return drawsGrading(look.grading) || (blend && blend !== "normal") ? { grading: look.grading } : undefined;
  }
  if (look.filter === "film") return drawsFilm(look.film) ? { film: look.film } : undefined;
  if (look.filter === "curves" || look.filter === "levels") {
    // Judged by the bytes the file's filter holds, or the file and a renderer
    // would skip different ones.
    if (!adjustmentTables(look, blend)) return undefined;
    if (look.filter === "curves") return { curves: channelCurves(look.curves, IDENTITY_CURVE, curveSamples) };
    return { curves: channelCurves(look.levels, DEFAULT_LEVELS, levelSamples) };
  }
  if (look.filter === "vignette") return drawsVignette(look, blend) ? { vignette: look.vignette } : undefined;
  if (look.filter === "channel-mixer" && !drawsMixer(look, blend)) return undefined;
  const matrices = adjustmentMatrices(look);
  return matrices && { matrices };
}

/** The color matrices a look draws through in turn, each result held to
 * [0, 1] before the next reads it. */
export function adjustmentMatrices(layer: AdjustmentLook): number[][][] | undefined {
  if ("amount" in layer) return [filterMatrix(layer.filter, layer.amount)];
  if (layer.filter === "brightness-contrast") {
    const contrast = layer.contrast / 100;
    return [lineMatrix(layer.brightness / 100, 0), lineMatrix(contrast, (1 - contrast) / 2)];
  }
  if (layer.filter === "hue-saturation") return hueSaturationMatrices(layer);
  if (layer.filter === "channel-mixer") return [mixerMatrix(layer.mixer)];
  if (layer.filter === "solid-color") return [rgbOf(layer.color).map((byte) => [0, 0, 0, byte / 255])];
  return layer.filter === "lut" && isBuiltInLook(layer.lut) ? [lookMatrix(layer.lut)] : undefined;
}

const lineMatrix = (slope: number, intercept: number) => [
  [slope, 0, 0, intercept],
  [0, slope, 0, intercept],
  [0, 0, slope, intercept],
];

// Hue and saturation turn and scale as hue-rotate() and saturate() do, in
// one matrix. Lightness comes after the clamp, so a channel saturation
// pushed past white darkens from white.
export function hueSaturationMatrices(look: Omit<HueSaturationLook, "filter">): number[][][] {
  const cos = Math.cos((look.hue * Math.PI) / 180);
  const sin = Math.sin((look.hue * Math.PI) / 180);
  const turn = [
    [0.213 + cos * 0.787 - sin * 0.213, 0.715 - cos * 0.715 - sin * 0.715, 0.072 - cos * 0.072 + sin * 0.928],
    [0.213 - cos * 0.213 + sin * 0.143, 0.715 + cos * 0.285 + sin * 0.14, 0.072 - cos * 0.072 - sin * 0.283],
    [0.213 - cos * 0.213 - sin * 0.787, 0.715 - cos * 0.715 + sin * 0.715, 0.072 + cos * 0.928 + sin * 0.072],
  ];
  const s = 1 + look.saturation / 100;
  const scale = [
    [0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s],
    [0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s],
    [0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s],
  ];
  const both = scale.map((row) =>
    [0, 1, 2].map((c) => row[0] * turn[0][c] + row[1] * turn[1][c] + row[2] * turn[2][c]),
  );
  const matrices = [both.map((row) => [...row, 0])];
  const l = look.lightness / 100;
  if (l > 0) matrices.push(lineMatrix(1 - l, l));
  if (l < 0) matrices.push(lineMatrix(1 + l, 0));
  return matrices;
}

// The filter's color matrix, as Filter Effects Level 1 defines each function,
// on unpremultiplied sRGB: one row a channel, the last column added.
export function filterMatrix(filter: AdjustmentFilter, amount: number): number[][] {
  const a = amount / 100;
  if (filter === "invert") return lineMatrix(1 - 2 * a, a);
  const g = 1 - a;
  if (filter === "grayscale") {
    return [
      [0.2126 + 0.7874 * g, 0.7152 - 0.7152 * g, 0.0722 - 0.0722 * g, 0],
      [0.2126 - 0.2126 * g, 0.7152 + 0.2848 * g, 0.0722 - 0.0722 * g, 0],
      [0.2126 - 0.2126 * g, 0.7152 - 0.7152 * g, 0.0722 + 0.9278 * g, 0],
    ];
  }
  return [
    [0.393 + 0.607 * g, 0.769 - 0.769 * g, 0.189 - 0.189 * g, 0],
    [0.349 - 0.349 * g, 0.686 + 0.314 * g, 0.168 - 0.168 * g, 0],
    [0.272 - 0.272 * g, 0.534 - 0.534 * g, 0.131 + 0.869 * g, 0],
  ];
}

// Chromium truncates SVG table values to bytes. Rounding up by less than
// 0.001 also gives the same byte in a renderer that rounds to nearest.
const TRANSFER_VALUES = Array.from({ length: 256 }, (_, byte) => Math.ceil((byte * 1000) / 255) / 1000);

// Levels, brightness and contrast, and matrices blend an opaque copy before
// restoring the backdrop's coverage. A layer's own filter spans the page, so
// forcing its alpha to one would paint over everything around the layer.
function adjustmentTransfer(layer: AdjustmentLook, tables?: CurveTables, own = false): string {
  if (layer.filter === "color-grading") {
    const steps = gradingSteps(layer.grading);
    return own ? `${steps}<feComposite in2="SourceGraphic" operator="in"/>` : steps;
  }
  if (layer.filter === "film") {
    const steps = filmSteps(layer.film);
    return own ? `${steps}<feComposite in2="SourceGraphic" operator="in"/>` : steps;
  }
  if (tables) {
    const channels = tables.map((table, i) => {
      const values = Array.from(table, (byte) => TRANSFER_VALUES[byte]).join(" ");
      return `<feFunc${"RGB"[i]} type="table" tableValues="${values}"/>`;
    });
    const opaque = !own && (layer.filter === "levels" || layer.filter === "brightness-contrast");
    const alpha = opaque ? '<feFuncA type="linear" slope="0" intercept="1"/>' : "";
    return `<feComponentTransfer in="SourceGraphic">${channels.join("")}${alpha}</feComponentTransfer>`;
  }
  return (adjustmentMatrices(layer) ?? [])
    .map((matrix, step) => {
      const values = matrix.flatMap((row) => [...row.slice(0, 3), 0, row[3]]).map(formatNumber);
      const alpha = own || step > 0 ? "0 0 0 1 0" : "0 0 0 0 1";
      const input = step === 0 ? ' in="SourceGraphic"' : "";
      return `<feColorMatrix${input} type="matrix" values="${values.join(" ")} ${alpha}"/>`;
    })
    .join("");
}

// A vignette's frame is the element it draws on.
const BOX_UNITS = ' primitiveUnits="objectBoundingBox"';
const OPAQUE_COPY =
  '<feComponentTransfer in="SourceGraphic" result="opaque"><feFuncA type="linear" slope="0" intercept="1"/></feComponentTransfer>';

/** The filter a layer's own look draws through, over a region spanning any
 * layer; none for one CSS or no filter draws. */
export function lookFilter(look: AdjustmentLook, frame?: VignetteFrame): { id: string; html: string } | undefined {
  const svg = svgLook(look, frame);
  if (!svg) return undefined;
  const oval = look.filter === "vignette";
  const steps = oval
    ? vignetteSteps(look.vignette, "SourceGraphic", frame)
    : adjustmentTransfer(look, svg.tables, true);
  return {
    id: svg.id,
    html: `<filter id="${svg.id}" filterUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000"${oval && !frame ? BOX_UNITS : ""} color-interpolation-filters="sRGB">${steps}</filter>`,
  };
}

/** The SVG filters derived from adjustments and effects, then the masks. An
 * adjustment blends its result over what lies beneath and keeps the
 * backdrop's coverage, so its drawing composites as a layer's. A layer's own
 * look changes its pixels alone, over a region spanning any layer. */
export function canvasFilters(
  layers: readonly CanvasLayer[],
  canvas: Size,
  masks: ReadonlyMap<CanvasLayer, DrawnMask> = new Map(),
): string | undefined {
  return filterBlock(layers, canvas, masks, new Map());
}

function filterBlock(
  layers: readonly CanvasLayer[],
  canvas: Size,
  masks: ReadonlyMap<CanvasLayer, DrawnMask>,
  filters: Map<string, string>,
): string | undefined {
  for (const layer of everyLayer(layers)) {
    const stroke = filtersStroke(layer);
    if (stroke) filters.set(strokeId(stroke), strokeFilter(stroke));
    const shown = takesEffects(layer) ? shownEffects(layer) : undefined;
    if (shown?.blur && filtersBlur(shown.blur)) filters.set(blurId(shown.blur), blurFilter(shown.blur));
    if (shown?.innerGlow) filters.set(glowId("inner", shown.innerGlow), glowFilter("inner", shown.innerGlow));
    if (shown?.outerGlow) filters.set(glowId("outer", shown.outerGlow), glowFilter("outer", shown.outerGlow));
    const frame = vignetteFrame(layer, canvas);
    for (const look of (takesEffects(layer) && layer.adjustments) || []) {
      const drawn = look.hidden ? undefined : lookFilter(look, frame);
      if (drawn) filters.set(drawn.id, drawn.html);
    }
    if (layer.kind !== "adjustment") continue;
    const filter = svgAdjustment(layer);
    if (!filter || filters.has(filter.id)) continue;
    const { id, tables } = filter;
    const boxed = layer.filter === "vignette" ? BOX_UNITS : "";
    const steps =
      layer.filter === "vignette"
        ? `${OPAQUE_COPY}${vignetteSteps(layer.vignette, "opaque")}`
        : adjustmentTransfer(layer, tables);
    filters.set(
      id,
      `<filter id="${id}" x="0" y="0" width="1" height="1"${boxed} color-interpolation-filters="sRGB">${steps}<feBlend in2="SourceGraphic" mode="${layer.blend ?? "normal"}"/><feComposite in2="SourceGraphic" operator="in"/></filter>`,
    );
  }
  for (const { parts } of masks.values()) for (const [id, html] of parts) filters.set(id, html);
  if (!filters.size) return undefined;
  const lines = [...filters.values()].map((filter) => `    ${filter}`).join("\n");
  return `<svg data-role="filters" width="0" height="0" aria-hidden="true" style="position: absolute">\n${lines}\n  </svg>`;
}

// Only a file save can carry its own SVG definitions forward. The editor
// builds its live SVG entirely from settings. A mask may itself refer to a
// picture and a blur in the same block.
function retainedFilters(parsed: ParsedCanvas, layers: readonly CanvasLayer[]): Map<string, string> {
  const held = parsed.source?.filters;
  const keep = new Map<string, string>();
  if (!held) return keep;
  const wanted = new Set<string>();
  const collect = (markup: string) => {
    for (const match of decodeHTML(markup).matchAll(/(?:url\(\s*['"]?|href=["'])#([\w.-]+)/g)) wanted.add(match[1]);
  };
  for (const layer of everyLayer(layers)) if (layer.kind === "unsupported") collect(layer.markup);
  if (!wanted.size) return keep;
  const block = parsed.html.slice(held.start, held.end);
  const definitions = new Map<string, string>();
  for (const node of parse(block).querySelector("svg")?.childNodes ?? []) {
    if (!isElement(node) || !["FILTER", "MASK", "IMAGE"].includes(node.tagName)) continue;
    const id = node.getAttribute("id");
    if (id) definitions.set(id, block.slice(node.range[0], node.range[1]));
  }
  for (const id of wanted) {
    const definition = definitions.get(id);
    if (definition) collect(definition);
  }
  for (const [id, definition] of definitions) if (wanted.has(id)) keep.set(id, definition);
  return keep;
}

function drawing(layer: Pick<CanvasLayer, "opacity" | "blend" | "hidden">, stack: number | undefined): string[] {
  const parts: string[] = [];
  if (layer.opacity !== 1) parts.push(`opacity: ${formatNumber(layer.opacity)}`);
  if (layer.blend && layer.blend !== "normal") parts.push(`mix-blend-mode: ${layer.blend}`);
  if (layer.hidden) parts.push("visibility: hidden");
  if (stack !== undefined) parts.push(`z-index: ${stack}`);
  return parts;
}

/** Each layer's stacking position, counted from 1 at the bottom of the
 * canvas or of the isolated group it sits in. A pass-through group's layers
 * are counted with those around the group, so they paint among them; the
 * group itself has none. */
export function stackPositions(layers: readonly CanvasLayer[]): Map<CanvasLayer, number> {
  const positions = new Map<CanvasLayer, number>();
  const count = (list: readonly CanvasLayer[], from: number): number => {
    let next = from;
    for (const layer of list.toReversed()) {
      if (layer.kind === "group" && !isIsolated(layer)) {
        next = count(layer.layers, next);
        continue;
      }
      positions.set(layer, next++);
      if (layer.kind === "group") count(layer.layers, 1);
    }
    return next;
  };
  count(layers, 1);
  return positions;
}

/** The layer list's inline `style`: the canvas's size, and what stops an
 * adjustment's backdrop at the canvas when `layers` hold one. */
export function listStyle(width: number, height: number, layers: readonly CanvasLayer[] = []): string {
  return [`width: ${width}px`, `height: ${height}px`, ...backdropRoot(layers)].join("; ");
}

function formatNumber(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

interface Writing extends NewLayers {
  html: string;
  sources: LayerSource[];
  read: Map<number, CanvasLayer>;
  seen: Set<number>;
}

interface Size {
  width: number;
  height: number;
}

// Each shown mask as the file at `canvasPath` draws it. Its id comes from its
// path as written, so a download that puts the picture's bytes in place of its
// URL keeps every id.
function fileMasks(
  layers: readonly CanvasLayer[],
  canvas: Size,
  canvasPath: string,
  urlOf: (src: string) => string | undefined = () => undefined,
): Map<CanvasLayer, DrawnMask> {
  return layerMasks(layers, { width: canvas.width, height: canvas.height }, ({ src }) => ({
    key: src,
    url: urlOf(src) ?? derivedSrc(src, canvasPath),
  }));
}

// The light a canvas of `layers` writes: none at the default, or without a
// layer among them for it to light, one whose depth is switched off counted.
function listLight(layers: readonly CanvasLayer[], light: ObjectLight | undefined): string | undefined {
  if (!light || isDefaultLight(light)) return undefined;
  return everyLayer(layers).some(takesLight) ? lightValue(light) : undefined;
}

/** The file after `edit`, patched into the text `parsed` was read from, or
 * written whole for a blank file. Throws for a canvas read read-only. */
export function writeCanvas(parsed: ParsedCanvas, edit: CanvasEdit, canvasPath: string): string {
  if (parsed.readOnly) throw new Error(`This canvas is read-only: ${parsed.readOnly}`);
  const { source } = parsed;
  if (!source) {
    const infinite = edit.infinite ?? parsed.infinite === true;
    return newCanvasHtml({ name: parsed.name, metadata: parsed.metadata, ...edit, infinite }, canvasPath);
  }
  const { html } = parsed;
  const { list } = source;
  const read = new Map<number, CanvasLayer>();
  for (const layer of everyLayer(parsed.layers)) if (layer.key !== undefined) read.set(layer.key, layer);
  const writing: Writing = {
    html,
    sources: source.layers,
    read,
    seen: new Set(),
    stacks: stackPositions(edit.layers),
    masks: fileMasks(edit.layers, edit, canvasPath),
    canvasPath,
    size: { width: edit.width, height: edit.height },
    newId: idsBesides(everyLayer(parsed.layers)),
  };
  const content = listContent(writing, list, edit.layers);
  const ppi = edit.ppi === undefined ? parsed.ppi : (edit.ppi ?? undefined);
  const infinite = edit.infinite ?? parsed.infinite === true;
  const light = listLight(edit.layers, edit.light ?? parsed.light);
  const listTag = patchTag(html, list.tag, [
    ["data-width", String(edit.width), true],
    ["data-height", String(edit.height), true],
    ["data-ppi", ppi === undefined ? undefined : String(ppi), ppi !== parsed.ppi],
    ["data-extent", infinite ? "infinite" : undefined, infinite !== (parsed.infinite === true)],
    ["data-light", light, light !== listLight(parsed.layers, parsed.light)],
    ["style", listStyle(edit.width, edit.height, edit.layers), true],
  ]);

  const edits: { start: number; end: number; text: string }[] = [
    { start: list.tag.start, end: list.tag.end, text: listTag },
    { start: list.contentStart, end: list.contentEnd, text: content },
  ];
  const faces = fontFaces(edit.layers, canvasPath);
  edits.push(...sheetEdits(html, source, edit.layers, writing.masks, faces));
  edits.push(...facesEdits(html, source, faces));
  const filters = filterBlock(edit.layers, edit, writing.masks, retainedFilters(parsed, edit.layers));
  edits.push(...filtersEdits(html, source, filters));
  return applyEdits(html, edits);
}

// Hide an unsupported layer in the standalone file without touching its
// element. Positions work even for layers without a unique id.
function sheetEdits(
  html: string,
  source: NonNullable<ParsedCanvas["source"]>,
  layers: readonly CanvasLayer[],
  masks: ReadonlyMap<CanvasLayer, DrawnMask>,
  faces: string | undefined,
): { start: number; end: number; text: string }[] {
  const rules = [CANVAS_STYLESHEET];
  const walk = (list: readonly CanvasLayer[], at: string) => {
    list.forEach((layer, index) => {
      const item = `${at} > li:nth-of-type(${index + 1})`;
      if (layer.kind === "unsupported") rules.push(`${item} { display: none !important; }`);
      if (layer.kind === "group") walk(layer.layers, masks.has(layer) ? `${item} > div > div > ol` : `${item} > ol`);
    });
  };
  walk(layers, 'ol[data-role="layers"]');
  const sheet = `<style>\n${rules.join("\n")}\n</style>`;
  const { style, headEnd, headAt } = source;
  if (style) return html.slice(style.start, style.end) === sheet ? [] : [{ ...style, text: sheet }];
  if (headEnd !== undefined) return [{ start: headEnd, end: headEnd, text: `  ${sheet}\n` }];
  if (rules.length > 1) return [{ start: headAt, end: headAt, text: `<head>${sheet}${faces ?? ""}</head>` }];
  return [];
}

/** The file with `metadata` in its metadata block, every other byte as
 * written: in place of the block it has, else just before the layer list. A
 * blank file is written whole. Throws for a canvas read read-only. */
export function writeCanvasMetadata(
  parsed: ParsedCanvas,
  metadata: readonly MetadataEntry[],
  canvasPath: string,
): string {
  if (parsed.readOnly) throw new Error(`This canvas is read-only: ${parsed.readOnly}`);
  const { source, html } = parsed;
  if (!source) {
    const { name, width, height, ppi, layers } = parsed;
    return newCanvasHtml(
      { name, metadata, width, height, ppi, infinite: parsed.infinite === true, layers },
      canvasPath,
    );
  }
  const block = metadataBlock(metadata).trimStart();
  if (source.metadata) return applyEdits(html, [{ ...source.metadata, text: block }]);
  const at = source.list.tag.start;
  return applyEdits(html, [{ start: at, end: at, text: `${block}\n\n${lineIndent(html, at)}` }]);
}

// What puts `filters` after the layer list in place of the filters the file
// has: in their place, else just after the list; none removes them.
function filtersEdits(
  html: string,
  source: NonNullable<ParsedCanvas["source"]>,
  filters: string | undefined,
): { start: number; end: number; text: string }[] {
  const held = source.filters;
  if (held) {
    if (filters === undefined) return [{ start: spaceBefore(html, held.start), end: held.end, text: "" }];
    return html.slice(held.start, held.end) === filters ? [] : [{ ...held, text: filters }];
  }
  if (filters === undefined) return [];
  return [{ start: source.listEnd, end: source.listEnd, text: `\n  ${filters}` }];
}

// What puts `faces` in the file's head in place of the font faces it has: in
// their place, else after the stylesheet; none removes them.
function facesEdits(
  html: string,
  source: NonNullable<ParsedCanvas["source"]>,
  faces: string | undefined,
): { start: number; end: number; text: string }[] {
  const { fonts } = source;
  if (fonts) {
    if (faces === undefined) return [{ start: spaceBefore(html, fonts.start), end: fonts.end, text: "" }];
    return html.slice(fonts.start, fonts.end) === faces ? [] : [{ ...fonts, text: faces }];
  }
  if (faces === undefined) return [];
  if (source.style) return [{ start: source.style.end, end: source.style.end, text: `\n  ${faces}` }];
  if (source.headEnd !== undefined) return [{ start: source.headEnd, end: source.headEnd, text: `  ${faces}\n` }];
  return [];
}

/** A download inlines each available image, mask and font face, keeping
 * the layer paths so the layers stay editable. */
export function withInlinedFiles(
  parsed: ParsedCanvas,
  canvasPath: string,
  srcOf: (src: string) => string | undefined,
  fontOf: (font: string) => string | undefined = () => undefined,
  maskOf: (src: string) => string | undefined = () => undefined,
): string {
  const { html, source } = parsed;
  if (!source) return html;
  const faces = fontFaces(parsed.layers, canvasPath, (font) => fontOf(font) ?? derivedSrc(font, canvasPath));
  const edits = facesEdits(html, source, faces);
  const stacks = stackPositions(parsed.layers);
  const masks = fileMasks(parsed.layers, parsed, canvasPath, maskOf);
  if (parsed.undrawn.length) edits.push(...sheetEdits(html, source, parsed.layers, masks, faces));
  if (masks.size) {
    const filters = filterBlock(parsed.layers, parsed, masks, retainedFilters(parsed, parsed.layers));
    edits.push(...filtersEdits(html, source, filters));
  }
  for (const layer of everyLayer(parsed.layers)) {
    if (!drawsPicture(layer) || layer.key === undefined) continue;
    const from = source.layers[layer.key];
    const src = from && srcOf(pictureSrc(layer));
    if (!from || src === undefined) continue;
    if (layer.kind === "object" || layer.kind === "shape") {
      edits.push(...pictureEdits(html, from, pictureDrawing(layer, parsed), src));
      continue;
    }
    if (layer.kind === "text") {
      const context = { stacks, masks, canvasPath, size: parsed };
      const text = patchTag(html, from.tag, [["style", fileTextStyle(context, layer, src), true]]);
      edits.push({ start: from.tag.start, end: from.tag.end, text });
      const boxes = from.boxes && boxesHtml(context, layer, src);
      if (from.boxes && boxes) edits.push({ ...from.boxes.open, text: boxes });
      continue;
    }
    const drawn = pictureDrawing(layer, parsed);
    const url = imageUrl(drawn, src);
    if (layer.replacementFit) {
      const text = patchTag(html, from.tag, [["style", layerStyle(drawn, stacks.get(layer) ?? 1), true]]);
      edits.push({ start: from.tag.start, end: from.tag.end, text });
    }
    if (from.image) {
      const size = imageSize(drawn);
      const text = patchTag(html, from.image, [
        ["src", url, true],
        ["width", size?.width, !!layer.replacementFit],
        ["height", size?.height, !!layer.replacementFit],
        ["style", boxedImageStyle(layer), !!layer.replacementFit],
      ]);
      edits.push({ start: from.image.start, end: from.image.end, text });
    } else {
      edits.push({ start: from.contentEnd, end: from.contentEnd, text: imageHtml(url, drawn) });
    }
  }
  return applyEdits(html, edits);
}

// A list's content holding `layers`, each kept element patched where its
// text now goes, so a layer moved into or out of a group moves whole.
function listContent(writing: Writing, list: ListSource, layers: readonly CanvasLayer[]): string {
  const { html } = writing;
  const indent = list.layers.length ? lineIndent(html, list.layers[0].start) : `${lineIndent(html, list.tag.start)}  `;
  return rebuildList(
    html,
    list,
    layers.map((layer) => writeLayer(writing, layer, indent)),
  );
}

function writeLayer(writing: Writing, layer: CanvasLayer, indent: string): string {
  if (layer.key === undefined) {
    return newLayerHtml(layer, writing, indent, (each, at) => writeLayer(writing, each, at));
  }
  const from = writing.sources[layer.key];
  const was = writing.read.get(layer.key);
  if (!from || !was || writing.seen.has(layer.key) || (was.kind === "group") !== (layer.kind === "group")) {
    throw new Error(`No layer ${layer.key} to keep`);
  }
  writing.seen.add(layer.key);
  if (layer.kind === "unsupported") {
    const original = writing.html.slice(from.start, from.end);
    if (was.kind !== "unsupported" || layer.markup !== original) throw new Error(`Can't change layer ${layer.key}`);
    return original;
  }
  if (layer.kind === "group") return patchGroup(writing, from, was as CanvasGroup, layer);
  if (layer.kind === "text") {
    if (was.kind !== "text") throw new Error(`Layer ${layer.key} isn't text`);
    return patchText(writing, from, was, layer);
  }
  if (layer.kind === "shape") {
    if (was.kind !== "shape") throw new Error(`Layer ${layer.key} isn't a shape`);
    return patchShape(writing, from, was, layer);
  }
  if (isFillLayer(layer)) {
    if (!isFillLayer(was) || was.kind !== layer.kind) throw new Error(`Layer ${layer.key} isn't a ${layer.kind}`);
    return patchFill(writing, from, was, layer);
  }
  if (layer.kind === "adjustment") {
    if (was.kind !== "adjustment") throw new Error(`Layer ${layer.key} isn't an adjustment`);
    return patchAdjustment(writing, from, was, layer);
  }
  if (layer.kind === "object") {
    if (was.kind !== "object") throw new Error(`Layer ${layer.key} isn't an object`);
    return patchObject(writing, from, was, layer);
  }
  if (!isImageLayer(was) && was.kind !== "object") throw new Error(`Layer ${layer.key} is ${was.kind}`);
  return patchLayer(writing, from, was, layer);
}

// What an adjustment layer's element says about its look, as `[name, value]`:
// undefined for what its type has no use for.
function lookAttributes(layer: CanvasAdjustmentLayer): [string, string | undefined][] {
  const lut = layer.filter === "lut" ? layer : undefined;
  const file = lut && isLutPath(lut.lut);
  return [
    ["data-settings", layer.filter === "lut" ? undefined : settingsValue(layer)],
    ["data-src", file ? lut.lut : undefined],
    ["data-src-digest", file ? lut.srcDigest : undefined],
    ["data-look", file ? undefined : lut?.lut || undefined],
  ];
}

function patchAdjustment(
  writing: Writing,
  from: LayerSource,
  was: CanvasAdjustmentLayer,
  layer: CanvasAdjustmentLayer,
): string {
  const { html, size } = writing;
  const element = html.slice(from.start, from.end);
  const before = new Map(lookAttributes(was));
  const style = adjustmentStyle(
    layer,
    writing.stacks.get(layer) ?? 1,
    size.width,
    size.height,
    writing.masks.get(layer),
  );
  const tag = patchTag(html, from.tag, [
    ["data-type", layer.filter, layer.filter !== was.filter],
    ...drawingAttributes(layer, was),
    ...lookAttributes(layer).map(([name, next]): [string, string | undefined, boolean] => [
      name,
      next,
      next !== before.get(name),
    ]),
    ...maskAttributes(layer, was),
    ["style", style, true],
  ]);
  return applyEdits(element, [{ start: 0, end: from.tag.end - from.start, text: tag }]);
}

// The list's content with `items` in its layers' places: each gap between
// elements stays where it was, a layer added past the old count takes the
// last gap's shape, and one removed takes its gap with it.
function rebuildList(html: string, list: ListSource, items: string[]): string {
  const { layers } = list;
  if (layers.length === 0) {
    const inside = html.slice(list.contentStart, list.contentEnd);
    const indent = lineIndent(html, list.tag.start);
    if (items.length === 0) return inside;
    return `${items.map((item) => `\n${indent}  ${item}`).join("")}\n${indent}`;
  }
  const lead = html.slice(list.contentStart, layers[0].start);
  const tail = html.slice(layers[layers.length - 1].end, list.contentEnd);
  const gaps = layers.slice(1).map((layer, i) => html.slice(layers[i].end, layer.start));
  const gap = gaps.at(-1) ?? `\n${lineIndent(html, layers[0].start)}`;
  if (items.length === 0) return lead.replace(/\S[\s\S]*$/, "") + tail.replace(/^\s*/, "");
  return lead + items.map((item, i) => (i === 0 ? item : (gaps[i - 1] ?? gap) + item)).join("") + tail;
}

function lineIndent(html: string, at: number): string {
  const lineStart = html.lastIndexOf("\n", at - 1) + 1;
  return /^[ \t]*/.exec(html.slice(lineStart, at))?.[0] ?? "";
}

// What a layer's element says about its drawing, lock and label color, as
// `[name, value, changed]` for patchTag: a value at its default is left out.
function drawingAttributes(layer: CanvasLayer, was: CanvasLayer): [string, string | undefined, boolean][] {
  const blend = layer.blend ?? "normal";
  return [
    ["data-name", layer.name, layer.name !== was.name],
    ["data-opacity", formatNumber(layer.opacity), layer.opacity !== was.opacity],
    ["data-blend", blend === "normal" ? undefined : blend, blend !== (was.blend ?? "normal")],
    ["data-visibility", layer.hidden ? "hidden" : undefined, Boolean(layer.hidden) !== Boolean(was.hidden)],
    ["data-lock", layer.locked ? "locked" : undefined, Boolean(layer.locked) !== Boolean(was.locked)],
    ["data-label-color", layer.labelColor, layer.labelColor !== was.labelColor],
  ];
}

// What a layer's element says about its mask, as drawingAttributes says it.
function maskAttributes(layer: LayerFields, was?: LayerFields): [string, string | undefined, boolean][] {
  const [now, before] = [maskValues(layer.mask), maskValues(was?.mask)];
  return MASK_ATTRIBUTES.map((name) => [name, now[name], now[name] !== before[name]]);
}

// The start tags of the two boxes a layer draws its content in, none without
// a mask that shows. `url` is as in fileTextStyle.
function boxesHtml(
  { masks, size, canvasPath }: Pick<NewLayers, "masks" | "size" | "canvasPath">,
  layer: CanvasLayer,
  url?: string,
): string | undefined {
  const mask = masks.get(layer);
  if (!mask || !takesEffects(layer)) return undefined;
  const { outer, inner } = maskBoxStyles(layer, mask, size);
  const picture = layer.kind === "text" && drawsPicture(layer) ? snapshotStyle(layer, canvasPath, url) : "";
  const styles = [inner, picture].filter(Boolean).join("; ");
  return `<div data-role="mask" style="${escapeHtml(outer)}"><div${styles ? ` style="${escapeHtml(styles)}"` : ""}>`;
}

const BOXES_END = "</div></div>";

const inBoxes = (boxes: string | undefined, content: string) => (boxes ? `${boxes}${content}${BOXES_END}` : content);

// `edits` to a layer's content, with what puts it in the boxes its mask draws
// in, or takes it out of them.
function boxedEdits(
  writing: Writing,
  from: LayerSource,
  layer: CanvasLayer,
  edits: { start: number; end: number; text: string }[],
): { start: number; end: number; text: string }[] {
  const boxes = boxesHtml(writing, layer);
  const held = from.boxes;
  if (!held && !boxes) return edits;
  const { open, close } = held ?? {
    open: { start: from.tag.end, end: from.tag.end },
    close: { start: from.contentEnd, end: from.contentEnd },
  };
  if (held && boxes)
    return writing.html.slice(open.start, open.end) === boxes ? edits : [{ ...open, text: boxes }, ...edits];
  return [{ ...open, text: boxes ?? "" }, ...edits, { ...close, text: boxes ? BOXES_END : "" }];
}

// What a layer's element says about its adjustments and effects, as
// drawingAttributes says it; a new layer's are all wanted.
function effectAttributes(
  layer: LayerEffects & LayerAdjustments,
  was?: LayerEffects & LayerAdjustments,
): [string, string | undefined, boolean][] {
  const adjust = (each: LayerAdjustments) => (each.adjustments?.length ? adjustValue(each.adjustments) : undefined);
  const adjusted = adjust(layer);
  const blur = layer.blur && blurValue(layer.blur);
  const stroke = layer.stroke && strokeValue(layer.stroke);
  const shadow = layer.shadow && shadowValue(layer.shadow);
  const glow = (key: "innerGlow" | "outerGlow", name: string): [string, string | undefined, boolean] => {
    const written = layer[key] && glowValue(layer[key]);
    const before = was?.[key];
    return [name, written, written !== (before && glowValue(before))];
  };
  return [
    ["data-adjust", adjusted, adjusted !== (was && adjust(was))],
    ["data-blur", blur, blur !== (was?.blur && blurValue(was.blur))],
    ["data-stroke", stroke, stroke !== (was?.stroke && strokeValue(was.stroke))],
    glow("innerGlow", "data-inner-glow"),
    glow("outerGlow", "data-outer-glow"),
    ["data-shadow", shadow, shadow !== (was?.shadow && shadowValue(was.shadow))],
  ];
}

// A new layer's attributes for its effects and its mask.
function newEffectAttributes(layer: LayerFields & LayerEffects & LayerAdjustments): [string, string][] {
  return [...writtenPairs(effectAttributes(layer)), ...maskPairs(layer)];
}

const maskPairs = (layer: LayerFields) => writtenPairs(maskAttributes(layer));

const writtenPairs = (attributes: readonly [string, string | undefined, boolean][]) =>
  attributes.flatMap(([name, written]): [string, string][] => (written === undefined ? [] : [[name, written]]));

// A layer's element with `tag` for its start tag and `edits`, placed in the
// file, made to its content.
function patchElement(
  writing: Writing,
  from: LayerSource,
  layer: CanvasLayer,
  tag: string,
  edits: { start: number; end: number; text: string }[],
): string {
  const all = [{ start: from.tag.start, end: from.tag.end, text: tag }, ...boxedEdits(writing, from, layer, edits)];
  return applyEdits(
    writing.html.slice(from.start, from.end),
    all.map(({ start, end, text }) => ({ start: start - from.start, end: end - from.start, text })),
  );
}

// An object made into an image stays the same element, so it keeps its id, and
// loses what an image without depth has no use for.
function patchLayer(
  writing: Writing,
  from: LayerSource,
  before: CanvasImageLayer | CanvasObjectLayer,
  layer: CanvasImageLayer,
): string {
  const { html } = writing;
  const made = before.kind === "object";
  const was = made ? asImage(before, writing.size) : before;
  const drawn = pictureDrawing(layer, writing.size);
  const tag = patchTag(html, from.tag, [
    ["data-type", undefined, made],
    ["data-shading", undefined, made],
    ...extrusionAttributes(layer, was).map(([name, written, changed]): [string, string | undefined, boolean] => [
      name,
      written,
      made || changed,
    ]),
    ...drawingAttributes(layer, was),
    ["data-src", layer.src, made || layer.src !== was.src],
    ["data-src-digest", layer.srcDigest, layer.srcDigest !== was.srcDigest],
    ["data-x", String(layer.x), layer.x !== was.x],
    ["data-y", String(layer.y), layer.y !== was.y],
    ["data-width", layer.width === undefined ? undefined : String(layer.width), layer.width !== was.width],
    ["data-height", layer.height === undefined ? undefined : String(layer.height), layer.height !== was.height],
    [
      "data-replacement-fit",
      layer.replacementFit,
      layer.replacementFit !== value(from.tag, "data-replacement-fit")?.trim(),
    ],
    ["data-replacement-align", layer.replacementAlign, layer.replacementAlign !== was.replacementAlign],
    ["data-scale-x", layer.scaleX?.toString(), layer.scaleX !== was.scaleX],
    ["data-scale-y", layer.scaleY?.toString(), layer.scaleY !== was.scaleY],
    ["data-scale-canvas", scaleCanvasValue(layer), scaleCanvasValue(layer) !== scaleCanvasValue(was)],
    ["data-rotation", layer.rotation ? String(layer.rotation) : undefined, layer.rotation !== was.rotation],
    ...effectAttributes(layer, was),
    ...maskAttributes(layer, was),
    ["style", layerStyle(drawn, writing.stacks.get(layer) ?? 1), true],
  ]);
  const src = imageUrl(drawn, derivedSrc(drawn.src, writing.canvasPath));
  const scaled = !!layer.replacementFit || !!was.replacementFit;
  return patchElement(writing, from, layer, tag, pictureEdits(html, from, drawn, src, scaled));
}

// What makes the `<img>` in a layer's element show `src` at the size `drawn`
// has. `styled` is for one whose own style may need to change without a mask.
function pictureEdits(
  html: string,
  from: LayerSource,
  drawn: CanvasImageLayer | CanvasObjectLayer,
  src: string | undefined,
  styled = false,
): { start: number; end: number; text: string }[] {
  if (!from.image) return drawnEdits(from, imageHtml(src, drawn), "image");
  const size = imageSize(drawn);
  const text = patchTag(html, from.image, [
    ["src", src, true],
    ["width", size?.width, true],
    ["height", size?.height, true],
    ["style", boxedImageStyle(drawn), styled || !!shownMask(drawn) || !!from.boxes],
  ]);
  return [{ start: from.image.start, end: from.image.end, text }];
}

// What a text layer's element says about its type, as `[name, value,
// changed]` for patchTag: a value at its default is left out, but the size,
// which is always written.
function typeAttributes(layer: CanvasTextLayer, was?: CanvasTextLayer): [string, string | undefined, boolean][] {
  const unless = <T>(value: T, fallback: T, text: string) => (value === fallback ? undefined : text);
  return [
    ["data-x", String(layer.x), layer.x !== was?.x],
    ["data-y", String(layer.y), layer.y !== was?.y],
    ["data-width", layer.width === undefined ? undefined : String(layer.width), layer.width !== was?.width],
    ["data-rotation", layer.rotation ? String(layer.rotation) : undefined, layer.rotation !== was?.rotation],
    ["data-font", layer.font, layer.font !== was?.font],
    ["data-font-family", layer.fontFamily, layer.fontFamily !== was?.fontFamily],
    ["data-weight", weightValue(layer), weightValue(layer) !== (was && weightValue(was))],
    ["data-size", formatNumber(layer.size), layer.size !== was?.size],
    [
      "data-line-height",
      unless(layer.lineHeight, TEXT_DEFAULTS.lineHeight, formatNumber(layer.lineHeight)),
      layer.lineHeight !== was?.lineHeight,
    ],
    ["data-tracking", layer.tracking ? String(layer.tracking) : undefined, layer.tracking !== was?.tracking],
    ["data-color", layer.color, layer.color !== was?.color],
    ["data-align", unless<string>(layer.align, TEXT_DEFAULTS.align, layer.align), layer.align !== was?.align],
  ];
}

// A text layer's inline `style` in the file: one given depth takes the place of
// its snapshot and draws it, as its mask's inner box does while it has one.
// `url` is the snapshot's where its own path won't do.
function fileTextStyle(
  { stacks, masks, canvasPath, size }: Omit<NewLayers, "newId">,
  layer: CanvasTextLayer,
  url?: string,
): string {
  const stack = stacks.get(layer) ?? 1;
  if (!drawsPicture(layer)) return textStyle(layer, stack, fileFontFamily(layer));
  const placed = layerStyle(pictureDrawing(layer, size), stack);
  return masks.has(layer) ? placed : `${placed}; ${snapshotStyle(layer, canvasPath, url)}`;
}

// The words stay the element's content, so they are set at no size.
function snapshotStyle({ extrusion }: CanvasSolidText, canvasPath: string, url?: string): string {
  const { snapshot, box } = extrusion;
  const src = url ?? derivedSrc(snapshot, canvasPath);
  const picture = src === undefined ? [] : [`background: url(${cssString(src)}) 0 0 / 100% 100% no-repeat`];
  return [`width: ${box.width}px`, `height: ${box.height}px`, "font-size: 0", ...picture].join("; ");
}

function patchText(writing: Writing, from: LayerSource, was: CanvasTextLayer, layer: CanvasTextLayer): string {
  const tag = patchTag(writing.html, from.tag, [
    ...drawingAttributes(layer, was),
    ...typeAttributes(layer, was),
    ...extrusionAttributes(layer, was),
    ...effectAttributes(layer, was),
    ...maskAttributes(layer, was),
    ["style", fileTextStyle(writing, layer), true],
  ]);
  const said = layer.text !== was.text && from.text;
  return patchElement(writing, from, layer, tag, said ? [{ ...said, text: escapeText(layer.text) }] : []);
}

// A shape's setting as its attribute holds it, or nothing at its default: a
// radius every corner shares is written once.
function settingText(layer: CanvasShapeLayer, setting: ShapeSetting): string | undefined {
  const set = layer[setting];
  if (set === undefined || set === SHAPE_DEFAULTS[setting]) return undefined;
  if (typeof set !== "object") return String(set);
  if ("start" in set) return arrowheadText(set);
  if (new Set(set).size > 1) return set.join(" ");
  return set[0] ? String(set[0]) : undefined;
}

// What a shape layer's element says about its shape, as typeAttributes says
// a text's type. A setting the shape has no use for is left out, or taken off
// when another shape had it. By attribute, as two settings share one.
function shapeAttributes(layer: CanvasShapeLayer, was?: CanvasShapeLayer): [string, string | undefined, boolean][] {
  const written = (of: CanvasShapeLayer) =>
    new Map(SHAPE_SETTINGS[of.shape].map((setting) => [SHAPE_SETTING_ATTRIBUTES[setting], settingText(of, setting)]));
  const now = written(layer);
  const before = was && written(was);
  const filling = (of?: CanvasShapeLayer) => of?.gradient && gradientText(of.gradient);
  return [
    ["data-shape", layer.shape, layer.shape !== was?.shape],
    ["data-x", String(layer.x), layer.x !== was?.x],
    ["data-y", String(layer.y), layer.y !== was?.y],
    ["data-width", String(layer.width), layer.width !== was?.width],
    ["data-height", String(layer.height), layer.height !== was?.height],
    ["data-rotation", layer.rotation ? String(layer.rotation) : undefined, layer.rotation !== was?.rotation],
    ["data-color", layer.color, layer.color !== was?.color],
    ["data-gradient", filling(layer), filling(layer) !== filling(was)],
    ...[...new Set(Object.values(SHAPE_SETTING_ATTRIBUTES))].map((name): [string, string | undefined, boolean] => [
      name,
      now.get(name),
      now.get(name) !== before?.get(name),
    ]),
  ];
}

function fileShape({ stacks, size, canvasPath }: NewLayers, layer: CanvasShapeLayer) {
  const stack = stacks.get(layer) ?? 1;
  if (!drawsPicture(layer)) return { style: shapeStyle(layer, stack), svg: shapeHtml(layer) };
  const image = pictureDrawing(layer, size);
  return { style: layerStyle(image, stack), image, src: derivedSrc(image.src, canvasPath) };
}

function patchShape(writing: Writing, from: LayerSource, was: CanvasShapeLayer, layer: CanvasShapeLayer): string {
  const drawn = fileShape(writing, layer);
  const tag = patchTag(writing.html, from.tag, [
    ...drawingAttributes(layer, was),
    ...shapeAttributes(layer, was),
    ...extrusionAttributes(layer, was),
    ...effectAttributes(layer, was),
    ...maskAttributes(layer, was),
    ["style", drawn.style, true],
  ]);
  const edits = drawn.image ? pictureEdits(writing.html, from, drawn.image, drawn.src) : drawnEdits(from, drawn.svg);
  return patchElement(writing, from, layer, tag, edits);
}

// What an element says about its snapshot, as drawingAttributes says it. A
// light of the layer's own is written at the default too: left out, the layer
// would take the canvas's.
function snapshotAttributes(
  layer?: DrawnIn3D & { snapshot: string },
  was?: DrawnIn3D & { snapshot: string },
): [string, string | undefined, boolean][] {
  const values = (of: typeof layer) => {
    const view = of && viewValue(of.view);
    return {
      "data-view": view === viewValue(DEFAULT_VIEW) ? undefined : view,
      "data-light": of?.light && ownLightValue(of.light),
      "data-ground-shadow": of?.groundShadow && groundShadowValue(of.groundShadow),
      "data-snapshot": of?.snapshot,
      "data-snapshot-mark": of?.mark,
    };
  };
  const [now, before] = [values(layer), values(was)];
  return (Object.keys(now) as (keyof typeof now)[]).map((name) => [name, now[name], now[name] !== before[name]]);
}

// What a layer's element says about its depth, the same way.
function extrusionAttributes(
  { extrusion }: SolidLayer,
  { extrusion: was }: Pick<SolidLayer, "extrusion"> = {},
): [string, string | undefined, boolean][] {
  const [value, before] = [extrusion && extrusionValue(extrusion), was && extrusionValue(was)];
  const [box, held] = [extrusion && snapshotBoxValue(extrusion.box), was && snapshotBoxValue(was.box)];
  return [
    ["data-extrusion", value, value !== before],
    ...snapshotAttributes(extrusion, was),
    ["data-snapshot-box", box, box !== held],
  ];
}

// What an object layer's element says about its object, its place and its
// picture, as typeAttributes says a text's type.
function objectAttributes(layer: CanvasObjectLayer, was?: CanvasObjectLayer): [string, string | undefined, boolean][] {
  const shading = shadingValue(layer);
  return [
    ["data-src", layer.model, layer.model !== was?.model],
    ["data-x", String(layer.x), layer.x !== was?.x],
    ["data-y", String(layer.y), layer.y !== was?.y],
    ["data-width", String(layer.width), layer.width !== was?.width],
    ["data-height", String(layer.height), layer.height !== was?.height],
    ["data-rotation", layer.rotation ? String(layer.rotation) : undefined, layer.rotation !== was?.rotation],
    ["data-shading", shading, shading !== (was && shadingValue(was))],
    ...snapshotAttributes(layer, was),
  ];
}

function patchObject(writing: Writing, from: LayerSource, was: CanvasObjectLayer, layer: CanvasObjectLayer): string {
  const { html, canvasPath } = writing;
  const tag = patchTag(html, from.tag, [
    ...drawingAttributes(layer, was),
    ...objectAttributes(layer, was),
    ...effectAttributes(layer, was),
    ...maskAttributes(layer, was),
    ["style", layerStyle(layer, writing.stacks.get(layer) ?? 1), true],
  ]);
  const src = derivedSrc(layer.snapshot, canvasPath);
  return patchElement(writing, from, layer, tag, pictureEdits(html, from, layer, src));
}

function fillAttribute(layer: CanvasFillLayer): [string, string] {
  return layer.kind === "solid" ? ["data-color", layer.color] : ["data-gradient", gradientText(layer.gradient)];
}

function patchFill(writing: Writing, from: LayerSource, was: CanvasFillLayer, layer: CanvasFillLayer): string {
  const [name, written] = fillAttribute(layer);
  const tag = patchTag(writing.html, from.tag, [
    ...drawingAttributes(layer, was),
    [name, written, written !== fillAttribute(was)[1]],
    ...maskAttributes(layer, was),
    ["style", fillStyle(layer, writing.stacks.get(layer) ?? 1, writing.masks.get(layer)), true],
  ]);
  return patchElement(writing, from, layer, tag, drawnEdits(from, fillHtml(layer, writing.size)));
}

// A shape switches between its SVG and its snapshot in the same place.
function drawnEdits(from: LayerSource, text: string, slot: "svg" | "image" = "svg") {
  const held = from[slot] ?? (value(from.tag, "data-type")?.trim() === "shape" ? (from.svg ?? from.image) : undefined);
  const { start, end } = held ?? { start: from.contentEnd, end: from.contentEnd };
  return [{ start, end, text }];
}

// Text as an element's content: what would start markup or a character
// reference escaped, so it reads back as written.
function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// A group's element with its tag patched and its own list rebuilt; one
// written with no list gets one once it holds a layer.
function patchGroup(writing: Writing, from: LayerSource, was: CanvasGroup, group: CanvasGroup): string {
  const { html } = writing;
  const style = groupStyle(group, writing.stacks.get(group), writing.size);
  const tag = patchTag(html, from.tag, [
    ...drawingAttributes(group, was),
    ["data-isolation", group.isolation === "isolate" ? undefined : group.isolation, group.isolation !== was.isolation],
    ...effectAttributes(group, was),
    ...maskAttributes(group, was),
    ["style", style || undefined, true],
  ]);
  const edits: { start: number; end: number; text: string }[] = [];
  if (from.list) {
    const content = listContent(writing, from.list, group.layers);
    edits.push({ start: from.list.contentStart, end: from.list.contentEnd, text: content });
  } else if (group.layers.length) {
    const indent = lineIndent(html, from.start);
    const list = newListHtml(group.layers, indent, (each, at) => writeLayer(writing, each, at));
    edits.push({ start: from.contentEnd, end: from.contentEnd, text: `${list}\n${indent}` });
  }
  return patchElement(writing, from, group, tag, edits);
}

// A start tag with each `[name, value, wanted]` set: a changed value
// replaces the written one where it stands, an absent `data-*` is added
// before `style` and any other at the tag's end, and an undefined value
// removes it. Attributes not named, and those whose value is already right,
// keep their bytes.
//
// The tag keeps its layout: an attribute added to one laid out a line to an
// attribute takes a line of its own, and a `style` written a line to a
// declaration is rewritten so, its unchanged lines as they were.
function patchTag(html: string, tag: StartTag, changes: [string, string | undefined, boolean][]): string {
  const edits: { start: number; end: number; text: string }[] = [];
  const style = tag.attributes.find((a) => a.name === "style");
  for (const [name, next, wanted] of changes) {
    if (!wanted) continue;
    const found = tag.attributes.find((a) => a.name === name);
    if (next === undefined) {
      if (found) edits.push({ start: spaceBefore(html, found.start), end: found.end, text: "" });
    } else if (!found) {
      const before = style && name.startsWith("data-") ? style : undefined;
      const at = before ? spaceBefore(html, before.start) : tag.insertAt;
      const gap = attributeGap(html, before ?? tag.attributes.at(-1));
      const lines = gap === " " ? undefined : `${gap.slice(1)}  `;
      edits.push({ start: at, end: at, text: `${gap}${attributeHtml(name, next, lines)}` });
    } else {
      const lines = /\n([ \t]*)\S/.exec(found.value)?.[1];
      if (found.value !== laidOut(name, next, lines)) {
        edits.push({ start: found.start, end: found.end, text: attributeHtml(name, next, lines) });
      }
    }
  }
  const text = html.slice(tag.start, tag.end);
  return applyEdits(
    text,
    edits.map((e) => ({ start: e.start - tag.start, end: e.end - tag.start, text: e.text })),
  );
}

// What goes before an attribute added beside `attribute`: a line of its
// own where that one has one, else a space.
function attributeGap(html: string, attribute: { start: number } | undefined): string {
  if (!attribute || !html.slice(spaceBefore(html, attribute.start), attribute.start).includes("\n")) return " ";
  return `\n${lineIndent(html, attribute.start)}`;
}

// A start tag a writer writes: one attribute to a line, a `style` one
// declaration to a line a step further in, so a diff names the value that
// changed.
function startTagHtml(name: string, attributes: readonly [string, string][], indent: string): string {
  const inner = `${indent}  `;
  const written = attributes.map(([key, value]) => attributeHtml(key, value, `${inner}  `));
  return `<${name} ${written.join(`\n${inner}`)}>`;
}

// An attribute as written, a `style` a line to a declaration at `lines`
// when that is given.
function attributeHtml(name: string, value: string, lines: string | undefined): string {
  return `${name}="${escapeHtml(laidOut(name, value, lines))}"`;
}

function laidOut(name: string, value: string, lines: string | undefined): string {
  if (name !== "style" || lines === undefined) return value;
  return declarations(value)
    .map((declaration) => `\n${lines}${declaration}`)
    .join(";");
}

// A style's declarations, split at each `;` outside a string or
// parentheses: a font's name may hold one.
function declarations(style: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let from = 0;
  for (let i = 0; i < style.length; i++) {
    const c = style[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === "'" || c === '"') quote = c;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === ";" && depth === 0) {
      parts.push(style.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(style.slice(from));
  return parts.map((part) => part.trim()).filter(Boolean);
}

function spaceBefore(html: string, at: number): number {
  let start = at;
  while (start > 0 && /\s/.test(html[start - 1])) start--;
  return start;
}

function applyEdits(text: string, edits: { start: number; end: number; text: string }[]): string {
  let out = text;
  // From the end, so each edit's offsets still hold; a stable sort keeps
  // insertions at one place in the order they were asked for, reversed.
  for (const edit of [...edits].reverse().sort((a, b) => b.start - a.start)) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return out;
}

function scaleCanvasValue(layer: CanvasImageLayer): string | undefined {
  return layer.scaleCanvas && `${layer.scaleCanvas.width} ${layer.scaleCanvas.height}`;
}

/** Free placement uses canvas coordinates directly. Choosing a scaling
 * mode aligns the result to the canvas and keeps manual offsets in pixels. */
export function imageScaling(layer: CanvasImageLayer, canvas: Size): ImageScaling | undefined {
  if (!layer.replacementFit && !layer.replacementAlign && !layer.scaleX && !layer.scaleY && !layer.scaleCanvas) {
    return undefined;
  }
  const { width, height } = layer.scaleCanvas ?? canvas;
  return {
    width,
    height,
    fit: layer.replacementFit ?? DEFAULT_IMAGE_FIT,
    anchor: REPLACEMENT_ANCHORS[layer.replacementAlign ?? "center"],
    scaleX: layer.scaleX,
    scaleY: layer.scaleY,
  };
}

export function imageDrawing(layer: CanvasImageLayer, canvas: Size, native?: Size): CanvasImageLayer {
  const scaling = imageScaling(layer, canvas);
  if (!scaling || !layer.width || !layer.height) return layer;
  const box = scaledImage(native ?? { width: layer.width, height: layer.height }, scaling);
  return { ...layer, x: box.x + layer.x, y: box.y + layer.y, width: box.width, height: box.height };
}

/** The image layer a layer's picture draws as, with everything the two kinds
 * share: an image itself, or a snapshot in its box. `native` is the size of an
 * image's file where the layer's own won't do. */
export function asImage(layer: CanvasPictureLayer, canvas: Size, native?: Size): CanvasImageLayer {
  if (layer.kind === "object") {
    const {
      kind: _k,
      model: _m,
      mark: _r,
      view: _v,
      light: _l,
      unlit: _u,
      shine: _s,
      groundShadow: _g,
      snapshot,
      ...shared
    } = layer;
    return { ...shared, src: snapshot };
  }
  if (layer.kind === "text") {
    const { kind: _k, text: _t, font: _f, fontFamily: _n, weight: _w, thicken: _b, ...sized } = layer;
    const { size: _s, lineHeight: _h, tracking: _g, color: _c, align: _a, extrusion, ...shared } = sized;
    return { ...shared, ...snapshotPlace(layer, extrusion) };
  }
  if (layer.kind === "shape") {
    const { kind: _k, shape, color: _c, gradient: _g, stroke: _s, extrusion, ...shared } = layer;
    for (const setting of SHAPE_SETTINGS[shape]) delete shared[setting];
    return { ...shared, ...snapshotPlace(layer, extrusion) };
  }
  const extrusion = shownExtrusion(layer);
  if (!extrusion) return layer;
  const { extrusion: _e, replacementFit: _f, replacementAlign: _a, scaleX: _x, scaleY: _y, ...placed } = layer;
  const { scaleCanvas: _c, ...shared } = placed;
  return { ...shared, ...snapshotPlace(imageDrawing(layer, canvas, native), extrusion) };
}

function snapshotPlace({ x, y }: { x: number; y: number }, { snapshot, box }: LayerExtrusion) {
  return { src: snapshot, x: x + box.left, y: y + box.top, width: box.width, height: box.height };
}

/** The image a layer's picture draws as, at the size and place it draws at. */
export function pictureDrawing(layer: CanvasPictureLayer, canvas: Size, native?: Size): CanvasImageLayer {
  return imageDrawing(asImage(layer, canvas, native), canvas, native);
}

export function imageUrl(layer: CanvasImageLayer, src: string | undefined): string | undefined {
  // An SVG's viewBox can keep its aspect ratio inside a stretched element.
  const stretch = layer.replacementFit === "stretch" || (layer.scaleX ?? 100) !== (layer.scaleY ?? 100);
  if (src && stretch && imageMediaTypeForPath(layer.src) === "image/svg+xml")
    return `${src}#svgView(preserveAspectRatio(none))`;
  return src;
}

// The stylesheet's rule for an image reaches only one straight inside its
// layer's element.
const boxedImageStyle = (layer: LayerFields) => (shownMask(layer) ? BOXED_IMAGE : undefined);
const BOXED_IMAGE = "display: block; max-width: none";

function imageHtml(src: string | undefined, layer: CanvasImageLayer | CanvasObjectLayer): string {
  const size = imageSize(layer);
  const attributes = [
    ...(src === undefined ? [] : [`src="${escapeHtml(src)}"`]),
    'alt=""',
    ...(size ? [`width="${size.width}" height="${size.height}"`] : []),
    ...(shownMask(layer) ? [`style="${BOXED_IMAGE}"`] : []),
  ];
  return `<img ${attributes.join(" ")}>`;
}

/** The `width` and `height` an image layer's `<img>` takes: its size, when it
 * sets one. A browser draws an image at the size its element is given. */
export function imageSize(
  layer: Pick<CanvasImageLayer, "width" | "height">,
): { width: string; height: string } | undefined {
  if (layer.width === undefined || layer.height === undefined) return undefined;
  return { width: String(layer.width), height: String(layer.height) };
}

interface NewLayers {
  stacks: Map<CanvasLayer, number>;
  masks: Map<CanvasLayer, DrawnMask>;
  canvasPath: string;
  size: Size;
  /** A new id, one no layer of the file has had. */
  newId: () => string;
}

// A new layer's element, its first line at `indent`: a group's own list
// takes the lines after it, each of its layers written by `child`, so one
// kept from the file keeps its text.
function newLayerHtml(
  layer: CanvasLayer,
  context: NewLayers,
  indent: string,
  child: (layer: CanvasLayer, indent: string) => string = (each, at) => newLayerHtml(each, context, at, child),
): string {
  const { stacks, canvasPath } = context;
  if (layer.kind === "unsupported") throw new Error("An unsupported layer must come from this canvas.");
  if (layer.kind === "text") return newTextHtml(layer, context, indent);
  if (layer.kind === "shape") return newShapeHtml(layer, context, indent);
  if (layer.kind === "object") return newObjectHtml(layer, context, indent);
  if (isFillLayer(layer)) return newFillHtml(layer, context, indent);
  if (layer.kind === "adjustment") return newAdjustmentHtml(layer, context, indent);
  const attributes: [string, string][] = [["data-id", context.newId()]];
  if (layer.kind === "group") attributes.push(["data-type", "group"]);
  attributes.push(["data-name", layer.name]);
  if (layer.kind !== "group") {
    attributes.push(["data-src", layer.src]);
    if (layer.srcDigest) attributes.push(["data-src-digest", layer.srcDigest]);
    if (layer.x !== 0) attributes.push(["data-x", String(layer.x)]);
    if (layer.y !== 0) attributes.push(["data-y", String(layer.y)]);
    if (layer.width !== undefined && layer.height !== undefined) {
      attributes.push(["data-width", String(layer.width)], ["data-height", String(layer.height)]);
    }
    if (layer.replacementFit) attributes.push(["data-replacement-fit", layer.replacementFit]);
    if (layer.replacementAlign) attributes.push(["data-replacement-align", layer.replacementAlign]);
    if (layer.scaleX) attributes.push(["data-scale-x", String(layer.scaleX)]);
    if (layer.scaleY) attributes.push(["data-scale-y", String(layer.scaleY)]);
    const reference = scaleCanvasValue(layer);
    if (reference) attributes.push(["data-scale-canvas", reference]);
    if (layer.rotation) attributes.push(["data-rotation", String(layer.rotation)]);
    attributes.push(...writtenPairs(extrusionAttributes(layer)));
  }
  attributes.push(...drawingPairs(layer));
  if (layer.kind === "group" && layer.isolation !== "isolate") attributes.push(["data-isolation", layer.isolation]);
  attributes.push(...statePairs(layer), ...newEffectAttributes(layer));
  if (layer.kind !== "group") {
    const drawn = pictureDrawing(layer, context.size);
    attributes.push(["style", layerStyle(drawn, stacks.get(layer) ?? 1)]);
    const src = imageUrl(drawn, derivedSrc(drawn.src, canvasPath));
    return `${startTagHtml("li", attributes, indent)}${inBoxes(boxesHtml(context, layer), imageHtml(src, drawn))}</li>`;
  }
  const style = groupStyle(layer, stacks.get(layer), context.size);
  if (style) attributes.push(["style", style]);
  const list = inBoxes(boxesHtml(context, layer), `${newListHtml(layer.layers, indent, child)}\n${indent}`);
  return `${startTagHtml("li", attributes, indent)}${list}</li>`;
}

// A new layer's opacity and blend mode, each left out at its default.
function drawingPairs(layer: Pick<CanvasLayer, "opacity" | "blend">): [string, string][] {
  const pairs: [string, string][] = [];
  if (layer.opacity !== 1) pairs.push(["data-opacity", formatNumber(layer.opacity)]);
  if (layer.blend && layer.blend !== "normal") pairs.push(["data-blend", layer.blend]);
  return pairs;
}

// Whether a new layer is hidden or locked, and its label color.
function statePairs(layer: Pick<CanvasLayer, "hidden" | "locked" | "labelColor">): [string, string][] {
  const pairs: [string, string][] = [];
  if (layer.hidden) pairs.push(["data-visibility", "hidden"]);
  if (layer.locked) pairs.push(["data-lock", "locked"]);
  if (layer.labelColor) pairs.push(["data-label-color", layer.labelColor]);
  return pairs;
}

function newAdjustmentHtml(layer: CanvasAdjustmentLayer, context: NewLayers, indent: string): string {
  const { stacks, masks, size, newId } = context;
  const attributes: [string, string][] = [
    ["data-id", newId()],
    ["data-type", layer.filter],
    ["data-name", layer.name],
    ...lookAttributes(layer).flatMap(([name, held]): [string, string][] => (held === undefined ? [] : [[name, held]])),
    ...drawingPairs(layer),
    ...statePairs(layer),
    ...maskPairs(layer),
    ["style", adjustmentStyle(layer, stacks.get(layer) ?? 1, size.width, size.height, masks.get(layer))],
  ];
  return `${startTagHtml("li", attributes, indent)}</li>`;
}

function newFillHtml(layer: CanvasFillLayer, context: NewLayers, indent: string): string {
  const { stacks, masks, size, newId } = context;
  const attributes: [string, string][] = [
    ["data-id", newId()],
    ["data-type", layer.kind],
    ["data-name", layer.name],
    fillAttribute(layer),
    ...drawingPairs(layer),
    ...statePairs(layer),
    ...maskPairs(layer),
    ["style", fillStyle(layer, stacks.get(layer) ?? 1, masks.get(layer))],
  ];
  return `${startTagHtml("li", attributes, indent)}${fillHtml(layer, size)}</li>`;
}

function newTextHtml(layer: CanvasTextLayer, context: NewLayers, indent: string): string {
  const attributes: [string, string][] = [
    ["data-id", context.newId()],
    ["data-type", "text"],
    ["data-name", layer.name],
  ];
  attributes.push(...placedPairs(layer, [...typeAttributes(layer), ...extrusionAttributes(layer)]));
  attributes.push(["style", fileTextStyle(context, layer)]);
  return `${startTagHtml("li", attributes, indent)}${inBoxes(boxesHtml(context, layer), escapeText(layer.text))}</li>`;
}

function newShapeHtml(layer: CanvasShapeLayer, context: NewLayers, indent: string): string {
  const drawn = fileShape(context, layer);
  const attributes: [string, string][] = [
    ["data-id", context.newId()],
    ["data-type", "shape"],
    ["data-name", layer.name],
    ...placedPairs(layer, [...shapeAttributes(layer), ...extrusionAttributes(layer)]),
    ["style", drawn.style],
  ];
  const content = drawn.image ? imageHtml(drawn.src, drawn.image) : drawn.svg;
  return `${startTagHtml("li", attributes, indent)}${inBoxes(boxesHtml(context, layer), content)}</li>`;
}

function newObjectHtml(layer: CanvasObjectLayer, context: NewLayers, indent: string): string {
  const { stacks, canvasPath, newId } = context;
  const attributes: [string, string][] = [
    ["data-id", newId()],
    ["data-type", "object"],
    ["data-name", layer.name],
    ...placedPairs(layer, objectAttributes(layer)),
    ["style", layerStyle(layer, stacks.get(layer) ?? 1)],
  ];
  const image = imageHtml(derivedSrc(layer.snapshot, canvasPath), layer);
  return `${startTagHtml("li", attributes, indent)}${inBoxes(boxesHtml(context, layer), image)}</li>`;
}

// A new text, shape or object layer's `own` attributes, then what every layer drawn
// in a box takes, each left out at its default.
function placedPairs(
  layer: CanvasTextLayer | CanvasShapeLayer | CanvasObjectLayer,
  own: readonly [string, string | undefined, boolean][],
): [string, string][] {
  const pairs = own.flatMap(([name, written]): [string, string][] => {
    const skipped =
      written === undefined || (name === "data-x" && layer.x === 0) || (name === "data-y" && layer.y === 0);
    return skipped ? [] : [[name, written]];
  });
  return [...pairs, ...drawingPairs(layer), ...statePairs(layer), ...newEffectAttributes(layer)];
}

// A group's new list, on the lines after its element's start at `indent`.
function newListHtml(
  layers: readonly CanvasLayer[],
  indent: string,
  child: (layer: CanvasLayer, indent: string) => string,
): string {
  const inner = `${indent}    `;
  const items = layers.map((layer) => `\n${inner}${child(layer, inner)}`).join("");
  return `\n${indent}  <ol>${items}\n${indent}  </ol>`;
}

// Gives ids none of `layers` has, nor any it gave before: `l_` and eight hex
// digits drawn at random, never from the name, which changes. From
// getRandomValues, which a page served over plain http has, unlike
// randomUUID.
function idsBesides(layers: readonly CanvasLayer[]): () => string {
  const taken = new Set(layers.flatMap((layer) => (layer.id === undefined ? [] : [layer.id])));
  return () => {
    for (;;) {
      const bytes = globalThis.crypto.getRandomValues(new Uint8Array(4));
      const id = `l_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
      if (taken.has(id)) continue;
      taken.add(id);
      return id;
    }
  };
}

/** The layer `id` names, in groups too, when exactly one has it: an id two
 * layers share names neither. */
export function layerWithId(layers: readonly CanvasLayer[], id: string): CanvasLayer | undefined {
  const found = everyLayer(layers).filter((layer) => layer.id === id);
  return found.length === 1 ? found[0] : undefined;
}

/** A new canvas file, written whole. */
export function newCanvasHtml(
  canvas: CanvasEdit & { name?: string; metadata?: readonly MetadataEntry[] },
  canvasPath: string,
): string {
  const context = {
    stacks: stackPositions(canvas.layers),
    masks: fileMasks(canvas.layers, canvas, canvasPath),
    canvasPath,
    size: canvas,
    newId: idsBesides([]),
  };
  const layers = canvas.layers.map((layer) => `    ${newLayerHtml(layer, context, "    ")}\n`).join("");
  const light = listLight(canvas.layers, canvas.light);
  const list = startTagHtml(
    "ol",
    [
      ["data-role", "layers"],
      ["data-width", String(canvas.width)],
      ["data-height", String(canvas.height)],
      ...(canvas.ppi ? [["data-ppi", String(canvas.ppi)] as [string, string]] : []),
      ...(canvas.infinite ? [["data-extent", "infinite"] as [string, string]] : []),
      ...(light ? [["data-light", light] as [string, string]] : []),
      ["style", listStyle(canvas.width, canvas.height, canvas.layers)],
    ],
    "  ",
  );
  const faces = fontFaces(canvas.layers, canvasPath);
  const filters = canvasFilters(canvas.layers, canvas, context.masks);
  return `<!DOCTYPE html>
<html data-format="canvas" data-format-version="${CANVAS_FORMAT_VERSION}">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(canvas.name ?? "")}</title>
  <style>
${CANVAS_STYLESHEET}
</style>${faces ? `\n  ${faces}` : ""}
</head>
<body>

${metadataBlock(canvas.metadata ? [...canvas.metadata] : [])}

  ${list}
${layers}  </ol>${filters ? `\n  ${filters}` : ""}

</body>
</html>
`;
}

function isElement(node: unknown): node is HTMLElement {
  return typeof node === "object" && node !== null && "tagName" in node && typeof node.tagName === "string";
}

function value(tag: StartTag, name: string): string | undefined {
  return tag.attributes.find((a) => a.name === name)?.value;
}

// Where an element's written closing tag starts, spaces before its `>`
// allowed. Undefined when its end is left out, or its closing tag is cased
// unlike its start tag: the parser then ends it at its start tag.
function closingTagStart(html: string, contentStart: number, end: number, name: string): number | undefined {
  const close = html.lastIndexOf("</", end - 1);
  if (close < contentStart) return undefined;
  return new RegExp(`^</${name}\\s*>$`, "i").test(html.slice(close, end)) ? close : undefined;
}

// An element the parser found in the text itself, not one it supplied.
function written(html: string, element: HTMLElement | undefined | null): element is HTMLElement {
  return !!element && element.range[0] >= 0 && html[element.range[0]] === "<";
}
