// The LUT files Pragma ships, and which of a space's LUTs are copies of them.

import path from "node:path";
import { PACKAGE_ROOT } from "../config/packageRoot.ts";
import { isCopyName } from "../protocol/entryName.ts";
import { type LutEntry, lutsIn, PRAGMA_LUTS, readLuts } from "../protocol/presets.ts";
import { contentFiles } from "./contentFiles.ts";
import { buildTree } from "./tree.ts";

// Beside Pragma's templates rather than under src/, so a packaged build has
// them only through electron-builder.yml's templates entry and
// scripts/pack-npm.mjs.
const LUT_FILES = path.join(PACKAGE_ROOT, "templates/luts");

const fileOf = (address: string): string => path.join(LUT_FILES, ...address.slice(PRAGMA_LUTS.length).split("/"));

const addressed = (entries: readonly LutEntry[]): LutEntry[] =>
  entries.map((entry) => {
    const at = `${PRAGMA_LUTS}${entry.path}`;
    return entry.kind === "group" ? { ...entry, path: at, entries: addressed(entry.entries) } : { ...entry, path: at };
  });

/** The LUT files Pragma ships, each path its address. */
export async function listPragmaLuts(): Promise<LutEntry[]> {
  if (!contentFiles.statSync(LUT_FILES, { throwIfNoEntry: false })?.isDirectory()) return [];
  return addressed(readLuts(await buildTree(LUT_FILES, LUT_FILES)));
}

/** Where the LUT at `address` is on disk, or undefined for none Pragma ships.
 * Looked up in the listing, so an address can name no other file. */
export async function pragmaLutFile(address: string): Promise<string | undefined> {
  const found = lutsIn(await listPragmaLuts()).find((lut) => lut.path === address);
  return found && fileOf(found.path);
}

/** `entries`, from a LUT folder of the space's, with each copy of a LUT Pragma
 * ships marked: the same bytes under the same name, a copy's number aside. A
 * file renamed or changed since is the space's own. `onDisk` says where a
 * listed path is. */
export async function markCopies(entries: readonly LutEntry[], onDisk: (path: string) => string): Promise<LutEntry[]> {
  const shipped = lutsIn(await listPragmaLuts());
  const mark = async (entry: LutEntry): Promise<LutEntry> => {
    if (entry.kind === "group") return { ...entry, entries: await Promise.all(entry.entries.map(mark)) };
    for (const { name, path: address } of shipped) {
      // The name first: every load of the space's tree asks, and it spares
      // reading any other LUT.
      if (!isCopyName(entry.name, name)) continue;
      if (await sameBytes(onDisk(entry.path), fileOf(address))) return { ...entry, copyOf: address };
    }
    return entry;
  };
  return Promise.all(entries.map(mark));
}

async function sameBytes(one: string, other: string): Promise<boolean> {
  try {
    const sizes = await Promise.all([one, other].map(async (file) => (await contentFiles.stat(file)).size));
    if (sizes[0] !== sizes[1]) return false;
    const [bytes, others] = await Promise.all([one, other].map((file) => contentFiles.readBytes(file)));
    return bytes.equals(others);
  } catch {
    // Gone since it was listed, or unreadable: listed as any LUT is.
    return false;
  }
}
