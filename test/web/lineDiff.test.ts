import { describe, expect, it } from "vitest";
import { diffWords, lineWordMarks, reviewHunks, type TextHunk } from "../../web/lineDiff.ts";

function apply(text: string, hunks: readonly TextHunk[]): string {
  let out = text;
  for (const hunk of [...hunks].reverse()) out = out.slice(0, hunk.from) + hunk.insert + out.slice(hunk.to);
  return out;
}

describe("diffWords", () => {
  it("finds nothing to change in identical text", () => {
    expect(diffWords("same text\n", "same text\n")).toEqual([]);
  });

  it("replaces just the word that changed", () => {
    expect(diffWords("the quick brown fox\n", "the fast brown fox\n")).toEqual([{ from: 4, to: 9, insert: "fast" }]);
  });

  it("merges changes separated only by a space into one phrase", () => {
    expect(diffWords("the quick brown fox", "a fast brown fox")).toEqual([{ from: 0, to: 9, insert: "a fast" }]);
  });

  it("keeps changes separated by an unchanged word apart", () => {
    expect(diffWords("one two three", "uno two tres")).toEqual([
      { from: 0, to: 3, insert: "uno" },
      { from: 8, to: 13, insert: "tres" },
    ]);
  });

  it("never merges across a line break", () => {
    expect(diffWords("one\ntwo", "uno\ndos")).toEqual([
      { from: 0, to: 3, insert: "uno" },
      { from: 4, to: 7, insert: "dos" },
    ]);
  });

  it("inserts and deletes whole lines at their offsets", () => {
    expect(diffWords("a\nb\n", "a\nnew\nb\n")).toEqual([{ from: 2, to: 2, insert: "new\n" }]);
    expect(diffWords("a\nb\nc\n", "a\nc\n")).toEqual([{ from: 2, to: 4, insert: "" }]);
  });

  it("produces hunks that rebuild the new text from the old", () => {
    const pairs: [string, string][] = [
      ["", "all new\n"],
      ["all gone\n", ""],
      ["x", "x\ny"],
      ["café crème, s'il vous plaît.\n", "café noir, merci.\n"],
      ["First paragraph stays.\n\nSecond one is rewritten here.\n", "First paragraph stays.\n\nThe second is new.\n"],
    ];
    for (const [before, after] of pairs) expect(apply(before, diffWords(before, after))).toBe(after);
  });
});

describe("reviewHunks", () => {
  const changed = (before: string, after: string) =>
    reviewHunks(before, after).map(({ from, to, insert }) => [before.slice(from, to), insert]);

  it("keeps a light edit word by word", () => {
    expect(
      changed(
        "Generate nodes output the model, where it applies.\n",
        "Generate nodes output the model, where applicable.\n",
      ),
    ).toEqual([["it applies", "applicable"]]);
  });

  it("shows a paragraph that kept fewer than half its words as one change, its shared ends left out", () => {
    const before = "- Added the node, which changes one row of a Table on wire.\n";
    const after = "- The node changes specified cells in a row.\n";
    expect(changed(before, after)).toEqual([
      ["Added the node, which changes one row of a Table on wire", "The node changes specified cells in a row"],
    ]);
  });

  it("decides each paragraph of a changed block on its own", () => {
    const before = "Light edit of this paragraph here.\nCompletely different words now.\n";
    const after = "Light edit to this paragraph here.\nNothing of it survives.\n";
    expect(changed(before, after)).toEqual([
      ["of", "to"],
      ["Completely different words now", "Nothing of it survives"],
    ]);
  });

  it("merges two changes a single word apart, and keeps them apart across two", () => {
    expect(changed("one two three four five six seven eight\n", "uno two tres four five six seven eight\n")).toEqual([
      ["one two three", "uno two tres"],
    ]);
    expect(changed("one two three four five six seven eight\n", "uno two three cuatro five six seven eight\n")).toEqual(
      [
        ["one", "uno"],
        ["four", "cuatro"],
      ],
    );
  });

  it("never splits a Markdown span", () => {
    expect(
      changed(
        "See **Generate Text** and the `old` code here.\n",
        "See **Generate Text (AI)** and the `new` code here.\n",
      ),
    ).toEqual([
      ["**Generate Text**", "**Generate Text (AI)**"],
      ["`old`", "`new`"],
    ]);
    expect(
      changed(
        "Open [the page](a.md) or else [[Notes]] now please.\n",
        "Open [this page](a.md) or else [[Notes|notes]] now please.\n",
      ),
    ).toEqual([
      ["[the page](a.md)", "[this page](a.md)"],
      ["[[Notes]]", "[[Notes|notes]]"],
    ]);
  });

  it("produces hunks that rebuild the new text from the old", () => {
    const pairs: [string, string][] = [
      ["", "all new\n"],
      ["all gone\n", ""],
      ["x", "x\ny"],
      ["a\nb\nc\n", "a\nc\n"],
      ["café crème, s'il vous plaît.\n", "café noir, merci.\n"],
      ["First stays.\n\nSecond one is rewritten here.\n", "First stays.\n\nThe second is new.\n"],
      ["**bold** and *em* `code`\n- item one\n- item two\n", "**bolder** and *em*\n- item 1\n\n- item two, longer\n"],
    ];
    for (const [before, after] of pairs) expect(apply(before, reviewHunks(before, after))).toBe(after);
  });
});

