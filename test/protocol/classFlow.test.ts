import { assert, expect, it, vi } from "vitest";
import { type ClassRow, parseClassFile, prepareClass, queryClass } from "../../src/protocol/classLibrary.ts";
import {
  analyzeFlow,
  type FlowGraph,
  prepareRun,
  runPrepared,
  type SandboxPort,
} from "../../src/protocol/flowLibrary.ts";

it("runs Load Class against fresh records with the same prepared Class and Flow", async () => {
  const file = parseClassFile(`<html data-format="class"><body>
    <ul data-role="filter"><li data-property="file.folder" data-test="is">this.file.folder</li></ul>
  </body></html>`);
  assert.isDefined(file);
  const prepared = prepareClass(file, { scope: "", folder: "shots" });
  const config = {
    classPath: "shots/board.class.html",
    filters: [{ id: 1, property: "status", test: "is", values: ["draft"], pin: "text" }],
    sortBy: "scene",
    sortOrder: "desc",
    limit: "1",
  };
  const graph: FlowGraph = {
    nodes: [
      { id: "status", type: "text", position: { x: 0, y: 0 }, config: { text: "ready" } },
      { id: "load", type: "loadClass", position: { x: 300, y: 0 }, config },
    ],
    edges: [{ id: "wire", source: "status", sourcePort: "text", target: "load", targetPort: "filter_1" }],
  };
  const flowPath = "board.flow.html";
  const run = prepareRun(analyzeFlow(graph), { flowPath, target: { kind: "all" } });
  async function load(records: readonly ClassRow[]) {
    const classRows: SandboxPort["classRows"] = async (_kind, _flow, _path, query) =>
      queryClass(prepared, records, query);
    const result = await runPrepared(run, {
      flowPath,
      sandbox: { classRows } as SandboxPort,
      ensureCapability: async (grant) => grant.type === "readClass" && grant.path === config.classPath,
      decodeImageDimensions: vi.fn(),
      pickedImages: new Map(),
      beginLlmActivity: vi.fn(),
      endLlmActivity: vi.fn(),
      scopes: async () => new Set<string>(),
      clock: { year: 2026, month: 1, day: 1, hour: 0, minute: 0, second: 0, offset: 0 },
    });
    expect(result.errors).toEqual(new Map());
    return result.outputs.get("load");
  }

  const shot = (scene: number, status: string, folder = "shots"): ClassRow => ({
    path: `${folder}/${scene}.md`,
    folder,
    name: `${scene}.md`,
    title: String(scene),
    kind: "note",
    size: 100,
    modified: "2026-01-01T00:00:00Z",
    properties: { scene, status },
  });
  const records = [shot(1, "ready"), shot(3, "ready", "archive")];
  expect(await load([...records, shot(2, "draft")])).toMatchObject({
    count: { value: 1 },
    path: { value: "/shots/1.md" },
  });
  expect(await load([...records, shot(2, "ready")])).toMatchObject({
    count: { value: 2 },
    path: { value: "/shots/2.md" },
    rows: { value: [{ scene: "2", status: "ready" }] },
  });
});
