// The tree picker: the entries one context or a few roots hold, drawn as the
// space tree draws them, in its order, closed but for the way to where it
// starts, and searched by name. A click on a row it offers picks it; one on
// a chevron, or on a folder it only passes through, opens or shuts it; and a
// folder's Open button, where the caller can open a gallery, opens the folder's.
import type { SpaceTreeNode } from "../../src/protocol/api.ts";
import { entryNameKey } from "../../src/protocol/entryName.ts";
import { formatRootedPath, isLibraryPath, isLibraryRoot, parseRootedPath } from "../../src/protocol/rootedPath.ts";
import { ensureLibraryPermissions, isLibraryLocated, libraryIds, libraryName } from "../core/libraries.ts";
import { displayName, type EntryIcon, entryIcon, nodeFileType } from "../core/paths.ts";
import { findDirectoryChildren, findEntry, getTree, loadLibraryTree, pathNames } from "../core/spaceTree.ts";
import { setEntryIcon } from "../lib/dom.ts";
import { type Flyout, openFlyout, topPlace } from "../lib/flyout.ts";
import { createPathLabel } from "../lib/pathLabel.ts";
import { showExtensions } from "./settings.ts";

/** What a pick can be. */
export type TreePicks = "folders" | "files" | "both";

export interface TreePickerSpec {
  /** What opened it, where focus goes back. */
  anchor: HTMLElement;
  /** Its right edge is lined up with this one's, the anchor's unless it
   * says, so it opens back over the row it belongs to. */
  alignTo?: HTMLElement;
  /** Where it opens instead of under the anchor: its top-left corner, or
   * "top", centred where the palette opens. The anchor then only takes
   * focus back. */
  at?: { x: number; y: number } | "top";
  /** The anchor only takes focus back, as for a picker opened in a menu's
   * place: a click on it closes the picker as any outside click does. */
  returnOnly?: boolean;
  /** The folder whose entries are drawn, never itself, when `tree` isn't
   * given: the space's top folder unless it says. */
  within?: string;
  /** The entries drawn, when they aren't the space's own: each root a row of
   * its own over its entries, every path rooted. */
  tree?: readonly SpaceTreeNode[];
  /** What a pick can be: folders unless it says. */
  picks?: TreePicks;
  /** Which of those it offers, when not every one. A folder holding one
   * shows, to open, though it can't be picked. */
  offers?(path: string): boolean;
  /** The entry the setting holds, marked as the tree marks the open file. */
  current?: string;
  /** Entries chosen already, marked as the current one is. */
  chosen?(path: string): boolean;
  /** The entry to start on when the setting holds none here. */
  reveal?: string;
  /** The search box's empty text and the empty list's, when not the words
   * for what it picks. */
  wording?: Wording;
  /** A row's glyph, when not its entry's: none where it gives none. */
  icon?(node: SpaceTreeNode): EntryIcon | undefined;
  label: string;
  onPick(path: string): void;
  openFolder?(folder: string): void;
  onClose?(): void;
}

interface Row {
  node: SpaceTreeNode;
  /** The rows above it, the top one first. */
  above: readonly string[];
}

interface Wording {
  search: string;
  none: string;
  unmatched: string;
}

const WORDING: Record<TreePicks, Wording> = {
  folders: { search: "Search folders", none: "No folders here", unmatched: "No matching folders" },
  files: { search: "Search files", none: "No files here", unmatched: "No matching files" },
  both: {
    search: "Search files and folders",
    none: "Nothing to choose from",
    unmatched: "No matching files or folders",
  },
};

// Kept between the picker and the window's edges, and its anchor.
const MARGIN = 4;

// A root's own row wears the root's glyph: the space's at "", a library's
// at its top, whose id holds no "/".
const rootIcon = (path: string): EntryIcon | undefined =>
  path === "" ? { glyph: "space" } : isLibraryPath(path) && !path.includes("/") ? { glyph: "library" } : undefined;

