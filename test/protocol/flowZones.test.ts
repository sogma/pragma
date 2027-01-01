import { describe, expect, it, vi } from "vitest";
import { agentModelRef } from "../../src/protocol/agentSetup.ts";
import type { FlowReadResult } from "../../src/protocol/api.ts";
import { analyzeFlow, prepareRun } from "../../src/protocol/flowCompile.ts";
import { columnAddresses, type NodeExecutionContext } from "../../src/protocol/flowExecutors.ts";
import {
  columnCapabilityOfKey,
  FOR_EACH_END_SLOTS,
  GET_FIELD_SLOTS,
  pathClasses,
  pathColumns,
  refusesWire,
  rowColumnUses,
  runCapabilities,
} from "../../src/protocol/flowNodes.ts";
import { BUILT_IN_NODES, type FlowNodeEntry, type FlowNodeRegistry } from "../../src/protocol/flowRegistry.ts";
import { runFlow, runPrepared } from "../../src/protocol/flowRuntime.ts";
import { flowZones, itemWord, zonePartners, zoneProblems } from "../../src/protocol/flowZones.ts";
import type { MediaGraph } from "../../src/protocol/mediaValue.ts";
import {
  type FlowCapabilityDeclaration,
  type FlowEdgeInstance,
  type FlowGraph,
  type FlowNodeInstance,
  flowCapabilityKey,
  type TableColumn,
} from "../../src/protocol/types.ts";

type Read = NodeExecutionContext["access"]["read"];

function context(read: Read, overrides: Partial<NodeExecutionContext> = {}): NodeExecutionContext {
  return {
    flowPath: "t.flow.html",
    access: {
      read,
      write: vi.fn(),
      addRow: vi.fn(),
      updateRow: vi.fn(),
      addToNote: vi.fn(),
      generate: vi.fn(async () => ({ reply: "made", model: "m" })),
      generateOptions: vi.fn(),
      generateObjects: vi.fn(),
      writeTable: vi.fn(),
      saveImage: vi.fn(),
      generateImage: vi.fn(),
      classRows: vi.fn(),
      matchDocuments: vi.fn(),
      generateVideo: vi.fn(),
    },
    decodeImageDimensions: async () => ({ width: 1, height: 1 }),
    pickedImages: new Map(),
    ensureCapability: vi.fn(async () => true),
    beginLlmActivity: vi.fn(),
    endLlmActivity: vi.fn(),
    scopes: async () => new Set<string>(),
    clock: { year: 2026, month: 11, day: 27, hour: 9, minute: 0, second: 0, offset: 0 },
    ...overrides,
  };
}

const node = (id: string, type: string, config: Record<string, unknown> = {}): FlowNodeInstance => ({
  id,
  type,
  position: { x: 0, y: 0 },
  config,
});

const wire = (source: string, sourcePort: string, target: string, targetPort: string): FlowEdgeInstance => ({
  id: `${source}.${sourcePort}>${target}.${targetPort}`,
  source,
  sourcePort,
  target,
  targetPort,
});

const COLUMNS: TableColumn[] = [
  { id: "title", type: "text", label: "Title" },
  { id: "note", type: "path", label: "Note" },
];

function shots(titles: string[]): FlowReadResult {
  return {
    kind: "table",
    columns: COLUMNS,
    rows: titles.map((title) => ({ values: { title, note: `notes/${title.toLowerCase()}.md` } })),
  };
}

// A note per row, read from the path its Note column holds.
function reads(titles: string[], missing?: string): Read {
  return vi.fn(async (_kind: string, _flow: string, target: string): Promise<FlowReadResult> => {
    if (target.endsWith("shots.table.html")) return shots(titles);
    if (missing && target.endsWith(`${missing}.md`)) throw new Error("no such note");
    return { kind: "text", content: `# ${target.split("/").pop()}` };
  }) as Read;
}

// Load Table → For Each → a Get Field of `field1Key` → For Each End → Join Text.
function zone(
  field: string,
  between: { nodes: FlowNodeInstance[]; edges: FlowEdgeInstance[] } = { nodes: [], edges: [] },
) {
  const last = between.nodes.at(-1);
  return {
    nodes: [
      node("rows", "loadTableRows", { tablePath: "shots.table.html" }),
      node("each", "forEach"),
      node("field", "getField", { field1Key: field }),
      ...between.nodes,
      node("end", "forEachEnd", { forEach: "each" }),
      node("join", "joinText", { separator: ", " }),
    ],
    edges: [
      wire("rows", "rows", "each", "list"),
      wire("each", "item", "field", "object"),
      ...between.edges,
      ...(last ? [] : [wire("field", "field_1", "end", "value_1")]),
      wire("end", "list_1", "join", "list"),
    ],
  } satisfies FlowGraph;
}

function runWithRegistry(graph: FlowGraph, registry: FlowNodeRegistry) {
  const prepared = prepareRun(analyzeFlow(graph, registry), { flowPath: "t.flow.html", target: { kind: "all" } });
  return runPrepared(prepared, context(reads(["A", "B"])));
}

const loadNote = {
  nodes: [node("load", "loadNote")],
  edges: [wire("field", "field_1", "load", "path"), wire("load", "raw", "end", "value_1")],
};

