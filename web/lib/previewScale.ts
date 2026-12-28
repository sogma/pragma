/** The most pixels a live preview is drawn at. A setting measured in pixels
 * of the full picture is scaled with it. */
export const PREVIEW_PIXELS = 2048 * 2048;
/** The most while a drag asks for more than the computer can draw. */
export const DRAFT_PIXELS = 512 * 512;
/** The longest a side of one may be. */
export const PREVIEW_SIDE = 8192;

/** How much smaller than the full picture its preview is. */
export function previewScale(width: number, height: number, limit = PREVIEW_PIXELS): number {
  return Math.min(1, PREVIEW_SIDE / Math.max(width, height), Math.sqrt(limit / (width * height)));
}