export function openTreePicker(spec: TreePickerSpec): Flyout {
  const picks = spec.picks ?? "folders";
  const wording = spec.wording ?? WORDING[picks];
  const offered = (node: SpaceTreeNode): boolean =>
    (node.type === "directory" ? picks !== "files" : picks !== "folders") && (spec.offers?.(node.path) ?? true);

  // A folder shows what it offers, and the folders holding some of that.
  const shown = new Map<SpaceTreeNode, SpaceTreeNode[]>();
  const keepShown = (nodes: readonly SpaceTreeNode[]): SpaceTreeNode[] =>
    nodes.filter((node) => offered(node) || childrenOf(node).length > 0);
  function childrenOf(node: SpaceTreeNode): SpaceTreeNode[] {
    if (node.type !== "directory") return [];
    let kept = shown.get(node);
    if (!kept) {
      kept = keepShown(node.children ?? []);
      shown.set(node, kept);
    }
    return kept;
  }
  // Read as children, not from the folder's node: the space's top folder has
  // no node in the tree.
  const top = keepShown(spec.tree ?? findDirectoryChildren(spec.within ?? "") ?? []);
  const nameOf = (node: SpaceTreeNode): string => displayName(node, showExtensions.get());

  // Found down the rows, not up the path: a root's own row, such as the
  // space's at "", is no folder of the paths under it.
  function rowsAbove(path: string): string[] | undefined {
    const find = (nodes: readonly SpaceTreeNode[], above: string[]): string[] | undefined => {
      for (const node of nodes) {
        if (node.path === path) return above;
        const found = node.type === "directory" ? find(childrenOf(node), [...above, node.path]) : undefined;
        if (found) return found;
      }
      return undefined;
    };
    return find(top, []);
  }

  // Every folder starts closed, whatever the sidebar's tree has open, but for
  // a lone row, such as a library's top, and the rows above the one it starts
  // on. Where files are offered, a folder it starts on opens too, so they show.
  const open = new Set<string>();
  if (top.length === 1) open.add(top[0].path);
  const openAbove = (path: string): void => {
    for (const above of rowsAbove(path) ?? []) open.add(above);
  };
  const start = [spec.current, spec.reveal].find((path) => path !== undefined && rowsAbove(path) !== undefined);
  if (start !== undefined) {
    openAbove(start);
    if (picks !== "folders") open.add(start);
  }
  const aboveCurrent = new Set(spec.current === undefined ? [] : (rowsAbove(spec.current) ?? []));

  let query = "";
  let cursor = start;
  let drawn = new Map<string, Row>();

  // A search finds what the picker offers, by the name its row shows, and
  // keeps the folders above each find.
  const matches = (node: SpaceTreeNode, key: string): boolean =>
    offered(node) && entryNameKey(nameOf(node)).includes(key);
  const opens = (node: SpaceTreeNode): boolean => !query && childrenOf(node).length > 0;

  const rows = (): Row[] => {
    const found: Row[] = [];
    const key = entryNameKey(query);
    const kept = new Map<SpaceTreeNode, boolean>();
    const keep = (node: SpaceTreeNode): boolean => {
      let keeps = kept.get(node);
      if (keeps === undefined) {
        keeps = matches(node, key) || childrenOf(node).some(keep);
        kept.set(node, keeps);
      }
      return keeps;
    };
    const walk = (nodes: readonly SpaceTreeNode[], above: readonly string[]): void => {
      for (const node of nodes) {
        if (query && !keep(node)) continue;
        found.push({ node, above });
        if (query || open.has(node.path)) walk(childrenOf(node), [...above, node.path]);
      }
    };
    walk(top, []);
    return found;
  };

  const search = document.createElement("input");
  search.type = "text";
  search.className = "context-menu-search";
  search.placeholder =
    spec.within && !spec.wording ? `${wording.search} in ${spec.within.split("/").at(-1)}` : wording.search;
  search.setAttribute("aria-label", search.placeholder);

  const tree = document.createElement("div");
  tree.className = "file-tree tree-picker-tree";

  const element = document.createElement("div");
  element.className = "popover tree-picker";
  element.setAttribute("role", "dialog");
  element.setAttribute("aria-label", spec.label);
  element.append(search, tree);

  function drawRow({ node, above }: Row): HTMLLIElement {
    const folder = node.type === "directory";
    const item = document.createElement("li");
    item.className = `tree-row ${node.type}`;
    const fileType = folder ? undefined : nodeFileType(node);
    if (fileType) item.classList.add(fileType);
    if (folder) {
      const holds = childrenOf(node).length > 0;
      item.classList.toggle("collapsed", holds && !query && !open.has(node.path));
      item.classList.toggle("is-leaf", !holds);
      if (holds) item.setAttribute("aria-expanded", String(Boolean(query) || open.has(node.path)));
    }
    item.style.setProperty("--depth", String(above.length));
    item.setAttribute("role", "treeitem");

    const label = document.createElement("span");
    label.className = "node-label";
    label.dataset.path = node.path;
    label.classList.toggle("active", node.path === spec.current || spec.chosen?.(node.path) === true);
    label.classList.toggle("cursor", node.path === cursor);
    const glyph = spec.icon ? spec.icon(node) : (rootIcon(node.path) ?? entryIcon(node));
    if (glyph) {
      const icon = document.createElement("span");
      icon.className = "node-icon";
      setEntryIcon(icon, glyph);
      label.append(icon);
    }
    const name = document.createElement("span");
    name.className = "node-name";
    name.append(...withMatch(nameOf(node), offered(node) ? query : ""));
    label.append(name);
    if (spec.openFolder && folder) {
      const openButton = document.createElement("button");
      openButton.type = "button";
      openButton.className = "icon-button node-open";
      openButton.tabIndex = -1;
      openButton.setAttribute("aria-label", "Open gallery");
      label.append(openButton);
    }
    item.append(label);

    if (above.length > 0) {
      const guides = document.createElement("span");
      guides.className = "tree-guides";
      for (const path of above) {
        const line = document.createElement("span");
        line.classList.toggle("active", aboveCurrent.has(path));
        guides.append(line);
      }
      item.append(guides);
    }
    return item;
  }

  function showCursor(center: boolean): void {
    const row = tree.querySelector<HTMLElement>(".node-label.cursor");
    if (!row) return;
    const box = tree.getBoundingClientRect();
    const at = row.getBoundingClientRect();
    if (center) tree.scrollTop += at.top - box.top - (tree.clientHeight - at.height) / 2;
    else if (at.top < box.top) tree.scrollTop += at.top - box.top;
    else if (at.bottom > box.bottom) tree.scrollTop += at.bottom - box.bottom;
  }

  function draw(): void {
    const shownRows = rows();
    drawn = new Map(shownRows.map((row) => [row.node.path, row]));
    if (cursor === undefined || !drawn.has(cursor)) cursor = shownRows[0]?.node.path;
    if (shownRows.length === 0) {
      const empty = document.createElement("div");
      empty.className = "tree-picker-empty";
      empty.textContent = query ? wording.unmatched : wording.none;
      tree.replaceChildren(empty);
      return;
    }
    const list = document.createElement("ul");
    list.className = "tree-list";
    list.setAttribute("role", "tree");
    list.style.setProperty("--tree-row-height", "24px");
    list.append(...shownRows.map(drawRow));
    tree.replaceChildren(list);
    showCursor(false);
  }

  const flyout = openFlyout(spec.anchor, element, spec.onClose, {
    returnOnly: spec.returnOnly === true || spec.at !== undefined,
  });
  const pick = (path: string): void => {
    flyout.close();
    spec.onPick(path);
  };
  function toggle(node: SpaceTreeNode): void {
    if (!opens(node)) return;
    if (open.has(node.path)) open.delete(node.path);
    else open.add(node.path);
    cursor = node.path;
    draw();
    search.focus();
  }

  tree.addEventListener("click", (event) => {
    const label = (event.target as Element).closest<HTMLElement>(".node-label");
    const row = label?.dataset.path === undefined ? undefined : drawn.get(label.dataset.path);
    if (!label || !row) return;
    if ((event.target as Element).closest(".node-open")) {
      flyout.close();
      spec.openFolder?.(row.node.path);
      return;
    }
    // The chevron sits before the glyph, or the name on a row without one.
    const lead = label.querySelector(".node-icon, .node-name");
    const onChevron = lead !== null && event.clientX < lead.getBoundingClientRect().left;
    if (offered(row.node) && !(onChevron && opens(row.node))) pick(row.node.path);
    else toggle(row.node);
  });

  // The pointer moves the keyboard's row, as in a menu, so the row that looks
  // picked is the one Enter takes. Restyled, not redrawn: a redraw replaces
  // the row under the pointer. Only a real move counts, never the list
  // scrolling under a still pointer, which would take the row from the keys.
  let pointerAt = "";
  tree.addEventListener("pointermove", (event) => {
    const at = `${event.clientX},${event.clientY}`;
    if (at === pointerAt) return;
    pointerAt = at;
    const path = (event.target as Element).closest<HTMLElement>(".node-label")?.dataset.path;
    if (path === undefined || path === cursor || !drawn.has(path)) return;
    cursor = path;
    for (const label of tree.querySelectorAll<HTMLElement>(".node-label")) {
      label.classList.toggle("cursor", label.dataset.path === path);
    }
  });

  // A search puts the keyboard's row on its first find, not a folder kept
  // above one; clearing it keeps that row in view.
  search.addEventListener("input", () => {
    query = search.value.trim();
    if (query) {
      const key = entryNameKey(query);
      cursor = rows().find((row) => matches(row.node, key))?.node.path;
    } else if (cursor) openAbove(cursor);
    draw();
  });

  search.addEventListener("keydown", (event) => {
    const shownRows = rows();
    const at = shownRows.findIndex((row) => row.node.path === cursor);
    const row = shownRows[at];
    const go = (index: number): void => {
      cursor = shownRows[Math.max(0, Math.min(shownRows.length - 1, index))]?.node.path;
      draw();
    };
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      go(at + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "ArrowRight" && row && opens(row.node)) {
      event.preventDefault();
      if (open.has(row.node.path)) go(at + 1);
      else {
        open.add(row.node.path);
        draw();
      }
    } else if (event.key === "ArrowLeft" && row && !query) {
      event.preventDefault();
      if (opens(row.node) && open.has(row.node.path)) {
        open.delete(row.node.path);
        draw();
      } else if (row.above.length > 0) {
        cursor = row.above.at(-1);
        draw();
      }
    } else if (event.key === "Enter" && row) {
      event.preventDefault();
      if (offered(row.node)) pick(row.node.path);
      else toggle(row.node);
    }
  });

  draw();
  if (spec.at) placeAt(spec.at);
  else place();
  search.focus();
  showCursor(true);

  // At a point, its corner there, moved up and left only as far as the
  // window needs; at "top", centred across it. Its list then grows to the
  // window's foot and no further.
  function placeAt(at: { x: number; y: number } | "top"): void {
    const width = element.offsetWidth;
    const x = at === "top" ? (window.innerWidth - width) / 2 : at.x;
    const y = at === "top" ? topPlace() : at.y;
    const top = Math.max(MARGIN, Math.min(y, window.innerHeight - MARGIN - element.offsetHeight));
    const chrome = element.offsetHeight - tree.offsetHeight;
    const longest = Number.parseFloat(getComputedStyle(tree).maxHeight) || Number.POSITIVE_INFINITY;
    tree.style.maxHeight = `${Math.max(0, Math.min(longest, window.innerHeight - MARGIN - top - chrome))}px`;
    element.style.top = `${top}px`;
    element.style.left = `${Math.max(MARGIN, Math.min(x, window.innerWidth - MARGIN - width))}px`;
  }

  // Placed once its rows are in: below the anchor where they fit, else on
  // the roomier side. Below, the list grows to the window's foot and no
  // further; above, it keeps the height it opened at, so a folder opened or
  // a search typed never moves the box off its anchor or past the window.
  function place(): void {
    const anchor = spec.anchor.getBoundingClientRect();
    const chrome = element.offsetHeight - tree.offsetHeight;
    const below = window.innerHeight - anchor.bottom - 2 * MARGIN - chrome;
    const above = anchor.top - 2 * MARGIN - chrome;
    const up = tree.offsetHeight > below && above > below;
    if (up) tree.style.height = `${Math.max(0, Math.min(tree.offsetHeight, above))}px`;
    else {
      const longest = Number.parseFloat(getComputedStyle(tree).maxHeight) || Number.POSITIVE_INFINITY;
      tree.style.maxHeight = `${Math.max(0, Math.min(longest, below))}px`;
    }
    element.style.top = `${up ? anchor.top - MARGIN - element.offsetHeight : anchor.bottom + MARGIN}px`;
    const box = (spec.alignTo ?? spec.anchor).getBoundingClientRect();
    const left = Math.min(box.right - element.offsetWidth, window.innerWidth - MARGIN - element.offsetWidth);
    element.style.left = `${Math.max(MARGIN, left)}px`;
  }

  return flyout;
}

