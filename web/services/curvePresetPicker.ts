import type { CurvePreset, CurvePresetsResponse } from "../../src/protocol/api.ts";
import { curvePresetName } from "../../src/protocol/curvePresets.ts";
import { type Curves, formatCurves, parseCurves } from "../../src/protocol/curves.ts";
import { entryNameKey } from "../../src/protocol/entryName.ts";
import { fetchCurvePresets, saveCurvePreset } from "../core/apiClient.ts";
import {
  createPickerButton,
  groupedPickerItems,
  openPickerMenu,
  type PickerGroup,
  type PickerMenus,
  setPickerName,
} from "../lib/picker.ts";
import type { DialogService } from "./dialog.ts";
import type { MenuItem } from "./menus.ts";

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const byName = (a: CurvePreset, b: CurvePreset) => names.compare(a.name, b.name);

export interface CurveChoice extends CurvePreset {
  source: "personal" | "pragma";
}

interface Target {
  curves: Curves;
  selected?: CurveChoice;
  editable: boolean;
  preview(curves: Curves | undefined): void;
  pick(choice: CurveChoice | undefined, curves?: Curves): void;
}

export function createCurvePresetPicker(options: {
  menus: PickerMenus;
  dialog(): Pick<DialogService, "confirm" | "prompt">;
  announce(message: string): void;
}) {
  const button = createPickerButton("canvas-curve-preset");
  const { menus } = options;
  let target: Target;
  let opening = false;

  function current(asked: Target): boolean {
    return button.isConnected && !button.hidden && target.editable && target.curves === asked.curves;
  }

  async function save(asked: Target, personal: CurvePreset[]) {
    const dialog = options.dialog();
    const settings = formatCurves(asked.curves);
    let saved: CurveChoice | undefined;
    await dialog.prompt({
      title: "Save Curves preset",
      message: "Save to Personal for use in all your spaces.",
      label: "Name",
      value: asked.selected?.source === "personal" ? asked.selected.name : "",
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
        saved = { name, settings, source: "personal" };
      },
    });
    if (saved && current(asked)) asked.pick(saved);
  }

  function items(asked: Target, presets: CurvePresetsResponse, query: string): MenuItem[] {
    const filter = entryNameKey(query.trim());
    const rows: MenuItem[] = [];
    if (!filter)
      rows.push({
        label: "Custom",
        checked: () => !asked.selected,
        trailingAction: presets.personalError
          ? undefined
          : {
              label: "Save preset…",
              glyph: "var(--icon-circle-plus-outline)",
              run: () => (current(asked) ? save(asked, presets.personal) : undefined),
            },
        run: () => {
          if (current(asked)) asked.pick(undefined);
        },
      });
    const groups: PickerGroup[] = [];
    for (const source of ["personal", "pragma"] as const) {
      const label = source === "personal" ? "Personal" : "Pragma";
      const choices: MenuItem[] = [];
      for (const preset of presets[source]) {
        if (!entryNameKey(preset.name).includes(filter)) continue;
        const curves = parseCurves(preset.settings);
        if (!curves) continue;
        choices.push({
          label: preset.name,
          checked: () =>
            asked.selected?.source === source &&
            asked.selected.name === preset.name &&
            asked.selected.settings === preset.settings,
          preview: {
            show: () => {
              if (current(asked)) asked.preview(curves);
            },
            end: () => asked.preview(undefined),
          },
          run: () => {
            if (current(asked)) asked.pick({ ...preset, source }, curves);
          },
        });
      }
      groups.push({ label, choices });
    }
    rows.push(...groupedPickerItems(groups, filter));
    if (!filter && presets.personalError) rows.push({ label: presets.personalError, group: "save" });
    return rows;
  }

  button.addEventListener("click", async () => {
    if (menus.isOpen(button)) return menus.close();
    if (opening) return;
    const asked = target;
    opening = true;
    try {
      const listed = await fetchCurvePresets();
      if (!current(asked)) return;
      const presets = {
        ...listed,
        personal: listed.personal.toSorted(byName),
        pragma: listed.pragma.toSorted(byName),
      };
      openPickerMenu(menus, button, {
        ariaLabel: "Curves presets",
        search: "Search presets",
        align: "end",
        items: (query) => items(asked, presets, query),
      });
    } catch (error) {
      if (current(asked)) options.announce(error instanceof Error ? error.message : "Couldn't load Curves presets.");
    } finally {
      opening = false;
    }
  });

  return {
    button,
    show(next: Target) {
      target = next;
      button.disabled = !next.editable;
      const name = next.selected?.name ?? "Custom";
      setPickerName(button, name);
      button.setAttribute("aria-label", `Curves presets: ${name}`);
      button.dataset.tooltip = `Curves presets · ${name}`;
    },
  };
}
