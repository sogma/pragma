import { findSection, type MarkdownOutline, outlineOf, sectionText } from "../protocol/markdownSections.ts";
import { isMarkdownFile } from "../protocol/types.ts";

const INDEX_CHARS = 480;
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
    if (!anchor || anchor.length > 100) continue;
    if (index.length + anchor.length + 2 > INDEX_CHARS) return ` Sections include ${index}…`;
    index += `${index ? ", " : ""}${anchor}`;
  }
  return index ? ` Sections include ${index}.` : "";
}

export function attachmentReference(name: string, text: string): string {
  return `Thread attachment "${name}" (${text.length} characters).${sectionIndex(name, text)}`;
}

interface AttachmentSection {
  anchor: string;
  text: string;
}

export interface AttachmentBlock {
  name: string;
  section?: AttachmentSection;
  text: string;
}

// Automatically include only unambiguous, literal anchors. A numbered
// repeat can collide with another heading's own anchor. A parent already
// includes its children, even if the request names a child first.
export function attachmentSections(name: string, text: string, anchors: ReadonlySet<string>) {
  if (!isMarkdownFile(name)) return;
  const outline = attachmentOutline(name, text);
  const found = new Set<string>();
  const selected: AttachmentSection[] = [];
  let end = 0;
  for (const section of outline.sections) {
    const { anchor, start } = section;
    if (!anchors.has(anchor)) continue;
    if (!anchor || found.has(anchor)) return;
    found.add(anchor);
    if (start < end) continue;
    selected.push({ anchor, text: sectionText(outline, section) });
    end = section.end;
  }
  if (found.size === anchors.size) return selected;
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

export function textPassage(text: string, { query, offset = 0, length = query ? 2_000 : PASSAGE_CHARS }: TextPassage) {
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
