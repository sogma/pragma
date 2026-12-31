// The size Tables a sizes folder holds (src/protocol/sizePresets.ts), read
// from disk: a listed folder's, and Pragma's own.

import { bundled } from "../config/bundled.ts";
import { readSizes, readSizeTable, type SizeEntry, type SizeSource, sizeTablePaths } from "../protocol/sizePresets.ts";
import { contentFiles } from "./contentFiles.ts";
import { readTableFile } from "./readTableFile.ts";
import { buildTree } from "./tree.ts";

/** The sizes a listing holds, each Table read from where `fileOf` puts its
 * listed path. A Table that doesn't read holds none. */
export async function readSizeTree(
  listing: readonly SizeSource[],
  fileOf: (path: string) => string,
): Promise<SizeEntry[]> {
  const paths = sizeTablePaths(listing);
  const read = await Promise.all(paths.map(async (at) => readSizeTable(await readTableFile(fileOf(at)))));
  const groups = new Map(paths.map((at, index) => [at, read[index]]));
  return readSizes(listing, (at) => groups.get(at));
}

/** Pragma's own size Tables, each path relative to where Pragma keeps them. */
export async function listPragmaSizes(): Promise<SizeEntry[]> {
  const dir = bundled.presets.sizes;
  if (!contentFiles.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  const listing = await buildTree(dir, dir);
  return readSizeTree(listing, (at) => contentFiles.path(dir, ...at.split("/")));
}
