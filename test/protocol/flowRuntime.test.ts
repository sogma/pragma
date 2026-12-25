import { describe, expect, it, vi } from "vitest";
import { agentModelRef } from "../../src/protocol/agentSetup.ts";
import type { GenerateResponse } from "../../src/protocol/api.ts";
import { shortDigest } from "../../src/protocol/canonical.ts";
import { analyzeFlow, prepareRun } from "../../src/protocol/flowCompile.ts";
import type { NodeExecutionContext } from "../../src/protocol/flowExecutors.ts";
import { type Recall, type RunHooks, runFlow, runPrepared } from "../../src/protocol/flowRuntime.ts";
import { SetupError } from "../../src/protocol/setupNeed.ts";
import type { FlowGraph } from "../../src/protocol/types.ts";

// Generate Text's outputs for a reply given no images.
const reply = (value: string) => ({
  prompt: { type: "prompt", text: value, images: [] },
  text: { type: "text", value },
  details: { type: "object", value: { model: "m", effort: null } },
});

function context(overrides: Partial<NodeExecutionContext> = {}): NodeExecutionContext {
  return {
    flowPath: "t.flow.html",
    access: {
      read: vi.fn(),
      write: vi.fn(),
      addRow: vi.fn(),
      updateRow: vi.fn(),
      addToNote: vi.fn(),
      generate: vi.fn(),
      generateOptions: vi.fn(),
      generateObjects: vi.fn(),
      writeTable: vi.fn(),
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
    clock: { year: 2026, month: 11, day: 9, hour: 14, minute: 30, second: 5, offset: 60 },
    ...overrides,
  };
}

const noteThenShow: FlowGraph = {
  nodes: [
    { id: "load-1", type: "loadNote", position: { x: 0, y: 0 }, config: { notePath: "n.md" } },
    { id: "show-1", type: "showText", position: { x: 0, y: 0 }, config: {} },
  ],
  edges: [{ id: "e1", source: "load-1", sourcePort: "raw", target: "show-1", targetPort: "text" }],
};

describe("a stopped run", () => {
  // The node in flight fails with the stop's reason, not whatever its
  // aborted call threw, and nothing downstream starts.
  it("fails the node in flight and every node after it with the reason", async () => {
    const stop = new AbortController();
    const read = vi.fn(
      () =>
        new Promise<never>((_, reject) => {
          stop.signal.addEventListener("abort", () => reject(new Error("socket closed")));
        }),
    );
    const running = runFlow(
      noteThenShow,
      context({
        access: {
          read,
          write: vi.fn(),
          addRow: vi.fn(),
          updateRow: vi.fn(),
          addToNote: vi.fn(),
          generate: vi.fn(),
          generateOptions: vi.fn(),
          generateObjects: vi.fn(),
          writeTable: vi.fn(),
          generateImage: vi.fn(),
          classRows: vi.fn(),
          matchDocuments: vi.fn(),
          generateVideo: vi.fn(),
        },
        signal: stop.signal,
      }),
    );
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    stop.abort(new Error("the run passed its 5 min time limit"));

    const result = await running;
    expect(Object.fromEntries(result.errors)).toEqual({
      "load-1": "the run passed its 5 min time limit",
      "show-1": "the run passed its 5 min time limit",
    });
  });

  // Aborting the model call is what makes the limit bound spend, not just
  // the wait.
  it("hands the signal to a model call", async () => {
    const stop = new AbortController();
    const generate = vi.fn(async () => ({ reply: "ok", model: "m" }));
    const graph: FlowGraph = {
      nodes: [
        { id: "prompt-1", type: "prompt", position: { x: 0, y: 0 }, config: { text: "hi" } },
        { id: "gen-1", type: "generateText", position: { x: 0, y: 0 }, config: {} },
      ],
      edges: [{ id: "e1", source: "prompt-1", sourcePort: "prompt", target: "gen-1", targetPort: "prompt" }],
    };
    await runFlow(
      graph,
      context({
        access: {
          read: vi.fn(),
          write: vi.fn(),
          addRow: vi.fn(),
          updateRow: vi.fn(),
          addToNote: vi.fn(),
          generate,
          generateOptions: vi.fn(),
          generateObjects: vi.fn(),
          writeTable: vi.fn(),
          generateImage: vi.fn(),
          classRows: vi.fn(),
          matchDocuments: vi.fn(),
          generateVideo: vi.fn(),
        },
        signal: stop.signal,
      }),
    );
    expect(generate).toHaveBeenCalledWith("flow", "t.flow.html", expect.any(Object), stop.signal);
  });
});

describe("a failure a setting fixes", () => {
  const promptThenGenerate: FlowGraph = {
    nodes: [
      { id: "prompt-1", type: "prompt", position: { x: 0, y: 0 }, config: { text: "hi" } },
      { id: "gen-1", type: "generateText", position: { x: 0, y: 0 }, config: {} },
      { id: "show-1", type: "showText", position: { x: 0, y: 0 }, config: {} },
    ],
    edges: [
      { id: "e1", source: "prompt-1", sourcePort: "prompt", target: "gen-1", targetPort: "prompt" },
      { id: "e2", source: "gen-1", sourcePort: "text", target: "show-1", targetPort: "text" },
    ],
  };
  const failingWith = (error: Error) =>
    context({
      access: {
        ...context().access,
        generate: vi.fn(async () => {
          throw error;
        }),
      },
    });

  // Only the node that was refused: the one after it failed for its sake.
  it("keeps what the failed node needs beside its message", async () => {
    const need = { kind: "defaultModel", output: "text" } as const;
    const result = await runFlow(promptThenGenerate, failingWith(new SetupError("No model selected.", need)));
    expect(result.errors.get("gen-1")).toBe("No model selected.");
    expect([...result.needs]).toEqual([["gen-1", need]]);
  });

  it("names no need for any other failure", async () => {
    const result = await runFlow(promptThenGenerate, failingWith(new Error("rate limited")));
    expect(result.errors.get("gen-1")).toBe("rate limited");
    expect(result.needs.size).toBe(0);
  });
});

describe("known outputs", () => {
  // How a Generate in a For Each zone runs on the zone's last item: the For
  // Each is given, not run again.
  it("takes a known node's outputs as given and runs only what's left", async () => {
    const read = vi.fn();
    const result = await runFlow(
      noteThenShow,
      context({
        access: {
          read,
          write: vi.fn(),
          addRow: vi.fn(),
          updateRow: vi.fn(),
          addToNote: vi.fn(),
          generate: vi.fn(),
          generateOptions: vi.fn(),
          generateObjects: vi.fn(),
          writeTable: vi.fn(),
          generateImage: vi.fn(),
          classRows: vi.fn(),
          matchDocuments: vi.fn(),
          generateVideo: vi.fn(),
        },
      }),
      undefined,
      new Map([["load-1", { raw: { type: "text", value: "given" } }]]),
    );

    expect(read).not.toHaveBeenCalled();
    expect(result.outputs.get("show-1")).toEqual({ text: { type: "text", value: "given" } });
    expect(result.errors.size).toBe(0);
  });
});

describe("a prompt on a wire", () => {
  // Only a graph written outside the editor holds one: the editor refuses it.
  it("fails a node whose text pin is given a prompt, naming the wire", async () => {
    const known = new Map([["load-1", { raw: { type: "prompt" as const, text: "a", images: [] } }]]);
    const ran = await runFlow(noteThenShow, context(), undefined, known);
    expect(ran.errors.get("show-1")).toBe("edge type mismatch: load-1.raw (prompt) is wired to text (text)");
  });
});

describe("a wire naming a missing port", () => {
  const promptThenShow = (sourcePort: string, targetPort: string): FlowGraph => ({
    nodes: [
      { id: "prompt-1", type: "prompt", position: { x: 0, y: 0 }, config: { text: "hi" } },
      { id: "show-1", type: "showText", position: { x: 0, y: 0 }, config: {} },
    ],
    edges: [{ id: "e1", source: "prompt-1", sourcePort, target: "show-1", targetPort }],
  });

  // As after a port is renamed: the saved edge still names the old id.
  it("fails the node it goes into, naming the port, rather than running it unwired", async () => {
    const into = await runFlow(promptThenShow("text", "txt"), context());
    expect(into.errors.get("show-1")).toBe('A wire goes into "txt", a pin this node doesn\'t have. Disconnect it.');
    expect(into.outputs.has("show-1")).toBe(false);

    const from = await runFlow(promptThenShow("reply", "text"), context());
    expect(from.errors.get("show-1")).toBe(
      'A wire comes from "reply", a pin node "prompt-1" doesn\'t have. Disconnect it.',
    );
  });
});

describe("the finish hook", () => {
  // What lets a Show Text display its value while the slower node it feeds
  // is still running.
  it("hands over a node's result while the run goes on", async () => {
    let release: (reply: GenerateResponse) => void = () => {};
    const generate = vi.fn(
      () =>
        new Promise<GenerateResponse>((resolve) => {
          release = resolve;
        }),
    );
    const graph: FlowGraph = {
      nodes: [
        { id: "prompt-1", type: "prompt", position: { x: 0, y: 0 }, config: { text: "hi" } },
        { id: "show-1", type: "showText", position: { x: 0, y: 0 }, config: {} },
        { id: "prompt-2", type: "prompt", position: { x: 0, y: 0 }, config: {} },
        { id: "gen-1", type: "generateText", position: { x: 0, y: 0 }, config: {} },
      ],
      edges: [
        { id: "e1", source: "prompt-1", sourcePort: "text", target: "show-1", targetPort: "text" },
        { id: "e2", source: "show-1", sourcePort: "text", target: "prompt-2", targetPort: "text" },
        { id: "e3", source: "prompt-2", sourcePort: "prompt", target: "gen-1", targetPort: "prompt" },
      ],
    };
    const finished = new Map<string, unknown>();
    const running = runFlow(
      graph,
      context({
        access: {
          read: vi.fn(),
          write: vi.fn(),
          addRow: vi.fn(),
          updateRow: vi.fn(),
          addToNote: vi.fn(),
          generate,
          generateOptions: vi.fn(),
          generateObjects: vi.fn(),
          writeTable: vi.fn(),
          generateImage: vi.fn(),
          classRows: vi.fn(),
          matchDocuments: vi.fn(),
          generateVideo: vi.fn(),
        },
      }),
      { onNodeFinish: (id, progress) => finished.set(id, progress.outputs.get(id)) },
    );

    await vi.waitFor(() => expect(generate).toHaveBeenCalled());
    expect(finished.get("show-1")).toEqual({ text: { type: "text", value: "hi" } });
    expect(finished.has("gen-1")).toBe(false);

    release({ reply: "ok", model: "m" });
    await running;
    expect(finished.get("gen-1")).toEqual(reply("ok"));
  });
});

describe("holding a result", () => {
  // A Prompt feeding a Generate Text feeding a Show Text, as the graph
  // would run it.
  function promptToGenerate(text: string): FlowGraph {
    return {
      nodes: [
        { id: "prompt-1", type: "prompt", position: { x: 0, y: 0 }, config: { text } },
        { id: "gen-1", type: "generateText", position: { x: 0, y: 0 }, config: {} },
        { id: "show-2", type: "showText", position: { x: 0, y: 0 }, config: {} },
      ],
      edges: [
        { id: "e1", source: "prompt-1", sourcePort: "prompt", target: "gen-1", targetPort: "prompt" },
        { id: "e2", source: "gen-1", sourcePort: "text", target: "show-2", targetPort: "text" },
      ],
    };
  }

  // A node's Generate, prepared as an editor prepares it.
  async function generateOf(
    graph: FlowGraph,
    nodeId: string,
    ctx: NodeExecutionContext,
    hooks?: RunHooks,
    recall?: Recall,
  ) {
    const prepared = prepareRun(analyzeFlow(graph), { flowPath: ctx.flowPath, target: { kind: "node", nodeId } });
    if (!prepared) throw new Error(`a Generate of ${nodeId} runs nothing`);
    return runPrepared(prepared, ctx, hooks, recall);
  }

  function generating(reply: string) {
    const generate = vi.fn(async (): Promise<GenerateResponse> => ({ reply, model: "m" }));
    const access = {
      read: vi.fn(),
      write: vi.fn(),
      addRow: vi.fn(),
      updateRow: vi.fn(),
      addToNote: vi.fn(),
      generate,
      generateOptions: vi.fn(),
      generateObjects: vi.fn(),
      writeTable: vi.fn(),
      generateImage: vi.fn(),
      classRows: vi.fn(),
      matchDocuments: vi.fn(),
      generateVideo: vi.fn(),
    };
    return { generate, access };
  }

  // What a host would remember of a first run, recalled by fingerprint.
  async function firstRun(text: string) {
    const { access } = generating("first");
    const ran = await runFlow(promptToGenerate(text), context({ access }), undefined, undefined, () => undefined);
    const fingerprint = ran.fingerprints.get("gen-1");
    const outputs = ran.outputs.get("gen-1");
    return (nodeId: string, seen: string) => (nodeId === "gen-1" && seen === fingerprint ? outputs : undefined);
  }

  // A Generate of a node further on: a new answer keeps its prompt.
  it("answers a node a Generate holds from the host's memory when its fingerprint repeats, without running it", async () => {
    const recall = await firstRun("a");
    const { generate, access } = generating("second");
    const report = vi.fn();
    const onNodeStart = vi.fn();
    const ran = await generateOf(promptToGenerate("a"), "show-2", context({ access, report }), { onNodeStart }, recall);

    expect(generate).not.toHaveBeenCalled();
    expect(ran.outputs.get("gen-1")).toEqual(reply("first"));
    expect(report).toHaveBeenCalledWith("gen-1", ["Held: its inputs and settings repeated."]);
    expect(onNodeStart).not.toHaveBeenCalledWith("gen-1");
  });

  it("fingerprints a node by the prompt its wire brings", async () => {
    const { access } = generating("first");
    const ran = await runFlow(promptToGenerate("a"), context({ access }), undefined, undefined, () => undefined);
    const inputs = { prompt: { type: "prompt", text: "a", images: [] } };
    expect(ran.fingerprints.get("gen-1")).toBe(shortDigest({ type: "generateText", config: {}, inputs }));
  });

  it.each([
    { model: agentModelRef("claude-subscription", "opus"), defaultTextModel: undefined },
    { model: "", defaultTextModel: agentModelRef("codex", "gpt") },
    { model: "", defaultTextModel: agentModelRef("claude-subscription", "opus") },
    { model: "", defaultTextModel: agentModelRef("antigravity", "gemini-pro") },
  ])("always asks the agent again for $model with default $defaultTextModel", async ({ model, defaultTextModel }) => {
    const graph = promptToGenerate("a");
    graph.nodes[1].config.model = model;
    const { generate, access } = generating("fresh");
    const recall = vi.fn(() => undefined);
    const ran = await generateOf(graph, "show-2", context({ access, defaultTextModel }), undefined, recall);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(recall).not.toHaveBeenCalled();
    expect(ran.fingerprints.has("gen-1")).toBe(false);
    expect(ran.outputs.get("gen-1")).toEqual(reply("fresh"));
  });

  // A saved one breaks the editor's rule; the node fails, saying what to wire.
  it("fails a node a text wire goes into the prompt pin of, naming what to wire instead", async () => {
    const { generate, access } = generating("first");
    const graph = promptToGenerate("a");
    graph.edges[0].sourcePort = "text";
    const ran = await runFlow(graph, context({ access }));
    expect(generate).not.toHaveBeenCalled();
    expect(ran.errors.get("gen-1")).toBe(
      "edge type mismatch: prompt-1.text (text) is wired to prompt (prompt). Wire the text into a Prompt's text, and that Prompt's prompt here.",
    );
  });

  // Config alone can't say: the Prompt's text reaches Generate Text on a wire.
  it("runs a held node again when what arrives on a wire changes", async () => {
    const recall = await firstRun("a");
    const { generate, access } = generating("second");
    const ran = await generateOf(promptToGenerate("b"), "show-2", context({ access }), undefined, recall);

    expect(generate).toHaveBeenCalledTimes(1);
    expect(ran.outputs.get("gen-1")).toEqual(reply("second"));
  });

  // A Run makes every node anew, so a repeated Run asks the model again.
  it("holds nothing in a Run, fingerprinting each node all the same", async () => {
    const recall = await firstRun("a");
    const { generate, access } = generating("second");
    const ran = await runFlow(promptToGenerate("a"), context({ access }), undefined, undefined, recall);

    expect(generate).toHaveBeenCalledTimes(1);
    expect(ran.outputs.get("gen-1")).toEqual(reply("second"));
    expect(ran.fingerprints.has("gen-1")).toBe(true);
  });

  // The prepared target says which node, whatever a caller's context names.
  it("never holds the node a Generate makes anew", async () => {
    const recall = await firstRun("a");
    const { generate, access } = generating("second");
    const ran = await generateOf(
      promptToGenerate("a"),
      "gen-1",
      context({ access, regenerating: "show-2" }),
      undefined,
      recall,
    );

    expect(generate).toHaveBeenCalledTimes(1);
    expect(ran.outputs.get("gen-1")).toEqual(reply("second"));
  });

  // The files a context sends aren't inputs, so nothing the node receives
  // could say its reply would repeat.
  it("never holds or fingerprints a node while its context is wired", async () => {
    const graph = promptToGenerate("a");
    graph.edges.push({ id: "e2", source: "prompt-1", sourcePort: "text", target: "gen-1", targetPort: "context" });
    const recall = vi.fn<Recall>(() => ({ text: { type: "text", value: "held" } }));
    const { generate, access } = generating("fresh");

    const ran = await generateOf(graph, "show-2", context({ access }), undefined, recall);

    expect(recall).not.toHaveBeenCalled();
    expect(generate).toHaveBeenCalledTimes(1);
    expect(ran.fingerprints.has("gen-1")).toBe(false);
    expect(ran.outputs.get("gen-1")).toEqual(reply("fresh"));
  });

  it("fingerprints nothing for a run with no memory, and asks only about nodes the host remembers", async () => {
    const plain = await runFlow(promptToGenerate("a"), context({ access: generating("r").access }));
    expect(plain.fingerprints.size).toBe(0);

    const recall = vi.fn<Recall>(() => undefined);
    await generateOf(promptToGenerate("a"), "show-2", context({ access: generating("r").access }), undefined, recall);
    expect(recall.mock.calls.map(([nodeId]) => nodeId)).toEqual(["gen-1"]);
  });
});

describe("a disabled node", () => {
  const at = { x: 0, y: 0 };
  const wire = (source: string, sourcePort: string, target: string, targetPort: string) => ({
    id: `${source}>${target}`,
    source,
    sourcePort,
    target,
    targetPort,
  });
  const graph: FlowGraph = {
    nodes: [
      { id: "prompt-1", type: "prompt", position: at, config: { text: "hi" }, mode: "disabled" },
      { id: "show-1", type: "showText", position: at, config: {} },
      { id: "show-2", type: "showText", position: at, config: {} },
      { id: "prompt-2", type: "prompt", position: at, config: { text: "other" } },
      { id: "show-3", type: "showText", position: at, config: {} },
    ],
    edges: [
      wire("prompt-1", "text", "show-1", "text"),
      wire("show-1", "text", "show-2", "text"),
      wire("prompt-2", "text", "show-3", "text"),
    ],
  };

  it("never runs, and each node downstream of it is skipped naming it, while the rest runs", async () => {
    const started: string[] = [];
    const ran = await runFlow(graph, context(), { onNodeStart: (id) => started.push(id) });
    expect(started).toEqual(["prompt-2", "show-3"]);
    expect([...ran.outputs.keys()]).toEqual(["prompt-2", "show-3"]);
    expect(ran.errors.size).toBe(0);
    expect(ran.skipped).toEqual(
      new Map([
        ["show-1", "prompt-1"],
        ["show-2", "prompt-1"],
      ]),
    );
  });

  // A run is given a node's last outputs; a node disabled since gives none.
  it("gives nothing, even when the outputs it gave last are known", async () => {
    const known = new Map([["prompt-1", { text: { type: "text" as const, value: "remembered" } }]]);
    const ran = await runFlow(graph, context(), undefined, known);
    expect(ran.outputs.has("prompt-1")).toBe(false);
    expect(ran.skipped.get("show-2")).toBe("prompt-1");
  });

  // Never run on a stand-in for the missing value, whatever the pin.
  it("skips a node it feeds on an optional pin, so nothing is paid for or written", async () => {
    const generateImage = vi.fn();
    const ran = await runFlow(
      {
        nodes: [
          { id: "prompt-1", type: "prompt", position: at, config: { text: "a fox" } },
          { id: "image-1", type: "loadImage", position: at, config: { imagePath: "fox.png" }, mode: "disabled" },
          { id: "generate-1", type: "generateImage", position: at, config: { outputFolderPath: "out" } },
        ],
        edges: [wire("prompt-1", "prompt", "generate-1", "prompt"), wire("image-1", "image", "generate-1", "image_1")],
      },
      context({
        access: {
          read: vi.fn(),
          write: vi.fn(),
          addRow: vi.fn(),
          updateRow: vi.fn(),
          addToNote: vi.fn(),
          generate: vi.fn(),
          generateOptions: vi.fn(),
          generateObjects: vi.fn(),
          writeTable: vi.fn(),
          generateImage,
          classRows: vi.fn(),
          matchDocuments: vi.fn(),
          generateVideo: vi.fn(),
        },
      }),
    );
    expect(ran.skipped).toEqual(new Map([["generate-1", "image-1"]]));
    expect(generateImage).not.toHaveBeenCalled();
    expect(ran.outputs.has("prompt-1")).toBe(true);
  });
});
