// The pixels a canvas side takes, wherever a size is typed: New Canvas and
// Canvas settings. Past the largest, the canvas's picture can't be drawn
// whole, so both refuse a size beyond it rather than each keep its own.
export const MIN_CANVAS_SIDE = 16;
export const MAX_CANVAS_SIDE = 16000;

/** A typed side held within what a canvas takes. */
export function clampCanvasSide(side: number): number {
  return Math.max(MIN_CANVAS_SIDE, Math.min(MAX_CANVAS_SIDE, Math.round(side)));
}
