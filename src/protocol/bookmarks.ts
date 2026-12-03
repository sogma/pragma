// The space's bookmarks, in `.pragma/bookmarks.json`: the entries a person
// keeps at hand, carried with the space. Pragma's own state rather than a
// format another host reads, so it sits under a dot, where no path, listing
// or link reaches it. One reading of the file for the server's reader, its
// writer and the move that keeps a bookmark on its entry.
//
// A group is an entry holding a list of its own, `{ "group": name,
// "bookmarks": [...] }`, nested to any depth. A change names a group by its
// names from the top, so each name is unique among its siblings, folded as
// entry names are. A bookmark is in the file once, wherever it sits, and
// may carry a `label` that shows in place of its entry's name.

import { type EntryLines, entryFields, serializeEntryListFile } from "./entryListFile.ts";
import { entryNameKey } from "./entryName.ts";
import { isHiddenPath } from "./relativeReference.ts";
import { formatRootedPath, parseRootedPath } from "./rootedPath.ts";

export const BOOKMARKS_FOLDER = ".pragma";
export const BOOKMARKS_FILENAME = "bookmarks.json";

/** A bookmark by its path, or a group by its names from the top. */
export type BookmarkItem = { path: string } | { group: string[] };

/** Where a moved item lands: in the group named (none for the top level),
 * just before one of its items, or last without one. */
export interface BookmarkPlace {
  group: string[];
  before?: { path: string } | { group: string };
}

/** One change: adds a bookmark, last at the top level or where `to` says,
 * takes one out wherever it is, labels one (no label shows its entry's
 * name again), moves a bookmark or a group, or adds, renames or removes a
 * group. Removing a group removes what it holds. */
export type BookmarkChange =
  | { add: string; to?: BookmarkPlace }
  | { remove: string }
  | { relabel: string; label?: string }
  | { move: BookmarkItem; to: BookmarkPlace }
  | { addGroup: string; parent: string[] }
  | { renameGroup: string[]; name: string }
  | { removeGroup: string[] };

/** What the file holds, as read: each bookmark by its path and each group
 * with what it holds, in file order. */
export type BookmarkNode = { path: string; label?: string } | { group: string; bookmarks: BookmarkNode[] };

/** A change that would leave two groups of one name side by side. */
export class BookmarkChangeRefused extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** `input` as a bookmark holds it, the rooted path in its one spelling, or
 * undefined for anything a bookmark can't name: no path, a root itself, or
 * an entry under a dot. */
export function bookmarkPath(input: string): string | undefined {
  try {
    const rooted = parseRootedPath(input);
    return rooted.path === "" || isHiddenPath(rooted.path) ? undefined : formatRootedPath(rooted);
  } catch {
    return undefined;
  }
}

/** Whether two bookmarks name one entry, compared as entry names are. */
export function sameBookmark(a: string, b: string): boolean {
  return entryNameKey(a) === entryNameKey(b);
}

/** A group's name or a bookmark's label as written, trimmed, or undefined
 * for one that shows nothing or breaks its line. */
export function bookmarkName(input: string): string | undefined {
  const name = input.trim();
  if (name === "") return undefined;
  for (const char of name) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return undefined;
  }
  return name;
}

/** Whether two group names name one group among siblings. */
export function sameGroupName(a: string, b: string): boolean {
  return entryNameKey(a) === entryNameKey(b);
}

type GroupEntry = Record<string, unknown> & { group: string; bookmarks: unknown[] };

const isGroupEntry = (entry: unknown): entry is GroupEntry =>
  isRecord(entry) &&
  typeof entry.group === "string" &&
  bookmarkName(entry.group) !== undefined &&
  Array.isArray(entry.bookmarks);

const pathOf = (entry: unknown): string | undefined =>
  isRecord(entry) && !isGroupEntry(entry) && typeof entry.path === "string" ? bookmarkPath(entry.path) : undefined;

const entriesOf = (file: unknown): unknown[] => (isRecord(file) && Array.isArray(file.bookmarks) ? file.bookmarks : []);

/** Everything a parsed file holds, in file order, each bookmark once: a
 * later entry naming one already read is skipped. An entry that is neither
 * a bookmark nor a group is skipped too, and stays in the file. */
