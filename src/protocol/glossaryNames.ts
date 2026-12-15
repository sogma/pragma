// docs/protocol.md's World names, the part every kind of text shares: which
// documents a folder's names stand for, and which spans of running text name
// one. What a format reads names from (a screenplay's cues and headings)
// sits on top of this, so every reader links the same names to the same
// documents.

import { entryNameKey } from "./entryName.ts";
import { createNameIndex, type NameIndex, uniqueStem } from "./nameIndex.ts";
import { mediaTypeForPath } from "./types.ts";

/** A name that resolves: its span in the text and the document it names. */
export interface TextName {
  from: number;
  to: number;
  path: string;
}

/** The one document a name stands for, or undefined. */
export type NameResolver = (name: string) => string | undefined;

/** A span of a text that holds no running text, such as a screenplay's note. */
export interface TextSpan {
  from: number;
  to: number;
}

/** Every document under `folder`, subfolders included, indexed by name; ""
 * is the root. The folder compares folded, as entry names do.
 * Media stays out so a picture saved beside its note, `Lina.jpg` beside
 * `Lina.md`, never makes the name ambiguous and unlinks it. */
export function createGlossaryIndex(paths: readonly string[], folder: string): NameIndex {
  const prefix = folder === "" ? "" : entryNameKey(`${folder}/`);
  return createNameIndex(
    paths.filter((filePath) => entryNameKey(filePath).startsWith(prefix) && !mediaTypeForPath(filePath)),
  );
}

/** The one document whose basename, extension stripped, is `name`; two
 * sharing it leave the name unlinked. */
export function resolveGlossaryName(index: NameIndex, name: string): string | undefined {
  return uniqueStem(index, name.replace(/\s+/g, " ").trim());
}

/** Where in a line names are read: from `from` to `to`, never inside a
 * `skip` span. `anyCase` reads every word, not only capitalised ones. */
export interface NameScan {
  from?: number;
  to?: number;
  skip?: readonly TextSpan[];
  anyCase?: boolean;
}

interface Word {
  from: number;
  // End of the word less a possessive `'s`, which is tried with and without.
  to: number;
  end: number;
}

const WORD = /[\p{L}\p{N}](?:[\p{L}\p{N}'’-]*[\p{L}\p{N}])?/gu;
const POSSESSIVE = /['’]s$/i;

/** The names in one line of running text that resolve: each run of
 * capitalised words, the longest span that resolves first, scanning from the
 * left. Spans are offsets into `text`. */
export function findNames(text: string, resolve: NameResolver, scan: NameScan = {}): TextName[] {
  const { from = 0, to = text.length, skip = [], anyCase = false } = scan;
  const names: TextName[] = [];
  const eligible = anyCase ? () => true : isCapitalised;
  for (const run of wordRuns(text, from, to, skip, eligible)) matchRun(text, run, resolve, names);
  return names;
}

// The first cased letter decides, not the first character, so `3D` counts
// and `30s` doesn't.
function isCapitalised(text: string): boolean {
  return /^[^\p{Lu}\p{Ll}]*\p{Lu}/u.test(text);
}

function blanked(text: string, skip: readonly TextSpan[]): string {
  let result = text;
  for (const span of skip) {
    const from = Math.max(0, span.from);
    const to = Math.min(result.length, span.to);
    if (to > from) result = result.slice(0, from) + " ".repeat(to - from) + result.slice(to);
  }
  return result;
}

// Runs of eligible words with only whitespace between them. Skipped spans
// are blanked before the scan, so nothing inside one is read as a name, but
// the gaps are checked in the original text: a skipped span between two
// words is not whitespace.
function wordRuns(
  text: string,
  from: number,
  to: number,
  skip: readonly TextSpan[],
  eligible: (word: string) => boolean,
): Word[][] {
  const scanned = blanked(text.slice(0, to), skip);
  const runs: Word[][] = [];
  let run: Word[] = [];
  for (const match of scanned.matchAll(WORD)) {
    if (match.index < from) continue;
    const end = match.index + match[0].length;
    const word = { from: match.index, to: POSSESSIVE.test(match[0]) ? end - 2 : end, end };
    const isEligible = eligible(text.slice(word.from, word.to));
    const previous = run.at(-1);
    if (previous && (!isEligible || !/^\s+$/.test(text.slice(previous.end, word.from)))) {
      runs.push(run);
      run = [];
    }
    if (isEligible) run.push(word);
  }
  if (run.length) runs.push(run);
  return runs;
}

// Longest span first, scanning from the left, so `THE THING` links whole
// before `THING` alone is tried.
function matchRun(text: string, run: Word[], resolve: NameResolver, out: TextName[]): void {
  let start = 0;
  while (start < run.length) {
    const found = longestFrom(text, run, start, resolve);
    if (!found) {
      start++;
      continue;
    }
    out.push(found.name);
    start = found.next;
  }
}

function longestFrom(
  text: string,
  run: Word[],
  start: number,
  resolve: NameResolver,
): { name: TextName; next: number } | undefined {
  const from = run[start].from;
  for (let last = run.length - 1; last >= start; last--) {
    const ends = run[last].to === run[last].end ? [run[last].end] : [run[last].end, run[last].to];
    for (const to of ends) {
      const path = resolve(text.slice(from, to));
      if (path !== undefined) return { name: { from, to, path }, next: last + 1 };
    }
  }
  return undefined;
}
