import { describe, expect, it } from "vitest";
import { folderChoices, holdsGrant, readFolderOfKey } from "../../src/protocol/folderGrants.ts";

describe("a folder grant", () => {
  const held = new Set(["readFolder:space:world/cast", "readFolder:lib:film"]);

  it("allows a read of any file under it, and a canvas's layers from there", () => {
    for (const key of [
      "readFile:space:world/cast/a.png",
      "readFile:space:world/cast/Rory/deep/a #1.png",
      "readFile:space:world/cast",
      "readLayers:space:world/cast/Rory",
      "readFile:lib:film/a.png",
      "readLayers:lib:film",
    ]) {
      expect(holdsGrant(held, key), key).toBe(true);
    }
  });

  it("allows nothing beside or above it, hidden under it, spelled another way, or of another kind", () => {
    for (const key of [
      "readFile:space:world/castle/a.png",
      "readFile:space:world/a.png",
      "readFile:space:World/cast/a.png",
      "readFile:space:world/cast/.private/a.png",
      "readFile:space:world/cast/../a.png",
      "readFile:world/cast/a.png",
      "readFile:lib:films/a.png",
      "readLayers:space:world",
      "readLayers:space:",
      "writeDocument:space:world/cast/a.md",
      "generateImage:lib:film/out",
      "sendContext:space:world/cast",
      "readClass:space:world/cast/all.class.html",
      "readDocuments:space:world/cast",
      "generateText",
    ]) {
      expect(holdsGrant(held, key), key).toBe(false);
    }
  });

  it("names a folder of the space or a library, a library's root included, never the whole space or a hidden one", () => {
    expect(readFolderOfKey("readFolder:space:world")).toEqual({ type: "readFolder", path: "space:world" });
    expect(readFolderOfKey("readFolder:lib:film")).toEqual({ type: "readFolder", path: "lib:film" });
    for (const key of ["readFolder:space:", "readFolder:space:.git", "readFolder:world", "readFile:space:world"]) {
      expect(readFolderOfKey(key), key).toBeUndefined();
    }
  });
});

describe("the folders offered for files", () => {
  it("are those holding every file, closest first, each one a grant could name", () => {
    const one = folderChoices(["lib:film/PREPRO/CAST/a.png"]);
    expect(one).toEqual(["lib:film/PREPRO/CAST", "lib:film/PREPRO", "lib:film"]);
    expect(folderChoices(["lib:film/PREPRO/CAST/a.png", "lib:film/PREPRO/COATS/b.png"])).toEqual([
      "lib:film/PREPRO",
      "lib:film",
    ]);
    expect(folderChoices(["space:notes/deep/a.md"])).toEqual(["space:notes/deep", "space:notes"]);
    for (const folder of one) expect(readFolderOfKey(`readFolder:${folder}`)).toBeDefined();
  });

  it("are none for a file at the space's top, a hidden one, files in different roots or folders, or no address", () => {
    expect(folderChoices(["space:a.md"])).toEqual([]);
    expect(folderChoices(["space:notes/.x/a.md"])).toEqual([]);
    expect(folderChoices(["space:notes/a.md", "space:tools/b.md"])).toEqual([]);
    expect(folderChoices(["lib:film/a.png", "lib:other/a.png"])).toEqual([]);
    expect(folderChoices(["notes/a.md"])).toEqual([]);
    expect(folderChoices([])).toEqual([]);
  });
});
