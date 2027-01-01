import { type ColorGrading, formatGrading, GRADING_PRESETS, parseGrading } from "../../src/protocol/colorGrading.ts";
import { entryNameKey } from "../../src/protocol/entryName.ts";
import type { DialogService } from "./dialog.ts";
import { gradingPresets } from "./settings.ts";

function validName(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
}

// Refuse to rewrite a collection with an unreadable entry.
function read() {
  let data: unknown;
  try {
    data = JSON.parse(gradingPresets.get() || "[]");
  } catch {
    return;
  }
  if (!Array.isArray(data)) return;
  const presets: { name: string; grading: ColorGrading }[] = [];
  for (const item of data) {
    if (!validName(item?.name) || typeof item.settings !== "string" || Object.keys(item).length !== 2) return;
    const grading = parseGrading(item.settings);
    if (!grading) return;
    presets.push({ name: item.name, grading });
  }
  return presets;
}

export function createGradingPresets(dialog: () => Pick<DialogService, "prompt">) {
  return {
    list: () => read() ?? [],
    async save(grading: ColorGrading) {
      await dialog().prompt({
        title: "Save Color grading preset",
        message: "Use this preset across spaces in this browser.",
        label: "Name",
        submitLabel: "Save",
        validate: (value) => (validName(value) ? undefined : "Enter a name on one line."),
        submit(value) {
          const name = value.trim();
          const saved = read();
          if (!saved) return "Your saved presets could not be read.";
          if ([...GRADING_PRESETS, ...saved].some((preset) => entryNameKey(preset.name) === entryNameKey(name)))
            return "A preset with this name already exists.";
          saved.push({ name, grading });
          gradingPresets.set(
            JSON.stringify(saved.map(({ name, grading }) => ({ name, settings: formatGrading(grading) }))),
          );
          return undefined;
        },
      });
    },
  };
}
