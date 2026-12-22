// The Libraries view: the space's libraries as an accordion, each
// expandable in place into its tree. What a tree offers
// comes from the entry's access, never from its being a library
// (docs/architecture.md's Space identity and state ownership) — the server's write doorway refuses
// regardless, so these affordances are cosmetic.
//
// The tree is told its root rather than handed library-relative paths, so
// collapse state can share the space tree's store: every key is rooted, so
// same-named folders never clash.
//
// A row's writes are the shared tree actions; this view answers them for
// library roots, from what the open library has listed.
import {
  dirnameOf,
  formatRootedPath,
  isLibraryPath,
  isLibraryRoot,
  type PathRoot,
  parseRootedPath,
} from "../../../src/protocol/rootedPath.ts";
import {
  type Access,
  type AssistantAccess,
  deleteLibrary,
  fetchLibraryFolder,
  fetchLibraryOffers,
  fetchLibraryTree,
  type LibraryEntry,
  type LibraryOffer,
  postLibraryAccess,
  postLibraryAssistant,
  postLibraryDescription,
  postLibraryLabel,
  postLibraryOffer,
  type SpaceLibrariesResponse,
  type SpaceTreeNode,
} from "../../core/apiClient.ts";
import { setLibraryPermissions } from "../../core/libraries.ts";
import { carriesChatImage, desktopFiles, flattenTreeFilePaths } from "../../core/paths.ts";
import { onWritten, writesNotified } from "../../core/written.ts";
import { buildAccordionRow, setRowExpanded } from "../../lib/accordion.ts";
import { menuEntryOf } from "../../lib/copyPath.ts";
import { renderTreeLoading } from "../../lib/dom.ts";
import { flash } from "../../lib/flash.ts";
import { createInlineError } from "../../lib/inlineError.ts";
import { DESCRIPTION_LIMIT, NAME_NOTE, openLibraryProperties } from "../../lib/libraryProperties.ts";
import type { ListItemTarget } from "../../lib/listItemMenu.ts";
import { createListItemMenuButton } from "../../lib/listItemMenu.ts";
import { oneAtATime } from "../../lib/oneAtATime.ts";
import type { CollapsedFolders } from "../../services/collapsedFolders.ts";
import type { CommandRegistry } from "../../services/commands.ts";
import type { DialogService } from "../../services/dialog.ts";
import { onFolderSortChanged } from "../../services/folderSorts.ts";
import type { ContextMenuService, MenuRegistry } from "../../services/menus.ts";
import * as settings from "../../services/settings.ts";
import type { SidebarView } from "../../services/sidebarViews.ts";
import { spaceChanges } from "../../services/spaceChanges.ts";
import type { Tabs } from "../../services/tabs.ts";
import type { TreeActions, TreeHost, TreeTarget } from "../../services/treeActions.ts";
import type { ContextMenu } from "../contextMenu.ts";
import type { TreeRenderContext, TreeView } from "../fileTreeView.ts";

const ICON = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
  <path d="M12 2 21 6.5 12 11 3 6.5Z"/>
  <path d="M3 12 12 16.5 21 12"/>
  <path d="M3 17.5 12 22 21 17.5"/>
