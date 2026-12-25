import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newCanvasHtml } from "../../src/protocol/canvasFile.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { contentFiles } from "../../src/server/contentFiles.ts";
import { PDF_READS_AT_ONCE } from "../../src/server/pdfSearchText.ts";
import { installPdfTextReader, PdfPasswordError, type PdfTextReader, pdfTextReader } from "../../src/server/pdfText.ts";
import { matchingLines, rankSpacePassages, searchSpaceContent } from "../../src/server/spaceSearch.ts";
import { tempDir } from "../support/isolation.ts";
import { pdfOf } from "../support/pdf.ts";

let space: string;

beforeEach(() => {
  space = tempDir("pragma-search-");
  writeFileSync(path.join(space, "a.md"), "fox\nfox\nfox\n");
  writeFileSync(path.join(space, "b.md"), "fox\n");
  writeFileSync(path.join(space, "fox-1.md"), "");
  writeFileSync(path.join(space, "fox-2.md"), "");
});

const shown = async (maxMatches: number) => {
  const { files, truncated } = await searchSpaceContent(space, "fox", { maxMatches });
  return { files: files.map((file) => `${file.path} ${file.matches.length}`), truncated };
};

it("stops reading batches of notes when a passage request is cancelled", async () => {
  for (let i = 0; i < 50; i++) writeFileSync(path.join(space, `extra-${i}.md`), "fox");
  const controller = new AbortController();
  let reads = 0;
  const options = {
    folder: "",
    signal: controller.signal,
    async read() {
      reads++;
      controller.abort();
      return "fox";
    },
  };
  expect(await rankSpacePassages(space, "…", options)).toEqual({ matches: [], references: [] });
  expect(reads).toBe(0);
  await expect(rankSpacePassages(space, "fox", options)).rejects.toMatchObject({ name: "AbortError" });
  expect(reads).toBeLessThan(50);
});

describe("searchSpaceContent's cap", () => {
  it("keeps every name a run of earlier lines would have crowded out, each counted as one match", async () => {
    expect(await shown(3)).toEqual({ files: ["fox-1.md 0", "fox-2.md 0", "a.md 1"], truncated: true });
    expect(await shown(1)).toEqual({ files: ["fox-1.md 0"], truncated: true });
  });

  it("says a full cap left lines out without listing a file it shows none of", async () => {
    expect(await shown(5)).toEqual({ files: ["fox-1.md 0", "fox-2.md 0", "a.md 3"], truncated: true });
    expect(await shown(6)).toEqual({ files: ["fox-1.md 0", "fox-2.md 0", "a.md 3", "b.md 1"], truncated: false });
  });

  it("keeps the remaining names when the first named file overflows the cap", async () => {
    writeFileSync(path.join(space, "fox-1.md"), "fox\n".repeat(10_000));
    expect(await shown(3)).toEqual({ files: ["fox-1.md 1", "fox-2.md 0"], truncated: true });
  });
});

it("keeps line numbers and original preview offsets across empty lines, CRLF and expanding case folds", () => {
  const preview = vi.fn((text: string, start: number, end: number) => text.slice(start, end));
  const hits = matchingLines("other\r\n\nİ - FoX\r\nfox\nfox", "fox", { limit: 2, preview });
  expect(hits).toEqual([
    { line: 3, text: "FoX" },
    { line: 4, text: "fox" },
  ]);
  expect(preview).toHaveBeenCalledTimes(2);
  expect(preview).toHaveBeenCalledWith("İ - FoX\r", 4, 7);
});

