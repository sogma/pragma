import { describe, expect, it } from "vitest";
import { documentsNamedIn, matchedDocument } from "../../src/protocol/matchDocumentsNode.ts";

// docs/flow-nodes.md's matchDocuments: what its text names, and the record
// each document becomes.
const NAMES: Record<string, string> = {
  lina: "/story/world/Lina.md",
  "vostok station": "/story/world/Vostok Station.table.html",
  marcus: "/story/world/Marcus.flow.html",
};
const resolve = (name: string) => NAMES[name.toLowerCase()];

describe("the documents a text names", () => {
  it("gives each once, in the order first named, with the name as first spelled", () => {
    expect(documentsNamedIn("LINA enters VOSTOK STATION.\nMarcus follows Lina's lead.", resolve)).toEqual([
      { path: "/story/world/Lina.md", name: "LINA" },
      { path: "/story/world/Vostok Station.table.html", name: "VOSTOK STATION" },
      { path: "/story/world/Marcus.flow.html", name: "Marcus" },
    ]);
  });

  it("reads each line alone, so a name never runs on into the next line", () => {
    expect(documentsNamedIn("They reach Vostok\nStation at dawn.", resolve)).toEqual([]);
    expect(documentsNamedIn("", resolve)).toEqual([]);
  });
});

describe("a matched document's record", () => {
  it("holds the name as spelled and the file's facts under a Class row's keys", () => {
    expect(matchedDocument({ name: "VOSTOK STATION", path: "/story/world/Vostok Station.table.html" })).toEqual({
      name: "VOSTOK STATION",
      "file.name": "Vostok Station",
      "file.kind": "Table",
      "file.path": "/story/world/Vostok Station.table.html",
    });
  });

  it("names a kind no Class lists by its own word", () => {
    expect(matchedDocument({ name: "Marcus", path: "/story/world/Marcus.flow.html" })["file.kind"]).toBe("Flow");
  });
});
