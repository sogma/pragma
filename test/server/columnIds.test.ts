import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { capabilityDigest, parseFlowFile } from "../../src/protocol/flowFile.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import type { FlowGraph } from "../../src/protocol/types.ts";
import { changeColumnIdInFlows } from "../../src/server/columnIds.ts";
import { contentFiles } from "../../src/server/contentFiles.ts";
import { grantCapability, grantPath, isCapabilityGranted } from "../../src/server/grants.ts";
import { createSpaceApiRoutes } from "../../src/server/routes.ts";
import { revisionOf } from "../../src/server/spaceFiles.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";

let space: string;

beforeEach(() => {
  isolateConfig();
  space = tempSpace("pragma-column-ids-");
  mkdirSync(path.join(space, "shoot", "tools"), { recursive: true });
});

const COLUMNS = [
  { id: "take", label: "Take", type: "text" },
  { id: "note", label: "Note", type: "text" },
];

// A Make Object and an Add Row holding a Table, both with `take` wired.
function logGraph(tablePath: string, columns: unknown[] = COLUMNS): FlowGraph {
  return {
    nodes: [
      { id: "p", type: "prompt", position: { x: 0, y: 0 }, config: { text: "x" } },
      {
        id: "fields",
        type: "makeObject",
        position: { x: 200, y: 0 },
        config: { tablePath, columns, values: { take: "kept", note: "typed" } },
      },
      {
        id: "add",
        type: "addRow",
        position: { x: 400, y: 0 },
        config: { tablePath, columns, values: { take: "typed" } },
      },
    ],
    edges: [
      { id: "e1", source: "p", sourcePort: "text", target: "fields", targetPort: "take" },
      { id: "e2", source: "fields", sourcePort: "object", target: "add", targetPort: "row" },
      { id: "e3", source: "p", sourcePort: "text", target: "add", targetPort: "take" },
    ],
  };
}

const flowFile = (relative: string) => path.join(space, relative);
const write = (relative: string, graph: FlowGraph) =>
  writeFileSync(flowFile(relative), serializeFlowFile({ version: "1.0", name: "Log", graph }));
const graphOf = (relative: string) => parseFlowFile(readFileSync(flowFile(relative), "utf8"))?.graph as FlowGraph;