describe("search read-ahead", () => {
  beforeEach(() => {
    for (const name of ["c", "d", "e", "f", "g", "h"]) writeFileSync(path.join(space, `${name}.md`), "");
  });
  afterEach(() => vi.restoreAllMocks());

  it("reads only four texts ahead of a slow first file, then shows matches in tree order", async () => {
    const first = Promise.withResolvers<string>();
    const read = vi
      .spyOn(contentFiles, "readText")
      .mockImplementation(async (file) => (path.basename(file) === "a.md" ? first.promise : "owl"));
    const result = searchSpaceContent(space, "owl", { maxMatches: 2 });
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(4));
    first.resolve("owl");
    const { files, truncated } = await result;
    expect(files.map((file) => file.path)).toEqual(["a.md", "b.md"]);
    expect(truncated).toBe(true);
    expect(read).toHaveBeenCalledTimes(6);
  });

  it("reports an unreadable file only when the search reaches it", async () => {
    const error = new Error("unreadable");
    vi.spyOn(contentFiles, "readText").mockImplementation(async (file) => {
      if (path.basename(file) === "b.md") throw error;
      return "owl\nowl";
    });
    expect((await searchSpaceContent(space, "owl", { maxMatches: 1 })).truncated).toBe(true);
    await expect(searchSpaceContent(space, "owl", { maxMatches: 2 })).rejects.toBe(error);
  });

  it("stops scheduling new reads on cancellation", async () => {
    const controller = new AbortController();
    const read = vi.spyOn(contentFiles, "readText").mockImplementation(async () => {
      controller.abort();
      return "owl";
    });
    const options = { maxMatches: 100, signal: controller.signal };
    await expect(searchSpaceContent(space, "owl", options)).rejects.toMatchObject({ name: "AbortError" });
    expect(read.mock.calls.length).toBeLessThanOrEqual(4);
    read.mockClear();
    await expect(searchSpaceContent(space, "owl", options)).rejects.toMatchObject({ name: "AbortError" });
    expect(read).not.toHaveBeenCalled();
  });
});

it("finds a Flow by node name and button label, counting identical wording once", async () => {
  const button = { type: "button", position: { x: 0, y: 0 }, config: {} };
  writeFileSync(
    path.join(space, "tools.flow.html"),
    serializeFlowFile({
      version: "1.0",
      graph: {
        nodes: [
          { ...button, id: "a", label: "Edit selection", buttonLabel: "Edit passage" },
          { ...button, id: "b", label: "Edit note", buttonLabel: "Edit note" },
        ],
        edges: [],
      },
    }),
  );
  const { files } = await searchSpaceContent(space, "edit", { maxMatches: 10 });
  expect(files[0]?.matches).toEqual([
    { label: "Node", text: "Edit selection" },
    { label: "Button", text: "Edit passage" },
    { label: "Node", text: "Edit note" },
  ]);
});

