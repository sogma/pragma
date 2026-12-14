import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProgram } from "../../src/cli/index.ts";
import { loadGlobalConfig, registerSpace, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import { listedLibraryFolders } from "../../src/server/libraryFolders.ts";
import { addSpaceLibrary, libraryOffers } from "../../src/server/spaceLibraries.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";

let root: string;
let printed: string[];
let errors: string[];

async function pragma(...args: string[]): Promise<void> {
  await createProgram()
    .exitOverride()
    .parseAsync(["node", "pragma", ...args]);
}

async function folder(name: string): Promise<string> {
  const target = path.join(root, name);
  await mkdir(target, { recursive: true });
  return target;
}

// A registered space named `name`, its folder made.
async function space(name: string): Promise<string> {
  const target = await folder(name);
  saveGlobalConfig(registerSpace(loadGlobalConfig(), target));
  return target;
}

beforeEach(() => {
  root = tempDir("pragma-cli-library-");
  isolateConfig(path.join(root, "config"));
  printed = [];
  errors = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => {
    printed.push(line);
  });
  vi.spyOn(console, "error").mockImplementation((line: string) => {
    errors.push(line);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe("pragma library add", () => {
  it("offers a folder to every space under its own name, touching no space", async () => {
    const refs = await folder("refs");
    const notes = await space("notes");

    await pragma("library", "add", refs);

    expect(listedLibraryFolders()).toEqual([{ id: "refs", label: "refs", path: refs }]);
    expect(libraryOffers(notes)).toEqual([{ id: "refs", label: "refs", path: refs }]);
    expect(printed).toEqual([`Added ${refs} as refs. Any space can add it from the + in its Libraries panel.`]);
  });

  it("takes a label, the id made from it", async () => {
    const refs = await folder("refs");
    await pragma("library", "add", refs, "--label", "  Film stills ");
    expect(listedLibraryFolders()).toEqual([{ id: "film-stills", label: "Film stills", path: refs }]);
  });

  it("resolves a relative folder from where it runs", async () => {
    const refs = await folder("refs");
    vi.spyOn(process, "cwd").mockReturnValue(root);
    await pragma("library", "add", "refs");
    expect(listedLibraryFolders().map((listed) => listed.path)).toEqual([refs]);
  });

  it("leaves a folder already offered as it is", async () => {
    const refs = await folder("refs");
    await pragma("library", "add", refs, "--label", "Refs");
    await pragma("library", "add", refs, "--label", "Other");
    expect(listedLibraryFolders()).toEqual([{ id: "refs", label: "Refs", path: refs }]);
    expect(printed.at(-1)).toBe(`${refs} is already offered, as Refs.`);
  });

  it("gives two folders of one name ids of their own", async () => {
    const first = await folder("a/refs");
    const second = await folder("b/refs");
    await pragma("library", "add", first);
    await pragma("library", "add", second);
    expect(listedLibraryFolders().map((listed) => listed.id)).toEqual(["refs", "refs-2"]);
  });

  it("refuses what isn't a folder", async () => {
    const file = path.join(root, "notes.md");
    await writeFile(file, "# Notes\n");
    await pragma("library", "add", file);
    await pragma("library", "add", path.join(root, "nowhere"));
    expect(listedLibraryFolders()).toEqual([]);
    expect(errors).toEqual([`${file} is not a directory.`, `${path.join(root, "nowhere")} is not a directory.`]);
    expect(process.exitCode).toBe(1);
  });
});

describe("pragma library list", () => {
  it("lists every folder on offer, by label, with the spaces that use each", async () => {
    const refs = await folder("refs");
    const stills = await folder("stills");
    const notes = await space("notes");
    await addSpaceLibrary(notes, stills);
    await pragma("library", "add", refs, "--label", "References");
    printed = [];

    await pragma("library", "list");

    const width = Math.max(refs.length, stills.length);
    expect(printed).toEqual([
      `LABEL       ${"FOLDER".padEnd(width)}  USED BY`,
      `References  ${refs.padEnd(width)}  none yet`,
      `stills      ${stills.padEnd(width)}  notes`,
    ]);
  });

  it("marks a folder that isn't there", async () => {
    const gone = await folder("gone");
    await pragma("library", "add", gone);
    await rm(gone, { recursive: true });
    printed = [];
    await pragma("library", "list");
    expect(printed[1]).toContain(`${gone}  (folder not found)`);
  });

  it("says how to add one when there are none", async () => {
    await pragma("library", "list");
    expect(printed).toEqual(["No library folders yet. Add one with pragma library add <folder>."]);
  });
});

describe("pragma library remove", () => {
  it("stops offering a folder no space uses", async () => {
    const refs = await folder("refs");
    const notes = await space("notes");
    await pragma("library", "add", refs);

    await pragma("library", "remove", refs);

    expect(listedLibraryFolders()).toEqual([]);
    expect(libraryOffers(notes)).toEqual([]);
    expect(loadGlobalConfig().libraryFolders).toBeUndefined();
    expect(printed.at(-1)).toBe(`Removed ${refs}. No space's Add library menu offers it now.`);
  });

  it("keeps a space's library, and says it stays on offer while that space has it", async () => {
    const refs = await folder("refs");
    const notes = await space("notes");
    await pragma("library", "add", refs);
    await addSpaceLibrary(notes, refs);

    await pragma("library", "remove", refs);

    expect(listedLibraryFolders()).toEqual([]);
    expect(printed.at(-1)).toBe(`Removed ${refs}. The Add library menu still offers it, because notes uses it.`);
  });

  it("refuses a folder it never added, saying why the menu offers it", async () => {
    const stills = await folder("stills");
    const notes = await space("notes");
    const scenes = await space("scenes");
    await addSpaceLibrary(notes, stills);
    await addSpaceLibrary(scenes, stills);

    await pragma("library", "remove", stills);
    await pragma("library", "remove", path.join(root, "elsewhere"));

    expect(errors).toEqual([
      `${stills} wasn't added with pragma library add. The Add library menu offers it because notes, scenes use it.`,
      `${path.join(root, "elsewhere")} isn't offered. Run pragma library list to see the folders that are.`,
    ]);
    expect(process.exitCode).toBe(1);
  });

  // People edit config.json by hand: an entry this can't read stays there.
  it("keeps an entry it can't read", async () => {
    const refs = await folder("refs");
    await pragma("library", "add", refs);
    const config = loadGlobalConfig();
    const unreadable = { label: "No id", path: "/x" } as unknown as { id: string; label: string; path: string };
    saveGlobalConfig({ ...config, libraryFolders: [...(config.libraryFolders ?? []), unreadable] });

    await pragma("library", "remove", refs);

    expect(loadGlobalConfig().libraryFolders).toEqual([unreadable]);
  });
});
