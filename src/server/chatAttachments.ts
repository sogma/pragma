import {
  findSection,
  type MarkdownOutline,
  outlineOf,
  requestedAnchor,
  sectionText,
} from "../protocol/markdownSections.ts";
import { isMarkdownFile } from "../protocol/types.ts";

const INDEX_CHARS = 480;
const MAX_ANCHOR_CHARS = 100;
export const PASSAGE_CHARS = 8_000;

// Extracted pages can contain literal headings and unmatched code fences.
// Only the numbered page breaks delimit sections in a PDF snapshot.
function attachmentOutline(name: string, text: string): MarkdownOutline {
  if (!/\.pdf(?: \d+)?\.md$/i.test(name) || !text.startsWith("## Page 1\n\n")) return outlineOf(text);
  const lines = text.split("\n");
  const sections: MarkdownOutline["sections"] = [];
  for (let start = 0; start < lines.length; start++) {
    if ((start && lines[start - 1] !== "") || lines[start + 1] !== "") continue;
    const page = sections.length + 1;
    const title = `Page ${page}`;
    if (lines[start] !== `## ${title}`) continue;
    const previous = sections.at(-1);
    if (previous) previous.end = start;
    sections.push({ level: 2, title, anchor: `page-${page}`, start, end: lines.length });
  }
  return { lines, sections };
}

// The reference travels with every follow-up. A heading can itself be a
// whole paragraph, so bound the index by characters and keep anchors intact.
export function sectionIndex(name: string, text: string): string {
  if (!isMarkdownFile(name) || !/^#{1,6}\s/m.test(text)) return "";
  const { sections } = attachmentOutline(name, text);
  if (!sections.length) return "";
  if (sections.length > 1 && sections.every((section, at) => section.anchor === `page-${at + 1}`)) {
    return ` Sections page-1 through page-${sections.length}.`;
  }
  let index = "";
  for (const { anchor } of sections) {
    if (!anchor || anchor.length > MAX_ANCHOR_CHARS) continue;
    if (index.length + anchor.length + 2 > INDEX_CHARS) return ` Sections include ${index}…`;
    index += `${index ? ", " : ""}${anchor}`;
  }
  return index ? ` Sections include ${index}.` : "";
}

export function attachmentReference(name: string, text: string): string {
  return `Thread attachment "${name}" (${text.length} characters).${sectionIndex(name, text)}`;
}

export interface AttachmentBlock {
  name: string;
  section?: string;
  body: string;
  text: string;
  subsections?: ReadonlyMap<string, string>;
}

interface IncludedSection {
  anchor?: string;
  text: string;
  subsections?: Map<string, string>;
}

export function attachmentSections(name: string, text: string, anchors: ReadonlySet<string> | "whole") {
  const selected: IncludedSection[] = [];
  if (anchors === "whole") {
    selected.push({ text });
    if (text.length > PASSAGE_CHARS || !/^#{1,6}\s/m.test(text)) return selected;
  } else if (!isMarkdownFile(name)) return;

  // Resolve against the entire file. A heading outside the supplied parent
  // can change a child's suffix or collide with its numbered anchor.
  const outline = attachmentOutline(name, text);
  const counts = new Map<string, number>();
  for (const { anchor } of outline.sections) counts.set(anchor, (counts.get(anchor) ?? 0) + 1);
  if (anchors !== "whole") {
    for (const anchor of anchors) if (!anchor || counts.get(anchor) !== 1) return;
  }

  let end = anchors === "whole" ? outline.lines.length : 0;
  for (const section of outline.sections) {
    const { anchor, start } = section;
    if (start < end) {
      const parent = selected.at(-1);
      if (!parent || parent.text.length > PASSAGE_CHARS || !anchor || counts.get(anchor) !== 1) continue;
      parent.subsections ??= new Map();
      parent.subsections.set(anchor, sectionText(outline, section));
    } else if (anchors !== "whole" && anchors.has(anchor)) {
      selected.push({ anchor, text: sectionText(outline, section) });
      end = section.end;
    }
  }
  return selected;
}

// Match only a complete passage in a block that fit this turn's prompt.
// An identical prefix can have more text after it.
export function suppliedAttachmentSource(
  blocks: readonly AttachmentBlock[],
  input: { name: string; section?: string },
  output: ReturnType<typeof attachmentPassage>,
) {
  if (output.offset !== 0 || output.next !== undefined) return;
  const anchor = input.section ? requestedAnchor(input.section) : undefined;
  for (const { name, section, body, subsections } of blocks) {
    if (name !== input.name) continue;
    if (section === anchor && body === output.text) return anchor ? "attachment section" : "complete attachment";
    if (!anchor || subsections?.get(anchor) !== output.text) continue;
    if (!section) return "section of the complete attachment";
    return section.length <= MAX_ANCHOR_CHARS ? `subsection under #${section}` : "matching subsection";
  }
}

export interface TextPassage {
  query?: string;
  offset?: number;
  length?: number;
}

export function attachmentPassage(
  name: string,
  text: string,
  { section, ...passage }: TextPassage & { section?: string },
) {
  if (section) {
    const outline = attachmentOutline(name, text);
    const part = findSection(outline, section);
    if (!part) throw new Error("No such section. Try a literal query or a character offset.");
    text = sectionText(outline, part);
  }
  return textPassage(text, passage);
}

// Keep the source fields and put the range in a fixed order so explicitly
// passing either default gives the same read key as omitting it.
export function passageWithDefaults<T extends TextPassage>({
  query,
  offset = 0,
  length = query ? 2_000 : PASSAGE_CHARS,
  ...source
}: T) {
  return { ...source, query, offset, length };
}

export function textPassage(text: string, passage: TextPassage) {
  const { query, offset, length } = passageWithDefaults(passage);
  if (offset > text.length) throw new Error(`This text is only ${text.length} characters long.`);
  if (query && query.length > length) throw new Error("The query must fit within the requested passage.");
  const match = query ? text.indexOf(query, offset) : offset;
  if (match === -1) throw new Error("No exact match. Try a shorter query or a different offset.");
  const before = query ? Math.min(300, Math.floor((length - query.length) / 4)) : 0;
  const start = characterBoundary(text, Math.max(offset, match - before));
  const end = characterBoundary(text, Math.min(text.length, start + length));
  if (start === end && end < text.length) throw new Error("Increase length to include a whole character.");
  return { offset: start, text: text.slice(start, end), ...(end < text.length && { next: end }) };
}

// Continuations must leave both halves of a surrogate pair on the same side.
export function characterBoundary(text: string, offset: number): number {
  return offset > 0 && /[\uDC00-\uDFFF]/.test(text.charAt(offset)) ? offset - 1 : offset;
}
