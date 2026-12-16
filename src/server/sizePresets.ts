// The size Tables a sizes folder holds (src/protocol/sizePresets.ts), read
// from disk: a listed folder's, and Pragma's own.

import { statSync } from "node:fs";
import path from "node:path";
import { PACKAGE_ROOT } from "../config/packageRoot.ts";
import { readSizes, readSizeTable, type SizeEntry, type SizeSource, sizeTablePaths } from "../protocol/sizePresets.ts";
import { readTableFile } from "../protocol/tableFile.ts";
import { buildTree } from "./tree.ts";

// Pragma's own, beside its templates rather than under src/, so a packaged
// build has them only through electron-builder.yml's templates entry and
// scripts/pack-npm.mjs.
const PRAGMA_SIZES = path.join(PACKAGE_ROOT, "templates/sizes");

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
  if (!statSync(PRAGMA_SIZES, { throwIfNoEntry: false })?.isDirectory()) return [];
  const listing = await buildTree(PRAGMA_SIZES, PRAGMA_SIZES);
  return readSizeTree(listing, (at) => path.join(PRAGMA_SIZES, ...at.split("/")));
}