</svg>`;

function tooltipDescription(text: string): string {
  const chars = Array.from(text);
  if (chars.length <= DESCRIPTION_LIMIT) return text;
  const kept = chars.slice(0, DESCRIPTION_LIMIT - 1).join("");
  return `${kept.trimEnd()}…`;
}

const LOADING_DELAY_MS = 150;

export interface LibrariesViewDeps {
  fetchLibraries: () => Promise<SpaceLibrariesResponse>;
  // One folder's own entries, "" for the library's top level. A library is
  // listed a folder at a time as its folders open, so how big it is, or how
  // slow its drive, never decides how fast it opens.
  fetchLibraryFolder: (id: string, dir: string) => Promise<{ entries: SpaceTreeNode[]; changes?: string }>;
  // Everything inside one folder, for a delete confirmation's count of the
  // files it takes.
  fetchLibraryTree: (id: string, dir: string) => Promise<SpaceTreeNode[]>;
  // Drops the whole tree the library's documents resolve links against,
  // once a write may have changed it (web/core/spaceTree.ts).
  forgetLibraryTree: (id: string) => void;
  // A write here, or one from outside that the open library's feed saw:
  // whatever else lists a library from disk lists it again.
  onChanged: () => void;
  // Calls `onChanged` when the library's version moves past the one its
  // listings were read at, until the returned function is called
  // (web/services/spaceChanges.ts).
  followLibrary: (id: string, readAt: () => string | undefined, onChanged: () => void) => () => void;
  // The window's own writes (web/core/written.ts): the listener hears the
  // rooted paths each brought, and how many writes there have been since.
  onWritten: (listener: (paths: readonly string[], through: number) => void) => () => void;
  writesNotified: () => number;
  createTree: (listPath: string) => TreeView;
  showExtensions: () => boolean;
  createMenuButton: (label: string, target: ListItemTarget) => HTMLButtonElement;
  // Adds a library from the button it is handed, which the add menu opens
  // under. Injected, so the panel's tests drive it without a server; absent,
  // the button isn't drawn.
  addLibrary?: (anchor: HTMLElement) => Promise<void>;
  // Shared with the space tree: one store, keyed by rooted path, which is
  // also what knows a library folder starts collapsed.
  collapsed: Pick<CollapsedFolders, "isCollapsed" | "setCollapsed" | "expand" | "reveal">;
  // Brings this panel to the front — supplied by whoever registered the
  // view, since a view doesn't know the rail it sits on.
  show: () => void;
  // Read at use: the tab service is built after this view. Each open takes
  // a rooted path (`lib:<id>/…`), not a space-relative one: the same
  // dispatcher the space tree opens through, since the image pane's
  // raw-file URL carries a rooted path unchanged.
  tabs(): Pick<Tabs, "openEntry" | "openEntryBeside" | "openFolder">;
  // The tree's own context menu. Opened for a read-only library too, which
  // still opens a folder as a gallery; every action that writes checks the
  // root's access itself.
  openTreeMenu: (event: MouseEvent, target: TreeTarget) => void;
  // Says what a listing or a drop came to. The menu or drag that started
  // it has nowhere of its own to show it by the time the call settles.
  notify: (message: string) => void;
  // The tree actions this view answers for library roots.
  treeActions: Pick<TreeActions, "attach" | "editing" | "startCreate" | "dropInto">;
}

export interface LibrariesView {
  view: SidebarView;
  /** Opens a library, then its top's name field for a new folder: what its
   * row's ⋮ starts, a library whose row may be shut. */
  newFolder(id: string): Promise<void>;
  /** Shows this panel with that library expanded — what a library's name
   * elsewhere in the UI navigates to. */
  reveal(id: string): void;
  /** Shows this panel with the folder at a rooted path open in its library,
   * its row centred and flashed, as a folder bookmark brings it up. */
  revealFolder(path: string): void;
  /** The same for a file: its folders open, its row centred and flashed. */
  revealFile(path: string): void;
  /** Re-reads the library list. Called after a row action changes it —
   * those live on commands (see createLibraryManager), which don't own this
   * panel's DOM. */
  refresh(): Promise<void>;
}

interface Row {
  header: HTMLDivElement;
  body: HTMLDivElement;
  writable: boolean;
}

// The library a rooted path is in: none for a space path.
function libraryOf(rootedPath: string): string[] {
  try {
    const { root } = parseRootedPath(rootedPath);
    return isLibraryRoot(root) ? [root.library] : [];
  } catch {
    return [];
  }
}

export function createLibrariesView(deps: LibrariesViewDeps): LibrariesView {
  const panel = document.createElement("section");
  panel.className = "sidebar-panel";
  panel.hidden = true;
  // The title shares a row with the add button; the row is what keeps the
  // title's own metrics (see .sidebar-title) untouched by it.
  const titleRow = document.createElement("div");
  titleRow.className = "sidebar-title-row";
  const title = document.createElement("h2");
  title.className = "sidebar-title";
  title.textContent = "Libraries";
  titleRow.append(title);
  if (deps.addLibrary) {
    const add = document.createElement("button");
    add.type = "button";
    add.className = "icon-button sidebar-title-action";
    add.setAttribute("aria-label", "Add library");
    const addIcon = document.createElement("span");
    addIcon.className = "sidebar-title-action-icon";
    add.append(addIcon);
    add.addEventListener("click", () => void deps.addLibrary?.(add));
    titleRow.append(add);
  }
  const empty = document.createElement("p");
  empty.className = "sidebar-panel-empty";
  const list = document.createElement("div");
  list.className = "sidebar-list";
  // Its rows' hints wait their delay, as the tree's do.
  list.dataset.tooltipWait = "";
  list.hidden = true;
  panel.append(titleRow, empty, list);

  const rows = new Map<string, Row>();
  let expandedId: string | undefined;
  // The open library's folders listed so far, by library-relative path, ""
  // for its top level. A folder not here draws as loading while it is open.
  const listings = new Map<string, SpaceTreeNode[]>();
  const listing = new Set<string>();
  // The open library's tree, kept across its redraws and dropped with it.
  let expandedView: TreeView | undefined;
  let unfollow: (() => void) | undefined;
  // The library version the listings were read at; "" when listings read
  // together came back at different versions, which the next answer settles.
  let readAt: string | undefined;
  // How many of the window's writes there had been when the open library's
  // latest listing started: those are in it.
  let listedThrough = 0;
  // What the next listing of the libraries opens in place of the remembered
  // one: a library, and a file or folder in it to bring into view.
  let revealing: { id: string; entry?: string } | undefined;
  // That entry, rooted, until the open library has listed down to it.
  let unrevealed: string | undefined;

  const rootedIn = (libraryId: string, relativePath: string): string =>
    formatRootedPath({ root: { library: libraryId }, path: relativePath });

  function showEmpty(message: string): void {
    empty.textContent = message;
    empty.hidden = false;
    list.hidden = true;
  }

  // Every kind the library tree lists can be opened: the walk already
  // narrowed it to the ones whose pane renders read-only, and a tab under a
  // library root opens locked (web/core/paths.ts). The path arrives already
  // rooted, because the tree was told its root.
  function renderContext(libraryId: string, writable: boolean): TreeRenderContext {
    const root: PathRoot = { library: libraryId };
    return {
      root,
      onOpen: (rootedPath, _label, place) => void deps.tabs().openEntry(rootedPath, { place }),
      onOpenDirectory: (rootedPath, place) => void deps.tabs().openFolder(rootedPath, place),
      // A read-only library's file rows offer nothing, so only its folders
      // open a menu — the one that opens them as a gallery.
      onContextMenu: (event, node, selection) => {
        if (writable || node.type === "directory")
          deps.openTreeMenu(event, { root, node, ...(selection && { selection }) });
      },
      ...deps.treeActions.editing(root),
      isCollapsed: deps.collapsed.isCollapsed,
      onToggleCollapse: (rootedPath, collapsed) => {
        deps.collapsed.setCollapsed(rootedPath, collapsed);
        if (!collapsed) void listOpenFolders(libraryId);
      },
      showExtensions: deps.showExtensions(),
      readOnly: !writable,
    };
  }

  // ---- writes -------------------------------------------------------------

  /** Re-lists every folder of the open library listed so far, and redraws
   * it. Every write ends here rather than patching the rendered tree, so
   * what is on screen is what the filesystem answered. A folder that no
   * longer lists is gone, and its parent's new listing leaves it out. */
  async function reload(): Promise<void> {
    deps.onChanged();
    if (expandedId === undefined) return;
    const id = expandedId;
    listedThrough = deps.writesNotified();
    deps.forgetLibraryTree(id);
    const dirs = [...listings.keys()];
    const listed = await Promise.allSettled(dirs.map((dir) => deps.fetchLibraryFolder(id, dir)));
    if (expandedId !== id) return; // the panel moved on while this was in flight
    const versions = new Set<string | undefined>();
    dirs.forEach((dir, index) => {
      const result = listed[index];
      if (result.status === "fulfilled") {
        listings.set(dir, result.value.entries);
        versions.add(result.value.changes);
      } else if (dir !== "") listings.delete(dir);
    });
    const [version] = versions;
    readAt = versions.size === 1 ? version : "";
    renderExpanded();
    await listOpenFolders(id);
  }

  const reloadOnce = oneAtATime(reload);

  // A write this window made in a library shows at once: the open library
  // lists again, unless a listing started since will hold it, as one does
  // after the panel's own writes; for another library its cached tree goes
  // and whatever lists it from disk lists it again, as for an outside change.
  deps.onWritten((paths, through) => {
    const written = new Set(paths.flatMap(libraryOf));
    if (written.size === 0) return;
    for (const id of written) if (id !== expandedId) deps.forgetLibraryTree(id);
    const open = expandedId !== undefined && written.has(expandedId);
    if (open && listedThrough < through) reloadOnce();
    else if (!open || written.size > 1) deps.onChanged();
  });

  // A library's tree lists by name, so a sort picked for one of its folders
  // shows only in a gallery, which lists it again; the tree stays as it is.
  onFolderSortChanged((path) => {
    if (isLibraryPath(path)) deps.onChanged();
  });

  function report(error: unknown, fallback: string): void {
    deps.notify(error instanceof Error ? error.message : fallback);
  }

  // The listed tree, each folder's entries under it where it has been listed.
  function nodesOf(dir: string): SpaceTreeNode[] | undefined {
    return listings
      .get(dir)
      ?.map((node) =>
        node.type === "directory" && listings.has(node.path) ? { ...node, children: nodesOf(node.path) } : node,
      );
  }

  async function listFolder(id: string, dir: string): Promise<void> {
    if (listing.has(dir)) return;
    listing.add(dir);
    try {
      const { entries } = await deps.fetchLibraryFolder(id, dir);
      if (expandedId !== id) return;
      listings.set(dir, entries);
    } catch (error) {
      if (expandedId !== id) return;
      // Listed as empty, so the folder stops showing as loading; why it
      // failed goes where every other failed write in this panel does.
      listings.set(dir, []);
      report(error, "Failed to list the folder.");
    } finally {
      listing.delete(dir);
    }
    renderExpanded();
    await listOpenFolders(id);
  }

  // Lists every folder showing open whose entries are not here yet: one the
  // collapse store remembers open, or one just opened. Once none is left to
  // list, the folder a reveal asked for has its row, if it is there at all.
  // Settles once those, and the folders they open, have listed.
  async function listOpenFolders(id: string): Promise<void> {
    const started: Promise<void>[] = [];
    const visit = (dir: string): void => {
      for (const node of listings.get(dir) ?? []) {
        if (node.type !== "directory" || deps.collapsed.isCollapsed(rootedIn(id, node.path))) continue;
        if (listings.has(node.path)) visit(node.path);
        else started.push(listFolder(id, node.path));
      }
    };
    visit("");
    if (listing.size === 0) revealAsked();
    await Promise.all(started);
  }

  // Not before every open folder has listed: one above the row listing later
  // would push it back out of view.
  function revealAsked(): void {
    const path = unrevealed;
    unrevealed = undefined;
    if (path === undefined || !expandedView?.reveal(path)) return;
    const label = expandedView.element.querySelector<HTMLElement>(`.node-label[data-path="${CSS.escape(path)}"]`);
    if (label) flash(label);
  }

  // A file dropped anywhere else on this panel — a read-only library's rows,
  // the space under the rows — has no handler of its own, and the browser's
  // default for a dropped file is to open it in place of the app. Caught
  // here instead: into the open library's root when it is writable, and
  // said so when it is not, rather than swallowed or navigated away.
  panel.addEventListener("dragover", (event) => event.preventDefault());
  panel.addEventListener("drop", (event) => {
    event.preventDefault();
    const open = expandedId !== undefined ? rows.get(expandedId) : undefined;
    if (expandedId !== undefined && open?.writable) {
      deps.treeActions.dropInto(event, rootedIn(expandedId, ""));
      return;
    }
    if (desktopFiles(event).length === 0 && !carriesChatImage(event)) return;
    deps.notify(
      open
        ? "This library is read-only. Set it to Read & write in its Properties to drop files into it."
        : "Open a library that allows writing, then drop the files onto it.",
    );
  });

  // A path within the open library, relative to it; undefined for one
  // anywhere else, which this panel lists nothing of.
  function withinOpen(path: string): string | undefined {
    const { root, path: within } = parseRootedPath(path);
    return isLibraryRoot(root) && root.library === expandedId ? within : undefined;
  }

  // The open library's listing of a folder, each path rooted.
  function listedIn(path: string): SpaceTreeNode[] | undefined {
    const dir = withinOpen(path);
    const id = expandedId;
    if (dir === undefined || id === undefined) return undefined;
    return listings.get(dir)?.map((node) => ({ ...node, path: rootedIn(id, node.path) }));
  }

  const host: TreeHost = {
    findEntry: (path) => listedIn(dirnameOf(path))?.find((node) => node.path === path),
    children: listedIn,
    hasRow: (path) => expandedView?.hasRow(path) ?? false,
    render: () => {
      renderExpanded();
      if (expandedId !== undefined) void listOpenFolders(expandedId);
    },
    refresh: reload,
    bringIntoView: (path) => revealEntry(path, false),
    expand: (path) => deps.collapsed.expand(path),
    listsWhole: false,
    // Asked for at each count, never read from the listings: a gallery can
    // show a folder this panel never opened.
    countFiles: async (folder) => {
      const { root, path: within } = parseRootedPath(folder);
      if (!isLibraryRoot(root)) throw new Error(`Not a library folder: ${folder}`);
      return flattenTreeFilePaths(await deps.fetchLibraryTree(root.library, within)).length;
    },
    trashName: "the .trash folder inside this library",
  };
  deps.treeActions.attach(isLibraryRoot, host);

  // The input row is drawn inside its parent's list, so a library whose row
  // isn't open has to be opened first or the row appears nowhere.
  async function newFolder(id: string): Promise<void> {
    if (expandedId !== id) await setExpanded(id);
    if (expandedId === id) deps.treeActions.startCreate(rootedIn(id, ""), "directory");
  }

  function renderExpanded(): void {
    if (expandedId === undefined) return;
    const row = rows.get(expandedId);
    const nodes = nodesOf("");
    if (!row || !nodes) return;
    // The list's own rooted path, not "": a library's top level is
    // `lib:<id>`, which is what a create row under it has to match.
    expandedView ??= deps.createTree(rootedIn(expandedId, ""));
    if (expandedView.element.parentNode !== row.body) row.body.replaceChildren(expandedView.element);
    expandedView.render(nodes, renderContext(expandedId, row.writable));
  }

  async function setExpanded(id: string | undefined, entry?: string): Promise<void> {
    expandedId = id;
    listings.clear();
    listing.clear();
    unfollow?.();
    readAt = undefined;
    // A change from outside re-lists what is listed, as a write here does.
    unfollow = id === undefined ? undefined : deps.followLibrary(id, () => readAt, reloadOnce);
    expandedView?.dispose();
    expandedView = undefined;
    unrevealed = entry;
    // Remembered per browser, so the panel comes back to the same library
    // — after a reload, and after switching away and back. Collapsing it is
    // remembered too: "" means open nothing next time.
    settings.sidebarLibrary.set(id ?? "");
    for (const [rowId, row] of rows) {
      const expanded = rowId === id;
      setRowExpanded(row, expanded);
      if (!expanded) row.body.replaceChildren();
    }
    if (id === undefined) return;

    const row = rows.get(id);
    if (!row) return;

    // Delayed so a library that lists at once doesn't flash it.
    const loading = window.setTimeout(() => {
      if (expandedId === id && !listings.has("")) row.body.replaceChildren(renderTreeLoading("p"));
    }, LOADING_DELAY_MS);

    let top: { entries: SpaceTreeNode[]; changes?: string };
    try {
      listedThrough = deps.writesNotified();
      top = await deps.fetchLibraryFolder(id, "");
    } catch (thrown) {
      if (expandedId !== id) return;
      // The route says what went wrong — "Unknown library" for an id the
      // space no longer declares — and a fixed string here would hide it.
      const message = thrown instanceof Error ? thrown.message : "Failed to load library contents.";
      row.body.replaceChildren(createInlineError({ message }));
      return;
    } finally {
      window.clearTimeout(loading);
    }
    // The row may have collapsed, or another expanded, while this fetch was
    // in flight — only render into the one the user is still looking at.
    if (expandedId !== id) return;
    listings.set("", top.entries);
    readAt = top.changes;
    renderExpanded();
    void listOpenFolders(id);
  }

  async function refresh(): Promise<void> {
    rows.clear();
    list.replaceChildren();
    // Nothing shows until the fetch settles — neither a stale list nor an
    // empty-state message that may turn out to be wrong.
    empty.hidden = true;
    list.hidden = true;
    expandedId = undefined;
    listings.clear();
    listing.clear();
    unfollow?.();
    unfollow = undefined;
    expandedView?.dispose();
    expandedView = undefined;

    let answer: SpaceLibrariesResponse;
    try {
      answer = await deps.fetchLibraries();
    } catch {
      showEmpty("Failed to load libraries.");
      return;
    }
    const { libraries, problem } = answer;
    // The one listing the app fetches, so the tab lock reads the same
    // access this panel draws from.
    setLibraryPermissions(libraries);
    if (problem !== undefined || libraries.length === 0) {
      showEmpty(problem ?? "No libraries in this space yet.");
      return;
    }
    empty.hidden = true;
    list.hidden = false;

    for (const library of libraries) {
      const { item, header, body } = buildAccordionRow(
        library.label,
        // State first, path second — the opposite order to a Manage Spaces
        // row, which says the same thing in a dialog wide enough to finish
        // the sentence. The sidebar ellipsizes a long absolute path well
        // before its end, which would hide the very word the row exists to
        // show.
        library.path === undefined
          ? "Not located on this computer"
          : library.missing
            ? `Folder not found: ${library.path}`
            : library.path,
        deps.createMenuButton("Library options", {
          kind: "library",
          id: library.id,
          label: library.label,
          description: library.description,
          path: library.path,
          access: library.access,
          assistant: library.assistant,
          missing: library.missing,
        }),
        // A library whose root is gone, or was never located here, doesn't
        // expand: there is nothing to walk, and an error inside the accordion
        // would say less than the row already does. It stays listed and keeps
        // its ⋮, where Locate lives under Electron.
        () => {
          if (library.missing) return;
          void setExpanded(expandedId === library.id ? undefined : library.id);
        },
      );
      if (library.missing) header.classList.add("is-unavailable");
      if (library.description) header.dataset.tooltip = tooltipDescription(library.description);
      list.append(item);
      rows.set(library.id, { header, body, writable: library.access === "read-write" });
    }

    // A reveal is honoured once — a request to open this library now — and
    // otherwise the panel returns to the library it last had open. A
    // remembered library the space no longer declares opens nothing.
    const asked = revealing;
    revealing = undefined;
    const wanted = asked?.id ?? (settings.sidebarLibrary.get() || undefined);
    if (wanted !== undefined && rows.has(wanted)) await setExpanded(wanted, asked?.entry);
  }

  // The folders above the entry, and a folder itself, are opened before the
  // panel shows too, so the listing that showing starts lists down to it.
  function revealEntry(path: string, isFolder: boolean): void {
    const { root } = parseRootedPath(path);
    if (!isLibraryRoot(root)) return;
    deps.collapsed.reveal(path);
    if (isFolder) deps.collapsed.expand(path);
    revealing = { id: root.library, entry: path };
    deps.show();
  }

  return {
    view: { id: "library", label: "Libraries", icon: ICON, panel, onShow: () => void refresh() },
    newFolder,
    // The id is recorded before the panel is shown, because showing it
    // re-lists the libraries and would otherwise collapse whatever was open.
    reveal: (id: string) => {
      revealing = { id };
      deps.show();
    },
    revealFolder: (path: string) => revealEntry(path, true),
    revealFile: (path: string) => revealEntry(path, false),
    refresh,
  };
}

// The Electron preload bridge's library half, when running in the desktop
// app; absent everywhere else, which is what leaves these actions off.
export interface LibraryLocationBridge {
  addLibrary(): Promise<LibraryEntry | undefined>;
  relocateLibrary(id: string): Promise<string | undefined>;
}

export interface LibraryManagerDeps {
  commands: CommandRegistry;
  menus: MenuRegistry;
  // A getter, not the service: these commands register while the sidebar is
  // built, which is before the dialog service exists, and none of them needs
  // it until something is clicked.
  dialog(): DialogService;
  bridge?: LibraryLocationBridge;
  // Opens the add button's menu.
  contextMenu: Pick<ContextMenuService, "open" | "close" | "isOpen">;
  // The add menu's folders, and the writes that name no path: routes on
  // every target. Injected like the library list fetch, so the panel's tests
  // drive them without a server.
  libraryOffers(): Promise<LibraryOffer[]>;
  addOfferedLibrary(offer: Pick<LibraryOffer, "space" | "id">): Promise<LibraryEntry>;
  setLibraryAccess(id: string, access: Access): Promise<void>;
  setLibraryAssistant(id: string, assistant: AssistantAccess): Promise<void>;
  setLibraryLabel(id: string, label: string): Promise<void>;
  setLibraryDescription(id: string, description: string): Promise<void>;
  removeLibrary(id: string): Promise<void>;
  // Opens the library and its top's name field for a new folder.
  newFolder(id: string): Promise<void>;
  // Re-reads the Libraries panel after an action changes a library. Held as
  // a callback because the panel is built alongside this, not before it.
  refresh(): Promise<void>;
  // Shows the panel with that library open: one just added, or one whose
  // name was clicked elsewhere in the UI.
  reveal(id: string): void;
  // Shows the panel open down to the folder or file at a rooted path, its
  // row flashed.
  revealFolder(path: string): void;
  revealFile(path: string): void;
}

export interface LibraryManager {
  /** Adds a library, then shows it open in the panel: a folder this
   * computer offers, from a menu under `anchor`, or one from the native
   * picker, which opens straight away when nothing is on offer. With no
   * bridge there is no picker, and the menu says how to put a folder on
   * offer. The Libraries panel's add button runs this. */
  addLibrary(anchor?: HTMLElement): Promise<void>;
}

/** Owns the Libraries row actions on the "⋮" menu. Separate from the panel
 * because commands register once at startup, while the rows they act on are
 * rebuilt on every refresh.
 *
 * Locate goes through the Electron bridge, not a route: a library's folder is
 * outside the space, so only a native picker in the main process can name it
 * (docs/architecture.md's Document writes and reference integrity section). Properties
 * and Remove name no path and are routes, on every target. */
export function createLibraryManager(deps: LibraryManagerDeps): LibraryManager {
  type LibraryTarget = Extract<ListItemTarget, { kind: "library" }>;
  const libraryTarget = (arg: ListItemTarget): LibraryTarget => arg as LibraryTarget;

  // The main process refuses a folder already one of the space's libraries,
  // and there's no form open to show that on — same message-only confirm the
  // Site Settings load failure uses.
  async function report(title: string, error: unknown, fallback: string): Promise<void> {
    await deps.dialog().confirm({
      title,
      message: error instanceof Error ? error.message : fallback,
      confirmLabel: "OK",
    });
  }

  async function add(pick: () => Promise<LibraryEntry | undefined>): Promise<void> {
    try {
      const added = await pick();
      // Revealed, not just re-read: a plain re-read opens the library the
      // panel last had open, which leaves the new one shut.
      if (added) deps.reveal(added.id);
    } catch (error) {
      await report("Add library", error, "Failed to add that library.");
    }
  }

  async function addLibrary(anchor?: HTMLElement): Promise<void> {
    if (anchor && deps.contextMenu.isOpen(anchor)) return deps.contextMenu.close();
    const bridge = deps.bridge;
    const pick = bridge && (() => add(() => bridge.addLibrary()));
    const offers = anchor ? await deps.libraryOffers().catch((): LibraryOffer[] => []) : [];
    // A menu of one choice would only stand between the button and the
    // picker, so with nothing on offer the picker opens straight away.
    if (pick && (!anchor || offers.length === 0)) return pick();
    if (!anchor) return;
    const offered = offers.map((offer) => ({
      label: offer.label,
      description: offer.path,
      group: "offers",
      run: () => add(() => deps.addOfferedLibrary({ space: offer.space, id: offer.id })),
    }));
    const choose = pick ? [{ label: "Choose folder…", group: "picker", run: pick }] : [];
    // With no picker, a folder is put on offer only at the command line.
    const hint = { label: "No folders to add yet", description: "Add one with pragma library add <folder>" };
    deps.contextMenu.open({
      anchor,
      align: "end",
      ariaLabel: "Add library",
      items: offers.length > 0 ? [...offered, ...choose] : [hint],
    });
  }

  deps.commands.register({
    id: "library.locate",
    label: "Locate…",
    // Only for a row whose folder is gone, or never located on this
    // computer: a space opened on a new machine finds its libraries here.
    //
    // Unlike a space, pragma can leave no marker in a library folder to find
    // it by — it is someone's photo archive or a sibling repo, possibly
    // read-only — so a picker is the only mechanism there is.
    when: (_, arg: ListItemTarget | undefined) => arg?.kind === "library" && arg.missing && deps.bridge !== undefined,
    run: async (_, arg: ListItemTarget) => {
      try {
        // Repoints the existing id, never adding the folder afresh:
        // every `lib:<id>/…` path already written in this space's documents
        // depends on that id surviving the move.
        const located = await deps.bridge?.relocateLibrary(libraryTarget(arg).id);
        if (located) await deps.refresh();
      } catch (error) {
        await report("Locate library", error, "Failed to relocate that library.");
      }
    },
  });

  deps.commands.register({
    id: "library.reveal",
    label: "Reveal in library",
    when: (_, arg) => libraryEntryOf(arg) !== undefined,
    run: (_, arg) => {
      const entry = libraryEntryOf(arg);
      if (entry === undefined) return;
      if (entry.type === "file") deps.revealFile(formatRootedPath(entry));
      else if (entry.path === "") deps.reveal(entry.root.library);
      else deps.revealFolder(formatRootedPath(entry));
    },
  });

  // Only the label: the id every `lib:<id>/…` path was written with stays,
  // and the folder keeps its own name. Offered for a missing library too,
  // since the name is the entry's, not the folder's.
  deps.commands.register({
    id: "library.rename",
    label: "Rename…",
    when: (_, arg: ListItemTarget | undefined) => arg?.kind === "library",
    run: async (_, arg: ListItemTarget) => {
      const target = libraryTarget(arg);
      const renamed = await deps.dialog().prompt({
        title: "Rename library",
        icon: { glyph: "library" },
        message: `A display name for this library. ${NAME_NOTE}`,
        value: target.label,
        submitLabel: "Rename",
        busyLabel: "Renaming…",
        failureMessage: "Failed to rename the library.",
        submit: async (value) => {
          if (value.trim() !== target.label) await deps.setLibraryLabel(target.id, value);
        },
      });
      if (renamed !== null) await deps.refresh();
    },
  });

  const propertiesDeps = {
    ...deps,
    report: (title: string, error: unknown) => report(title, error, "Failed to save the library's properties."),
  };
  deps.commands.register({
    id: "library.properties",
    label: "Properties…",
    // Offered for every library: the name and description are the space's.
    when: (_, arg: ListItemTarget | undefined) => arg?.kind === "library",
    run: (_, arg: ListItemTarget) => openLibraryProperties(propertiesDeps, libraryTarget(arg)),
  });

  // Properties opened on the assistant's access, for a line saying the
  // assistant can't see the library. In no menu: a row's ⋮ offers Properties
  // itself.
  deps.commands.register({
    id: "library.assistant",
    label: "Assistant Access…",
    when: (_, arg: ListItemTarget | undefined) => arg?.kind === "library",
    run: (_, arg: ListItemTarget) => openLibraryProperties(propertiesDeps, libraryTarget(arg), "assistant"),
  });

  deps.commands.register({
    id: "library.newFolder",
    label: "New Folder",
    // The row's ⋮ is the one way to reach a library's top level: the tree's
    // own menu opens on a row, which aims a create inside or beside it.
    when: (_, arg: ListItemTarget | undefined) =>
      arg?.kind === "library" && arg.access === "read-write" && !arg.missing,
    run: (_, arg: ListItemTarget) => deps.newFolder(libraryTarget(arg).id),
  });

  deps.commands.register({
    id: "library.remove",
    label: "Remove from list",
    when: (_, arg: ListItemTarget | undefined) => arg?.kind === "library",
    run: async (_, arg: ListItemTarget) => {
      const target = libraryTarget(arg);
      const confirmed = await deps.dialog().confirm({
        title: "Remove from list",
        icon: { glyph: "library" },
        // Every computer, not only this one: the library leaves the space's
        // `_libraries.json`, which travels with the space.
        message: `Pragma takes “${target.label}” out of this space, on every computer that opens it. The folder and its files are left alone, but anything in the space that references it stops resolving.`,
        confirmLabel: "Remove",
        danger: true,
      });
      if (!confirmed) return;
      try {
        await deps.removeLibrary(target.id);
      } catch (error) {
        await report("Remove from list", error, "Failed to remove that library.");
      }
      await deps.refresh();
    },
  });

  // "Remove from list" sits in its own group so a separator divides it from
  // Locate, matching the Manage Spaces menu's shape.
  deps.menus.register("listItem", [
    { command: "gallery.openFolderInNewTab", group: "open", glyph: "var(--icon-panel-top)" },
    { command: "gallery.openFolderToSide", group: "open", glyph: "var(--icon-columns)" },
    { command: "library.newFolder", group: "create", glyph: "var(--icon-folder-plus)" },
    { command: "library.rename", glyph: "var(--icon-text-cursor)" },
    { command: "library.locate", glyph: "var(--icon-hard-drive)" },
    { command: "library.properties", glyph: "var(--icon-info)" },
    { command: "library.remove", group: "destructive", danger: true, glyph: "var(--icon-x)" },
  ]);

  return { addLibrary };
}

export interface LibrariesPanelDeps
  extends Omit<
      LibrariesViewDeps,
      | "createMenuButton"
      | "addLibrary"
      | "openTreeMenu"
      | "notify"
      | "fetchLibraryFolder"
      | "fetchLibraryTree"
      | "followLibrary"
      | "onWritten"
      | "writesNotified"
    >,
    Omit<
      LibraryManagerDeps,
      | "refresh"
      | "reveal"
      | "revealFolder"
      | "revealFile"
      | "libraryOffers"
      | "addOfferedLibrary"
      | "setLibraryAccess"
      | "setLibraryAssistant"
      | "setLibraryLabel"
      | "setLibraryDescription"
      | "removeLibrary"
      | "newFolder"
    > {
  // Both menus this panel opens are built from it: the row's own "⋮" and
  // the tree's context menu.
  contextMenu: ContextMenu;
}

/** The Libraries feature whole: the panel and its row actions, one entry
 * point because the panel's add button runs the manager's and every manager
 * action re-reads the panel.
 *
 * With no bridge there is no native picker to name a folder outside the
 * space, so the add menu offers only folders this computer already knows and
 * Locate doesn't apply; Properties and Remove need no path and are offered
 * everywhere. */
export function createLibrariesPanel(deps: LibrariesPanelDeps): LibrariesView {
  const view = createLibrariesView({
    ...deps,
    createMenuButton: (label, target) => createListItemMenuButton(deps.contextMenu, label, target),
    openTreeMenu: (event, target) => {
      event.preventDefault();
      deps.contextMenu.open({
        menu: target.selection ? "tree-selection" : "tree",
        arg: target,
        at: { x: event.clientX, y: event.clientY },
        ariaLabel: "Library actions",
      });
    },
    // Straight to the route, never through the tree the library's links
    // resolve against: that cache has to hold the whole library, and a
    // listing is one folder of it.
    fetchLibraryFolder,
    fetchLibraryTree,
    followLibrary: spaceChanges.followLibrary,
    onWritten,
    writesNotified,
    // The same surface the space tree reports a failed write on. A tree
    // action's own menu is gone by the time the call settles, so there is
    // nowhere in the panel to put it.
    notify: (message) => window.alert(message),
    addLibrary: (anchor) => manager.addLibrary(anchor),
  });
  const manager = createLibraryManager({
    ...deps,
    libraryOffers: fetchLibraryOffers,
    addOfferedLibrary: postLibraryOffer,
    setLibraryAccess: postLibraryAccess,
    setLibraryAssistant: postLibraryAssistant,
    setLibraryLabel: postLibraryLabel,
    setLibraryDescription: postLibraryDescription,
    removeLibrary: deleteLibrary,
    newFolder: (id) => view.newFolder(id),
    refresh: () => view.refresh(),
    reveal: (id) => view.reveal(id),
    revealFolder: (path) => view.revealFolder(path),
    revealFile: (path) => view.revealFile(path),
  });
  return view;
}

// The library entry a menu's argument names, a folder's top or anything
// inside it: a tab's file or folder, a preview's file, a gallery tile's
// entry, a status bar path's folder, or a preset folder.
function libraryEntryOf(
  arg: unknown,
): { root: { library: string }; path: string; type: "file" | "directory" } | undefined {
  const named = menuEntryOf(arg);
  if (named === undefined) return undefined;
  try {
    const { root, path } = parseRootedPath(named.path);
    return isLibraryRoot(root) ? { root, path, type: named.folder ? "directory" : "file" } : undefined;
  } catch {
    return undefined;
  }
}
