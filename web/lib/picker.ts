// A picker: a button naming the value picked, with a chevron, that opens a
// menu of the values under it, the one picked checked. Settings' dropdowns,
// the model pickers and the screenplay font are each one, drawn here so no
// two drift apart.
import type { EntryIcon } from "../core/paths.ts";
import type { ContextMenuService, MenuItem, MenuPreview, MenuSlider } from "../services/menus.ts";

/** What a picker asks of the menu service: to open, close and say whether it is open. */
export type PickerMenus = Pick<ContextMenuService, "open" | "isOpen" | "close">;

import { el, must } from "./dom.ts";

export interface PickerGroup {
  label: string;
  choices: MenuItem[];
}

/** Keep actions outside the groups so they don't count toward the limit.
 * Search always puts matching choices within direct reach. */
export function groupedPickerItems(groups: PickerGroup[], query: string, threshold = 10): MenuItem[] {
  const populated = groups.filter(({ choices }) => choices.length);
  const count = populated.reduce((total, group) => total + group.choices.length, 0);
  if (!query.trim() && populated.length > 1 && count > threshold) {
    return populated.map(({ label, choices }) => ({
      label,
      group: "groups",
      detail: String(choices.length),
      checked: (context, arg) => choices.some((choice) => choice.checked?.(context, choice.arg ?? arg)),
      submenu: choices,
    }));
  }
  return populated.flatMap(({ label, choices }) => [
    { label, group: label },
    ...choices.map((choice) => ({ ...choice, group: label })),
  ]);
}

/** What a picker's menu holds, and what it says about itself. */
export interface PickerMenu {
  // The rows, or under a typed query the rows it matches.
  items(query: string): MenuItem[];
  // A search box atop the rows, with this placeholder: for a long list, or
  // one that takes a typed value.
  search?: string;
  ariaLabel: string;
  align?: "start" | "end";
  // No wider than its rows, for a button much wider than the values it names.
  hugsRows?: boolean;
  // What the menu opens beside, in place of under the button.
  clearOf?: HTMLElement;
  // Added to the menu, for a picker's own sizes and rows.
  className?: string;
  // What the menu says with no rows at all.
  empty?: string;
  // Pinned under the list.
  slider?: MenuSlider;
}

/** Opens `menu` under `button`, in place of any menu open, with `query`
 * already typed into its search box. */
export function openPickerMenu(
  contextMenu: Pick<ContextMenuService, "open">,
  button: HTMLElement,
  menu: PickerMenu,
  query = "",
): void {
  contextMenu.open({
    items: menu.items(""),
    search:
      menu.search === undefined ? undefined : { placeholder: menu.search, filter: (typed) => menu.items(typed), query },
    anchor: button,
    align: menu.align,
    clearOf: menu.clearOf,
    ariaLabel: menu.ariaLabel,
    className: menu.className ? `picker-menu ${menu.className}` : "picker-menu",
    hugsRows: menu.hugsRows,
    empty: menu.empty,
    slider: menu.slider,
    picker: true,
  });
}

/** Opens `menu` under `button`, or closes it when it is open there already. */
export function togglePickerMenu(contextMenu: PickerMenus, button: HTMLElement, menu: PickerMenu): void {
  if (contextMenu.isOpen(button)) contextMenu.close();
  else openPickerMenu(contextMenu, button, menu);
}

/** Gives `button` a picker's parts: the name and the chevron after it. */
export function makePicker(button: HTMLButtonElement): HTMLSpanElement {
  button.type = "button";
  button.classList.add("picker");
  button.setAttribute("aria-haspopup", "true");
  button.setAttribute("aria-expanded", "false");
  const name = el("span", "picker-name");
  const chevron = el("span", "picker-chevron");
  chevron.setAttribute("aria-hidden", "true");
  button.replaceChildren(name, chevron);
  wirePickerKeys(button);
  return name;
}

export function wirePickerKeys(button: HTMLButtonElement): void {
  // ↓ and ↑ open a closed picker's menu, on the value picked, as they open a
  // select's list. They open it through the button's own click, so a picker
  // opens one way whichever menu it shows.
  button.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (button.getAttribute("aria-expanded") === "true") return;
    event.preventDefault();
    button.click();
  });
}

/** A picker button built in code, for a surface with no markup to find one in. */
export function createPickerButton(className: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.className = className ? `picker ${className}` : "picker";
  makePicker(button);
  return button;
}

/** Writes `name` into a picker's name slot. */
export function setPickerName(button: HTMLElement, name: string): void {
  must<HTMLElement>(".picker-name", button).textContent = name;
}

