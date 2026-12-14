import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import type { TakeAsked } from "../protocol/api.ts";
import { fileStemFor, isHiddenName } from "../protocol/entryName.ts";
import { refuseLink } from "./rootedFiles.ts";

/** How a result's name begins, before `_`, its digest, `_` and its take: the
 * prefix as its run filled the dates in, and as typed, placeholders and all,
 * which a result already made is matched against. Both are "" for a blank
 * prefix, which leaves the name's `_` first and which every result found
 * carries. */
export interface ResultStart {
  filled: string;
  typed: string;
}

// The placeholders the host fills, named in any case as every placeholder
// is.
const PLACEHOLDERS = /\{\{\$[a-z]+(?::[^{}\n]*)?\}\}/gi;

// The private-use characters a typed prefix's placeholders stand as while it
// is repaired, so the repair never reaches inside one.
const MARK = 0xe000;
const MARKS = /[-]/g;

/** A result's start from its node's prefix, as filled and as typed, each
 * repaired as a file name is. A blank prefix starts with nothing, never the
 * prompt, which a folder of results would all start alike. */
export function resultStart(filled: string | undefined, typed: string | undefined, extension: RegExp): ResultStart {
  const start = fileStemFor(filled ?? "", extension);
  if (!start) return { filled: "", typed: "" };
  const placeholders: string[] = [];
  const marked = (typed ?? filled ?? "").replace(PLACEHOLDERS, (placeholder) => {
    placeholders.push(placeholder);
    return String.fromCharCode(MARK + placeholders.length - 1);
  });
  const repaired = fileStemFor(marked, extension).replace(
    MARKS,
    (mark) => placeholders[mark.charCodeAt(0) - MARK] ?? "",
  );
  return { filled: start, typed: repaired };
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A typed start as a pattern of names: its own words as they stand and each
// placeholder any value, so a result made on another day still carries it.
function startPattern(typed: string): string {
  const text = typed.normalize("NFC");
  let pattern = "";
  let from = 0;
  for (const match of text.matchAll(PLACEHOLDERS)) {
    pattern += `${escapeRegExp(text.slice(from, match.index))}.+?`;
    from = match.index + match[0].length;
  }
  return pattern + escapeRegExp(text.slice(from));
}

/** The take a request asks for, given the highest these inputs have in the
 * folder or a running job: "new" is one past it, "newest" is it. Read from
 * the highest number in the names, never a count of files, so a take deleted
 * between them never sends a new take onto one that exists. */
export function pickTake(asked: TakeAsked, highest: number): number {
  return asked === "newest" && highest > 0 ? highest : highest + 1;
}

// The end of a result's name for these inputs: `_`, the digest, `_`, the
// take and an extension, in any case. A take matches by its number, so one
// renamed with more or fewer leading zeros is the same take.
const takeEnding = (digest: string, take: number | "any") =>
  new RegExp(`_${digest}_${take === "any" ? "(\\d+)" : `0*${take}`}\\.[a-z0-9]+$`, "i");

/** The file already in the folder for these inputs and this take. One
 * carrying `start` comes first, and `carried` says whether the one found
 * does; one that doesn't is copied to the request's prefix.
 *
 * Only a regular file is found: callers read it without resolving it again,
 * and a link can point anywhere. A link carrying the start refuses, as
 * docs/protocol.md's Symbolic links says of a write naming one; read as
 * absent, the run would pay again and its save would replace the link. */
export async function findResult(
  folderPath: string,
  digest: string,
  take: number,
  start: ResultStart,
): Promise<{ found: string; carried: boolean } | undefined> {
  const ending = takeEnding(digest, take);
  const carries = new RegExp(`^${startPattern(start.typed)}$`, "i");
  const carried = (entry: Dirent) =>
    start.typed === "" || carries.test(entry.name.normalize("NFC").replace(ending, ""));
  const digested = (await readdir(folderPath, { withFileTypes: true })).filter(
    (entry) => !isHiddenName(entry.name) && ending.test(entry.name),
  );
  const link = digested.find((entry) => entry.isSymbolicLink() && carried(entry));
  if (link) refuseLink(folderPath, path.join(folderPath, link.name));
  const files = digested.filter((entry) => entry.isFile());
  const found = files.find(carried) ?? files[0];
  return found && { found: found.name, carried: carried(found) };
}

/** The highest take any result in the folder has for these inputs, whatever
 * its prefix; 0 when none has one. */
export async function highestTake(folderPath: string, digest: string): Promise<number> {
  const ending = takeEnding(digest, "any");
  let highest = 0;
  for (const name of await readdir(folderPath)) {
    const take = isHiddenName(name) ? 0 : Number(ending.exec(name)?.[1] ?? 0);
    if (Number.isSafeInteger(take)) highest = Math.max(highest, take);
  }
  return highest;
}

/** Saves a new result as its start, then `_`, the digest, `_` and the take,
 * four digits at least. `write` gets the name's path without an extension
 * and answers the path it wrote. */
export async function saveResult(
  folderPath: string,
  start: ResultStart,
  digest: string,
  take: number,
  write: (base: string) => Promise<string>,
): Promise<string> {
  return write(path.join(folderPath, `${start.filled}_${digest}_${String(take).padStart(4, "0")}`));
}
