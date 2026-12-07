import { readFile } from "node:fs/promises";
import { parse } from "node-html-parser";
import { readTablePage } from "./tableReader.ts";
import type { TableFile } from "./types.ts";
import { emptyTable } from "./types.ts";

/** Graceful-fallback reader, same convention as every other file reader in
 * this codebase: a missing, empty, or malformed `.table.html` file never
 * throws, it just reads as a table with no columns/rows — what a brand-new
 * file created via "New File" looks like before anyone's defined its shape.
 *
 * For callers that never save what they read. One that saves parses the
 * text itself, below, which tells blank from unreadable. */
export async function readTableFile(filePath: string): Promise<TableFile> {
  try {
    return parseTableFile(await readFile(filePath, "utf8")) ?? emptyTable();
  } catch {
    return emptyTable();
  }
}

/** Blank text is a new, empty table; non-blank text that isn't one is
 * `undefined`, never an empty table. Saving that empty table back would
 * erase the file (docs/protocol.md's "Reading and write protection"). */
export function parseTableFile(raw: string): TableFile | undefined {
  if (!raw.trim()) return emptyTable();
  try {
    return readTablePage(parse(raw));
  } catch {
    return undefined;
  }
}
