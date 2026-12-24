import { describe, expect, it } from "vitest";
import {
  attachmentPassage,
  attachmentReference,
  attachmentSections,
  PASSAGE_CHARS,
} from "../../src/server/chatAttachments.ts";
import { ATTACHED_TEXT_CHARS, attachedText, modelHistory, parseThreadLog } from "../../src/server/threadLog.ts";

describe("thread attachment references", () => {
  it("indexes a saved thread without replaying its text or changing its log", () => {
    const log = [
      '{"type":"asked","at":1,"text":"Read this","attached":[{"file":"draft.md"}]}',
      '{"type":"answered","at":2,"reply":"Seen."}',
    ].join("\n");
    const body = "# Title\n\n## Scene\nFirst line\n\n~~~\n## Example\n~~~\n\n## Scene\nSecond line";
    const history = modelHistory(parseThreadLog(log), undefined, (name) => (name === "draft.md" ? body : undefined));
    expect(history[0].content).toContain('Thread attachment "draft.md"');
    expect(history[0].content).toContain("scene, scene-1");
    expect(history[0].content).not.toMatch(/First line|Second line|example/i);
    expect(attachmentPassage("draft.md", body, { section: "scene-1" })).toEqual({
      offset: 0,
      text: "## Scene\nSecond line",
    });
  });

  it("bounds the index even when headings are long or numerous", () => {
    const body = [`## ${"x".repeat(5_000)}`, ...Array.from({ length: 500 }, (_, i) => `## Scene ${i}`)].join("\n");
    const reference = attachmentReference("book.md", body);
    expect(reference).toContain("scene-0");
    expect(reference).toContain("…");
    expect(reference.length).toBeLessThan(560);
    expect(attachmentPassage("book.md", body, { section: "Scene 499" }).text).toBe("## Scene 499");
  });

  it("compresses a PDF's page index and reads just the requested page", () => {
    const body = Array.from({ length: 250 }, (_, i) => `## Page ${i + 1}\n\nClause ${i + 1}`).join("\n\n");
    const reference = attachmentReference("paper.pdf.md", body);
    expect(reference).toContain("page-1 through page-250");
    expect(reference.length).toBeLessThan(100);
    expect(attachmentPassage("paper.pdf.md", body, { section: "Page 42" }).text).toBe("## Page 42\n\nClause 42");
    expect(() => attachmentPassage("paper.pdf.md", body, { section: "Page 251" })).toThrow("No such section");
  });

  it("ignores headings and code fences printed on PDF pages", () => {
    const name = "Paper.PDF 2.md";
    const first = "## Page 1\n\nOverview\n\n## Details\n\n~~~\nCode";
    const second = "## Page 2\n\nMore code";
    const body = `${first}\n\n${second}\n`;
    expect(attachmentReference(name, body)).toContain("page-1 through page-2");
    expect(attachmentPassage(name, body, { section: "page-1" }).text).toBe(first);
    expect(attachmentPassage(name, body, { section: "Page 2" }).text).toBe(second);
    expect(attachmentSections(name, body, new Set(["page-2"]))).toEqual([{ anchor: "page-2", text: second }]);
    expect(attachmentSections(name, body, new Set(["details"]))).toBeUndefined();
  });

  it("includes each requested section once, with its children, in document order", () => {
    const first = "## Rates\nOriginal\n### Fees\nTax included.";
    const second = "## Rates\nRevised";
    const body = `# Title\n~~~\n## Rates\nExample\n~~~\n${first}\n\n## Terms\nOther details\n${second}`;
    expect(attachmentSections("guide.md", body, new Set(["rates-1", "fees", "rates"]))).toEqual([
      { anchor: "rates", text: first },
      { anchor: "rates-1", text: second },
    ]);
  });

  it("requires unique, literal anchors and a complete match before supplying sections", () => {
    const body = "## Price\nFirst\n## Price\nSecond\n## Price 1\nThird";
    for (const anchors of [["price-1"], ["price", "missing"], ["pri_ce"], ["other#price"]]) {
      expect(attachmentSections("guide.md", body, new Set(anchors))).toBeUndefined();
    }
    expect(attachmentSections("guide.txt", body, new Set(["price"]))).toBeUndefined();
  });
});

describe("attachment passages", () => {
  it("pages through one long line with no missing or repeated text at a surrogate pair", () => {
    const body = `${"x".repeat(PASSAGE_CHARS - 1)}🌐 rest`;
    const first = attachmentPassage("notes.txt", body, {});
    expect(first.next).toBe(PASSAGE_CHARS - 1);
    const last = attachmentPassage("notes.txt", body, { offset: first.next });
    expect(last).toEqual({ offset: first.next, text: "🌐 rest" });
    expect(first.text + last.text).toBe(body);
    expect(() => attachmentPassage("notes.txt", body, { offset: first.next, length: 1 })).toThrow("whole character");
  });

  it("continues at a complete character when the first message cuts an upload", () => {
    const text = `${"a".repeat(ATTACHED_TEXT_CHARS - 1)}🌐 rest`;
    const initial = attachedText("Upload", text, "story.html");
    expect(initial.isWellFormed()).toBe(true);
    expect(initial).toContain(`name "story.html" and offset ${ATTACHED_TEXT_CHARS - 1}`);
  });

  it("finds a literal after an offset without sending the intervening text", () => {
    const body = `[a-z] start${"x".repeat(60_000)}[a-z] end`;
    const passage = attachmentPassage("notes.txt", body, { query: "[a-z]", offset: 1 });
    expect(passage.text.endsWith("[a-z] end")).toBe(true);
    expect(passage.text.length).toBeLessThan(400);
    expect(passage.offset + passage.text.length).toBe(body.length);
    expect(attachmentPassage("notes.txt", body, { query: "[a-z]", offset: 1, length: 5 }).text).toBe("[a-z]");
    expect(() => attachmentPassage("notes.txt", body, { query: "[a-z]", length: 4 })).toThrow("must fit");
    expect(() => attachmentPassage("notes.txt", body, { query: "END" })).toThrow("No exact match");
    expect(() => attachmentPassage("notes.txt", body, { offset: body.length + 1 })).toThrow("only");
    expect(attachmentPassage("empty.txt", "", {})).toEqual({ text: "", offset: 0 });
  });
});
