import { describe, expect, it } from "vitest";
import {
  createGlossaryIndex,
  findNames,
  type NameResolver,
  resolveGlossaryName,
} from "../../src/protocol/glossaryNames.ts";

// The part of docs/protocol.md's World names every text shares: the
// documents under a folder, by name, and the names running text holds.
const SPACE = [
  "story/world/characters/Lina.md",
  "story/world/characters/Lina.png",
  "story/world/The Thing.md",
  "story/world/Thing.md",
  "story/world/places/Vostok Station.table.html",
  "story/world/a/Twin.md",
  "story/world/b/Twin.md",
  "story/world/grade.cube",
  "story/scenes/Lina.md",
  "Root.md",
];

const resolverIn = (folder: string): NameResolver => {
  const index = createGlossaryIndex(SPACE, folder);
  return (name) => resolveGlossaryName(index, name);
};

const spelled = (text: string, resolve: NameResolver, scan?: Parameters<typeof findNames>[2]) =>
  findNames(text, resolve, scan).map((name) => [text.slice(name.from, name.to), name.path]);

describe("the documents under a folder", () => {
  it("finds a document by name in any case and subfolder, with media and LUTs left out", () => {
    const resolve = resolverIn("story/world");
    expect(resolve("LINA")).toBe("story/world/characters/Lina.md");
    expect(resolve("vostok  station")).toBe("story/world/places/Vostok Station.table.html");
    expect(resolve("grade")).toBeUndefined();
  });

  it("matches neither of two documents sharing a name, and nothing outside the folder", () => {
    const resolve = resolverIn("story/world");
    expect(resolve("Twin")).toBeUndefined();
    expect(resolve("Root")).toBeUndefined();
  });

  it("takes the whole root for an empty folder", () => {
    expect(resolverIn("")("Root")).toBe("Root.md");
    expect(resolverIn("")("Lina")).toBeUndefined();
  });
});

describe("names in running text", () => {
  const resolve = resolverIn("story/world");

  it("reads runs of capitalised words, the longest that resolves first", () => {
    expect(spelled("THE THING emerges as Lina's hand shakes.", resolve)).toEqual([
      ["THE THING", "story/world/The Thing.md"],
      ["Lina", "story/world/characters/Lina.md"],
    ]);
    expect(spelled("the thing and lina", resolve)).toEqual([]);
  });

  it("reads nothing inside a skipped span, and a skipped span breaks a run", () => {
    // "Vostok [[ ]] Station" is no run of "Vostok Station", and "[[Lina]]" is skipped whole.
    const text = "Vostok [[ ]] Station, and [[Lina]]";
    expect(spelled(text, resolve)).toEqual([["Lina", "story/world/characters/Lina.md"]]);
    expect(
      spelled(text, resolve, {
        skip: [
          { from: 7, to: 12 },
          { from: 26, to: 34 },
        ],
      }),
    ).toEqual([]);
  });

  it("reads every word in any case within a span when asked", () => {
    const text = "INT. vostok station - DAY";
    expect(spelled(text, resolve, { from: 5, to: 19, anyCase: true })).toEqual([
      ["vostok station", "story/world/places/Vostok Station.table.html"],
    ]);
  });
});
