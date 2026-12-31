import type { CurvePreset } from "./api.ts";
import { formatCurves, parseCurves } from "./curves.ts";
import { entryNameKey } from "./entryName.ts";

export const CURVE_PRESETS_VERSION = "0.1";

export function curvePresetName(value: unknown): string | undefined {
  if (typeof value !== "string" || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) return undefined;
  return value.trim() || undefined;
}

export function readCurvePreset(value: unknown): CurvePreset | undefined {
  if (!value || typeof value !== "object" || !("name" in value) || !("settings" in value)) return undefined;
  const name = curvePresetName(value.name);
  const curves = typeof value.settings === "string" && parseCurves(value.settings);
  return name && curves ? { name, settings: formatCurves(curves) } : undefined;
}

// A save rewrites the entire collection. Skipping one entry or dropping
// unrecognized fields here would silently erase them on the next save.
export function readCurvePresets(file: Record<string, unknown>): CurvePreset[] | undefined {
  if (file.version !== CURVE_PRESETS_VERSION || !Array.isArray(file.presets) || Object.keys(file).length !== 2)
    return undefined;
  const names = new Set<string>();
  const presets: CurvePreset[] = [];
  for (const entry of file.presets) {
    const preset = readCurvePreset(entry);
    if (!preset || Object.keys(entry).length !== 2) return undefined;
    const key = entryNameKey(preset.name);
    if (names.has(key)) return undefined;
    names.add(key);
    presets.push(preset);
  }
  return presets;
}
