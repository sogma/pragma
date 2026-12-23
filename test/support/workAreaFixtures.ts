import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished } from "vitest";
import { parseRootedPath } from "../../src/protocol/rootedPath.ts";
import { openSandboxBackend } from "../../src/server/workArea/sandboxBackend.ts";
import type { StagingBackend, TestStep } from "../../src/server/workArea/stagingBackend.ts";
import { createWorkingTree, emptyTree } from "../../src/server/workArea/workingTree.ts";

/** Where a test of a pending Flow made something. */
export const testStep: TestStep = {
  test: "test",
  run: "run",
  flow: { path: "Make.flow.html", revision: "flow" },
  node: "image",
};

export type SetupWorkArea = (
  initial?: Record<string, string | Uint8Array | null>,
  options?: { spaceId?: string; sandboxIds?: readonly string[] },
) => Promise<StagingBackend>;

const memory: SetupWorkArea = async (initial = {}, options = {}) =>
  createWorkingTree(new Map(Object.entries(initial)), emptyTree(options.spaceId ?? "test", options.sandboxIds));

const disk: SetupWorkArea = async (initial = {}, options = {}) => {
  const base = mkdtempSync(join(tmpdir(), "pragma-workarea-"));
  onTestFinished(() => rmSync(base, { recursive: true, force: true }));
  const spaceRoot = join(base, "space");
  mkdirSync(spaceRoot);
  const libraries: Record<string, string> = {};
  for (const [input, content] of Object.entries(initial)) {
    const { root, path } = parseRootedPath(input);
    if (root !== "space") libraries[root.library] ??= join(base, "lib", root.library);
    const folder = root === "space" ? spaceRoot : libraries[root.library];
    const file = join(folder, path);
    mkdirSync(content === null ? file : dirname(file), { recursive: true });
    if (content !== null) writeFileSync(file, content);
  }
  return openSandboxBackend({
    spaceRoot,
    hostDir: join(base, "host"),
    spaceId: options.spaceId ?? "test",
    sandboxIds: options.sandboxIds,
    libraries,
  });
};

export const workAreas = [
  { storage: "memory", create: memory },
  { storage: "disk", create: disk },
];
