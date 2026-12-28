import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CHAT_TEXT_MAX_BYTES } from "../../src/protocol/chatFiles.ts";
import { currentPdfReader, pdfAsMarkdown, pdfPassage, UnreadablePdf } from "../../src/server/chatPdfs.ts";
import { installPdfTextReader, PdfPasswordError, type PdfTextReader, pdfTextReader } from "../../src/server/pdfText.ts";
import { createContentView, withContentView } from "../../src/server/workArea/contentView.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";
import { giveSpaceLibraries } from "../support/libraries.ts";
import { japanesePdf, pdfOf } from "../support/pdf.ts";

const open = () => new AbortController().signal;
const real = pdfTextReader();
const reading = (read: PdfTextReader["read"]) => installPdfTextReader({ read });

afterEach(() => installPdfTextReader(real));

describe("on-demand PDF reads", () => {
  async function book() {
    const root = tempDir("pragma-current-pdf-");
    const file = path.join(root, "book.pdf");
    await writeFile(file, pdfOf([["First"], [], ["Third"]]));
    const turn = () => currentPdfReader(root, "book.pdf", file);
    return { root, file, turn };
  }

  it("extracts a single page past the character limit and distinguishes blank and missing pages", async () => {
    const data = pdfOf([["Long first page"], [], ["Third"]]);
    const result = await real.read(data, { maxChars: 1, page: 3, signal: open() });
    expect(result.pages.map((text) => text.trim())).toEqual(["Third"]);
    expect(result.pageCount).toBe(3);
    const { turn } = await book();
    const read = turn();
    const blank = await read(open(), 2);
    expect(pdfPassage(blank, { page: 2 }).text).toContain("No text on this page");
    await expect(read(open(), 4)).rejects.toThrow("has 3 pages");
    expect(pdfPassage(await read(open(), 3), { page: 3 })).toEqual({
      availablePages: 3,
      offset: 0,
      text: "## Page 3\n\nThird",
    });
  });

  it("shares completed pages across turns and reads past a truncated document on demand", async () => {
    const { turn } = await book();
    const requests: (number | undefined)[] = [];
    reading(async (_, { page }) => {
      requests.push(page);
      return { pages: [page ? `Text on ${page}` : "First"], pageCount: 80 };
    });
    const read = turn();
    await Promise.all([read(open(), 2), read(open(), 2)]);
    expect(pdfPassage(await turn()(open(), 2), { page: 2 }).text).toBe("## Page 2\n\nText on 2");
    const whole = await turn()(open());
    expect(pdfPassage(whole, {}).text).toContain("First");
    expect(pdfPassage(await turn()(open(), 1), { page: 1 }).text).toContain("First");
    expect(pdfPassage(await turn()(open(), 80), { page: 80 }).text).toBe("## Page 80\n\nText on 80");
    expect(requests).toEqual([2, undefined, 80]);
  });

  it("keeps pending text separate from the kept file across turns", async () => {
    const { root, turn } = await book();
    const backing = path.join(tempDir("pragma-pending-pdf-"), "pending");
    await writeFile(backing, pdfOf([["Pending"]]));
    const view = createContentView(root, new Map([["book.pdf", backing]]));
    const first = async () => pdfPassage(await turn()(open(), 1), { page: 1 }).text;
    expect(await first()).toContain("First");
    expect(await withContentView(view, first)).toContain("Pending");
    expect(await first()).toContain("First");
  });

  it("retries failed extractions and evicts older pages before recently read ones", async () => {
    const { turn } = await book();
    const requests: number[] = [];
    reading(async (_, { page }) => {
      requests.push(page ?? 0);
      if (requests.length === 1) throw new Error("Interrupted");
      return { pages: ["Body"], pageCount: 65 };
    });
    const read = turn();
    await expect(read(open(), 1)).rejects.toThrow("Interrupted");
    for (let page = 1; page <= 64; page++) await read(open(), page);
    await read(open(), 1);
    await read(open(), 65);
    await read(open(), 1);
    await read(open(), 2);
    expect(requests.slice(0, 3)).toEqual([1, 1, 2]);
    expect(requests.slice(-3)).toEqual([64, 65, 2]);
  });
});

