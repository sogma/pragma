// The one context-menu component: renders any menu from its resolved items,
// positioned at a point (a right-click) or under an anchor (a ⋮ button), and
// dismissed by a click elsewhere, a resize, Escape through the keybinding
// dispatcher, or the pointer leaving it after a tile pick or a hover opened it.
//
// A picked item closes the menu first, then runs its command, or its own
// action, with the context the menu was opened in.

import { getSystemPath } from "../core/apiClient.ts";
import { currentSpaceName } from "../core/pragmaLinks.ts";
import { installCopyPath } from "../lib/copyPath.ts";
import { DisposableStore, listen } from "../lib/disposable.ts";
import { buildSpinner, el, iconButton, keyLabel, labelPill, setEntryIcon } from "../lib/dom.ts";
import { installPathChipMenu } from "../lib/fileChip.ts";
import { isInOrOver, topPlace } from "../lib/flyout.ts";
import { type OpenPlace, openPlaceOf } from "../lib/openPlace.ts";
import { installTextMenu } from "../lib/textMenu.ts";
import type { CommandContext, CommandRegistry } from "../services/commands.ts";
import { currentPlatform, formatChord, type KeybindingRegistry, normalizeChord } from "../services/keybindings.ts";
import type {
  ContextMenuService,
  MenuOpenOptions,
  MenuPicks,
  MenuPlace,
  MenuPreview,
  MenuRange,
  MenuRegistry,
  MenuSlider,
  MenusOver,
  MenuTile,
  MenuTileSection,
  ResolvedMenuItem,
} from "../services/menus.ts";
import { menuHints } from "../services/settings.ts";

export interface ContextMenu extends ContextMenuService, MenuPicks, MenusOver {
  dispose(): void;
}

export interface ContextMenuDeps {
  commands: CommandRegistry;
  menus: MenuRegistry;
  keybindings: KeybindingRegistry;
  // The focused group's active tab and pane, read when a menu opens.
  context: () => CommandContext;
}

export const CLOSE_CONTEXT_MENU = "contextMenu.close";

const VIEWPORT_MARGIN = 4;

// How long the pointer may stray from a menu after a tile pick, or from one a
// hover opened, before the menu closes, so an overshoot past its edge comes
// back to it still open.
const LEAVE_GRACE_MS = 300;

// A row's hint, a line per way, each as the platform writes a chord: "Ctrl
// + Alt + Click", or "⌥⌘Click" on macOS. Clicks first, then keys, and no
// more lines than a glance takes in.
const HINT_LINES = 3;
function menuHint(clicks: readonly string[] = [], keys: readonly string[] = []): string | undefined {
  const mac = currentPlatform() === "mac";
  const named = [...clicks, ...keys].slice(0, HINT_LINES);
  if (named.length === 0) return undefined;
  return named.map((way) => (way.includes("+") ? formatChord(normalizeChord(way, mac), mac) : way)).join("\n");
}

// A slider under the list: `row` takes the keyboard highlight, `footer` is
// what the menu pins, and `end` puts away a stop shown and not let go on.
interface RenderedSlider {
  footer: HTMLElement;
  row: HTMLElement;
  input: HTMLInputElement;
  end(): void;
}

function menuRows(list: HTMLElement): HTMLElement[] {
  return [
    ...list.querySelectorAll<HTMLElement>(
      ":scope > button:enabled, :scope > .context-menu-pair > button:enabled, :scope > .has-submenu[aria-haspopup]",
    ),
  ];
}

