import { parseTableFile } from "../protocol/tableFile.ts";
import { emptyTable, type TableFile } from "../protocol/types.ts";
import { contentFiles } from "./contentFiles.ts";

/** For read-only callers, an unreadable Table contributes no columns or rows.
 * Callers that save must parse the text directly to distinguish a blank
 * file from one they would erase. */
export async function readTableFile(filePath: string): Promise<TableFile> {
  try {
    return parseTableFile(await contentFiles.readText(filePath)) ?? emptyTable();
  } catch {
    return emptyTable();
  }
}
