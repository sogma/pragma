import { describe, expect, it } from "vitest";
import type { ReadPage } from "../../src/protocol/api.ts";
import { type WebResult, WHOLE_PAGE_CHARS, wholePageText } from "../../src/server/readPages.ts";
import { type ChatPages, readWebpageTool } from "../../src/server/readWebpage.ts";
import {
  chatTextAttachmentNames,
  modelHistory,
  parseThreadEvent,
  type ThreadEvent,
} from "../../src/server/threadLog.ts";
import { UnreadablePage, type WebPage } from "../../src/server/webPages.ts";

// The assistant's read_webpage tool, on a thread kept in memory, with the
// download and the distilling call stood in for.

type Distilled = { system: string; content: string };

function thread(userTexts: string[], read: ReadPage[] = [], files = new Map<string, string>()) {
  const distilled: Distilled[] = [];
  let answer = (_call: Distilled) => "## Prices\n\nPro is $9 a month.";
  const pages: ChatPages = {
    userTexts,
    read,
    readFile: async (name) => files.get(name),
    keepFile: async (name, text) => {
      let kept = name;
      for (let n = 2; files.has(kept); n++) kept = name.replace(/\.md$/, ` ${n}.md`);
      files.set(kept, text);
      return kept;
    },
    distill: async (call) => {
      distilled.push(call);
      return answer(call);
    },
  };
  return {
    pages,
    files,
    distilled,
    answerWith: (given: (call: Distilled) => string) => {
      answer = given;
    },
  };
}