describe("a For Each zone", () => {
  it("keeps choices in row order and leaves skipped items out of every connected collection", async () => {
    const graph = zone("title", {
      nodes: [node("choice", "selectItem", { allowSkip: "true" }), node("picked", "getField", { field1Key: "title" })],
      edges: [
        wire("rows", "rows", "choice", "list"),
        wire("field", "field_1", "choice", "question"),
        wire("choice", "item", "picked", "object"),
        wire("picked", "field_1", "end", "value_1"),
        wire("field", "field_1", "end", "value_2"),
      ],
    });
    const calls: string[] = [];
    const result = await runFlow(
      graph,
      context(reads(["A", "B", "C"]), {
        selectItem: async ({ question }) => {
          calls.push(question);
          return question === "A" ? 2 : 0;
        },
      }),
    );
    expect(calls).toEqual(["A", "B", "C"]);
    expect([...result.errors]).toEqual([]);
    expect(result.outputs.get("end")).toEqual({
      list_1: { type: "object", value: ["B"] },
      list_2: { type: "object", value: ["A"] },
    });
    expect(result.outputs.has("picked")).toBe(false);
    expect(result.outputs.get("choice")?.selected).toEqual({ type: "boolean", value: false });
  });

  it("runs the nodes between For Each and its End once per item, collecting in item order", async () => {
    const result = await runFlow(zone("title"), context(reads(["Opening", "Kite", "Walk"])));

    expect(result.errors.size).toBe(0);
    expect(result.outputs.get("end")?.list_1).toEqual({ type: "object", value: ["Opening", "Kite", "Walk"] });
    expect(result.outputs.get("join")?.text).toEqual({ type: "text", value: "Opening, Kite, Walk" });
    expect(result.zones?.get("each")?.items).toHaveLength(3);
  });

  it("numbers each item from 1", async () => {
    const graph = zone("title");
    graph.nodes.push(node("number", "numberToText"));
    graph.edges.push(wire("each", "index", "number", "number"), wire("number", "text", "end", "value_2"));
    const result = await runFlow(graph, context(reads(["A", "B", "C"])));
    expect(result.outputs.get("end")?.list_2).toEqual({ type: "object", value: ["1", "2", "3"] });
  });

  it("finds its nodes from the wires, stopping at its End", () => {
    const graph = zone("note", loadNote);
    expect([...(flowZones(graph).get("each")?.members ?? [])].sort()).toEqual(["field", "load"]);
    expect(flowZones(graph).get("each")?.end).toBe("end");
  });

  it("drops a failed item from every list and runs the rest, naming the failed row on the node", async () => {
    const report = vi.fn();
    const result = await runFlow(zone("note", loadNote), context(reads(["A", "B", "C"], "b"), { report }));

    expect(result.outputs.get("end")?.list_1).toEqual({ type: "object", value: ["# a.md", "# c.md"] });
    expect(result.errors.get("load")).toBe("Row 2: no such note");
    expect(result.errors.has("end")).toBe(false);
    expect(result.errors.has("field")).toBe(false);
    expect(report).toHaveBeenCalledWith("end", ["2 of 3 rows; row 2 failed"]);
  });

  // Each row's Get Field of a column the Table lacks fails; Write Note
  // takes its text from the Get Field that ran before it, beside the failure.
  it("starts no other node of an item once one of its nodes failed, keeping what ran before", async () => {
    const graph: FlowGraph = {
      nodes: [
        node("rows", "loadTableRows", { tablePath: "shots.table.html" }),
        node("each", "forEach"),
        node("title", "getField", { field1Key: "title" }),
        node("gone", "getField", { field1Key: "gone" }),
        node("save", "writeNote", { notePath: "notes/out.md" }),
        node("end", "forEachEnd", { forEach: "each" }),
      ],
      edges: [
        wire("rows", "rows", "each", "list"),
        wire("each", "item", "title", "object"),
        wire("each", "item", "gone", "object"),
        wire("title", "field_1", "save", "text"),
        wire("gone", "field_1", "end", "value_1"),
      ],
    };
    const run = context(reads(["A", "B"]));
    const result = await runFlow(graph, run);

    expect(run.access.write).not.toHaveBeenCalled();
    expect(result.errors.get("gone")).toMatch(/^Row 1: No field "gone"/);
    const items = result.zones?.get("each")?.items ?? [];
    expect(items.map((item) => item?.outputs.get("title")?.field_1)).toEqual([
      { type: "text", value: "A" },
      { type: "text", value: "B" },
    ]);
    expect(items.map((item) => [item?.reasons.get("gone"), item?.reasons.get("save")])).toEqual([
      ["node", "stopped"],
      ["node", "stopped"],
    ]);
  });

  it("gives an empty list for an empty list, and runs what its End feeds", async () => {
    const report = vi.fn();
    const result = await runFlow(zone("title"), context(reads([]), { report }));

    expect(result.errors.size).toBe(0);
    expect(result.skipped.size).toBe(0);
    expect(result.outputs.get("end")?.list_1).toEqual({ type: "object", value: [] });
    expect(result.outputs.get("join")?.text).toEqual({ type: "text", value: "" });
    expect(report).toHaveBeenCalledWith("end", ["No rows"]);
  });

  it("gives nothing when every item failed, and skips what its End feeds", async () => {
    const report = vi.fn();
    const read = vi.fn(async (_kind: string, _flow: string, target: string): Promise<FlowReadResult> => {
      if (target.endsWith("shots.table.html")) return shots(["A", "B"]);
      throw new Error("no such note");
    }) as Read;
    const result = await runFlow(zone("note", loadNote), context(read, { report }));

    expect(result.errors.get("load")).toMatch(/^Row \d: no such note$/);
    expect(result.errors.has("end")).toBe(false);
    expect(result.outputs.has("end")).toBe(false);
    expect(result.skipped.get("join")).toBe("end");
    expect(report).toHaveBeenCalledWith("end", ["0 of 2 rows; rows 1 and 2 failed"]);
  });

  it("runs at most four items side by side", async () => {
    let going = 0;
    let most = 0;
    const read = vi.fn(async (_kind: string, _flow: string, target: string): Promise<FlowReadResult> => {
      if (target.endsWith("shots.table.html")) return shots(["A", "B", "C", "D", "E", "F"]);
      going++;
      most = Math.max(most, going);
      await new Promise((resolve) => setTimeout(resolve, 5));
      going--;
      return { kind: "text", content: "# x" };
    }) as Read;
    const result = await runFlow(zone("note", loadNote), context(read));

    expect(most).toBe(4);
    expect(result.outputs.get("end")?.list_1).toEqual({ type: "object", value: Array(6).fill("# x") });
  });

  it("gives an item only its own outputs, never another item's for an output its node left out", async () => {
    // Row 1's optional image is blank, and its note's read holds it back
    // until row 2's image has loaded.
    const read = vi.fn(async (_kind: string, _flow: string, target: string): Promise<FlowReadResult> => {
      if (target.endsWith("shots.table.html")) {
        return {
          kind: "table",
          columns: COLUMNS,
          rows: [
            { values: { title: "", note: "notes/slow.md" } },
            { values: { title: "B.png", note: "notes/fast.md" } },
          ],
        };
      }
      if (target.endsWith("B.png")) return { kind: "image", mediaType: "image/png", data: "" };
      if (target.endsWith("slow.md")) await new Promise((resolve) => setTimeout(resolve, 30));
      return { kind: "text", content: target.endsWith("slow.md") ? "slow" : "fast" };
    }) as Read;
    const graph: FlowGraph = {
      nodes: [
        node("rows", "loadTableRows", { tablePath: "shots.table.html" }),
        node("each", "forEach"),
        node("noteField", "getField", { field1Key: "note" }),
        node("imageField", "getField", { field1Key: "title" }),
        node("note", "loadNote"),
        node("image", "loadImage", { optional: "true" }),
        node("both", "joinText", { separator: "+" }),
        node("end", "forEachEnd", { forEach: "each" }),
      ],
      edges: [
        wire("rows", "rows", "each", "list"),
        wire("each", "item", "noteField", "object"),
        wire("each", "item", "imageField", "object"),
        wire("noteField", "field_1", "note", "path"),
        wire("imageField", "field_1", "image", "path"),
        wire("image", "name", "both", "text_1"),
        wire("note", "raw", "both", "text_2"),
        wire("both", "text", "end", "value_1"),
      ],
    };
    const result = await runFlow(graph, context(read));

    expect(result.errors.size).toBe(0);
    expect(result.outputs.get("end")?.list_1).toEqual({ type: "object", value: ["slow", "B+fast"] });
  });

  it("fails For Each without a list, and every node it owns with it", async () => {
    const graph = zone("title");
    graph.edges = graph.edges.filter((edge) => edge.target !== "each");
    const result = await runFlow(graph, context(reads(["A"])));
    expect(result.errors.get("each")).toBe("For Each needs a list. Wire one into it, such as Load Table's rows.");
    expect(result.errors.get("field")).toBe('upstream node "each" failed');
    expect(result.errors.get("end")).toBe('upstream node "each" failed');
    expect(result.errors.get("join")).toBe('upstream node "end" failed');
  });
});