/** A value a choice picker offers, and its name. */
export interface PickerChoice {
  value: string;
  label: string;
  // A muted hint after the label in the menu: why a choice won't do now.
  detail?: string;
  // Shown but not pickable while this holds, asked each time the menu opens.
  disabled?(): boolean;
  // Choices of one family; a line parts it from the next.
  group?: string;
  // The entry its row stands for, drawn as every surface draws that entry.
  entryIcon?: EntryIcon;
  // Its row's glyph, an --icon-* token. The button draws the glyph alone, its
  // name in the tooltip.
  glyph?: string;
  // How far in its row sits, for choices that hold one another, as a folder
  // holds the next: a tree's step for each. Absent is the menu's edge.
  depth?: number;
  // What the button draws and is named by in place of the label: the whole
  // path of a folder whose row in a tree needs only its name.
  shownAs?: HTMLElement;
}

export interface ChoicePicker {
  // The value named and checked; a pick changes it.
  readonly value: string;
  // Names `value` without running a pick: a change made elsewhere, or a
  // form being filled in.
  show(value: string): void;
}

export interface ChoicePickerOptions {
  // Its accessible name, ahead of the choice's: "Color scheme".
  role: string;
  contextMenu: PickerMenus;
  // "end" for a picker at the end of its row, so the menu's right edge
  // meets the button's.
  align?: "start" | "end";
  // No wider than its rows, for a button much wider than the values it names.
  hugsRows?: boolean;
  // Added to the menu, for a picker's own rows.
  className?: string;
  // Runs on a pick, once the picker names it.
  pick(value: string): void;
  // A choice tried while its row is pointed at or reached by the arrow
  // keys, and ended as they move on or the menu closes.
  preview?: { show(value: string): void; end(): void };
}

/**
 * Makes `button` a picker over a fixed list. Every choice's name sits in one
 * cell, only the one picked shown, so the button is as wide as the longest
 * and a pick never resizes it, as a select's width works.
 */
export function wireChoicePicker(
  button: HTMLButtonElement,
  choices: PickerChoice[],
  options: ChoicePickerOptions,
): ChoicePicker {
  const name = makePicker(button);
  name.classList.add("picker-choices");
  const labels = choices.map((choice) => {
    const label = el("span", "picker-choice");
    if (choice.glyph) {
      label.classList.add("picker-choice-glyph");
      label.style.setProperty("--glyph", choice.glyph);
    } else if (choice.shownAs) label.append(choice.shownAs);
    else label.textContent = choice.label;
    return label;
  });
  name.replaceChildren(...labels);
  // Read as built: a path label folds to its room once it is laid out.
  const names = choices.map(({ label, shownAs }) => shownAs?.textContent ?? label);

  let value = "";
  const show = (next: string) => {
    value = next;
    const index = choices.findIndex((choice) => choice.value === next);
    for (const [at, label] of labels.entries()) label.classList.toggle("current", at === index);
    const name = `${options.role}: ${names[index] ?? next}`;
    button.setAttribute("aria-label", name);
    if (choices[index]?.glyph) button.dataset.tooltip = name;
  };
  const items = () =>
    choices.map(
      (choice): MenuItem => ({
        label: choice.label,
        ...(choice.detail ? { detail: choice.detail } : {}),
        ...(choice.disabled ? { disabled: () => choice.disabled?.() === true } : {}),
        ...(choice.group ? { group: choice.group } : {}),
        ...(choice.entryIcon ? { icon: true, entryIcon: choice.entryIcon } : {}),
        ...(choice.glyph ? { glyph: choice.glyph } : {}),
        ...(choice.depth
          ? { className: "context-menu-indented", style: { "--menu-depth": String(choice.depth) } }
          : {}),
        ...(options.preview ? { preview: previewOf(options.preview, choice.value) } : {}),
        checked: () => choice.value === value,
        run: () => {
          show(choice.value);
          options.pick(choice.value);
        },
      }),
    );
  button.addEventListener("click", () => {
    togglePickerMenu(options.contextMenu, button, {
      items,
      ariaLabel: options.role,
      align: options.align,
      hugsRows: options.hugsRows,
      className: options.className,
    });
  });
  show(choices[0]?.value ?? "");
  return {
    get value() {
      return value;
    },
    show,
  };
}

function previewOf(preview: NonNullable<ChoicePickerOptions["preview"]>, value: string): MenuPreview {
  return { show: () => preview.show(value), end: () => preview.end() };
}
