import { assert, expect, it, vi } from "vitest";
import {
  analyzeFlow,
  type FlowGraph,
  prepareRun,
  runPrepared,
  type SandboxPort,
} from "../../src/protocol/flowLibrary.ts";
import {
  addRow,
  emptyTable,
  parseTableFile,
  prepareTable,
  serializeTableFile,
  type TableFile,
} from "../../src/protocol/tableLibrary.ts";

it("loads the Table an Add Row node just saved, including the new row's defaults", async () => {
  const tablePath = "shots.table.html";
  const first = { id: "r_00000001", values: { shot: "Opening", ready: "true" } };
  const table: TableFile = {
    ...emptyTable(),
    name: "Shots",
    columns: [
      { id: "shot", label: "Shot", type: "text" },
      { id: "ready", label: "Ready", type: "checkbox" },
    ],
    rows: [first],
  };
  let html = serializeTableFile(table);
  function current() {
    const parsed = parseTableFile(html);
    assert.isDefined(parsed);
    return parsed;
  }
  const append: SandboxPort["addRow"] = async (_kind, _flow, targetPath, values) => {
    const now = new Date("2026-01-01T00:00:00Z");
    html = serializeTableFile(addRow(prepareTable(current()), values, { now, targetPath }));
    return { path: targetPath };
  };
  const read: SandboxPort["read"] = async (_kind, _flow, path) => {
    expect(path).toBe(`space:${tablePath}`);
    const { columns, rows } = current();
    return { kind: "table", columns, rows };
  };

  const config = { tablePath, columns: table.columns, values: { shot: "Cut & reverse" } };
  const graph: FlowGraph = {
    nodes: [
      { id: "add", type: "addRow", position: { x: 0, y: 0 }, config },
      { id: "load", type: "loadTableRows", position: { x: 300, y: 0 }, config: {} },
    ],
    edges: [{ id: "wire", source: "add", sourcePort: "path", target: "load", targetPort: "path" }],
  };
  const flowPath = "log.flow.html";
  const run = prepareRun(analyzeFlow(graph), { flowPath, target: { kind: "all" } });
  const result = await runPrepared(run, {
    flowPath,
    sandbox: { addRow: append, read } as SandboxPort,
    ensureCapability: async () => true,
    decodeImageDimensions: vi.fn(),
    pickedImages: new Map(),
    beginLlmActivity: vi.fn(),
    endLlmActivity: vi.fn(),
    scopes: async () => new Set<string>(),
    clock: { year: 2026, month: 1, day: 1, hour: 0, minute: 0, second: 0, offset: 0 },
  });
  expect(result.errors).toEqual(new Map());
  const added = { shot: "Cut & reverse", ready: "false" };
  expect(result.outputs.get("load")?.rows).toEqual({ type: "object", value: [first.values, added] });
  const saved = current();
  expect(saved).toMatchObject({
    ...table,
    rows: [first, { id: expect.stringMatching(/^r_[0-9a-f]{8}$/), values: added }],
  });
  expect(serializeTableFile(saved)).toBe(html);
});
