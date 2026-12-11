import { describe, expect, it } from "vitest";
import {
  describePropertyTypes,
  hasFixedType,
  propertyFields,
  readPropertyTypes,
  resolvePropertyTypes,
  typedFields,
  withPropertyType,
} from "../../src/protocol/propertyTypes.ts";

describe("readPropertyTypes", () => {
  it("reads each entry of the types map alone, with the settings its type reads", () => {
    expect(
      readPropertyTypes({
        sort: { by: "name" },
        types: {
          status: { type: "select", options: ["Draft", 3, "Final"], max: 4 },
          rating: { type: "score", max: 10, reject: true },
          still: { type: "media", mediaFolder: "stills", showName: true },
          broken: { options: ["a"] },
          odd: "select",
        },
      }),
    ).toEqual({
      status: { type: "select", options: ["Draft", "Final"] },
      rating: { type: "score", max: 10, reject: true },
      still: { type: "media", mediaFolder: "stills", showName: true },
    });
  });

  // A move rewrites no frontmatter, so a path kept there would break.
  it("reads a type it doesn't know, and path, as text it keeps", () => {
    expect(readPropertyTypes({ types: { mood: { type: "vibe" }, ref: { type: "path" } } })).toEqual({
      mood: { type: "text", unknownType: "vibe" },
      ref: { type: "text", unknownType: "path" },
    });
  });

  it("passes over a key whose type is fixed, and a file holding no types", () => {
    expect(
      readPropertyTypes({ types: { tags: { type: "text" }, date: { type: "text" }, due: { type: "date" } } }),
    ).toEqual({ due: { type: "date" } });
    expect(readPropertyTypes({ sort: {} })).toEqual({});
    expect(readPropertyTypes(null)).toEqual({});
  });
});

describe("hasFixedType", () => {
  it("fixes the keys Pragma reads itself and every file fact", () => {
    for (const key of ["tags", "description", "visibility", "date", "pragma", "file.modified"]) {
      expect(hasFixedType(key)).toBe(true);
    }
    expect(hasFixedType("status")).toBe(false);
  });
});

describe("resolvePropertyTypes", () => {
  it("takes each key from the closest context, an inner entry replacing an outer one whole", () => {
    expect(
      resolvePropertyTypes([
        { status: { type: "select", options: ["a"] }, due: { type: "date" } },
        { status: { type: "text" } },
      ]),
    ).toEqual({ status: { type: "text" }, due: { type: "date" } });
  });
});

describe("propertyFields and typedFields", () => {
  it("gives types as fields in key order, labeled by their keys", () => {
    expect(propertyFields({ status: { type: "text" }, due: { type: "date" } })).toEqual([
      { id: "due", label: "due", type: "date" },
      { id: "status", label: "status", type: "text" },
    ]);
  });

  it("types a Class's fields by the context, text where none is, keeping labels and attributes", () => {
    expect(
      typedFields(
        [
          { id: "due", type: "text", label: "Due", unknownAttributes: [["data-type", "text"]] },
          { id: "mood", type: "text", label: "Mood" },
          { id: "file.size", type: "integer", label: "Size" },
        ],
        { due: { type: "date" }, "file.size": { type: "text" } },
      ),
    ).toEqual([
      { id: "due", type: "date", label: "Due", unknownAttributes: [["data-type", "text"]] },
      { id: "mood", type: "text", label: "Mood" },
      { id: "file.size", type: "text", label: "Size" },
    ]);
  });
});

describe("withPropertyType", () => {
  it("sets one key's entry, keeping every other key in the file and the map", () => {
    const file = { sort: { by: "name" }, types: { due: { type: "date" } } };
    expect(withPropertyType(file, "status", { type: "select", options: ["a", "b"] })).toEqual({
      sort: { by: "name" },
      types: { due: { type: "date" }, status: { type: "select", options: ["a", "b"] } },
    });
  });

  it("keeps the keys an entry holds that this build doesn't read while its type stays, and drops them with a new one", () => {
    const file = { types: { status: { type: "select", options: ["a"], hint: "x" } } };
    expect(withPropertyType(file, "status", { type: "select", options: ["b"] })).toEqual({
      types: { status: { type: "select", options: ["b"], hint: "x" } },
    });
    expect(withPropertyType(file, "status", { type: "text" })).toEqual({ types: { status: { type: "text" } } });
  });

  it("clears a key, and the types map with its last key", () => {
    const file = { sort: { by: "name" }, types: { due: { type: "date" }, status: { type: "text" } } };
    expect(withPropertyType(file, "status", undefined)).toEqual({
      sort: { by: "name" },
      types: { due: { type: "date" } },
    });
    expect(withPropertyType({ sort: { by: "name" }, types: { due: { type: "date" } } }, "due", undefined)).toEqual({
      sort: { by: "name" },
    });
  });
});

describe("describePropertyTypes", () => {
  it("gives an agent each key, its type, how a value is written and where it is typed", () => {
    expect(
      describePropertyTypes(
        { status: { type: "select", options: ["Cut"] }, rating: { type: "score", max: 3, reject: true } },
        { status: "films", rating: "" },
      ),
    ).toEqual([
      "- `rating`: Score (a whole number from 1 to 3, or -1 for rejected)",
      "- `status`: Select (one of: Cut), from `films`",
    ]);
  });
});
