import { curvePresetName } from "../../src/protocol/curvePresets.ts";
import { type Curves, formatCurves, parseCurves } from "../../src/protocol/curves.ts";
import { entryNameKey } from "../../src/protocol/entryName.ts";
import { fetchCurvePresets, saveCurvePreset } from "../core/apiClient.ts";
import { createAdjustmentPresetPicker } from "../lib/adjustmentPresetPicker.ts";
import type { PickerMenus } from "../lib/picker.ts";
import type { DialogService } from "./dialog.ts";

export function createCurvePresetPicker(options: {
  menus: PickerMenus;
  dialog(): Pick<DialogService, "confirm" | "prompt">;
  announce(message: string): void;
}) {
  return createAdjustmentPresetPicker<Curves>({
    label: "Curves",
    menus: options.menus,
    announce: options.announce,
    list: fetchCurvePresets,
    parse: parseCurves,
    format: formatCurves,
    async save(curves, personalName, personal) {
      const dialog = options.dialog();
      const settings = formatCurves(curves);
      let saved: string | undefined;
      await dialog.prompt({
        title: "Save Curves preset",
        message: "Save to Personal for use in all your spaces.",
        label: "Name",
        value: personalName ?? "",
        submitLabel: "Save",
        busyLabel: "Saving…",
        validate: (value) => (curvePresetName(value) ? undefined : "Enter a name on one line."),
        async submit(value) {
          const name = value.trim();
          const match = personal.find((preset) => entryNameKey(preset.name) === entryNameKey(name));
          if (
            match &&
            !(await dialog.confirm({
              title: "Replace preset?",
              message: `Replace “${match.name}” in Personal with these curves?`,
              confirmLabel: "Replace",
            }))
          )
            return "Choose a different name to save a new preset.";
          await saveCurvePreset({ name, settings, ...(match ? { replace: true } : {}) });
          saved = name;
        },
      });
      return saved;
    },
  });
}
