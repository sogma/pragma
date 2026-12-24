// Each space's remembered layout on this install: open tabs and the pages
// opened before, folded, sorted and zoomed-into folders, folded bookmark
// groups, each Table's layout, which Flows show App mode, and each context's
// frame folder, guides, look, card mode and gallery layout.
//
// Host state, kept by the space's id and never inside the space
// (docs/architecture.md, Space identity and state ownership).
import { rm } from "node:fs/promises";
import {
  HostStateParseError,
  readHostStateFile,
  withHostStateLock,
  writeHostStateFile,
} from "../config/hostStateFile.ts";
import { globalLayoutPath } from "../config/loadConfig.ts";
import {
  type CanvasMode,
  type CardMode,
  type EffortLevel,
  type GalleryLayout,
  isCanvasMode,
  isCardMode,
  isEffortLevel,
  isGalleryLayout,
  isRecentEntry,
  type LayoutGroup,
  type RecentEntry,
} from "../protocol/api.ts";
import { type LocalSort, parseLocalSort } from "../protocol/localSort.ts";
import { isTableLayout, type TableLayout } from "../protocol/types.ts";

/** The folder lists as saved, each absent when never saved. */
export interface SavedFolders {
  collapsedFolders?: string[];
  expandedFolders?: string[];
}

/** The editor groups as saved, and the pages they have shown, newest first,
 * each absent when never saved. */
export interface SavedGroups {
  groups?: LayoutGroup[];
  focusedGroup?: number;
  recent?: RecentEntry[];
}

type MapChange<T> = (current: Record<string, T>) => Record<string, T> | undefined;

/** What a context keeps. Its guides and look are as the client sent them:
 * it reads what it doesn't know as none. Its card mode, gallery layout,
 * canvas mode and its threads' model and effort are read here, a blank model
 * or effort being the default's. */
export interface ContextPicks {
  guides?: unknown;
  look?: unknown;
  cardMode?: CardMode;
  galleryLayout?: GalleryLayout;
  canvasMode?: CanvasMode;
  chatModel?: string;
  chatEffort?: EffortLevel | "";
}

/** Where layouts are kept, by space id. A list or map is replaced whole, as
 * the editor sends it; a change that returns nothing writes nothing. A host
 * with other storage installs its own before any layout is read. */
export interface LayoutStore {
  folders(spaceId: string): Promise<SavedFolders>;
  setFolders(spaceId: string, folders: SavedFolders): Promise<void>;
  // Each folded bookmark group by its names from the top; a group starts open.
  foldedBookmarkGroups(spaceId: string): Promise<string[][]>;
  setFoldedBookmarkGroups(spaceId: string, groups: string[][]): Promise<void>;
  // The space folder the Space tree is zoomed into, absent for none. A
  // change returning "" zooms out.
  zoomedFolder(spaceId: string): Promise<string | undefined>;
  updateZoomedFolder(spaceId: string, change: (current: string | undefined) => string | undefined): Promise<void>;
  groups(spaceId: string): Promise<SavedGroups>;
  // One without `recent` keeps the pages saved before.
  setGroups(spaceId: string, groups: SavedGroups): Promise<void>;
  // Keyed by the folder's rooted path.
  sorts(spaceId: string): Promise<Record<string, LocalSort>>;
  updateSorts(spaceId: string, change: MapChange<LocalSort>): Promise<void>;
  // Keyed by the Table's rooted path.
  tableLayouts(spaceId: string): Promise<Record<string, TableLayout>>;
  updateTableLayouts(spaceId: string, change: MapChange<TableLayout>): Promise<void>;
  // Keyed by the Flow's rooted path.
  flowAppModes(spaceId: string): Promise<Record<string, boolean>>;
  updateFlowAppModes(spaceId: string, change: MapChange<boolean>): Promise<void>;
  // A folder's rooted path, keyed by its context's.
  frameFolders(spaceId: string): Promise<Record<string, string>>;
  updateFrameFolders(spaceId: string, change: MapChange<string>): Promise<void>;
  // Keyed by the context's folder, as frame folders are.
  contextPicks(spaceId: string): Promise<Record<string, ContextPicks>>;
  updateContextPicks(spaceId: string, change: MapChange<ContextPicks>): Promise<void>;
  /** Forgets everything kept for a space. */
  clear(spaceId: string): Promise<void>;
}