/** The space as one row over its entries, as a picker draws a root. */
export function spaceRow(): SpaceTreeNode {
  return { name: "Space", path: "", type: "directory", children: getTree() };
}

/** A library as one row over `entries`, its listing, every path rooted, as a
 * picker draws a root. */
export function libraryRow(id: string, entries: readonly SpaceTreeNode[]): SpaceTreeNode {
  const rooted = (nodes: readonly SpaceTreeNode[]): SpaceTreeNode[] =>
    nodes.map((node) => ({
      ...node,
      path: formatRootedPath({ root: { library: id }, path: node.path }),
      children: node.children && rooted(node.children),
    }));
  const top = formatRootedPath({ root: { library: id }, path: "" });
  return { name: libraryName(id) ?? id, path: top, type: "directory", children: rooted(entries) };
}

/** The entries of the folder at the rooted path `folder`, as a picker draws
 * them, every path rooted: a library's read as the picker opens. */
export async function folderEntries(folder: string): Promise<SpaceTreeNode[]> {
  const { root, path } = parseRootedPath(folder);
  if (!isLibraryRoot(root)) return findDirectoryChildren(path) ?? [];
  const top = libraryRow(root.library, await loadLibraryTree(root.library));
  return (path === "" ? top : findEntry(folder, top.children))?.children ?? [];
}

