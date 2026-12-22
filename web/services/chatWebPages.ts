// What the assistant did with web pages in a turn, shown under its reply: the
// pages it read, each opening in the browser, and the links it asked to read
// that the user never wrote, each in full, so whatever was stuffed into one
// is plain to see, with a button that adds it to the user's message.
import type { ReadPage } from "../../src/protocol/api.ts";
import { el } from "../lib/dom.ts";
import { markExternalLink } from "../lib/externalLinks.ts";
import { labeledPaths } from "../lib/labeledPaths.ts";

/** The pages read, each once however many queries it answered. */
export function readPagesRow(pages: readonly ReadPage[]): HTMLElement {
  const byUrl = new Map(pages.map((page) => [page.url, page]));
  const links = [...byUrl.values()].map((page) => {
    const link = markExternalLink(el("a", "chat-read-page", page.title || page.url));
    link.href = page.url;
    link.dataset.tooltip = page.url;
    return link;
  });
  return labeledPaths("Read:", links);
}

/** The links asked for; `attach` adds one to the message being written. */
export function askedToReadRows(links: readonly string[], attach: (link: string) => void): HTMLElement {
  const block = el("div", "chat-asked-links");
  const words =
    links.length === 1
      ? "The assistant asked to read a link you haven't written in this thread:"
      : "The assistant asked to read links you haven't written in this thread:";
  block.append(el("div", "", words));
  for (const link of links) {
    const button = el("button", "flat-button chat-asked-link-attach", "Attach");
    button.type = "button";
    button.dataset.tooltip = "Add this link to your message";
    button.addEventListener("click", () => attach(link));
    const row = el("div", "chat-asked-link");
    row.append(el("span", "chat-asked-link-url", link), button);
    block.append(row);
  }
  return block;
}