describe("a document too long for one table", () => {
  const lines = Array.from({ length: 3000 }, (_, at) => (at % 2 ? "" : `Line ${at}, where Mara walks on.`));
  const base = lines.join("\n");

  it("marks each of a few changes far apart, not everything between them", () => {
    const next = lines.map((line, at) => ([10, 1500, 2990].includes(at) ? line.replace("Mara", "Mira") : line));
    const hunks = reviewHunks(base, next.join("\n"));
    expect(hunks.map(({ from, to, insert }) => [base.slice(from, to), insert])).toEqual([
      ["Mara", "Mira"],
      ["Mara", "Mira"],
      ["Mara", "Mira"],
    ]);
  });

  it("rebuilds the text whole when lines move past each other or none are shared", () => {
    for (const next of [[...lines.slice(1400), ...lines.slice(0, 1400)].join("\n"), "x\ny\n".repeat(2000)]) {
      let built = "";
      let pos = 0;
      for (const { from, to, insert } of diffWords(base, next)) {
        built += base.slice(pos, from) + insert;
        pos = to;
      }
      expect(built + base.slice(pos) === next).toBe(true);
    }
  });
});

describe("lineWordMarks", () => {
  const words = (lines: string[], marks: [number, number][][]) =>
    lines.map((line, i) => marks[i].map(([from, to]) => line.slice(from, to)));

  it("marks the words a changed line differs from its pair by", () => {
    const removed = ["Publish draft: gh workflow run publish.yml --ref v0.6.7"];
    const added = ["Publish draft: gh workflow run publish.yml --ref v0.6.8"];
    const marks = lineWordMarks(removed, added);
    expect(marks && words(removed, marks.removed)).toEqual([["7"]]);
    expect(marks && words(added, marks.added)).toEqual([["8"]]);
  });

  it("joins changes only spaces apart into one mark", () => {
    const removed = ["the quick brown fox jumps over the dog"];
    const added = ["the slow red fox jumps over the dog"];
    const marks = lineWordMarks(removed, added);
    expect(marks && words(removed, marks.removed)).toEqual([["quick brown"]]);
    expect(marks && words(added, marks.added)).toEqual([["slow red"]]);
  });

  it("splits a block's marks among its lines, leaving a line with no pair unmarked", () => {
    const removed = ["one two three four", "five six seven eight"];
    const added = ["one two 3 four", "five six seven eight", "nine ten"];
    const marks = lineWordMarks(removed, added);
    expect(marks && words(removed, marks.removed)).toEqual([["three"], []]);
    expect(marks && words(added, marks.added)).toEqual([["3"], [], []]);
  });

  it("leaves a rewritten line unmarked, and still marks a light edit beside it", () => {
    const removed = ["The quick fox jumps over the lazy dog today.", "A line rewritten from top to bottom."];
    const added = ["The slow fox jumps over the lazy dog today.", "Nothing of the old wording survives."];
    const marks = lineWordMarks(removed, added);
    expect(marks && words(removed, marks.removed)).toEqual([["quick"], []]);
    expect(marks && words(added, marks.added)).toEqual([["slow"], []]);
  });

  it("marks nothing where one side is empty", () => {
    expect(lineWordMarks([], ["new line"])).toBeUndefined();
    expect(lineWordMarks(["old line"], [])).toBeUndefined();
  });
});