/** What a document in `docDir` can name entries in, as a picker draws it: a
 * library document's own library, or the space, beside each located library
 * once there is one, each then a row of its own. */
export async function linkRoots(docDir: string): Promise<SpaceTreeNode[]> {
  const root = isLibraryPath(docDir) ? parseRootedPath(docDir).root : "space";
  if (isLibraryRoot(root)) return libraryRow(root.library, await loadLibraryTree(root.library)).children ?? [];
  await ensureLibraryPermissions();
  const libraries = libraryIds().filter((id) => isLibraryLocated(id));
  if (libraries.length === 0) return getTree();
  const rows = await Promise.all(libraries.map(async (id) => libraryRow(id, await loadLibraryTree(id))));
  return [spaceRow(), ...rows];
}

export interface FolderFieldSpec {
  /** The folder shown first, rooted: "" is the space's top folder. */
  value: string;
  /** The folders offered: each root a row of its own, its folders under it,
   * read as the picker opens. */
  roots(): Promise<SpaceTreeNode[]>;
  label: string;
}

export interface FolderField {
  readonly element: HTMLElement;
  value(): string;
}

/** A form's folder: an input's box holding the folder picked, as its path,
 * that opens the tree picker over the field. */
export function createFolderField(spec: FolderFieldSpec): FolderField {
  let value = spec.value;
  const entry = document.createElement("button");
  entry.type = "button";
  entry.className = "form-input dialog-input folder-field";
  entry.setAttribute("aria-haspopup", "dialog");
  entry.setAttribute("aria-expanded", "false");
  const chevrons = document.createElement("span");
  chevrons.className = "folder-field-chevrons";
  chevrons.setAttribute("aria-hidden", "true");
  const draw = () =>
    entry.replaceChildren(createPathLabel(value, pathNames, { type: "directory", standalone: true }), chevrons);

  entry.addEventListener("click", () => {
    if (entry.getAttribute("aria-expanded") === "true") return;
    entry.setAttribute("aria-expanded", "true");
    const reset = () => entry.setAttribute("aria-expanded", "false");
    void spec.roots().then((roots) => {
      openTreePicker({
        anchor: entry,
        alignTo: entry,
        tree: roots,
        current: value,
        label: spec.label,
        // A click on a row takes focus off the picker's search box, so the
        // picker hands it back to nothing: the field takes it, in its dialog.
        onPick: (folder) => {
          value = folder;
          draw();
          entry.focus();
        },
        onClose: reset,
      });
    }, reset);
  });

  draw();
  return { element: entry, value: () => value };
}

// A name with the part a search matched marked, as Search marks a hit. The
// mark is found in lower case, whose offsets are the name's own.
function withMatch(name: string, query: string): (string | HTMLElement)[] {
  const at = query ? name.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return [name];
  const mark = document.createElement("span");
  mark.className = "match-mark";
  mark.textContent = name.slice(at, at + query.length);
  return [name.slice(0, at), mark, name.slice(at + query.length)];
}
