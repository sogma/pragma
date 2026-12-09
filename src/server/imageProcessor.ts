// What the host does to a picture's pixels. Every feature reaches an image
// library through this interface and never the library itself
// (docs/architecture.md); only the default implementation imports one. A
// host with other image work installs its own before any is done.
import type { RegionBox } from "../protocol/pictureRegions.ts";
import type { RasterImageMediaType } from "../protocol/types.ts";
import { createSharpImageProcessor } from "./sharpImageProcessor.ts";

/** A picture's bytes and their media type. */
export interface Picture {
  mediaType: RasterImageMediaType;
  data: Uint8Array;
}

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
  crop(picture: Picture, box: RegionBox): Promise<Picture>;
  /** A copy of the picture, its orientation applied and its longer side at
   * most `longest` pixels, with each box drawn and named under it. */
  markBoxes(picture: Picture, boxes: readonly NamedBox[], longest: number): Promise<Picture>;
}

let installed: ImageProcessor | undefined;

export function installImageProcessor(processor: ImageProcessor): void {
  installed = processor;
}

export function imageProcessor(): ImageProcessor {
  installed ??= createSharpImageProcessor();
  return installed;
}
