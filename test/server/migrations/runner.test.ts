import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadGlobalConfig, saveGlobalConfig } from "../../../src/config/loadConfig.ts";
import { contentFiles } from "../../../src/server/contentFiles.ts";
import { historyVersion, historyVersions, writeDocument } from "../../../src/server/history.ts";
import { migrationStore } from "../../../src/server/migrationStore.ts";
import { type FileMigration, runMigrations } from "../../../src/server/migrations/runner.ts";
import { isolateConfig, tempDir, tempSpace } from "../../support/isolation.ts";

function step(id: string, from: string, to: string): FileMigration {
  return {
    id,
    matches: (name) => name.endsWith(".md"),
    migrate(text) {
      if (text === "broken") return { kind: "unsupported", reason: "Missing title" };
      if (text === from) return { kind: "updated", content: to };
      return { kind: "unchanged" };
    },
  };
}

const first = step("start", "old", "middle");
const second = step("finish", "middle", "new");
let root: string;
const write = (name: string, text: string) => writeFileSync(path.join(root, name), text);
const read = (name: string) => readFileSync(path.join(root, name), "utf8");

beforeEach(() => {
  isolateConfig();
  root = tempSpace();
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("lists once, applies pending migrations in registration order and skips the next walk", async () => {
  write("a.md", "old");
  write("b.md", "new");
  write("c.txt", "old");
  const list = vi.spyOn(contentFiles, "list");
  const open = () => runMigrations(root, [first, second]);
  expect(await open()).toMatchObject([
    { id: "start", converted: ["a.md"] },
    { id: "finish", converted: ["a.md"] },
  ]);
  expect(read("a.md")).toBe("new");
  expect(read("c.txt")).toBe("old");
  expect(await historyVersions(root, "b.md")).toEqual([]);
  expect(list).toHaveBeenCalledOnce();
  list.mockClear();
  write("a.md", "old");
  expect(await open()).toEqual([]);
  expect(list).not.toHaveBeenCalled();
  expect(read("a.md")).toBe("old");
});

it("skips an empty registry and records a complete pass even in an empty space", async () => {
  const list = vi.spyOn(contentFiles, "list");
  expect(await runMigrations(root, [])).toEqual([]);
  expect(list).not.toHaveBeenCalled();
  expect(await runMigrations(root, [first])).toEqual([]);
  expect(await runMigrations(root, [first])).toEqual([]);
  expect(list).toHaveBeenCalledOnce();
});

it("leaves hidden files and documents reached through links alone", async () => {
  write(".hidden.md", "old");
  const outside = tempDir();
  writeFileSync(path.join(outside, "a.md"), "old");
  symlinkSync(outside, path.join(root, "linked"), "junction");
  expect(await runMigrations(root, [first])).toEqual([]);
  expect(read(".hidden.md")).toBe("old");
  expect(read("linked/a.md")).toBe("old");
});

it("finishes a partial migration before running later steps", async () => {
  write("a.md", "broken");
  write("b.md", "old");
  const open = () => runMigrations(root, [first, second]);
  expect(await open()).toMatchObject([
    { id: "start", converted: ["b.md"], left: [{ path: "a.md", reason: "Missing title" }] },
  ]);
  expect(read("a.md")).toBe("broken");
  expect(read("b.md")).toBe("middle");
  write("a.md", "old");
  expect(await open()).toMatchObject([
    { id: "start", converted: ["a.md"] },
    { id: "finish", converted: ["a.md", "b.md"] },
  ]);
  expect(await open()).toEqual([]);
});

it("retries after an unreadable folder", async () => {
  write("a.md", "old");
  vi.spyOn(contentFiles, "list").mockRejectedValueOnce(new Error("unreadable folder"));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await runMigrations(root, [first])).toEqual([]);
  expect(warn).toHaveBeenCalledOnce();
  expect(await runMigrations(root, [first])).toMatchObject([{ converted: ["a.md"] }]);
});

it("reports an unreadable file without exposing its absolute path and retries it", async () => {
  write("a.md", "old");
  vi.spyOn(contentFiles, "readText").mockRejectedValueOnce(new Error(path.join(root, "a.md")));
  const reports = await runMigrations(root, [first]);
  expect(reports).toMatchObject([{ converted: [], left: [{ path: "a.md", reason: expect.any(String) }] }]);
  expect(reports[0].left[0].reason).not.toContain(root);
  expect(read("a.md")).toBe("old");
  expect(await runMigrations(root, [first])).toMatchObject([{ converted: ["a.md"] }]);
});

it("skips completion checks and scans while disabled, then runs pending steps on reopen", async () => {
  saveGlobalConfig({ ...loadGlobalConfig(), convertOlderFiles: false });
  const check = vi.spyOn(migrationStore(), "runIfPending");
  const list = vi.spyOn(contentFiles, "list");
  const readText = vi.spyOn(contentFiles, "readText");
  const open = () => runMigrations(root, [first, second]);
  expect(await open()).toEqual([]);
  write("a.md", "old");
  write("b.md", "middle");
  expect(await open()).toEqual([]);
  expect(check).not.toHaveBeenCalled();
  expect(list).not.toHaveBeenCalled();
  expect(readText).not.toHaveBeenCalled();
  expect(read("a.md")).toBe("old");
  expect(await historyVersions(root, "a.md")).toEqual([]);
  saveGlobalConfig({ ...loadGlobalConfig(), convertOlderFiles: true });
  expect(await open()).toMatchObject([
    { id: "start", converted: ["a.md"] },
    { id: "finish", converted: ["a.md", "b.md"] },
  ]);
  expect(read("a.md")).toBe("new");
});

it("stops before scanning if migration was disabled while waiting for the lock", async () => {
  write("a.md", "old");
  const list = vi.spyOn(contentFiles, "list");
  const store = migrationStore();
  const runIfPending = store.runIfPending.bind(store);
  const check = vi.spyOn(store, "runIfPending").mockImplementationOnce((space, id, run) => {
    saveGlobalConfig({ ...loadGlobalConfig(), convertOlderFiles: false });
    return runIfPending(space, id, run);
  });
  const open = () => runMigrations(root, [first, second]);
  expect(await open()).toEqual([]);
  expect(check).toHaveBeenCalledOnce();
  expect(list).not.toHaveBeenCalled();
  expect(read("a.md")).toBe("old");
  saveGlobalConfig({ ...loadGlobalConfig(), convertOlderFiles: true });
  expect(await open()).toMatchObject([{ converted: ["a.md"] }, { converted: ["a.md"] }]);
  expect(read("a.md")).toBe("new");
});

it("keeps the exact pre-migration text even right after an edit", async () => {
  write("a.md", "before");
  await writeDocument(root, path.join(root, "a.md"), "old", { source: "edit" });
  expect(await runMigrations(root, [first])).toMatchObject([{ converted: ["a.md"], unkept: [] }]);
  const versions = await historyVersions(root, "a.md");
  expect(versions).toHaveLength(2);
  expect(await historyVersion(root, "a.md", versions[0].id)).toMatchObject({ content: "old" });
});

it("reports updates without an earlier version when History is off", async () => {
  saveGlobalConfig({ ...loadGlobalConfig(), keepHistory: false });
  write("a.md", "old");
  expect(await runMigrations(root, [first])).toMatchObject([{ converted: ["a.md"], unkept: ["a.md"] }]);
  expect(await historyVersions(root, "a.md")).toEqual([]);
  expect(await runMigrations(root, [first])).toEqual([]);
});
