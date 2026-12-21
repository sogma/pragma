import { z } from "zod";
import { cut } from "../protocol/contextLibrary.ts";
import { documentBody } from "../protocol/frontmatter.ts";
import { type NoteLink, noteLinks } from "../protocol/markdownLinks.ts";
import { type MarkdownSection, outlineOf } from "../protocol/markdownSections.ts";
import { splitTitleHeading } from "../protocol/markdownTitle.ts";
import { createPathIndex, resolveWrittenPath } from "../protocol/pathIndex.ts";
import { dirnameOf } from "../protocol/rootedPath.ts";

export const PASSAGE_DESCRIPTION =
  "Find earlier writing about a question or passage. Ranks Markdown notes by shared words and shows each note's " +
  "best section, then possible references from other matching notes. Read the note to check the context. " +
  "Different wording can miss a match. An empty search does not establish that an idea is new.";

export const passageInput = {
  query: z.string().trim().min(1).describe("A question, sentence or passage to compare with the notes"),
  folder: z.string().optional().describe("Limit the search to this space folder and its subfolders"),
};

export interface Passage {
  path: string;
  line: number;
  heading?: string;
  anchor?: string;
  passage: string;
  score: number;
  linksTo?: string;
}

export interface PassageResults {
  matches: Passage[];
  references: Passage[];
}

// Preserve identifiers and decimals. Splitting "H6", "first_frame" or
// "0.45" makes unrelated numbers and names look alike.
const WORD = /[\p{L}\p{N}]+(?:(?:_|(?<=\p{N})\.(?=\p{N}))[\p{L}\p{N}]+)*/gu;
const words = (text: string) => text.toLowerCase().match(WORD) ?? [];

interface Counts {
  length: number;
  terms: Map<string, number>;
}

interface Section extends Counts {
  start: number;
  end: number;
  heading?: MarkdownSection;
}

interface Note {
  path: string;
  markdown: string;
  links: NoteLink[];
  sections: Section[];
}

function prefix(text: string, limit: number) {
  const chunk = cut(text, limit);
  const boundary = chunk.lastIndexOf(" ");
  return /\S/.test(text.charAt(chunk.length)) && boundary > limit / 2
    ? chunk.slice(0, boundary).trimEnd()
    : chunk.trimEnd();
}

const shortened = (text: string, limit: number) => (text.length > limit ? `${prefix(text, limit - 1)}…` : text);

// Keep the opening for the decision, then show the most distinctive
// match. Prefer a complete line to a clipped one of similar relevance.
function excerpt(lines: string[], weights: Map<string, number>, limit: number): string {
  if (limit <= 0) return "";
  const opening = lines[0] ?? "";
  const lead = prefix(opening, Math.floor(limit / 3));
  const room = limit - lead.length - 3;
  let best = opening;
  let offset = 0;
  let highest = 0;
  for (const line of lines) {
    for (const token of line.matchAll(WORD)) {
      const weight = weights.get(token[0].toLowerCase()) ?? 0;
      const value = line.length <= room ? weight : weight * 0.9;
      if (value > highest) {
        best = line;
        offset = token.index;
        highest = value;
      }
    }
  }
  if (limit < 12 || (best === opening && (best.length <= limit || offset < limit / 2))) {
    return shortened(best, limit);
  }
  let start = Math.max(0, Math.min(offset - Math.floor(room / 3), best.length - room));
  if (start && best[start - 1] !== " ") {
    const space = best.indexOf(" ", start);
    if (space !== -1 && space < offset) start = space + 1;
  }
  if (start && /[\uDC00-\uDFFF]/.test(best[start])) start--;
  return `${lead} … ${shortened(best.slice(start), room)}`;
}

/** One query over the caller's visible notes. Keep counts only for query
 * words, but include every section in the length and frequency statistics. */