describe("a PDF read for a thread", () => {
  it("uses actual page breaks and reports when the available text stops early", async () => {
    const root = tempDir("pragma-current-pdf-");
    const file = path.join(root, "book.pdf");
    await writeFile(file, pdfOf([["Title"]]));
    reading(async () => ({ pages: ["Title\n\n## Page 2\n\nStill on page one", "Chapter"], pageCount: 20 }));
    const read = currentPdfReader(root, "book.pdf", file);
    const pdf = await read(open());
    expect(pdfPassage(pdf, {})).toMatchObject({ availablePages: 2, truncated: true, totalPages: 20 });
    expect(pdfPassage(await read(open(), 2), { page: 2 })).toEqual({
      availablePages: 20,
      offset: 0,
      text: "## Page 2\n\nChapter",
    });
    expect(() => pdfPassage(pdf, { page: 3 })).toThrow("Only pages 1–2 are available");
  });

  it("withholds a focused PDF if the library closes during extraction", async () => {
    const config = isolateConfig();
    const root = tempSpace();
    const folder = tempDir("pragma-reading-library-");
    const file = path.join(folder, "terms.pdf");
    await writeFile(file, pdfOf([["Terms"]]));
    const library = { id: "refs", label: "Refs", path: folder, access: "read-only" } as const;
    giveSpaceLibraries(config, root, [{ ...library, assistant: "read-only" }]);
    let parsed = false;
    reading(async () => {
      parsed = true;
      giveSpaceLibraries(config, root, [{ ...library, assistant: "none" }]);
      return { pages: ["Terms"], pageCount: 1 };
    });
    const read = currentPdfReader(root, "lib:refs/terms.pdf", file);
    await expect(read(open())).rejects.toThrow("The open PDF is unavailable.");
    expect(parsed).toBe(true);
  });

  it("keeps each page's text under its heading, and says which pages have none", async () => {
    const pdf = pdfOf([["Clause one", "Clause (two)"], [], ["  Signed  "]]);
    expect(await pdfAsMarkdown(pdf, "terms.pdf", open())).toBe(
      "## Page 1\n\nClause one\nClause (two)\n\n" +
        "## Page 2\n\n(No text on this page: it may be a scanned picture.)\n\n" +
        "## Page 3\n\nSigned\n",
    );
  });

  // Node's watch mode, which `pragma dev` runs under, has each thread report
  // the modules it loads on the same port its answer goes to.
  it("reads a PDF when its thread reports the modules it loads, as under `node --watch`", async () => {
    const before = process.env.WATCH_REPORT_DEPENDENCIES;
    process.env.WATCH_REPORT_DEPENDENCIES = "1";
    try {
      expect(await pdfAsMarkdown(pdfOf([["Watched"]]), "watched.pdf", open())).toBe("## Page 1\n\nWatched\n");
    } finally {
      if (before === undefined) delete process.env.WATCH_REPORT_DEPENDENCIES;
      else process.env.WATCH_REPORT_DEPENDENCIES = before;
    }
  });

  it("reads text in a font the PDF names without embedding, through its character map", async () => {
    expect(await pdfAsMarkdown(japanesePdf(), "japanese.pdf", open())).toBe("## Page 1\n\n日本語\n");
  });

  it("refuses a PDF with no text, a broken one, and one that opens only with a password", async () => {
    await expect(pdfAsMarkdown(pdfOf([[], []]), "scan.pdf", open())).rejects.toThrow(
      new UnreadablePdf(`"scan.pdf" has no text to read: its pages may be scanned pictures.`),
    );
    await expect(pdfAsMarkdown(new TextEncoder().encode("not a PDF"), "junk.pdf", open())).rejects.toThrow(
      /^"junk.pdf" couldn't be read as a PDF: /,
    );
    reading(async () => {
      throw new PdfPasswordError();
    });
    await expect(pdfAsMarkdown(pdfOf([["x"]]), "locked.pdf", open())).rejects.toThrow(
      `"locked.pdf" opens only with a password, so the assistant can't read it.`,
    );
  });

  it("stops a PDF that reads too long, and passes on the turn's own abort", async () => {
    reading(
      (_data, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
    );
    await expect(pdfAsMarkdown(pdfOf([["x"]]), "huge.pdf", open(), 20)).rejects.toThrow(
      `"huge.pdf" took too long to read.`,
    );
    const turn = new AbortController();
    const read = pdfAsMarkdown(pdfOf([["x"]]), "huge.pdf", turn.signal);
    turn.abort(new Error("The turn stopped."));
    await expect(read).rejects.toThrow("The turn stopped.");
  });

  it("keeps no more text than a thread keeps of a file, and says on which page it stops", async () => {
    const page = "word ".repeat(200_000).trim();
    reading(async () => ({ pages: [page, page, page], pageCount: 40 }));
    const markdown = await pdfAsMarkdown(pdfOf([["x"]]), "book.pdf", open());
    expect(new TextEncoder().encode(markdown).length).toBeLessThanOrEqual(CHAT_TEXT_MAX_BYTES);
    expect(markdown.endsWith("\n\n(The text stops here, on page 2 of 40.)\n")).toBe(true);

    reading(async () => ({ pages: ["é".repeat(CHAT_TEXT_MAX_BYTES)], pageCount: 1 }));
    const one = await pdfAsMarkdown(pdfOf([["x"]]), "long.pdf", open());
    expect(new TextEncoder().encode(one).length).toBeLessThanOrEqual(CHAT_TEXT_MAX_BYTES);
    expect(one).not.toContain("�");
    expect(one.endsWith("\n\n(The text stops here, on page 1 of 1.)\n")).toBe(true);
  });
});