describe("For Each End's ways", () => {
  // Load Table → For Each → Get Field of title and note → For Each End, its
  // slot 1 from the title and handed on `collect`'s way into `into`, its
  // slot 2 a list of the notes the note column names, joined with ", ".
  function collected(collect: string, into: FlowNodeInstance, intoPort: string): FlowGraph {
    return {
      nodes: [
        node("rows", "loadTableRows", { tablePath: "shots.table.html" }),
        node("each", "forEach"),
        node("field", "getField", { field1Key: "title", field2Key: "note" }),
        node("load", "loadNote"),
        node("end", "forEachEnd", { forEach: "each", value1Name: "duration", value1Collect: collect }),
        into,
        node("join", "joinText", { separator: ", " }),
      ],
      edges: [
        wire("rows", "rows", "each", "list"),
        wire("each", "item", "field", "object"),
        wire("field", "field_1", "end", "value_1"),
        wire("field", "field_2", "load", "path"),
        wire("load", "raw", "end", "value_2"),
        wire("end", "list_1", into.id, intoPort),
        wire("end", "list_2", "join", "list"),
      ],
    };
  }

  it("takes the End's pins and collection mode from the host and fails if the group is absent", async () => {
    const graph = {
      nodes: [
        node("rows", "loadTableRows", { tablePath: "shots.table.html" }),
        node("each", "forEach"),
        node("field", "getField", { field1Key: "title" }),
        node("end", "forEachEnd", { forEach: "each", mode: "join" }),
      ],
      edges: [
        wire("rows", "rows", "each", "list"),
        wire("each", "item", "field", "object"),
        wire("field", "field_1", "end", "piece"),
      ],
    };
    const run = (forEachEnd: FlowNodeEntry) => runWithRegistry(graph, { ...BUILT_IN_NODES, forEachEnd });
    const end: FlowNodeEntry = {
      ...BUILT_IN_NODES.forEachEnd,
      portsFrom: undefined,
      inputs: [{ id: "piece", label: "piece", type: "text" }],
      outputs: [{ id: "whole", label: "whole", type: "text" }],
      configKeys: ["forEach", "mode"],
      slotGroups: [
        { ...FOR_EACH_END_SLOTS, max: 1, portId: () => "piece", outputId: () => "whole", collectKey: () => "mode" },
      ],
    };
    expect((await run(end)).outputs.get("end")?.whole).toEqual({ type: "text", value: "AB" });
    const missing = await run({ ...end, slotGroups: undefined });
    expect(missing.reasons.get("end")).toBe("node");
    expect(missing.errors.get("end")).toBe("For Each End has no collection slots.");
  });

  it("sums a slot's texts as decimal numbers, white space around them allowed", async () => {
    const graph = collected("sum", node("number", "numberToText"), "number");
    const result = await runFlow(graph, context(reads(["3", " 2.5", "-1 "])));
    expect(result.errors.size).toBe(0);
    expect(result.outputs.get("end")?.list_1).toEqual({ type: "number", value: 4.5 });
    expect(result.outputs.get("number")?.text).toEqual({ type: "text", value: "4.5" });
  });

  it("gives an empty text where it joins or takes the last and 0 where it sums, for an empty list", async () => {
    for (const collect of ["join", "last"]) {
      const result = await runFlow(collected(collect, node("show", "showText"), "text"), context(reads([])));
      expect(result.errors.size).toBe(0);
      expect(result.outputs.get("end")?.list_1).toEqual({ type: "text", value: "" });
    }

    const summed = await runFlow(collected("sum", node("number", "numberToText"), "number"), context(reads([])));
    expect(summed.errors.size).toBe(0);
    expect(summed.outputs.get("end")?.list_1).toEqual({ type: "number", value: 0 });
    expect(summed.outputs.get("number")?.text).toEqual({ type: "text", value: "0" });
    expect(summed.outputs.get("join")?.text).toEqual({ type: "text", value: "" });
  });

  it("fails a sum alone when an item failed: what it feeds fails, and the End's other slots go on", async () => {
    const graph = collected("sum", node("number", "numberToText"), "number");
    const result = await runFlow(graph, context(reads(["3", "2", "4"], "2")));

    expect(result.errors.get("load")).toBe("Row 2: no such note");
    expect(result.errors.has("end")).toBe(false);
    expect(result.outputs.get("end")?.list_1).toBeUndefined();
    expect(result.outputFailures?.get("end")).toBe("Row 2 failed, so duration isn't summed");
    expect(result.errors.get("number")).toBe(`upstream node "end" failed: row 2 failed, so duration isn't summed`);
    expect(result.outputs.get("join")?.text).toEqual({ type: "text", value: "# 3.md, # 4.md" });
  });

  it("fails a sum on a text that isn't a number, naming its row", async () => {
    const graph = collected("sum", node("number", "numberToText"), "number");
    const result = await runFlow(graph, context(reads(["3", "2s", "4"])));

    expect(result.errors.get("number")).toBe(
      `upstream node "end" failed: row 2's duration is "2s", not a number, so duration isn't summed`,
    );
    expect(result.outputs.get("join")?.text).toEqual({ type: "text", value: "# 3.md, # 2s.md, # 4.md" });
  });

  it("fails only the sum when a decimal input overflows", async () => {
    const graph = collected("sum", node("number", "numberToText"), "number");
    const result = await runFlow(graph, context(reads(["3", "9".repeat(309)])));
    expect(result.outputs.get("end")?.list_1).toBeUndefined();
    expect(result.outputFailures?.get("end")).toContain("Row 2's duration");
    expect(result.outputs.has("join")).toBe(true);
  });
});

