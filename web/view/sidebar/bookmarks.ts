// The Bookmarks view: the entries the space keeps in `.pragma/bookmarks.json`,
// in its order, under the groups that hold them, drawn as the tree draws its
// rows. A file opens on a click, a folder comes up opened in the tree that
// lists it, and a bookmark whose entry is gone shows as missing until removed.
// Which groups are folded is this install's, not the space's.
//
// Its commands are every menu's Bookmark and Edit bookmark: the tree's, a
// library's, a tab's and the palette's name them, so each reads its target
// from the argument that menu hands over. With groups in the list, Bookmark
// asks which one first, as does a drop on its rail button. Edit bookmark
// brings the row up here, where a bookmark is renamed, moved and removed.
import type {
  SpaceBookmark,
  SpaceBookmarkChangeRequestBody,
  SpaceBookmarkGroup,
  SpaceBookmarkItem,
  SpaceTreeNode,
} from "../../../src/protocol/api.ts";
import {
  type BookmarkItem,
  type BookmarkPlace,
  bookmarkName,
  sameBookmark,
  sameGroupName,
} from "../../../src/protocol/bookmarks.ts";
import { entryNameKey } from "../../../src/protocol/entryName.ts";
import { basenameOf, dirnameOf, isLibraryRoot, parseRootedPath } from "../../../src/protocol/rootedPath.ts";
import { carriesEntries, displayName, fileTypeLabel, noteDragInFlight, writeEntryDrag } from "../../core/paths.ts";
import { entryIconAt, fileTypeAt } from "../../core/spaceTree.ts";
import { countText, el, renderTreeIcon } from "../../lib/dom.ts";
import { DROP_ZONE_CLASSES, type DropZone, dropZoneClass, dropZoneFor } from "../../lib/dropZone.ts";
import { flash } from "../../lib/flash.ts";
import { attachEditInputHandlers } from "../../lib/inlineEdit.ts";
import {
  listenForOpens,
  NEW_TAB_CLICKS,
  NEW_TAB_KEYS,
  type OpenPlace,
  openPlaceOf,
  SIDE_CLICKS,
  SIDE_KEYS,
} from "../../lib/openPlace.ts";
import {
  type BookmarkFolds,
  type Bookmarks,
  bookmarkFolds,
  bookmarksIn,
  bookmarkTargetOf,
  bookmarks as spaceBookmarks,
} from "../../services/bookmarks.ts";
import type { CommandContext, CommandRegistry } from "../../services/commands.ts";
import type { DialogService } from "../../services/dialog.ts";
import { COMMAND_PALETTE, type ContextMenuService, type MenuPicks, type MenuRegistry } from "../../services/menus.ts";
import * as settings from "../../services/settings.ts";
import type { SidebarView } from "../../services/sidebarViews.ts";
import type { Tabs } from "../../services/tabs.ts";
import { openTreePicker, type TreePickerSpec } from "../../services/treePicker.ts";
import type { ActiveRowMarker } from "../treeRows.ts";

const ICON = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
  <path d="M19 21 12 17 5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2Z" />
