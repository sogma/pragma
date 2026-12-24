// What the assistant is handed of the web pages it read: the same words on the
// turn that read a page and on every later turn, which gets them from the
// thread's log, so the thread reads the same text all its life.
import type { ReadPage } from "../protocol/api.ts";

/** A page shorter than this goes to the assistant whole; from a longer one it
 * gets the answer to its query. */
export const WHOLE_PAGE_CHARS = 10_000;

const CARD_HEADINGS = 50;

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
  const title = page.title ? `"${page.title}" ` : "";
  const facts = `The page ${title}is ${markdown.length.toLocaleString("en-US")} characters, kept with this thread as "${page.file}". To learn more from it, read it again with another query.`;
  const headings = markdownHeadings(markdown);
  if (headings.length === 0) return facts;
  const more = headings.length > CARD_HEADINGS ? `\n(and ${headings.length - CARD_HEADINGS} more)` : "";
  return `${facts} Its headings:\n${headings.slice(0, CARD_HEADINGS).join("\n")}${more}`;
}

// Each heading as a list item, indented by its level, outside code blocks.
function markdownHeadings(markdown: string): string[] {
  const headings: string[] = [];
  let fence: string | undefined;
  for (const line of markdown.split("\n")) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && (fence === undefined || marker.startsWith(fence))) {
      fence = fence === undefined ? marker : undefined;
      continue;
    }
    const heading = fence === undefined && /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) headings.push(`${"  ".repeat(heading[1].length - 1)}- ${heading[2]}`);
  }
  return headings;
}

/** A turn's pages as a later turn is handed them, each long page's card once
 * in the thread: `carded` holds the files already given one. */
export function pagesHandedBack(
  pages: readonly ReadPage[],
  fileText: (name: string) => string | undefined,
  carded: Set<string>,
): string {
  const blocks = pages.map((page) => {
    const markdown = fileText(page.file);
    if (page.answer === undefined) {
      return markdown === undefined
        ? `(The page at ${page.url} was read here, but the thread no longer keeps it.)`
        : wholePageText(page, markdown);
    }
    const card = markdown !== undefined && !carded.has(page.file);
    if (card) carded.add(page.file);
    return pageAnswerText(page, card ? markdown : undefined);
  });
  return `(The web pages you read for this message:)\n\n${blocks.join("\n\n")}`;
}