describe("a zone with a Generate node", () => {
  // Each row's field reaches the model through a Prompt.
  const generating = {
    nodes: [node("ask", "prompt"), node("gen", "generateText")],
    edges: [
      wire("field", "field_1", "ask", "text"),
      wire("ask", "prompt", "gen", "prompt"),
      wire("gen", "text", "end", "value_1"),
    ],
  };

  it("runs one row, then asks before the rest; Stop ends the run with nothing after the zone", async () => {
    const confirmRest = vi.fn(async () => false);
    const ctx = context(reads(["A", "B", "C"]), { confirmRest });
    const result = await runFlow(zone("title", generating), ctx);

    expect(ctx.access.generate).toHaveBeenCalledTimes(1);
    expect(confirmRest).toHaveBeenCalledWith({ forEach: "each", done: 1, rest: 2, word: "Row", files: [] });
    expect(result.zones?.get("each")?.stopped).toBe(true);
    expect(result.zones?.get("each")?.items.filter(Boolean)).toHaveLength(1);
    expect(result.skipped.get("end")).toBe("each");
    expect(result.skipped.get("join")).toBe("each");
    expect(result.errors.size).toBe(0);
  });

  it("asks nobody when no one is present, and runs every row", async () => {
    const ctx = context(reads(["A", "B", "C"]));
    await runFlow(zone("title", generating), ctx);
    expect(ctx.access.generate).toHaveBeenCalledTimes(3);
  });

  // In a Generate of the Join Text after the End, the only run that holds one.
  it("counts a row answered from memory as no generation", async () => {
    const graph = zone("title", generating);
    let first: string | undefined;
    const recall = (_id: string, fingerprint: string) => {
      first ??= fingerprint;
      return fingerprint === first ? { text: { type: "text" as const, value: "held" } } : undefined;
    };
    const confirmRest = vi.fn(async () => true);
    const ctx = context(reads(["A", "B", "C"]), { confirmRest });
    const prepared = prepareRun(analyzeFlow(graph), {
      flowPath: ctx.flowPath,
      target: { kind: "node", nodeId: "join" },
    });
    if (!prepared) throw new Error("a Generate of the Join Text runs nothing");
    await runPrepared(prepared, ctx, undefined, recall);
    expect(confirmRest).toHaveBeenCalledWith({ forEach: "each", done: 2, rest: 1, word: "Row", files: [] });
  });

  it("skips recall for just the items whose wire asks for Claude Code", async () => {
    const graph = zone("title", {
      ...generating,
      edges: [...generating.edges, wire("field", "field_1", "gen", "model")],
    });
    const ctx = context(reads([agentModelRef("claude-subscription", "opus"), "local/m"]));
    const prepared = prepareRun(analyzeFlow(graph), {
      flowPath: ctx.flowPath,
      target: { kind: "node", nodeId: "join" },
    });
    if (!prepared) throw new Error("a Generate of the Join Text runs nothing");
    const ran = await runPrepared(prepared, ctx, undefined, () => ({ text: { type: "text", value: "held" } }));
    expect(ctx.access.generate).toHaveBeenCalledTimes(1);
    expect(ran.outputs.get("join")?.text).toEqual({ type: "text", value: "made, held" });
  });

  it("asks with the files the row's Generate nodes made", async () => {
    const graph = zone("title", {
      nodes: [node("ask", "prompt"), node("gen", "generateImage", { outputFolderPath: "renders" })],
      edges: [
        wire("field", "field_1", "ask", "text"),
        wire("ask", "prompt", "gen", "prompt"),
        wire("gen", "path", "end", "value_1"),
      ],
    });
    const generateImage = vi.fn(async () => ({
      path: "renders/A.png",
      image: { mediaType: "image/png" as const, data: "" },
      model: "m",
      take: "1",
      warnings: [],
    }));
    const confirmRest = vi.fn(async () => false);
    const ctx = context(reads(["A", "B"]), { confirmRest });
    ctx.access.generateImage = generateImage as never;
    await runFlow(graph, ctx);
    expect(confirmRest).toHaveBeenCalledWith(expect.objectContaining({ done: 1, rest: 1, files: ["/renders/A.png"] }));
  });
});

