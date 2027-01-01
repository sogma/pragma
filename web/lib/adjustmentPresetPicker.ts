import { entryNameKey } from "../../src/protocol/entryName.ts";
import type { MenuItem } from "../services/menus.ts";
import {
  createPickerButton,
  groupedPickerItems,
  openPickerMenu,
  type PickerGroup,
  type PickerMenus,
  setPickerName,
} from "./picker.ts";

interface Preset {
  name: string;
  settings: string;
}

export interface PresetChoice extends Preset {
  source: "personal" | "pragma";
}

interface Collection {
  personal: readonly Preset[];
  pragma: readonly Preset[];
  personalError?: string;
}

export interface PresetTarget<T> {
  value: T;
  selected?: PresetChoice;
  editable: boolean;
  preview(value: T | undefined): void;
  /** Choosing Custom or saving a name leaves the picture alone. */
  pick(choice: PresetChoice | undefined, value?: T): void;
}

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const byName = (a: Preset, b: Preset) => names.compare(a.name, b.name);

export function createAdjustmentPresetPicker<T>(options: {
  label: string;
  menus: PickerMenus;
  clearOf?(): HTMLElement;
  list(): Collection | Promise<Collection>;
  parse(settings: string): T | undefined;
  format(value: T): string;
  save(value: T, personalName: string | undefined, personal: readonly Preset[]): Promise<string | undefined>;
  announce?(message: string): void;
}) {
  const button = createPickerButton("canvas-adjustment-preset");
  const { label, menus } = options;
  let target: PresetTarget<T>;
  let opening = false;
  let disposed = false;

  // An open menu or dialog can outlive the layer or node that opened it.
  function current(asked: PresetTarget<T>): boolean {
    return !disposed && button.isConnected && !button.hidden && target.editable && target.value === asked.value;
  }

  async function save(asked: PresetTarget<T>, personal: readonly Preset[]) {
    if (!current(asked)) return;
    const name = await options.save(
      asked.value,
      asked.selected?.source === "personal" ? asked.selected.name : undefined,
      personal,
    );
    if (name && current(asked)) asked.pick({ name, settings: options.format(asked.value), source: "personal" });
  }

  function items(asked: PresetTarget<T>, presets: Collection, query: string): MenuItem[] {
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
              run: () => save(asked, presets.personal),
            },
        run: () => {
          if (current(asked)) asked.pick(undefined);
        },
      });
    const groups: PickerGroup[] = [];
    for (const source of ["personal", "pragma"] as const) {
      const choices: MenuItem[] = [];
      for (const preset of presets[source]) {
        if (!entryNameKey(preset.name).includes(filter)) continue;
        const value = options.parse(preset.settings);
        if (value === undefined) continue;
        choices.push({
          label: preset.name,
          checked: () =>
            asked.selected?.source === source &&
            asked.selected.name === preset.name &&
            asked.selected.settings === preset.settings,
          preview: {
            show: () => {
              if (current(asked)) asked.preview(value);
            },
            end: () => asked.preview(undefined),
          },
          run: () => {
            if (current(asked)) asked.pick({ ...preset, source }, value);
          },
        });
      }
      groups.push({ label: source === "personal" ? "Personal" : "Pragma", choices });
    }
    rows.push(...groupedPickerItems(groups, filter));
    if (!filter && presets.personalError) rows.push({ label: presets.personalError, group: "save" });
    return rows;
  }

  button.addEventListener("click", async () => {
    if (menus.isOpen(button)) return menus.close();
    if (opening || disposed) return;
    const asked = target;
    opening = true;
    try {
      const result = options.list();
      const listed = result instanceof Promise ? await result : result;
      if (!current(asked)) return;
      const presets = {
        ...listed,
        personal: listed.personal.toSorted(byName),
        pragma: listed.pragma.toSorted(byName),
      };
      openPickerMenu(menus, button, {
        ariaLabel: `${label} presets`,
        search: "Search presets",
        align: "end",
        clearOf: options.clearOf?.(),
        items: (query) => items(asked, presets, query),
      });
    } catch (error) {
      if (current(asked))
        options.announce?.(error instanceof Error ? error.message : `Couldn't load ${label} presets.`);
    } finally {
      opening = false;
    }
  });

  return {
    button,
    show(next: PresetTarget<T>) {
      target = next;
      button.disabled = !next.editable;
      const name = next.selected?.name ?? "Custom";
      setPickerName(button, name);
      button.setAttribute("aria-label", `${label} presets: ${name}`);
      button.dataset.tooltip = `${label} presets · ${name}`;
    },
    dispose() {
      disposed = true;
      if (menus.isOpen(button)) menus.close();
    },
  };
}
