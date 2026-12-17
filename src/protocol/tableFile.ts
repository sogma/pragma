import { parse } from "node-html-parser";
import { readTablePage } from "./tableReader.ts";
import { emptyTable, type TableFile } from "./types.ts";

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
