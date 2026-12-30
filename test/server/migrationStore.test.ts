import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { HostStateParseError } from "../../src/config/hostStateFile.ts";
import { globalSpaceStorageDir, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import { createFileMigrationStore, readCompletedMigrations } from "../../src/server/migrationStore.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";

const id = "spc_12345678";
let file: string;

beforeEach(() => {
  isolateConfig();
  saveGlobalConfig({ spaces: { [id]: { path: tempDir() } } });
  file = path.join(globalSpaceStorageDir(id), "migrations.json");
});

it("runs each migration once across concurrent opens and preserves the other ids", async () => {
  const run = vi.fn(async () => true);
  const open = (migration: string) => createFileMigrationStore().runIfPending(id, migration, run);
  await Promise.all([open("first"), open("first"), open("second")]);
  await open("second");
  expect(run).toHaveBeenCalledTimes(2);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ completed: ["first", "second"] });
});

it("previews recorded ids without creating or changing the record", () => {
  expect(readCompletedMigrations(id)).toEqual([]);
  expect(existsSync(file)).toBe(false);
  const saved = '{"completed":["first"],"other":true}';
  writeFileSync(file, saved);
  expect(readCompletedMigrations(id)).toEqual(["first"]);
  expect(readFileSync(file, "utf8")).toBe(saved);
});

it("leaves incomplete and interrupted passes pending until a successful retry", async () => {
  const store = createFileMigrationStore();
  const run = vi
    .fn<() => Promise<boolean>>()
    .mockResolvedValueOnce(false)
    .mockRejectedValueOnce(new Error("stopped"))
    .mockResolvedValue(true);
  const open = () => store.runIfPending(id, "first", run);
  await open();
  expect(existsSync(file)).toBe(false);
  await expect(open()).rejects.toThrow("stopped");
  expect(existsSync(file)).toBe(false);
  await open();
  await open();
  expect(run).toHaveBeenCalledTimes(3);
  await store.clear(id);
  expect(existsSync(file)).toBe(false);
});

it.each(["{", "{}", '{"completed":"first"}', '{"completed":[12]}'])(
  "preserves an unreadable record without starting a migration (%s)",
  async (text) => {
    writeFileSync(file, text);
    const run = vi.fn(async () => true);
    await expect(createFileMigrationStore().runIfPending(id, "first", run)).rejects.toThrow(HostStateParseError);
    expect(run).not.toHaveBeenCalled();
    expect(readFileSync(file, "utf8")).toBe(text);
  },
);
