import { describe, expect, it, vi } from "vitest";
import type { FlowReadResult, GenerateImageRequestBody } from "../../src/protocol/api.ts";
import { analyzeFlow, prepareRun } from "../../src/protocol/flowCompile.ts";
import type { FlowAccess, NodeExecutionContext } from "../../src/protocol/flowExecutors.ts";
import { type Recall, type RunHooks, runFlow, runPrepared } from "../../src/protocol/flowRuntime.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";

// A run as it happens: which nodes start, which host calls they make and in
// what order, and what each node ends with. A change to how a run is
// prepared must leave every trace here as it is.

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

const TITLES = ["A", "B", "C"];

function rowsRead(target: string): FlowReadResult {
  if (target.endsWith(".table.html")) {
    return {
      kind: "table",
      columns: [{ id: "title", type: "text", label: "Title" }],
      rows: TITLES.map((title) => ({ values: { title } })),
    };
  }
  return { kind: "text", content: `# ${target}` };
}

// Every host call goes into `trace` as it is made, with the path it names.
function traced(overrides: Partial<NodeExecutionContext> = {}) {
  const trace: string[] = [];
  const call =
    <T>(name: string, answer: (...args: never[]) => T) =>
    (...args: unknown[]) => {
      const target = typeof args[2] === "string" ? ` ${args[2]}` : "";
      trace.push(`${name}${target}`);
      return (answer as (...args: unknown[]) => T)(...args);
    };
  let images = 0;
  const access: FlowAccess = {
    read: call("read", async (_kind: string, _flow: string, target: string) => rowsRead(target)) as never,
    write: call("write", async () => undefined) as never,
    addRow: call("addRow", async () => undefined) as never,
    updateRow: call("updateRow", async () => undefined) as never,
    addToNote: call("addToNote", async () => undefined) as never,
    generate: call("generate", async () => ({ reply: "made", model: "m" })) as never,
    generateOptions: call("generateOptions", async () => undefined) as never,
    generateObjects: call("generateObjects", async () => undefined) as never,
    writeTable: call("writeTable", async () => undefined) as never,
    generateImage: call("generateImage", async (_kind: string, _flow: string, body: GenerateImageRequestBody) => {
      images += 1;
      return {
        image: { mediaType: "image/png", data: "" },
        path: `renders/${images}.png`,
        model: "m",
        take: body.take ?? 1,
        reused: false,
        warnings: [],
      };
    }) as never,
    classRows: call("classRows", async () => undefined) as never,
    matchDocuments: call("matchDocuments", async () => undefined) as never,
    generateVideo: call("generateVideo", async () => undefined) as never,
  };
  const context: NodeExecutionContext = {
    flowPath: "t.flow.html",
    access,
    decodeImageDimensions: async () => ({ width: 1, height: 1 }),
    pickedImages: new Map(),
    ensureCapability: vi.fn(async () => true),
    beginLlmActivity: vi.fn(),
    endLlmActivity: vi.fn(),
    scopes: async () => new Set<string>(),
    clock: { year: 2026, month: 12, day: 12, hour: 9, minute: 0, second: 0, offset: 0 },
    ...overrides,
  };
  const hooks: RunHooks = {
    onNodeStart: (id, item) => trace.push(item === undefined ? `start ${id}` : `start ${id} #${item}`),
  };
  return { trace, context, hooks };
}

describe("independent writes", () => {
  it("run in the file's order of their nodes, each after what feeds it", async () => {
    const graph: FlowGraph = {
      nodes: [
        node("text-a", "text", { text: "first" }),
        node("text-b", "text", { text: "second" }),
        node("write-b", "writeNote", { notePath: "b.md" }),
        node("write-a", "writeNote", { notePath: "a.md" }),
      ],
      edges: [wire("text-a", "text", "write-a", "text"), wire("text-b", "text", "write-b", "text")],
    };
    const { trace, context, hooks } = traced();
    const result = await runFlow(graph, context, hooks);

    expect(result.errors.size).toBe(0);
    expect(trace).toEqual([
      "start text-a",
      "start text-b",
      "start write-b",
      "write b.md",
      "start write-a",
      "write a.md",
    ]);
  });
});

