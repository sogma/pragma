// The smaller copies a host makes of a canvas's flattened picture, for the
// views that show it: a gallery's tile, and the preview a tile opens. The
// host and the view both size a copy here, so a view can lay one out before
// it arrives. Whatever leaves for a model, a Flow or a site is the picture
// itself.
import { THUMBNAIL_MAX_EDGE } from "./types.ts";

export const CANVAS_COPIES = ["tile", "preview"] as const;
export type CanvasCopy = (typeof CANVAS_COPIES)[number];

export const isCanvasCopy = (value: unknown): value is CanvasCopy =>
  (CANVAS_COPIES as readonly unknown[]).includes(value);

// As many pixels as fill a 4K screen.
const PREVIEW_MAX_PIXELS = 3840 * 2160;
// The longest side a WebP can have, which a long, thin canvas passes well
// within the pixels above.
export const WEBP_MAX_EDGE = 0x3fff;

interface Size {
  width: number;
  height: number;
}

/** The size of a copy of a canvas's picture, never larger than the canvas. */
export function canvasCopySize(copy: CanvasCopy, { width, height }: Size): Size {
  const longest = Math.max(width, height);
  const scale =
    copy === "tile"
      ? THUMBNAIL_MAX_EDGE / longest
      : Math.min(WEBP_MAX_EDGE / longest, Math.sqrt(PREVIEW_MAX_PIXELS / (width * height)));
  if (scale >= 1) return { width, height };
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Whether a copy made at one size stands in for a canvas of another without
 * looking stretched: within 1% of its shape. */
export function sameCanvasShape(a: Size, b: Size): boolean {
  return Math.abs((a.width * b.height) / (a.height * b.width) - 1) < 0.01;
}
