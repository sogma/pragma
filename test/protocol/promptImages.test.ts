import { describe, expect, it } from "vitest";
import { linkPromptMedia, promptImageName, rootLink, withoutPromptImage } from "../../src/protocol/promptImages.ts";

describe("a Prompt's text as its text output writes it", () => {
  const keeper = { root: "space" as const, path: "art/keeper.png" };
  const tower = { root: { library: "stills" }, path: "old lighthouse (1).jpg" };

  it("writes each mention of one of its images as an embed by its path from the root", () => {
    expect(linkPromptMedia("@image_1 climbs @image_2, then @image_1 again", { image: [keeper, tower] })).toBe(
      "![keeper](/art/keeper.png) climbs ![old lighthouse (1)](lib:stills/old%20lighthouse%20%281%29.jpg), then ![keeper](/art/keeper.png) again",
    );
  });

  // A mention past them names a Generate node's pin, as the text always did.
  it("leaves a mention past its images, and a text holding none, as typed", () => {
    expect(linkPromptMedia("@image_1 beside @image_2", { image: [keeper] })).toBe(
      "![keeper](/art/keeper.png) beside @image_2",
    );
    expect(linkPromptMedia("@image_1 at dusk", {})).toBe("@image_1 at dusk");
  });

  it("escapes a bracket in an image's name, which would end the embed's text", () => {
    expect(linkPromptMedia("@image_1", { image: [{ root: "space", path: "take [2].png" }] })).toBe(
      "![take \\[2\\]](/take%20%5B2%5D.png)",
    );
  });

  it("names an image by its file name without the extension", () => {
    expect(promptImageName("art/keeper.final.png")).toBe("keeper.final");
  });
});

describe("a Prompt's text once one of its images goes", () => {
  it("takes that image's mentions out and moves each later one down a place", () => {
    expect(withoutPromptImage("@image_1 climbs @image_2 past @image_3", 2)).toBe("@image_1 climbs past @image_2");
  });

  it("leaves the earlier images' mentions, and a mention it never held, in place", () => {
    expect(withoutPromptImage("@image_1 and @image_3", 3)).toBe("@image_1 and");
    expect(withoutPromptImage("@image_2 at dawn", 1)).toBe("@image_1 at dawn");
  });

  it("drops the space a mention leaves doubled, never one between words", () => {
    expect(withoutPromptImage("Show @image_1 here", 1)).toBe("Show here");
    expect(withoutPromptImage("@image_1, there", 1)).toBe(", there");
  });
});

describe("a link to an entry by its path from the root", () => {
  it("embeds an image, and links any other file by its name without the extension", () => {
    expect(rootLink({ root: "space", path: "art/keeper.png" })).toBe("![keeper](/art/keeper.png)");
    expect(rootLink({ root: "space", path: "world/Lina [old].md" })).toBe(
      "[Lina \\[old\\]](/world/Lina%20%5Bold%5D.md)",
    );
    expect(rootLink({ root: { library: "stills" }, path: "notes/shots.table.html" })).toBe(
      "[shots](lib:stills/notes/shots.table.html)",
    );
  });

  it("links a folder by its name, its path ending in a slash", () => {
    expect(rootLink({ root: "space", path: "world/characters" }, true)).toBe("[characters](/world/characters/)");
  });
});
