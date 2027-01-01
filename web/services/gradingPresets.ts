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

export function createGradingPresets(dialog: () => Pick<DialogService, "prompt" | "confirm">) {
  return {
    list: read,
    async save(grading: ColorGrading, selectedPersonalName?: string) {
      const dialogs = dialog();
      const saved = await dialogs.prompt({
        title: "Save Color grading preset",
        message: "Save to Personal for use in all your spaces in this browser.",
        label: "Name",
        value: selectedPersonalName ?? "",
        submitLabel: "Save",
        busyLabel: "Saving…",
        validate: (value) => (validName(value) ? undefined : "Enter a name on one line."),
        async submit(value) {
          const name = value.trim();
          const key = entryNameKey(name);
          const matches = (preset: { name: string }) => entryNameKey(preset.name) === key;
          if (GRADING_PRESETS.some(matches)) return "A Pragma preset already has this name.";
          let personal = read();
          if (!personal) return "Your saved presets could not be read.";
          const match = personal.find(matches);
          if (match) {
            const replace = await dialogs.confirm({
              title: "Replace preset?",
              message: `Replace “${match.name}” in Personal with this grade?`,
              confirmLabel: "Replace",
            });
            if (!replace) return "Choose a different name to save a new preset.";
            // The whole collection is written together. Keep other saves made
            // during confirmation and replace only the grade the user saw.
            personal = read();
            if (!personal) return "Your saved presets could not be read.";
            const current = personal.find(matches);
            if (current?.name !== match.name || formatGrading(current.grading) !== formatGrading(match.grading))
              return "This preset changed while you were saving. Try again.";
            current.name = name;
            current.grading = grading;
          } else personal.push({ name, grading });
          gradingPresets.set(
            JSON.stringify(personal.map(({ name, grading }) => ({ name, settings: formatGrading(grading) }))),
          );
          return undefined;
        },
      });
      return saved?.trim();
    },
  };
}
