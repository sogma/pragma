// A space's libraries as this host finds them: each one its `_libraries.json`
// declares (src/protocol/libraries.ts), at the folder its space's registry
// entry keeps (docs/architecture.md's Space identity and state ownership). Reads
// only: the write doorway, rootedFiles.ts, resolves `lib:` paths through
// here, so the writers are in spaceLibraries.ts.
import { existsSync } from "node:fs";
import { findSpaceId, type LibraryLocation, loadGlobalConfig } from "../config/loadConfig.ts";
import type { Access, AssistantAccess, LibraryEntry, LibraryRow, SpaceLibrariesResponse } from "../protocol/api.ts";
import { LIBRARIES_FILENAME, libraryDeclarations, serializeLibrariesFile } from "../protocol/libraries.ts";
import { isLibraryId, isLibraryRoot, parseRootedPath } from "../protocol/rootedPath.ts";
import { type EntryListFileKind, readEntryListFile } from "./entryListFile.ts";
import { namedEntryPath } from "./entryOnDisk.ts";
import { withoutContentView } from "./workArea/contentView.ts";

export const LIBRARIES_FILE: EntryListFileKind = {
  name: LIBRARIES_FILENAME,
  at: (spaceRoot) => namedEntryPath(spaceRoot, LIBRARIES_FILENAME),
  lists: ["libraries"],
  serialize: serializeLibrariesFile,
  noList: `${LIBRARIES_FILENAME} holds no list of libraries`,
};

/** The space's `_libraries.json`, or why it declares nothing when it exists
 * but doesn't read. Missing declares nothing. */
export function readLibrariesFile(spaceRoot: string): { file: Record<string, unknown> | undefined; problem?: string } {
  // Staged declarations cannot activate a host library or change its access.
  return withoutContentView(() => readEntryListFile(spaceRoot, LIBRARIES_FILE));
}

/** Where this host keeps each of the space's libraries, by id: none at all
 * for a space the registry doesn't hold, so its `lib:` paths name nothing. */
export function libraryLocations(spaceRoot: string): Record<string, LibraryLocation> {
  const config = loadGlobalConfig();
  const id = findSpaceId(config, spaceRoot);
  return (id !== undefined && config.spaces?.[id]?.libraries) || {};
}

const locatedAt = (location: LibraryLocation | undefined): string | undefined =>
  typeof location?.path === "string" ? location.path : undefined;

/** What the assistant may do in a located library: what its entry says, held
 * to the library's own access, and none for a value nobody chose. */
export function assistantAccess(location: LibraryLocation): AssistantAccess {
  if (location.assistant === "read-write") return location.access === "read-write" ? "read-write" : "read-only";
  return location.assistant === "read-only" ? "read-only" : "none";
}

/** The libraries a `lib:<id>/…` path can name in this space: each one it
 * declares that this host has located. */
export function readLibraries(spaceRoot: string): LibraryEntry[] {
  const locations = libraryLocations(spaceRoot);
  return libraryDeclarations(readLibrariesFile(spaceRoot).file).flatMap((declared) => {
    const location = locations[declared.id];
    const path = locatedAt(location);
    return path === undefined
      ? []
      : [{ ...declared, path, access: location.access, assistant: assistantAccess(location) }];
  });
}

/** Whether a path names a file of a library the assistant may not read, or
 * one that doesn't parse. Such a library puts nothing of its own on screen for
 * the assistant, its images included: None means none. */
export function isClosedLibraryPath(spaceRoot: string, named: string): boolean {
  let root: ReturnType<typeof parseRootedPath>["root"];
  try {
    ({ root } = parseRootedPath(named));
  } catch {
    return true;
  }
  if (!isLibraryRoot(root)) return false;
  const library = readLibraries(spaceRoot).find((entry) => entry.id === root.library);
  return library === undefined || library.assistant === "none";
}

/** Every library the space declares, for the Libraries panel. One this host
 * hasn't located has no path, can't be written to, and the assistant sees none
 * of it. */
export function libraryRows(spaceRoot: string): SpaceLibrariesResponse {
  const { file, problem } = readLibrariesFile(spaceRoot);
  if (problem !== undefined) return { libraries: [], problem };
  const locations = libraryLocations(spaceRoot);
  const libraries = libraryDeclarations(file).map<LibraryRow>((declared) => {
    const location = locations[declared.id];
    const path = locatedAt(location);
    if (path === undefined) return { ...declared, access: "read-only", assistant: "none", missing: true };
    const { access } = location;
    return { ...declared, path, access, assistant: assistantAccess(location), missing: !existsSync(path) };
  });
  return { libraries };
}

/** The libraries the assistant may read here, each with its folder: one it may
 * see, located on this computer and there. */
export function readableLibraries(rows: readonly LibraryRow[]): { id: string; label: string; dir: string }[] {
  return rows.flatMap(({ id, label, path, missing, assistant }) =>
    assistant === "none" || missing || path === undefined ? [] : [{ id, label, dir: path }],
  );
}

const slugify = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** A library id the space declares nothing under: the folder's own name,
 * slugified, suffixed -2, -3, … past a collision.
 *
 * Readable, unlike a space id, because `lib:<id>/…` lands in Flow config and
 * markdown embeds, where a user reads, types and diffs it. Readable *at
 * mint* only: nothing re-derives an id from the folder name afterwards, since
 * every reference already written depends on it — a drifted id is cosmetic;
 * `label` is the display label. */
export function mintLibraryId(folderName: string, declared: readonly string[]): string {
  const base = slugify(folderName) || "library";
  const taken = new Set(declared);

  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;

  // Slugification already guarantees this. A failure here means the grammar
  // moved and this minter didn't follow, and the right outcome is a refusal
  // rather than a declared library that no `lib:<id>/…` path can name.
  if (!isLibraryId(id)) throw new Error(`Could not derive a valid library id from "${folderName}"`);
  return id;
}

const ACCESS_LEVELS: readonly Access[] = ["read-only", "read-write"];

export function isAccess(value: unknown): value is Access {
  return typeof value === "string" && (ACCESS_LEVELS as readonly string[]).includes(value);
}

export function isAssistantAccess(value: unknown): value is AssistantAccess {
  return value === "none" || isAccess(value);
}
