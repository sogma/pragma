// The tab session: which tabs are open in each editor group, which is active
// in each, which group has focus, and how a path becomes a tab — it drives
// core/workspace.ts's model, persists and restores it, and owns the race
// guard every open needs. It reaches the editor groups and tree only through
// injected functions, never by import.
//
// Activation is published *before* the pane mounts: chrome that must be torn
// down (the group's title bar) has to go before the next pane can re-mount it.

import { isSkillAddress, parseSkillAddress } from "../../src/protocol/agentsAddress.ts";
import { type RecentEntry, readTabPlace, readTabViewport } from "../../src/protocol/api.ts";
import { basenameOf, dirnameOf, isLibraryPath } from "../../src/protocol/rootedPath.ts";
import {
  documentTypeFor,
  hasKnownKind,
  isAppletFile,
  isCanvasFile,
  isFlowFile,
  isTableFile,
} from "../../src/protocol/types.ts";
import {
  ApiError,
  type FileResponse,
  type fetchFile,
  type HistoryVersion,
  isCarriedTab,
  type LayoutGroup,
  type LayoutResponse,
  type LayoutTab,
  type postSetGroups,
  requestFailure,
  type Tab,
  type TabHistory,
  tabCopyKey,
  tabPath,
} from "../core/apiClient.ts";
import { loadCanvasFormat } from "../core/canvasFormat.ts";
import type { ChangeView } from "../core/changeView.ts";
import { ensureLibraryPermissions } from "../core/libraries.ts";
import { isForeignRootTab, isReadOnlyTab, rawTabKind, skillFileLabel, stripExtension } from "../core/paths.ts";
import { withMoved, withOpened, withoutGone } from "../core/recentEntries.ts";
import { type Direction, historyAfter, pruned, repathed, type Step, step } from "../core/tabHistory.ts";
import type { EditorGroup } from "../core/workspace.ts";
import * as workspace from "../core/workspace.ts";
import type { InlineError } from "../lib/inlineError.ts";
import { savedInOrder } from "../lib/oneAtATime.ts";
import type { OpenPlace } from "../lib/openPlace.ts";
import { retryDelayFor } from "../lib/retryDelay.ts";
import type { DocumentModel, DocumentsService } from "./documents.ts";

/** The element an open came from — a tree row, a tile, a link — which a
 * file Pragma can't open shows its menu beside. `marked` when the element
 * already says Pragma can't open it, as a tree row or a gallery tile does. */
export interface OpenSource {
  anchor: HTMLElement;
  marked?: boolean;
}

/** A view an open asks for: `code` is an Applet's Source mode. A file whose
 * kind has the view shows in it wherever the open lands; any other opens as
 * it would have. */
export type OpenView = "code";

export interface OpenOptions {
  from?: OpenSource;
  view?: OpenView;
  /** A version History kept of the file, opened beside what the group shows
   * to compare with the file's text now. */
  version?: HistoryVersion;
}

/** An open that may land in a new tab right after the current one, or in
 * the group beside, rather than in the current tab's place. */
export interface PlacedOpenOptions extends OpenOptions {
  place?: OpenPlace;
}

export interface TabsDeps {
  documents: Pick<DocumentsService, "adopt" | "release" | "get">;
  loadFile: typeof fetchFile;
  /** Rejects with why a skill's file can't be read. What it reads goes
   * unused: a skill's pane reads its own. */
  loadSkillFile(address: string): Promise<unknown>;
  /** What was kept for the space: the tabs the session starts from. */
  layout: Pick<LayoutResponse, "groups" | "focusedGroup" | "recent">;
  saveGroups: typeof postSetGroups;
  /** Writes anything still queued, resolving once it is written or has
   * failed: never rejects. */
  flush(): Promise<unknown>;
  /** Mounts the pane for `tab` in `group`; `prefetched` when the open
   * already holds the file, so the pane makes no second round trip. Rejects
   * with whatever stopped the pane, a read of its own included. */
  mount(group: EditorGroup, tab: Tab, prefetched?: FileResponse): Promise<void>;
  /** Takes the group's pane off for why the file of the tab it shows couldn't
   * be read, until the next mount. */
  showReadFailure(group: EditorGroup, failure: InlineError): void;
  renderStrip(group: EditorGroup): void;
  /** Expands and redraws the tree so `path`'s row exists to be highlighted;
   * false when the space has no such path. */
  revealInTree(path: string): boolean;
  notify(message: string): void;
  /** A file Pragma can't open, which never becomes a tab: what else it can
   * do with it shows instead. */
  openElsewhere(path: string, from?: OpenSource): void;
  /** The other group, while its active tab and `group`'s scroll as one. */
  scrollPartner?(group: EditorGroup): EditorGroup | undefined;
}

