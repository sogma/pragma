// Menus as data: a menu is an id that modules contribute items to, and an
// item names a command — or, for an action local to the surface that opened
// it (a pane's own column, a flow node), carries the action itself.
//
// view/contextMenu.ts renders; this module only decides what a menu holds
// right now — each item's own `when`, then its command's — so visibility is
// expressed once, next to the action, never in DOM toggling.
import type { EntryIcon } from "../core/paths.ts";
import { type Disposable, toDisposable } from "../lib/disposable.ts";
import type { OpenPlace } from "../lib/openPlace.ts";
import type { CommandContext, CommandRegistry } from "./commands.ts";

export interface MenuItem {
  // Absent for a static row (a heading, a notice), a submenu's parent, or
  // an item that carries `run` instead.
  command?: string;
  // A local action, in place of a command.
  run?(context: CommandContext, arg: unknown): void | Promise<void>;
  // A row that opens a file: a click or Enter asking for a new tab or the
  // side (lib/openPlace.ts) runs this with where, in place of `run`.
  openAt?(place: OpenPlace): void;
  // The menu a right-click on this row opens in this one's place, at the
  // pointer: a file row's own ways to open its file.
  rightClickMenu?: { menu: string; arg?: unknown };
  // Another registered menu's rows in this item's place, resolved with its
  // argument: a surface showing a file lists the file's own menu, never a
  // copy of it that drifts.
  menu?: string;
  // With `menu`: false drops the rows' clicks and keys, for a menu opened
  // from a button, where none of them is done.
  hints?: boolean;
  // Defaults to the command's label.
  label?: string | ((context: CommandContext, arg: unknown) => string);
  // Passed to the command in place of the menu's own argument.
  arg?: unknown;
  when?(context: CommandContext, arg: unknown): boolean;
  // Consecutive items of different groups get a separator between them.
  group?: string;
  // Destructive actions always appear at the bottom of their menu.
  danger?: boolean;
  // Goes below added rows, such as a text menu's Copy, but above destructive actions.
  last?: boolean;
  // Renders as a checkbox item.
  checked?(context: CommandContext, arg: unknown): boolean;
  // In a picker's menu, a checkable row on or off by itself: a checkbox item
  // there too, where the picker's values are radio items.
  toggle?: boolean;
  // Shown but not pickable — for a choice the context rules out, where
  // hiding it would leave the user guessing why. Absent means pickable.
  disabled?(context: CommandContext, arg: unknown): boolean;
  // A flyout; shown only when at least one child resolves. Built per open
  // when what it holds depends on the argument.
  submenu?: MenuItem[] | ((context: CommandContext, arg: unknown) => MenuItem[]);
  // A flyout of tiles under headings, in place of `submenu`'s rows.
  tiles?: MenuTileSection[] | ((context: CommandContext, arg: unknown) => MenuTileSection[]);
  className?: string;
  // An icon slot before the label, styled through `className` and `data`.
  icon?: boolean;
  // The entry the icon slot draws, as every surface draws that entry.
  entryIcon?: EntryIcon;
  // The glyph the icon slot draws for a row that stands for no entry, a
  // token from styles/icons.css: `var(--icon-…)`.
  glyph?: string | ((context: CommandContext, arg: unknown) => string | undefined);
  // Trailing muted text: a value, a hint.
  detail?: string;
  // A separate button beside a choice. Using it leaves the choice alone.
  trailingAction?: { label: string; glyph: string; run(): void | Promise<void> };
  // A short category beside the name, kept visible when the name is clipped.
  pill?: string;
  // A second line under the label: what picking the row means.
  description?: string;
  // What picking the row means, or a heading's whole name, shown on hover
  // instead, for a list too long to give every row a second line.
  tooltip?: string;
  // The clicks and keys that do what the row does on the surface the menu
  // was opened from, as chords ("Mod+Alt+Click", "Mod+Enter") or words
  // ("Middle-click"), named in a hint beside the row. Per item, since the
  // same command's click or key differs by surface.
  clicks?: readonly string[] | ((context: CommandContext, arg: unknown) => readonly string[] | undefined);
  keys?: readonly string[] | ((context: CommandContext, arg: unknown) => readonly string[] | undefined);
  // A chord's label, trailing like `detail`, its arrow keys drawn as icons.
  shortcut?: string;
  // A sort's direction, drawn after the label.
  direction?: "ascending" | "descending";
  // data-* attributes on the row (`nodeType` becomes data-node-type).
  data?: Record<string, string>;
  style?: Record<string, string>;
  // A CSS font-family list the label alone is drawn in: a font's own row
  // in a font picker.
  font?: string;
  // A small dot after the label, this text its tooltip and part of the
  // row's name: what sets the row apart, a font picker's default, said
  // without a word in the row.
  mark?: string;
  // A spinner after the trailing value, this text its name: work under way
  // on what the row stands for.
  busy?: string;
  // A search box atop this item's flyout. Typing swaps its rows for the
  // matches, which the arrow keys walk and Enter picks; the flyout stays
  // open while the box has focus, and a key typed while it shows goes there.
  search?: MenuSearch | ((context: CommandContext, arg: unknown) => MenuSearch);
  // Shown while the row is pointed at or reached by the arrow keys, and
  // ended as they move on or the menu closes: a look tried on the picture
  // before it is picked.
  preview?: MenuPreview;
}

