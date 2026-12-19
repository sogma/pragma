import { mkdirSync, type PathLike, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { text } from "node:stream/consumers";
import { describe, expect, it, vi } from "vitest";
import { contentFiles } from "../../src/server/contentFiles.ts";
import { documentIndex } from "../../src/server/documentIndex.ts";
import { withHeaderReader } from "../../src/server/headerReader.ts";
import { resolveHeldPath, resolveRootedPath } from "../../src/server/rootedFiles.ts";
import { walkSpace } from "../../src/server/spaceWalk.ts";
import {
  contentViewVersion,
  createContentView,
  currentContentView,
  withContentView,
  withoutContentView,
} from "../../src/server/workArea/contentView.ts";
import { tempDir } from "../support/isolation.ts";

function fixture() {
  const root = tempDir();
  const kept = path.join(root, "Cast.md");
  const backing = path.join(tempDir(), "version");
  writeFileSync(kept, "kept");
  writeFileSync(backing, "working");
  return { root, kept, backing };
}

describe("editor content views", () => {
  it("merges names and typed entries, including implicit and empty directories and deleted subtrees", async () => {
    const { root, backing } = fixture();
    mkdirSync(path.join(root, "Old"));
    writeFileSync(path.join(root, "Old", "Scene.md"), "old");
    writeFileSync(path.join(root, ".secret"), "host");
    const changes = new Map([
      ["Draft/Notes/Scene.md", backing],
      ["Draft/Empty", "directory"],
      ["Old", null],
      ["Gone/NotHere.md", null],
      [".secret", backing],
      [".trash/Other.md", backing],
    ]);
    const view = createContentView(root, changes);
    changes.clear();
    await withContentView(view, async () => {
      expect((await contentFiles.names(root)).sort()).toEqual([".secret", "Cast.md", "Draft"]);
      expect(contentFiles.namesSync(root).sort()).toEqual([".secret", "Cast.md", "Draft"]);
      expect(contentFiles.readTextSync(path.join(root, ".secret"))).toBe("host");
      const draft = path.join(root, "Draft");
      expect(contentFiles.statSync(draft).isDirectory()).toBe(true);
      expect((await contentFiles.lstat(draft)).isDirectory()).toBe(true);
      expect(contentFiles.listSync(draft).every((entry) => entry.parentPath === draft && entry.isDirectory())).toBe(
        true,
      );
      expect(await contentFiles.list(path.join(draft, "Empty"))).toEqual([]);
      const walked = await walkSpace(root, "fail");
      expect(walked.files.sort()).toEqual(["Cast.md", "Draft/Notes/Scene.md"]);
      expect(walked.folders.sort()).toEqual(["Draft", "Draft/Empty", "Draft/Notes"]);
      const removed = path.join(root, "Old", "Scene.md");
      expect(contentFiles.exists(removed)).toBe(false);
      expect(contentFiles.lstatSync(removed, { throwIfNoEntry: false })).toBeUndefined();
      expect(contentFiles.statSync(removed, { throwIfNoEntry: false })).toBeUndefined();
      await expect(contentFiles.list(path.dirname(removed))).rejects.toMatchObject({ code: "ENOENT" });
      await expect(contentFiles.readText(removed)).rejects.toMatchObject({ code: "ENOENT" });
      const held = resolveHeldPath(root, "draft/notes/scene.md", "read");
      expect(held.filePath).toBe(path.join(draft, "Notes", "Scene.md"));
      expect(await contentFiles.readText(held.filePath)).toBe("working");
    });
  });

  it("uses one immutable file for every read while retaining the logical name", async () => {
    const { root, kept, backing } = fixture();
    const view = createContentView(root, new Map([["Cast.md", backing]]));
    await withContentView(view, async () => {
      expect(contentFiles.isDirect(kept)).toBe(false);
      expect(contentFiles.spelling(kept)).toBe(realpathSync.native(kept));
      for (const stats of [contentFiles.statSync(kept), contentFiles.lstatSync(kept), await contentFiles.stat(kept)]) {
        expect(stats.size).toBe(7);
        expect(contentViewVersion(stats)).toBe("version");
      }
      expect(contentFiles.readTextSync(kept)).toBe("working");
      expect(await contentFiles.readBytes(kept)).toEqual(Buffer.from("working"));
      expect(contentFiles.readHeadSync(kept, 3).toString()).toBe("wor");
      expect(await withHeaderReader(kept, async (read) => (await read(4, 3)).toString())).toBe("ing");
      const stream = contentFiles.stream(kept, { start: 1, end: 3 });
      expect(stream.path).not.toBe(backing);
      expect(await text(stream)).toBe("ork");
    });
    expect(contentFiles.isDirect(kept)).toBe(true);
    expect(readFileSync(kept, "utf8")).toBe("kept");
  });

  it("isolates concurrent scans, nested kept reads and other registered roots", async () => {
    const { root, kept, backing } = fixture();
    const other = fixture();
    const first = createContentView(root, new Map([["Cast.md", backing]]));
    const second = createContentView(root, new Map([["Cast.md", null]]));
    const ordinary = documentIndex();
    const entries = () => documentIndex().notes({ root: "space", dir: root });
    const [a, b, c] = await Promise.all([
      withContentView(first, async () => {
        const index = documentIndex();
        expect(index).not.toBe(ordinary);
        expect(await withoutContentView(() => contentFiles.readText(kept))).toBe("kept");
        expect(await contentFiles.readText(other.kept)).toBe("kept");
        expect(await contentFiles.readText(kept)).toBe("working");
        expect(documentIndex()).toBe(index);
        return entries();
      }),
      withContentView(second, entries),
      entries(),
    ]);
    expect([a, b, c]).toEqual([["Cast.md"], [], ["Cast.md"]]);
    expect(currentContentView()).toBeUndefined();
    expect(documentIndex()).toBe(ordinary);
  });

  it("resolves disk aliases to the pending path used for revision and execution checks", () => {
    const { root, backing } = fixture();
    const name = "Budget.flow.html";
    const short = "BUDGET~1.HTM";
    const file = path.join(root, name);
    const alias = path.join(root, short);
    writeFileSync(file, "kept");
    writeFileSync(alias, "kept");
    const realpath = realpathSync.native;
    const disk = vi
      .spyOn(realpathSync, "native")
      .mockImplementation(((target: PathLike) =>
        realpath(String(target) === alias ? file : target)) as typeof realpathSync.native);
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    try {
      expect(resolveRootedPath(root, short, "read").filePath).toBe(alias);
      withContentView(createContentView(root, new Map([[name, backing]])), () => {
        const read = resolveRootedPath(root, short, "read");
        expect(read.rooted.path).toBe(name);
        expect(read.filePath).toBe(file);
        expect(contentFiles.readTextSync(read.filePath)).toBe("working");
        expect(resolveRootedPath(root, short, "write").filePath).toBe(alias);
      });
      withContentView(createContentView(root, new Map([[name, null]])), () => {
        expect(resolveRootedPath(root, short, "read").rooted.path).toBe(name);
      });
    } finally {
      vi.unstubAllGlobals();
      disk.mockRestore();
    }
  });

  it("resolves case-only renames using the merged spelling", () => {
    const { root, kept, backing } = fixture();
    const view = createContentView(
      root,
      new Map([
        ["Cast.md", null],
        ["cast.md", backing],
      ]),
    );
    withContentView(view, () => {
      expect(contentFiles.namesSync(root)).toEqual(["cast.md"]);
      expect(contentFiles.exists(kept)).toBe(false);
      expect(resolveRootedPath(root, "Cast.md", "read").rooted.path).toBe("cast.md");
      expect(resolveHeldPath(root, "CAST.MD", "read").rooted.path).toBe("cast.md");
    });
  });

  it("projects file and folder replacements through the registered root's spelling", async () => {
    const { root, backing } = fixture();
    const alias = path.join(tempDir(), "alias");
    symlinkSync(root, alias, "junction");
    mkdirSync(path.join(root, "Old"));
    writeFileSync(path.join(root, "Old", "Child.md"), "old");
    const entries = new Map([
      ["Cast.md", "directory"],
      ["Cast.md/Sub/Scene.md", backing],
      ["Old", backing],
    ]);
    await withContentView(createContentView(alias, entries), async () => {
      const scene = path.join(alias, "Cast.md", "Sub", "Scene.md");
      expect(contentFiles.spelling(scene)).toBe(path.join(realpathSync.native(root), "Cast.md", "Sub", "Scene.md"));
      expect(contentFiles.readTextSync(scene)).toBe("working");
      expect((await walkSpace(alias, "fail")).files.sort()).toEqual(["Cast.md/Sub/Scene.md", "Old"]);
      expect(contentFiles.statSync(path.join(alias, "Old")).isFile()).toBe(true);
      await expect(contentFiles.list(path.join(alias, "Old"))).rejects.toMatchObject({ code: "ENOTDIR" });
      await expect(contentFiles.readText(path.join(alias, "Old", "Child.md"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
  });

  it("refuses links at or above pending entries even when substituted after the view was made", async () => {
    const { root, backing } = fixture();
    const view = createContentView(
      root,
      new Map([
        ["Alias/Scene.md", backing],
        ["Linked.md", backing],
      ]),
    );
    symlinkSync(tempDir(), path.join(root, "Alias"), "junction");
    symlinkSync(backing, path.join(root, "Linked.md"));
    await withContentView(view, async () => {
      expect(contentFiles.lstatSync(path.join(root, "Alias")).isSymbolicLink()).toBe(true);
      expect((await walkSpace(root, "fail")).files).toEqual(["Cast.md"]);
      for (const file of ["Alias/Scene.md", "Linked.md"]) {
        expect(() => resolveRootedPath(root, file, "read")).toThrow(/symbolic link/);
        await expect(contentFiles.readBytes(path.join(root, file))).rejects.toMatchObject({ code: "ELOOP" });
      }
    });
  });

  it("reports a broken version against its logical address without falling back to kept bytes", async () => {
    const { root, kept, backing } = fixture();
    const view = createContentView(root, new Map([["Cast.md", `${backing}-missing`]]));
    await withContentView(view, async () => {
      const problem = expect.objectContaining({
        code: "EIO",
        path: kept,
        message: expect.not.stringContaining(backing),
      });
      await expect(contentFiles.readText(kept)).rejects.toEqual(problem);
      await expect(contentFiles.stat(kept)).rejects.toEqual(problem);
      await expect(contentFiles.open(kept)).rejects.toEqual(problem);
    });
  });
});
