import { describe, expect, it, vi } from "vitest";
import {
  analyzeFlow,
  BUILT_IN_NODES,
  type FlowGraph,
  type FlowNodeInstance,
  flowCapabilityKey,
  type NodeExecutionContext,
  prepareRun,
  runPrepared,
} from "../../src/protocol/flowLibrary.ts";
import { notReadableFromLibrary } from "../../src/protocol/types.ts";

function node(id: string, type: string, config: Record<string, unknown> = {}): FlowNodeInstance {
  return { id, type, config, position: { x: 0, y: 0 } };
}

function wire(source: string, sourcePort: string, target: string, targetPort: string) {
  return { id: source + target, source, sourcePort, target, targetPort };
}

const flowPath = "tools/board.flow.html";
const all = { flowPath, target: { kind: "all" } } as const;

describe("a prepared run's dependencies", () => {
  it("keeps a picker's grant and the one file it reads separate, resolving each once", () => {
    const graph = {
      nodes: [
        node("choice", "loadFolderNote", { folderPath: "../drafts", notePath: "../drafts/scene%231.md" }),
        node("other", "loadNote", { notePath: "../other.md" }),
        node("off", "loadTableRows", { tablePath: "missing.table.html" }),
      ],
      edges: [],
    };
    const analysis = analyzeFlow(graph);
    const single = prepareRun(analysis, { flowPath, target: { kind: "node", nodeId: "choice" } });
    expect(
      single?.dependencies.checks.map(({ node, capability, file }) => [
        node.id,
        flowCapabilityKey(capability),
        file?.target.path,
      ]),
    ).toEqual([["choice", "readFile:space:drafts", "drafts/scene#1.md"]]);
    const given = new Map([["off", {}]]);
    expect(
      prepareRun(analysis, { flowPath, target: { kind: "all", given } }).dependencies.checks.map(({ node }) => node.id),
    ).toEqual(["choice", "other"]);
  });

  it("keeps a dynamic destination, unused images and recorded schemas out of the file checks", () => {
    const graph: FlowGraph = {
      nodes: [
        node("text", "prompt", { imagePaths: ["missing.png"] }),
        node("write", "writeNote", { notePath: "../../invalid.md" }),
        node("folder", "loadFolderNote", { folderPath: "missing" }),
        node("optional", "loadVideo", { optional: "true" }),
        node("object", "makeObject", { tablePath: "gone.table.html" }),
        node("table", "writeTable", { tablePath: "gone.table.html", folderPath: "../out" }),
      ],
      edges: [wire("text", "text", "write", "path")],
    };
    const { dependencies } = prepareRun(analyzeFlow(graph), all);
    expect(dependencies.problems).toEqual([]);
    expect(dependencies.checks.map(({ file }) => file)).toEqual([
      { kind: "folder", target: { root: "space", path: "out" } },
    ]);
  });

  it("rejects a wrong type, a missing choice, an invalid path and a selection outside the granted folder", () => {
    const nodes = [
      node("wrong", "loadTableRows", { tablePath: "scene.md" }),
      node("missing", "generateImage"),
      node("invalid", "loadNote", { notePath: "../../outside.md" }),
      node("outside", "loadFolderImage", { folderPath: "../art", imagePath: "../other/image.png" }),
    ];
    const { dependencies } = prepareRun(analyzeFlow({ nodes, edges: [] }), all);
    expect(new Set(dependencies.problems.map((problem) => problem.nodeId))).toEqual(
      new Set(nodes.map((node) => node.id)),
    );
    expect(dependencies.checks).toEqual([]);
  });

  it("refuses a library note with the reason the run gives, before any file check", () => {
    const nodes = [
      node("note", "loadNote", { notePath: "lib:footage/scene.md" }),
      node("picked", "loadFolderNote", { folderPath: "lib:footage", notePath: "lib:footage/scene.md" }),
    ];
    const { dependencies } = prepareRun(analyzeFlow({ nodes, edges: [] }), all);
    expect(dependencies.problems).toEqual([
      { nodeId: "note", message: notReadableFromLibrary("lib:footage/scene.md") },
      { nodeId: "picked", message: notReadableFromLibrary("lib:footage/scene.md") },
    ]);
    expect(dependencies.checks).toEqual([]);
  });

  it("uses the supplied registry and never starts an executor while the host checks a dependency", async () => {
    const execute = vi.fn(async () => ({}));
    const registry = { ...BUILT_IN_NODES, loadImage: { ...BUILT_IN_NODES.loadNote, type: "loadImage", execute } };
    const graph = {
      nodes: [node("input", "loadImage", { notePath: "../scene.md" }), node("independent", "text")],
      edges: [],
    };
    const run = prepareRun(analyzeFlow(graph, registry), all);
    expect(run.dependencies.checks[0].file?.kind).toBe("note");
    const onNodeStart = vi.fn();
    const checkDependencies = vi.fn(async () => [{ nodeId: "input", message: "No scene" }]);
    const clock = { year: 2026, month: 12, day: 28, hour: 9, minute: 5, second: 0, offset: 0 };
    const result = await runPrepared(run, { flowPath, clock, checkDependencies } as unknown as NodeExecutionContext, {
      onNodeStart,
    });
    expect(checkDependencies).toHaveBeenCalledWith(run.dependencies.checks, clock);
    expect(onNodeStart).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(result.refused).toBe(true);
    expect(result.errors).toEqual(new Map([["input", "No scene"]]));
    expect(result.outputs.size).toBe(0);
  });
});
