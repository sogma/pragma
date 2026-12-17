// What the host does to a picture's pixels. Every feature reaches an image
// library through this interface and never the library itself
// (docs/architecture.md); only the default implementation imports one. A
// host with other image work installs its own before any is done.
import type { CanvasTextOutlinesResponse } from "../protocol/api.ts";
import type { BlendMode, TextAlign } from "../protocol/canvasFile.ts";
import type { RegionBox } from "../protocol/pictureRegions.ts";
import {
  type InlineImageMediaType,
  isInlineImageMediaType,
  type RasterImageMediaType,
  type VectorImageMediaType,
} from "../protocol/types.ts";
import type { ColorChange, Effects } from "./compositing.ts";
import { bytesReader } from "./headerReader.ts";
import { readImageDimensions } from "./imageHeader.ts";
import { createSharpImageProcessor } from "./sharpImageProcessor.ts";

/** A picture's bytes and their media type. */
export interface Picture<T extends RasterImageMediaType = RasterImageMediaType> {
  mediaType: T;
  data: Uint8Array;
}

/** A picture in a type it can go to a model, a Flow or the publisher in. */
export type InlinePicture = Picture<InlineImageMediaType>;

/** A box to draw on a picture, with the name written beside it. */
export interface NamedBox {
  name: string;
  box: RegionBox;
}

/** An SVG's text, which a stack draws at the size its layer gives. */
export interface VectorPicture {
  mediaType: VectorImageMediaType;
  data: Uint8Array;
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
  /** Clockwise degrees around the center of the sized image. */
  rotation?: number;
  opacity: number;
  /** Absent is normal. */
  blend?: BlendMode;
  /** The layer's own colors changed, each in turn, before its effects. */
  changes?: readonly ColorChange[];
  effects?: Effects;
}

/** Text laid out as a browser lays out a canvas's text layer (docs/protocol.md's
 * "Canvas layers"), its box's top left corner at `x`, `y`, `width` wide or
 * as wide as its longest line. Each character is set in the first of
 * `fonts` that has it, the first giving the lines their height; a font
 * file holding several takes the one `postscriptName` names. */
export interface StackText {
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
  /** As an image's, a stroke drawn along the outlines changed with the text. */
  changes?: readonly ColorChange[];
  /** A stroke outside or centered follows the glyphs' outlines. */
  effects?: Effects;
}

export type StackTextSetting = Pick<
  StackText,
  "text" | "fonts" | "size" | "lineHeight" | "tracking" | "color" | "align" | "width" | "effects"
>;

/** Layers drawn as one picture first when `isolated`, then blended at its
 * opacity; otherwise each over what lies beneath the group. */
export interface StackGroup {
  kind: "group";
  isolated: boolean;
  opacity: number;
  blend?: BlendMode;
  /** The group's picture changed, as an image's are. */
  changes?: readonly ColorChange[];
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
}

export type StackLayer = StackImage | StackText | StackGroup | StackAdjustment;

/** Pictures to draw as one, in Pragma's own terms so no library's cross the
 * interface: the size drawn, and the layers top first. */
export interface PictureStack {
  width: number;
  height: number;
  layers: readonly StackLayer[];
}

/** Each call rejects when the picture can't be read or the work can't be
 * done, as when no image library loads; a caller falls back on the picture
 * as it is. */
export interface ImageProcessor {
  /** The part of the picture in `box`, at full resolution, its orientation
   * applied. */
  crop(picture: Picture, box: RegionBox): Promise<InlinePicture>;
  /** A copy of the picture, its orientation applied and its longer side at
   * most `longest` pixels, with each box drawn and named under it. */
  markBoxes(picture: Picture, boxes: readonly NamedBox[], longest: number): Promise<InlinePicture>;
  /** A copy of the picture, its orientation applied and its longer side at
   * most `longest` pixels, in the type a crop of it is made in. */
  fit(picture: Picture, longest: number): Promise<InlinePicture>;
  /** The picture encoded as `mediaType`, its orientation applied, the first
   * frame of one that moves. */
  convert(picture: Picture, mediaType: InlineImageMediaType): Promise<InlinePicture>;
  /** A preview of a single text layer, when the host can supply its glyph paths. */
  outlineText?(layer: StackTextSetting): Promise<CanvasTextOutlinesResponse>;
  /** The stack as one PNG over transparency in 8-bit sRGB, as compositing.ts
   * draws it, cropped to its size: each layer, its orientation applied, the
   * first frame of one that moves and resampled to its size, an SVG drawn at
   * it loading nothing it names, text as its glyphs' outlines, or what lies
   * beneath an adjustment changed, and each layer's effects drawn. */
  flatten(stack: PictureStack): Promise<Picture<"image/png">>;
}

let installed: ImageProcessor | undefined;

export function installImageProcessor(processor: ImageProcessor): void {
  installed = processor;
}

export function imageProcessor(): ImageProcessor {
  installed ??= createSharpImageProcessor();
  return installed;
}

/** A picture as it goes to a model, a Flow or the publisher: as it is in a
 * type every one of them takes, otherwise converted to WebP, which keeps
 * clear parts clear. Unlike the calls above, a failure here leaves nothing to
 * fall back on, so it rejects saying what failed. */
export async function inlinePicture(picture: Picture): Promise<InlinePicture> {
  const { mediaType, data } = picture;
  if (isInlineImageMediaType(mediaType)) return { mediaType, data };
  try {
    return await imageProcessor().convert(picture, "image/webp");
  } catch (error) {
    throw new Error(`Couldn't convert this AVIF image to WebP: ${error instanceof Error ? error.message : error}`);
  }
}

// The most of a picture any model reads: past this a model shrinks the
// picture itself, so one shrunk to it shows a model all it would have seen.
// Its bytes go as base64, a third more, so 5 MB stays under the 10 MB a
// provider takes per image.
const MODEL_LONGEST = 2576;
const MODEL_BYTES = 5 * 1024 * 1024;

/** A picture as the copilot sends it to a model to look at: as it is when its
 * size and bytes are within what a model takes, otherwise shrunk to fit, and
 * converted to WebP when that is still too many bytes. One that can't be
 * worked on goes as it is. */
export async function pictureForModel(picture: InlinePicture): Promise<InlinePicture> {
  const size = await readImageDimensions(bytesReader(picture.data)).catch(() => undefined);
  const tooLarge = size !== undefined && Math.max(size.width, size.height) > MODEL_LONGEST;
  if (!tooLarge && picture.data.byteLength <= MODEL_BYTES) return picture;
  try {
    const fitted = tooLarge ? await imageProcessor().fit(picture, MODEL_LONGEST) : picture;
    if (fitted.data.byteLength <= MODEL_BYTES) return fitted;
    return await imageProcessor().convert(fitted, "image/webp");
  } catch {
    return picture;
  }
}
