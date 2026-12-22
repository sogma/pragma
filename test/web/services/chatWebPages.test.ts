// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { askedToReadRows, readPagesRow } from "../../../web/services/chatWebPages.ts";

describe("a reply's web pages", () => {
  it("lists each page read once, opening outside Pragma", () => {
    const page = { file: "Plans.md", url: "https://site.example/pricing", title: "Plans", readAt: 0 };
    const row = readPagesRow([
      page,
      { ...page, query: "price", answer: "$9" },
      { ...page, url: "https://b.example/", title: "" },
    ]);
    const links = [...row.querySelectorAll("a")];
    expect(links.map((link) => [link.textContent, link.href, link.target])).toEqual([
      ["Plans", "https://site.example/pricing", "_blank"],
      ["https://b.example/", "https://b.example/", "_blank"],
    ]);
  });

  it("shows each link asked for in full, with a button that hands it to the message", () => {
    const attach = vi.fn();
    const asked = "https://other.example/?q=what-the-assistant-read";
    const block = askedToReadRows([asked], attach);
    expect(block.querySelector(".chat-asked-link-url")?.textContent).toBe(asked);
    block.querySelector("button")?.click();
    expect(attach).toHaveBeenCalledWith(asked);
  });
});