export interface MenuPreview {
  show(): void;
  end(): void;
}

export type MenuContribution = MenuItem[] | ((context: CommandContext, arg: unknown) => MenuItem[]);

export interface ResolvedMenuItem {
  label: string;
  command?: string;
  run?(context: CommandContext, arg: unknown): void | Promise<void>;
  openAt?(place: OpenPlace): void;
  rightClickMenu?: { menu: string; arg?: unknown };
  arg: unknown;
  group?: string;
  danger: boolean;
  last?: boolean;
  checked?: boolean;
  toggle?: boolean;
  disabled?: boolean;
  className?: string;
  icon: boolean;
  entryIcon?: EntryIcon;
  glyph?: string;
  detail?: string;
  trailingAction?: MenuItem["trailingAction"];
  pill?: string;
  description?: string;
  tooltip?: string;
  clicks?: readonly string[];
  keys?: readonly string[];
  shortcut?: string;
  direction?: "ascending" | "descending";
  data?: Record<string, string>;
  style?: Record<string, string>;
  font?: string;
  mark?: string;
  busy?: string;
  submenu?: ResolvedMenuItem[];
  tiles?: MenuTileSection[];
  search?: MenuSearch;
  preview?: MenuPreview;
}

// Choices made at once, as a viewer's guides are picked: a tile applies on
// click and leaves the menu open, as the slider does, and every tile in the
// flyout redraws whether it is on, since one pick can turn another off.
export interface MenuTileSection {
  label: string;
  tiles: MenuTile[];
  // Under the tiles, applied as it moves.
  range?: MenuRange;
}

// A number set along a slider, its value after the label.
export interface MenuRange {
  label: string;
  min: number;
  max: number;
  step: number;
  tooltip?: string;
  value(): number;
  // The value as the label shows it.
  format(value: number): string;
  change(value: number): void;
}

export interface MenuTile {
  label: string;
  // The icon's glyph, a token from styles/icons.css: `var(--icon-…)`.
  glyph: string;
  // One of its section's choices, or on and off by itself.
  radio?: boolean;
  tooltip?: string;
  checked(): boolean;
  pick(): void;
}

export interface ResolveOptions {
  // An item whose command doesn't apply right now stays, disabled, instead
  // of leaving the menu: the desktop menu bar keeps every item in its place.
  // A command nothing registered still leaves.
  keepInapplicable?: boolean;
}

export interface MenuRegistry {
  register(menuId: string, contribution: MenuContribution): Disposable;
  // What `menuId` shows for this context and argument, contributions in
  // registration order.
  resolve(menuId: string, context: CommandContext, arg?: unknown): ResolvedMenuItem[];
  // The same resolution over items handed in directly.
  resolveItems(items: MenuItem[], context: CommandContext, arg?: unknown, options?: ResolveOptions): ResolvedMenuItem[];
  // Every command `menuId` names, whether or not it applies now, labelled
  // as the menu labels it; a command named twice keeps its first label. An
  // item carrying its own `arg` is left out: a key press has none to pass.
  commandsIn(menuId: string, context: CommandContext): { command: string; label: string }[];
}

// A search box atop a menu: typing replaces the items with `filter`'s
// matches, a flat list the arrow keys walk and Enter picks.
export interface MenuSearch {
  placeholder: string;
  filter(query: string): MenuItem[];
  // Typed into the box as the menu opens.
  query?: string;
}

