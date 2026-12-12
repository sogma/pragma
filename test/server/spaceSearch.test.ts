import { writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { searchSpaceContent } from "../../src/server/spaceSearch.ts";
import { tempDir } from "../support/isolation.ts";

let space: string;

beforeEach(() => {
  space = tempDir("pragma-search-");
  writeFileSync(path.join(space, "a.md"), "fox\nfox\nfox\n");
  writeFileSync(path.join(space, "b.md"), "fox\n");
  writeFileSync(path.join(space, "fox-1.md"), "");
  writeFileSync(path.join(space, "fox-2.md"), "");
});

const shown = async (maxMatches: number) => {
  const { files, truncated } = await searchSpaceContent(space, "fox", { maxMatches });
  return { files: files.map((file) => `${file.path} ${file.matches.length}`), truncated };
};

describe("searchSpaceContent's cap", () => {
  it("keeps every name a run of earlier lines would have crowded out, each counted as one match", async () => {
    expect(await shown(3)).toEqual({ files: ["fox-1.md 0", "fox-2.md 0", "a.md 1"], truncated: true });
    expect(await shown(1)).toEqual({ files: ["fox-1.md 0"], truncated: true });
  });

  it("says a full cap left lines out without listing a file it shows none of", async () => {
    expect(await shown(5)).toEqual({ files: ["fox-1.md 0", "fox-2.md 0", "a.md 3"], truncated: true });
    expect(await shown(6)).toEqual({ files: ["fox-1.md 0", "fox-2.md 0", "a.md 3", "b.md 1"], truncated: false });
  });
});
