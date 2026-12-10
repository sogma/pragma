// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { noteOpening } from "../../../../src/protocol/markdownTitle.ts";
import { noteCardText, noteTileText } from "../../../../web/formats/markdown/tile.ts";

const NOTE = [
  "# Lina",
  "",
  "She left at *nineteen*. **What she wants:** ***quiet***.",
  "",
  "## Ideas",
  "",
  "- The radio",
  "- [ ] Fitting",
  "- [x] Wet hair",
  "",
  "3. Lighthouse",
  "",
  "   then home",
  "",
  "> Keep them running.",
].join("\n");

describe("a note's tile", () => {
  it("draws each block as its kind, with its bold and italic", () => {
    const text = noteTileText(noteOpening(NOTE, 1000) ?? "");
    const lines = [...text.querySelectorAll<HTMLElement>(".note-tile-line")];
    expect(
      lines.map((line) => [line.className.replace("note-tile-line ", ""), line.dataset.marker, line.textContent]),
    ).toEqual([
      ["is-paragraph", undefined, "She left at nineteen. What she wants: quiet."],
      ["is-heading is-level-2", undefined, "Ideas"],
      ["is-item", "•", "The radio"],
      ["is-item is-task is-open", undefined, "Fitting"],
      ["is-item is-task is-done", undefined, "Wet hair"],
      ["is-item", "3.", "Lighthouse"],
      // A later paragraph of the same item sits in under it, unmarked.
      ["is-item", undefined, "then home"],
      ["is-paragraph is-quote", undefined, "Keep them running."],
    ]);
    expect(lines[0].innerHTML).toBe(
      "She left at <em>nineteen</em>. <strong>What she wants:</strong> <strong><em>quiet</em></strong>.",
    );
  });
});

describe("a note's card", () => {
  it("shows each block's words, a line apiece", () => {
    expect(noteCardText(noteOpening(NOTE, 1000) ?? "")).toBe(
      [
        "She left at nineteen. What she wants: quiet.",
        "Ideas",
        "The radio",
        "Fitting",
        "Wet hair",
        "Lighthouse",
        "then home",
        "Keep them running.",
      ].join("\n"),
    );
  });
});