export function bookmarkTree(file: unknown): BookmarkNode[] {
  const seen: string[] = [];
  const read = (entries: unknown[]): BookmarkNode[] => {
    const nodes: BookmarkNode[] = [];
    for (const entry of entries) {
      if (isGroupEntry(entry)) {
        nodes.push({ group: entry.group, bookmarks: read(entry.bookmarks) });
        continue;
      }
      const path = pathOf(entry);
      if (path === undefined || seen.some((held) => sameBookmark(held, path))) continue;
      seen.push(path);
      const label = isRecord(entry) && typeof entry.label === "string" ? bookmarkName(entry.label) : undefined;
      nodes.push(label === undefined ? { path } : { path, label });
    }
    return nodes;
  };
  return read(entriesOf(file));
}

// `file` holding `entries` in place of its own, every other key kept.
function withEntries(file: unknown, entries: unknown[]): Record<string, unknown> {
  return { ...(isRecord(file) ? file : {}), bookmarks: entries };
}

const names = (entry: unknown, path: string) => {
  const held = pathOf(entry);
  return held !== undefined && sameBookmark(held, path);
};

const namesGroup = (entry: unknown, name: string): entry is GroupEntry =>
  isGroupEntry(entry) && sameGroupName(entry.group, name);

function holds(entries: unknown[], path: string): boolean {
  return entries.some((entry) => names(entry, path) || (isGroupEntry(entry) && holds(entry.bookmarks, path)));
}

function removeEverywhere(entries: unknown[], path: string): void {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (names(entry, path)) entries.splice(index, 1);
    else if (isGroupEntry(entry)) removeEverywhere(entry.bookmarks, path);
  }
}

// The list a group holds, found by its names; the top level for none.
function listAt(entries: unknown[], group: readonly string[]): unknown[] | undefined {
  let list = entries;
  for (const name of group) {
    const found = list.find((entry) => namesGroup(entry, name));
    if (!found) return undefined;
    list = found.bookmarks;
  }
  return list;
}

// A group and the list it sits in, found by its names.
function groupAt(entries: unknown[], group: readonly string[]): { list: unknown[]; entry: GroupEntry } | undefined {
  const list = listAt(entries, group.slice(0, -1));
  const entry = list?.find((held) => namesGroup(held, group[group.length - 1]));
  return list && entry ? { list, entry } : undefined;
}

// The first entry naming a bookmark, and the list it sits in.
function bookmarkAt(entries: unknown[], path: string): { list: unknown[]; entry: unknown } | undefined {
  for (const entry of entries) {
    if (names(entry, path)) return { list: entries, entry };
    if (isGroupEntry(entry)) {
      const found = bookmarkAt(entry.bookmarks, path);
      if (found) return found;
    }
  }
  return undefined;
}

// Whether `list` is `group`'s own or one inside it.
function within(group: GroupEntry, list: unknown[]): boolean {
  return group.bookmarks === list || group.bookmarks.some((entry) => isGroupEntry(entry) && within(entry, list));
}

function refuseClash(list: unknown[], name: string, except?: unknown): void {
  if (list.some((entry) => entry !== except && namesGroup(entry, name))) {
    throw new BookmarkChangeRefused(`A group named “${name}” is already there`);
  }
}

const isRef = (held: unknown, ref: NonNullable<BookmarkPlace["before"]>) =>
  "path" in ref ? names(held, ref.path) : namesGroup(held, ref.group);

// Where `to` puts an entry in `list`: before the item it names, else last.
function placeIn(list: unknown[], entry: unknown, to: BookmarkPlace): void {
  const { before } = to;
  const at = before === undefined ? -1 : list.findIndex((held) => isRef(held, before));
  list.splice(at === -1 ? list.length : at, 0, entry);
}

// A bookmark added into a group that is gone would be lost without a word,
// where a move into one leaves it where it was.
function add(top: unknown[], path: string, to: BookmarkPlace | undefined): void {
  if (holds(top, path)) return;
  const destination = listAt(top, to?.group ?? []);
  if (!destination) throw new BookmarkChangeRefused(`The group “${to?.group.at(-1)}” is no longer there`);
  placeIn(destination, { path }, to ?? { group: [] });
}

function move(top: unknown[], item: BookmarkItem, to: BookmarkPlace): void {
  const destination = listAt(top, to.group);
  if (!destination) return;
  let found: { list: unknown[]; entry: unknown } | undefined;
  if ("path" in item) found = bookmarkAt(top, item.path);
  else {
    const group = groupAt(top, item.group);
    if (!group || within(group.entry, destination)) return;
    refuseClash(destination, group.entry.group, group.entry);
    found = group;
  }
  if (!found) return;
  const { list, entry } = found;
  if (to.before !== undefined && isRef(entry, to.before)) return;
  list.splice(list.indexOf(entry), 1);
  placeIn(destination, entry, to);
}

