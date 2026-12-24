// Replay a page from the thread's copy and recorded answer. A later
// download must never change what an earlier turn read.
import type { ReadPage } from "../protocol/api.ts";
import { characterBoundary } from "./chatAttachments.ts";

/** A page shorter than this goes to the assistant whole; from a longer one it
 * gets the answer to its query. */
export const WHOLE_PAGE_CHARS = 10_000;

const CARD_HEADINGS = 50;
const TITLE_CHARS = 200;
const HEADING_CHARS = 120;
const HEADING_LIST_CHARS = 1_500;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Whether `value` lists pages read, as an `answered` event keeps them. */
export function isReadPages(value: unknown): value is ReadPage[] {
  return (
    Array.isArray(value) &&
    value.every(
      (page) =>
        isRecord(page) &&
        typeof page.file === "string" &&
        typeof page.url === "string" &&
        typeof page.title === "string" &&
        typeof page.readAt === "number" &&
        (page.markdownRevision === undefined || typeof page.markdownRevision === "string") &&
        (page.query === undefined) === (page.answer === undefined) &&
        (page.query === undefined || (typeof page.query === "string" && typeof page.answer === "string")),
    )
  );
}

function readWhen(readAt: number): string {
  return `${new Date(readAt).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function clipped(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, characterBoundary(text, limit - 1)).trimEnd()}…`;
}

// The title travels with every part of a long page. Keep the full title
// on the saved copy so shortening the prompt can't change its identity.
export function quotedPageTitle(page: ReadPage): string {
  return page.title ? ` "${clipped(page.title, TITLE_CHARS)}"` : "";
}

// A file can change in place and one query can yield different answers.
// Match the revision on each read and the result text when replaying history.
export function pageKey(page: ReadPage, result?: string): string {
  const { url, file, readAt, title, markdownRevision, query } = page;
  return JSON.stringify([url, file, readAt, title, markdownRevision, query, result]);
}

/** A short page, whole. */
export function wholePageText(page: ReadPage, markdown: string): string {
  return `The page at ${page.url}, read ${readWhen(page.readAt)}, as Markdown:\n\n${markdown}`;
}

/** What answered the query, from a page too long to go whole, with the
 * page's card when `markdown` is given. */
export function pageAnswerText(page: ReadPage, markdown?: string): string {
  const answer = `From the page at ${page.url}, read ${readWhen(page.readAt)}, for the query "${page.query}":\n\n${page.answer}`;
  return markdown === undefined ? answer : `${answer}\n\n${pageCard(page, markdown)}`;
}

// Enough of a long page for the assistant to know what else it could ask of it.
function pageCard(page: ReadPage, markdown: string): string {
  const facts = `The page${quotedPageTitle(page)} is ${markdown.length.toLocaleString("en-US")} characters, kept with this thread as "${page.file}". To learn more from it, read it again with another query.`;
  const headings = markdownHeadings(markdown);
  return headings ? `${facts} Its headings:\n${headings}` : facts;
}

// A single heading can be most of the page. Clip it separately so
// later sections stay discoverable, and count omissions outside fences.
function markdownHeadings(markdown: string): string {
  const headings: string[] = [];
  let total = 0;
  let fence: string | undefined;
  for (const line of markdown.split("\n")) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && (fence === undefined || marker.startsWith(fence))) {
      fence = fence === undefined ? marker : undefined;
      continue;
    }
    const heading = fence === undefined && /^(#{1,6})\s+/.exec(line);
    if (!heading || heading[0].length === line.length) continue;
    total++;
    if (total > CARD_HEADINGS) continue;
    const text = line.slice(heading[0].length).trimEnd();
    let end = text.length;
    while (end > 1 && text[end - 1] === "#") end--;
    const label = clipped(text.slice(0, end).trimEnd(), HEADING_CHARS);
    headings.push(`${"  ".repeat(heading[1].length - 1)}- ${label}`);
  }

  // The final heading can be shorter than the notice that replaces it.
  const list = headings.join("\n");
  let end = list.length;
  for (let shown = headings.length; shown > 0; shown--) {
    const more = total > shown ? `\n(and ${total - shown} more)` : "";
    if (end + more.length <= HEADING_LIST_CHARS) return list.slice(0, end) + more;
    end = list.lastIndexOf("\n", end - 1);
  }
  return "";
}

export const pageReference = (number: number) => `[Same as web result ${number}]`;

export interface WebResult {
  number: number;
  index: number;
  start: number;
  text: string;
}

// Number full results as they appear. Looking ahead for duplicates
// would change the prefix of the next prompt when a page is read again.
export function pageHistory(fileText: (name: string) => string | undefined, inHistory?: Map<string, WebResult>) {
  const carded = new Set<string>();
  const results = new Map<string, number>();
  inHistory?.clear();

  function block(page: ReadPage, index: number, offset: number): string {
    const markdown = fileText(page.file);
    const text = page.answer ?? markdown;
    if (text === undefined) {
      return `(The page at ${page.url} was read here, but the thread no longer keeps it.)`;
    }

    const key = pageKey(page, text);
    const earlier = results.get(key);
    if (earlier !== undefined) return pageReference(earlier);
    const number = results.size + 1;
    results.set(key, number);

    const card = page.answer !== undefined && markdown !== undefined && !carded.has(page.file);
    if (card) carded.add(page.file);
    const body =
      page.answer === undefined ? wholePageText(page, text) : pageAnswerText(page, card ? markdown : undefined);
    // Record the exact body and its position. User text and page content
    // can both contain labels indistinguishable from the ones we add.
    const label = `[Web result ${number}]\n`;
    inHistory?.set(pageKey(page, body), { number, index, start: offset + label.length, text: body });
    return label + body;
  }

  return (content: string, index: number, pages: readonly ReadPage[]) => {
    for (const page of pages) content += `\n\n${block(page, index, content.length + 2)}`;
    return content;
  };
}
