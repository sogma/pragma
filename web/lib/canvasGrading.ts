import {
  type ColorGrading,
  DEFAULT_GRADING,
  DEFAULT_WHEEL,
  formatGrading,
  GRADING_LIMITS,
  GRADING_PRESETS,
  type GradingRange,
  type GradingWheel,
} from "../../src/protocol/colorGrading.ts";
import type { MenuItem } from "../services/menus.ts";
import { createGradingWheel } from "./canvasGradingWheel.ts";
import { createSettingsSection } from "./canvasSection.ts";
import { el, iconButton, must } from "./dom.ts";
import { createPickerButton, type PickerMenus, setPickerName, togglePickerMenu } from "./picker.ts";
import { createSliderRow, type SliderTrack } from "./sliderRow.ts";

export interface GradingPresets {
  list(): readonly { name: string; grading: ColorGrading }[];
  save(grading: ColorGrading): void | Promise<void>;
}

interface GradingFieldsOptions {
  contextMenu: PickerMenus;
  gradingPresets?: GradingPresets;
  preview(grading: ColorGrading): void;
  change(grading: ColorGrading): void;
  cancel(): void;
}

type Field = keyof typeof GRADING_LIMITS;
const wheelField = (key: Field): key is keyof GradingWheel => key in DEFAULT_WHEEL;
const names: Record<GradingRange, string> = {
  midtones: "Midtones",
  global: "Global",
  shadows: "Shadows",
  highlights: "Highlights",
};

function resetButton(name: string, reset: () => void) {
  const button = iconButton("canvas-slider-reset", `Reset ${name}`);
  button.append(el("span", "canvas-slider-reset-glyph"));
  button.addEventListener("click", reset);
  return button;
}

function section(name: string, reset: () => void, glyph?: string) {
  const element = el("section");
  const heading = el("div", "canvas-section-head");
  const title = el("h3", "canvas-grading-title");
  const text = el("span", "", name);
  const icon = el("span", glyph ? "canvas-grading-glyph" : "canvas-grading-swatch");
  if (glyph) icon.style.setProperty("--glyph", glyph);
  const button = resetButton(name.toLowerCase(), reset);
  title.append(icon, text);
  heading.append(title, button);
  const body = el("div", "canvas-section-body canvas-section-numbers");
  element.append(heading, body);
  return { element, text, button, icon, body };
}

