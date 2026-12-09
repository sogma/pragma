// What the host does to a picture's pixels. Every feature reaches an image
// library through this interface and never the library itself
// (docs/architecture.md); only the default implementation imports one. A
// host with other image work installs its own before any is done.
import type { RegionBox } from "../protocol/pictureRegions.ts";
import { type InlineImageMediaType, isInlineImageMediaType, type RasterImageMediaType } from "../protocol/types.ts";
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
  /** The picture encoded as `mediaType`, its orientation applied, the first
   * frame of one that moves. */
  convert(picture: Picture, mediaType: InlineImageMediaType): Promise<InlinePicture>;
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
