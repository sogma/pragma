import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { placeTypes, propertyValuesInUse, setPropertyType } from "../../src/server/propertyTypes.ts";
import { tempDir } from "../support/isolation.ts";

async function write(root: string, relative: string, content: string): Promise<void> {
  const absolute = path.join(root, ...relative.split("/"));
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
}

const types = (entries: Record<string, unknown>) => JSON.stringify({ types: entries });
const opensScope = "---\npragma:\n---\n";

// A space typing `status` at its root, and a films context typing it again
// with options of its own beside a `rating` only it types.
async function space(): Promise<string> {
  const root = tempDir("pragma-property-types-");
  await write(root, "_properties.json", types({ status: { type: "text" }, due: { type: "date" } }));
  await write(root, "films/AGENTS.md", opensScope);
  await write(
    root,
    "films/_properties.json",
    types({ status: { type: "select", options: ["Cut"] }, rating: { type: "score" } }),
  );
  // A folder opening no scope types nothing.
  await write(root, "films/loose/_properties.json", types({ mood: { type: "text" } }));
  return root;
}

describe("placeTypes", () => {
  it("drops an outer type's options when a closer context replaces it", async () => {
    const root = await space();
    await write(root, "films/loose/AGENTS.md", opensScope);
    await write(root, "films/loose/_properties.json", types({ status: { type: "text" } }));
    expect(placeTypes(root, "films/loose/a.md").types).toEqual({
      status: { type: "text" },
      due: { type: "date" },
      rating: { type: "score" },
    });
  });

  it("gives each key its closest context's type, the folder typing it, and the closest context", async () => {
    const root = await space();
    expect(placeTypes(root, "films/loose/a.md")).toEqual({
      types: { status: { type: "select", options: ["Cut"] }, due: { type: "date" }, rating: { type: "score" } },
      typedIn: { status: "films", due: "", rating: "films" },
      context: "films",
    });
    expect(placeTypes(root, "notes/a.md")).toEqual({
      types: { status: { type: "text" }, due: { type: "date" } },
      typedIn: { status: "", due: "" },
      context: "",
    });
  });
});

describe("setPropertyType", () => {
  it("writes one key into a context's _properties.json, keeping its folder order", async () => {
    const root = await space();
    await write(
      root,
      "films/_properties.json",
      JSON.stringify({ sort: { by: "name" }, types: { rating: { type: "score" } } }),
    );
    setPropertyType(root, "films", "status", { type: "select", options: ["Cut", "Final"] });
    expect(JSON.parse(await readFile(path.join(root, "films", "_properties.json"), "utf8"))).toEqual({
      sort: { by: "name" },
      types: { rating: { type: "score" }, status: { type: "select", options: ["Cut", "Final"] } },
    });
    setPropertyType(root, "films", "rating", undefined);
    expect(placeTypes(root, "films/a.md").typedIn).toEqual({ status: "films", due: "" });
  });
});

describe("propertyValuesInUse", () => {
  it("counts the values the notes the same entry types give a key, the most used first", async () => {
    const root = await space();
    await write(root, "films/a.md", "---\nstatus: Cut\n---\n");
    await write(root, "films/b.md", "---\nstatus: Final\n---\n");
    await write(root, "films/loose/c.md", "---\nstatus: Final\n---\n");
    // The root's `status` is another entry, whose values aren't these.
    await write(root, "notes/d.md", "---\nstatus: Idea\n---\n");
    expect(await propertyValuesInUse(root, "films/a.md", "status")).toEqual([{ value: "Final", count: 2 }]);
    expect(await propertyValuesInUse(root, "notes/e.md", "status")).toEqual([{ value: "Idea", count: 1 }]);
  });

  it("counts a list's items once a note, and an untyped key across its context", async () => {
    const root = await space();
    await write(root, "films/a.md", "---\ncast: [Ana, Bo, Ana]\n---\n");
    await write(root, "films/b.md", "---\ncast: Ana\n---\n");
    await write(root, "c.md", "---\ncast: Cy\n---\n");
    expect(await propertyValuesInUse(root, "films/new.md", "cast")).toEqual([
      { value: "Ana", count: 2 },
      { value: "Bo", count: 1 },
    ]);
  });
});
