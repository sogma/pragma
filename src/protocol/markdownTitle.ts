// The display-title rule in docs/protocol.md's Display titles section: the
// plain text of a leading level-1 heading, and the body with that heading
// removed. Every place that shows a note's title reads it here, the editor's
// title field included, so no two show one note under different titles.
//
// A note's opening, for its gallery tile and card, is read the same way,
// down to its blocks and its bold and italic, and Add to Note's prepend lands
// where that body starts.
import type { SyntaxNode } from "@lezer/common";
import { GFM, parser, Subscript, Superscript } from "@lezer/markdown";
import { documentBody } from "./frontmatter.ts";
import { highlightSyntax } from "./highlightSyntax.ts";
import { decodeEntity } from "./htmlEntity.ts";
import { htmlImages } from "./htmlImage.ts";
import { leadingCommentsEnd, withoutComments } from "./markdownComments.ts";
import { referenceLabel } from "./markdownLinks.ts";
import { mathSyntax } from "./mathSyntax.ts";
import { splitWikilinkLabel } from "./wikilink.ts";
import { wikilinkLabel, wikilinkSyntax } from "./wikilinkSyntax.ts";

// Reading view's grammar, minus Emoji: an emoji shortcode is plain text either way.
const markdownParser = parser.configure([GFM, Subscript, Superscript, highlightSyntax, mathSyntax, wikilinkSyntax]);

const MARK_TYPES = [
  "HeaderMark",
  "QuoteMark",
  "TaskMarker",
  "EmphasisMark",
  "StrikethroughMark",
  "LinkMark",
  "CodeMark",
  "SuperscriptMark",
  "SubscriptMark",
  "HighlightMark",
];

// Runs of ASCII blanks and line breaks fold to one space, as a Setext title's
// lines join. A no-break or other Unicode space is the user's and stays.
const BLANKS = /[ \t\r\n]+/g;

/** `text` as a title reads: each run of spaces, tabs and line breaks one
 * space, the ends trimmed. */
export function foldBlanks(text: string): string {
  return text.replace(BLANKS, " ").trim();
}

// A title drops an inline HTML tag and keeps a picture's alt text. An excerpt
// keeps the tag as reading view shows it, so a `<placeholder>` in prose
// survives, and has no room for a picture, an `<img>` tag's included. Neither keeps a comment, which
// reading view leaves out.
const TITLE_SKIPS = new Set([...MARK_TYPES, "HTMLTag", "Comment"]);
const EXCERPT_SKIPS = new Set([...MARK_TYPES, "Image", "Comment"]);

// A link or image contributes only its label: the walk stops at the label's
// closing `]`, as the renderer's does, so a URL written inside the label
// is text rather than taken for the destination.
function inlineText(node: SyntaxNode, doc: string, skip: ReadonlySet<string>, labelOnly = false): string {
  let text = "";
  let pos = node.from;
  let marks = 0;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.from > pos) text += doc.slice(pos, child.from);
    if (labelOnly && child.name === "LinkMark" && ++marks === 2) return text;
    text += childText(child, doc, skip);
    pos = child.to;
  }
  if (pos < node.to) text += doc.slice(pos, node.to);
  return text;
}

// A title or an opening is read without the definitions that could make a
// reference-style link a link, so each reads as the text it is, brackets
// included, as the renderer reads one no definition names.
function referenceText(node: SyntaxNode, doc: string, skip: ReadonlySet<string>): string {
  let text = "";
  let pos = node.from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "LinkMark" || child.name === "LinkLabel") continue;
    if (child.from > pos) text += doc.slice(pos, child.from);
    text += childText(child, doc, skip);
    pos = child.to;
  }
  if (pos < node.to) text += doc.slice(pos, node.to);
  return text;
}