// Numbered names must follow the list, whatever order its images are made in.
describe("Save Image in a zone", () => {
  const titles = ["A", "B", "C", "D", "E", "F"];
  const graph = zone("title", {
    nodes: [
      node("ask", "prompt"),
      node("make", "generateImage", { outputFolderPath: "renders" }),
      node("save", "saveImage", { folderPath: "out", name: "shot" }),
    ],
    edges: [
      wire("field", "field_1", "ask", "text"),
      wire("ask", "prompt", "make", "prompt"),
      wire("make", "image", "save", "image"),
      wire("save", "path", "end", "value_1"),
    ],
  });
  // Every image takes longer than the one after it.
  const slowFirst = (saved: string[], failing?: string) => {
    const host = context(reads(titles));
    host.access.generateImage = vi.fn(async (_kind, _flow, { prompt }) => {
      await new Promise((resolve) => setTimeout(resolve, 5 * (titles.length - titles.indexOf(prompt))));
      if (prompt === failing) throw new Error("no credits");
      const image = { mediaType: "image/png", data: btoa(prompt) };
      return { image, path: `renders/${prompt}.png`, model: "m", take: 1, reused: false, warnings: [] };
    });
    host.access.saveImage = vi.fn(async (_kind: string, _flow: string, { image }: { image: MediaGraph }) => {
      const part = Object.values(image.parts)[0];
      saved.push(atob("data" in part ? (part.data ?? "") : ""));
      return { path: `out/shot_${saved.length}.png`, kept: false };
    });
    return host;
  };

  it("saves the items in the list's order, and gives their paths in it", async () => {
    const saved: string[] = [];
    const { outputs, errors } = await runFlow(graph, slowFirst(saved));
    expect(errors.size).toBe(0);
    expect(saved).toEqual(titles);
    expect(outputs.get("join")?.text).toEqual({
      type: "text",
      value: titles.map((_, index) => `/out/shot_${index + 1}.png`).join(", "),
    });
  });

  it("goes on past an item that failed before it got there", async () => {
    const saved: string[] = [];
    const { errors } = await runFlow(graph, slowFirst(saved, "B"));
    expect(saved).toEqual(["A", "C", "D", "E", "F"]);
    expect(errors.get("make")).toBe("Row 2: no credits");
  });

  it("ends with a run that is stopped while items wait their turn", async () => {
    const saved: string[] = [];
    const host = slowFirst(saved);
    const stop = new AbortController();
    host.signal = stop.signal;
    host.access.saveImage = vi.fn(async () => {
      stop.abort(new Error("stopped"));
      return { path: "out/shot.png", kept: false };
    });
    await runFlow(graph, host);
    expect(host.access.saveImage).toHaveBeenCalledOnce();
  });
});

