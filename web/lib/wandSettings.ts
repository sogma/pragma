// How the Canvas's Magic wand is set.
import type { WandLook } from "./wandTaker.ts";

export const WAND_DEFAULTS: WandLook = { tolerance: 40, connected: true };
export const MOST_TOLERANCE = 100;

/** What was stored, each value that can't be read taken from the defaults. */
export function readWand(stored: string | null): WandLook {
  let held: Partial<Record<string, unknown>> = {};
  try {
    held = JSON.parse(stored ?? "{}") ?? {};
  } catch {
    // Not JSON: the defaults stand.
  }
  const { tolerance, connected } = held;
  const fits = typeof tolerance === "number" && tolerance >= 0 && tolerance <= MOST_TOLERANCE;
  return {
    tolerance: fits ? Math.round(tolerance) : WAND_DEFAULTS.tolerance,
    connected: typeof connected === "boolean" ? connected : WAND_DEFAULTS.connected,
  };
}
