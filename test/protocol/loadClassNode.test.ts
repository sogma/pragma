import { describe, expect, it } from "vitest";
import type { ClassRow } from "../../src/protocol/class.ts";
import {
  classQueryLines,
  classQueryOf,
  classQueryPins,
  classRowRecord,
  linePinType,
  linePortId,
  nextLineId,
  queryRows,
  readClassQuery,
} from "../../src/protocol/loadClassNode.ts";

const row = (name: string, properties: Record<string, unknown>, folder = "characters/Lina"): ClassRow => ({
  path: `${folder}/${name}.md`,
  name: `${name}.md`,
  title: name,
  kind: "note",
  size: 10,
  modified: "2026-12-01T09:30:00Z",
  folder,
  properties,
});

// The case the node is for: Lina's notes, scene at most 160, highest first.
const lina = [
  row("arrival", { scene: 120 }),
  row("frostbite", { scene: 145 }),
  row("thaw", { scene: 172 }),
  row("brainstorm", {}),
];

describe("classQueryLines", () => {
  it("reads each line with its id and pin, numbering a line without one by its place", () => {
    expect(
      classQueryLines({
        filters: [
          { id: 4, property: "scene", test: "at-most", values: ["160"], pin: "number" },
          { property: "file.folder", test: "within", values: ["characters/Lina", 3] },
          "not a line",
          { property: 5, test: "is" },
        ],
      }),
    ).toEqual([
      { id: 4, property: "scene", test: "at-most", values: ["160"], pin: "number" },
      { id: 2, property: "file.folder", test: "within", values: ["characters/Lina"], pin: "text" },
    ]);
    expect(classQueryLines({})).toEqual([]);
  });

  it("gives a new line an id no line holds, so a pin never moves to another line", () => {
    expect(nextLineId([])).toBe(1);
    expect(nextLineId([{ id: 3 }, { id: 1 }])).toBe(4);
    expect(linePortId({ id: 3 })).toBe("filter_3");
  });
});

describe("linePinType", () => {
  it("takes a number for a comparison, and text for a date's comparison or any other test", () => {
    expect(linePinType("at-most", undefined)).toBe("number");
    expect(linePinType("above", "number")).toBe("number");
    expect(linePinType("at-most", "date")).toBe("text");
    expect(linePinType("below", "datetime")).toBe("text");
    expect(linePinType("is", "number")).toBe("text");
  });
});

describe("classQueryPins", () => {
  it("gives each line an optional pin of its stored type, named for its property", () => {
    expect(
      classQueryPins({
        filters: [
          { id: 2, property: "scene", test: "at-most", values: [], pin: "number" },
          { id: 5, property: " ", test: "is", values: [] },
        ],
      }),
    ).toEqual([
      { id: "filter_2", type: "number", label: "scene", required: false },
      { id: "filter_5", type: "text", label: "filter_5", required: false },
    ]);
  });
});

describe("classQueryOf", () => {
  const config = {
    filters: [
      { id: 1, property: "file.folder", test: "within", values: ["characters/Lina"] },
      { id: 2, property: "scene", test: "at-most", values: ["100"], pin: "number" },
      { id: 3, property: "", test: "is", values: ["x"] },
      { id: 4, property: "mood", test: "is", values: [] },
      { id: 5, property: "draft", test: "empty", values: ["left over"] },
    ],
    sortBy: "scene",
    sortOrder: "desc",
    limit: "1",
  };

  it("keeps the lines that say something, a wired value in place of the typed one", () => {
    expect(classQueryOf(config, { filter_2: ["160"] })).toEqual({
      filters: [
        { property: "file.folder", test: "within", values: ["characters/Lina"] },
        { property: "scene", test: "at-most", values: ["160"] },
        { property: "draft", test: "empty", values: [] },
      ],
      sort: { property: "scene", order: "desc" },
      limit: 1,
    });
  });

  it("lets a wire fill a line typed with no value, and reads no sort and a bad limit as none", () => {
    const query = classQueryOf({ filters: config.filters, sortBy: " ", limit: "0" }, { filter_4: ["calm"] });
    expect(query.filters).toContainEqual({ property: "mood", test: "is", values: ["calm"] });
    expect(query.sort).toBeUndefined();
    expect(query.limit).toBeUndefined();
    expect(classQueryOf({ limit: "2.5" }).limit).toBeUndefined();
  });
});

describe("readClassQuery", () => {
  it("reads a query as a request carries it", () => {
    expect(
      readClassQuery({
        filters: [{ property: "scene", test: "at-most", values: ["160"] }],
        sort: { property: "scene", order: "desc" },
        limit: 1,
      }),
    ).toEqual({
      filters: [{ property: "scene", test: "at-most", values: ["160"] }],
      sort: { property: "scene", order: "desc" },
      limit: 1,
    });
  });

  it("refuses the whole query when any part isn't one", () => {
    expect(() => readClassQuery(undefined)).toThrow("Missing query");
    expect(() => readClassQuery({ filters: [{ property: "scene" }] })).toThrow("a property and a test");
    expect(() => readClassQuery({ filters: [{ property: "scene", test: "is", values: [1] }] })).toThrow("text");
  });
});

describe("queryRows", () => {
  it("narrows, sorts and cuts to the limit, counting what matched before the cut", () => {
    const query = classQueryOf({
      filters: [{ id: 1, property: "scene", test: "at-most", values: ["160"] }],
      sortBy: "scene",
      sortOrder: "desc",
      limit: "1",
    });
    const kept = queryRows(lina, query);
    expect(kept.rows.map((each) => each.title)).toEqual(["frostbite"]);
    expect(kept.matched).toBe(2);
  });

  it("keeps the Class's order with no sort, and every row with no limit", () => {
    expect(queryRows(lina, { filters: [] }).rows.map((each) => each.title)).toEqual([
      "arrival",
      "frostbite",
      "thaw",
      "brainstorm",
    ]);
  });
});

describe("classRowRecord", () => {
  it("gives every value as text, a list joined, a typed path from the root, then the file's facts", () => {
    const record = classRowRecord(
      row("frostbite", { scene: 145, tags: ["cold", "lina"], cover: "../art/frost.png", note: "in the art/ folder" }),
      [
        { id: "cover", type: "media", label: "cover" },
        { id: "note", type: "text", label: "note" },
      ],
    );
    expect(record).toEqual({
      scene: "145",
      tags: "cold, lina",
      cover: "/characters/art/frost.png",
      note: "in the art/ folder",
      "file.name": "frostbite",
      "file.folder": "characters/Lina",
      "file.kind": "Note",
      "file.ext": "md",
      "file.size": "10",
      "file.modified": "2026-12-01T09:30:00Z",
      "file.path": "/characters/Lina/frostbite.md",
      "file.tags": expect.any(String),
    });
  });
});
