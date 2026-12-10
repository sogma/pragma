// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screenplayCardText, screenplayTileText } from "../../../../web/formats/screenplay/tile.ts";

const lines = (text: HTMLElement) =>
  [...text.querySelectorAll<HTMLElement>(".screenplay-tile-line")].map((line) => [
    line.className.replace("screenplay-tile-line ", ""),
    line.textContent,
  ]);

describe("a screenplay's tile", () => {
  it("reads each line as the editor does and drops the marks that force an element", () => {
    const opening = [
      ".FLASHBACK #12A#",
      "",
      "Fog sits on the water.",
      "!SHE WAITS.",
      "",
      "@McCLANE (V.O.) ^",
      "(quietly)",
      "You're early.",
      "",
      "> THE END <",
      "",
      "CUT TO:",
      "",
      "BANG",
    ].join("\n");
    expect(lines(screenplayTileText(opening, "courier-prime"))).toEqual([
      ["is-heading", "FLASHBACK"],
      ["is-action is-after-blank", "Fog sits on the water."],
      ["is-action", "SHE WAITS."],
      ["is-cue is-after-blank", "McCLANE (V.O.)"],
      ["is-parenthetical", "(quietly)"],
      ["is-dialogue", "You're early."],
      ["is-centered is-after-blank", "THE END"],
      ["is-transition is-after-blank", "CUT TO:"],
      // A cue with no speech under it is action after all.
      ["is-action is-after-blank", "BANG"],
    ]);
  });

  it("wears the screenplay font picked", () => {
    expect(screenplayTileText("INT. ROOM - DAY", "courier-prime").dataset.screenplayFont).toBe("courier-prime");
    const named = screenplayTileText("INT. ROOM - DAY", "Iosevka");
    expect(named.dataset.screenplayFont).toBe("named");
    expect(named.style.getPropertyValue("--screenplay-font-family")).toContain("Iosevka");
  });
});

describe("a screenplay's card", () => {
  it("gives a line per printed line, without the marks that force an element or the blank lines", () => {
    const opening = [
      ".FLASHBACK #12A#",
      "",
      "Fog sits on the water.",
      "",
      "@McCLANE ^",
      "You're early.",
      "",
      "> THE END <",
    ];
    expect(screenplayCardText(opening.join("\n"))).toBe(
      "FLASHBACK\nFog sits on the water.\nMcCLANE\nYou're early.\nTHE END",
    );
  });
});
