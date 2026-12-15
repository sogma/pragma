// docs/protocol.md's World names: which lines of a Fountain screenplay names
// are read from, and how a cue and a heading are read. The rest of the rule,
// running text and the documents names stand for, is glossaryNames.ts's, so
// a screenplay links what any other text would.

import { fountainToken, settledToken } from "./fountainElements.ts";
import { fountainNotes, frameLine, startFrame } from "./fountainLines.ts";
import { sceneNumber } from "./fountainSceneNumber.ts";
import { findNames, type NameResolver, type TextName, type TextSpan } from "./glossaryNames.ts";
import { dirnameOf } from "./rootedPath.ts";
import { type ScopeBlocks, settingFolder, settingFolderFor, settingValue, WORLD_SETTING } from "./scopeSettings.ts";

/** The kinds of screenplay line a name is read from. */
export type WorldNameLine = "character" | "scene-heading" | "action";

const WORLD_NAME_LINES: Record<string, WorldNameLine> = {
  "fountain-character": "character",
  "fountain-character-dual": "character",
  "fountain-scene-heading": "scene-heading",
  "fountain-action": "action",
};

/** The kind of line a settled Fountain token's names are read from, or
 * undefined for a line whose names never link. */
export function worldNameLine(token: string): WorldNameLine | undefined {
  return Object.hasOwn(WORLD_NAME_LINES, token) ? WORLD_NAME_LINES[token] : undefined;
}

/** The folder holding the world of the screenplay at `docPath`: the one the
 * World setting of its nearest scope that sets one names, or undefined. */
export function worldFolder(blocks: ScopeBlocks, docPath: string): string | undefined {
  return settingFolderFor(blocks, dirnameOf(docPath), WORLD_SETTING);
}

/** Every folder a scope's World setting names in one root, by `settings`,
 * each scope's `pragma` value by its folder there, "" being the root's own. */
export function worldFolders(settings: Readonly<Record<string, unknown>>): string[] {
  const folders = Object.entries(settings).flatMap(([scope, block]) => {
    const value = settingValue(block, WORLD_SETTING);
    const folder = typeof value === "string" && value.trim() !== "" ? settingFolder(scope, value) : undefined;
    return folder === undefined ? [] : [folder];
  });
  return [...new Set(folders)];
}

const CUE = /^(\s*@?\s*)(.*?)\s*(?:\([^)]*\)\s*)*\^?\s*$/;
const HEADING_PREFIX = /^\s*(?:\.(?!\.)|(?:int\.?\/ext|ext\.?\/int|i\.?\/e|int|ext|est)(?:\.\s*|\s+))/i;
const NOTE = /\[\[.*?\]\]/g;

// A line's notes, which hold no names: `[[…]]` on one line.
function notesIn(text: string): TextSpan[] {
  return [...text.matchAll(NOTE)].map((note) => ({ from: note.index, to: note.index + note[0].length }));
}

/** The names in one screenplay line that resolve, by docs/protocol.md's
 * World names rules. Spans are offsets into `text`. */
export function findWorldNames(text: string, line: WorldNameLine, resolve: NameResolver): TextName[] {
  const names: TextName[] = [];
  if (line === "character") {
    const cue = CUE.exec(text);
    if (!cue) return names;
    const from = cue[1].length;
    const to = from + cue[2].length;
    const path = to > from ? resolve(text.slice(from, to)) : undefined;
    if (path !== undefined) names.push({ from, to, path });
    return names;
  }

  const skip = notesIn(text);
  if (line === "scene-heading") {
    const prefix = HEADING_PREFIX.exec(text);
    if (!prefix) return names;
    const from = prefix[0].length;
    // Notes are blanked to find the parts, so a note at the end never joins
    // the last part and a ` - ` inside one splits nothing. Names resolve on
    // the text itself, where a note inside a part is no space, as between an
    // action line's words.
    const blanked = text.replace(NOTE, (note) => " ".repeat(note.length));
    const number = sceneNumber(text);
    const ends = headingPartEnds(blanked, from, number ? number.from : text.length);
    const joined = joinedParts(text, blanked, from, ends, resolve);
    if (joined) return [joined];
    // The location is the first part alone, every word in it read.
    return findNames(text, resolve, { from, to: ends[0], skip, anyCase: true });
  }
  return findNames(text, resolve, { skip });
}

// Where each ` - `-separated part of a heading's location ends; the last
// ends at `to`.
function headingPartEnds(text: string, from: number, to: number): number[] {
  const ends: number[] = [];
  for (let dash = text.indexOf(" - ", from); dash !== -1 && dash < to; dash = text.indexOf(" - ", dash + 3)) {
    ends.push(dash);
  }
  ends.push(to);
  return ends;
}

// Two or more leading parts, longest first, matched whole: a room's file
// carries its master location's name (`VOSTOK STATION - KITCHEN`), and a
// later part on its own is never tried, so the time of day never links.
function joinedParts(
  text: string,
  blanked: string,
  from: number,
  ends: number[],
  resolve: NameResolver,
): TextName | undefined {
  const start = from + (/^\s*/.exec(blanked.slice(from))?.[0].length ?? 0);
  for (let last = ends.length - 1; last > 0; last--) {
    const to = start + blanked.slice(start, ends[last]).trimEnd().length;
    const path = resolve(text.slice(start, to));
    if (path !== undefined) return { from: start, to, path };
  }
  return undefined;
}

/** Every world file a screenplay's source names, once each, in the order it
 * first names them. Each line gets the kind an editor draws it as: framed,
 * given its element token, a cue settled against the line below, and a line
 * inside a note over several lines taking the kind of the line it opened on.
 * Nothing inside a note is a name. */
export function worldFilesNamed(source: string, resolve: NameResolver): string[] {
  const lines: { from: number; text: string; token?: string }[] = [];
  const frame = startFrame();
  let afterBlank = true;
  let inDialogue = false;
  let from = 0;
  for (const raw of source.split("\n")) {
    const text = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const line: { from: number; text: string; token?: string } = { from, text };
    lines.push(line);
    from += raw.length + 1;
    // Only an empty line is blank, inside a boneyard too, as an editor's
    // tokenizer is told of one.
    if (text === "") {
      frameLine(frame, "");
      afterBlank = true;
      inDialogue = false;
      continue;
    }
    const kind = frameLine(frame, text);
    const blankAbove = afterBlank;
    afterBlank = false;
    if (kind === "boneyard") inDialogue = false;
    if (kind !== "text") continue;
    const read = fountainToken(text.trim(), blankAbove, inDialogue);
    inDialogue = read.inDialogue;
    line.token = read.token;
  }

  const settled = lines.map((line, index) => line.token && settledToken(line.token, lines[index + 1]?.text));
  const notes = fountainNotes(source);
  const lineAt = (offset: number) => lines.findLastIndex((line) => line.from <= offset);
  const found: string[] = [];
  lines.forEach((line, index) => {
    const note = notes.find((span) => span.from < line.from && line.from < span.to);
    const token = note ? settled[lineAt(note.from)] : settled[index];
    const nameLine = token && worldNameLine(token);
    if (!nameLine) return;
    for (const name of findWorldNames(line.text, nameLine, resolve)) {
      const start = line.from + name.from;
      const end = line.from + name.to;
      if (notes.some((span) => start < span.to && end > span.from)) continue;
      if (!found.includes(name.path)) found.push(name.path);
    }
  });
  return found;
}