describe("a zone a run can't run", () => {
  it("stops before a cycle in the zone can send empty text to a writer after the End", async () => {
    const graph = zone("title", {
      nodes: [node("a", "joinText"), node("b", "joinText")],
      edges: [
        wire("field", "field_1", "a", "text_1"),
        wire("a", "text", "b", "text_1"),
        wire("b", "text", "a", "text_2"),
        wire("b", "text", "end", "value_1"),
      ],
    });
    graph.nodes.push(node("save", "writeNote", { notePath: "out.md" }));
    graph.edges.push(wire("join", "text", "save", "text"));
    const run = context(reads(["A", "B"]));
    const result = await runFlow(graph, run);
    expect(result.reasons.get("a")).toBe("loop");
    expect(result.reasons.get("b")).toBe("loop");
    expect(result.outputs.has("end")).toBe(false);
    expect(run.access.write).not.toHaveBeenCalled();
  });

  it("fails a For Each whose zone holds another", async () => {
    const graph = zone("title");
    graph.nodes.push(node("inner", "forEach"), node("innerEnd", "forEachEnd", { forEach: "inner" }));
    graph.edges.push(wire("field", "field_1", "inner", "list"));
    const zones = flowZones(graph);
    expect(zoneProblems(graph, zones).get("each")).toBe(
      `Its zone holds "inner", and one For Each can't run inside another.`,
    );
    const result = await runFlow(graph, context(reads(["A"])));
    expect(result.errors.get("each")).toBe(`Its zone holds "inner", and one For Each can't run inside another.`);
    expect(result.errors.get("end")).toBe('upstream node "each" failed');
  });

  it("fails a For Each or End whose type the host's registry lacks, as an unknown node", async () => {
    const graph = zone("title");
    const run = (without: string) => {
      const { [without]: _, ...registry } = BUILT_IN_NODES;
      return runWithRegistry(graph, registry);
    };
    expect((await runFlow(graph, context(reads(["A", "B"])))).errors.size).toBe(0);

    const noEnd = await run("forEachEnd");
    expect(noEnd.errors.get("end")).toBe('unknown node type "forEachEnd"');
    expect(noEnd.reasons.get("end")).toBe("unknownType");
    expect(noEnd.outputs.has("end")).toBe(false);
    expect(noEnd.errors.get("join")).toBe('upstream node "end" failed');

    const noForEach = await run("forEach");
    expect(noForEach.errors.get("each")).toBe('unknown node type "forEach"');
    expect(noForEach.outputs.has("each")).toBe(false);
    expect(noForEach.outputs.has("field")).toBe(false);
  });

  it("runs past a wire from its item to a node the Flow doesn't have, holding no such node", async () => {
    const graph = zone("title");
    graph.edges.push(wire("each", "item", "gone", "object"));
    const result = await runFlow(graph, context(reads(["A", "B"])));

    expect(flowZones(graph).get("each")?.members.has("gone")).toBe(false);
    expect(result.errors.size).toBe(0);
    expect(result.outputs.get("join")?.text).toEqual({ type: "text", value: "A, B" });
  });

  it("fails an End naming no For Each", async () => {
    const graph: FlowGraph = { nodes: [node("end", "forEachEnd", { forEach: "gone" })], edges: [] };
    const result = await runFlow(graph, context(reads([])));
    expect(result.errors.get("end")).toBe("Its For Each is gone. Add For Each again, which brings its own End.");
  });
});