export interface Tabs {
  /** Fires when a group's active tab changes, before its pane mounts. Unlike
   * an Emitter it does not fire on subscribe: nothing is active until
   * `restore` says so. */
  onActivate(listener: (group: EditorGroup, tab: Tab) => void): () => void;
  /** Fires when the focused tab changes — an activation in the focused
   * group, or focus moving to another group. Whatever follows "the open
   * document" listens here. */
  onFocus(listener: (tab: Tab) => void): () => void;
  /** Fires when a group closes, its last tab gone, before focus moves on. */
  onGroupClosed(listener: (group: EditorGroup) => void): () => void;
  /** Fires when a run's open lands a file in a group, with that group: no
   * one moved the user there, so whatever draws it marks where it went. */
  onOpenedBeside(listener: (group: EditorGroup) => void): () => void;
  /** The open text document's path in `groupId`, or in the focused group
   * without one; undefined for every other kind. A Source mode tab counts:
   * it is an editable file behind a CodeMirror view. */
  activePath(groupId?: string): string | undefined;
  /** The model behind `groupId`'s document tab, or the focused group's
   * without one; undefined for every other kind. A Map lookup, so a per-call
   * read costs nothing and cannot go stale the way a stored copy does when a
   * move re-points the tab. */
  activeDocument(groupId?: string): DocumentModel | undefined;
  /** The pages shown, newest first, those of closed tabs and of earlier
   * sessions included. One may have gone from the space since. */
  recentEntries(): readonly RecentEntry[];
  /** Gives `groupId` focus — a click inside it, say. */
  focusGroup(groupId: string): void;
  /** Puts the group in or out of reading view, saved with its tabs. */
  setReadingView(groupId: string, on: boolean): void;
  /** Puts the group in or out of Source mode, saved with its tabs. */
  setSourceMode(groupId: string, on: boolean): void;
  /** The list changed under the strips — a tab re-pointed by a move, say. */
  listChanged(): void;
  /** A pane wrote where its tab is left onto the tab: the layout saves it. */
  placeChanged(): void;
  switchTo(groupId: string, index: number): Promise<void>;
  /** Closing the tab a group shows goes back to the one it showed before. */
  close(groupId: string, index: number): Promise<void>;
  openNew(groupId: string): Promise<void>;
  /** Shows the focused tab — or `source`, a tab's place in its group — in
   * the other group too, opening that group if there is only one, and gives
   * it focus. A tab only one group may show stays where it is, and a new
   * group starts empty. */
  split(source?: { groupId: string; index: number }): Promise<void>;
  /** Moves a tab to the other group, opening one if there is only one, and
   * gives it focus there: at `at` among its tabs when given (a drop), else
   * beside its current one. A group left with no tab closes. */
  moveToOtherGroup(groupId: string, index: number, at?: number): Promise<void>;
  /** Closes every tab in the group but the one at `index`. */
  closeOthers(groupId: string, index: number): Promise<void>;
  /** Closes every tab in the group, as closing its last one does. */
  closeAll(groupId: string): Promise<void>;
  /** Puts the tab at `index` into slot `to` of its own strip — counting the
   * tabs as the strip showed them, the moved one included. What the group
   * shows stays as it was. */
  reorder(groupId: string, index: number, to: number): void;
  /** Opens `path` in the group beside the focused one, opening that group
   * if there is only one, and gives it focus. */
  openToSide(path: string, options?: OpenOptions): Promise<void>;
  /** Opens `path` in the group beside `groupId`, opening that group if there
   * is only one, and leaves focus where it is: what a run opens beside the
   * document or Flow it came from. A file only one group may show, open
   * behind `groupId`'s tab, moves across. Rejects, naming why, when the file
   * can't be opened. */
  openBeside(path: string, groupId: string): Promise<void>;
  /** Tabs on paths that no longer exist become empty; an active one is
   * re-rendered rather than moved, since a sync isn't a place the user
   * navigated. */
  dropGone(paths: readonly string[]): void;
  /** Re-reads `path` from disk into whatever shows it, discarding the
   * working copy — after the user chose disk over their own unsaved edits.
   * An inactive tab of a kind that holds its copy in the pane re-reads the
   * next time it mounts. */
  reloadPath(path: string): Promise<void>;
  /** Every path an open tab holds a working copy of: each document's, and
   * the file under each group's active tab of a kind that keeps its own copy:
   * a kind only one group may show, or a running Applet. */
  openCopies(): string[];
  /** An Applet's code owns the save revision even when cached in a background tab. */
  hasAppletSource(path: string): boolean;
  /** Re-points every tab at or under `from` to the same place under `to`,
   * in every group, a skill tab by its address. Resolves whether any tab
   * moved. */
  repath(from: string, to: string): boolean;
  /** After a move re-pointed tabs to `to`: a pane showing one that holds its
   * own copy of the file (a flow, table or applet) reads it again at
   * the new path, or its next save writes the old file back. A document's
   * model was re-keyed in place, so its editor and undo history stay. */
  followMove(to: string): Promise<void>;
  /** Drops every tab under a deleted entry — the entry itself, or anything
   * inside a deleted folder — and moves each group's active one somewhere
   * sensible. */
  dropDeleted(path: string): void;
  /** The one dispatcher every tree-entry open goes through — a tree click, a
   * gallery tile, an assistant reveal — so an image is handled the same way
   * from each, and a failed open is reported rather than lost. Opens into
   * the focused group, unless `place` asks for a new tab or the side. */
  openEntry(filePath: string, options?: PlacedOpenOptions): Promise<void>;
  /** The same open, into a new tab right after the current one rather than
   * in its place, so what the tab showed stays: Open in new tab and a file
   * just made both open this way. A file already open still focuses its
   * tab, and a blank current tab is replaced rather than kept beside it. */
  openEntryBeside(filePath: string, options?: OpenOptions): Promise<void>;
  /** A path that didn't come from a rendered row (a reading-view link, a
   * Pragma link): the tree is expanded to it first, and a path the space
   * doesn't hold is reported. A file under another root has no row and opens
   * directly. */
  openSpacePath(path: string, options?: PlacedOpenOptions): Promise<void>;
  /** An assistant's change in a tab of its own beside the focused group's
   * current one, as a version opens, or its tab already open focused. */
  openProposal(change: ChangeView): Promise<void>;
  /** A folder as a gallery. A tab already showing it is focused instead;
   * `place` opens it in a new tab after the current one, or in the group
   * beside, rather than in its place. */
  openFolder(dirPath: string, place?: OpenPlace): Promise<void>;
  /** The same, in the group beside the focused one, as `openToSide` opens
   * a file. A folder may show in both groups, so nothing elsewhere is
   * focused instead. */
  openFolderToSide(dirPath: string): Promise<void>;
  /** A skill's file, by its address, in the focused group as a
   * tree click opens a file, or its tab already open focused. `place`
   * opens it in a new tab after the current one, or in the group beside. One
   * that can't be read opens too, its tab saying why, unless it has gone. */
  openSkill(address: string, place?: OpenPlace): Promise<void>;
  /** A file at the top of the trash, by its name there, in the focused group
   * as a tree click opens a file, or its tab there focused. */
  openTrashed(name: string): Promise<void>;
  /** The names the trash holds now: a tab on a file no longer among them
   * goes blank, as a deleted file's does, and Back and Forward drop it. */
  trashListed(names: ReadonlySet<string>): void;
  /** A file moved out of the trash to `path`: its tabs show it there. */
  movedOutOfTrash(name: string, path: string): void;
  /** Source mode: the running applet's tab becomes its raw source in
   * CodeMirror, an open in the focused group asking for the `code` view. */
  openAppletCode(path: string): Promise<void>;
  /** The reverse: re-fetches and mounts the running iframe. */
  runApplet(path: string): Promise<void>;
  /** Whether the active tab in `groupId`, or in the focused group without
   * one, has a place to go back or forward to. */
  canGo(direction: Direction, groupId?: string): boolean;
  /** Back or Forward in the focused tab: the place opens in its place, by
   * the same rules as any open, so one already open in another tab is
   * focused there instead. */
  go(direction: Direction): Promise<void>;
  /** Fires whenever what Back or Forward would do may have changed. */
  onHistoryChange(listener: () => void): () => void;
  /** Rebuilds the list from the saved layout, reading no file: a document
   * tab reads its own the first time it shows. Runs before the tree takes
   * clicks, so an open from it lands among the restored tabs. Nothing saves
   * the list before it. */
  restore(): void;
  /** Shows each group's restored tab, unless an open or a switch got there
   * first. Must run after the tree has rendered: activation looks each tab's
   * row up to highlight it. Never rejects: a tab that fails to show stops
   * neither the other group's nor the rest of the launch. */
  showRestored(): Promise<void>;
}

// The thin, serializable shape the layout stores — dropping the view
// state none of which survives a reload anyway.
function toLayoutTab(tab: Tab): LayoutTab {
  if (tab.kind === "empty" || tab.kind === "trash") return { kind: "empty" };
  if (isCarriedTab(tab)) return { kind: "empty" };
  if (tab.kind === "skill") return { kind: "skill", path: tab.address };
  if (tab.kind === "document" && tab.place) return { kind: tab.kind, path: tab.path, place: tab.place };
  if (tab.kind === "flow" && tab.viewport) return { kind: tab.kind, path: tab.path, viewport: tab.viewport };
  return { kind: tab.kind, path: tab.path };
}

type DocumentTab = Extract<Tab, { kind: "document" }>;

// The tabs whose file is read whole, with what the server calls it. A
// document's is read here, for its model; every other kind's pane reads its
// own as it mounts.
const FILE_KINDS = {
  document: "text",
  table: "table",
  class: "class",
  flow: "flow",
  canvas: "canvas",
  applet: "applet",
  "applet-source": "applet",
} as const satisfies Partial<Record<Tab["kind"], FileResponse["kind"]>>;

// A skill's comes by a route of its own, which names no kind.
type FileTab = Extract<Tab, { kind: keyof typeof FILE_KINDS | "skill" }>;
const isFileTab = (tab: Tab): tab is FileTab => tab.kind === "skill" || tab.kind in FILE_KINDS;

// What a read of a tab's file came to: no longer waited for, gone, why it
// failed, or the file, undefined for a skill's and for a Flow that waits for
// review.
type TabRead = "stale" | "gone" | { failure: string } | { file: FileResponse | undefined };

// A saved group as it came back: only the tabs that could still be restored,
// with `activeTabIndex` counted among them.
interface RestoredGroup {
  tabs: Tab[];
  activeTabIndex: number;
  readingView: boolean;
  sourceMode: boolean;
  focused: boolean;
}

/** The tab kind `view` asks for, where `path`'s kind has that view. */
function viewKind(path: string, view?: OpenView): "applet-source" | undefined {
  return view === "code" && isAppletFile(path) ? "applet-source" : undefined;
}

/** Whether `path` is the entry at `from` or something that was inside it. */
function under(path: string, from: string): boolean {
  return path === from || path.startsWith(`${from}/`);
}

/** Whether `tab` shows the entry at `from` or something inside it, a skill
 * tab by its address. */
function shownUnder(tab: Tab, from: string): boolean {
  const key = tabCopyKey(tab);
  return key !== undefined && under(key, from);
}

/** Names a tab whose file couldn't be read, as its pill does. */
const couldntOpen = (tab: FileTab) =>
  `Couldn't open “${tab.kind === "skill" ? skillFileLabel(tab.address) : stripExtension(basenameOf(tab.path))}”.`;

/** Whether a saved skill tab's address names a file a skill tab can show. */
function isSkillFile(address: string): boolean {
  try {
    return parseSkillAddress(address).path !== "";
  } catch {
    return false;
  }
}

// A pane of one of these kinds keeps its own copy of the file and saves the
// whole of it, while the save queue holds one base revision per path: two
// such panes on one file would each save over the other's edits, and no
// conflict would be raised. So a file shown this way is in one group at a
// time, and opening it from the other focuses it where it is.
//
// A running Applet saves nothing, so it may run in both groups; its Edit
// code is in one.
const SINGLE_GROUP_KINDS: ReadonlySet<Tab["kind"]> = new Set([
  "table",
  "class",
  "flow",
  "canvas",
  "applet-source",
  "skill",
]);

/** Whether `tab` is a file only one group may show at a time. */
export function inOneGroupOnly(tab: Tab): boolean {
  return SINGLE_GROUP_KINDS.has(tab.kind);
}

// Whether `tab` opens without reading a file a save may still be writing: a
// document already read shows its model's text, and nothing here saves over
// media. Any other pane reads the server as it opens, and one reading ahead
// of a save would show the copy before it, then write its next edit over it.
function showsWithoutSaves(tab: Tab): boolean {
  switch (tab.kind) {
    case "document":
      return !tab.deferred;
    case "empty":
    case "image":
    case "video":
    case "audio":
    case "pdf":
    case "lut":
      return true;
    default:
      return false;
  }
}