function childText(node: SyntaxNode, doc: string, skip: ReadonlySet<string>): string {
  if (skip.has(node.name)) return "";
  switch (node.name) {
    case "Escape":
      return doc.slice(node.from + 1, node.to);
    case "Entity":
      return decodeEntity(doc.slice(node.from, node.to));
    case "HardBreak":
      return " ";
    case "HTMLTag": {
      const html = doc.slice(node.from, node.to);
      return skip.has("Image") && htmlImages(html) ? "" : html;
    }
    // Math reads as written, its marks included: its TeX is no prose to
    // strip, and a title edited back keeps the formula.
    case "InlineMath":
      return doc.slice(node.from, node.to);
    case "Wikilink":
      return splitWikilinkLabel(wikilinkLabel(node, doc)).display;
    case "Autolink": {
      const url = node.getChild("URL");
      return url ? doc.slice(url.from, url.to) : "";
    }
    case "Link":
    case "Image":
      return referenceLabel(node, doc) === undefined
        ? inlineText(node, doc, skip, true)
        : referenceText(node, doc, skip);
    default:
      return inlineText(node, doc, skip);
  }
}

/** The heading a Markdown body's title is read from: its first block when
 * that is a level-1 heading, ATX or Setext, past any blocks of comments alone.
 * Only the text it can be in is parsed, since no heading runs across a blank
 * line, so a note edited whole re-reads it on a keystroke. */
function titleHeadingNode(body: string): SyntaxNode | undefined {
  const blank = /\n[ \t]*\n/g;
  blank.lastIndex = leadingCommentsEnd(body);
  const text = body.slice(0, blank.exec(body)?.index ?? body.length);
  let node = markdownParser.parse(text).topNode.firstChild;
  while (node?.name === "CommentBlock" && !withoutComments(text.slice(node.from, node.to)).trim()) {
    node = node.nextSibling;
  }
  return node?.name === "ATXHeading1" || node?.name === "SetextHeading1" ? node : undefined;
}

/** Splits a leading level-1 heading off a Markdown body that is already past
 * any frontmatter: its title, `lead`, the comments above it, and `rest`, the
 * suffix of `body` after it and the blank lines that follow. A heading with no
 * text is no title, and `rest` is then all of `body`. */
export function splitTitleHeading(body: string): { title: string | undefined; lead: string; rest: string } {
  const heading = titleHeadingNode(body);
  const title = heading ? headingText(heading, body) : "";
  if (!heading || !title) return { title: undefined, lead: "", rest: body };
  return { title, lead: body.slice(0, heading.from), rest: body.slice(heading.to).replace(/^\n+/, "") };
}

/** Where a body's title heading lies, by the rule `splitTitleHeading` reads a
 * title by; undefined when the body has none. */
export function titleHeadingSpan(body: string): { from: number; to: number } | undefined {
  const heading = titleHeadingNode(body);
  return heading && headingText(heading, body) ? { from: heading.from, to: heading.to } : undefined;
}

const headingText = (heading: SyntaxNode, body: string): string => foldBlanks(inlineText(heading, body, TITLE_SKIPS));

/** The section under the first heading that reads as `wanted`, or as it with
 * a parenthesized qualifier after it, through the next divider or heading of
 * its level or above. Its text starts at `content`, past the heading. */
export function sectionSpan(body: string, wanted: string): { from: number; content: number; to: number } | undefined {
  const name = foldBlanks(wanted).toLowerCase();
  let found: { from: number; content: number; level: number } | undefined;
  for (let block = markdownParser.parse(body).topNode.firstChild; block; block = block.nextSibling) {
    const level = Number(/^(?:ATX|Setext)Heading(\d)$/.exec(block.name)?.[1] ?? 0);
    if (found && (block.name === "HorizontalRule" || (level && level <= found.level))) {
      return { from: found.from, content: found.content, to: block.from };
    }
    if (found || !level) continue;
    const text = headingText(block, body).toLowerCase();
    if (text === name || text.startsWith(`${name} (`)) found = { from: block.from, content: block.to, level };
  }
  return found && { from: found.from, content: found.content, to: body.length };
}

/** The prose of a section, its heading included. An unsectioned note or one
 * without that heading gives all its prose. */
export function noteProse(body: string, section?: string): string {
  const span = section ? sectionSpan(body, section) : undefined;
  return proseBlocks(span ? body.slice(span.from, span.to) : body).join("\n");
}

/** The prose of a Markdown body, one text per block. */
export const proseBlocks = (body: string): string[] => openingLines(body).map(openingLineText);

/** A whole note's title heading and the prose after it, frontmatter skipped.
 * The frontmatter is cut without parsing it, so malformed YAML never costs a
 * note its title. */
