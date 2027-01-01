import {
  type ColorGrading,
  DEFAULT_GRADING,
  formatGrading,
  GRADING_PRESETS,
  parseGrading,
} from "../../src/protocol/colorGrading.ts";
import { createAdjustmentPresetPicker, type PresetChoice, type PresetTarget } from "./adjustmentPresetPicker.ts";
import { createSectionReset } from "./canvasSection.ts";
import type { PickerMenus } from "./picker.ts";

interface Grade {
  name: string;
  grading: ColorGrading;
}

export interface GradingPresets {
  list(): readonly Grade[] | undefined;
  save(grading: ColorGrading, selectedPersonalName?: string): Promise<string | undefined>;
}

interface Target extends Omit<PresetTarget<ColorGrading>, "value" | "selected"> {
  grading: ColorGrading;
  /** On reopen, recover a matching name. An explicit Custom stays unnamed. */
  selected?: PresetChoice | null;
}

const preset = ({ name, grading }: Grade) => ({ name, settings: formatGrading(grading) });
const pragma = GRADING_PRESETS.map(preset);
const neutral = formatGrading(DEFAULT_GRADING);

export function createGradingPresetPicker(options: {
  menus: PickerMenus;
  presets: GradingPresets;
  clearOf?(): HTMLElement;
}) {
  const { menus, presets, clearOf } = options;
  const personal = () => presets.list()?.map(preset);
  const picker = createAdjustmentPresetPicker<ColorGrading>({
    label: "Color grading",
    menus,
    clearOf,
    list() {
      const saved = personal();
      return saved
        ? { personal: saved, pragma }
        : { personal: [], pragma, personalError: "Your saved presets could not be read." };
    },
    parse: parseGrading,
    format: formatGrading,
    save: (grading, name) => presets.save(grading, name),
  });
  let target: Target;
  const reset = createSectionReset("color grading", () => {
    target.pick(undefined, DEFAULT_GRADING);
    // Reset disables itself. Keep keyboard shortcuts in the editor.
    picker.button.focus({ preventScroll: true });
  });

  function selection({ selected, grading }: Target): PresetChoice | undefined {
    const settings = formatGrading(grading);
    if (selected === null) return;
    if (selected) {
      if (selected.settings !== settings) return;
      const list = selected.source === "personal" ? personal() : pragma;
      return list?.some((row) => row.name === selected.name && row.settings === settings) ? selected : undefined;
    }
    if (settings === neutral) return;
    const saved = personal()?.find((row) => row.settings === settings);
    if (saved) return { ...saved, source: "personal" };
    const builtIn = pragma.find((row) => row.settings === settings);
    if (builtIn) return { ...builtIn, source: "pragma" };
  }

  return {
    button: picker.button,
    reset,
    show(next: Target) {
      target = next;
      reset.disabled = !next.editable || formatGrading(next.grading) === neutral;
      picker.show({ ...next, value: next.grading, selected: selection(next) });
    },
    dispose: picker.dispose,
  };
}