/** `file` with `change` applied. Every other key, in the file and in each
 * entry, is kept: a writer keeps what it doesn't read, as with `_tags.json`.
 * Something the change names that isn't there changes nothing. Throws
 * BookmarkChangeRefused for a group name its siblings already hold, and for
 * an add into a group that isn't there. */
export function withBookmarkChange(file: unknown, change: BookmarkChange): Record<string, unknown> {
  const top = structuredClone(entriesOf(file));
  const next = withEntries(file, top);
  if ("add" in change) {
    add(top, change.add, change.to);
  } else if ("remove" in change) {
    removeEverywhere(top, change.remove);
  } else if ("relabel" in change) {
    const entry = bookmarkAt(top, change.relabel)?.entry as Record<string, unknown> | undefined;
    if (entry && change.label !== undefined) entry.label = change.label;
    else if (entry) delete entry.label;
  } else if ("move" in change) {
    move(top, change.move, change.to);
  } else if ("addGroup" in change) {
    const list = listAt(top, change.parent);
    if (list) {
      refuseClash(list, change.addGroup);
      list.push({ group: change.addGroup, bookmarks: [] });
    }
  } else if ("renameGroup" in change) {
    const found = groupAt(top, change.renameGroup);
    if (found) {
      refuseClash(found.list, change.name, found.entry);
      found.entry.group = change.name;
    }
  } else {
    const found = groupAt(top, change.removeGroup);
    if (found) found.list.splice(found.list.indexOf(found.entry), 1);
  }
  return next;
}

const isAtOrUnder = (path: string, entry: string) => path === entry || path.startsWith(`${entry}/`);

// The entries with each bookmark's path rewritten, at any depth: a new path,
// null to drop the bookmark, undefined to keep it. Undefined when none
// changed.
function rewrite(entries: unknown[], edit: (path: string) => string | null | undefined): unknown[] | undefined {
  let changed = false;
  const kept: unknown[] = [];
  for (const entry of entries) {
    if (isGroupEntry(entry)) {
      const inner = rewrite(entry.bookmarks, edit);
      changed ||= inner !== undefined;
      kept.push(inner ? { ...entry, bookmarks: inner } : entry);
      continue;
    }
    const path = pathOf(entry);
    const next = path === undefined ? undefined : edit(path);
    if (next === undefined) kept.push(entry);
    else {
      changed = true;
      if (next !== null) kept.push({ ...(entry as Record<string, unknown>), path: next });
    }
  }
  return changed ? kept : undefined;
}

/** After `from` moved to `to`: each bookmark on it or inside it follows, its
 * entry's other keys kept. Undefined when none did. */
export function bookmarksAfterMove(file: unknown, from: string, to: string): Record<string, unknown> | undefined {
  const entries = rewrite(entriesOf(file), (path) =>
    isAtOrUnder(path, from) ? to + path.slice(from.length) : undefined,
  );
  return entries && withEntries(file, entries);
}

/** After `removed` was deleted: each bookmark on it or inside it goes, and
 * the groups stay. Undefined when none did. */
export function bookmarksAfterDelete(file: unknown, removed: string): Record<string, unknown> | undefined {
  const entries = rewrite(entriesOf(file), (path) => (isAtOrUnder(path, removed) ? null : undefined));
  return entries && withEntries(file, entries);
}

// A group spans lines, its own list indented a step under it; anything else
// is one line.
const bookmarkLines: EntryLines = (entry, indent) => {
  if (!isGroupEntry(entry)) return indent + (isRecord(entry) ? `{ ${entryFields(entry)} }` : JSON.stringify(entry));
  const { bookmarks, ...rest } = entry;
  const head = `${indent}{ ${entryFields(rest)}, "bookmarks": [`;
  if (bookmarks.length === 0) return `${head}] }`;
  return `${head}\n${bookmarks.map((inner) => bookmarkLines(inner, `${indent}  `)).join(",\n")}\n${indent}] }`;
};

/** The file as Pragma writes it: one line per bookmark, so adding, moving or
 * removing one is a one-line diff. Any other key keeps its value. */
export function serializeBookmarksFile(file: Record<string, unknown>): string {
  return serializeEntryListFile(file, "bookmarks", bookmarkLines);
}
