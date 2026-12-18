import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { text } from "node:stream/consumers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isVisible, visiblePaths } from "../../src/server/agentSurface.ts";
import { contentFiles } from "../../src/server/contentFiles.ts";
import { defaultAppTarget } from "../../src/server/defaultApp.ts";
import { createDocumentIndex } from "../../src/server/documentIndex.ts";
import { grantPath } from "../../src/server/grants.ts";
import {
  formatWithinRoot,
  namedEntryPath,
  resolveHeldPath,
  resolveRootedPath,
  resolveWithinSpace,
} from "../../src/server/rootedFiles.ts";
import { currentRevision, readRootedFile, readSpaceFile, revisionOf } from "../../src/server/spaceFiles.ts";
import { walkSpace } from "../../src/server/spaceWalk.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";
import { giveSpaceLibraries } from "../support/libraries.ts";

// A different disk folder supplies one subtree. Nothing outside the reader
// should need its location to find entries or name a document.
const sources = vi.hoisted(() => new Map<string, string>());
vi.mock("../../src/server/contentFiles.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/contentFiles.ts")>();
  return { ...actual, contentFiles: actual.createContentFiles((file) => sources.get(file) ?? file) };
});

let space: string;
let library: string;
let folder: string;
let backing: string;

function put(name: string, content: string) {
  const file = path.join(backing, name);
  writeFileSync(file, content);
  sources.set(path.join(folder, name), file);
}

beforeEach(() => {
  sources.clear();
  space = tempDir();
  library = tempDir();
  folder = path.join(space, "Notes");
  backing = tempDir();
  giveSpaceLibraries(isolateConfig(), space, [{ id: "refs", label: "Refs", path: library, access: "read-only" }]);
  mkdirSync(folder);
  mkdirSync(path.join(library, "Notes"));
  writeFileSync(path.join(folder, "Plan.md"), "space");
  writeFileSync(path.join(library, "Notes/Plan.md"), "library");
  sources.set(folder, backing);
  put("Plan.md", "# Working");
});

describe("content backed by another folder", () => {
  it("retains literal spelling and containment for host-selected paths", () => {
    expect(resolveWithinSpace(space, "notes/plan.md")).toBe(path.join(space, "notes/plan.md"));
    expect(resolveWithinSpace(space, ".agents/skills")).toBe(path.join(space, ".agents/skills"));
    expect(() => resolveWithinSpace(space, "../Plan.md")).toThrow("Path escapes the space");
    expect(resolveHeldPath(space, "notes/plan.md", "read").filePath).toBe(path.join(folder, "Plan.md"));
  });

  it("resolves held and host paths from the same listing and keeps the registered root", async () => {
    put("New.md", "[Plan](Plan.md)");
    put("_Structure.json", "{}");
    const held = resolveHeldPath(space, "notes/new.md", "read");
    expect(held.rooted).toEqual({ root: "space", path: "Notes/New.md" });
    expect(resolveRootedPath(space, "Notes/NEW.md", "read")).toEqual(held);
    expect(formatWithinRoot(held, held.filePath)).toBe("Notes/New.md");
    expect(grantPath(space, held.filePath)).toBe("Notes/New.md");
    expect(namedEntryPath(folder, "_structure.json")).toBe(path.join(folder, "_Structure.json"));
    expect((await walkSpace(folder, "fail")).files.sort()).toEqual(["New.md", "Plan.md", "_Structure.json"]);
    const index = createDocumentIndex();
    expect(index.noteHead(path.join(folder, "Plan.md")).title).toBe("Working");
    const links = await index.backlinks("Notes/Plan.md", [{ dir: space, root: "space" }]);
    expect(links.map((link) => link.path)).toEqual(["Notes/New.md"]);
  });

  it("uses the selected bytes for model reads, revisions and ranges without shadowing a library", async () => {
    const file = path.join(folder, "Plan.md");
    expect(await readRootedFile(space, "Notes/Plan.md")).toBe("# Working");
    expect(await readRootedFile(space, "lib:refs/Notes/Plan.md")).toBe("library");
    expect(await currentRevision(file)).toBe(revisionOf("# Working"));
    expect(await text(contentFiles.stream(file, { start: 2, end: 5 }))).toBe("Work");
    expect(contentFiles.readHeadSync(file, 32).toString()).toBe("# Working");
    put("Plan.md", "---\nvisibility: private\n---\n# Working");
    await expect(readSpaceFile(space, "Notes/Plan.md")).rejects.toThrow(/private/);
    sources.clear();
    expect(await readRootedFile(space, "Notes/Plan.md")).toBe("space");
    expect(await currentRevision(file)).toBe(revisionOf("space"));
  });

  it("copies the selected bytes to the requested destination without replacing it", async () => {
    const file = path.join(folder, "Plan.md");
    const destination = path.join(space, "Copy.md");
    await contentFiles.copyTo(file, destination);
    expect(readFileSync(destination, "utf8")).toBe("# Working");
    await expect(contentFiles.copyTo(file, destination)).rejects.toMatchObject({ code: "EEXIST" });
  });

  it("checks privacy in the selected file when the registered root has another spelling", async () => {
    const alias = path.join(tempDir(), "alias");
    symlinkSync(space, alias, "junction");
    put("Plan.md", "---\nvisibility: private\n---\nprivate");
    sources.clear();
    sources.set(path.join(alias, "Notes"), backing);
    sources.set(path.join(alias, "Notes/Plan.md"), path.join(backing, "Plan.md"));
    expect(await visiblePaths(alias)).not.toContain("Notes/Plan.md");
    expect(await isVisible(alias, "Notes/Plan.md")).toBe(false);
  });

  it("never hands the system a different file from the one checked for opening", async () => {
    const target = await defaultAppTarget(space, "Notes/Plan.md", { trusted: true, platform: "linux" });
    expect(target).toHaveProperty("refusal");
    sources.clear();
    expect(await defaultAppTarget(space, "Notes/Plan.md", { trusted: true, platform: "linux" })).toHaveProperty(
      "file",
      path.join(folder, "Plan.md"),
    );
  });

  it("retains the link and hidden-entry refusals for both listing and lookup", async () => {
    put(".hidden.md", "hidden");
    symlinkSync(path.join(library, "Notes/Plan.md"), path.join(backing, "alias.md"));
    sources.set(path.join(folder, "alias.md"), path.join(backing, "alias.md"));
    expect((await walkSpace(folder, "fail")).files).toEqual(["Plan.md"]);
    expect(() => resolveHeldPath(space, "notes/alias.md", "read")).toThrow(/symbolic link/);
    await expect(readRootedFile(space, "Notes/.hidden.md")).rejects.toMatchObject({ code: "ENOENT" });
  });
});
