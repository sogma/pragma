import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { saveGlobalConfig } from "../../src/config/loadConfig.ts";
import { scopeTree } from "../../src/server/scopedReads.ts";
import { entriesOf } from "../../src/server/spaceReader.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";

let space: string;
let folder: string;

beforeEach(() => {
  isolateConfig();
  space = tempDir();
  folder = path.join(space, "story");
  mkdirSync(folder);
});

function put(name: string, text: string) {
  writeFileSync(path.join(folder, name), text);
}

async function files() {
  return entriesOf(await scopeTree(space, "story")).map((entry) => entry.path);
}

describe("a model's scope listing", () => {
  it("keeps manual and nested property order, without loading editor details", async () => {
    writeFileSync(path.join(space, "outside.md"), "");
    mkdirSync(path.join(folder, "scenes"));
    mkdirSync(path.join(folder, "empty"));
    put("_structure.json", JSON.stringify({ order: [{ name: "story.md" }, { name: "scenes" }] }));
    put("story.md", "---\ndescription: Opening\n---\n");
    put("scenes/_properties.json", JSON.stringify({ sort: { by: "property", property: "shot" } }));
    put("scenes/a.md", "---\nshot: 3\n---\n");
    put("scenes/b.md", "---\nshot: 2\nvisibility: private\n---\n");
    put("scenes/c.md", "---\nshot: 1\n---\n");
    put("take 10.png", "");
    put("take 2.png", "");
    put("budget.csv", "");
    put(".env", "");

    const listed = await scopeTree(space, "story");
    expect(listed[0]).not.toHaveProperty("description");
    expect(entriesOf(listed, true).map((entry) => entry.path)).toEqual([
      "story/story.md",
      "story/scenes",
      "story/scenes/c.md",
      "story/scenes/a.md",
      "story/empty",
      "story/take 2.png",
      "story/take 10.png",
    ]);
    saveGlobalConfig({ showAllFileTypes: true });
    const all = await files();
    expect(all).toContain("story/budget.csv");
    expect(all).not.toContain("story/.env");
    expect(all).not.toContain("story/scenes/b.md");
  });

  it("rechecks notes and late HTML metadata on each list even when the size and timestamp repeat", async () => {
    const change = (visibility: string) => {
      put("a.md", `\uFEFF---\r\nvisibility: ${visibility}\r\n---\r\n${"a".repeat(10000)}`);
      put("b.flow.html", `${"b".repeat(10000)}<dl data-role="metadata"><dt>visibility</dt><dd>${visibility}</dd></dl>`);
      for (const name of ["a.md", "b.flow.html"]) utimesSync(path.join(folder, name), 100, 100);
    };
    change("public ");
    expect(await files()).toEqual(["story/a.md", "story/b.flow.html"]);
    change("private");
    expect(await files()).toEqual([]);
    change("public ");
    expect(await files()).toEqual(["story/a.md", "story/b.flow.html"]);
  });

  it("reads past a partial delimiter and hides malformed or private frontmatter beyond the first read", async () => {
    const prefix = `${"---\n#".padEnd(4092, "x")}\n---`;
    put("private.md", `${prefix}key: text\nvisibility: private\n---\n`);
    put("invalid.md", `${prefix}key: [\n---\n`);
    put("public.md", `${prefix}\nvisibility: private\n`);
    expect(await files()).toEqual(["story/public.md"]);
  });

  it.skipIf(process.platform === "win32")("excludes links even to visible files", async () => {
    put("a.md", "");
    symlinkSync("a.md", path.join(folder, "alias.md"));
    expect(await files()).toEqual(["story/a.md"]);
  });
});
