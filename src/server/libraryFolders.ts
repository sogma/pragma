// This computer's list of library folders, kept in config.json by
// `pragma library add`: folders any space may add as a library from its Add
// library menu, on the remote-access target too, since a folder typed at this
// computer is its user's own choice (docs/architecture.md's Document writes
// and reference integrity).
import { existsSync } from "node:fs";
import {
  type LibraryFolder,
  loadGlobalConfig,
  type PragmaGlobalConfig,
  saveGlobalConfig,
  spaceLabel,
} from "../config/loadConfig.ts";
import { isLibraryId } from "../protocol/rootedPath.ts";
import { mintLibraryId, readLibraries } from "./libraries.ts";

/** A library folder this computer knows, and the names of the spaces whose
 * library it is. */
export interface KnownLibraryFolder {
  path: string;
  label: string;
  spaces: string[];
}

/** The order the Add library menu and `pragma library list` show folders in. */
export function byLabel(a: { label: string; path: string }, b: { label: string; path: string }): number {
  return a.label.localeCompare(b.label, undefined, { sensitivity: "base" }) || a.path.localeCompare(b.path);
}

// The list as config.json holds it, hand edits included.
const entriesOf = (config: PragmaGlobalConfig): LibraryFolder[] =>
  Array.isArray(config.libraryFolders) ? config.libraryFolders : [];

/** The folders on the list. An entry a hand edit left without a valid id, a
 * label or a path is left out, and kept in the file. */
export function listedLibraryFolders(config: PragmaGlobalConfig = loadGlobalConfig()): LibraryFolder[] {
  return entriesOf(config).filter(
    (entry: Partial<LibraryFolder> | null) =>
      typeof entry?.id === "string" &&
      isLibraryId(entry.id) &&
      typeof entry.label === "string" &&
      typeof entry.path === "string",
  );
}

/** Puts an absolute folder on the list under `label`, with an id minted from
 * the label. A folder already there is returned as it is, `added` false. */
export function listLibraryFolder(folder: string, label: string): { folder: LibraryFolder; added: boolean } {
  const config = loadGlobalConfig();
  const listed = listedLibraryFolders(config);
  const held = listed.find((entry) => entry.path === folder);
  if (held) return { folder: held, added: false };
  const entry: LibraryFolder = {
    id: mintLibraryId(
      label,
      listed.map((listedFolder) => listedFolder.id),
    ),
    label,
    path: folder,
  };
  saveGlobalConfig({ ...config, libraryFolders: [...entriesOf(config), entry] });
  return { folder: entry, added: true };
}

/** Takes an absolute folder off the list: its entry, or undefined when it
 * wasn't there. A space that added it keeps it. */
export function unlistLibraryFolder(folder: string): LibraryFolder | undefined {
  const config = loadGlobalConfig();
  const held = listedLibraryFolders(config).find((entry) => entry.path === folder);
  if (held === undefined) return undefined;
  const rest = entriesOf(config).filter((entry) => entry !== held);
  const { libraryFolders: _taken, ...without } = config;
  saveGlobalConfig(rest.length > 0 ? { ...without, libraryFolders: rest } : without);
  return held;
}

/** Every folder some space's Add library menu can offer, by label: each on
 * the list, then each a registered space has as a library, once, with the
 * spaces that have it. A folder that isn't there is included. */
export function knownLibraryFolders(): KnownLibraryFolder[] {
  const config = loadGlobalConfig();
  const known = new Map<string, KnownLibraryFolder>();
  for (const { label, path: folder } of listedLibraryFolders(config)) {
    if (!known.has(folder)) known.set(folder, { path: folder, label, spaces: [] });
  }
  for (const record of Object.values(config.spaces ?? {})) {
    if (!existsSync(record.path)) continue;
    for (const library of readLibraries(record.path)) {
      const entry = known.get(library.path) ?? { path: library.path, label: library.label, spaces: [] };
      entry.spaces.push(spaceLabel(record));
      known.set(library.path, entry);
    }
  }
  return [...known.values()].sort(byLabel);
}
