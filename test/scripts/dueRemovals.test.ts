import { describe, expect, it } from "vitest";
import { dueRemovals } from "../../scripts/due-removals.ts";

// Built here so the release check never finds one in this file.
const mark = (version: string) => `// TODO${`(${version})`}: remove this.`;
const files = [
  ["src/a.ts", `${mark("0.7.3")}\ncode\n`],
  ["web/b.css", `code\n/* ${mark("0.10.0")} */\n`],
  ["src/c.ts", "// TODO: some day\n"],
] as const;

describe("removals due by a release", () => {
  it.each([
    ["0.7.2", []],
    ["0.7.3", ["src/a.ts:1"]],
    ["0.7.3-beta.1", ["src/a.ts:1"]],
    ["0.8.0", ["src/a.ts:1"]],
    ["0.10.0", ["src/a.ts:1", "web/b.css:2"]],
    ["1.0.0", ["src/a.ts:1", "web/b.css:2"]],
  ])("finds those of %s", (version, due) => expect(dueRemovals(files, version)).toEqual(due));
});
