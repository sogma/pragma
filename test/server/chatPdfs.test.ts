import { afterEach, describe, expect, it } from "vitest";
import { CHAT_TEXT_MAX_BYTES } from "../../src/protocol/chatFiles.ts";
import { pdfAsMarkdown, UnreadablePdf } from "../../src/server/chatPdfs.ts";
import { installPdfTextReader, PdfPasswordError, type PdfTextReader, pdfTextReader } from "../../src/server/pdfText.ts";
import { japanesePdf, pdfOf } from "../support/pdf.ts";

const open = () => new AbortController().signal;
const real = pdfTextReader();
const reading = (read: PdfTextReader["read"]) => installPdfTextReader({ read });

afterEach(() => installPdfTextReader(real));

describe("a PDF read for a thread", () => {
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
