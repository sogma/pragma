import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProgram } from "../../src/cli/index.ts";
import { BROKEN_FLOW } from "../support/brokenFlow.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";

let space: string;
let printed: string[];
let errors: string[];

beforeEach(() => {
  isolateConfig();
  space = tempSpace("pragma-cli-run-");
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

describe("pragma run", () => {
  // Read as an empty graph, it would print that nothing is exposed and exit 0.
  it("refuses a Flow whose graph doesn't parse", async () => {
    writeFileSync(path.join(space, "broken.flow.html"), BROKEN_FLOW);
    await createProgram().exitOverride().parseAsync(["node", "pragma", "run", "broken.flow.html", "--space", space]);

    expect(process.exitCode).toBe(1);
    expect(errors).toEqual(["broken.flow.html couldn't be read as a Flow, so it didn't run."]);
    expect(printed).toEqual([]);
  });
});
