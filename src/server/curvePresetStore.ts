import path from "node:path";
import { bundled } from "../config/bundled.ts";
import {
  HostStateParseError,
  readHostStateFile,
  withHostStateLock,
  writeHostStateFile,
} from "../config/hostStateFile.ts";
import { globalConfigDir } from "../config/loadConfig.ts";
import type { CurvePreset, CurvePresetsResponse } from "../protocol/api.ts";
import { CURVE_PRESETS_VERSION, readCurvePresets } from "../protocol/curvePresets.ts";
import { entryNameKey } from "../protocol/entryName.ts";

export interface CurvePresetStore {
  list(): Promise<CurvePresetsResponse>;
  save(preset: CurvePreset, replace: boolean): Promise<CurvePresetsResponse>;
}

export class CurvePresetConflict extends Error {}

function read(file: string): CurvePreset[] | undefined {
  const value = readHostStateFile<Record<string, unknown>>(file);
  if (!value) return undefined;
  const presets = readCurvePresets(value);
  if (!presets) throw new HostStateParseError(file, "Invalid or unsupported Curves preset collection");
  return presets;
}

export function createFileCurvePresetStore(): CurvePresetStore {
  const file = path.join(globalConfigDir(), "presets", path.basename(bundled.presets.curves));
  const list = (): CurvePresetsResponse => {
    const pragma = read(bundled.presets.curves);
    if (!pragma) throw new Error("Missing built-in Curves presets");
    try {
      return { pragma, personal: read(file) ?? [] };
    } catch (error) {
      if (!(error instanceof HostStateParseError)) throw error;
      const personalError =
        "Could not read Personal Curves presets. Check presets/curves.presets.json in the Pragma configuration folder.";
      return { pragma, personal: [], personalError };
    }
  };

  return {
    async list() {
      return list();
    },
    save: (preset, replace) =>
      withHostStateLock(file, async () => {
        const result = list();
        if (result.personalError) throw new CurvePresetConflict(result.personalError);
        const key = entryNameKey(preset.name);
        const index = result.personal.findIndex((entry) => entryNameKey(entry.name) === key);
        if (index < 0) result.personal.push(preset);
        else if (replace) result.personal[index] = preset;
        else throw new CurvePresetConflict("A Personal Curves preset already has that name.");
        writeHostStateFile(file, { version: CURVE_PRESETS_VERSION, presets: result.personal });
        return result;
      }),
  };
}