const MAX_GROUPS = 2;
// A pane writes its tab's place each time a scroll or the caret settles,
// which while typing is every pause, and each save rewrites the whole layout
// on disk: a place goes out at most this often, or sooner with any other
// save of the tabs, which carries every place.
const PLACE_SAVE_MS = 5_000;

export function createTabs(deps: TabsDeps): Tabs {
  const activateListeners = new Set<(group: EditorGroup, tab: Tab) => void>();
  const focusListeners = new Set<(tab: Tab) => void>();
  const closeListeners = new Set<(group: EditorGroup) => void>();
  const besideListeners = new Set<(group: EditorGroup) => void>();
  const historyListeners = new Set<() => void>();

  // Bumped on every open into a group and re-checked after each open's own
  // awaits: two opens started moments apart can resolve in either order, and
  // without this guard the stale one would win, switching the pane back to
  // what had already been replaced.
  //
  // Per group, so an open landing in one group never cancels one still
  // loading in the other; and never current once its group has closed.
  const openTokens = new Map<string, number>();
  function nextToken(group: EditorGroup): number {
    const token = (openTokens.get(group.id) ?? 0) + 1;
    openTokens.set(group.id, token);
    return token;
  }
  const alive = (group: EditorGroup) => workspace.groupById(group.id) === group;
  const isCurrent = (group: EditorGroup, token: number) => alive(group) && openTokens.get(group.id) === token;

  const activeTabOf = workspace.activeTabOf;

  // The next try at the file of the tab a group shows, after one that failed;
  // `now` makes it at once.
  const rereads = new Map<string, { timer: ReturnType<typeof setTimeout>; now(): Promise<void> }>();
  function stopRereading(group: EditorGroup): void {
    clearTimeout(rereads.get(group.id)?.timer);
    rereads.delete(group.id);
  }

  // Bumped each time a group shows a tab. A mount that fails late checks it:
  // the user may have left the tab and come back, and its pane be up by then.
  const showings = new WeakMap<EditorGroup, number>();
  function stillShown(group: EditorGroup, tab: Tab): () => boolean {
    const showing = showings.get(group);
    return () => alive(group) && showings.get(group) === showing && activeTabOf(group) === tab;
  }

  // When each of a group's tabs was last shown, matched to it by position: a
  // replacement, a rename and a delete each put a new object in a tab that is
  // still the same one to the user. So a tab is added, taken out or shown only
  // through the functions below, which keep the two lists in step.
  const shownAt = new WeakMap<EditorGroup, number[]>();
  let shows = 0;

  function shownIn(group: EditorGroup): number[] {
    const shown = Array.from(group.tabs, (_, index) => shownAt.get(group)?.[index] ?? 0);
    shownAt.set(group, shown);
    return shown;
  }

  function insertTab(group: EditorGroup, at: number, tab: Tab): void {
    shownIn(group).splice(at, 0, 0);
    group.tabs.splice(at, 0, tab);
  }

  function removeTab(group: EditorGroup, at: number): void {
    shownIn(group).splice(at, 1);
    group.tabs.splice(at, 1);
  }

  function setActive(group: EditorGroup, index: number): void {
    group.activeTabIndex = index;
    shownIn(group)[index] = ++shows;
  }

  // Once the active tab, at `was`, is taken out: the tab shown before it, or
  // the one now in its slot when none has been shown since launch.
  function setActiveAfter(group: EditorGroup, was: number): void {
    const shown = shownIn(group);
    const latest = Math.max(...shown);
    setActive(group, latest > 0 ? shown.indexOf(latest) : Math.min(was, group.tabs.length - 1));
  }

  function activePath(groupId?: string): string | undefined {
    const group = groupId === undefined ? workspace.focusedGroup() : workspace.groupById(groupId);
    const tab = group && activeTabOf(group);
    return tab?.kind === "document" || tab?.kind === "applet-source" ? tab.path : undefined;
  }

  function activeDocument(groupId?: string): DocumentModel | undefined {
    const group = groupId === undefined ? workspace.focusedGroup() : workspace.groupById(groupId);
    const tab = group && activeTabOf(group);
    return tab?.kind === "document" ? deps.documents.get(tab.path) : undefined;
  }

  // A failed save costs only what the next load restores. One made before the
  // kept tabs are back would cost them all: it writes the list whole.
  let restored = false;
  let placeTimer: ReturnType<typeof setTimeout> | undefined;
  const saveGroups = savedInOrder(() => {
    clearTimeout(placeTimer);
    placeTimer = undefined;
    if (!restored) return Promise.resolve();
    const groups = workspace.groups();
    const saved: LayoutGroup[] = groups.map((group) => ({
      tabs: group.tabs.map(toLayoutTab),
      activeTabIndex: group.activeTabIndex,
      readingView: group.readingView,
      sourceMode: group.sourceMode,
    }));
    return deps.saveGroups(saved, groups.indexOf(workspace.focusedGroup()), [...recent]);
  });

  function placeChanged(): void {
    placeTimer ??= setTimeout(saveGroups, PLACE_SAVE_MS);
  }

  // The one place every mutation of a list or an active index funnels
  // through to redraw the strips, so persisting here needs no call site of
  // its own.
  function listChanged(): void {
    for (const group of workspace.groups()) deps.renderStrip(group);
    saveGroups();
    for (const listener of historyListeners) listener();
  }

  // Every tab's history, rewritten after a move or a delete: those change
  // places a tab holds without replacing the tab itself.
  function rewriteHistories(rewrite: (history: TabHistory, tab: Tab) => TabHistory): void {
    for (const group of workspace.groups()) {
      for (const tab of group.tabs) if (tab.history) tab.history = rewrite(tab.history, tab);
    }
    for (const listener of historyListeners) listener();
  }

  let recent: readonly RecentEntry[] = [];
  function remember(tab: Tab): void {
    const path = isCarriedTab(tab) ? undefined : tabCopyKey(tab);
    if (path === undefined) return;
    recent = withOpened(recent, { path, type: tab.kind === "gallery" ? "directory" : "file", openedAt: Date.now() });
  }

  function forget(gone: (path: string) => boolean): boolean {
    const before = recent;
    recent = withoutGone(recent, gone);
    return recent !== before;
  }

  function announce(group: EditorGroup, tab: Tab): void {
    remember(tab);
    follow(group, tab);
  }

  // What follows the open tab, told of it alone: a file that comes in late was
  // counted among the recent pages when its tab showed.
  function follow(group: EditorGroup, tab: Tab): void {
    stopRereading(group);
    showings.set(group, (showings.get(group) ?? 0) + 1);
    for (const listener of activateListeners) listener(group, tab);
    if (group === workspace.focusedGroup()) for (const listener of focusListeners) listener(tab);
  }

  function announceFocus(): void {
    const tab = workspace.activeTab();
    remember(tab);
    for (const listener of focusListeners) listener(tab);
  }

  function focusGroup(groupId: string): void {
    const group = workspace.groupById(groupId);
    if (!group || group === workspace.focusedGroup()) return;
    workspace.setFocusedGroup(groupId);
    announceFocus();
    listChanged();
  }

  // A new group shows its empty tab at once, so its chrome is applied before
  // anything opens into it — an open that fails still leaves a sane group.
  async function addGroup(): Promise<EditorGroup> {
    const group = workspace.addGroup();
    await renderActive(group);
    return group;
  }

  // Focus leaving with the group lands on its neighbour, and is announced
  // like any other move, or what follows the focus keeps the closed tab.
  function removeGroup(group: EditorGroup): void {
    const hadFocus = group === workspace.focusedGroup();
    openTokens.delete(group.id);
    stopRereading(group);
    workspace.removeGroup(group.id);
    for (const listener of closeListeners) listener(group);
    if (hadFocus) announceFocus();
    listChanged();
  }

  // The group beside `group`, opened if there is none: with at most two, the
  // other group is always the side.
  async function sideGroupOf(group: EditorGroup): Promise<EditorGroup> {
    return workspace.groups().find((other) => other !== group) ?? addGroup();
  }

  // Opens `tab` as `group`'s *current* tab — replacing whatever is at its
  // active index in place, or creating the very first tab if none exists
  // yet. This is what a tree click means (docs/architecture.md, Files and views): it
  // never creates a tab of its own; only "+" does. The tab being replaced is
  // discarded outright, and a document's model reference goes with it.
  //
  // `beside` is for the opens that add a tab rather than replace one: the
  // new tab goes right after the current one, which is left as it was.
  //
  // A replacement records the place it replaced on the tab's history, unless
  // it is Back or Forward arriving (`arrival`), which brings the history the
  // step worked out instead.
  function activate(group: EditorGroup, tab: Tab, beside = false, arrival?: Step): void {
    const tabsList = group.tabs;
    if (tabsList.length === 0) {
      insertTab(group, 0, tab);
      setActive(group, 0);
    } else if (beside) {
      const index = group.activeTabIndex + 1;
      insertTab(group, index, tab);
      setActive(group, index);
    } else {
      const outgoing = tabsList[group.activeTabIndex];
      if (outgoing) releaseModel(outgoing);
      tabsList[group.activeTabIndex] = tab;
      const history = arrival ? arrival.history : outgoing && historyAfter(outgoing, tab);
      if (outgoing) outgoing.history = undefined; // a place in a history holds none of its own
      if (history) tab.history = history;
      // Back lands where the place was left, not at its top.
      if (arrival && "scrollTop" in arrival.to && (tab.kind === "document" || tab.kind === "applet-source")) {
        tab.scrollTop = arrival.to.scrollTop;
      }
      if (arrival?.to.kind === "document" && tab.kind === "document") {
        tab.readingScrollTop = arrival.to.readingScrollTop;
      }
    }
    announce(group, tab);
    listChanged();
  }

  // Puts `tab` at `at` among the group's tabs as its active one: where a
  // dragged tab was dropped. A group holding only a blank tab takes it in
  // place of the blank, which held the place of nothing.
  function insertAt(group: EditorGroup, tab: Tab, at: number): void {
    if (group.tabs.length === 1 && group.tabs[0].kind === "empty") {
      group.tabs[0] = tab;
      setActive(group, 0);
    } else {
      const index = Math.min(Math.max(at, 0), group.tabs.length);
      insertTab(group, index, tab);
      setActive(group, index);
    }
    announce(group, tab);
    listChanged();
  }

  // Renders whatever tab now sits at the group's active index — the async
  // half of switching. The group's own stale-open guard covers a switch
  // mid-load. A file found gone empties its tab, with an alert unless `report`
  // is off.
  async function renderActive(group: EditorGroup, report = true): Promise<void> {
    if (!alive(group)) return;
    const tab = activeTabOf(group);
    if (tab.kind === "document" && tab.deferred) return showDeferred(group, tab, report);
    announce(group, tab);
    listChanged();
    await mountShown(group, tab, report);
  }

  // Mounts the pane of the tab `group` shows, with no file in hand. A pane
  // that reads its own gives way to the reason when it can't.
  async function mountShown(group: EditorGroup, tab: Tab, report = true): Promise<void> {
    const wanted = stillShown(group, tab);
    try {
      await deps.mount(group, tab);
    } catch (error: unknown) {
      if (tab.kind === "document" || !isFileTab(tab)) throw error;
      await showRead(group, tab, await readAfterThrow(error, tab, wanted, report), report);
    }
  }

  // A file is open in at most one tab per group, whatever view shows it: a
  // running applet and its Source mode are one file, and the tab
  // already holding it is where its unsaved edits live. A blank tab gets no
  // exception. A second view of one file is a split, never a second tab.
  //
  // `path` may be a skill's address: no other tab holds a path the tree hides.
  function tabShowing(group: EditorGroup, path: string): number {
    return group.tabs.findIndex((tab) => !isCarriedTab(tab) && tabCopyKey(tab) === path);
  }

  // A tab in a group other than `except` showing `path` the way only one
  // group may (see SINGLE_GROUP_KINDS): as an ordinary open shows it, or as
  // `kind`. An ordinary open never shows Source mode, so the code open in one
  // group never stops its Applet running in another.
  function heldElsewhere(
    path: string,
    except?: EditorGroup,
    kind?: "applet-source",
  ): { group: EditorGroup; index: number } | undefined {
    for (const group of workspace.groups()) {
      if (group === except) continue;
      const index = group.tabs.findIndex(
        (tab) =>
          tabCopyKey(tab) === path &&
          SINGLE_GROUP_KINDS.has(tab.kind) &&
          (kind === undefined ? tab.kind !== "applet-source" : tab.kind === kind),
      );
      if (index !== -1) return { group, index };
    }
    return undefined;
  }

  function appletSource(path: string) {
    if (!isAppletFile(path)) return undefined;
    const held = heldElsewhere(path, undefined, "applet-source");
    if (!held) return undefined;
    const tab = held.group.tabs[held.index];
    if (tab.kind === "applet-source" && (tab.state || held.index === held.group.activeTabIndex)) return tab;
    return undefined;
  }

  // Counts the switches in each group that landed without waiting for a save.
  const promptSwitches = new WeakMap<EditorGroup, number>();

  async function switchToIndex(group: EditorGroup, index: number): Promise<void> {
    if (index === group.activeTabIndex) {
      // The tab already active may still be waiting for its file: for the next
      // try at it, or on a read an open taking the group's race token has just
      // dropped. It is read again here, or its pane stays blank.
      const tab = activeTabOf(group);
      const waiting = rereads.get(group.id);
      if (waiting) await waiting.now();
      else if (tab.kind === "document" && tab.deferred) await showDeferred(group, tab);
      return;
    }
    const saved = deps.flush();
    const before = promptSwitches.get(group) ?? 0;
    if (showsWithoutSaves(group.tabs[index])) promptSwitches.set(group, before + 1);
    else {
      await saved;
      // A later switch that had nothing to wait for has the group by now.
      if (!alive(group) || (promptSwitches.get(group) ?? 0) !== before) return;
    }
    setActive(group, index);
    await renderActive(group);
  }

  // The server never hands over a Flow that waits for review: its tab opens
  // on the pane's own word for that, with no file.
  function loadForTab(path: string): Promise<FileResponse | undefined> {
    return deps.loadFile(path).catch((error: unknown) => {
      if (isFlowFile(path) && error instanceof ApiError && error.status === 409) return undefined;
      throw error;
    });
  }

  async function openFile(
    group: EditorGroup,
    filePath: string,
    token: number,
    beside: boolean,
    arrival?: Step,
    view?: OpenView,
  ): Promise<void> {
    if (isCanvasFile(filePath)) void loadCanvasFormat();
    await deps.flush();

    const file = await loadForTab(filePath);
    if (!isCurrent(group, token)) return; // a newer open has since started — this response lost the race

    if (!file || file.kind === "flow") {
      activate(group, { kind: "flow", path: file?.path ?? filePath }, beside, arrival);
      await deps.mount(group, activeTabOf(group), file);
      return;
    }

    if (file.kind === "table") {
      activate(group, { kind: "table", path: file.path }, beside, arrival);
      await deps.mount(group, activeTabOf(group), file);
      return;
    }

    if (file.kind === "applet") {
      activate(group, { kind: viewKind(file.path, view) ?? "applet", path: file.path }, beside, arrival);
      await deps.mount(group, activeTabOf(group), file);
      return;
    }

    if (file.kind === "class") {
      activate(group, { kind: "class", path: file.path }, beside, arrival);
      await deps.mount(group, activeTabOf(group), file);
      return;
    }

    if (file.kind === "canvas") {
      activate(group, { kind: "canvas", path: file.path }, beside, arrival);
      await deps.mount(group, activeTabOf(group), file);
      return;
    }

    // The tab takes its reference on the model before activate releases the
    // outgoing tab's, so re-opening the same file keeps its working copy.
    deps.documents.adopt(file);
    activate(group, { kind: "document", path: file.path, documentType: file.documentType }, beside, arrival);
    await deps.mount(group, activeTabOf(group), file);
  }

  async function openFolderIn(group: EditorGroup, dirPath: string, beside = false, arrival?: Step): Promise<void> {
    const token = nextToken(group);
    const open = tabShowing(group, dirPath);
    if (open !== -1) return switchToIndex(group, open);
    await deps.flush();
    if (!isCurrent(group, token)) return;
    if (isLibraryPath(dirPath)) await ensureLibraryPermissions();
    activate(group, { kind: "gallery", path: dirPath }, beside && activeTabOf(group).kind !== "empty", arrival);
    await deps.mount(group, activeTabOf(group));
  }

  async function openFolderToSide(dirPath: string): Promise<void> {
    const target = await sideGroupOf(workspace.focusedGroup());
    if (!alive(target)) return;
    focusGroup(target.id);
    await openFolderIn(target, dirPath, true);
  }

  const openFolder = (dirPath: string, place?: OpenPlace) =>
    place === "side" ? openFolderToSide(dirPath) : openFolderIn(workspace.focusedGroup(), dirPath, place === "tab");

  // No /api/file round trip: there is no text to fetch, just a path for the
  // pane to read the bytes of.
  async function openMedia(
    group: EditorGroup,
    kind: "image" | "video" | "audio" | "pdf" | "lut",
    filePath: string,
    token: number,
    beside: boolean,
    arrival?: Step,
  ): Promise<void> {
    await deps.flush();
    if (!isCurrent(group, token)) return; // a newer open has since started — this response lost the race

    activate(group, { kind, path: filePath }, beside, arrival);
    await deps.mount(group, activeTabOf(group));
  }

  // Beside what the group shows, never in its place: a version is read
  // against its file. One tab per version, and the file's own tab stays its
  // file's, so restoring from the version lands on the file.
  async function openVersion(group: EditorGroup, filePath: string, version: HistoryVersion): Promise<void> {
    const open = group.tabs.findIndex(
      (tab) => tab.kind === "version" && tab.path === filePath && tab.version.id === version.id,
    );
    if (open !== -1) return switchToIndex(group, open);
    const token = nextToken(group);
    await deps.flush();
    if (!isCurrent(group, token)) return;
    activate(group, { kind: "version", path: filePath, version }, activeTabOf(group).kind !== "empty");
    await deps.mount(group, activeTabOf(group));
  }

  async function openProposal(group: EditorGroup, change: ChangeView): Promise<void> {
    const open = group.tabs.findIndex((tab) => tab.kind === "proposal" && tab.change === change);
    if (open !== -1) return switchToIndex(group, open);
    const token = nextToken(group);
    await deps.flush();
    if (!isCurrent(group, token)) return;
    activate(group, { kind: "proposal", path: change.path, change }, activeTabOf(group).kind !== "empty");
    await deps.mount(group, activeTabOf(group));
  }

  // Every caller fires this with `void`, so a rejection left unhandled would
  // vanish as a silent no-op instead of telling the user their click did
  // nothing — hence the catch rather than a thrown error.
  async function openEntryIn(
    group: EditorGroup,
    filePath: string,
    beside: boolean,
    arrival?: Step,
    { from, view, version }: OpenOptions = {},
  ): Promise<void> {
    if (version) return openVersion(group, filePath, version);
    // Before the race token, so it never cancels an open still loading.
    if (!hasKnownKind(filePath)) return deps.openElsewhere(filePath, from);
    try {
      // A skill's file opens in its own kind of tab whoever asks: the general
      // file routes refuse a hidden entry.
      if (isSkillAddress(filePath)) await openSkillIn(group, filePath, arrival, beside);
      else await openKnownIn(group, filePath, beside, arrival, view);
    } catch (error: unknown) {
      deps.notify(error instanceof Error ? error.message : `Failed to open "${filePath}".`);
    }
  }

  // A tab from `from` into the other group, opening one if there is only
  // one: at `at` among its tabs when given (a drop), else beside its current
  // one. A group left with no tab closes. `focus` is false for a run's move,
  // which must leave the user in the document they clicked in.
  async function moveTab(from: EditorGroup, tab: Tab, at: number | undefined, focus: boolean): Promise<void> {
    // Read before it goes, as the other group mounts it at once.
    if (tab.kind === "document" && tab.deferred) {
      const read = await readTab(tab, () => alive(from) && from.tabs.includes(tab), true);
      if (read === "stale") return;
      if (read === "gone") return emptyGone(from, tab);
      if ("failure" in read) return deps.notify(`${couldntOpen(tab)} ${read.failure}`);
    }
    await deps.flush();
    const target = await sideGroupOf(from);
    const was = from.tabs.indexOf(tab);
    if (!alive(target) || !alive(from) || was === -1) return;

    const wasActive = was === from.activeTabIndex;
    removeTab(from, was);
    if (!wasActive && was < from.activeTabIndex) from.activeTabIndex--;
    // Settled before the tab mounts again, so the pane leaving it writes
    // its view state back first, not over the new pane's.
    if (from.tabs.length === 0) removeGroup(from);
    else if (wasActive) {
      setActiveAfter(from, was);
      await renderActive(from);
    }
    if (!alive(target)) return;
    // A Source mode state is the old pane's, wired to its saves: the new
    // pane reads the file again instead. A document's is rebuilt anyway.
    if (tab.kind === "applet-source" || tab.kind === "skill") tab.state = undefined;

    nextToken(target); // an open still loading there must not land over it
    if (focus) focusGroup(target.id);
    const key = isCarriedTab(tab) ? undefined : tabCopyKey(tab);
    const open = key === undefined ? -1 : tabShowing(target, key);
    if (open !== -1) {
      releaseModel(tab);
      await switchToIndex(target, open);
      listChanged();
      return;
    }
    if (at === undefined) activate(target, tab, activeTabOf(target).kind !== "empty");
    else insertAt(target, tab, at);
    await mountShown(target, tab);
  }

  // The open itself, its failure thrown: a run's open fails the node that
  // asked for it, where any other open reports it.
  async function openKnownIn(
    group: EditorGroup,
    filePath: string,
    beside: boolean,
    arrival?: Step,
    view?: OpenView,
  ): Promise<void> {
    const token = nextToken(group);
    const kind = viewKind(filePath, view);
    // The code already open in the other group is where Source mode goes,
    // even from a running tab of its own here: converted, that tab would be
    // a second Source mode, saving over the first's edits.
    const held = heldElsewhere(filePath, group, kind);
    if (kind && held) {
      focusGroup(held.group.id);
      return await switchToIndex(held.group, held.index);
    }
    const open = tabShowing(group, filePath);
    if (open !== -1) {
      await switchToIndex(group, open);
      if (kind) await showApplet(group, kind, token);
      return;
    }
    if (held) {
      focusGroup(held.group.id);
      return await switchToIndex(held.group, held.index);
    }
    // A library tab's editability comes from its registry entry, so that
    // has to be known before the tab renders rather than a moment after,
    // or the pane opens locked and then silently unlocks itself.
    if (isLibraryPath(filePath)) await ensureLibraryPermissions();
    const media = rawTabKind(filePath);
    await (media
      ? openMedia(group, media, filePath, token, beside, arrival)
      : openFile(group, filePath, token, beside, arrival, view));
  }

  // A note opened in place on either side of a pair that scrolls as one
  // opens on the other side too, in that side's own mode, so the pair holds
  // (docs/architecture.md, Files and views). Anything else, or a note only ever read,
  // leaves the other side as it was, as does that side moving on while this
  // open loads.
  async function openInPlace(
    group: EditorGroup,
    filePath: string,
    arrival?: Step,
    options?: OpenOptions,
  ): Promise<void> {
    const partner = deps.scrollPartner?.(group);
    const partnerTab = partner ? activeTabOf(partner) : undefined;
    await openEntryIn(group, filePath, false, arrival, options);
    if (!partner || !partnerTab || !alive(partner) || activeTabOf(partner) !== partnerTab) return;
    const tab = activeTabOf(group);
    if (tab.kind !== "document" || isReadOnlyTab(tab)) return;
    if (partnerTab.kind === "document" && partnerTab.path === tab.path) return;
    await openEntryIn(partner, tab.path, false);
  }

  const openBeside = (filePath: string, options?: OpenOptions) => {
    const group = workspace.focusedGroup();
    return openEntryIn(group, filePath, activeTabOf(group).kind !== "empty", undefined, options);
  };

  async function openToSide(path: string, options: OpenOptions = {}): Promise<void> {
    // Before a side group opens for it, or a new group would be left empty.
    if (!hasKnownKind(path)) return deps.openElsewhere(path, options.from);
    const held = heldElsewhere(path, undefined, viewKind(path, options.view));
    if (held) {
      focusGroup(held.group.id);
      return switchToIndex(held.group, held.index);
    }
    const target = await sideGroupOf(workspace.focusedGroup());
    if (!alive(target)) return;
    focusGroup(target.id);
    await openEntryIn(target, path, activeTabOf(target).kind !== "empty", undefined, options);
  }

  const openEntry = (filePath: string, { place, ...options }: PlacedOpenOptions = {}) => {
    if (place === "side") return openToSide(filePath, options);
    if (place === "tab") return openBeside(filePath, options);
    return openInPlace(workspace.focusedGroup(), filePath, undefined, options);
  };

  // A step opens its place the way that place was first opened. A Find
  // Context answer comes back from the history itself, having no file to
  // fetch it from.
  async function go(direction: Direction): Promise<void> {
    const group = workspace.focusedGroup();
    const arrival = step(activeTabOf(group), direction);
    if (!arrival) return;
    const { to } = arrival;
    if (to.kind === "gallery") return openFolderIn(group, to.path, false, arrival);
    if (to.kind === "skill") return openSkillIn(group, to.address, arrival);
    if (to.kind === "trash") return openTrashedIn(group, to.name, arrival);
    if (!isCarriedTab(to)) return openInPlace(group, to.path, arrival);
    const token = nextToken(group);
    await deps.flush();
    if (!isCurrent(group, token)) return;
    activate(group, { ...to, history: undefined }, false, arrival);
    await deps.mount(group, activeTabOf(group));
  }

  // As a tree click opens a file: in place of the group's tab, or the tab
  // already showing it focused, in either group, as it is in one only. The
  // file is asked for first: one that has gone must not take that tab's place.
  async function openSkillIn(group: EditorGroup, address: string, arrival?: Step, beside = false): Promise<void> {
    const held = heldElsewhere(address, group);
    if (held) {
      focusGroup(held.group.id);
      return switchToIndex(held.group, held.index);
    }
    const open = tabShowing(group, address);
    if (open !== -1) return switchToIndex(group, open);
    const token = nextToken(group);
    await deps.flush();
    const tab: FileTab = { kind: "skill", address };
    const read = await readTab(tab, () => isCurrent(group, token), true);
    if (typeof read === "string") return;
    activate(group, tab, beside, arrival);
    await showRead(group, tab, read, true);
  }

  // A trashed file saves nothing, so it may show in both groups.
  async function openTrashedIn(group: EditorGroup, name: string, arrival?: Step): Promise<void> {
    const open = group.tabs.findIndex((tab) => tab.kind === "trash" && tab.name === name);
    if (open !== -1) return switchToIndex(group, open);
    const token = nextToken(group);
    await deps.flush();
    if (!isCurrent(group, token)) return;
    activate(group, { kind: "trash", name }, false, arrival);
    await deps.mount(group, activeTabOf(group));
  }

  // What a split brings along: the same file in `target`, in a new tab
  // unless the group shows only a blank one.
  async function showIn(target: EditorGroup, tab: Exclude<Tab, { kind: "empty" | "skill" | "trash" }>): Promise<void> {
    const beside = activeTabOf(target).kind !== "empty";
    if (tab.kind === "gallery" || isCarriedTab(tab)) {
      const open = tabShowing(target, tab.path);
      if (open !== -1 && tab.kind === "gallery") return switchToIndex(target, open);
      const token = nextToken(target);
      await deps.flush();
      if (!isCurrent(target, token)) return;
      activate(target, { ...tab, history: undefined }, beside); // a second view starts with no way back
      return deps.mount(target, activeTabOf(target));
    }
    return openEntryIn(target, tab.path, beside);
  }

  // Swaps the group's active tab, an Applet's, for its other view in place,
  // rather than opening a second tab on the same file. Flushed first, so the
  // code's queued edit is on disk before the running view reads it.
  async function showApplet(group: EditorGroup, kind: "applet" | "applet-source", token: number): Promise<void> {
    const tab = activeTabOf(group);
    if (tab.kind === "empty" || tab.kind === "skill" || tab.kind === "trash" || tab.kind === kind) return;
    await deps.flush();
    const file = await deps.loadFile(tab.path);
    if (!isCurrent(group, token) || file.kind !== "applet") return;
    activate(group, { kind, path: file.path });
    await deps.mount(group, activeTabOf(group), file);
  }

  // Each group's active tab as restore left it: a group whose tab differs by
  // the time the tree is drawn was reached by an open or a switch first.
  let launched: { group: EditorGroup; tab: Tab }[] = [];

  // Reconstructs one persisted tab, reading no file: a document comes back
  // deferred and reads its own the first time it shows, so a launch reads only
  // what the groups show however many tabs were saved; every other kind is
  // re-derived when activated. Undefined for a malformed record, or a document
  // renamed to a type Pragma can't open, so one bad entry can't fail the restore.
  function restoreOne(entry: LayoutTab): Tab | undefined {
    if (entry.kind === "empty") return { kind: "empty" };
    // The one kind whose path may be "": a gallery of the space's root.
    if (entry.kind === "gallery" && entry.path !== undefined) return { kind: "gallery", path: entry.path };
    if (!entry.path) return undefined;
    const path = entry.path;

    // A plain switch, not `{ kind: entry.kind, path }` — TS won't carry a
    // variable-typed `kind` back into a discriminated union's members.
    switch (entry.kind) {
      // A saved corkboard tab shows its folder as a gallery.
      case "corkboard":
        return { kind: "gallery", path };
      case "image":
        return { kind: "image", path };
      case "video":
        return { kind: "video", path };
      case "audio":
        return { kind: "audio", path };
      case "pdf":
        return { kind: "pdf", path };
      case "lut":
        return { kind: "lut", path };
      case "table":
        return { kind: "table", path };
      case "class":
        return { kind: "class", path };
      case "flow": {
        const viewport = readTabViewport(entry.viewport);
        return viewport ? { kind: "flow", path, viewport } : { kind: "flow", path };
      }
      case "canvas":
        return { kind: "canvas", path };
      case "applet":
        return { kind: "applet", path };
      case "applet-source":
        return { kind: "applet-source", path };
      case "skill":
        return isSkillFile(path) ? { kind: "skill", address: path } : undefined;
    }

    if (!hasKnownKind(path)) return undefined;
    const tab: DocumentTab = { kind: "document", path, documentType: documentTypeFor(path), deferred: true };
    const place = readTabPlace(entry.place);
    if (place) tab.place = place;
    return tab;
  }

  // What a request that failed says of a tab's file. Only the server's word
  // that nothing is there means gone. Any other failure, a server that is
  // starting or a drive unplugged, says nothing about the file, and emptying
  // its tab for one would lose the tab.
  function failedRead(error: unknown, report: boolean): "gone" | { failure: string } {
    if (!(error instanceof ApiError && error.status === 404)) return { failure: requestFailure(error) };
    if (report) deps.notify(error.message);
    return "gone";
  }

  // Reads the file of a tab, the read an open makes. A deferred one takes its
  // reference on its model if `wanted` still holds once the file is in.
  async function readTab(tab: FileTab, wanted: () => boolean, report: boolean): Promise<TabRead> {
    let file: FileResponse | undefined;
    try {
      if (tab.kind === "skill") await deps.loadSkillFile(tab.address);
      else file = await loadForTab(tab.path);
    } catch (error: unknown) {
      return wanted() ? failedRead(error, report) : "stale";
    }
    if (!wanted()) return "stale";
    if (file && tab.kind !== "skill" && file.kind !== FILE_KINDS[tab.kind]) return "gone";
    // Not deferred any more when another show read it meanwhile.
    if (file?.kind === "text" && tab.kind === "document" && tab.deferred) {
      deps.documents.adopt(file);
      tab.deferred = undefined;
    }
    return { file };
  }

  // What `error`, thrown by a pane as it mounted, says of its tab's file. The
  // server's refusal is an answer. A request nothing answers throws the same
  // kind of error as a fault of the pane's own, so the file is asked for once
  // more, to tell the two apart.
  async function readAfterThrow(
    error: unknown,
    tab: FileTab,
    wanted: () => boolean,
    report: boolean,
  ): Promise<TabRead> {
    if (!wanted()) return "stale";
    return error instanceof ApiError ? failedRead(error, report) : readTab(tab, wanted, report);
  }

  // An open or a switch that starts while the file loads wins. The tab is
  // announced only once its model is in, as an open is, or with none if the
  // read failed: whatever follows the open document reads the model then.
  async function showDeferred(group: EditorGroup, tab: DocumentTab, report = true): Promise<void> {
    const token = nextToken(group);
    listChanged(); // the strip moves now; the pane follows once the file is in
    const read = await readTab(tab, () => isCurrent(group, token) && activeTabOf(group) === tab, report);
    if (typeof read === "object") {
      announce(group, tab);
      listChanged();
    }
    await showRead(group, tab, read, report);
  }

  // Shows what a read of the file of the tab `group` shows came to: its pane,
  // or why it couldn't be read, `tries` being those made again since the
  // first. A tab whose file has gone becomes empty, as a deleted file's does.
  async function showRead(group: EditorGroup, tab: FileTab, read: TabRead, report: boolean, tries = 0): Promise<void> {
    if (read === "stale") return;
    if (read === "gone") return emptyGone(group, tab);
    if ("failure" in read) return reread(group, tab, read.failure, tries);
    const wanted = stillShown(group, tab);
    try {
      await deps.mount(group, tab, read.file);
    } catch (error: unknown) {
      if (tab.kind === "document") throw error;
      // What a pane asks for beside its file, as a Class does its rows, counts
      // as the file does. Where the file can still be read, the fault is the
      // pane's own, and another try would only repeat it.
      const again = await readAfterThrow(error, tab, wanted, report);
      if (typeof again === "object" && "file" in again) throw error;
      await showRead(group, tab, again, report, tries);
    }
  }

  // Says why the shown tab's file couldn't be read, and tries again until it
  // comes or turns out to have gone, or the group shows something else. A try
  // takes no race token: an open still loading into the group is what the
  // user asked for last, and must land over it.
  function reread(group: EditorGroup, tab: FileTab, failure: string, tries: number): void {
    stopRereading(group);
    deps.showReadFailure(group, { title: `${couldntOpen(tab)} Trying again…`, message: failure });
    const again = async (asked: boolean) => {
      const read = await readTab(tab, stillShown(group, tab), asked);
      if (typeof read === "object" && "file" in read) {
        follow(group, tab);
        listChanged();
      }
      await showRead(group, tab, read, asked, asked ? 0 : tries + 1);
    };
    rereads.set(group.id, { timer: setTimeout(again, retryDelayFor(tries), false), now: () => again(true) });
  }

  async function emptyGone(group: EditorGroup, tab: FileTab): Promise<void> {
    if (emptyTabs(group, (other) => other === tab).activeAffected) await renderActive(group);
    else listChanged();
  }

  // A document tab holds one reference on its model, but a deferred one holds
  // none: releasing for it would take another tab's reference on the same
  // file, and the last release flushes and forgets a model still on screen.
  function releaseModel(tab: Tab): void {
    if (tab.kind === "document" && !tab.deferred) void deps.documents.release(tab.path);
  }

  // Empties every tab `gone` matches, releasing documents, and reports
  // whether the group's active tab was among them.
  function emptyTabs(group: EditorGroup, gone: (tab: Exclude<Tab, { kind: "empty" }>) => boolean) {
    let activeAffected = false;
    let anyAffected = false;
    group.tabs.forEach((tab, index) => {
      // A deleted file's version stays open, as what brings the file back,
      // and so does an assistant's change to it, to say what became of it.
      if (tab.kind === "empty" || tab.kind === "version" || tab.kind === "proposal" || !gone(tab)) return;
      releaseModel(tab);
      group.tabs[index] = { kind: "empty", history: tab.history };
      anyAffected = true;
      if (index === group.activeTabIndex) activeAffected = true;
    });
    return { activeAffected, anyAffected };
  }

  return {
    onActivate(listener) {
      activateListeners.add(listener);
      return () => activateListeners.delete(listener);
    },
    onFocus(listener) {
      focusListeners.add(listener);
      return () => focusListeners.delete(listener);
    },
    onGroupClosed(listener) {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    onOpenedBeside(listener) {
      besideListeners.add(listener);
      return () => besideListeners.delete(listener);
    },
    activePath,
    activeDocument,
    recentEntries: () => recent,
    focusGroup,
    listChanged,
    placeChanged,

    setReadingView(groupId, on) {
      const group = workspace.groupById(groupId);
      if (!group || group.readingView === on) return;
      group.readingView = on;
      saveGroups();
    },

    setSourceMode(groupId, on) {
      const group = workspace.groupById(groupId);
      if (!group || group.sourceMode === on) return;
      group.sourceMode = on;
      saveGroups();
    },

    // Never replaces or creates a tab — just moves the group's active index.
    async switchTo(groupId, index) {
      const group = workspace.groupById(groupId);
      if (group) await switchToIndex(group, index);
    },

    // Closing a group's last tab closes the group, unless it is the only
    // one: that never goes to zero, and gets a fresh empty tab, the same as
    // "+" produces. Closing an inactive tab only drops it from the strip;
    // the active pane is untouched.
    async close(groupId, index) {
      const group = workspace.groupById(groupId);
      if (!group) return;
      await deps.flush();
      const wasActive = index === group.activeTabIndex;
      const closed = group.tabs[index];
      removeTab(group, index);
      if (closed) releaseModel(closed);

      if (group.tabs.length === 0 && workspace.groups().length > 1) {
        removeGroup(group);
        return;
      }
      if (group.tabs.length === 0) {
        insertTab(group, 0, { kind: "empty" });
        setActive(group, 0);
        await renderActive(group);
        return;
      }

      if (!wasActive) {
        if (index < group.activeTabIndex) group.activeTabIndex--;
        listChanged();
        return;
      }

      setActiveAfter(group, index);
      await renderActive(group);
    },

    async openNew(groupId) {
      const group = workspace.groupById(groupId);
      if (!group) return;
      await deps.flush();
      insertTab(group, group.tabs.length, { kind: "empty" });
      setActive(group, group.tabs.length - 1);
      await renderActive(group);
    },

    async split(source) {
      const from = source ? workspace.groupById(source.groupId) : workspace.focusedGroup();
      const tab = source ? from?.tabs[source.index] : from && activeTabOf(from);
      if (!from || !tab) return;
      const target = await sideGroupOf(from);
      if (!alive(target)) return;
      focusGroup(target.id);
      if (tab.kind !== "empty" && tab.kind !== "skill" && tab.kind !== "trash" && !SINGLE_GROUP_KINDS.has(tab.kind)) {
        await showIn(target, tab);
      }
    },

    // The tab itself moves, its document reference with it: a file only one
    // group may show reaches the other group this way, never by a copy.
    async moveToOtherGroup(groupId, index, at) {
      const from = workspace.groupById(groupId);
      const tab = from?.tabs[index];
      if (!from || !tab) return;
      await moveTab(from, tab, at, true);
    },

    reorder(groupId, index, to) {
      const group = workspace.groupById(groupId);
      const tab = group?.tabs[index];
      if (!group || !tab) return;
      const at = Math.min(Math.max(to > index ? to - 1 : to, 0), group.tabs.length - 1);
      if (at === index) return;
      const active = activeTabOf(group);
      const [shown] = shownIn(group).splice(index, 1);
      group.tabs.splice(index, 1);
      insertTab(group, at, tab);
      shownIn(group)[at] = shown;
      group.activeTabIndex = group.tabs.indexOf(active);
      listChanged();
    },

    async closeOthers(groupId, index) {
      const group = workspace.groupById(groupId);
      const keep = group?.tabs[index];
      if (!group || !keep) return;
      await deps.flush();
      if (!alive(group) || !group.tabs.includes(keep)) return;
      const wasActive = activeTabOf(group) === keep;
      for (const tab of group.tabs) if (tab !== keep) releaseModel(tab);
      group.tabs = [keep];
      setActive(group, 0);
      if (wasActive) listChanged();
      else await renderActive(group);
    },

    // All at once, so none of them is drawn on its way out.
    async closeAll(groupId) {
      const group = workspace.groupById(groupId);
      if (!group) return;
      await deps.flush();
      if (!alive(group)) return;
      for (const tab of group.tabs) releaseModel(tab);
      group.tabs = [];
      if (workspace.groups().length > 1) {
        removeGroup(group);
        return;
      }
      insertTab(group, 0, { kind: "empty" });
      setActive(group, 0);
      await renderActive(group);
    },

    openToSide,

    // Never into `groupId` itself: replacing the document a toolkit run is
    // bound to there would stop the run, and taking focus would move the
    // Tools tab and the assistant off it.
    async openBeside(path, groupId) {
      const from = workspace.groupById(groupId);
      if (!from) return;
      if (!hasKnownKind(path)) return deps.openElsewhere(path);
      // A file only one group may show, shown by the run's own group, stays:
      // a Flow opening itself.
      const shown = activeTabOf(from);
      if (tabPath(shown) === path && inOneGroupOnly(shown)) return;
      const alone = workspace.groups().length === 1;
      const target = await sideGroupOf(from);
      if (!alive(target)) return;
      const held = heldElsewhere(path, target);
      try {
        if (held) await moveTab(held.group, held.group.tabs[held.index], undefined, false);
        else await openKnownIn(target, path, activeTabOf(target).kind !== "empty");
      } catch (error: unknown) {
        // A group opened for a file that never came is closed again.
        if (alone && alive(target) && target.tabs.every((tab) => tab.kind === "empty")) removeGroup(target);
        throw error;
      }
      if (alive(target)) for (const listener of besideListeners) listener(target);
    },

    async reloadPath(path) {
      // Every tab on a document model follows the model's own reload.
      await deps.documents.get(path)?.reload();
      // A running Applet can trigger a refresh while its Source tab is in
      // the background. Drop that cached copy before remounting the runner.
      const source = appletSource(path);
      if (source) source.state = undefined;
      for (const group of workspace.groups()) {
        const tab = activeTabOf(group);
        if (tab.kind === "document" || tabCopyKey(tab) !== path) continue;
        if (rereads.has(group.id)) continue; // no pane is up, and the next try reads the file as it is by then
        // A cached editor state is the working copy being discarded; without
        // it the mount reads the file again, as every other kind's does.
        if (tab.kind === "skill") tab.state = undefined;
        await deps.mount(group, tab);
      }
    },

    hasAppletSource: (path) => appletSource(path) !== undefined,

    openCopies() {
      const paths = new Set<string>();
      for (const group of workspace.groups()) {
        for (const tab of group.tabs) if (tab.kind === "document" && !tab.deferred) paths.add(tab.path);
        if (rereads.has(group.id)) continue; // no pane holds the file until a try reads it
        const active = activeTabOf(group);
        const key = tabCopyKey(active);
        if (key !== undefined && (inOneGroupOnly(active) || active.kind === "applet")) paths.add(key);
      }
      return [...paths];
    },

    repath(from, to) {
      const rename = (path: string) => (under(path, from) ? to + path.slice(from.length) : undefined);
      let changed = false;
      for (const group of workspace.groups()) {
        // A tab keeps its identity across a move — the file is the same
        // file, so re-pointing it is what keeps a gallery, table, applet or
        // image open rather than closing and reopening it.
        group.tabs = group.tabs.map((tab) => {
          if (tab.kind === "empty" || tab.kind === "trash") return tab;
          if (tab.kind === "skill") {
            const address = rename(tab.address);
            if (address === undefined) return tab;
            changed = true;
            // A rename rewrites SKILL.md, so the editor's copy is read again.
            return { ...tab, address, state: undefined };
          }
          const path = rename(tab.path);
          if (path === undefined) return tab;
          changed = true;
          // These editors stay mounted. Their next edit and view snapshot
          // still use this tab, including an Applet's only copy of its code.
          if (tab.kind === "document" || tab.kind === "applet-source") {
            tab.path = path;
            return tab;
          }
          return { ...tab, path };
        });
      }
      const before = recent;
      recent = withMoved(recent, rename);
      rewriteHistories((history) => repathed(history, rename));
      if (changed) listChanged();
      else if (recent !== before) saveGroups();
      return changed;
    },

    async followMove(to) {
      for (const group of workspace.groups()) {
        const tab = activeTabOf(group);
        const key = tabCopyKey(tab);
        if (key === undefined || tab.kind === "document" || tab.kind === "applet-source") continue;
        if (under(key, to)) await renderActive(group);
      }
    },

    dropGone(paths) {
      if (paths.length === 0) return;
      const gone = new Set(paths);
      const forgot = forget((path) => gone.has(path));
      let anyAffected = false;
      for (const group of workspace.groups()) {
        const affected = emptyTabs(group, (tab) => gone.has(tabCopyKey(tab) ?? ""));
        if (affected.activeAffected) void renderActive(group);
        else anyAffected ||= affected.anyAffected;
      }
      rewriteHistories((history, tab) => pruned(history, tab, (place) => !gone.has(tabCopyKey(place) ?? "")));
      if (anyAffected) listChanged();
      else if (forgot) saveGroups();
    },

    // Every tab that pointed at a deleted entry, or at anything inside a
    // deleted folder. Unlike a move there is no new path to follow, so each
    // becomes "empty" and its model is released.
    //
    // A group's active one lands on the parent folder's gallery instead, so
    // the editor stays near where the user was.
    dropDeleted(path) {
      const forgot = forget((opened) => under(opened, path));
      let anyAffected = false;
      const landing: EditorGroup[] = [];
      for (const group of workspace.groups()) {
        const affected = emptyTabs(group, (tab) => shownUnder(tab, path));
        if (affected.activeAffected) landing.push(group);
        else anyAffected ||= affected.anyAffected;
      }
      // Before the landing, so the folder's tab takes a history the deleted entry is already out of.
      rewriteHistories((history, tab) => pruned(history, tab, (place) => !shownUnder(place, path)));
      // A skill has no folder in any tree to land on.
      for (const group of landing)
        void (isSkillAddress(path) ? renderActive(group) : openFolderIn(group, dirnameOf(path)));
      if (anyAffected) listChanged();
      else if (forgot) saveGroups();
    },

    openEntry: (filePath, options) => openEntry(filePath, options),
    openEntryBeside: openBeside,

    async openSpacePath(path, options = {}) {
      // A path ending in `/` names a folder, as a link writes one.
      if (path.endsWith("/")) return openFolder(path.slice(0, -1), options.place);
      if (isForeignRootTab({ kind: "document", path })) return openEntry(path, options);
      // A file of no kind is in no tree while every type isn't shown, and
      // goes where such a file goes rather than being called missing.
      if (!deps.revealInTree(path) && hasKnownKind(path)) {
        deps.notify(`File not found: ${path}`);
        return;
      }
      await openEntry(path, options);
    },

    openProposal: (change) => openProposal(workspace.focusedGroup(), change),
    openFolder,
    openFolderToSide,

    openSkill: (address, place) => {
      if (place === "side") return openToSide(address);
      const group = workspace.focusedGroup();
      return openSkillIn(group, address, undefined, place === "tab" && activeTabOf(group).kind !== "empty");
    },
    openTrashed: (name) => openTrashedIn(workspace.focusedGroup(), name),

    trashListed(names) {
      const gone = (tab: Tab) => tab.kind === "trash" && !names.has(tab.name);
      let anyAffected = false;
      for (const group of workspace.groups()) {
        const affected = emptyTabs(group, gone);
        if (affected.activeAffected) void renderActive(group);
        else anyAffected ||= affected.anyAffected;
      }
      rewriteHistories((history, tab) => pruned(history, tab, (place) => !gone(place)));
      if (anyAffected) listChanged();
    },

    // In place, keeping its history: the preview was the file all along. A
    // preview shows only a note, a screenplay or a Table.
    movedOutOfTrash(name, path) {
      let changed = false;
      for (const group of workspace.groups()) {
        group.tabs.forEach((tab, index) => {
          if (tab.kind !== "trash" || tab.name !== name) return;
          const shown: Tab = isTableFile(path)
            ? { kind: "table", path }
            : { kind: "document", path, documentType: documentTypeFor(path), deferred: true };
          group.tabs[index] = { ...shown, history: tab.history };
          changed = true;
          if (index === group.activeTabIndex) void renderActive(group);
        });
      }
      if (changed) listChanged();
    },

    openAppletCode: (path) => openEntry(path, { view: "code" }),
    async runApplet(path) {
      const group = workspace.focusedGroup();
      const token = nextToken(group);
      const open = tabShowing(group, path);
      if (open === -1) return openEntry(path);
      await switchToIndex(group, open);
      await showApplet(group, "applet", token);
    },

    canGo(direction, groupId) {
      const group = groupId === undefined ? workspace.focusedGroup() : workspace.groupById(groupId);
      return group !== undefined && step(activeTabOf(group), direction) !== undefined;
    },
    go,
    onHistoryChange(listener) {
      historyListeners.add(listener);
      return () => historyListeners.delete(listener);
    },

    // A space with nothing persisted (a first load, or a save that never
    // landed) falls back to a single empty tab, the same "always keep at
    // least one" rule close follows. A group none of whose tabs restore is
    // dropped, as closing its last tab would have.
    restore() {
      recent = deps.layout.recent;
      restored = true;

      const kept: RestoredGroup[] = [];
      for (const [groupIndex, entry] of deps.layout.groups.slice(0, MAX_GROUPS).entries()) {
        const tabs: Tab[] = [];
        let activeTabIndex = 0;
        for (const [tabIndex, savedTab] of entry.tabs.entries()) {
          const tab = restoreOne(savedTab);
          if (!tab) continue;
          tabs.push(tab);
          if (tabIndex === entry.activeTabIndex) activeTabIndex = tabs.length - 1;
        }
        if (tabs.length > 0) {
          kept.push({
            tabs,
            activeTabIndex,
            readingView: entry.readingView === true,
            sourceMode: entry.sourceMode === true,
            focused: groupIndex === deps.layout.focusedGroup,
          });
        }
      }

      // A clean slate, not workspace.ts's own seed tab — activate's "no tabs
      // yet" branch only fires correctly when nothing has been pushed.
      const first = workspace.focusedGroup();
      first.tabs.length = 0;
      if (kept.length === 0) {
        activate(first, { kind: "empty" });
        return;
      }

      const groups = kept.map((entry, index) => {
        const group = index === 0 ? first : workspace.addGroup();
        group.tabs = entry.tabs;
        setActive(group, entry.activeTabIndex);
        group.readingView = entry.readingView;
        group.sourceMode = entry.sourceMode;
        return group;
      });
      const focused =
        groups[
          Math.max(
            0,
            kept.findIndex((entry) => entry.focused),
          )
        ];
      workspace.setFocusedGroup(focused.id);
      // The focused group shows last, so what follows the focus settles on it.
      launched = [...groups.filter((group) => group !== focused), focused].map((group) => ({
        group,
        tab: activeTabOf(group),
      }));
    },

    async showRestored() {
      const shows = launched;
      launched = [];
      if (shows.length === 0) return;
      // Restored tabs skip the normal open path, so the library registry is
      // read once here instead of per tab.
      await ensureLibraryPermissions();
      listChanged();
      for (const { group, tab } of shows) {
        if (activeTabOf(group) !== tab) continue;
        // A document already read was shown by a click on its file that got
        // there first.
        if (tab.kind === "document" && !tab.deferred) continue;
        // A file gone since the last session empties its tab with no dialog
        // at launch, which nothing the user did asked for.
        await renderActive(group, false).catch((error: unknown) => {
          console.error("Couldn't show a restored tab", error);
        });
      }
    },
  };
}