export function createGradingFields(options: GradingFieldsOptions) {
  const { contextMenu, gradingPresets } = options;
  const element = el("div", "canvas-sliders canvas-grading");
  let stored = DEFAULT_GRADING;
  let editable = false;
  let active: GradingRange = "midtones";
  let disposed = false;

  function cancel() {
    paint(stored);
    options.cancel();
  }

  function preview(grading: ColorGrading, skip?: Field) {
    if (!editable) return;
    paint(grading, skip);
    options.preview(grading);
  }

  function commit(grading: ColorGrading) {
    if (!editable) return;
    if (formatGrading(grading) === formatGrading(stored)) return cancel();
    options.change(grading);
  }

  const presetBar = el("div", "canvas-grading-presets");
  const picker = createPickerButton("form-input settings-select");
  const reset = resetButton("color grading", () => commit(DEFAULT_GRADING));
  presetBar.append(picker, reset);
  const presets = () => [...GRADING_PRESETS, ...(gradingPresets?.list() ?? [])];
  let preferred: string | undefined;
  function selected(list: ReturnType<typeof presets>) {
    const key = formatGrading(stored);
    const matches = list.filter(({ grading }) => formatGrading(grading) === key);
    return matches.find(({ name }) => name === preferred)?.name ?? matches[0]?.name;
  }
  function showPreset() {
    const name = selected(presets()) ?? "Custom";
    setPickerName(picker, name);
    picker.ariaLabel = `Color grading preset: ${name}`;
  }
  picker.addEventListener("click", () => {
    const list = presets();
    const selectedName = selected(list);
    togglePickerMenu(contextMenu, picker, {
      ariaLabel: "Color grading presets",
      items() {
        const items: MenuItem[] = list.map(({ name, grading }, index) => ({
          label: name,
          group: index < GRADING_PRESETS.length ? "built-in" : "saved",
          checked: () => name === selectedName,
          preview: { show: () => preview(grading), end: cancel },
          run() {
            preferred = name;
            if (formatGrading(stored) === formatGrading(grading)) showPreset();
            else commit(grading);
          },
        }));
        if (gradingPresets) {
          items.push({
            label: "Save preset…",
            group: "save",
            async run() {
              await gradingPresets.save(stored);
              if (disposed) return;
              const names = new Set(list.map(({ name }) => name));
              const added = gradingPresets.list().find(({ name }) => !names.has(name));
              if (added) preferred = added.name;
              showPreset();
            },
          });
        }
        return items;
      },
    });
  });

  const grid = el("div", "canvas-grading-grid");
  const wheels = (["midtones", "global", "shadows", "highlights"] as const).map((range) => {
    const wheel = createGradingWheel(range, names[range], {
      select() {
        if (active === range) return;
        active = range;
        paint(stored);
      },
      mask: () => options.preview({ ...stored, preview: range }),
      preview: (value) => preview({ ...stored, [range]: value }),
      change: (value) => commit({ ...stored, [range]: value }),
      cancel,
    });
    grid.append(wheel.element);
    return { range, wheel };
  });

  const fine = section(names[active], () => commit({ ...stored, [active]: DEFAULT_WHEEL }));
  const ranges = section(
    "Tonal ranges",
    () => commit({ ...stored, blending: DEFAULT_GRADING.blending, balance: DEFAULT_GRADING.balance }),
    "var(--icon-levels)",
  );
  const toneReset = resetButton("color & tone", () => {
    const { shadows, midtones, highlights, global, blending, balance } = stored;
    commit({ ...DEFAULT_GRADING, shadows, midtones, highlights, global, blending, balance });
  });
  const tone = { ...createSettingsSection("Color & tone", [toneReset]), button: toneReset };
  tone.body.classList.add("canvas-section-numbers");
  element.append(presetBar, grid, fine.element, ranges.element, tone.element);

  const fields: Array<{ show(grade: ColorGrading, skip?: Field): void }> = [];
  function field(
    group: Pick<ReturnType<typeof section>, "body" | "button">,
    key: Field,
    label: string,
    unit = "",
    track?: SliderTrack,
    hint?: string,
  ) {
    const value = (grade: ColorGrading) => (wheelField(key) ? grade[active][key] : grade[key]);
    const patch = (n: number) =>
      wheelField(key) ? { ...stored, [active]: { ...stored[active], [key]: n } } : { ...stored, [key]: n };
    const reset = value(DEFAULT_GRADING);
    const row = createSliderRow({
      ...GRADING_LIMITS[key],
      filled: true,
      label,
      unit,
      track,
      reset,
      neutral: key === "saturation" || key === "contrast" ? reset : 0,
      preview: (n) => preview(patch(n), key),
      change: (n) => commit(patch(n)),
      cancel,
    });
    row.element.dataset.field = key;
    if (hint) must<HTMLElement>(".field-mark", row.element).dataset.tooltip = hint;
    group.body.append(row.element);
    let shown: number | undefined;
    fields.push({
      show(grade, skip) {
        const next = value(grade);
        // The active slider owns its preview. Showing it would replace the
        // starting value it needs for cancellation and commit.
        if (skip === key) shown = undefined;
        else if (shown !== next) {
          row.show(next);
          shown = next;
        }
        row.setDisabled(!editable);
        if (next !== reset && editable) group.button.disabled = false;
      },
    });
    return row;
  }
  field(fine, "hue", "Hue", "°", "hue");
  const strength = field(
    fine,
    "strength",
    "Tint strength",
    "%",
    "gray-color",
    "Set how much of the wheel color to add",
  );
  field(fine, "saturation", "Saturation", "%", undefined, "Adjust the original colors before adding the wheel tint");
  field(fine, "luminance", "Luminance", "", "black-white");
  field(ranges, "blending", "Blending", "%", undefined, "Adjust the overlap between tonal ranges");
  field(ranges, "balance", "Balance", "", undefined, "Move left to favor shadows or right to favor highlights");
  field(tone, "temperature", "Temperature", "", "temperature", "Cool the image toward blue or warm it toward amber");
  field(tone, "tint", "Tint", "", "tint", "Shift the white balance toward green or magenta");
  field(tone, "rotation", "Hue rotation", "°", "hue-rotation", "Rotate the colors in the whole image");
  field(tone, "contrast", "Contrast", "", "black-white", "Change the separation between dark and light tones");
  field(
    tone,
    "pivot",
    "Pivot",
    "",
    undefined,
    "Set the tone that stays fixed as contrast changes. At contrast 1, pivot has no effect.",
  );
  field(tone, "detail", "Midtone detail", "", undefined, "Soften or emphasize texture in the midtones");
  field(tone, "black", "Black offset", "", "black-gray", "Deepen or lift the darkest tones");

  function paint(grade: ColorGrading, skip?: Field) {
    for (const { range, wheel } of wheels) wheel.show(grade[range], range === active, editable);
    fine.text.textContent = names[active];
    fine.icon.dataset.range = active;
    fine.button.ariaLabel = `Reset ${active}`;
    fine.button.disabled = ranges.button.disabled = tone.button.disabled = true;
    for (const field of fields) field.show(grade, skip);
    strength.element.style.setProperty("--track-color", `hsl(${grade[active].hue} 100% 50%)`);
  }

  return {
    element,
    show(grade: ColorGrading, enabled: boolean) {
      for (const { wheel } of wheels) wheel.cancel();
      stored = grade;
      editable = enabled;
      picker.disabled = !editable;
      showPreset();
      reset.disabled = !editable || formatGrading(stored) === formatGrading(DEFAULT_GRADING);
      paint(grade);
    },
    dispose() {
      disposed = true;
      if (contextMenu.isOpen(picker)) contextMenu.close();
      for (const { wheel } of wheels) wheel.dispose();
    },
  };
}