let installed: LayoutStore | undefined;

export function installLayoutStore(store: LayoutStore): void {
  installed = store;
}

export function layoutStore(): LayoutStore {
  installed ??= createFileLayoutStore();
  return installed;
}

interface LayoutFile extends SavedFolders, SavedGroups {
  foldedBookmarkGroups?: unknown;
  zoomedFolder?: unknown;
  localSorts?: Record<string, unknown>;
  tableLayouts?: Record<string, unknown>;
  flowAppModes?: Record<string, unknown>;
  frameFolders?: Record<string, unknown>;
  contextPicks?: Record<string, unknown>;
}

const isMap = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isGroupNames = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.every((name) => typeof name === "string");

const foldedBookmarkGroupsOf = (file: LayoutFile): string[][] =>
  Array.isArray(file.foldedBookmarkGroups) ? file.foldedBookmarkGroups.filter(isGroupNames) : [];

const zoomedFolderOf = (file: LayoutFile): string | undefined =>
  typeof file.zoomedFolder === "string" && file.zoomedFolder !== "" ? file.zoomedFolder : undefined;

// An entry that doesn't parse is dropped, as if never set.
function sortsOf(file: LayoutFile): Record<string, LocalSort> {
  const sorts: Record<string, LocalSort> = {};
  if (!isMap(file.localSorts)) return sorts;
  for (const [folder, value] of Object.entries(file.localSorts)) {
    const sort = parseLocalSort(value);
    if (sort) sorts[folder] = sort;
  }
  return sorts;
}

function tableLayoutsOf(file: LayoutFile): Record<string, TableLayout> {
  const layouts: Record<string, TableLayout> = {};
  if (!isMap(file.tableLayouts)) return layouts;
  for (const [table, layout] of Object.entries(file.tableLayouts)) if (isTableLayout(layout)) layouts[table] = layout;
  return layouts;
}

function flowAppModesOf(file: LayoutFile): Record<string, boolean> {
  const modes: Record<string, boolean> = {};
  if (!isMap(file.flowAppModes)) return modes;
  for (const [flow, appMode] of Object.entries(file.flowAppModes))
    if (typeof appMode === "boolean") modes[flow] = appMode;
  return modes;
}

function frameFoldersOf(file: LayoutFile): Record<string, string> {
  const folders: Record<string, string> = {};
  if (!isMap(file.frameFolders)) return folders;
  for (const [context, folder] of Object.entries(file.frameFolders))
    if (typeof folder === "string") folders[context] = folder;
  return folders;
}

function contextPicksOf(file: LayoutFile): Record<string, ContextPicks> {
  const picks: Record<string, ContextPicks> = {};
  if (!isMap(file.contextPicks)) return picks;
  for (const [context, kept] of Object.entries(file.contextPicks)) {
    if (!isMap(kept)) continue;
    const { guides, look, cardMode, galleryLayout, canvasMode, chatModel, chatEffort } = kept;
    picks[context] = {
      ...(guides === undefined ? {} : { guides }),
      ...(look === undefined ? {} : { look }),
      ...(isCardMode(cardMode) ? { cardMode } : {}),
      ...(isGalleryLayout(galleryLayout) ? { galleryLayout } : {}),
      ...(isCanvasMode(canvasMode) ? { canvasMode } : {}),
      ...(typeof chatModel === "string" ? { chatModel } : {}),
      ...(chatEffort === "" || isEffortLevel(chatEffort) ? { chatEffort } : {}),
    };
  }
  return picks;
}

/** One file per space: layouts are written on every tab change, and
 * processes sharing the config directory would otherwise overwrite each
 * other's spaces.
 *
 * Unlike config.json and the grants, an unreadable layout reads as none,
 * since losing it costs only the open tabs; and only the fields named here
 * survive, so a key no reader knows is dropped at the next write. */
