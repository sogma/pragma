// The Canvas paint tools each keep their own settings.

export interface EraserSettings {
  /** In canvas pixels. */
  size: number;
  /** Percent, as Opacity is. */
  hardness: number;
  opacity: number;
  /** A pen's pressure sets the size. */
  pressure: boolean;
}

export interface BrushSettings extends EraserSettings {
  color: string;
}

export const BRUSH_LIMITS = {
  size: { min: 1, max: 1000 },
  hardness: { min: 0, max: 100 },
  opacity: { min: 1, max: 100 },
} as const;

export const BRUSH_DEFAULTS: BrushSettings = {
  size: 10,
  hardness: 80,
  opacity: 100,
  pressure: true,
  color: "#ffffff",
};

export const ERASER_DEFAULTS: EraserSettings = { size: 100, hardness: 100, opacity: 100, pressure: true };
export const CLONE_STAMP_DEFAULTS: EraserSettings = { size: 50, hardness: 30, opacity: 100, pressure: true };

/** What was stored, each value that can't be read taken from `fallback`. */
export function readBrush<T extends EraserSettings>(stored: string | null, fallback: T): T {
  let held: Partial<Record<string, unknown>> = {};
  try {
    held = JSON.parse(stored ?? "{}") ?? {};
  } catch {
    // Not JSON: the fallback stands.
  }
  const value = { ...fallback };
  for (const name of ["size", "hardness", "opacity"] as const) {
    const { min, max } = BRUSH_LIMITS[name];
    const number = held[name];
    if (typeof number === "number" && number >= min && number <= max) value[name] = Math.round(number);
  }
  if (typeof held.pressure === "boolean") value.pressure = held.pressure;
  if ("color" in value && typeof held.color === "string" && /^#[0-9a-f]{6}$/i.test(held.color))
    value.color = held.color;
  return value;
}

/** The next size up or down: a pixel for a small brush, a share of a large
 * one. */
export function steppedSize(size: number, by: 1 | -1): number {
  const { min, max } = BRUSH_LIMITS.size;
  const next = by > 0 ? Math.max(size + 1, Math.round(size * 1.15)) : Math.min(size - 1, Math.round(size / 1.15));
  return Math.min(max, Math.max(min, next));
}

/** What share of its size the brush paints at. A mouse, and a pen that feels
 * no pressure, paint at the whole of it. */
export function pressureShare(pressure: number): number {
  return Math.min(1, Math.max(0.04, pressure));
}

/** Whether the pointer feels pressure. A pen without a sensor reports 0.5
 * for as long as it touches, and so does a mouse. */
export function feelsPressure({ pointerType, pressure }: Pick<PointerEvent, "pointerType" | "pressure">): boolean {
  return pointerType === "pen" && pressure > 0 && pressure !== 0.5;
}