export function splitNoteTitle(content: string): { title: string | undefined; body: string } {
  const afterFrontmatter = documentBody(content).replace(/^\n+/, "");
  const { title, rest } = splitTitleHeading(afterFrontmatter);
  return { title, body: rest };
}

/** A whole note with `text` added on lines of its own: at the end, or where
 * `splitNoteTitle`'s body starts, so the frontmatter and title stay above it.
 * Every byte already there is kept, the added lines take the note's line
 * breaks, and an empty `text` adds nothing. */
export function addTextToNote(content: string, text: string, mode: "prepend" | "append"): string {
  if (!text) return content;
  const lineBreak = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n?$/, "\n").replaceAll("\n", lineBreak);
  let at = content.length;
  if (mode === "prepend") {
    // The body is a suffix of the note. A CRLF note's body still opens with
    // the breaks after its title, and the text goes below them.
    at -= splitNoteTitle(content).body.length;
    at += /^[\r\n]*/.exec(content.slice(at))?.[0].length ?? 0;
  }
  const before = content.slice(0, at);
  const opening = before.replace(/^﻿/, "") && !before.endsWith("\n") ? lineBreak : "";
  return before + opening + lines + content.slice(at);
}

/** A run of an opening's text, bold, italic or both. */
export interface OpeningRun {
  text: string;
  strong?: boolean;
  em?: boolean;
}

/** One block of a note's opening. An item's `marker` is `-` for a bullet,
 * else its number as written (`3.`); a later paragraph of the same item keeps
 * it, `continued`. */
export interface OpeningLine {
  kind: "paragraph" | "heading" | "item";
  level?: number;
  marker?: string;
  continued?: boolean;
  task?: "open" | "done";
  quoted?: boolean;
  runs: OpeningRun[];
}

/** A line's text, its marks left out. */
export const openingLineText = (line: OpeningLine): string => line.runs.map((run) => run.text).join("");

function isProse(name: string): boolean {
  return name === "Paragraph" || name === "Task" || name.startsWith("ATXHeading") || name.startsWith("SetextHeading");
}

// Bold and italic are kept as runs. Anything else is read as the plain text
// does, so a link inside bold is plain.
function inlineRuns(node: SyntaxNode, doc: string, style: Omit<OpeningRun, "text">): OpeningRun[] {
  const runs: OpeningRun[] = [];
  const add = (text: string) => {
    if (text) runs.push({ text, ...style });
  };
  let pos = node.from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.from > pos) add(doc.slice(pos, child.from));
    if (child.name === "StrongEmphasis") runs.push(...inlineRuns(child, doc, { ...style, strong: true }));
    else if (child.name === "Emphasis") runs.push(...inlineRuns(child, doc, { ...style, em: true }));
    else add(childText(child, doc, EXCERPT_SKIPS));
    pos = child.to;
  }
  if (pos < node.to) add(doc.slice(pos, node.to));
  return runs;
}

// The runs' blanks folded as `foldBlanks` folds a line's, alike runs joined.
function foldRuns(runs: OpeningRun[]): OpeningRun[] {
  const folded: OpeningRun[] = [];
  for (const run of runs) {
    const last = folded.at(-1);
    let text = run.text.replace(BLANKS, " ");
    text = last ? (last.text.endsWith(" ") ? text.replace(/^ /, "") : text) : text.trimStart();
    if (!text) continue;
    if (last && !last.strong === !run.strong && !last.em === !run.em) last.text += text;
    else folded.push({ ...run, text });
  }
  for (let last = folded.at(-1); last; last = folded.at(-1)) {
    last.text = last.text.trimEnd();
    if (last.text) break;
    folded.pop();
  }
  return folded;
}