export function createPassageSearch(query: string, excerptLimit = 320) {
  const wanted = new Set(words(query));
  const files: string[] = [];
  const notes: Note[] = [];
  const frequency = new Map<string, number>();
  let total = 0;
  let size = 0;

  function count(text: string): Counts {
    const tokens = words(text);
    const terms = new Map<string, number>();
    for (const token of tokens) {
      if (wanted.has(token)) terms.set(token, (terms.get(token) ?? 0) + 1);
    }
    return { length: tokens.length, terms };
  }

  function add(path: string, markdown: string): void {
    if (!wanted.size) return;
    files.push(path);
    const { lines, sections } = outlineOf(markdown);
    const body = documentBody(markdown);
    let start = markdown.slice(0, markdown.length - body.length).split("\n").length - 1;
    let heading: MarkdownSection | undefined;
    const found: Section[] = [];
    // Stop at the next heading, even a child. Counting a subsection again
    // under each parent would distort both frequency and length.
    function collect(end: number) {
      while (start < end && !lines[start].trim()) start++;
      if (start >= end) return;
      const counts = count(lines.slice(start, end).join("\n"));
      if (!counts.length) return;
      total++;
      size += counts.length;
      if (!counts.terms.size) return;
      for (const term of counts.terms.keys()) frequency.set(term, (frequency.get(term) ?? 0) + 1);
      found.push({ ...counts, start, end, heading });
    }
    for (const section of sections) {
      if (section.level > 4) continue;
      collect(section.start);
      start = section.start;
      heading = section;
    }
    collect(lines.length);
    // Parse links with the batched reads. Parsing every match at the end
    // can block unrelated requests for the duration of a second scan.
    if (found.length) {
      const links = markdown.includes("[") ? noteLinks(markdown) : [];
      notes.push({ path, markdown, sections: found, links });
    }
  }

  function results(limit = 9): PassageResults {
    if (!notes.length || limit <= 0) return { matches: [], references: [] };
    const average = size / total;
    const weights = new Map<string, number>();
    for (const [term, n] of frequency) weights.set(term, Math.log(1 + (total - n + 0.5) / (n + 0.5)));
    function score({ length, terms }: Counts) {
      const k1 = 1.2;
      const b = 0.75;
      const normalization = k1 * (1 - b + (b * length) / average);
      let sum = 0;
      for (const [term, n] of terms) sum += (weights.get(term) ?? 0) * (((k1 + 1) * n) / (n + normalization));
      return sum;
    }
    function best(note: Note) {
      let section = note.sections[0];
      let value = score(section);
      for (const other of note.sections.slice(1)) {
        const next = score(other);
        if (next > value) {
          section = other;
          value = next;
        }
      }
      return { note, section, value };
    }
    const ranked = notes.map(best).sort((a, b) => b.value - a.value || (a.note.path < b.note.path ? -1 : 1));
    function passage({ note, section, value }: ReturnType<typeof best>): Passage {
      const text = note.markdown.split("\n").slice(section.start, section.end);
      const intro = section.heading ? undefined : splitTitleHeading(text.join("\n"));
      const heading = section.heading?.title ?? intro?.title;
      const body = section.heading ? text.slice(1) : (intro?.rest.split("\n") ?? text);
      const lines = body.map((line) => line.trim()).filter(Boolean);
      return {
        path: note.path,
        line: section.start + 1,
        ...(heading && { heading: shortened(heading, 160) }),
        ...(section.heading?.anchor && section.heading.anchor.length <= 160 && { anchor: section.heading.anchor }),
        passage: excerpt(lines, weights, excerptLimit),
        score: value,
      };
    }
    const matches = ranked.slice(0, Math.min(7, limit)).map(passage);
    const references: Passage[] = [];
    if (matches.length === limit || matches.length === ranked.length) return { matches, references };

    // A private name can make a visible link ambiguous in the full index.
    // Resolve possible references using only the files in this search.
    const folders = new Set<string>();
    for (const file of files) {
      for (let dir = dirnameOf(file); dir && !folders.has(dir); dir = dirnameOf(dir)) folders.add(dir);
    }
    const index = createPathIndex({ files, folders: [...folders] });
    const targets = new Set(matches.map((match) => match.path));
    for (const hit of ranked.slice(matches.length)) {
      const { path, links } = hit.note;
      for (const link of links) {
        const target = resolveWrittenPath(dirnameOf(path), link.raw, link.form, (root) =>
          root === "space" ? index : undefined,
        );
        if (target?.type !== "file" || !targets.has(target.path)) continue;
        references.push({ ...passage(hit), linksTo: target.path });
        break;
      }
      if (references.length === 2 || matches.length + references.length === limit) break;
    }
    return { matches, references };
  }
  return { add, results };
}
