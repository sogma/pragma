// What the host does to a picture's pixels. Every feature reaches an image
// library through this interface and never the library itself
// (docs/architecture.md); only the default implementation imports one. A
// host with other image work installs its own before any is done.
import type { CanvasTextOutlinesResponse } from "../protocol/api.ts";
import type { RegionBox } from "../protocol/pictureRegions.ts";
import type {
  CanvasRenderer,
  Picture,
  PictureStack,
  StackTextSetting,
  VectorPicture,
} from "../protocol/pictureStack.ts";
import type { FontWeights } from "../protocol/textWeight.ts";
import { type InlineImageMediaType, isInlineImageMediaType } from "../protocol/types.ts";
import { bytesReader } from "./headerReader.ts";
import { readImageDimensions } from "./imageHeader.ts";
import type { Pixels } from "./pixels.ts";
import { createSharpImageProcessor } from "./sharpImageProcessor.ts";

export type {
  Picture,
  PictureStack,
  StackAdjustment,
  StackGroup,
  StackImage,
  StackLayer,
  StackMask,
  StackText,
  StackTextSetting,
  VectorPicture,
} from "../protocol/pictureStack.ts";
export { CANVAS_PREVIEW_EDGE } from "./stackPreview.ts";

/** A picture in a type it can go to a model, a Flow or the publisher in. */
export type InlinePicture = Picture<InlineImageMediaType>;

/** How a picture is encoded, where a caller has a say. */
export interface EncodeOptions {
  /** 1 to 100, for a JPEG or a WebP; 90 when unset. */
  quality?: number;
  /** Lays the picture over white and leaves out its alpha channel. */
  opaque?: boolean;
}

/** A box to draw on a picture, with the name written beside it. */
export interface NamedBox {
  name: string;
  box: RegionBox;
}

/** A part of a picture, in its own whole pixels. */
export interface PixelWindow {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Who waits for a flattened image. What is on screen is drawn ahead of
 * exports, publishing and Flow runs. */
export interface Asked {
  onScreen?: boolean;
  /** A temporary preview can draw fewer pixels. Never cache it as the canvas's picture. */
  preview?: boolean;
  /** Cut to the pixels that show, with no bytes at all where none do. Never
   * cache it as the canvas's picture. */
  trimmed?: boolean;
}

/** An export drawn before the flattened PNG rounds the channels to bytes. */
export type DeepExport = { type: "png"; opaque: boolean } | { type: "exr"; depth: 16 | 32; opaque: boolean };

/** Each call rejects when the picture can't be read or the work can't be
 * done, as when no image library loads; a caller falls back on the picture
 * as it is. */
export interface ImageProcessor extends CanvasRenderer {
  /** `asked` may change while the stack waits for its turn. */
  flatten(stack: PictureStack, asked?: Asked): Promise<Picture<"image/png">>;
  exportDeep?(stack: PictureStack, format: DeepExport, asked?: Asked): Promise<Uint8Array>;
  /** Validate the pixels before a desktop import and measure them as displayed. */
  inspectImage?(picture: Picture | VectorPicture): Promise<{ width: number; height: number }>;
  /** The picture's size as displayed, from its header alone. */
  measure?(picture: Picture): Promise<{ width: number; height: number }>;
  /** The part of the picture in `box`, at full resolution, its orientation
   * applied. */
  crop(picture: Picture, box: RegionBox): Promise<InlinePicture>;
  /** A copy of the picture, its orientation applied and its longer side at
   * most `longest` pixels, with each box drawn and named under it. */
  markBoxes(picture: Picture, boxes: readonly NamedBox[], longest: number): Promise<InlinePicture>;
  /** A copy of the picture, its orientation applied and its longer side at
   * most `longest` pixels, as `mediaType`, or left out in the type a crop of
   * it is made in. */
  fit(picture: Picture, longest: number, mediaType?: InlineImageMediaType): Promise<InlinePicture>;
  /** The picture encoded as `mediaType`, its orientation applied, the first
   * frame of one that moves. Clear parts turn white in a JPEG. */
  convert(picture: Picture, mediaType: InlineImageMediaType, options?: EncodeOptions): Promise<InlinePicture>;
  /** The picture's pixels, its orientation applied: those in `window`, else
   * all of them, scaled to `size`, else as they are. */
  readPixels(
    picture: Picture,
    part?: { window?: PixelWindow; size?: { width: number; height: number } },
  ): Promise<Pixels>;
  /** The pixels as a PNG, which holds no alpha channel when `as` says what
   * they are: an `opaque` picture, or a black and white `mask`. */
  writePng(pixels: Pixels, as?: "opaque" | "mask"): Promise<Picture<"image/png">>;
  /** A preview of a single text layer, when the host can supply its glyph paths. */
  outlineText?(layer: StackTextSetting): Promise<CanvasTextOutlinesResponse>;
  /** The weights a font file holds, undefined for one that can't be read. */
  fontWeights?(font: Uint8Array): Promise<FontWeights | undefined>;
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

/** A picture's size as it shows, its orientation applied, or as its header
 * stores it where no image library loads. Undefined when neither can read it. */
export async function shownSize(picture: Picture): Promise<{ width: number; height: number } | undefined> {
  const measured = await imageProcessor()
    .measure?.(picture)
    .catch(() => undefined);
  return measured ?? readImageDimensions(bytesReader(picture.data)).catch(() => undefined);
}

// The most of a picture any model reads: past this a model shrinks the
// picture itself, so one shrunk to it shows a model all it would have seen.
// Its bytes go as base64, a third more, so 5 MB stays under the 10 MB a
// provider takes per image.
const MODEL_LONGEST = 2576;
const MODEL_BYTES = 5 * 1024 * 1024;

/** A picture as the assistant sends it to a model to look at: as it is when its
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
