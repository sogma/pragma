import { lstatSync, mkdirSync, type PathLike, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { contentFiles } from "../../src/server/contentFiles.ts";
import {
  findNameCollision,
  foldersToMake,
  moveFromTrash,
  readRasterImage,
  readRasterImageWithin,
  readSpaceFile,
  withFileLock,
} from "../../src/server/spaceFiles.ts";
import { avif } from "../support/avif.ts";
import { tempDir } from "../support/isolation.ts";
import { canLockFolders, lockedFolder } from "../support/lockedFolder.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

let space: string;

beforeEach(() => {
  space = tempDir("pragma-space-files-");
});

describe("a name another entry holds", () => {
  it("is free to the entry being renamed, in another case too", () => {
    writeFileSync(path.join(space, "Beta.md"), "");
    expect(findNameCollision(space, "beta.md")).toBe("Beta.md");
    expect(findNameCollision(space, "beta.md", path.join(space, "Beta.md"))).toBeUndefined();
  });

  // Two Windows file numbers can round to one JavaScript number, and taking
  // them for one file would let the rename replace the other.
  it("is taken by a different file whose number reads the same", () => {
    for (const name of ["Beta.md", "note.md"]) writeFileSync(path.join(space, name), name);
    const stats = lstatSync(space);
    const numbers = vi.spyOn(contentFiles, "lstatSync").mockReturnValue(stats);
    try {
      expect(findNameCollision(space, "Note.md", path.join(space, "Beta.md"))).toBe("note.md");
    } finally {
      numbers.mockRestore();
    }
  });
});

describe("the folders a new entry needs", () => {
  it("are those missing on the way, outermost first", () => {
    mkdirSync(path.join(space, "notes"));
    const at = (name: string) => path.join(space, name);
    expect(foldersToMake(space, space)).toEqual({ make: [] });
    expect(foldersToMake(space, at("notes"))).toEqual({ make: [] });
    expect(foldersToMake(space, at("notes/a/b"))).toEqual({ make: [at("notes/a"), at("notes/a/b")] });
  });

  // A disk that ignores case finds `Notes` by `notes`. Stood in for by a
  // folder the disk names another way.
  it("are none where the disk ignores case and spells one another way", () => {
    mkdirSync(path.join(space, "notes/deep"), { recursive: true });
    const realpath = realpathSync.native;
    const disk = vi
      .spyOn(realpathSync, "native")
      .mockImplementation(((target: PathLike) =>
        realpath(String(target)).replace("notes", "Notes")) as typeof realpathSync.native);
    try {
      for (const dir of ["notes", "notes/deep", "notes/deep/new"]) {
        expect(foldersToMake(space, path.join(space, dir))).toEqual({ blocked: path.join(space, "Notes") });
      }
    } finally {
      disk.mockRestore();
    }
  });
});

it("reserves the whole batch behind earlier saves and ahead of later saves, even across a failure", async () => {
  const order: string[] = [];
  const held = Promise.withResolvers<void>();
  const first = withFileLock("a", async () => {
    await held.promise;
    order.push("first");
  });
  const batch = withFileLock(["b", "a"], async () => {
    order.push("batch");
    throw new Error("refused");
  });
  const last = withFileLock("b", async () => order.push("last"));
  await withFileLock("c", async () => order.push("unrelated"));
  held.resolve();
  await Promise.all([first, expect(batch).rejects.toThrow("refused"), last]);
  expect(order).toEqual(["unrelated", "first", "batch", "last"]);
});

describe("readSpaceFile", () => {
  it("never reads a LUT as text, whatever the case of its extension", async () => {
    writeFileSync(path.join(space, "Print.CUBE"), "LUT_3D_SIZE 2\n");
    await expect(readSpaceFile(space, "Print.CUBE")).rejects.toThrow(
      "This is a LUT file. Its contents can't be read as text.",
    );
  });
});

describe("readRasterImageWithin", () => {
  it("skips the read at either byte limit and accepts an exact fit", async () => {
    const file = path.join(space, "card.png");
    writeFileSync(file, "12345");
    vi.mocked(readFile).mockClear();
    expect(await readRasterImageWithin(space, "card.png", 4, 3)).toBe("oversized");
    expect(await readRasterImageWithin(space, "card.png", 5, 4)).toBe("full");
    expect(readFile).not.toHaveBeenCalledWith(file);
    expect(await readRasterImageWithin(space, "card.png", 5, 5)).toEqual({
      mediaType: "image/png",
      data: Buffer.from("12345"),
    });
    expect(readFile).toHaveBeenCalledWith(file);
  });

  it("checks the bytes again if the image grows after the size check", async () => {
    writeFileSync(path.join(space, "card.png"), "12");
    vi.mocked(readFile).mockResolvedValueOnce(Buffer.from("12345"));
    expect(await readRasterImageWithin(space, "card.png", 5, 4)).toBe("full");
  });

  it("counts an AVIF by its converted WebP size", async () => {
    const source = await avif();
    writeFileSync(path.join(space, "frame.avif"), source);
    const converted = await readRasterImage(space, "frame.avif");
    const size = converted.data.byteLength;
    expect(size).toBeLessThan(source.byteLength);
    expect(await readRasterImageWithin(space, "frame.avif", size, size)).toEqual(converted);
    expect(await readRasterImageWithin(space, "frame.avif", size - 1, size)).toBe("oversized");
  });

  it("withholds hidden images before revealing whether they fit", async () => {
    writeFileSync(path.join(space, ".hidden.png"), "12345");
    await expect(readRasterImageWithin(space, ".hidden.png", 1, 1)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("moveFromTrash", () => {
  // Every note is listed before any loses its publish state, so a folder it
  // can't read stops the restore with every note as it was.
  it.skipIf(!canLockFolders)("refuses a folder it can't read in full, before touching a note", async () => {
    const published = "---\nid: doc-1\npushed: 2026-10-01T09:00:00.000Z\n---\nBody\n";
    const site = path.join(space, ".trash", "site");
    mkdirSync(path.join(site, "locked"), { recursive: true });
    writeFileSync(path.join(site, "page.md"), published);
    await lockedFolder(path.join(site, "locked"), async () => {
      await expect(moveFromTrash(space, "site", space)).rejects.toThrow(/EACCES/);
    });
    expect(readFileSync(path.join(site, "page.md"), "utf8")).toBe(published);
  });
});
