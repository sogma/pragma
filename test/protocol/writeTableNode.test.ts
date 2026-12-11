import { describe, expect, it } from "vitest";
import { readTableShape, recordedShape, tableShapeOf } from "../../src/protocol/writeTableNode.ts";

const columns = [
  { id: "name", label: "Shot", type: "text" as const },
  { id: "framing", label: "Framing", type: "select" as const, options: ["WS", "MS"] },
];

describe("the shape a Write Table records", () => {
  it("takes every column as the Table gives it, and a layout or card only where the Table has one", () => {
    expect(tableShapeOf({ columns, layout: "list" })).toEqual({ columns });
    const card = [{ field: "name", columns: 2 }];
    expect(tableShapeOf({ columns, layout: "cards", card, smallCard: [{ title: true }] })).toEqual({
      columns,
      layout: "cards",
      card,
      smallCard: [{ title: true }],
    });
  });

  it("carries the Table's row height as written, and only text", () => {
    expect(tableShapeOf({ columns, rowHeight: "all" })).toEqual({ columns, rowHeight: "all" });
    expect(recordedShape({ columns, rowHeight: "4" })).toEqual({ columns, rowHeight: "4" });
    expect(readTableShape({ columns, rowHeight: 4 })).toEqual({ columns });
  });

  it("reads back what it recorded, from the node's config", () => {
    const config = {
      folderPath: "shots/",
      tablePath: "t.table.html",
      columns,
      layout: "cards",
      card: [{ heading: "Camera" }],
    };
    expect(recordedShape(config)).toEqual({ columns, layout: "cards", card: [{ heading: "Camera" }] });
  });
});

describe("reading a shape", () => {
  it("drops a setting a column can't hold, and keeps the rest", () => {
    const shape = readTableShape({
      columns: [
        { id: "rating", label: "Rating", type: "score", max: 99, reject: true, options: "no" },
        { id: "frame", label: "Frame", type: "media", mediaFolder: "frames", showName: true },
      ],
      layout: "sideways",
    });
    expect(shape).toEqual({
      columns: [
        { id: "rating", label: "Rating", type: "score", reject: true },
        { id: "frame", label: "Frame", type: "media", mediaFolder: "frames", showName: true },
      ],
    });
  });

  it("refuses a shape that couldn't make a Table", () => {
    expect(() => readTableShape(undefined)).toThrow("The Table to write has no columns");
    expect(() => readTableShape({ columns: [] })).toThrow("The Table to write has no columns");
    expect(() => readTableShape({ columns: [{ id: "", label: "x", type: "text" }] })).toThrow(
      "Each column of the Table to write needs an id and a label",
    );
    expect(() => readTableShape({ columns: [{ id: "x", label: "X", type: "list" }] })).toThrow(
      'Column "x" of the Table to write has no type a Table takes',
    );
    expect(() => readTableShape({ columns: [...columns, columns[0]] })).toThrow(
      'The Table to write has two columns with the id "name"',
    );
    expect(() => readTableShape({ columns, card: "name" })).toThrow(
      "A card of the Table to write isn't a list of tiles",
    );
    expect(() => readTableShape({ columns, card: [{ columns: 2 }] })).toThrow(
      "A card tile of the Table to write names no column",
    );
    // A row card has no title tile: only a small card does.
    expect(() => readTableShape({ columns, card: [{ title: true }] })).toThrow(
      "A card tile of the Table to write names no column",
    );
  });
});
