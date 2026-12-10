// A screenplay's opening, for its gallery tile: its lines as written from the
// top of the script, framed as every reader of one frames them
// (fountainLines.ts). What Fountain never prints is left out: the title page,
// boneyard, notes, synopses, sections and page breaks. Blank lines stay, one
// for a run, since the element rules read a line by the blank above it.
import { fountainNotes, frameLine, type NoteSpan, startFrame } from "./fountainLines.ts";

/** The opening of the Fountain `source`, up to about `maxChars` of text, or
 * undefined where it prints nothing. */
export function fountainOpening(source: string, maxChars: number): string | undefined {
  const notes = fountainNotes(source);
  const frame = startFrame();
  const kept: string[] = [];
  let chars = 0;
  let from = 0;
  for (const raw of source.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const lineFrom = from;
    from += raw.length + 1;
    const kind = frameLine(frame, line);
    if (kind === "blank") {
      if (kept.length > 0 && kept.at(-1) !== "") kept.push("");
      continue;
    }
    if (kind !== "text") continue;
    // A line holding only a note, or a line of spaces, is passed over
    // rather than read as blank, which would part a cue from its speech.
    const text = withoutNotes(line, lineFrom, notes).trimEnd();
    const trimmed = text.trim();
    if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith("=")) continue;
    kept.push(text);
    chars += trimmed.length;
    if (chars >= maxChars) break;
  }
  while (kept.at(-1) === "") kept.pop();
  return kept.length > 0 ? kept.join("\n") : undefined;
}

// The line starting at `lineFrom` with every part of a note cut out.
function withoutNotes(line: string, lineFrom: number, notes: readonly NoteSpan[]): string {
  const lineTo = lineFrom + line.length;
  let text = "";
  let at = lineFrom;
  for (const note of notes) {
    if (note.to <= lineFrom || note.from >= lineTo) continue;
    if (note.from > at) text += line.slice(at - lineFrom, note.from - lineFrom);
    at = Math.max(at, Math.min(note.to, lineTo));
  }
  return text + line.slice(at - lineFrom);
}
