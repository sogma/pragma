// The LUT field of a canvas layer and of a Flow's LUT node: the same looks in
// the same menu, each drawn while it is pointed at. What it is drawn on, and
// where a pick is kept, is the owner's.
import { createPickerButton, openPickerMenu, type PickerMenus, setPickerName } from "../lib/picker.ts";
import { lookLabel } from "../lib/videoLut.ts";
import type { MenuItem } from "./menus.ts";
import {
  managePresetsItem,
  PRAGMA_LOOK_ROWS,
  type PresetRow,
  presetMenuItems,
  presetSearch,
  presetSources,
} from "./presetMenu.ts";

export interface LutChoice {
  /** The look in use: one of Pragma's by its name, a file as the owner writes
   * it, or "" for none. */
  readonly lut: string;
  /** Whether that look's file is gone. */
  readonly missing?: boolean;
  /** What the menu opens beside, where the picture it draws on is right under
   * the field. */
  readonly clearOf?: HTMLElement;
  /** A row's look as the owner writes it, or undefined where it can't. */
  written(row: PresetRow): string | undefined;
  /** The menu is about to open. */
  opening?(): void;
  preview(lut: string): void;
  /** A preview ended. */
  cancel(): void;
  /** The row picked, or undefined for None. */
  pick(row: PresetRow | undefined): void;
}

export interface LutPicker {
  element: HTMLButtonElement;
  /** Names the look in use. */
  show(): void;
}

const nameOf = (lut: string): string => (lut === "" ? "None" : lookLabel(lut));

function lutItems(choice: LutChoice, query: string): MenuItem[] {
  const sources = presetSources("luts", PRAGMA_LOOK_ROWS);
  const tried = (lut: string | undefined) => ({
    show: () => {
      if (lut !== undefined) choice.preview(lut);
    },
    end: () => choice.cancel(),
  });
  const leaf = (row: PresetRow): MenuItem => ({
    label: row.label,
    checked: () => choice.written(row) === choice.lut,
    run: () => choice.pick(row),
    preview: tried(choice.written(row)),
    ...(row.pragma ? {} : { tooltip: row.path }),
  });
  if (query.trim()) return presetSearch(sources, "Search LUTs", leaf).filter(query);
  const none: MenuItem = {
    label: "None",
    icon: true,
    className: "preset-menu-none",
    group: "none",
    checked: () => choice.lut === "",
    run: () => choice.pick(undefined),
    preview: tried(""),
  };
  const missing: MenuItem = {
    label: nameOf(choice.lut),
    icon: true,
    entryIcon: { glyph: "lut" },
    detail: "Missing",
    group: "missing",
    className: "is-missing",
  };
  return [none, ...(choice.missing ? [missing] : []), ...presetMenuItems(sources, leaf), managePresetsItem("luts")];
}

export function createLutPicker(contextMenu: PickerMenus, choice: LutChoice): LutPicker {
  const element = createPickerButton("form-input settings-select canvas-lut-picker");
  const show = () => setPickerName(element, nameOf(choice.lut));
  element.addEventListener("click", () => {
    if (contextMenu.isOpen(element)) {
      contextMenu.close();
      return;
    }
    choice.opening?.();
    openPickerMenu(contextMenu, element, {
      items: (query) => lutItems(choice, query),
      search: "Search LUTs",
      ariaLabel: "LUT",
      clearOf: choice.clearOf,
    });
  });
  show();
  return { element, show };
}