describe("a column's id changed in the Flows naming it", () => {
  it("lets a save during the scan win, rewrites the other Flow and refuses a stale save of it", async () => {
    const app = createSpaceApiRoutes(space, undefined, { ownMachine: true, editorSandbox: true });
    const first = "shoot/first.flow.html";
    const second = "shoot/second.flow.html";
    const graph = logGraph("shots.table.html");
    write(first, graph);
    write(second, graph);
    const baseRevision = revisionOf(readFileSync(flowFile(first)));
    const content = serializeFlowFile({ version: "1.0", name: "Edited", graph });
    const save = (file: string) =>
      app.request(`/api/file?path=${file}`, { method: "PUT", body: JSON.stringify({ content, baseRevision }) });

    // Let the editor save after the scan has read its copy, before the
    // rewrite tries to lock that file. Neither side may wait on the other.
    let saving: ReturnType<typeof save> | undefined;
    const read = contentFiles.readBytes;
    const spy = vi.spyOn(contentFiles, "readBytes").mockImplementation(async (file) => {
      const bytes = await read(file);
      if (file === flowFile(first) && !saving) {
        saving = save(first);
        await saving;
      }
      return bytes;
    });
    onTestFinished(() => spy.mockRestore());
    const response = await app.request("/api/space/table-column-id", {
      method: "POST",
      body: JSON.stringify({ path: "shoot/shots.table.html", from: "take", to: "shot", apply: true }),
    });
    expect((await saving)?.status).toBe(200);
    expect(await response.json()).toEqual({ flows: [second] });
    expect(readFileSync(flowFile(first), "utf8")).toBe(content);
    expect((await save(second)).status).toBe(409);
    expect(graphOf(second).edges[0].targetPort).toBe("shot");
  });

  // A Make Object names the column when it holds that Table, read from its
  // Flow's folder, and has recorded the column.
  it("lists each Flow with a Make Object holding the Table and the column, writing nothing", async () => {
    write("shoot/tools/log.flow.html", logGraph("../shots.table.html"));
    write("shoot/beside.flow.html", logGraph("shots.table.html"));
    write("shoot/other.flow.html", logGraph("elsewhere.table.html"));
    write("shoot/stale.flow.html", logGraph("shots.table.html", [COLUMNS[1]]));
    const before = readFileSync(flowFile("shoot/tools/log.flow.html"), "utf8");

    const listed = await changeColumnIdInFlows(space, "shoot/shots.table.html", "take", "shot", false);
    expect(listed.sort()).toEqual(["shoot/beside.flow.html", "shoot/tools/log.flow.html"]);
    expect(readFileSync(flowFile("shoot/tools/log.flow.html"), "utf8")).toBe(before);
  });

  // The user changed the id and confirmed the Flows, so the change is
  // theirs, and a Flow's grants carry to the graph that only renamed a pin.
  it("renames the column, what was typed for it and the wires into its pin, in each node, keeping the grants", async () => {
    write("shoot/tools/log.flow.html", logGraph("../shots.table.html"));
    write("shoot/other.flow.html", logGraph("elsewhere.table.html"));
    const subject = (graph: FlowGraph) => ({
      path: grantPath(space, flowFile("shoot/tools/log.flow.html")),
      contentHash: capabilityDigest(graph),
    });
    const key = "writeDocument:space:shoot/shots.table.html";
    await grantCapability(space, subject(graphOf("shoot/tools/log.flow.html")), key);
    const untouched = readFileSync(flowFile("shoot/other.flow.html"), "utf8");

    expect(await changeColumnIdInFlows(space, "shoot/shots.table.html", "take", "shot", true)).toEqual([
      "shoot/tools/log.flow.html",
    ]);
    const after = graphOf("shoot/tools/log.flow.html");
    const fields = after.nodes.find((node) => node.id === "fields");
    expect(fields?.config.columns).toEqual([{ ...COLUMNS[0], id: "shot" }, COLUMNS[1]]);
    expect(fields?.config.values).toEqual({ note: "typed", shot: "kept" });
    const add = after.nodes.find((node) => node.id === "add");
    expect(add?.config.columns).toEqual([{ ...COLUMNS[0], id: "shot" }, COLUMNS[1]]);
    expect(add?.config.values).toEqual({ shot: "typed" });
    expect(after.edges.map((edge) => [edge.target, edge.targetPort])).toEqual([
      ["fields", "shot"],
      ["add", "row"],
      ["add", "shot"],
    ]);
    expect(await isCapabilityGranted(space, subject(after), key)).toBe(true);
    expect(readFileSync(flowFile("shoot/other.flow.html"), "utf8")).toBe(untouched);
  });

  // A loader of the Table hands its rows on keyed by column id, so the keys
  // read from them follow, as does a weight column the loader names; rows
  // from another Table keep theirs.
  it("renames a Load Random Row's weight column, and the keys picked from a loader's rows, passed on or not", async () => {
    const node = (id: string, type: string, config: Record<string, unknown>) => ({
      id,
      type,
      position: { x: 0, y: 0 },
      config,
    });
    write("shoot/readers.flow.html", {
      nodes: [
        node("one", "loadRow", { tablePath: "shots.table.html", selectedValue: "BR2-001" }),
        node("some", "loadRandomRow", { tablePath: "shots.table.html", weightColumn: "take" }),
        node("all", "loadTableRows", { tablePath: "shots.table.html" }),
        node("other", "loadRow", { tablePath: "elsewhere.table.html" }),
        node("field", "getField", { field1Key: "note", field2Key: "take" }),
        node("random", "getField", { field1Key: "take" }),
        node("bars", "chart", { chartType: "bar", x: "take", y: "note" }),
        node("lines", "chart", { chartType: "line", x: "take", y: "note" }),
        node("shown", "showObject", {}),
        node("passed", "getField", { field1Key: "take" }),
        node("theirs", "getField", { field1Key: "take" }),
      ],
      edges: [
        { id: "e1", source: "one", sourcePort: "row", target: "field", targetPort: "object" },
        { id: "e2", source: "some", sourcePort: "row", target: "random", targetPort: "object" },
        { id: "e3", source: "all", sourcePort: "rows", target: "bars", targetPort: "rows" },
        { id: "e5", source: "bars", sourcePort: "rows", target: "lines", targetPort: "rows" },
        { id: "e6", source: "one", sourcePort: "row", target: "shown", targetPort: "object" },
        { id: "e7", source: "shown", sourcePort: "object", target: "passed", targetPort: "object" },
        { id: "e4", source: "other", sourcePort: "row", target: "theirs", targetPort: "object" },
      ],
    });

    expect(await changeColumnIdInFlows(space, "shoot/shots.table.html", "take", "shot", true)).toEqual([
      "shoot/readers.flow.html",
    ]);
    const config = (id: string) => graphOf("shoot/readers.flow.html").nodes.find((each) => each.id === id)?.config;
    expect(config("some")?.weightColumn).toBe("shot");
    expect(config("field")).toEqual({ field1Key: "note", field2Key: "shot" });
    expect(config("random")).toEqual({ field1Key: "shot" });
    expect(config("bars")).toEqual({ chartType: "bar", x: "shot", y: "note" });
    expect(config("lines")).toEqual({ chartType: "line", x: "shot", y: "note" });
    expect(config("passed")).toEqual({ field1Key: "shot" });
    expect(config("theirs")).toEqual({ field1Key: "take" });
  });

  // An Update Row holding the Table renames its pin and what was typed for
  // it; one holding another Table keeps both.
  it("renames an Update Row's column, as an Add Row's", async () => {
    const update = (id: string, tablePath: string) => ({
      id,
      type: "updateRow",
      position: { x: 0, y: 0 },
      config: { tablePath, columns: COLUMNS, values: { take: "typed" } },
    });
    write("shoot/update.flow.html", {
      nodes: [
        { id: "p", type: "prompt", position: { x: 0, y: 0 }, config: { text: "x" } },
        update("mine", "shots.table.html"),
        update("theirs", "elsewhere.table.html"),
      ],
      edges: [{ id: "e1", source: "p", sourcePort: "text", target: "mine", targetPort: "take" }],
    });

    expect(await changeColumnIdInFlows(space, "shoot/shots.table.html", "take", "shot", true)).toEqual([
      "shoot/update.flow.html",
    ]);
    const after = graphOf("shoot/update.flow.html");
    const config = (id: string) => after.nodes.find((each) => each.id === id)?.config;
    expect(config("mine")).toEqual({
      tablePath: "shots.table.html",
      columns: [{ ...COLUMNS[0], id: "shot" }, COLUMNS[1]],
      values: { shot: "typed" },
    });
    expect(config("theirs")).toEqual(update("theirs", "elsewhere.table.html").config);
    expect(after.edges.map((edge) => edge.targetPort)).toEqual(["shot"]);
  });

  // A Write Table's template gives it no pins, so only its recorded shape
  // names the column: the column itself and the tiles of both cards.
  it("renames the column in a Write Table's recorded shape, its card tiles too", async () => {
    const shape = {
      columns: COLUMNS,
      card: [{ field: "take", columns: 2 }, { heading: "Notes" }, { field: "note" }],
      smallCard: [{ title: true }, { field: "take" }],
    };
    write("shoot/write.flow.html", {
      nodes: [
        {
          id: "w",
          type: "writeTable",
          position: { x: 0, y: 0 },
          config: { folderPath: "takes/", tablePath: "shots.table.html", ...shape },
        },
      ],
      edges: [],
    });

    expect(await changeColumnIdInFlows(space, "shoot/shots.table.html", "take", "shot", true)).toEqual([
      "shoot/write.flow.html",
    ]);
    expect(graphOf("shoot/write.flow.html").nodes[0].config).toEqual({
      folderPath: "takes/",
      tablePath: "shots.table.html",
      columns: [{ ...COLUMNS[0], id: "shot" }, COLUMNS[1]],
      card: [{ field: "shot", columns: 2 }, { heading: "Notes" }, { field: "note" }],
      smallCard: [{ title: true }, { field: "shot" }],
    });
  });
});