export function createFileLayoutStore(fileOf: (spaceId: string) => string = globalLayoutPath): LayoutStore {
  function read(spaceId: string): LayoutFile {
    try {
      const parsed = readHostStateFile<LayoutFile>(fileOf(spaceId));
      if (parsed === undefined) return {};
      const {
        collapsedFolders,
        expandedFolders,
        foldedBookmarkGroups,
        zoomedFolder,
        groups,
        focusedGroup,
        recent,
        localSorts,
        tableLayouts,
        flowAppModes,
        frameFolders,
        contextPicks,
      } = parsed;
      return {
        collapsedFolders,
        expandedFolders,
        foldedBookmarkGroups,
        zoomedFolder,
        groups,
        focusedGroup,
        recent,
        localSorts,
        tableLayouts,
        flowAppModes,
        frameFolders,
        contextPicks,
      };
    } catch (error) {
      if (error instanceof HostStateParseError) return {};
      throw error;
    }
  }
  const change = (spaceId: string, edit: (file: LayoutFile) => LayoutFile | undefined) =>
    withHostStateLock(fileOf(spaceId), async () => {
      const next = edit(read(spaceId));
      if (next) writeHostStateFile(fileOf(spaceId), next);
    });
  return {
    async folders(spaceId) {
      const { collapsedFolders, expandedFolders } = read(spaceId);
      return {
        ...(Array.isArray(collapsedFolders) ? { collapsedFolders } : {}),
        ...(Array.isArray(expandedFolders) ? { expandedFolders } : {}),
      };
    },
    setFolders: (spaceId, folders) => change(spaceId, (file) => ({ ...file, ...folders })),
    foldedBookmarkGroups: async (spaceId) => foldedBookmarkGroupsOf(read(spaceId)),
    setFoldedBookmarkGroups: (spaceId, groups) =>
      change(spaceId, (file) => ({ ...file, foldedBookmarkGroups: groups })),
    zoomedFolder: async (spaceId) => zoomedFolderOf(read(spaceId)),
    updateZoomedFolder: (spaceId, edit) =>
      change(spaceId, (file) => {
        const next = edit(zoomedFolderOf(file));
        if (next === undefined) return undefined;
        const { zoomedFolder: _previous, ...rest } = file;
        return next ? { ...rest, zoomedFolder: next } : rest;
      }),
    async groups(spaceId) {
      const { groups, focusedGroup, recent } = read(spaceId);
      return {
        ...(Array.isArray(groups) ? { groups } : {}),
        ...(typeof focusedGroup === "number" ? { focusedGroup } : {}),
        ...(Array.isArray(recent) ? { recent: recent.filter(isRecentEntry) } : {}),
      };
    },
    setGroups: (spaceId, groups) => change(spaceId, (file) => ({ ...file, ...groups })),
    sorts: async (spaceId) => sortsOf(read(spaceId)),
    updateSorts: (spaceId, edit) =>
      change(spaceId, (file) => {
        const next = edit(sortsOf(file));
        return next && { ...file, localSorts: next };
      }),
    tableLayouts: async (spaceId) => tableLayoutsOf(read(spaceId)),
    updateTableLayouts: (spaceId, edit) =>
      change(spaceId, (file) => {
        const next = edit(tableLayoutsOf(file));
        return next && { ...file, tableLayouts: next };
      }),
    flowAppModes: async (spaceId) => flowAppModesOf(read(spaceId)),
    updateFlowAppModes: (spaceId, edit) =>
      change(spaceId, (file) => {
        const next = edit(flowAppModesOf(file));
        return next && { ...file, flowAppModes: next };
      }),
    frameFolders: async (spaceId) => frameFoldersOf(read(spaceId)),
    updateFrameFolders: (spaceId, edit) =>
      change(spaceId, (file) => {
        const next = edit(frameFoldersOf(file));
        return next && { ...file, frameFolders: next };
      }),
    contextPicks: async (spaceId) => contextPicksOf(read(spaceId)),
    updateContextPicks: (spaceId, edit) =>
      change(spaceId, (file) => {
        const next = edit(contextPicksOf(file));
        return next && { ...file, contextPicks: next };
      }),
    clear: (spaceId) => withHostStateLock(fileOf(spaceId), () => rm(fileOf(spaceId), { force: true })),
  };
}