describe("a column grant", () => {
  const imageZone = (rowsConfig: Record<string, unknown>, field: string, target = "loadImage") => ({
    nodes: [
      node("rows", "loadTableRows", rowsConfig),
      node("each", "forEach"),
      node("field", "getField", { field1Key: field }),
      node("use", target),
    ],
    edges: [
      wire("rows", "rows", "each", "list"),
      wire("each", "item", "field", "object"),
      wire("field", "field_1", "use", "path"),
    ],
  });

  it("is asked for up front for a path a column hands straight to a node, keyed by Table and column", () => {
    const needs = runCapabilities(imageZone({ tablePath: "shots.table.html" }, "image"), "t.flow.html");
    expect(needs).toEqual([
      { nodeId: "rows", capability: { type: "readFile", path: "space:shots.table.html" } },
      { nodeId: "use", capability: { type: "readColumn", path: "space:shots.table.html", column: "image" } },
    ]);
    expect(flowCapabilityKey(needs[1].capability)).toBe("readColumn:space:shots.table.html#image");
  });

  it("uses the host's field mapping when identifying the column feeding a path", () => {
    const graph = imageZone({ tablePath: "s.table.html" }, "image");
    const getField = {
      ...BUILT_IN_NODES.getField,
      slotGroups: [{ ...GET_FIELD_SLOTS, configKey: (slot: number) => `column${slot}` }],
    };
    const registry = { ...BUILT_IN_NODES, getField };
    expect(pathColumns(graph, undefined, registry).size).toBe(0);
    const field = graph.nodes.find((node) => node.id === "field");
    if (!field) throw new Error("Missing field");
    field.config.column1 = "cover";
    expect(pathColumns(graph, undefined, registry).get("use")?.column).toBe("cover");
  });

  it("covers writes the same way, but not a folder written into", () => {
    expect(pathColumns(imageZone({ tablePath: "s.table.html" }, "out", "writeNote")).get("use")).toEqual({
      type: "writeColumn",
      path: "s.table.html",
      column: "out",
    });
    expect(pathColumns(imageZone({ tablePath: "s.table.html" }, "out", "writeFolderNote")).size).toBe(0);
  });

  it("names no column for a Table the graph doesn't name, or a key that isn't a column id", () => {
    const wiredTable = imageZone({}, "image");
    wiredTable.nodes.push(node("src", "prompt", { text: "s.table.html" }));
    wiredTable.edges.push(wire("src", "text", "rows", "path"));
    expect(pathColumns(wiredTable).size).toBe(0);
    expect(pathColumns(imageZone({ tablePath: "s.table.html" }, "Image")).size).toBe(0);
  });

  it("is what the node asks for in place of each file's", async () => {
    const graph = zone("note", loadNote);
    const ensureCapability = vi.fn(async (_capability: FlowCapabilityDeclaration) => true);
    await runFlow(graph, context(reads(["A", "B"]), { ensureCapability }));
    const asked = ensureCapability.mock.calls.map(([capability]) => flowCapabilityKey(capability));
    expect(asked).toEqual([
      "readFile:shots.table.html",
      "readColumn:space:shots.table.html#note",
      "readColumn:space:shots.table.html#note",
    ]);
  });

  it("reaches the files the column names, read as a run hands them on", () => {
    const file = {
      columns: [
        { id: "image", type: "media" as const, label: "Image" },
        { id: "title", type: "text" as const, label: "Title" },
      ],
      rows: [{ values: { image: "a.png", title: "x.md" } }, { values: { image: "", title: "" } }],
    };
    expect([...columnAddresses("flows/t.flow.html", "space:shots/s.table.html", file, "image")]).toEqual([
      "space:shots/a.png",
    ]);
    expect([...columnAddresses("flows/t.flow.html", "space:shots/s.table.html", file, "title")]).toEqual([
      "space:flows/x.md",
    ]);
    // A cell is a link, and the text a column hands on is read as written.
    file.rows = [{ values: { image: "50%2525%20%233.png", title: "50%25 #3.md" } }];
    expect([...columnAddresses("flows/t.flow.html", "space:shots/s.table.html", file, "image")]).toEqual([
      "space:shots/50%25 #3.png",
    ]);
    expect([...columnAddresses("flows/t.flow.html", "space:shots/s.table.html", file, "title")]).toEqual([
      "space:flows/50%25 #3.md",
    ]);
    expect(columnAddresses("t.flow.html", "space:s.table.html", file, "gone").size).toBe(0);
  });
});

describe("Join Text's list", () => {
  it("fails on a list holding anything but texts", async () => {
    const graph = zone("title");
    graph.edges = graph.edges.map((edge) => (edge.target === "join" ? wire("rows", "rows", "join", "list") : edge));
    const result = await runFlow(graph, context(reads(["A"])));
    expect(result.errors.get("join")).toBe("Join Text joins texts, and item 1 of its list isn't one.");
  });
});

describe("the wires an editor refuses around a zone", () => {
  const graph = () => zone("title");

  it("refuses a wire from inside a zone into a node after its End", () => {
    expect(refusesWire(graph(), "field", "join", "text_1")).toBe(true);
  });

  it("refuses a wire that puts another For Each inside the zone", () => {
    const nested = graph();
    nested.nodes.push(node("inner", "forEach"));
    expect(refusesWire(nested, "field", "inner", "list")).toBe(true);
  });

  it("takes a wire that brings a free node into the zone, and still refuses a loop", () => {
    const free = graph();
    free.nodes.push(node("show", "showText"));
    expect(refusesWire(free, "field", "show", "text")).toBe(false);
    expect(refusesWire(free, "end", "field", "object")).toBe(true);
  });

  it("judges a wire without the one it replaces in that input", () => {
    const two: FlowGraph = {
      nodes: [
        node("a", "forEach"),
        node("aEnd", "forEachEnd", { forEach: "a" }),
        node("b", "forEach"),
        node("bEnd", "forEachEnd", { forEach: "b" }),
        node("get", "getField", { field1Key: "title" }),
      ],
      edges: [wire("a", "item", "get", "object")],
    };
    expect(refusesWire(two, "b", "get", "object")).toBe(false);
    expect(refusesWire(two, "b", "get", "other")).toBe(true);
  });

  it("pairs a For Each with its End, from either one", () => {
    expect(zonePartners(graph(), "each")).toEqual(["end"]);
    expect(zonePartners(graph(), "end")).toEqual(["each"]);
    expect(zonePartners(graph(), "field")).toEqual([]);
  });
});

