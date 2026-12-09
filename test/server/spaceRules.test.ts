import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { findNearestReadme, readScopeRulesFile, readSpaceRulesFile } from "../../src/server/spaceFiles.ts";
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

describe("a scope's rules", () => {
  const SCOPE = '---\npragma: ""\n---\n\n';

  beforeEach(() => {
    mkdirSync(path.join(dir, "film"));
  });

  // The frontmatter holds the scope's settings, nothing to follow.
  it("are its AGENTS.md past the frontmatter, its name in any case", async () => {
    writeFileSync(path.join(dir, "film", "agents.md"), `${SCOPE}# Film\n\nKeep scenes short.\n`);

    expect(await readScopeRulesFile(dir, "film")).toEqual({
      path: "film/agents.md",
      content: "# Film\n\nKeep scenes short.",
    });
  });

  it("are none while the file holds headings alone, as a new scope's first does", async () => {
    writeFileSync(path.join(dir, "film", "AGENTS.md"), `${SCOPE}# Film\n\n## Notes\n`);

    expect(await readScopeRulesFile(dir, "film")).toBeNull();
  });

  it("are none without the file, through a link, or when it is private", async () => {
    expect(await readScopeRulesFile(dir, "film")).toBeNull();

    const outside = path.join(tempDir("pragma-rules-outside-"), "rules.md");
    writeFileSync(outside, "Outside rules.");
    symlinkSync(outside, path.join(dir, "film", "AGENTS.md"));
    expect(await readScopeRulesFile(dir, "film")).toBeNull();

    mkdirSync(path.join(dir, "secret"));
    writeFileSync(path.join(dir, "secret", "AGENTS.md"), `---\npragma: ""\nvisibility: private\n---\nSecret rules.`);
    expect(await readScopeRulesFile(dir, "secret")).toBeNull();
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
