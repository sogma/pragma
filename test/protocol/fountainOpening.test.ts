import { describe, expect, it } from "vitest";
import { fountainOpening } from "../../src/protocol/fountainOpening.ts";

describe("a screenplay's opening", () => {
  it("starts past the title page and leaves out what Fountain never prints", () => {
    const source = [
      "Title: Crossing",
      "Author: Someone",
      "",
      "# Act One",
      "",
      "= Lina waits for the ferry.",
      "",
      "EXT. FERRY PIER - DAWN",
      "",
      "Fog sits on the water. [[check the time]]",
      "/* A cut line",
      "still cut */",
      "",
      "",
      "===",
      "",
      "LINA",
      "[[a note on its own line]]",
      "I know.",
    ].join("\n");
    expect(fountainOpening(source, 1000)).toBe(
      ["EXT. FERRY PIER - DAWN", "", "Fog sits on the water.", "", "LINA", "I know."].join("\n"),
    );
  });

  it("keeps a note spanning lines out of both, and a line of spaces from parting a speech", () => {
    const source = "LINA\nI know. [[a long\nnote]] Thursday.\n  \nThen go.\n";
    expect(fountainOpening(source, 1000)).toBe("LINA\nI know.\n Thursday.\nThen go.");
  });

  it("stops at the line that reaches its length", () => {
    const source = "INT. ROOM - DAY\n\nOne.\n\nTwo.\n\nThree.\n";
    expect(fountainOpening(source, 18)).toBe("INT. ROOM - DAY\n\nOne.");
  });

  it("is nothing for a screenplay that prints nothing", () => {
    expect(fountainOpening("Title: Empty\n\n= Only a synopsis.\n", 1000)).toBeUndefined();
    expect(fountainOpening("", 1000)).toBeUndefined();
  });
});
