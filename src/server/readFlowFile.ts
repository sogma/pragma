import { emptyFlowFile, parseFlowFile } from "../protocol/flowFile.ts";
import type { FlowFile } from "../protocol/types.ts";
import { contentFiles } from "./contentFiles.ts";

/** Graceful-fallback reader: a missing, empty, or malformed `.flow.html` file
 * — or one missing its graph block — never throws, it just reads as an empty
 * graph.
 *
 * For callers that never save what they read. One that saves parses the
 * text itself, which tells blank from unreadable. */
export async function readFlowFile(filePath: string): Promise<FlowFile> {
  let html: string;
  try {
    html = await contentFiles.readText(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return emptyFlowFile("");
    throw error;
  }
  return parseFlowFile(html) ?? emptyFlowFile(html);
}
