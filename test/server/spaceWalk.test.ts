import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { walkSpace } from "../../src/server/spaceWalk.ts";
import { tempDir } from "../support/isolation.ts";
import { canLockFolders, lockedFolder } from "../support/lockedFolder.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, readdir: vi.fn(actual.readdir) };
});

let root: string;

beforeEach(() => {
  root = tempDir("pragma-space-walk-");
  mkdirSync(path.join(root, "notes", "drafts"), { recursive: true });
  writeFileSync(path.join(root, "notes", "a.md"), "");
  writeFileSync(path.join(root, "notes", "drafts", "b.md"), "");
  writeFileSync(path.join(root, "top.fountain"), "");
  mkdirSync(path.join(root, ".git"));
  writeFileSync(path.join(root, ".git", "config"), "");
  writeFileSync(path.join(root, ".hidden.md"), "");
  symlinkSync(path.join(root, "notes"), path.join(root, "linked"));
});

describe("walkSpace", () => {
  it("lists every file and folder under a folder, relative with /, passing over dot entries and links", async () => {
    const { files, folders } = await walkSpace(root, "fail");
    expect(files.sort()).toEqual(["notes/a.md", "notes/drafts/b.md", "top.fountain"]);
    expect(folders.sort()).toEqual(["notes", "notes/drafts"]);
  });

  // A write may take a folder away between its parent's listing and its own.
  it("passes over a folder gone by the time it is listed, as no part of the space", async () => {
    const actual = vi.mocked(readdir).getMockImplementation();
    vi.mocked(readdir).mockImplementation(((dir: string, options: never) => {
      if (String(dir).endsWith("drafts")) {
        return Promise.reject(Object.assign(new Error("ENOENT: gone"), { code: "ENOENT" }));
      }
      return actual?.(dir, options);
    }) as typeof readdir);
    try {
      const { files, folders } = await walkSpace(root, "fail");
      expect(files.sort()).toEqual(["notes/a.md", "top.fountain"]);
      expect(folders.sort()).toEqual(["notes"]);
    } finally {
      vi.mocked(readdir).mockImplementation(actual as typeof readdir);
    }
  });

  it.skipIf(!canLockFolders)("finds nothing in a folder it can't list, or fails, as asked", async () => {
    await lockedFolder(path.join(root, "notes", "drafts"), async () => {
      const { files, folders } = await walkSpace(root, "skip");
      expect(files.sort()).toEqual(["notes/a.md", "top.fountain"]);
      expect(folders.sort()).toEqual(["notes", "notes/drafts"]);
      await expect(walkSpace(root, "fail")).rejects.toThrow(/EACCES/);
    });
  });
});