// The blocks of a Markdown body, a list or quote read through to its items
// and a nested list's items flattened. Reading stops once past `maxChars`.
function openingLines(body: string, maxChars = Number.POSITIVE_INFINITY): OpeningLine[] {
  const lines: OpeningLine[] = [];
  let length = 0;
  const read = (node: SyntaxNode, quoted: boolean, item?: { marker: string; used: boolean }): void => {
    for (let child = node.firstChild; child && length <= maxChars; child = child.nextSibling) {
      if (child.name === "Blockquote") read(child, true);
      if (child.name === "BulletList" || child.name === "OrderedList") read(child, quoted);
      if (child.name === "ListItem") read(child, quoted, { marker: listMarker(child, body), used: false });
      if (!isProse(child.name)) continue;
      const runs = foldRuns(inlineRuns(child, body, {}));
      if (!runs.length) continue;
      const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(child.name);
      const line: OpeningLine = { kind: heading ? "heading" : item ? "item" : "paragraph", runs };
      if (heading) line.level = Number(heading[1]);
      else if (item) {
        line.marker = item.marker;
        if (item.used) line.continued = true;
        const marker = child.name === "Task" ? child.getChild("TaskMarker") : null;
        if (marker) line.task = /\[\s\]/.test(body.slice(marker.from, marker.to)) ? "open" : "done";
      }
      if (item) item.used = true;
      if (quoted) line.quoted = true;
      lines.push(line);
      length += openingLineText(line).length + 1;
    }
  };
  read(markdownParser.parse(body).topNode, false);
  return lines;
}

function listMarker(item: SyntaxNode, doc: string): string {
  const mark = item.getChild("ListMark");
  const written = mark ? doc.slice(mark.from, mark.to) : "-";
  return /^\d/.test(written) ? written : "-";
}

// Lines cut to `maxChars` of their text, at a word, ending in an ellipsis.
function cutLines(lines: OpeningLine[], maxChars: number): OpeningLine[] {
  const text = lines.map(openingLineText).join("\n");
  if (text.length <= maxChars) return lines;
  const cut = text.slice(0, maxChars);
  const whole = /\s/.test(text.charAt(maxChars)) ? cut : cut.replace(/\S*$/, "");
  let left = (whole.trimEnd() || cut).length;
  const kept: OpeningLine[] = [];
  for (const line of lines) {
    if (left <= 0) break;
    const runs: OpeningRun[] = [];
    for (const run of line.runs) {
      if (left <= 0) break;
      runs.push({ ...run, text: run.text.slice(0, left) });
      left -= run.text.length;
    }
    left -= 1;
    kept.push({ ...line, runs });
  }
  kept.at(-1)?.runs.push({ text: "…" });
  return kept;
}

// Every ASCII punctuation mark in a run's text is escaped, so the text reads
// back as text and only the marks written here are Markdown.
const escapeText = (text: string): string => text.replace(/[!-/:-@[-`{-~]/g, "\\$&");

function runMarkdown(run: OpeningRun): string {
  const marks = run.strong && run.em ? "***" : run.strong ? "**" : run.em ? "*" : "";
  const [, lead, core, trail] = /^(\s*)(.*?)(\s*)$/s.exec(run.text) ?? ["", "", run.text, ""];
  return marks && core ? `${lead}${marks}${escapeText(core)}${marks}${trail}` : escapeText(run.text);
}

function lineMarkdown(line: OpeningLine): string {
  let prefix = line.quoted ? "> " : "";
  if (line.kind === "item" && line.marker) {
    prefix += line.continued ? " ".repeat(line.marker.length + 1) : `${line.marker} `;
    if (line.task && !line.continued) prefix += line.task === "open" ? "[ ] " : "[x] ";
  }
  if (line.kind === "heading") prefix += `${"#".repeat(line.level ?? 1)} `;
  return prefix + line.runs.map(runMarkdown).join("");
}

/** A note's opening, after its frontmatter and title, as Markdown: a block
 * per paragraph, heading or list item, worded as reading view shows it but
 * for pictures, with its bold and italic and no other mark. Code, tables,
 * HTML blocks and comments are left out. Past `maxChars` of text it ends at a
 * word, with an ellipsis; undefined when no text is left. */
export function noteOpening(content: string, maxChars: number): string | undefined {
  const lines = cutLines(openingLines(splitNoteTitle(content).body, maxChars), maxChars);
  return lines.length ? lines.map(lineMarkdown).join("\n\n") : undefined;
}

/** The blocks of an opening `noteOpening` wrote. */
export function readNoteOpening(opening: string): OpeningLine[] {
  return openingLines(opening);
}
