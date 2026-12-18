import { type ParsedAppletFile, parseAppletFile } from "../protocol/appletFile.ts";
import { contentFiles } from "./contentFiles.ts";

/** Only an absent file means an empty Applet. A failed read must never
 * silently replace the user's HTML with an empty document. */
export async function readAppletFile(filePath: string): Promise<ParsedAppletFile> {
  const html = await contentFiles.readText(filePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  return parseAppletFile(html);
}
