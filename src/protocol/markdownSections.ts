// A Markdown document's sections, by its headings, for a model to read one
// at a time: Pragma's spec through the assistant, a long note through a
// generation's look. A section runs from its heading to the next heading of
// its level or above, so it holds its subsections.
import { documentBody } from "./frontmatter.ts";
import { titleHeadingSpan } from "./markdownTitle.ts";

/** One heading and the lines it heads, `start` to before `end`. */
export interface MarkdownSection {
  level: number;
  title: string;
  anchor: string;
  start: number;
  end: number;
}

export interface MarkdownOutline {
  lines: string[];
  sections: MarkdownSection[];
}

// GitHub's anchor rule, with runs of spaces and hyphens folded into one, so a
// title, its anchor and a `#link` to it all name the same heading.
export function anchorKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .split(/[\s-]+/)
    .filter(Boolean)
    .join("-");
}

/** The document's headings, outside its frontmatter and code fences, each
 * read by the protocol's rule. The title heading heads the whole document,
 * so no section of its own, unless the note has several `#` headings: then
 * each heads a part, and keeps its section. */
export function outlineOf(markdown: string): MarkdownOutline {
  const lines = markdown.split("\n");
  const found: Omit<MarkdownSection, "anchor" | "end">[] = [];
  let fence: string | undefined;
  const lineAt = (offset: number): number => markdown.slice(0, offset).split("\n").length - 1;
  const bodyStart = markdown.length - documentBody(markdown).length;
  const title = titleHeadingSpan(markdown.slice(bodyStart));
  const titleLine = title === undefined ? undefined : lineAt(bodyStart + title.from);
  let index = lineAt(bodyStart);
  for (; index < lines.length; index++) {
    const line = lines[index];
    const marker = /^(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && (fence === undefined || marker.startsWith(fence))) {
      fence = fence === undefined ? marker : undefined;
      continue;
    }
    const match = fence === undefined ? /^(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/.exec(line) : null;
    if (match) found.push({ level: match[1].length, title: match[2], start: index });
  }
  const lone = found.filter((heading) => heading.level === 1).length === 1;
  const headings = lone ? found.filter((heading) => heading.start !== titleLine) : found;
  // A repeated title takes GitHub's -1, -2 suffix, so an anchor never names
  // two headings.
  const seen = new Map<string, number>();
  const open: MarkdownSection[] = [];
  const sections = headings.map((heading) => {
    const base = anchorKey(heading.title);
    const repeats = seen.get(base) ?? 0;
    seen.set(base, repeats + 1);
    while (open.length && open[open.length - 1].level >= heading.level) {
      open[open.length - 1].end = heading.start;
      open.pop();
    }
    const section = { ...heading, anchor: repeats === 0 ? base : `${base}-${repeats}`, end: lines.length };
    open.push(section);
    return section;
  });
  return { lines, sections };
}

// A request can include a path and fragment. A literal # in the heading
// can therefore make the title resolve differently from its anchor.
export function requestedAnchor(name: string): string {
  return anchorKey(name.slice(name.lastIndexOf("#") + 1));
}

/** The section `name` names, by its anchor or its title, a `#` before it
 * allowed; undefined when none does. */
export function findSection(outline: MarkdownOutline, name: string): MarkdownSection | undefined {
  const wanted = requestedAnchor(name);
  return outline.sections.find((section) => section.anchor === wanted);
}

/** A section's text, its heading first. */
export function sectionText(outline: MarkdownOutline, section: MarkdownSection): string {
  return outline.lines.slice(section.start, section.end).join("\n").trim();
}

/** Where a cut at `offset` characters falls: the last heading before it,
 * and every heading past it. */
export function headingsPast(
  outline: MarkdownOutline,
  offset: number,
): { within?: MarkdownSection; after: MarkdownSection[] } {
  let line = 0;
  let at = 0;
  while (line < outline.lines.length && at < offset) at += outline.lines[line++].length + 1;
  const first = outline.sections.findIndex((section) => section.start >= line);
  if (first === -1) return { within: outline.sections.at(-1), after: [] };
  return { within: outline.sections[first - 1], after: outline.sections.slice(first) };
}