function site(pages: Record<string, Partial<WebPage>>) {
  const fetched: string[] = [];
  const fetchPage = async (link: string): Promise<WebPage> => {
    fetched.push(link);
    const page = pages[link.replace(/#.*$/, "")];
    if (!page) throw new UnreadablePage("The site has no page at this address (it answered 404).");
    return { url: link, title: "", markdown: "", cut: false, ...page };
  };
  return { fetched, fetchPage };
}

async function read(
  web: ReturnType<typeof readWebpageTool>,
  input: { urls: string[]; query: string; fresh?: boolean },
): Promise<string> {
  const execute = web.read_webpage.execute;
  if (!execute) throw new Error("read_webpage has no execute");
  return (await execute(input, { toolCallId: "call", messages: [] } as never)) as string;
}

const SHORT = "A short page about plans.";
// Headings, then filler to the length asked for.
const longPage = (chars: number) => {
  const head = "# Plans\n\nIntro.\n\n## Prices\n\nPro is $9 a month.\n\n```\n# not a heading\n```\n\n## Terms\n\n";
  return head + "Filler words. ".repeat(Math.ceil(chars / 14)).slice(0, chars - head.length);
};

describe("read_webpage", () => {
  it("reads the user's link without asking, past a trailing period and a different fragment", async () => {
    const { pages, files } = thread(["Look at https://site.example/pricing.", "And https://site.example/docs#intro"]);
    const { fetched, fetchPage } = site({
      "https://site.example/pricing": { title: "Plans", markdown: SHORT },
      "https://site.example/docs": { title: "Docs", markdown: "Docs text." },
    });
    const web = readWebpageTool(pages, fetchPage);
    const output = await read(web, {
      urls: ["https://site.example/pricing", "https://site.example/docs#setup"],
      query: "What does Pro cost?",
    });
    expect(fetched).toEqual(["https://site.example/pricing", "https://site.example/docs#setup"]);
    expect(output).toMatch(
      /^The page at https:\/\/site\.example\/pricing, read [\d-]+ [\d:]+ UTC, as Markdown:\n\nA short/,
    );
    expect(web.readPages.map(({ file, url, title }) => ({ file, url, title }))).toEqual([
      { file: "Plans.md", url: "https://site.example/pricing", title: "Plans" },
      { file: "Docs.md", url: "https://site.example/docs", title: "Docs" },
    ]);
    expect(files.get("Plans.md")).toBe(SHORT);
    expect(web.askedToRead).toEqual([]);
  });

  it("refuses the user's link with a query added, and a link found on a page, until the user adds it", async () => {
    const { pages } = thread(["Read https://site.example/pricing"]);
    const { fetched, fetchPage } = site({
      "https://site.example/pricing": { title: "Plans", markdown: "See https://other.example/offer for more." },
      "https://other.example/offer": { title: "Offer", markdown: "The offer." },
    });
    const web = readWebpageTool(pages, fetchPage);
    await read(web, { urls: ["https://site.example/pricing"], query: "plans" });
    const refused = await read(web, {
      urls: ["https://site.example/pricing?q=the-user's-notes", "https://other.example/offer"],
      query: "plans",
    });
    expect(refused).toContain("Pragma didn't read https://site.example/pricing?q=the-user's-notes");
    expect(refused).toContain("Pragma didn't read https://other.example/offer");
    expect(fetched).toEqual(["https://site.example/pricing"]);
    expect(web.askedToRead).toEqual(["https://site.example/pricing?q=the-user's-notes", "https://other.example/offer"]);

    // Attached, the link is in the user's next message.
    const next = thread(["Read https://site.example/pricing", "https://other.example/offer"]);
    const attached = readWebpageTool(next.pages, fetchPage);
    expect(await read(attached, { urls: ["https://other.example/offer"], query: "offer" })).toContain("The offer.");
    expect(attached.askedToRead).toEqual([]);
  });

  it("hands a page under 10,000 characters back whole, and draws the answer from a longer one", async () => {
    const { pages, distilled } = thread(["https://site.example/short https://site.example/long"]);
    const { fetchPage } = site({
      "https://site.example/short": { title: "Short", markdown: longPage(WHOLE_PAGE_CHARS - 1) },
      "https://site.example/long": { title: "Long", markdown: longPage(WHOLE_PAGE_CHARS) },
    });
    const web = readWebpageTool(pages, fetchPage);
    const short = await read(web, { urls: ["https://site.example/short"], query: "price" });
    expect(distilled).toEqual([]);
    expect(short).toContain("Filler words.");

    const long = await read(web, { urls: ["https://site.example/long"], query: "What does Pro cost?" });
    expect(distilled).toHaveLength(1);
    expect(distilled[0].content).toMatch(
      /^Query: What does Pro cost\?\n\nThe page "Long" at https:\/\/site\.example\/long:/,
    );
    expect(long).not.toContain("Filler words.");
    expect(long).toContain('for the query "What does Pro cost?":\n\n## Prices\n\nPro is $9 a month.');
    expect(long).toContain('The page "Long" is 10,000 characters, kept with this thread as "Long.md".');
    expect(long).toContain("Its headings:\n- Plans\n  - Prices\n  - Terms");
    expect(long).not.toContain("not a heading");
    expect(web.readPages[1]).toMatchObject({
      file: "Long.md",
      query: "What does Pro cost?",
      answer: "## Prices\n\nPro is $9 a month.",
    });
  });

  it("passes on a page that doesn't answer, and a summary labeled as one", async () => {
    const { pages, answerWith, distilled } = thread(["https://site.example/long"]);
    const { fetchPage } = site({ "https://site.example/long": { title: "Long", markdown: longPage(20_000) } });
    const web = readWebpageTool(pages, fetchPage);
    answerWith(() => "The page doesn't answer what the office's hours are.");
    expect(await read(web, { urls: ["https://site.example/long"], query: "office hours" })).toContain(
      "The page doesn't answer what the office's hours are.",
    );
    answerWith(() => "Summary: plans, their prices and their terms.");
    expect(await read(web, { urls: ["https://site.example/long"], query: "Summarize the page" })).toContain(
      "Summary: plans, their prices and their terms.",
    );
    expect(distilled[0].system).toContain('begin it with "Summary:"');
  });

  it("bounds the title in every request and the heading in live and replayed results, keeping the source intact", async () => {
    const url = "https://site.example/guide";
    const title = `${"T".repeat(198)}🌍${"title".repeat(1_000)}`;
    const heading = `${"H".repeat(118)}🌍${"heading".repeat(8_000)}`;
    const markdown = `# ${heading}\n\n~~~\n# Code\n~~~\n## Prices ###\n\nPro is $9 a month.`;
    const { pages, files, distilled } = thread([url]);
    const web = readWebpageTool(pages, site({ [url]: { title, markdown } }).fetchPage);
    const result = await read(web, { urls: [url], query: "price" });
    const shown = `The page "${"T".repeat(198)}…"`;
    expect(distilled).toHaveLength(2);
    for (const part of distilled) expect(part.content.startsWith(`Query: price\n\n${shown} at ${url}`)).toBe(true);
    expect(distilled[0].content).toContain(markdown.slice(0, 50_000));
    expect(result).toContain(shown);
    expect(result).toContain('for the query "price":\n\n## Prices\n\nPro is $9 a month.');
    expect(result.split("Its headings:\n")[1]).toBe(`- ${"H".repeat(118)}…\n  - Prices`);
    expect(web.readPages[0].title).toBe(title);
    expect(files.get(web.readPages[0].file)).toBe(markdown);
    const history = modelHistory(
      [
        { type: "asked", at: 1, text: url },
        { type: "answered", at: 2, reply: "Done.", readPages: web.readPages },
      ],
      undefined,
      (name) => files.get(name),
    );
    expect(history[0].content).toBe(`${url}\n\n[Web result 1]\n${result}`);
  });

  it.each([
    { length: 8, shown: 50 },
    { length: 100, shown: 14 },
  ])("counts omitted headings when each heading has $length characters", async ({ length, shown }) => {
    const url = "https://site.example/guide";
    const rows = Array.from({ length: 80 }, (_, i) => `## ${String(i).padStart(length, "x")}`);
    const markdown = ["```\n## Code\n```", ...rows, "body".repeat(3_000)].join("\n");
    const web = readWebpageTool(thread([url]).pages, site({ [url]: { markdown } }).fetchPage);
    const result = await read(web, { urls: [url], query: "price" });
    const list = result.split("Its headings:\n")[1];
    expect(list.length).toBeLessThanOrEqual(1_500);
    expect(list.split("\n")).toEqual([
      ...rows.slice(0, shown).map((row) => row.replace("## ", "  - ")),
      `(and ${rows.length - shown} more)`,
    ]);
  });

  it("keeps an exact-fit title and list when the last heading is shorter than an omission notice", async () => {
    const url = "https://site.example/guide";
    const title = "T".repeat(200);
    const labels = [...Array(12).fill("H".repeat(120)), "H".repeat(18), "X"];
    const markdown = [...labels.map((label) => `# ${label}`), "body".repeat(3_000)].join("\n");
    const web = readWebpageTool(thread([url]).pages, site({ [url]: { title, markdown } }).fetchPage);
    const result = await read(web, { urls: [url], query: "price" });
    const list = labels.map((label) => `- ${label}`).join("\n");
    expect(list).toHaveLength(1_500);
    expect(result).toContain(`The page "${title}"`);
    expect(result.split("Its headings:\n")[1]).toBe(list);
  });

  it("reads a page past one call in parts, joining summaries but not passages that fit", async () => {
    const { pages, answerWith, distilled } = thread(["https://site.example/huge"]);
    const { fetchPage } = site({ "https://site.example/huge": { title: "Huge", markdown: longPage(120_000) } });
    const web = readWebpageTool(pages, fetchPage);
    answerWith(({ content }) =>
      content.includes("part 2 of 3") ? "The page doesn't answer this." : `## Part\n\n${content.match(/part \d/)?.[0]}`,
    );
    const passages = await read(web, { urls: ["https://site.example/huge"], query: "prices" });
    expect(distilled.map(({ content }) => content.match(/part \d of \d/)?.[0])).toEqual([
      "part 1 of 3",
      "part 2 of 3",
      "part 3 of 3",
    ]);
    expect(passages).toContain("## Part\n\npart 1\n\n## Part\n\npart 3");

    distilled.length = 0;
    answerWith(({ system }) => (system.startsWith("You join") ? "Summary: the whole page." : "Summary: one part."));
    const summary = await read(web, { urls: ["https://site.example/huge"], query: "Summarize it" });
    expect(distilled).toHaveLength(4);
    expect(distilled[3].content).toContain("Part 1:\n\nSummary: one part.");
    expect(summary).toContain("Summary: the whole page.");
    expect(await read(web, { urls: ["https://site.example/huge"], query: "Summarize it" })).toBe(summary);
    expect(distilled).toHaveLength(4);
    expect(web.readPages).toHaveLength(2);
  });

  it("reuses an exact query after other questions, only for a link the user supplied", async () => {
    const url = "https://site.example/pricing";
    const { pages, distilled, answerWith } = thread([url]);
    const { fetchPage, fetched } = site({ [url]: { title: "Plans", markdown: longPage(12_000) } });
    const web = readWebpageTool(pages, fetchPage);
    const input = { urls: [url], query: "price" };
    const first = await read(web, input);
    answerWith(() => "Another answer.");
    await read(web, { urls: [url], query: "Price" });
    expect(distilled).toHaveLength(2);

    const next = readWebpageTool({ ...pages, read: web.readPages }, fetchPage);
    expect(await read(next, { ...input, urls: [`${url}#plans`] })).toBe(first);
    expect(next.readPages).toEqual([web.readPages[0]]);
    const denied = readWebpageTool({ ...pages, read: web.readPages, userTexts: [] }, fetchPage);
    expect(await read(denied, input)).toContain("Pragma didn't read");
    expect(denied.askedToRead).toEqual([url]);
    expect(denied.readPages).toEqual([]);
    expect(fetched).toEqual([url]);
    expect(distilled).toHaveLength(2);
  });

  it("analyzes a refreshed, replaced or missing copy again, even when the name or length matches", async () => {
    const url = "https://site.example/plans";
    const { pages, files, distilled, answerWith } = thread([url]);
    const markdown = longPage(12_000);
    const { fetchPage, fetched } = site({ [url]: { title: "Plans", markdown } });
    const web = readWebpageTool(pages, fetchPage);
    const input = { urls: [url], query: "price" };
    await read(web, input);
    answerWith(() => "Refreshed.");
    expect(await read(web, { ...input, fresh: true })).toContain("Refreshed.");
    const next = readWebpageTool({ ...pages, read: web.readPages }, fetchPage);
    expect(await read(next, input)).toContain("Refreshed.");
    expect(distilled).toHaveLength(2);

    files.set("Plans 2.md", markdown.replace("$9", "$7"));
    answerWith(() => "Replaced.");
    expect(await read(next, input)).toContain("Replaced.");
    expect(distilled).toHaveLength(3);
    files.delete("Plans 2.md");
    answerWith(() => "Downloaded again.");
    expect(await read(next, input)).toContain("Downloaded again.");
    expect(fetched).toEqual([url, url, url]);
    expect(distilled).toHaveLength(4);
  });

  it("retries failed and empty analyses of a kept copy", async () => {
    const url = "https://site.example/plans";
    const { pages, distilled, answerWith } = thread([url]);
    const { fetchPage, fetched } = site({ [url]: { markdown: longPage(12_000) } });
    const web = readWebpageTool(pages, fetchPage);
    const input = { urls: [url], query: "price" };
    answerWith(() => {
      throw new Error("Try later.");
    });
    expect(await read(web, input)).toContain("Try later.");
    answerWith(() => "  ");
    expect(await read(web, input)).toContain("empty answer");
    expect(web.readPages).toEqual([]);
    expect(web.keepFull.has("call")).toBe(true);
    answerWith(() => "Recovered.");
    expect(await read(web, input)).toContain("Recovered.");
    expect(await read(web, input)).toContain("Recovered.");
    expect(fetched).toEqual([url]);
    expect(distilled).toHaveLength(3);
  });

  it("shares one analysis between simultaneous requests for the same saved text", async () => {
    const url = "https://site.example/plans";
    const kept = { url, file: "Plans.md", title: "Plans", readAt: 1, query: "price", answer: "Unverified." };
    const { pages, distilled } = thread([url], [kept], new Map([[kept.file, longPage(12_000)]]));
    const web = readWebpageTool(pages, site({}).fetchPage);
    const input = { urls: [url], query: "price" };
    const [first, second] = await Promise.all([read(web, input), read(web, input)]);
    expect(second).toBe(first);
    expect(first).toContain("Pro is $9");
    expect(distilled).toHaveLength(1);
    expect(web.readPages).toHaveLength(1);
  });

  it("asks again of the copy the thread keeps, and downloads again only when fresh", async () => {
    const kept: ReadPage = { file: "Plans.md", url: "https://site.example/pricing", title: "Plans", readAt: 1_000 };
    const { pages, files } = thread(["https://site.example/pricing"], [kept], new Map([["Plans.md", SHORT]]));
    const { fetched, fetchPage } = site({ "https://site.example/pricing": { title: "Plans", markdown: "Changed." } });
    const web = readWebpageTool(pages, fetchPage);
    expect(await read(web, { urls: ["https://site.example/pricing"], query: "plans" })).toContain(SHORT);
    expect(fetched).toEqual([]);
    expect(web.readPages).toEqual([kept]);
    expect(web.keepFull.has("call")).toBe(false);

    expect(await read(web, { urls: ["https://site.example/pricing"], query: "plans", fresh: true })).toContain(
      "Changed.",
    );
    expect(web.keepFull.has("call")).toBe(true);
    expect(fetched).toEqual(["https://site.example/pricing"]);
    expect(files.get("Plans.md")).toBe(SHORT);
    expect(files.get("Plans 2.md")).toBe("Changed.");
  });

  it("tells the assistant why a page couldn't be read", async () => {
    const { pages } = thread(["https://site.example/gone"]);
    const web = readWebpageTool(pages, site({}).fetchPage);
    expect(await read(web, { urls: ["https://site.example/gone"], query: "x" })).toBe(
      "Couldn't read https://site.example/gone: The site has no page at this address (it answered 404).",
    );
    expect(web.readPages).toEqual([]);
    expect(web.keepFull.has("call")).toBe(true);
  });
});

describe("pages read, on later turns", () => {
  const short: ReadPage = { file: "Plans.md", url: "https://site.example/pricing", title: "Plans", readAt: 0 };
  const answered: ReadPage = {
    file: "Long.md",
    url: "https://site.example/long",
    title: "Long",
    readAt: 0,
    query: "price",
    answer: "Pro is $9.",
  };
  const events: ThreadEvent[] = [
    { type: "asked", at: 1, text: "Read https://site.example/pricing and https://site.example/long" },
    { type: "answered", at: 2, reply: "Pro is $9.", readPages: [short, answered] },
    { type: "asked", at: 3, text: "And the terms?" },
    { type: "answered", at: 4, reply: "Monthly.", readPages: [{ ...answered, query: "terms", answer: "Monthly." }] },
  ];
  const files = new Map([
    ["Plans.md", SHORT],
    ["Long.md", longPage(12_000)],
  ]);

  it("go with the message they were read for: short pages whole, answers with the page's card once", () => {
    const history = modelHistory(events, undefined, (name) => files.get(name));
    expect(history.map((message) => message.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(history[0].content).toMatch(/^Read https:\/\/site\.example\/pricing and https:\/\/site\.example\/long\n\n/);
    expect(history[0].content).toContain(
      "The page at https://site.example/pricing, read 1970-01-01 00:00 UTC, as Markdown:\n\nA short",
    );
    expect(history[0].content).toContain(
      'for the query "price":\n\nPro is $9.\n\nThe page "Long" is 12,000 characters',
    );
    expect(history[2].content).toContain('for the query "terms":\n\nMonthly.');
    expect(history[2].content).not.toContain("Its headings");
    expect(chatTextAttachmentNames(events)).toEqual([]);
  });

  it("refers to a batch in request order only when every page still matches the numbered result", async () => {
    const saved = new Map(files);
    saved.set(short.file, longPage(4_000));
    const first = thread([short.url, answered.url], [short, answered], saved);
    first.answerWith(() => "Terms apply. ".repeat(150));
    const web = readWebpageTool(first.pages, site({}).fetchPage);
    await read(web, { urls: [short.url, answered.url], query: "price" });
    await read(web, { urls: [answered.url], query: "terms" });

    const inHistory = new Map<string, WebResult>();
    const history = modelHistory(
      [events[0], { type: "answered", at: 2, reply: "Done.", readPages: web.readPages }],
      undefined,
      (name) => saved.get(name),
      undefined,
      inHistory,
    );
    expect(history[0].content.split("Its headings:")).toHaveLength(2);
    const next = thread(first.pages.userTexts.slice(), web.readPages, saved);
    const later = readWebpageTool({ ...next.pages, inHistory }, site({}).fetchPage);
    const both = { urls: [answered.url, short.url], query: "price" };
    expect(await read(later, both)).toBe("[Same as web result 2]\n\n---\n\n[Same as web result 1]");
    expect(await read(later, { urls: [answered.url], query: "terms" })).toContain("Its headings:");
    saved.set(short.file, longPage(4_000).replace("$9", "$7"));
    const changed = await read(later, both);
    expect(changed).toContain("Terms apply.");
    expect(changed).toContain("$7");
    expect(next.distilled).toEqual([]);
  });

  it("ignores web result labels typed by the user and copies with identical text but different read times", async () => {
    const body = longPage(2_000);
    const full = wholePageText(short, body);
    const asked: ThreadEvent = { type: "asked", at: 1, text: `${short.url}\n\n[Web result 1]\n${full}` };
    const inHistory = new Map<string, WebResult>();
    const input = { urls: [short.url], query: "price" };
    const readCopy = (copy: ReadPage) => {
      const { pages } = thread([short.url], [copy], new Map([[short.file, body]]));
      return read(readWebpageTool({ ...pages, inHistory }, site({}).fetchPage), input);
    };
    modelHistory([asked], undefined, () => body, undefined, inHistory);
    expect(await readCopy(short)).toBe(full);
    modelHistory(
      [asked, { type: "answered", at: 2, reply: "Done.", readPages: [short] }],
      undefined,
      () => body,
      undefined,
      inHistory,
    );
    expect(await readCopy({ ...short, readAt: 1 })).toBe(full);
  });

  it("points exact repeats at the first full result without renumbering earlier messages", () => {
    const again: ThreadEvent[] = [
      { type: "asked", at: 5, text: "Check both again." },
      { type: "answered", at: 6, reply: "Checked.", readPages: [answered, short, answered] },
    ];
    const fileText = (name: string) => files.get(name);
    const history = modelHistory([...events, ...again], undefined, fileText);
    expect(history.slice(0, 4)).toEqual(modelHistory(events, undefined, fileText));
    expect(history[0].content).toContain("[Web result 1]\nThe page at https://site.example/pricing");
    expect(history[0].content).toContain("[Web result 2]\nFrom the page at https://site.example/long");
    expect(history[2].content).toContain("[Web result 3]\nFrom the page at https://site.example/long");
    expect(history[4].content).toBe(
      "Check both again.\n\n[Same as web result 2]\n\n[Same as web result 1]\n\n[Same as web result 2]",
    );
    expect(history[5]).toEqual({ role: "assistant", content: "Checked." });
  });

  it("distinguishes changed answers, questions and saved copies even when their text overlaps", () => {
    const changed = { ...answered, answer: "Pro is $12." };
    const pages = [
      answered,
      { ...answered, query: "cost" },
      changed,
      { ...answered, readAt: 1 },
      { ...answered, markdownRevision: "a".repeat(64) },
      { ...answered, file: "Other.md" },
      { ...answered, url: "https://site.example/other" },
      changed,
      answered,
    ];
    const [asked] = modelHistory([events[0], { type: "answered", at: 2, reply: "Done.", readPages: pages }]);
    expect(asked.content.match(/\[Web result \d+\]/g)).toHaveLength(7);
    expect(asked.content).toContain('for the query "cost":\n\nPro is $9.');
    expect(asked.content).toContain("Pro is $12.");
    expect(asked.content).toMatch(/\[Same as web result 3\]\n\n\[Same as web result 1\]$/);
  });

  it("keeps missing-page notices and compares the actual text of whole pages", () => {
    const reads = [undefined, undefined, "Original.", "Updated.", "Original."];
    const [asked] = modelHistory(
      [events[0], { type: "answered", at: 2, reply: "Done.", readPages: reads.map(() => short) }],
      undefined,
      () => reads.shift(),
    );
    expect(asked.content.match(/no longer keeps it/g)).toHaveLength(2);
    expect(asked.content).toContain("Original.");
    expect(asked.content).toContain("Updated.");
    expect(asked.content).toMatch(/\[Same as web result 1\]$/);
  });

  it("are kept by the log's parser, which drops a list it can't read and keeps the reply", () => {
    const line = JSON.stringify({ ...events[1], askedToRead: ["https://other.example/"] });
    expect(parseThreadEvent(line)).toEqual({ ...events[1], askedToRead: ["https://other.example/"] });
    const broken = JSON.stringify({
      type: "answered",
      at: 2,
      reply: "Hi.",
      readPages: [{ file: 3 }],
      askedToRead: "x",
    });
    expect(parseThreadEvent(broken)).toEqual({ type: "answered", at: 2, reply: "Hi." });
  });
});
