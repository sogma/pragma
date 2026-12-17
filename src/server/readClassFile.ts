import { readFile } from "node:fs/promises";
import { parseClassFile } from "../protocol/classFile.ts";
import { type ClassFile, emptyClass } from "../protocol/types.ts";

/** Search treats an unreadable Class as having no words. Never use that
 * fallback for membership, where an empty Class includes the whole root. */
export async function readClassFile(filePath: string): Promise<ClassFile> {
  try {
    return parseClassFile(await readFile(filePath, "utf8")) ?? emptyClass();
  } catch {
    return emptyClass();
  }
}