describe("searchSpaceContent on a PDF", () => {
  const real = pdfTextReader();
  afterEach(() => installPdfTextReader(real));

  let pdfSpace: string;
  beforeEach(() => {
    pdfSpace = tempDir("pragma-search-pdf-");
  });
  const write = (name: string, pages: string[][]) => writeFileSync(path.join(pdfSpace, name), pdfOf(pages));
  const search = async (query: string) => (await searchSpaceContent(pdfSpace, query, { maxMatches: 100 })).files;
  // Counts the reads of the real reader, or answers in its place.
  const counting = (read: PdfTextReader["read"] = real.read) => {
    const reads: string[] = [];
    installPdfTextReader({
      read: (data, options) => {
        reads.push(String(data.length));
        return read(data, options);
      },
    });
    return reads;
  };

  it("matches the lines of its pages, each by its page", async () => {
    write("paper.pdf", [["An introduction"], ["The otter swam", "nothing here"], [], ["Another OTTER"]]);
    expect(await search("otter")).toEqual([
      {
        path: "paper.pdf",
        type: "file",
        named: false,
        matches: [
          { page: 2, text: "The otter swam" },
          { page: 4, text: "Another OTTER" },
        ],
      },
    ]);
    expect(await search("paper")).toEqual([{ path: "paper.pdf", type: "file", named: true, matches: [] }]);
  });

  it("reads a PDF once while it is unchanged, and again once it changes", async () => {
    const reads = counting();
    write("paper.pdf", [["The otter swam"]]);
    await search("otter");
    await search("swam");
    expect(reads).toHaveLength(1);
    write("paper.pdf", [["The otter swam away"]]);
    expect((await search("away"))[0]?.matches).toEqual([{ page: 1, text: "The otter swam away" }]);
    expect(reads).toHaveLength(2);
  });

  it("counts hits across pages and distinguishes an exact fit from overflow", async () => {
    counting(async () => ({ pages: ["otter", "otter\notter"], pageCount: 2 }));
    write("paper.pdf", [["otter"]]);
    const capped = await searchSpaceContent(pdfSpace, "otter", { maxMatches: 2 });
    expect(capped.files[0].matches).toEqual([
      { page: 1, text: "otter" },
      { page: 2, text: "otter" },
    ]);
    expect(capped.truncated).toBe(true);
    expect((await searchSpaceContent(pdfSpace, "otter", { maxMatches: 3 })).truncated).toBe(false);
  });

  it("finds a PDF it can't read by its name alone, and reads it again only once it changes", async () => {
    const reads = counting(async () => {
      throw new PdfPasswordError();
    });
    write("otter.pdf", [["The otter swam"]]);
    expect(await search("otter")).toEqual([{ path: "otter.pdf", type: "file", named: true, matches: [] }]);
    await search("swam");
    expect(reads).toHaveLength(1);
  });

  it("reads a PDF that timed out again on the next search", async () => {
    let first = true;
    const reads = counting(async (data, options) => {
      if (!first) return real.read(data, options);
      first = false;
      throw new DOMException("The operation timed out.", "TimeoutError");
    });
    write("paper.pdf", [["The otter swam"]]);
    expect(await search("otter")).toEqual([]);
    expect((await search("otter"))[0]?.matches).toEqual([{ page: 1, text: "The otter swam" }]);
    expect(reads).toHaveLength(2);
  });

  it("reads no more than a few PDFs at once", async () => {
    let reading = 0;
    let most = 0;
    counting(async () => {
      reading++;
      most = Math.max(most, reading);
      await new Promise((resolve) => setTimeout(resolve, 5));
      reading--;
      return { pages: ["otter"], pageCount: 1 };
    });
    for (const name of ["a", "b", "c", "d", "e", "f", "g"]) write(`${name}.pdf`, [["otter"]]);
    expect(await search("otter")).toHaveLength(7);
    expect(most).toBe(4);
  });

  // A read the search started without waiting for lands after it returns.
  const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

  it("reads no PDF once the names alone fill the results", async () => {
    const reads = counting();
    for (const name of ["otter-1", "otter-2", "otter-3"]) writeFileSync(path.join(pdfSpace, `${name}.md`), "");
    for (const name of ["a", "b", "c"]) write(`${name}.pdf`, [["otter"]]);
    expect((await searchSpaceContent(pdfSpace, "otter", { maxMatches: 2 })).truncated).toBe(true);
    await settled();
    expect(reads).toEqual([]);
  });

  it("reads PDFs only a few ahead of where the results fill", async () => {
    const reads = counting(async () => ({ pages: ["otter"], pageCount: 1 }));
    for (const name of ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]) write(`${name}.pdf`, [["otter"]]);
    expect((await searchSpaceContent(pdfSpace, "otter", { maxMatches: 2 })).truncated).toBe(true);
    await settled();
    // The third PDF overflows the results, with two passed before it.
    expect(reads).toHaveLength(2 + PDF_READS_AT_ONCE);
  });
});

describe("searchSpaceContent on a canvas", () => {
  it("matches its title, its metadata, its layers' names and its text, never its markup", async () => {
    writeFileSync(
      path.join(space, "poster.canvas.html"),
      newCanvasHtml(
        {
          name: "Fox poster",
          metadata: [{ key: "description", values: ["A layered fox"] }],
          width: 4,
          height: 4,
          layers: [
            {
              kind: "text",
              name: "Slogan",
              text: "Quick brown\nfox jumps",
              x: 0,
              y: 0,
              opacity: 1,
              size: 8,
              lineHeight: 1.2,
              color: "#000000",
              align: "left",
            },
            { name: "Fox head", src: "head.png", x: 0, y: 0, opacity: 1 },
          ],
        },
        "poster.canvas.html",
      ),
    );
    const matchesOf = async (query: string) =>
      (await searchSpaceContent(space, query, { maxMatches: 50 })).files.find(
        (file) => file.path === "poster.canvas.html",
      )?.matches;
    expect(await matchesOf("fox")).toEqual([
      { label: "Title", text: "Fox poster" },
      { label: "Description", text: "A layered fox" },
      { label: "Layer", text: "Fox head" },
      { label: "Text", text: "Quick brown fox jumps" },
    ]);
    expect(await matchesOf("data-role")).toBeUndefined();
  });
});
