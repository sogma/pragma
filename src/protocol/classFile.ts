import { readFile } from "node:fs/promises";
import { parse } from "node-html-parser";
import { readClassPage } from "./classReader.ts";
import type { ClassFile } from "./types.ts";
import { emptyClass } from "./types.ts";

/** Graceful-fallback reader, as for every other kind: a missing, empty or
 * malformed file reads as an empty Class. For callers that never save
 * what they read; one that saves parses the text itself, below. */
export async function readClassFile(filePath: string): Promise<ClassFile> {
  try {
    return parseClassFile(await readFile(filePath, "utf8")) ?? emptyClass();
  } catch {
    return emptyClass();
  }
}

/** Blank text is a new, empty Class; non-blank text that isn't one is
 * `undefined`, never an empty Class, since saving that back would erase
 * the file (docs/protocol.md's "Reading and write protection"). */
export function parseClassFile(raw: string): ClassFile | undefined {
  if (!raw.trim()) return emptyClass();
  try {
    return readClassPage(parse(raw));
  } catch {
    return undefined;
  }
}
