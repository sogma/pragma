import { readFile } from "node:fs/promises";
import { parseTableFile } from "../protocol/tableFile.ts";
import { emptyTable, type TableFile } from "../protocol/types.ts";

/** For read-only callers, an unreadable Table contributes no columns or rows.
 * Callers that save must parse the text directly to distinguish a blank
 * file from one they would erase. */
export async function readTableFile(filePath: string): Promise<TableFile> {
  try {
    return parseTableFile(await readFile(filePath, "utf8")) ?? emptyTable();
  } catch {
    return emptyTable();
  }
}
