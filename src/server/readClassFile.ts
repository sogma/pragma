import { parseClassFile } from "../protocol/classFile.ts";
import { type ClassFile, emptyClass } from "../protocol/types.ts";
import { contentFiles } from "./contentFiles.ts";

/** Search treats an unreadable Class as having no words. Never use that
 * fallback for membership, where an empty Class includes the whole root. */
export async function readClassFile(filePath: string): Promise<ClassFile> {
  try {
    return parseClassFile(await contentFiles.readText(filePath)) ?? emptyClass();
  } catch {
    return emptyClass();
  }
}
