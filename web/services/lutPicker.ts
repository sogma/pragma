// The LUT field of a canvas layer and of a Flow's LUT node: the same looks in
// the same menu, each drawn while it is pointed at. What it is drawn on, and
// where a pick is kept, is the owner's.
import { createPickerButton, openPickerMenu, type PickerMenus, setPickerName } from "../lib/picker.ts";
import { lookLabel } from "../lib/videoLut.ts";
import type { MenuItem } from "./menus.ts";
import {
  lutSources,
  managePresetsItem,
  type PresetRow,
  presetMenuItems,
  presetSearch,
  withCopies,
} from "./presetMenu.ts";

export interface LutChoice {
  /** The look in use: one of Pragma's by its name, a file as the owner writes
   * it, or "" for none. */
  readonly lut: string;
  /** Where that file is, for an owner that writes its path with escapes, which
   * no name shows. */
  readonly file?: string;
  /** Whether that look's file is gone. */
  readonly missing?: boolean;
  /** What the menu opens beside, where the picture it draws on is right under
   * the field. */
  readonly clearOf?: HTMLElement;
  /** A row's look as the owner writes it, or undefined where it can't. A LUT
   * file Pragma ships goes by its address, which is previewed and never
   * written. */
  written(row: PresetRow): string | undefined;
  /** The menu is about to open. */
  opening?(): void;
  preview(lut: string): void;
  /** A preview ended. */
  cancel(): void;
  /** The row picked, or undefined for None. The owner links a LUT file
   * Pragma ships by the space's copy of it. */
  pick(row: PresetRow | undefined): void;
}

export interface LutPicker {
  element: HTMLButtonElement;
  /** Names the look in use. */
  show(): void;
}

const nameOf = ({ lut, file = lut }: LutChoice): string => (lut === "" ? "None" : lookLabel(file));

function lutItems(choice: LutChoice, query: string): MenuItem[] {
  const sources = lutSources();
  const tried = (lut: string | undefined) => ({
    show: () => {
      if (lut !== undefined) choice.preview(lut);
    },
    end: () => choice.cancel(),
  });
  const leaf = (row: PresetRow): MenuItem => ({
    label: row.label,
    checked: () => withCopies(row).some((each) => choice.written(each) === choice.lut),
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
    label: nameOf(choice),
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
  const show = () => setPickerName(element, nameOf(choice));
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