export interface MenuOpenOptions {
  // Inline items precede the registered menu. Extra rows go after both,
  // before any rows marked `last` and the destructive actions.
  menu?: string;
  items?: MenuItem[];
  itemsAfter?: MenuItem[];
  // One item's flyout drawn as the whole menu, named by the item: what a
  // right-click on the control the item stands for opens.
  flyoutOf?: MenuItem;
  arg?: unknown;
  // Either a point (a right-click's client coordinates), or "top" —
  // centred near the top of the window, for a menu no click placed…
  at?: { x: number; y: number } | "top";
  // …or an element to open under, its left or right edge aligned. Given a
  // point too, the menu opens at the point, and the anchor still stands for
  // it: marked open, a press on it closing the menu…
  anchor?: HTMLElement;
  align?: "start" | "end";
  // …or left of, its first row level with the anchor: a column's menu,
  // which under the anchor would cover the buttons below it.
  beside?: boolean;
  // …or level with it beside this element, right of it first, for a menu whose
  // rows preview on a picture there that it would cover under the anchor.
  clearOf?: HTMLElement;
  ariaLabel?: string;
  // Shown when nothing resolves.
  empty?: string;
  search?: MenuSearch;
  // Pinned under the list, outside its scroll, and kept while a search
  // filters the list.
  slider?: MenuSlider;
  // Added to the menu element, for a surface that sizes itself.
  className?: string;
  // Heard once a picked row has run. A pick leaves the popover a menu was
  // opened from open (lib/flyout.ts), so one whose rows open files closes
  // itself here.
  picked?(): void;
  // A picker's menu, of the values its anchor names: at least as wide as
  // the anchor, as a select's list is, and holding focus itself when it has
  // no search box, so its rows answer the arrow keys, Enter and Escape.
  picker?: boolean;
  // With `picker`: no wider than its rows, under an anchor much wider than
  // the values it names.
  hugsRows?: boolean;
  // Start above the checked value when a picker leads with actions.
  highlightFirst?: boolean;
  // Opened by pointing at its anchor, not by a press. Focus stays where it
  // is, so keys still reach what the user is working in, and the menu closes
  // at a key, or once the pointer has been off both a moment.
  onHover?: boolean;
}

// A labelled slider over a few named stops, the current stop's name after
// the label. Moving it applies at once and leaves the menu open, where a
// picked row closes it.
export interface MenuSlider {
  label: string;
  stops: MenuSliderStop[];
  value: string;
  change(value: string): void;
  // Shows each stop the knob passes, so that `change` hears only where it is
  // let go: for one whose every change is an undo step.
  preview?: { show(value: string): void; end(): void };
}

export interface MenuSliderStop {
  value: string;
  label: string;
  // Drawn as a ring, not a dot: the stop that leaves the choice elsewhere.
  ring?: boolean;
}

// The menu the command palette lists, and Settings → Shortcuts with it. A
// command contributes here the way it does to a context menu, but runs with
// no argument, so it acts on the focused tab rather than a clicked row. A
// label here is a fixed name: the Shortcuts page lists it with nothing open.
export const COMMAND_PALETTE = "commandPalette";

/** Where a menu stood, for an action of its that opens a popover in its
 * place: its top-left corner, or "top" for one opened there; the anchor it
 * hung under if it did; and what focus went back to as it closed. */
export interface MenuPlace {
  at: { x: number; y: number } | "top";
  under?: HTMLElement;
  returnTo?: HTMLElement;
}

// The one component that draws menus (view/contextMenu.ts), as its users
// see it: a pane or a Flow's graph opens a menu here and never builds one.
export interface ContextMenuService {
  open(options: MenuOpenOptions): void;
  close(): void;
  // Whether a menu is open — for `anchor`, the one opened under it, so a
  // click on the anchor can toggle.
  isOpen(anchor?: HTMLElement): boolean;
}

// For a dialog, which takes Escape ahead of every menu.
export interface MenusOver {
  // Closes the menu open over `host`, one opened from inside it or from a
  // popover of its own, and says whether there was one.
  closeOver(host: Element): boolean;
}

// For an action that opens its popover where its menu stood.
export interface MenuPicks {
  // Where the menu whose picked row is running stood. Read it as the row's
  // action starts: it is undefined outside a pick, and once the action awaits.
  pickedFrom(): MenuPlace | undefined;
}

