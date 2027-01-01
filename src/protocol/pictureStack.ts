import type { BlendMode, BlurEdges, StrokePosition, TextAlign } from "./canvasFile.ts";
import type { LayerFilm } from "./canvasFilm.ts";
import type { LayerGradient } from "./canvasGradient.ts";
import type { CanvasShape } from "./canvasShape.ts";
import type { ImageScaling } from "./canvasTransform.ts";
import type { ColorGrading } from "./colorGrading.ts";
import type { ChannelCurves } from "./curves.ts";
import type { Lut } from "./lutFile.ts";
import type { TextWeight } from "./textWeight.ts";
import type { RasterImageMediaType, VectorImageMediaType } from "./types.ts";
import type { Vignette } from "./vignette.ts";

/** A picture's bytes and their media type. */
export interface Picture<T extends RasterImageMediaType = RasterImageMediaType> {
  mediaType: T;
  data: Uint8Array;
}

/** A glow's size, spread in percent, `#rrggbb` color and opacity. */
export interface Glow {
  size: number;
  spread: number;
  color: string;
  opacity: number;
}

/** Before blending, blur the pixels, then draw the inner glow, the stroke
 * along the edge, the outer glow around both, then the shadow of the whole
 * layer. Colors are `#rrggbb`. A blur is a Gaussian's standard deviation. Its
 * opacity and mode, absent for full and normal, mix it with the pixels it
 * blurred. */
export interface Effects {
  blur?: { radius: number; edges: BlurEdges; opacity?: number; blend?: BlendMode };
  innerGlow?: Glow;
  stroke?: { width: number; color: string; position: StrokePosition };
  outerGlow?: Glow;
  shadow?: { x: number; y: number; blur: number; color: string; opacity: number };
}

/** Each holds its result to [0, 1] and rounds nothing. Matrices apply in turn,
 * held after each, and add their last column. LUTs interpolate. Curves map
 * the channels through each set in turn, straight between two whole inputs.
 * Film and vignette use the unturned layer box, or the whole stack for a
 * group or adjustment layer. Film and midtone detail read neighboring pixels. */
export type ColorChange =
  | { matrices: readonly (readonly (readonly number[])[])[] }
  | { lut: Lut }
  | { curves: readonly ChannelCurves[] }
  | { vignette: Vignette }
  | { grading: ColorGrading }
  | { film: LayerFilm };

/** An SVG's text, which a stack draws at the size its layer gives. */
export interface VectorPicture {
  mediaType: VectorImageMediaType;
  data: Uint8Array;
}

/** What hides part of a layer once its changes and its blur are drawn, before
 * its other effects: the picture's luminance times its alpha in the box at
 * `x`, `y`, turned about its center, running on past the box as its outermost
 * pixels, blurred by `blur`, a Gaussian's standard deviation. White shows the
 * layer and black hides it by `opacity`. Without a picture it is all black. */
export interface StackMask {
  picture?: Picture | VectorPicture;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Clockwise degrees. */
  rotation?: number;
  blur: number;
  opacity: number;
}

/** A picture in a stack, drawn at `width` × `height`, or its own size
 * without them, with its top left corner at `x`, `y` in the stack's pixels,
 * at `opacity` from 0 to 1. A vector picture always has a size. */
export interface StackImage {
  kind?: "image";
  picture: Picture | VectorPicture;
  x: number;
  y: number;
  width?: number;
  height?: number;
  /** Scale to the canvas, then offset the aligned image by x and y. */
  frame?: ImageScaling;
  /** Clockwise degrees around the center of the scaled image. */
  rotation?: number;
  opacity: number;
  /** Absent is normal. */
  blend?: BlendMode;
  /** The layer's own colors changed, each in turn, before its effects. */
  changes?: readonly ColorChange[];
  mask?: StackMask;
  effects?: Effects;
}

/** Text laid out as a browser lays out a canvas's text layer (docs/canvas.md's
 * "Canvas layers"), its box's top left corner at `x`, `y`, `width` wide or
 * as wide as its longest line. Each character is set in the first of
 * `fonts` that has it, the first giving the lines their height.
 *
 * `postscriptName` picks a face from a file holding several. A variable font
 * draws at `weight`: any other is the face for it already. */
export interface StackText extends TextWeight {
  kind: "text";
  text: string;
  fonts: readonly { data: Uint8Array; postscriptName?: string }[];
  /** In pixels. */
  size: number;
  /** A multiple of the size. */
  lineHeight: number;
  /** Space after each character, in thousandths of an em. */
  tracking?: number;
  /** `#rrggbb`. */
  color: string;
  align: TextAlign;
  width?: number;
  /** Clockwise degrees around the center of the layout box, including blank space. */
  rotation?: number;
  x: number;
  y: number;
  opacity: number;
  /** Absent is normal. */
  blend?: BlendMode;
  /** A stroke drawn along the outlines changes color with the text. */
  changes?: readonly ColorChange[];
  /** Hides a stroke along the outlines with the text. */
  mask?: StackMask;
  /** A stroke outside or centered follows the glyphs' outlines, unless they
   * are thickened. */
  effects?: Effects;
}

export type StackTextSetting = Pick<
  StackText,
  "text" | "fonts" | "size" | "lineHeight" | "tracking" | "color" | "align" | "width" | "effects" | keyof TextWeight
>;

/** A shape filling the box whose top left corner is at `x`, `y`. */
export interface StackShape extends CanvasShape {
  kind: "shape";
  x: number;
  y: number;
  /** Clockwise degrees around the center of the box. */
  rotation?: number;
  opacity: number;
  /** Absent is normal. */
  blend?: BlendMode;
  /** The stroke changes color with the shape. */
  changes?: readonly ColorChange[];
  /** Hides the stroke with the shape. */
  mask?: StackMask;
  /** A stroke follows the shape's outline. */
  effects?: Effects;
}

/** A gradient over the whole stack, its pixels not rounded. */
export interface StackGradient {
  kind: "gradient";
  gradient: LayerGradient;
  opacity: number;
  /** Absent is normal. */
  blend?: BlendMode;
  mask?: StackMask;
}

/** An isolated group blends as one picture at the group's opacity.
 * Otherwise each layer blends over what lies beneath the group. */
export interface StackGroup {
  kind: "group";
  isolated: boolean;
  opacity: number;
  blend?: BlendMode;
  /** Changes apply to the group as a whole before its effects. */
  changes?: readonly ColorChange[];
  /** Hides part of the group as a whole, which is isolated. */
  mask?: StackMask;
  effects?: Effects;
  /** Top first. */
  layers: readonly StackLayer[];
}

/** Applies to the composite beneath it up to the nearest isolated group. */
export interface StackAdjustment {
  kind: "adjustment";
  change: ColorChange;
  opacity: number;
  /** Absent is normal. */
  blend?: BlendMode;
  /** Where the adjustment applies. */
  mask?: StackMask;
}

export type StackLayer = StackImage | StackText | StackShape | StackGradient | StackGroup | StackAdjustment;

/** Layers are listed top first in the canvas's pixel coordinates. */
export interface PictureStack {
  width: number;
  height: number;
  layers: readonly StackLayer[];
}

export interface CanvasRenderer {
  /** Draw the stack over transparency in sRGB, clipped to its size, and round
   * the finished picture alone, to 8 bits a channel, halves up. Read each image
   * at its own depth, apply its orientation and resample its first frame. Draw
   * SVGs without loading anything they name and text as glyph outlines. */
  flatten(stack: PictureStack): Promise<Picture<"image/png">>;
}
