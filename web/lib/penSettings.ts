// How the Canvas's Freeform pen is set.

export interface PenLook {
  /** How much a drag's line is evened out, from 0 to `MOST_SMOOTHING`. */
  smoothing: number;
}

export const PEN_DEFAULTS: PenLook = { smoothing: 40 };
export const MOST_SMOOTHING = 100;

/** What was stored, or the defaults where that can't be read. */
export function readPen(stored: string | null): PenLook {
  let held: { smoothing?: unknown } = {};
  try {
    held = JSON.parse(stored ?? "{}") ?? {};
  } catch {
    // Not JSON: the defaults stand.
  }
  const { smoothing } = held;
  const fits = typeof smoothing === "number" && smoothing >= 0 && smoothing <= MOST_SMOOTHING;
  return { smoothing: fits ? Math.round(smoothing) : PEN_DEFAULTS.smoothing };
}
