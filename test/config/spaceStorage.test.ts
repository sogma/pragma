import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  globalConfigDir,
  globalSpaceStorageDir,
  loadGlobalConfig,
  saveGlobalConfig,
} from "../../src/config/loadConfig.ts";
import { isolateConfig } from "../support/isolation.ts";

beforeEach(() => {
  isolateConfig();
});

const storageRoot = () => path.join(globalConfigDir(), "spaceStorage");

describe("a space's host folder", () => {
  it("is named by an id this install minted", () => {
    expect(globalSpaceStorageDir("spc_9f8fef39")).toBe(path.join(storageRoot(), "spc_9f8fef39"));
  });

  // deployment.md lets a registry entry use any string as its id.
  it("digests any other id into a folder of its own, directly inside the storage folder", () => {
    const ids = ["main", "Main", "..", ".", "", "CON", "a/b", "spc_9F8FEF39", "spc_9f8fef39/.."];
    const names = ids.map((id) => {
      const folder = globalSpaceStorageDir(id);
      expect(path.dirname(folder)).toBe(storageRoot());
      return path.basename(folder);
    });

    for (const name of names) expect(name).toMatch(/^[0-9a-f]{16}$/);
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(ids.length);
  });
});

describe("space.json", () => {
  const label = (id: string) =>
    JSON.parse(readFileSync(path.join(globalSpaceStorageDir(id), "space.json"), "utf8")) as unknown;

  it("names each registered space, and follows a new label or folder", () => {
    const one = path.join(globalConfigDir(), "one");
    const two = path.join(globalConfigDir(), "two");
    saveGlobalConfig({ spaces: { spc_00000001: { path: one }, main: { path: two, label: "Two" } } });

    expect(label("spc_00000001")).toEqual({ id: "spc_00000001", label: "one", path: one });
    expect(label("main")).toEqual({ id: "main", label: "Two", path: two });

    const moved = path.join(globalConfigDir(), "moved");
    saveGlobalConfig({ ...loadGlobalConfig(), spaces: { spc_00000001: { path: moved, label: "One" } } });

    expect(label("spc_00000001")).toEqual({ id: "spc_00000001", label: "One", path: moved });
    // Leaving the registry deletes nothing on its own: only forgetting does.
    expect(existsSync(globalSpaceStorageDir("main"))).toBe(true);
  });
});