function withoutHints(item: ResolvedMenuItem): ResolvedMenuItem {
  return { ...item, clicks: undefined, keys: undefined, submenu: item.submenu?.map(withoutHints) };
}

export function createMenus(commands: CommandRegistry): MenuRegistry {
  const contributions = new Map<string, MenuContribution[]>();

  function resolveItems(
    items: MenuItem[],
    context: CommandContext,
    menuArg: unknown,
    options: ResolveOptions = {},
  ): ResolvedMenuItem[] {
    const resolved: ResolvedMenuItem[] = [];
    for (const item of items) {
      const arg = item.arg !== undefined ? item.arg : menuArg;
      if (item.when && !item.when(context, arg)) continue;
      if (item.menu !== undefined) {
        const rows = resolve(item.menu, context, arg);
        resolved.push(...(item.hints === false ? rows.map(withoutHints) : rows));
        continue;
      }
      const command = item.command !== undefined ? commands.get(item.command) : undefined;
      const inapplicable = item.command !== undefined && !commands.isEnabled(item.command, context, arg);
      if (inapplicable && !(options.keepInapplicable && command)) continue;
      const children = typeof item.submenu === "function" ? item.submenu(context, arg) : item.submenu;
      const submenu = children ? resolveItems(children, context, menuArg, options) : undefined;
      if (submenu && submenu.length === 0) continue;
      const tiles = typeof item.tiles === "function" ? item.tiles(context, arg) : item.tiles;
      if (tiles && tiles.length === 0) continue;
      const glyph = typeof item.glyph === "function" ? item.glyph(context, arg) : item.glyph;
      const label =
        typeof item.label === "function"
          ? item.label(context, arg)
          : (item.label ?? command?.menuLabel?.(context, arg) ?? command?.label ?? "");
      resolved.push({
        label,
        command: item.command,
        run: item.run,
        openAt: item.openAt,
        rightClickMenu: item.rightClickMenu,
        arg,
        group: item.group,
        danger: item.danger ?? false,
        last: item.last,
        checked: item.checked ? item.checked(context, arg) : undefined,
        toggle: item.toggle,
        disabled: inapplicable || (item.disabled ? item.disabled(context, arg) : undefined),
        className: item.className,
        icon: item.icon ?? (item.entryIcon !== undefined || glyph !== undefined),
        entryIcon: item.entryIcon,
        glyph,
        detail: item.detail,
        trailingAction: item.trailingAction,
        pill: item.pill,
        description: item.description,
        tooltip: item.tooltip,
        clicks: typeof item.clicks === "function" ? item.clicks(context, arg) : item.clicks,
        keys: typeof item.keys === "function" ? item.keys(context, arg) : item.keys,
        shortcut: item.shortcut,
        direction: item.direction,
        data: item.data,
        style: item.style,
        font: item.font,
        mark: item.mark,
        busy: item.busy,
        submenu,
        tiles,
        search: typeof item.search === "function" ? item.search(context, arg) : item.search,
        preview: item.preview,
      });
    }
    return resolved;
  }

  function resolve(menuId: string, context: CommandContext, arg?: unknown): ResolvedMenuItem[] {
    const resolved: ResolvedMenuItem[] = [];
    for (const contribution of contributions.get(menuId) ?? []) {
      const items = typeof contribution === "function" ? contribution(context, arg) : contribution;
      resolved.push(...resolveItems(items, context, arg));
    }
    return resolved;
  }

  return {
    register(menuId, contribution) {
      const list = contributions.get(menuId) ?? [];
      list.push(contribution);
      contributions.set(menuId, list);
      return toDisposable(() => {
        const index = list.indexOf(contribution);
        if (index >= 0) list.splice(index, 1);
      });
    },
    resolve,
    resolveItems,
    commandsIn(menuId, context) {
      const labels = new Map<string, string>();
      for (const contribution of contributions.get(menuId) ?? []) {
        const items = typeof contribution === "function" ? contribution(context, undefined) : contribution;
        for (const item of items) {
          const command = item.command !== undefined ? commands.get(item.command) : undefined;
          if (!command || item.arg !== undefined || labels.has(command.id)) continue;
          const label = typeof item.label === "function" ? item.label(context, undefined) : item.label;
          labels.set(command.id, label ?? command.label);
        }
      }
      return [...labels].map(([command, label]) => ({ command, label }));
    },
  };
}
