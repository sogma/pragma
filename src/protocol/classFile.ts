import { parse } from "node-html-parser";
import { readClassPage } from "./classReader.ts";
import { type ClassFile, emptyClass } from "./types.ts";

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