</svg>`;

export interface BookmarksViewDeps {
  commands: CommandRegistry;
  menus: MenuRegistry;
  // Bookmark… opens its group picker where the menu it was picked from stood.
  contextMenu: ContextMenuService & MenuPicks;
  // Asks before a group goes with what it holds.
  dialog(): Pick<DialogService, "confirm">;
  // The open file's highlight, which a bookmark row carries as a tree row does.
  active: Pick<ActiveRowMarker, "subscribe">;
  // A file's row opens its file; a folder's opens only in a new tab or to
  // the side, as a gallery.
  tabs(): Pick<Tabs, "openEntry" | "openFolder">;
  // Brings a folder into view, open, wherever it is listed.
  revealFolder(path: string): void;
  // Brings this view up in the sidebar.
  show(): void;
  // What an Alt+click's Zoom in runs against, as a menu's commands do.
  context(): CommandContext;
  // The entries a drop on the rail button carries.
  draggedEntries(event: DragEvent): readonly Pick<SpaceTreeNode, "path">[] | undefined;
  // The app's own list, folds and setting for names, unless a test hands in others.
  bookmarks?: Bookmarks;
  folds?: BookmarkFolds;
  showExtensions?(): boolean;
}

// What marks a row's drag as one this list reorders. A bookmark's entry
// rides beside it, as on the tree row's drag, so a note, a Flow or a field
// takes the bookmark as that file; a group or a missing one carries the
// mark alone.
const BOOKMARK_DRAG_TYPE = "application/x-pragma-bookmark";

const BOOKMARK_MENU = "bookmark";
const GROUP_MENU = "bookmark-group";
const NEW_GROUP_NAME = "New group";

// Glyphs more than one of the view's menu rows wear. New Group's is the
// title bar button's, so the command looks the same in both places.
const NEW_GROUP = "var(--icon-bookmark-plus)";
const RENAME = "var(--icon-text-cursor)";
const TAB = "var(--icon-panel-top)";
const SIDE = "var(--icon-columns)";

// A group picker row's path is its names written as JSON, which no two
// groups share; the top level's is the empty list's.
const TOP_ROW = JSON.stringify([]);

const sameNames = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((name, index) => sameGroupName(name, b[index]));

const isWithin = (names: readonly string[], group: readonly string[]) =>
  group.length <= names.length && sameNames(names.slice(0, group.length), group);

const refOf = (item: SpaceBookmarkItem): BookmarkPlace["before"] =>
  "group" in item ? { group: item.group } : { path: item.path };

interface Spot {
  parent: string[];
  list: readonly SpaceBookmarkItem[];
  index: number;
}

const isItem = (held: SpaceBookmarkItem, item: BookmarkItem, parent: string[]) =>
  "path" in item
    ? "path" in held && sameBookmark(held.path, item.path)
    : "group" in held && sameNames([...parent, held.group], item.group);

// Where an item sits: the group holding it by names, that group's list and
// its place in it.
function locate(items: readonly SpaceBookmarkItem[], item: BookmarkItem, parent: string[] = []): Spot | undefined {
  for (const [index, held] of items.entries()) {
    if (isItem(held, item, parent)) return { parent, list: items, index };
    if ("group" in held) {
      const found = locate(held.bookmarks, item, [...parent, held.group]);
      if (found) return found;
    }
  }
  return undefined;
}

const groupAt = (items: readonly SpaceBookmarkItem[], names: readonly string[]): SpaceBookmarkGroup | undefined => {
  const spot = locate(items, { group: [...names] });
  return spot && (spot.list[spot.index] as SpaceBookmarkGroup);
};

/** Where `dragged` lands dropped on `target` in `zone`, or at the end of the
 * top level with no target: undefined when it would stay where it is, or
 * would go into itself. */
export function dropPlace(
  items: readonly SpaceBookmarkItem[],
  dragged: BookmarkItem,
  target: BookmarkItem | undefined,
  zone: DropZone,
): BookmarkPlace | undefined {
  const from = locate(items, dragged);
  if (!from) return undefined;
  let group: string[] = [];
  let list = items;
  let index = items.length;
  if (target) {
    const at = locate(items, target);
    if (!at) return undefined;
    const held = at.list[at.index];
    if (zone === "into" && "group" in held) {
      group = [...at.parent, held.group];
      list = held.bookmarks;
      index = list.length;
    } else {
      group = at.parent;
      list = at.list;
      index = at.index + (zone === "after" ? 1 : 0);
    }
  }
  if ("group" in dragged && isWithin(group, dragged.group)) return undefined;
  if (list === from.list && (index === from.index || index === from.index + 1)) return undefined;
  const before = list[index];
  return before === undefined ? { group } : { group, before: refOf(before) };
}

// The folder a bookmark's entry sits in, by name, to tell two bookmarks of
// one name apart: "" at the space's top level, a library's id at its own.
function folderName(path: string): string {
  const { root, path: within } = parseRootedPath(path);
  const parent = dirnameOf(within);
  if (parent) return basenameOf(parent);
  return isLibraryRoot(root) ? root.library : "";
}

// What a group's menu is handed, and reads back.
const groupArg = (names: readonly string[]) => ({ bookmarkGroup: names });
const namesOf = (arg: unknown): string[] | undefined =>
  typeof arg === "object" && arg !== null && "bookmarkGroup" in arg ? (arg.bookmarkGroup as string[]) : undefined;

type Line =
  | { kind: "bookmark"; bookmark: SpaceBookmark; depth: number }
  | { kind: "group"; group: SpaceBookmarkGroup; names: string[]; depth: number }
  | { kind: "new-group"; parent: string[]; depth: number };

// A name being typed: a new group's in the group named (none for the top
// level), a group's new name, or a bookmark's label.
type Naming = { parent: string[] } | { group: string[] } | { bookmark: string };

export function createBookmarksView(deps: BookmarksViewDeps): SidebarView {
  const bookmarks = deps.bookmarks ?? spaceBookmarks;
  const folds = deps.folds ?? bookmarkFolds;
  const showExtensions = deps.showExtensions ?? (() => settings.showExtensions.get());
  const panel = el("section", "sidebar-panel file-tree");
  panel.hidden = true;
  const titleRow = el("div", "sidebar-title-row");
  const newGroup = el("button", "icon-button sidebar-title-action bookmarks-new-group");
  newGroup.type = "button";
  newGroup.setAttribute("aria-label", "New group");
  newGroup.append(el("span", "sidebar-title-action-icon"));
  newGroup.addEventListener("click", () => startNaming({ parent: [] }));
  titleRow.append(el("h2", "sidebar-title", "Bookmarks"), newGroup);
  const message = el("p", "sidebar-panel-empty");
  message.hidden = true;
  const list = el("ul", "bookmarks-list scroll-end-fade");
  // Its rows' hints wait their delay, as the tree's do.
  list.dataset.tooltipWait = "";
  list.hidden = true;
  panel.append(titleRow, message, list);

  let activePath: string | undefined;
  deps.active.subscribe((path) => {
    activePath = path;
  });

  // Groups start open, so nothing draws until this install's folds are in.
  let foldsIn = false;
  void folds.load().then(() => {
    foldsIn = true;
    render();
  });

  // A row redrawn mid-drag would leave the browser carrying a detached one,
  // whose dragend never reaches the document; a name field redrawn would
  // blur, which commits it. So a redraw waits for the drop or the name.
  let dragged: BookmarkItem | undefined;
  let naming: Naming | undefined;
  let redrawWaiting = false;
  const ourDrag = (event: DragEvent) =>
    dragged !== undefined && [...(event.dataTransfer?.types ?? [])].includes(BOOKMARK_DRAG_TYPE);
  const endDrag = () => {
    if (dragged !== undefined) noteDragInFlight(undefined);
    dragged = undefined;
    for (const marked of list.querySelectorAll(".node-label")) marked.classList.remove(...DROP_ZONE_CLASSES);
    if (redrawWaiting) render();
  };
  document.addEventListener("dragend", endDrag);

  // True once the server took the change.
  async function apply(change: SpaceBookmarkChangeRequestBody): Promise<boolean> {
    try {
      await bookmarks.change(change);
      return true;
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Changing the bookmarks failed");
      return false;
    }
  }

  // Nothing shows until the list's first answer: neither an empty list nor a
  // message that may turn out to be wrong.
  function render(): void {
    if (!bookmarks.loaded() || !foldsIn) return;
    if (dragged !== undefined || naming !== undefined) {
      redrawWaiting = true;
      return;
    }
    draw();
  }

  function draw(): void {
    redrawWaiting = false;
    // A file that doesn't read holds nothing and takes no changes, so the
    // view says why instead of listing any.
    const problem = bookmarks.problem();
    const listed = bookmarks.list();
    newGroup.hidden = problem !== undefined;
    const empty = listed.length === 0 && !(naming && "parent" in naming);
    const text = problem ?? (empty ? "No bookmarks in this space yet." : undefined);
    message.textContent = text ?? "";
    message.hidden = text === undefined;
    list.hidden = text !== undefined;
    const names = bookmarksIn(listed).map((bookmark) => nameOf(bookmark));
    const shared = (name: string) => names.filter((other) => entryNameKey(other) === entryNameKey(name)).length > 1;
    list.replaceChildren(
      ...linesOf(listed, [], 0).map((line) => {
        if (line.kind === "group") return groupRow(line.group, line.names, line.depth);
        if (line.kind === "new-group") return newGroupRow(line.parent, line.depth);
        const name = nameOf(line.bookmark);
        return row(line.bookmark, name, shared(name), line.depth);
      }),
    );
  }

  // The rows in order: a folded group's items left out, and the new group's
  // field last in the group it goes in.
  function linesOf(items: readonly SpaceBookmarkItem[], parent: string[], depth: number): Line[] {
    const lines = items.flatMap((item): Line[] => {
      if (!("group" in item)) return [{ kind: "bookmark", bookmark: item, depth }];
      const names = [...parent, item.group];
      const own: Line = { kind: "group", group: item, names, depth };
      return folds.isFolded(names) ? [own] : [own, ...linesOf(item.bookmarks, names, depth + 1)];
    });
    if (naming && "parent" in naming && sameNames(naming.parent, parent)) {
      lines.push({ kind: "new-group", parent, depth });
    }
    return lines;
  }

  function nameOf(bookmark: SpaceBookmark): string {
    return bookmark.label ?? entryName(bookmark);
  }

  function entryName(bookmark: SpaceBookmark): string {
    return displayName({ name: basenameOf(bookmark.path), type: bookmark.type ?? "file" }, showExtensions());
  }

  // A row's item and label, its depth's guides drawn as the tree's are.
  function rowParts(classes: string, depth: number): { item: HTMLLIElement; label: HTMLSpanElement } {
    const item = el("li", `tree-row ${classes}`);
    const label = el("span", "node-label");
    label.style.setProperty("--depth", String(depth));
    item.append(label);
    if (depth > 0) {
      const guides = el("span", "tree-guides");
      for (let level = 0; level < depth; level++) guides.append(el("span"));
      item.append(guides);
    }
    return { item, label };
  }

  function openMenu(event: MouseEvent, label: HTMLElement, menu: string, arg: unknown, ariaLabel: string): void {
    event.preventDefault();
    event.stopPropagation();
    // A menu key's event has no pointer to open at, so it opens on the row.
    const at = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : undefined;
    deps.contextMenu.open({ menu, arg, ...(at ? { at } : { anchor: label }), ariaLabel });
  }

  function row(bookmark: SpaceBookmark, name: string, showFolder: boolean, depth: number): HTMLLIElement {
    const missing = bookmark.type === undefined;
    const { item, label } = rowParts("file bookmark-row", depth);
    item.classList.toggle("missing", missing);
    label.dataset.path = bookmark.path;
    label.dataset.tooltip = missing ? `Not found: ${bookmark.path}` : bookmark.path;
    label.classList.toggle("active", bookmark.path === activePath);
    label.tabIndex = 0;
    const type = bookmark.type ?? "file";
    label.append(
      renderTreeIcon(
        entryIconAt(bookmark.path, type),
        type === "directory" ? "Folder" : fileTypeLabel(fileTypeAt(bookmark.path)),
      ),
    );
    if (naming && "bookmark" in naming && sameBookmark(naming.bookmark, bookmark.path)) {
      // An emptied field takes the label off, its hint the name that comes back.
      nameField(
        label,
        name,
        "Bookmark name",
        (typed) => {
          if (typed !== name) void relabel(bookmark, typed);
        },
        {
          hint: entryName(bookmark),
          submit: () => {
            if (bookmark.label !== undefined) void apply({ relabel: bookmark.path });
          },
        },
      );
      return item;
    }
    label.append(el("span", "node-name", name));
    const folder = showFolder ? folderName(bookmark.path) : "";
    if (folder) label.append(el("span", "bookmark-folder", folder));
    // Alt+click zooms the Space tree into a folder, as on the tree's row. A
    // folder it can't zoom, such as a library's, takes a plain click's reveal.
    listenForOpens(
      label,
      () => label,
      (_, place, event) => {
        const zoom = { folder: bookmark.path };
        const zooms = event.altKey && !place && !event.shiftKey && bookmark.type === "directory";
        if (zooms && deps.commands.isEnabled("tree.zoomIn", deps.context(), zoom)) {
          void deps.commands.run("tree.zoomIn", deps.context(), zoom);
        } else activate(bookmark, label, place);
      },
    );
    label.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      activate(bookmark, label, openPlaceOf(event));
    });
    label.addEventListener("contextmenu", (event) =>
      openMenu(event, label, BOOKMARK_MENU, rowTarget(bookmark), "Bookmark actions"),
    );
    wireDrag(label, { path: bookmark.path }, (event) => dropZoneFor(event, label, false));
    return item;
  }

  // A group's row: its chevron and name, no icon, so it reads as a heading
  // over its bookmarks rather than as a folder in the space.
  function groupRow(group: SpaceBookmarkGroup, names: string[], depth: number): HTMLLIElement {
    const folded = folds.isFolded(names);
    const { item, label } = rowParts("directory bookmark-group", depth);
    item.classList.toggle("collapsed", folded);
    label.tabIndex = 0;
    if (naming && "group" in naming && sameNames(naming.group, names)) {
      nameField(label, group.group, "Group name", (name) => {
        if (name !== group.group) void rename(names, name);
      });
      return item;
    }
    label.dataset.tooltip = countText(bookmarksIn(group.bookmarks).length, "bookmark");
    label.append(el("span", "node-name", group.group));
    const toggle = () => {
      folds.setFolded(names, !folded);
      render();
    };
    label.addEventListener("click", toggle);
    label.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      toggle();
    });
    label.addEventListener("contextmenu", (event) =>
      openMenu(event, label, GROUP_MENU, groupArg(names), "Bookmark group actions"),
    );
    // An open group with items under it takes a drop on its lower edge as
    // one into it: the line there would sit over its first item.
    wireDrag(label, { group: names }, (event) => {
      const zone = dropZoneFor(event, label, true);
      return zone === "after" && !folded && group.bookmarks.length > 0 ? "into" : zone;
    });
    return item;
  }

  function newGroupRow(parent: string[], depth: number): HTMLLIElement {
    const { item, label } = rowParts("directory bookmark-group", depth);
    const siblings = (parent.length === 0 ? bookmarks.list() : groupAt(bookmarks.list(), parent)?.bookmarks) ?? [];
    let name = NEW_GROUP_NAME;
    for (let count = 2; siblings.some((held) => "group" in held && sameGroupName(held.group, name)); count++) {
      name = `${NEW_GROUP_NAME} ${count}`;
    }
    nameField(label, name, "Group name", (typed) => void apply({ addGroup: typed, parent }));
    return item;
  }

  // The field a group's name or a bookmark's label is typed in, its text
  // selected so typing replaces it. A name that shows nothing writes nothing,
  // unless `emptied` says what an empty field means.
  function nameField(
    label: HTMLElement,
    initial: string,
    what: string,
    submit: (name: string) => void,
    emptied?: { hint: string; submit(): void },
  ): void {
    label.classList.add("editing");
    const input = el("input", "form-input");
    input.type = "text";
    input.value = initial;
    input.placeholder = emptied?.hint ?? what;
    input.setAttribute("aria-label", what);
    input.spellcheck = false;
    label.append(input);
    const settle = (name?: string) => {
      naming = undefined;
      draw();
      if (name !== undefined) submit(name);
    };
    attachEditInputHandlers(
      input,
      (value) => {
        if (emptied && value.trim() === "") {
          settle();
          emptied.submit();
        } else settle(bookmarkName(value));
      },
      () => settle(),
    );
  }

  function startNaming(next: Naming): void {
    if (bookmarks.problem() !== undefined || !bookmarks.loaded() || !foldsIn) return;
    naming = next;
    if ("parent" in next && next.parent.length > 0) reveal(next.parent);
    draw();
    const input = list.querySelector<HTMLInputElement>(".editing input");
    input?.focus();
    input?.select();
  }

  // Opens a group and every group around it.
  function reveal(names: readonly string[]): void {
    for (let length = 1; length <= names.length; length++) folds.setFolded(names.slice(0, length), false);
  }

  // Bookmarks each path not bookmarked yet, last in `group`, and opens the
  // groups around it to show where it went. True once one went in.
  async function addAll(paths: readonly string[], group: string[]): Promise<boolean> {
    let took = false;
    for (const path of paths) {
      if (bookmarks.has(path)) continue;
      if (!(await apply(group.length > 0 ? { add: path, to: { group } } : { add: path }))) break;
      took = true;
    }
    if (took) {
      reveal(group);
      render();
    }
    return took;
  }

  const hasGroups = () => bookmarks.list().some((item) => "group" in item);

  // The tree picker drawn for groups: the top level as one row over them.
  function groupTree(): SpaceTreeNode {
    const rows = (items: readonly SpaceBookmarkItem[], parent: string[]): SpaceTreeNode[] =>
      items.flatMap((item) => {
        if (!("group" in item)) return [];
        const names = [...parent, item.group];
        const children = rows(item.bookmarks, names);
        return [{ name: item.group, path: JSON.stringify(names), type: "directory", children }];
      });
    return { name: "Bookmarks", path: TOP_ROW, type: "directory", children: rows(bookmarks.list(), []) };
  }

  // The group picked, or none once the picker closes without one. A pick
  // closes the picker before it is handed over, so the close waits a turn
  // to see whether one came.
  function pickGroup(place: Pick<TreePickerSpec, "anchor" | "at" | "returnOnly">): Promise<string[] | undefined> {
    return new Promise((resolve) => {
      openTreePicker({
        ...place,
        tree: [groupTree()],
        wording: { search: "Bookmark in…", none: "No groups", unmatched: "No matching groups" },
        icon: (node) => (node.path === TOP_ROW ? { glyph: "bookmarks" } : undefined),
        label: "Bookmark in a group",
        onPick: (path) => resolve(JSON.parse(path) as string[]),
        onClose: () => queueMicrotask(() => resolve(undefined)),
      });
    });
  }

  // Where the menu Bookmark… was picked from stood: under the button it hung
  // from, else at its corner, else, from a key, where the palette opens.
  // Read as the command starts, before the menu's record of it is gone.
  function menuPlace(): Pick<TreePickerSpec, "anchor" | "at" | "returnOnly"> {
    const from = deps.contextMenu.pickedFrom();
    if (from?.under) return { anchor: from.under, returnOnly: true };
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
    return { anchor: from?.returnTo ?? focused, at: from?.at ?? "top" };
  }

  // The view brought up on a bookmark: the groups around it opened and its
  // row scrolled to and flashed. The read that showing the view starts
  // redraws every row, so the flash waits for it, or would go with the row.
  let shown: Promise<void> = Promise.resolve();
  async function showBookmark(path: string): Promise<void> {
    deps.show();
    await shown;
    const spot = locate(bookmarks.list(), { path });
    if (!spot) return;
    const held = (spot.list[spot.index] as SpaceBookmark).path;
    reveal(spot.parent);
    render();
    const label = [...list.querySelectorAll<HTMLElement>(".bookmark-row .node-label")].find(
      (row) => row.dataset.path === held,
    );
    if (!label) return;
    label.scrollIntoView?.({ block: "center" });
    flash(label);
  }

  // The entry's own name typed back takes the label off, so the row follows
  // the entry's name again.
  function relabel(bookmark: SpaceBookmark, typed: string): Promise<boolean> {
    const label = typed === entryName(bookmark) ? {} : { label: typed };
    return apply({ relabel: bookmark.path, ...label });
  }

  async function rename(names: string[], name: string): Promise<void> {
    if (await apply({ renameGroup: names, name })) folds.follow(names, [...names.slice(0, -1), name]);
  }

  async function removeGroup(names: string[]): Promise<void> {
    const group = groupAt(bookmarks.list(), names);
    if (!group) return;
    if (group.bookmarks.length > 0) {
      const held = bookmarksIn(group.bookmarks).length;
      const inner = innerGroups(group.bookmarks);
      const parts = [held > 0 ? countText(held, "bookmark") : "", inner > 0 ? countText(inner, "group") : ""];
      const what = parts.filter(Boolean).join(" and ");
      const confirmed = await deps.dialog().confirm({
        title: `Remove “${group.group}”?`,
        message: `Its ${what} ${held + inner === 1 ? "goes" : "go"} with it. The files stay where they are.`,
        confirmLabel: "Remove",
      });
      if (!confirmed) return;
    }
    if (await apply({ removeGroup: names })) folds.follow(names);
  }

  // A moved group keeps its fold, and the group it lands in opens, to show
  // where it went.
  async function move(item: BookmarkItem, to: BookmarkPlace): Promise<void> {
    if (!(await apply({ move: item, to }))) return;
    if ("group" in item) folds.follow(item.group, [...to.group, item.group[item.group.length - 1]]);
    reveal(to.group);
    render();
  }

  function activate(bookmark: SpaceBookmark, label: HTMLElement, place?: OpenPlace): void {
    if (bookmark.type === "file") void deps.tabs().openEntry(bookmark.path, { from: { anchor: label }, place });
    else if (bookmark.type === "directory" && place) void deps.tabs().openFolder(bookmark.path, place);
    else if (bookmark.type === "directory") deps.revealFolder(bookmark.path);
  }

  // What the row's menu hands its commands: the file or folder for the open
  // items, as the tree's rows do, and the bookmark itself for Remove. A
  // missing one has nothing to open.
  function rowTarget(bookmark: SpaceBookmark): Record<string, string> {
    if (bookmark.type === "file") return { bookmark: bookmark.path, file: bookmark.path };
    if (bookmark.type === "directory") return { bookmark: bookmark.path, folder: bookmark.path };
    return { bookmark: bookmark.path };
  }

  // A row's drag and the drops it takes. A spot where the dragged item
  // would stay put, or go into itself, takes none, so it shows no line.
  function wireDrag(label: HTMLElement, own: BookmarkItem, zoneOf: (event: DragEvent) => DropZone): void {
    label.draggable = true;
    const placeOf = (event: DragEvent) => {
      const zone = zoneOf(event);
      return { zone, place: dragged && dropPlace(bookmarks.list(), dragged, own, zone) };
    };
    label.addEventListener("dragstart", (event) => {
      dragged = own;
      const transfer = event.dataTransfer;
      if (!transfer) return;
      let outside = false;
      if ("path" in own) {
        transfer.setData(BOOKMARK_DRAG_TYPE, own.path);
        const type = locateBookmark(own.path)?.type;
        if (type !== undefined) outside = writeEntryDrag(transfer, own.path, type);
      } else transfer.setData(BOOKMARK_DRAG_TYPE, JSON.stringify(own.group));
      // A file's drag allows the copy a drop outside the window saves.
      transfer.effectAllowed = outside ? "copyMove" : "move";
    });
    label.addEventListener("dragover", (event) => {
      if (!ourDrag(event)) return;
      event.stopPropagation();
      const { zone, place } = placeOf(event);
      label.classList.remove(...DROP_ZONE_CLASSES);
      if (!place) return;
      event.preventDefault();
      label.classList.add(dropZoneClass(zone));
    });
    label.addEventListener("dragleave", () => label.classList.remove(...DROP_ZONE_CLASSES));
    label.addEventListener("drop", (event) => {
      if (!ourDrag(event) || dragged === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      const { place } = placeOf(event);
      drop(dragged, place);
    });
  }

  const locateBookmark = (path: string) =>
    bookmarksIn(bookmarks.list()).find((bookmark) => sameBookmark(bookmark.path, path));

  // The room under the last row takes a drop too, as the top level's end.
  const endPlace = () => dragged && dropPlace(bookmarks.list(), dragged, undefined, "after");
  list.addEventListener("dragover", (event) => {
    if (ourDrag(event) && endPlace()) event.preventDefault();
  });
  list.addEventListener("drop", (event) => {
    if (!ourDrag(event) || dragged === undefined) return;
    event.preventDefault();
    drop(dragged, endPlace());
  });

  function drop(item: BookmarkItem, place: BookmarkPlace | undefined): void {
    endDrag();
    if (place) void move(item, place);
  }

  // Blank room in the panel offers a new group at the top level; a name
  // field keeps the text menu.
  panel.addEventListener("contextmenu", (event) => {
    if (event.target instanceof HTMLInputElement || bookmarks.problem() !== undefined || !bookmarks.loaded()) return;
    event.preventDefault();
    deps.contextMenu.open({
      items: [{ label: "New Group", glyph: NEW_GROUP, run: () => startNaming({ parent: [] }) }],
      at: { x: event.clientX, y: event.clientY },
      ariaLabel: "Bookmarks actions",
    });
  });

  const target = (context: CommandContext, arg: unknown) => bookmarkTargetOf(arg, context);
  deps.commands.register({
    id: "bookmarks.add",
    label: "Bookmark",
    menuLabel: () => (hasGroups() ? "Bookmark…" : "Bookmark"),
    when: (context, arg) => {
      const path = target(context, arg);
      return path !== undefined && bookmarks.problem() === undefined && !bookmarks.has(path);
    },
    run: (context, arg) => {
      const path = target(context, arg);
      if (path === undefined) return;
      if (!hasGroups()) void addAll([path], []);
      else void pickGroup(menuPlace()).then((group) => group && addAll([path], group));
    },
  });
  deps.commands.register({
    id: "bookmarks.edit",
    label: "Edit bookmark",
    when: (context, arg) => {
      const path = target(context, arg);
      return path !== undefined && bookmarks.has(path);
    },
    run: (context, arg) => {
      const path = target(context, arg);
      if (path !== undefined) void showBookmark(path);
    },
  });
  deps.commands.register({
    id: "bookmarks.remove",
    label: "Remove bookmark",
    when: (context, arg) => {
      const path = target(context, arg);
      return path !== undefined && bookmarks.has(path);
    },
    run: (context, arg) => {
      const path = target(context, arg);
      if (path !== undefined) void apply({ remove: path });
    },
  });
  const bookmarkOf = (arg: unknown): string | undefined =>
    typeof arg === "object" && arg !== null && "bookmark" in arg && typeof arg.bookmark === "string"
      ? arg.bookmark
      : undefined;
  deps.menus.register(COMMAND_PALETTE, [
    { command: "bookmarks.add" },
    { command: "bookmarks.edit" },
    { command: "bookmarks.remove" },
  ]);
  deps.menus.register(BOOKMARK_MENU, [
    { command: "editor.openInNewTab", group: "open", glyph: TAB, clicks: NEW_TAB_CLICKS, keys: NEW_TAB_KEYS },
    { command: "editor.openToSide", group: "open", glyph: SIDE, clicks: SIDE_CLICKS, keys: SIDE_KEYS },
    { command: "editor.editToSide", group: "open", glyph: "var(--icon-file-pen)" },
    { command: "gallery.openFolderInNewTab", group: "open", glyph: TAB, clicks: NEW_TAB_CLICKS, keys: NEW_TAB_KEYS },
    { command: "gallery.openFolderToSide", group: "open", glyph: SIDE, clicks: SIDE_CLICKS, keys: SIDE_KEYS },
    {
      label: "Rename bookmark…",
      group: "edit",
      glyph: RENAME,
      run: (_, arg) => {
        const path = bookmarkOf(arg);
        if (path !== undefined) startNaming({ bookmark: path });
      },
    },
    { command: "space.reveal", group: "show", glyph: "var(--icon-space)" },
    { command: "library.reveal", group: "show", glyph: "var(--icon-library)" },
    { command: "tree.zoomIn", group: "show", glyph: "var(--icon-focus)", clicks: ["Alt+Click"] },
    { command: "bookmarks.remove", group: "remove", glyph: "var(--icon-bookmark-minus)" },
  ]);
  const groupOfArg = (arg: unknown) => {
    const names = namesOf(arg);
    return names && groupAt(bookmarks.list(), names);
  };
  deps.menus.register(GROUP_MENU, [
    {
      label: "New Group",
      group: "edit",
      glyph: NEW_GROUP,
      run: (_, arg) => startNaming({ parent: namesOf(arg) ?? [] }),
    },
    { label: "Rename…", group: "edit", glyph: RENAME, run: (_, arg) => startNaming({ group: namesOf(arg) ?? [] }) },
    {
      // Asks first only when the group holds something.
      label: (_, arg) => ((groupOfArg(arg)?.bookmarks.length ?? 0) > 0 ? "Remove Group…" : "Remove Group"),
      group: "remove",
      glyph: "var(--icon-x)",
      run: (_, arg) => {
        const names = namesOf(arg);
        if (names) void removeGroup(names);
      },
    },
  ]);

  bookmarks.subscribe(render);

  // A drop on the rail button: what it carries goes in as Bookmark puts it,
  // the picker beside the button. A bookmark's own row moves in the list
  // instead, by a drag there.
  const railDrop: SidebarView["drop"] = {
    takes: (event) =>
      carriesEntries(event) &&
      !event.dataTransfer?.types.includes(BOOKMARK_DRAG_TYPE) &&
      bookmarks.problem() === undefined,
    run: async (event, button) => {
      const dropped = deps.draggedEntries(event) ?? [];
      const paths = dropped.map((entry) => entry.path).filter((path) => !bookmarks.has(path));
      if (paths.length === 0) return false;
      if (!hasGroups()) return addAll(paths, []);
      const box = button.getBoundingClientRect();
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement : button;
      const group = await pickGroup({ anchor: focused, at: { x: box.right + 4, y: box.top } });
      return group ? addAll(paths, group) : false;
    },
  };

  return {
    id: "bookmarks",
    label: "Bookmarks",
    icon: ICON,
    panel,
    drop: railDrop,
    // The app re-reads the list as the space changes. Showing the view reads
    // it too, for an edit another window made, which no change feed reports.
    onShow: () => {
      shown = bookmarks.read();
    },
  };
}

// How many groups sit inside these items, at any depth.
function innerGroups(items: readonly SpaceBookmarkItem[]): number {
  return items.reduce((total, item) => total + ("group" in item ? 1 + innerGroups(item.bookmarks) : 0), 0);
}