describe("a column grant from a toolkit's Table", () => {
  const buttonZone = () => ({
    nodes: [
      node("click", "button"),
      node("each", "forEach"),
      node("field", "getField", { field1Key: "image" }),
      node("use", "loadImage"),
    ],
    edges: [
      wire("click", "selected_rows", "each", "list"),
      wire("each", "item", "field", "object"),
      wire("field", "field_1", "use", "path"),
    ],
  });

  it("is asked for the Table the toolkit runs in, and names none without one", () => {
    expect(pathColumns(buttonZone()).size).toBe(0);
    expect(runCapabilities(buttonZone(), "t.flow.html", undefined, "space:shots.table.html")).toEqual([
      { nodeId: "click", capability: { type: "readCurrentDocument" } },
      { nodeId: "use", capability: { type: "readColumn", path: "space:shots.table.html", column: "image" } },
    ]);
  });

  it("counts a Button's selected rows as rows", () => {
    expect(itemWord(buttonZone(), "each")).toBe("row");
  });

  it("names the column and its access a host accepts, whichever Table it is", () => {
    expect(rowColumnUses(buttonZone())).toEqual([{ access: "read", column: "image" }]);
    expect(rowColumnUses(zone("note", loadNote))).toEqual([]);
  });

  it("reads a column key back, refusing one that isn't a column id or spelled otherwise", () => {
    expect(columnCapabilityOfKey("readColumn:space:a#b.table.html#image")).toEqual({
      type: "readColumn",
      path: "space:a#b.table.html",
      column: "image",
    });
    for (const key of ["readColumn:space:s.table.html#Image", "readFile:space:s.table.html#image", "readColumn:x"]) {
      expect(columnCapabilityOfKey(key), key).toBeUndefined();
    }
  });
});

describe("a Class's grant over the notes its Load Class hands on", () => {
  const classZone = (field: string, target = "loadNote") => ({
    nodes: [
      node("class", "loadClass", { classPath: "lina.class.html" }),
      node("each", "forEach"),
      node("field", "getField", { field1Key: field }),
      node("use", target),
    ],
    edges: [
      wire("class", "rows", "each", "list"),
      wire("each", "item", "field", "object"),
      wire("field", "field_1", "use", "path"),
    ],
  });

  it("is asked for a note a zone's item names by file.path, keyed as the Class's own grant", () => {
    const needs = runCapabilities(classZone("file.path"), "tools/t.flow.html");
    expect(needs).toEqual([
      { nodeId: "class", capability: { type: "readClass", path: "space:tools/lina.class.html" } },
      { nodeId: "use", capability: { type: "readClass", path: "space:tools/lina.class.html" } },
    ]);
  });

  it("covers a Load Class's path and a Get Field on its row, but no other key, write or replaced Class", () => {
    const straight: FlowGraph = {
      nodes: [node("class", "loadClass", { classPath: "c.class.html" }), node("use", "loadImage")],
      edges: [wire("class", "path", "use", "path")],
    };
    expect(pathClasses(straight).get("use")).toEqual({ type: "readClass", path: "c.class.html" });
    const onRow: FlowGraph = {
      nodes: [...straight.nodes, node("field", "getField", { field1Key: "file.path" })],
      edges: [wire("class", "row", "field", "object"), wire("field", "field_1", "use", "path")],
    };
    expect(pathClasses(onRow).get("use")).toEqual({ type: "readClass", path: "c.class.html" });

    expect(pathClasses(classZone("cover")).size).toBe(0);
    expect(pathClasses(classZone("file.path", "writeNote")).size).toBe(0);
    const replaced = classZone("file.path");
    replaced.nodes.push(node("src", "prompt", { text: "other.class.html" }));
    replaced.edges.push(wire("src", "text", "class", "path"));
    expect(pathClasses(replaced).size).toBe(0);
  });

  it("is what the node asks for in place of the note's", async () => {
    const graph: FlowGraph = {
      nodes: [node("class", "loadClass", { classPath: "c.class.html" }), node("use", "loadNote")],
      edges: [wire("class", "path", "use", "path")],
    };
    const ensureCapability = vi.fn(async (_capability: FlowCapabilityDeclaration) => true);
    const classRows = vi.fn(async () => ({
      rows: [{ "file.path": "/lina/frostbite.md" }],
      matched: 1,
      fields: [],
      types: [],
      keys: [],
    }));
    const read: Read = vi.fn(async () => ({ kind: "text" as const, content: "# Frostbite\n" }));
    const base = context(read, { ensureCapability });
    await runFlow(graph, { ...base, access: { ...base.access, classRows } });
    const asked = ensureCapability.mock.calls.map(([capability]) => flowCapabilityKey(capability));
    expect(asked).toEqual(["readClass:c.class.html", "readClass:space:c.class.html"]);
    expect(read).toHaveBeenCalledWith("flow", "t.flow.html", "space:lina/frostbite.md");
  });
});
