import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { findNearestReadme, readSpaceRulesFile } from "../../src/server/spaceFiles.ts";
import { tempDir } from "../support/isolation.ts";

const PRIVATE = "---\nvisibility: private\n---\n";

let dir: string;

beforeEach(() => {
  dir = tempDir("pragma-rules-");
});

describe("the space's operating-rules file", () => {
  it("reads the root AGENTS.md, its name in any case", async () => {
    writeFileSync(path.join(dir, "agents.md"), "lowercase rules");

    expect(await readSpaceRulesFile(dir)).toBe("lowercase rules");
  });

  it("reads no CLAUDE.md: only AGENTS.md holds a space's rules", async () => {
    writeFileSync(path.join(dir, "CLAUDE.md"), "other rules");

    expect(await readSpaceRulesFile(dir)).toBeNull();
  });

  it("withholds a private AGENTS.md", async () => {
    writeFileSync(path.join(dir, "AGENTS.md"), `${PRIVATE}secret rules`);

    expect(await readSpaceRulesFile(dir)).toBeNull();
  });
});

describe("the nearest project README", () => {
  it("is the closest README.md above the open file, never the space root's own", async () => {
    mkdirSync(path.join(dir, "project", "scenes"), { recursive: true });
    writeFileSync(path.join(dir, "README.md"), "the space");
    writeFileSync(path.join(dir, "project", "README.md"), "the project");

    expect(await findNearestReadme(dir, path.join(dir, "project", "scenes"))).toEqual({
      path: "project/README.md",
      content: "the project",
    });
  });

  it("ends the walk at a private README and hands the model none of it", async () => {
    mkdirSync(path.join(dir, "series", "episode"), { recursive: true });
    writeFileSync(path.join(dir, "series", "README.md"), "the series");
    writeFileSync(path.join(dir, "series", "episode", "README.md"), `${PRIVATE}the episode`);

    expect(await findNearestReadme(dir, path.join(dir, "series", "episode"))).toBeNull();
  });

  it("finds a README in any case, as a scope does", async () => {
    mkdirSync(path.join(dir, "project"), { recursive: true });
    writeFileSync(path.join(dir, "project", "readme.md"), "the project");

    expect(await findNearestReadme(dir, path.join(dir, "project"))).toEqual({
      path: "project/readme.md",
      content: "the project",
    });
  });

  // Found in any case, a README is a Markdown document whatever its
  // extension's case, so `visibility: private` keeps it from the model.
  it("withholds a private README.MD as it does a README.md", async () => {
    mkdirSync(path.join(dir, "project"), { recursive: true });
    writeFileSync(path.join(dir, "project", "README.MD"), `${PRIVATE}the project`);

    expect(await findNearestReadme(dir, path.join(dir, "project"))).toBeNull();
  });
});