export function createContextMenu(deps: ContextMenuDeps): ContextMenu {
  const store = new DisposableStore();
  let open:
    | {
        element: HTMLElement;
        anchor?: HTMLElement;
        at: MenuOpenOptions["at"];
        returnTo: Element | null;
        session: DisposableStore;
        picked?: () => void;
      }
    | undefined;
  let picking: MenuPlace | undefined;
  // Names the highlighted row of a focused list to a screen reader.
  let rowIds = 0;
  const rowItems = new WeakMap<HTMLElement, ResolvedMenuItem>();
  const pickerGroups = new WeakMap<HTMLElement, HTMLElement>();
  // What a row shows while it is pointed at or reached by the keys, and the
  // one showing now, ended before the next starts.
  const previews = new WeakMap<HTMLElement, MenuPreview>();
  // A row that opens a file where a click or Enter asks.
  const opensAt = new WeakMap<HTMLElement, (place: OpenPlace) => void>();
  let previewing: MenuPreview | undefined;
  function preview(next: MenuPreview | undefined): void {
    if (next === previewing) return;
    previewing?.end();
    previewing = next;
    next?.show();
  }

  function close(): void {
    if (!open) return;
    preview(undefined);
    const { element, anchor, returnTo, session } = open;
    open = undefined;
    session.dispose();
    // Focus inside the menu (its search box, a clicked row) goes back to the
    // anchor it opened under, or for a menu opened at a point to what had it
    // before, an anchor standing for it or not: left to fall to the page, it
    // would strand a keyboard user in a dialog, and take a Flow graph's Undo
    // or a media tab's keys away after a pick from its menu.
    const refocus = element.contains(document.activeElement);
    element.remove();
    anchor?.setAttribute("aria-expanded", "false");
    if (refocus && returnTo instanceof HTMLElement) returnTo.focus({ preventScroll: true });
  }

  // Measured before it closes, while it is still on the page.
  function pick(run: () => void): void {
    const picked = open?.picked;
    const from = open && placeOf(open);
    close();
    picking = from;
    try {
      run();
    } finally {
      picking = undefined;
    }
    picked?.();
  }

  function placeOf(menu: NonNullable<typeof open>): MenuPlace {
    const box = menu.element.getBoundingClientRect();
    return {
      at: menu.at === "top" ? "top" : { x: box.left, y: box.top },
      under: menu.at === undefined ? menu.anchor : undefined,
      returnTo: menu.returnTo instanceof HTMLElement ? menu.returnTo : undefined,
    };
  }

  store.add(
    deps.commands.register({
      id: CLOSE_CONTEXT_MENU,
      label: "Close menu",
      when: () => open !== undefined,
      run: close,
    }),
  );
  store.add(deps.keybindings.register({ key: "Escape", command: CLOSE_CONTEXT_MENU, weight: 100 }));

  // A row's tooltip sits beside it, where one below would cover the next
  // row, and waits out the delay, so sliding down the list flashes none. A
  // click or key hint takes the same place, unless Settings turned hints off.
  function decorate(row: HTMLElement, item: ResolvedMenuItem): void {
    if (item.className) row.classList.add(...item.className.split(/\s+/).filter(Boolean));
    for (const [key, value] of Object.entries(item.data ?? {})) row.dataset[key] = value;
    for (const [property, value] of Object.entries(item.style ?? {})) row.style.setProperty(property, value);
    const hint = menuHints.get() ? menuHint(item.clicks, item.keys) : undefined;
    if (item.tooltip ?? hint) {
      row.dataset.tooltip = item.tooltip ?? hint;
      row.dataset.tooltipSide = "right";
      row.dataset.tooltipWait = "";
      if (!item.tooltip) row.dataset.tooltipHint = "";
    }
  }

  // The label has a box of its own, so a long one in a menu of capped width
  // can end in an ellipsis: bare text can't. A font is the label's alone: a
  // trailing value beside it, such as "Not installed", stays in the
  // interface's font, whatever the label falls back to.
  function label(item: ResolvedMenuItem): Node {
    const text = el("span", "context-menu-name");
    if (item.font !== undefined) text.style.fontFamily = item.font;
    text.textContent = item.label;
    return text;
  }

  function fill(row: HTMLElement, item: ResolvedMenuItem): void {
    if (item.icon) {
      const icon = el("span", "context-menu-icon");
      if (item.entryIcon) setEntryIcon(icon, item.entryIcon);
      else if (item.glyph) icon.style.setProperty("--glyph", item.glyph);
      row.append(icon);
    }
    if (item.description === undefined) row.append(label(item));
    else {
      const description = el("span", "caption context-menu-description");
      description.textContent = item.description;
      const text = el("span", "context-menu-text");
      text.append(label(item), description);
      row.classList.add("has-description");
      row.append(text);
    }
    if (item.pill) row.append(labelPill(item.pill));
    if (item.direction) row.append(el("span", `context-menu-direction is-${item.direction}`));
    if (item.mark !== undefined) {
      const mark = el("span", "context-menu-mark");
      mark.dataset.tooltip = item.mark;
      mark.setAttribute("aria-hidden", "true");
      row.append(mark);
    }
    if (item.detail !== undefined) {
      const detail = el("span", "context-menu-detail");
      detail.textContent = item.detail;
      row.append(detail);
    }
    if (item.shortcut !== undefined) {
      const shortcut = el("span", "context-menu-detail");
      shortcut.append(keyLabel(item.shortcut));
      row.append(shortcut);
    }
    if (item.busy !== undefined) {
      const spinner = buildSpinner();
      spinner.classList.add("context-menu-busy");
      spinner.removeAttribute("aria-hidden");
      spinner.setAttribute("role", "img");
      spinner.setAttribute("aria-label", item.busy);
      row.append(spinner);
    }
  }

  // A list with any checkable row keeps the check's place at the end of
  // every row, after any trailing value, so those values line up whether a
  // row can be checked or not. A picker group also marks the selection.
  //
  // A picker's rows are choices of its one value, so a checkable row there
  // is a radio item to a screen reader, not a checkbox, unless it toggles.
  function renderItems(items: ResolvedMenuItem[], into: HTMLElement, context: CommandContext, picker = false): void {
    const checkable = items.some((item) => item.checked !== undefined);
    let previousGroup: string | undefined;
    // Sort the combined rows before adding separators so Delete stays
    // below Copy path whichever part of the menu supplied it.
    const rows = items.toSorted((a, b) => Number(a.danger) - Number(b.danger));
    rows.forEach((item, index) => {
      const separated = index > 0 && item.group !== previousGroup;
      previousGroup = item.group;
      let row: HTMLElement;
      if (item.submenu || item.tiles) {
        const parent = el("div", "context-menu-item has-submenu");
        fill(parent, item);
        const flyout = el("div", "context-submenu");
        renderFlyout(item, flyout, context, picker);
        parent.append(flyout);
        if (picker && item.checked !== undefined && item.submenu) {
          pickerGroups.set(parent, flyout);
          parent.setAttribute("role", "menuitemradio");
          parent.setAttribute("aria-label", item.label);
          parent.setAttribute("aria-checked", String(item.checked));
          parent.setAttribute("aria-haspopup", "menu");
          parent.setAttribute("aria-expanded", "false");
          parent.append(el("span", "menu-item-check"));
          flyout.setAttribute("role", "menu");
          flyout.setAttribute("aria-label", item.label);
          rowItems.set(parent, item);
        } else parent.addEventListener("mouseenter", () => placeFlyout(parent, flyout));
        row = parent;
      } else if (item.command === undefined && item.run === undefined) {
        row = el("div", "context-menu-item context-menu-label");
        fill(row, item);
        // The value selects for copying. Focusable, so the click selecting it
        // keeps focus in the menu, which hands it back on close: dropped to
        // the page instead, it would leave a Flow's graph without its Undo.
        const value = row.querySelector<HTMLElement>(":scope > .context-menu-detail");
        if (value) value.tabIndex = -1;
      } else {
        const button = document.createElement("button");
        button.type = "button";
        const checkRole = picker && !item.toggle ? "menuitemradio" : "menuitemcheckbox";
        button.setAttribute("role", item.checked === undefined ? "menuitem" : checkRole);
        rowItems.set(button, item);
        fill(button, item);
        if (item.checked !== undefined) button.setAttribute("aria-checked", String(item.checked));
        if (item.mark !== undefined) button.setAttribute("aria-label", `${item.label}, ${item.mark}`);
        if (item.danger) button.classList.add("danger");
        if (item.disabled) button.disabled = true;
        const { openAt } = item;
        if (openAt) {
          opensAt.set(button, openAt);
          button.addEventListener("mousedown", (event) => {
            if (event.button === 1) event.preventDefault();
          });
          button.addEventListener("auxclick", (event) => {
            if (event.button === 1) pick(() => openAt("tab"));
          });
        }
        button.addEventListener("click", (event) => {
          const place = openAt && openPlaceOf(event);
          pick(() => {
            if (place) openAt(place);
            else if (item.run) void item.run(context, item.arg);
            else if (item.command !== undefined) void deps.commands.run(item.command, context, item.arg);
          });
        });
        row = button;
      }
      if (checkable && !item.submenu && !item.tiles) row.append(el("span", "menu-item-check"));
      if (item.preview) previews.set(row, item.preview);
      const { rightClickMenu } = item;
      if (rightClickMenu) {
        row.addEventListener("contextmenu", (event) => {
          event.preventDefault();
          // A key's right-click has no pointer, so the row's corner stands in.
          const box = row.getBoundingClientRect();
          const pointed = event.clientX !== 0 || event.clientY !== 0;
          const at = pointed ? { x: event.clientX, y: event.clientY } : { x: box.left, y: box.bottom };
          menu.open({ ...rightClickMenu, at, ariaLabel: item.label });
        });
      }
      decorate(row, item);
      const action = item.trailingAction;
      if (action && row instanceof HTMLButtonElement) {
        const button = iconButton("context-menu-action", action.label);
        button.setAttribute("role", "menuitem");
        button.disabled = row.disabled;
        button.dataset.tooltipSide = "right";
        button.dataset.tooltipWait = "";
        const glyph = el("span", "context-menu-icon");
        glyph.style.setProperty("--glyph", action.glyph);
        button.append(glyph);
        button.addEventListener("click", () => pick(() => void action.run()));
        const pair = el("div", "context-menu-pair");
        pair.append(row, button);
        row = pair;
      }
      if (separated) row.classList.add("menu-item-separated");
      into.append(row);
    });
  }

  // What a row's flyout holds, or a whole menu opened as one item's flyout.
  function renderFlyout(item: ResolvedMenuItem, into: HTMLElement, context: CommandContext, picker = false): void {
    if (item.tiles) renderTiles(item.tiles, into);
    else if (item.search) renderSearchFlyout(item, into, context, picker);
    else if (item.submenu) renderItems(item.submenu, into, context, picker);
  }

  // A flyout led by a search box: a query swaps its rows for the matches, a
  // flat list the keys walk, each previewed as it is reached. Escape clears
  // a query before it closes the menu.
  function renderSearchFlyout(
    item: ResolvedMenuItem,
    flyout: HTMLElement,
    context: CommandContext,
    picker: boolean,
  ): void {
    const search = item.search;
    if (!search) return;
    flyout.classList.add("has-search");
    const input = document.createElement("input");
    input.type = "text";
    input.className = "context-menu-search";
    input.placeholder = search.placeholder;
    input.setAttribute("aria-label", search.placeholder);
    const body = el("div", "context-menu-items");
    const results = el("div", "context-menu-results");
    results.hidden = true;
    renderItems(item.submenu ?? [], body, context, picker);
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.isComposing || input.value === "") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      input.value = "";
      input.dispatchEvent(new Event("input"));
    });
    const rows = () => menuRows(results.hidden ? body : results);
    const track = navigate(
      input,
      rows,
      () => !results.hidden,
      undefined,
      (row) => preview(row && previews.get(row)),
    );
    input.addEventListener("input", () => {
      const query = input.value.trim();
      results.replaceChildren();
      body.hidden = query !== "";
      results.hidden = query === "";
      if (query) {
        const matches = deps.menus.resolveItems(search.filter(query), context, item.arg);
        renderList(matches, results, context, "No matches", picker);
        track();
        return;
      }
      for (const row of body.querySelectorAll(".highlighted")) row.classList.remove("highlighted");
      preview(undefined);
    });
    flyout.append(input, body, results);
  }

  // A tile applies at once and leaves the menu open; every tile then redraws
  // whether it is on, since one pick can turn another off.
  function renderTiles(sections: MenuTileSection[], into: HTMLElement): void {
    into.classList.add("is-tiles");
    const drawn: { button: HTMLButtonElement; tile: MenuTile }[] = [];
    const redraw = () => {
      for (const { button, tile } of drawn) button.setAttribute("aria-checked", String(tile.checked()));
    };
    for (const section of sections) {
      const group = el("div", "context-menu-tiles");
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", section.label);
      const heading = el("div", "context-menu-tiles-heading");
      heading.setAttribute("aria-hidden", "true");
      heading.textContent = section.label;
      const grid = el("div", "context-menu-tiles-grid");
      for (const tile of section.tiles) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "context-menu-tile";
        button.setAttribute("role", tile.radio ? "menuitemradio" : "menuitemcheckbox");
        const glyph = el("span", "context-menu-tile-glyph");
        glyph.style.setProperty("--glyph", tile.glyph);
        const name = el("span", "context-menu-tile-label");
        name.textContent = tile.label;
        button.append(glyph, name);
        if (tile.tooltip) button.dataset.tooltip = tile.tooltip;
        button.addEventListener("click", () => {
          tile.pick();
          redraw();
        });
        drawn.push({ button, tile });
        grid.append(button);
      }
      group.append(heading, grid);
      if (section.range) group.append(renderRange(section.range));
      into.append(group);
    }
    redraw();
  }

  // The shared slider (settings.css), its value after the label in a slot
  // as wide as either end's, as the stops' names sit, so the label keeps its
  // width as the knob moves.
  function renderRange(range: MenuRange): HTMLElement {
    const row = el("div", "context-menu-tiles-range");
    if (range.tooltip) row.dataset.tooltip = range.tooltip;
    const values = el("span", "context-menu-slider-names");
    const shown = el("span", "context-menu-slider-name current");
    for (const end of [range.min, range.max]) {
      const value = el("span", "context-menu-slider-name");
      value.textContent = `(${range.format(end)})`;
      values.append(value);
    }
    values.append(shown);
    const label = el("span", "context-menu-slider-label");
    label.setAttribute("aria-hidden", "true");
    label.append(range.label, " ", values);
    const input = document.createElement("input");
    input.type = "range";
    input.className = "settings-slider context-menu-tiles-range-input";
    input.min = String(range.min);
    input.max = String(range.max);
    input.step = String(range.step);
    input.value = String(range.value());
    input.setAttribute("aria-label", range.label);
    const show = () => {
      const text = range.format(Number(input.value));
      shown.textContent = `(${text})`;
      input.setAttribute("aria-valuetext", text);
    };
    show();
    input.addEventListener("input", () => {
      show();
      range.change(Number(input.value));
    });
    closeOnEnterOrEscape(input);
    row.append(label, input);
    return row;
  }

  // Enter closes the menu, as a pick would. Escape is taken here first, as
  // the search box takes its own, so a dialog's Escape can't outrank it.
  function closeOnEnterOrEscape(input: HTMLInputElement): void {
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || (event.key === "Escape" && !event.isComposing)) {
        event.preventDefault();
        close();
      }
    });
  }

  // The stops are drawn under a native range input, which brings the
  // keyboard, the pointer and the slider role with it. The name slot stacks
  // every stop's name and shows one, so moving the knob never resizes the
  // menu.
  function renderSlider(slider: MenuSlider): RenderedSlider {
    const row = el("div", "context-menu-slider-row");
    const names = el("span", "context-menu-slider-names");
    const label = el("span", "context-menu-slider-label");
    label.setAttribute("aria-hidden", "true");
    label.append(slider.label, " ", names);
    const track = el("div", "context-menu-slider-track");
    track.style.setProperty("--stops", String(slider.stops.length));
    const input = document.createElement("input");
    input.type = "range";
    input.className = "context-menu-slider-input";
    input.min = "0";
    input.max = String(slider.stops.length - 1);
    input.setAttribute("aria-label", slider.label);
    for (const stop of slider.stops) {
      const name = el("span", "context-menu-slider-name");
      name.textContent = `(${stop.label})`;
      names.append(name);
      track.append(el("span", stop.ring ? "context-menu-slider-stop ring" : "context-menu-slider-stop"));
    }
    const show = () => {
      const index = Number(input.value);
      for (const [at, name] of [...names.children].entries()) name.classList.toggle("current", at === index);
      input.setAttribute("aria-valuetext", slider.stops[index]?.label ?? "");
    };
    const start = slider.stops.findIndex((stop) => stop.value === slider.value);
    input.value = String(Math.max(0, start));
    show();
    const { preview } = slider;
    let trying = false;
    let ended = false;
    const at = () => slider.stops[Number(input.value)]?.value ?? slider.value;
    input.addEventListener("input", () => {
      show();
      trying = preview !== undefined;
      if (preview) preview.show(at());
      else slider.change(at());
    });
    // Closing the menu on a knob still held lets go of it too, and that
    // changes nothing.
    input.addEventListener("change", () => {
      if (!preview || ended) return;
      trying = false;
      slider.change(at());
    });
    const end = () => {
      ended = true;
      if (trying) preview?.end();
    };
    closeOnEnterOrEscape(input);
    input.addEventListener("blur", () => row.classList.remove("highlighted"));
    track.append(input);
    row.append(label, track);
    const footer = el("div", "context-menu-slider");
    footer.append(row);
    return { footer, row, input, end };
  }

  function renderList(
    items: ResolvedMenuItem[],
    into: HTMLElement,
    context: CommandContext,
    empty: string,
    picker = false,
  ): void {
    if (items.length === 0) {
      const placeholder = el("div", "context-menu-empty");
      placeholder.textContent = empty;
      into.append(placeholder);
    } else {
      renderItems(items, into, context, picker);
    }
  }

  // Keep focus in the search field even inside a picker group, so typing
  // still finds choices in every group. Redrawing the list restarts the walk.
  function navigate(
    keys: HTMLElement,
    topRows: () => HTMLElement[],
    highlightFirst: () => boolean,
    slider: RenderedSlider | undefined,
    onHighlight?: (row: HTMLElement | undefined) => void,
  ): (previous?: ResolvedMenuItem) => void {
    // The search box types a space; a focused list picks with it, and lets
    // Tab go on past it, as a select does.
    const typing = keys instanceof HTMLInputElement;
    let highlighted = -1;
    let group: { row: HTMLElement; list: HTMLElement; inside: boolean } | undefined;
    const rows = () => (group?.inside ? menuRows(group.list) : topRows());
    const leaveChoices = () => {
      if (!group?.inside) return;
      group.inside = false;
      highlighted = topRows().indexOf(group.row);
      group.list.querySelector(".highlighted")?.classList.remove("highlighted");
      preview(undefined);
    };
    const collapse = () => {
      if (!group) return;
      leaveChoices();
      group.row.setAttribute("aria-expanded", "false");
      group = undefined;
    };
    const highlight = () => {
      const choices = rows();
      const current = choices[highlighted];
      choices.forEach((row, index) => {
        row.classList.toggle("highlighted", index === highlighted);
      });
      current?.scrollIntoView?.({ block: "nearest" });
      if (current && (!typing || group || pickerGroups.has(current))) {
        current.id ||= `context-menu-row-${++rowIds}`;
        keys.setAttribute("aria-activedescendant", current.id);
      } else keys.removeAttribute("aria-activedescendant");
      if (group?.inside) preview(previews.get(current));
      else onHighlight?.(current);
    };
    const expand = (row: HTMLElement, list: HTMLElement, enter: boolean) => {
      row.setAttribute("aria-expanded", "true");
      placeFlyout(row, list);
      group = { row, list, inside: enter };
      if (enter) {
        highlighted = Math.max(
          0,
          menuRows(list).findIndex((choice) => choice.getAttribute("aria-checked") === "true"),
        );
        highlight();
      }
    };
    // Typing jumps to the next row whose label starts with what was typed
    // within a second, as a select's list does; one key pressed again steps
    // through the rows that start with it.
    let typed = "";
    let typedAt = 0;
    const jump = (key: string) => {
      const now = Date.now();
      typed = (now - typedAt > 1000 ? "" : typed) + key.toLocaleLowerCase();
      typedAt = now;
      const all = rows();
      const find = (prefix: string, start: number) => {
        for (let step = 0; step < all.length; step++) {
          const index = (start + step) % all.length;
          if (rowItems.get(all[index])?.label.toLocaleLowerCase().startsWith(prefix)) return index;
        }
        return -1;
      };
      let index = find(typed, typed.length === 1 ? highlighted + 1 : Math.max(highlighted, 0));
      if (index < 0 && [...typed].every((char) => char === typed[0])) index = find(typed[0], highlighted + 1);
      if (index < 0) return;
      highlighted = index;
      highlight();
    };
    // A slider under the list is one more stop for ↑/↓, past either end of
    // the rows; there ←/→ move it, and ↑/↓ come back to the list.
    slider?.input.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      // A menu with no search box takes the list's keys itself, with the slider
      // in it: this press would walk on from the row it comes back to.
      event.stopPropagation();
      const count = rows().length;
      highlighted = count === 0 ? -1 : event.key === "ArrowDown" ? 0 : count - 1;
      keys.focus();
      highlight();
    });
    keys.addEventListener("keydown", (event) => {
      if (group && !event.isComposing && (event.key === "ArrowLeft" || event.key === "Escape")) {
        event.preventDefault();
        collapse();
        highlight();
        return;
      }
      if (group && !group.inside && event.key !== "Enter" && event.key !== "ArrowRight") collapse();
      // Taken here before the keybinding chain, where a dialog outranks a
      // menu: a menu opened inside a dialog would otherwise stay open over
      // it while the dialog closed.
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        close();
        return;
      }
      if (event.key === "Tab" && !typing) {
        close();
        return;
      }
      const choices = rows();
      const count = choices.length;
      const down = event.key === "ArrowDown";
      if (
        !group &&
        slider &&
        (down || event.key === "ArrowUp") &&
        (count === 0 || highlighted === (down ? count - 1 : 0))
      ) {
        event.preventDefault();
        highlighted = -1;
        highlight();
        slider.row.classList.add("highlighted");
        slider.input.focus();
        return;
      }
      if (count === 0) return;
      // A search box keeps Home, End and typed keys for its own text.
      const onList = !typing && event.target === keys && !event.isComposing;
      const current = choices[highlighted];
      const list = pickerGroups.get(current);
      if (list && (event.key === "ArrowRight" || event.key === "Enter") && !event.isComposing) {
        event.preventDefault();
        expand(current, list, true);
        return;
      }
      if (
        (event.key === "ArrowRight" || event.key === "ArrowLeft") &&
        (onList || (typing && !keys.value && !event.isComposing))
      ) {
        const pair = choices[highlighted]?.parentElement;
        const next = highlighted + (event.key === "ArrowRight" ? 1 : -1);
        if (!pair?.classList.contains("context-menu-pair") || choices[next]?.parentElement !== pair) return;
        event.preventDefault();
        highlighted = next;
        highlight();
      } else if (down || event.key === "ArrowUp") {
        event.preventDefault();
        const step = down ? 1 : count - 1;
        highlighted = (highlighted + step) % count;
        // Up and down walk rows. The action beside a row has its own stop to the right.
        if (choices[highlighted].classList.contains("context-menu-action")) highlighted = (highlighted + step) % count;
        highlight();
      } else if (onList && (event.key === "Home" || event.key === "End")) {
        event.preventDefault();
        highlighted = event.key === "Home" ? 0 : count - 1;
        highlight();
      } else if ((event.key === "Enter" || (event.key === " " && !typing)) && highlighted >= 0) {
        event.preventDefault();
        const row = choices[highlighted];
        const openAt = row && opensAt.get(row);
        const place = openAt && event.key === "Enter" ? openPlaceOf(event) : undefined;
        if (openAt && place) pick(() => openAt(place));
        else row?.click();
      } else if (onList && event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        jump(event.key);
      }
    });
    return (previous) => {
      collapse();
      const choices = rows();
      choices.forEach((row, index) => {
        if (row.classList.contains("menu-tracked")) return;
        row.classList.add("menu-tracked");
        const list = pickerGroups.get(row);
        row.addEventListener("mouseenter", () => {
          collapse();
          highlighted = index;
          highlight();
          if (list) expand(row, list, false);
        });
        if (!list) return;
        list.addEventListener("mouseleave", () => {
          if (group?.row !== row || !group.inside) return;
          leaveChoices();
          highlight();
        });
        row.addEventListener("mouseleave", () => {
          if (group?.row !== row) return;
          collapse();
          highlight();
        });
        row.addEventListener("click", (event) => {
          if (list.contains(event.target as Node)) return;
          keys.focus({ preventScroll: true });
          expand(row, list, true);
        });
        menuRows(list).forEach((choice, child) => {
          choice.classList.add("menu-tracked");
          choice.addEventListener("mouseenter", () => {
            if (!group) return;
            group.inside = true;
            highlighted = child;
            highlight();
          });
        });
      });
      // Late choices can arrive above the highlighted action. Enter must
      // still run that action, even if two choices have the same label.
      highlighted = previous?.run
        ? choices.findIndex((row) => {
            const item = rowItems.get(row);
            return item?.run === previous.run && item?.arg === previous.arg;
          })
        : -1;
      if (highlighted < 0 && !highlightFirst())
        highlighted = choices.findIndex((row) => row.getAttribute("aria-checked") === "true");
      if (highlighted < 0 && choices.length) highlighted = 0;
      highlight();
    };
  }

  // The search box replaces the tree with a flat, filtered list while it
  // has a query.
  function renderSearch(
    options: MenuOpenOptions,
    context: CommandContext,
    body: HTMLElement,
    into: HTMLElement,
    slider: RenderedSlider | undefined,
  ): HTMLInputElement | undefined {
    const search = options.search;
    if (!search) return undefined;
    const input = document.createElement("input");
    input.type = "text";
    input.className = "context-menu-search";
    input.placeholder = search.placeholder;
    const results = el("div", "context-menu-results");
    results.hidden = true;
    const rows = () => menuRows(results.hidden ? body : results);
    const track = navigate(input, rows, () => !results.hidden, slider);
    input.addEventListener("input", () => {
      const query = input.value.trim();
      results.replaceChildren();
      body.hidden = query !== "";
      results.hidden = query === "";
      if (query) {
        const matches = deps.menus.resolveItems(search.filter(query), context, options.arg);
        renderList(matches, results, context, options.empty ?? "No matches", options.picker);
      }
      track();
    });
    into.append(input, body, results);
    input.value = search.query ?? "";
    input.dispatchEvent(new Event("input"));
    return input;
  }

  // A search flyout's matches may run wider than its rows: it keeps the width
  // it opens at, and widens only into the room on its side.
  function keepSearchWidth(flyout: HTMLElement, width: number, room: number): void {
    flyout.style.minWidth = `${width}px`;
    flyout.style.maxWidth = `${Math.max(width, room)}px`;
  }

  function place(element: HTMLElement, options: MenuOpenOptions): void {
    let left: number;
    let top: number;
    // How far right a search's wider matches may grow it.
    let edge = window.innerWidth - VIEWPORT_MARGIN;
    if (options.at === "top") {
      left = (window.innerWidth - element.offsetWidth) / 2;
      top = topPlace();
    } else if (options.anchor && !options.at) {
      const rect = options.anchor.getBoundingClientRect();
      // A picker's list scrolls, so where neither side holds it whole it
      // takes the roomier one, shortened to fit, rather than covering the
      // anchor that names its value.
      if (options.picker) {
        if (!options.hugsRows) element.style.minWidth = `${Math.max(rect.width, element.offsetWidth)}px`;
        const room = Math.max(window.innerHeight - rect.bottom, rect.top) - 2 * VIEWPORT_MARGIN;
        if (element.offsetHeight > room) element.style.maxHeight = `${room}px`;
      }
      top = rect.bottom + VIEWPORT_MARGIN;
      // Above an anchor with no room below it, as every anchored popover
      // opens. A searchable one then keeps the size it opened at: filtering
      // shortens it from the bottom, which would lift it off the anchor.
      if (top + element.offsetHeight > window.innerHeight - VIEWPORT_MARGIN) {
        top = rect.top - VIEWPORT_MARGIN - element.offsetHeight;
        if (options.search) {
          element.style.minWidth = `${element.offsetWidth}px`;
          element.style.minHeight = `${element.offsetHeight}px`;
        }
      }
      left = options.align === "end" ? rect.right - element.offsetWidth : rect.left;
      // Under the anchor after all where there's no room on its left.
      const besideLeft = rect.left - VIEWPORT_MARGIN - element.offsetWidth;
      const level = () => {
        const firstRow = element.querySelector<HTMLElement>("button, .context-menu-item");
        return rect.top - (firstRow ? firstRow.getBoundingClientRect().top - element.getBoundingClientRect().top : 0);
      };
      if (options.beside && besideLeft >= VIEWPORT_MARGIN) {
        left = besideLeft;
        top = level();
      }
      // Under it too where what it keeps clear of has no room on either side.
      const clear = options.clearOf?.getBoundingClientRect();
      if (clear && clear.right + VIEWPORT_MARGIN + element.offsetWidth <= edge) {
        left = clear.right + VIEWPORT_MARGIN;
        top = level();
      } else if (clear && clear.left - 2 * VIEWPORT_MARGIN >= element.offsetWidth) {
        edge = clear.left - VIEWPORT_MARGIN;
        left = edge - element.offsetWidth;
        top = level();
        element.classList.add("opens-left");
      }
    } else {
      left = options.at?.x ?? 0;
      top = options.at?.y ?? 0;
    }
    // Kept on screen: a right-click near an edge would otherwise open the
    // menu half outside the viewport.
    left = Math.max(VIEWPORT_MARGIN, Math.min(left, window.innerWidth - element.offsetWidth - VIEWPORT_MARGIN));
    top = Math.max(VIEWPORT_MARGIN, Math.min(top, window.innerHeight - element.offsetHeight - VIEWPORT_MARGIN));
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;
    // A group's flat matches can be both wider and taller than its parent
    // list. Hold the aligned width and let results grow only into free space.
    if (options.picker && options.search && element.querySelector(".has-submenu[aria-checked]")) {
      element.style.width = `${element.offsetWidth}px`;
      element.style.setProperty(
        "--picker-room",
        element.style.minHeight || `${window.innerHeight - top - VIEWPORT_MARGIN}px`,
      );
    }
    if (element.classList.contains("has-search")) {
      keepSearchWidth(element, element.offsetWidth, edge - left);
    }
  }

  // A flyout is placed as it appears, from where its row is then, so a
  // flyout inside a flyout is measured at its real size: beside the row on
  // the side the row's own list opened to, else the other side, else the
  // roomier one, moved in over its parent. One taller than the window is
  // held to it and scrolls. Shown, it moves only with its row.
  function placeFlyout(row: HTMLElement, flyout: HTMLElement): void {
    const { style } = flyout;
    // Measured from the window's corner, where nothing squeezes it.
    Object.assign(style, { left: "0px", right: "auto", top: "0px", maxHeight: "" });
    const width = flyout.offsetWidth;
    const height = flyout.offsetHeight;
    const box = row.getBoundingClientRect();
    const room = { left: box.left - VIEWPORT_MARGIN, right: window.innerWidth - VIEWPORT_MARGIN - box.right };
    const list = row.parentElement?.closest(".has-submenu, .context-menu.opens-left");
    const leftward = list?.classList.contains("opens-left") ?? false;
    const fits = (left: boolean) => width <= (left ? room.left : room.right);
    const opensLeft = fits(leftward) ? leftward : fits(!leftward) ? !leftward : room.left > room.right;
    row.classList.toggle("opens-left", opensLeft);
    let widen: number;
    if (opensLeft) {
      // Held by its right edge, so a search's wider matches grow it away
      // from its parent.
      const edge = Math.min(window.innerWidth - VIEWPORT_MARGIN, Math.max(box.left, VIEWPORT_MARGIN + width));
      Object.assign(style, { left: "auto", right: `${window.innerWidth - edge}px` });
      widen = edge - VIEWPORT_MARGIN;
    } else {
      const left = Math.max(VIEWPORT_MARGIN, Math.min(box.right, window.innerWidth - VIEWPORT_MARGIN - width));
      style.left = `${left}px`;
      widen = window.innerWidth - VIEWPORT_MARGIN - left;
    }
    if (flyout.classList.contains("has-search")) {
      keepSearchWidth(flyout, Number.parseFloat(style.minWidth) || width, widen);
    }
    const tallest = window.innerHeight - 2 * VIEWPORT_MARGIN;
    if (height > tallest) style.maxHeight = `${tallest}px`;
    levelFlyout(row, flyout);
  }

  // Its first row level with the row it opens from, up by its own border
  // and padding, then kept inside the window.
  function levelFlyout(row: HTMLElement, flyout: HTMLElement): void {
    const inset = flyout.clientTop + (Number.parseFloat(getComputedStyle(flyout).paddingTop) || 0);
    const height = Math.min(flyout.offsetHeight, window.innerHeight - 2 * VIEWPORT_MARGIN);
    const top = Math.min(row.getBoundingClientRect().top - inset, window.innerHeight - VIEWPORT_MARGIN - height);
    flyout.style.top = `${Math.max(VIEWPORT_MARGIN, top)}px`;
  }

  const menu: ContextMenu = {
    open(options) {
      const previous =
        options.picker && options.anchor && options.anchor === open?.anchor
          ? menuRows(open.element).find((row) => row.classList.contains("highlighted"))
          : undefined;
      close();
      const opener = document.activeElement;
      const context = deps.context();
      const element = el("div", "context-menu");
      if (options.className) element.classList.add(...options.className.split(/\s+/).filter(Boolean));
      if (options.hugsRows) element.classList.add("hugs-rows");
      element.setAttribute("role", "menu");
      const [flyoutItem] = options.flyoutOf ? deps.menus.resolveItems([options.flyoutOf], context, options.arg) : [];
      const ariaLabel = options.ariaLabel ?? flyoutItem?.label;
      if (ariaLabel) element.setAttribute("aria-label", ariaLabel);
      const lead = [
        ...(options.items ? deps.menus.resolveItems(options.items, context, options.arg) : []),
        ...(options.menu ? deps.menus.resolve(options.menu, context, options.arg) : []),
      ];
      const after = options.itemsAfter ? deps.menus.resolveItems(options.itemsAfter, context, options.arg) : [];
      const items =
        after.length === 0
          ? lead
          : [...lead.filter((item) => !item.last), ...after, ...lead.filter((item) => item.last)];
      // Rows sit directly in the menu, and a picker's scroll it. Beside a
      // search box or a slider, which stay put, they scroll in a box of their
      // own, which a search also swaps for its results.
      const body = options.search || options.slider ? el("div", "context-menu-items") : element;
      if (body !== element) element.append(body);
      else if (options.picker) element.classList.add("scrolls");
      if (flyoutItem) renderFlyout(flyoutItem, element, context, options.picker);
      else renderList(items, body, context, options.empty ?? "Nothing to do here", options.picker);
      const slider = options.slider ? renderSlider(options.slider) : undefined;
      // A menu that is one search flyout types into the flyout's box at once.
      const search =
        renderSearch(options, context, body, element, slider) ??
        element.querySelector<HTMLInputElement>(":scope > .context-menu-search") ??
        undefined;
      const list = !search && options.picker && !options.onHover ? element : undefined;
      if (list) {
        list.tabIndex = -1;
        const rows = () => menuRows(body);
        const track = navigate(list, rows, () => options.highlightFirst ?? false, slider);
        track(previous ? rowItems.get(previous) : undefined);
      }
      if (slider) element.append(slider.footer);
      // Full screen shows the full-screen element alone, so a menu opened
      // there, a video player's, goes inside it: on the page it would open
      // unseen.
      (document.fullscreenElement ?? document.body).append(element);
      place(element, options);
      if (!options.onHover) (search ?? list)?.focus({ preventScroll: true });
      // Highlighted before the menu was on screen, where it couldn't scroll.
      element.querySelector<HTMLElement>(".highlighted")?.scrollIntoView?.({ block: "nearest" });

      const session = new DisposableStore();
      if (slider) session.add(slider.end);
      // Armed after this event turn, so the click that opened the menu
      // can't be the one that closes it. The anchor is exempt: its own
      // click handler toggles, and a pointerdown there closing the menu
      // first would make that click reopen it.
      const arm = window.setTimeout(() => {
        session.add(
          listen(
            document,
            "pointerdown",
            (event) => {
              const target = event.target as Node;
              if (element.contains(target) || options.anchor?.contains(target)) return;
              close();
            },
            true,
          ),
        );
      }, 0);
      session.add(() => window.clearTimeout(arm));
      session.add(listen(window, "resize", close));
      // A list scrolling under a shown flyout's row takes the flyout along:
      // fixed to the window, it would stay where it was put.
      session.add(
        listen(
          element,
          "scroll",
          (event) => {
            if (!(event.target instanceof HTMLElement)) return;
            for (const row of event.target.querySelectorAll<HTMLElement>(".has-submenu")) {
              const flyout = row.querySelector<HTMLElement>(":scope > .context-submenu");
              if (flyout && getComputedStyle(flyout).display !== "none") levelFlyout(row, flyout);
            }
          },
          true,
        ),
      );
      // Pointing at a row previews it, and any other row, or leaving the
      // menu, ends that. A flyout's search box or slider gives up its focus
      // to a row outside its flyout, which then closes as any flyout does.
      session.add(
        listen(element, "mouseover", (event) => {
          const row = (event.target as Element).closest<HTMLElement>("button, .context-menu-item");
          preview(row ? previews.get(row) : undefined);
          const focused = document.activeElement;
          const held = ".context-submenu > .context-menu-search, .context-menu-tiles-range-input";
          if (!(focused instanceof HTMLElement) || !focused.matches(held)) return;
          const owner = focused.closest(".has-submenu");
          if (owner && row && !owner.contains(row)) focused.blur();
        }),
      );
      session.add(listen(element, "mouseleave", () => preview(undefined)));
      // A tile applies at once and leaves the menu open, for a run of picks.
      // After one, the menu closes once the pointer has been out of it a
      // moment, a flyout counting as in it. Not while a button is held, so a
      // slider dragged past its panel's edge keeps it, nor while a search box
      // in it has focus.
      //
      // One a hover opened needs no pick, and its anchor counts as in it.
      let picked = false;
      let inside = options.onHover === true;
      let leaving: number | undefined;
      const stay = () => {
        window.clearTimeout(leaving);
        leaving = undefined;
      };
      const leave = () => {
        if (!(picked || options.onHover) || leaving !== undefined) return;
        leaving = window.setTimeout(() => {
          leaving = undefined;
          if (!element.querySelector(".context-menu-search:focus")) close();
        }, LEAVE_GRACE_MS);
      };
      session.add(stay);
      session.add(
        listen(element, "click", (event) => {
          if ((event.target as Element).closest(".context-menu-tile")) picked = true;
        }),
      );
      session.add(
        listen(element, "input", (event) => {
          if ((event.target as Element).matches(".context-menu-tiles-range-input")) picked = true;
        }),
      );
      for (const part of options.onHover && options.anchor ? [element, options.anchor] : [element]) {
        session.add(
          listen(part, "mouseenter", () => {
            inside = true;
            stay();
          }),
        );
        session.add(
          listen(part, "mouseleave", (event) => {
            inside = false;
            if ((event as MouseEvent).buttons === 0) leave();
          }),
        );
      }
      session.add(
        listen(window, "mouseup", () => {
          if (!inside) leave();
        }),
      );
      if (options.onHover) {
        // A press on a row would take the focus the menu left alone.
        session.add(listen(element, "mousedown", (event) => event.preventDefault()));
        // Escape closes it through its own command, and goes no further.
        session.add(
          listen(
            window,
            "keydown",
            (event) => {
              if ((event as KeyboardEvent).key !== "Escape") close();
            },
            true,
          ),
        );
      }
      // A key typed while a flyout's search box shows goes into it, ahead of
      // whatever else listens for keys: a player's shortcuts, a note's editor.
      // A field in the menu types its own.
      session.add(
        listen(
          window,
          "keydown",
          (sent) => {
            const event = sent as KeyboardEvent;
            if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
            if (event.key.length !== 1 || event.key === " ") return;
            if (event.target instanceof Node && element.contains(event.target)) return;
            const flyouts = [element, ...element.querySelectorAll<HTMLElement>(".context-submenu")];
            const shown = flyouts.find(
              (flyout) => flyout.classList.contains("has-search") && getComputedStyle(flyout).display !== "none",
            );
            const input = shown?.querySelector<HTMLInputElement>(":scope > .context-menu-search");
            if (!input) return;
            event.preventDefault();
            event.stopPropagation();
            input.focus({ preventScroll: true });
            input.value += event.key;
            input.dispatchEvent(new Event("input"));
          },
          true,
        ),
      );
      options.anchor?.setAttribute("aria-expanded", "true");
      const returnTo = options.at === undefined ? (options.anchor ?? opener) : opener;
      open = { element, anchor: options.anchor, at: options.at, returnTo, session, picked: options.picked };
    },
    close,
    isOpen: (anchor) => open !== undefined && (anchor === undefined || open.anchor === anchor),
    closeOver(host) {
      const from = open?.anchor ?? open?.returnTo;
      if (!from || !isInOrOver(host, from)) return false;
      close();
      return true;
    },
    pickedFrom: () => picking,
    dispose() {
      close();
      store.dispose();
    },
  };
  store.add(installCopyPath({ commands: deps.commands, systemPath: getSystemPath, spaceName: currentSpaceName }));
  // A right-click on a path chip opens the chip's menu, and one on text that
  // selects, which nothing nearer has taken, opens the text menu in the
  // browser's place. The chip's listener goes first, or a chip in a chat
  // note would open Copy and Select all.
  store.add(installPathChipMenu(menu));
  store.add(installTextMenu(menu));
  return menu;
}