describe("a path wired into Load Random Row", () => {
  const pick = (text: string): FlowGraph => ({
    nodes: [
      node("source", "text", { text }),
      node("pick", "loadRandomRow"),
      node("save", "writeNote", { notePath: "out.md" }),
    ],
    edges: [wire("source", "text", "pick", "path"), wire("pick", "selected", "save", "text")],
  });

  it("fails on a note before the empty pick can overwrite another note", async () => {
    const { trace, context, hooks } = traced();
    const result = await runFlow(pick("source.md"), context, hooks);
    expect(result.errors.get("pick")).toMatch(/isn't a table/);
    expect(result.reasons.get("save")).toBe("upstream");
    expect(trace).not.toContain("write out.md");
  });

  it("allows an empty Table to give an empty pick", async () => {
    const { context } = traced();
    vi.spyOn(context.access, "read").mockResolvedValue({ kind: "table", columns: [], rows: [] });
    const result = await runFlow(pick("empty.table.html"), context);
    expect(result.errors.size).toBe(0);
    expect(result.outputs.get("pick")?.selected).toEqual({ type: "text", value: "" });
  });
});

describe("an unknown node type", () => {
  it("fails alone, with what it feeds, while a branch beside it runs", async () => {
    const graph: FlowGraph = {
      nodes: [
        node("future-1", "futureNode"),
        node("show-2", "showText"),
        node("load-3", "loadNote", { notePath: "n.md" }),
        node("show-4", "showText"),
      ],
      edges: [wire("future-1", "out", "show-2", "text"), wire("load-3", "raw", "show-4", "text")],
    };
    const { trace, context, hooks } = traced();
    const result = await runFlow(graph, context, hooks);

    expect(Object.fromEntries(result.errors)).toEqual({
      "future-1": 'unknown node type "futureNode"',
      "show-2": 'upstream node "future-1" failed',
    });
    expect(result.outputs.get("show-4")?.text).toEqual({ type: "text", value: "# n.md" });
    expect(trace).toEqual(["start load-3", "read n.md", "start show-4"]);
  });
});

// A wire joining two types, as only a Flow written as text holds: it fails
// its node when a value of the other type arrives, and fails nothing when
// none does.
describe("a wire whose types disagree", () => {
  const optionalImageInto = (type: string, port: string): FlowGraph => ({
    nodes: [node("image-1", "loadImage", { optional: "true" }), node("target-2", type)],
    edges: [wire("image-1", "image", "target-2", port)],
  });

  it("fails nothing when it brings no value: Show Text gives empty text", async () => {
    const { context } = traced();
    const result = await runFlow(optionalImageInto("showText", "text"), context);
    expect(result.errors.size).toBe(0);
    expect(result.outputs.get("target-2")?.text).toEqual({ type: "text", value: "" });
  });

  it("leaves a node with nothing arriving to its own rule: Number to Text fails for a missing number", async () => {
    const { context } = traced();
    const result = await runFlow(optionalImageInto("numberToText", "number"), context);
    expect(Object.fromEntries(result.errors)).toEqual({ "target-2": "Number to Text has no number connected" });
  });

  it("fails its node when a value of the other type arrives, naming the wire", async () => {
    const { context } = traced();
    context.pickedImages.set("image-1", { mediaType: "image/png", data: "", name: "a.png" });
    const result = await runFlow(optionalImageInto("showText", "text"), context);
    expect(result.errors.get("target-2")).toMatch(
      /^edge type mismatch: image-1\.image \(image\) is wired to text \(text\)/,
    );
  });

  it("fails a For Each given something other than a list with its own message", async () => {
    const graph: FlowGraph = {
      nodes: [node("text-1", "text", { text: "not a list" }), node("each-2", "forEach")],
      edges: [wire("text-1", "text", "each-2", "list")],
    };
    const { context } = traced();
    const result = await runFlow(graph, context);
    expect(result.errors.get("each-2")).toBe(
      "For Each's input isn't a list. Wire a list into it, such as Load Table's rows.",
    );
  });
});

// Load Table → For Each → Get Field → Prompt → a generation → For Each End.
function zoneGenerating(generation: FlowNodeInstance): FlowGraph {
  return {
    nodes: [
      node("rows", "loadTableRows", { tablePath: "shots.table.html" }),
      node("each", "forEach"),
      node("field", "getField", { field1Key: "title" }),
      node("ask", "prompt"),
      generation,
      node("end", "forEachEnd", { forEach: "each" }),
    ],
    edges: [
      wire("rows", "rows", "each", "list"),
      wire("each", "item", "field", "object"),
      wire("field", "field_1", "ask", "text"),
      wire("ask", "prompt", generation.id, "prompt"),
      wire(generation.id, generation.type === "generateText" ? "text" : "path", "end", "value_1"),
    ],
  };
}

// A Generate of a Show Object after the zone's End, the only run that holds
// the zone's nodes, prepared as an editor prepares it.
async function generateAfter(graph: FlowGraph, context: NodeExecutionContext, recall?: Recall) {
  const after: FlowGraph = {
    nodes: [...graph.nodes, node("after", "showObject")],
    edges: [...graph.edges, wire("end", "list_1", "after", "object")],
  };
  const prepared = prepareRun(analyzeFlow(after), {
    flowPath: context.flowPath,
    target: { kind: "node", nodeId: "after" },
  });
  if (!prepared) throw new Error("a Generate after the End runs nothing");
  return runPrepared(prepared, context, undefined, recall);
}

// When a zone holding a generation asks before the rest: after its first
// row that generated, a row answered by reuse counting for none.
describe("a zone's ask before spending on the rest", () => {
  const asked = () => vi.fn(async (_ask: { done: number; rest: number }) => true);

  it("comes after the first row when that row generated", async () => {
    const confirmRest = asked();
    const { context } = traced({ confirmRest });
    await runFlow(zoneGenerating(node("gen", "generateText")), context);
    expect(confirmRest.mock.calls.map(([ask]) => [ask.done, ask.rest])).toEqual([[1, 2]]);
  });

  it("comes after the second row when the first was answered from memory", async () => {
    const confirmRest = asked();
    const { context } = traced({ confirmRest });
    let first: string | undefined;
    const recall: Recall = (_id, fingerprint) => {
      first ??= fingerprint;
      return fingerprint === first ? { text: { type: "text", value: "held" } } : undefined;
    };
    await generateAfter(zoneGenerating(node("gen", "generateText")), context, recall);
    expect(confirmRest.mock.calls.map(([ask]) => [ask.done, ask.rest])).toEqual([[2, 1]]);
  });

  it("comes after the second row when the first row's image was found on disk", async () => {
    const confirmRest = asked();
    const { context } = traced({ confirmRest });
    const fresh = context.access.generateImage;
    let calls = 0;
    context.access.generateImage = async (...args) => {
      calls += 1;
      const made = await fresh(...args);
      return calls === 1 ? { ...made, reused: true } : made;
    };
    await generateAfter(zoneGenerating(node("gen", "generateImage", { outputFolderPath: "renders" })), context);
    expect(confirmRest.mock.calls.map(([ask]) => [ask.done, ask.rest])).toEqual([[2, 1]]);
  });

  it("never comes when every row's image was found on disk, and the rows run on", async () => {
    const confirmRest = asked();
    const { context } = traced({ confirmRest });
    const fresh = context.access.generateImage;
    context.access.generateImage = async (...args) => ({ ...(await fresh(...args)), reused: true });
    const spent = vi.fn();
    context.spent = spent;
    const result = await generateAfter(
      zoneGenerating(node("gen", "generateImage", { outputFolderPath: "renders" })),
      context,
    );
    expect(confirmRest).not.toHaveBeenCalled();
    expect(result.zones?.get("each")?.items.filter(Boolean)).toHaveLength(3);
    expect(spent.mock.calls.map(([, spend]) => spend.reused)).toEqual([true, true, true]);
  });
});

// Each row of a zone has inputs of its own, so each counts its own takes,
// and a Generate after the zone reuses each row's newest.
describe("a zone's takes", () => {
  it("lets a Generate after the zone reuse each row's newest take, though the rows' takes differ", async () => {
    // A folder's takes by prompt: A has two, B one, C is a new row.
    const disk = new Map<string, number>([
      ["A", 2],
      ["B", 1],
    ]);
    const asked: string[] = [];
    const { context } = traced();
    context.access.generateImage = (async (_kind: string, _flow: string, body: GenerateImageRequestBody) => {
      const highest = disk.get(body.prompt) ?? 0;
      const take = body.take === "newest" && highest > 0 ? highest : highest + 1;
      disk.set(body.prompt, Math.max(highest, take));
      asked.push(`${body.prompt} ${take}${take <= highest ? " reused" : ""}`);
      return {
        image: { mediaType: "image/png", data: "" },
        path: `renders/${body.prompt}_${take}.png`,
        model: "m",
        take,
        reused: take <= highest,
        warnings: [],
      };
    }) as never;
    const graph = zoneGenerating(node("gen", "generateImage", { outputFolderPath: "renders" }));

    await runFlow(graph, context);
    expect(asked.sort()).toEqual(["A 3", "B 2", "C 1"]);

    asked.length = 0;
    await generateAfter(graph, context);
    expect(asked.sort()).toEqual(["A 3 reused", "B 2 reused", "C 1 reused"]);
    expect(graph.nodes.find((each) => each.id === "gen")?.config).toEqual({ outputFolderPath: "renders" });
  });
});
