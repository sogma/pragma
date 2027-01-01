// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { agentModelRef } from "../../../src/protocol/agentSetup.ts";
import { adjustMedia } from "../../../src/protocol/mediaSteps.ts";
import { fileMedia, inlineMedia, type Media } from "../../../src/protocol/mediaValue.ts";
import type { TokenUsage } from "../../../src/protocol/tokenUsage.ts";
import type { FlowGraph, FlowNodeInstance } from "../../../src/protocol/types.ts";
import {
  cancelJob,
  type FlowFileResponse,
  logRun,
  requestFlowDependencies,
  requestFlowFindImage,
  requestFlowGenerate,
  requestFlowGenerateImage,
  requestFlowGenerateVideo,
  requestFlowRead,
  requestFlowSaveImage,
} from "../../../web/core/apiClient.ts";
import type { AppModeAsk } from "../../../web/flow/appMode.ts";
import { createFlowProblemReport } from "../../../web/flow/flowProblemReport.ts";
import { createFlowRun, type FlowRunDeps, type FlowRunInfo, NOTHING_BESIDE } from "../../../web/flow/flowRun.ts";
import type { ZoneView } from "../../../web/flow/zones.ts";
import { sweep } from "../../../web/lib/sweep.ts";
import { createDialogService } from "../../../web/services/dialog.ts";
import type { DocumentAccess } from "../../../web/services/documentAccess.ts";
import type { BesideDocument } from "../../../web/services/documentBinding.ts";
import type { RunAsk } from "../../../web/services/permissions.ts";
import { emptyModelLists } from "../support/emptyModelLists.ts";
import { fakeFileWork } from "../support/fakeFileWork.ts";

// Runs side by side on the graph: each on the Flow as it was saved when it
// started, a card showing the newest run's result, a node glowing while any
// run is in it, and an Int moving on as soon as a run has used it.

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requestFlowGenerate: vi.fn(),
  requestFlowGenerateImage: vi.fn(),
  requestFlowGenerateVideo: vi.fn(),
  requestFlowFindImage: vi.fn(),
  requestFlowSaveImage: vi.fn(),
  requestFlowRead: vi.fn(),
  requestFlowDependencies: vi.fn(async () => []),
  cancelJob: vi.fn(async () => undefined),
  logRun: vi.fn(async () => undefined),
  fetchJobs: vi.fn(async () => ({ jobs: [] })),
  markJobsShown: vi.fn(async () => undefined),
}));

vi.mock("../../../web/lib/sweep.ts", () => ({ sweep: vi.fn() }));

// Each model call waits for its reply, given by the test in any order.
function heldReplies() {
  const replies: ((reply: string, usage?: TokenUsage) => void)[] = [];
  vi.mocked(requestFlowGenerate).mockReset();
  vi.mocked(requestFlowGenerate).mockImplementation(
    () =>
      new Promise((resolve) => {
        replies.push((reply, usage) => resolve({ reply, model: "test/text", usage }));
      }),
  );
  const instructions = () => vi.mocked(requestFlowGenerate).mock.calls.map((call) => call[2].instruction);
  return { replies, instructions };
}

const node = (id: string, type: string, config: Record<string, unknown> = {}): FlowNodeInstance => ({
  id,
  type,
  typeVersion: "1.0",
  position: { x: 0, y: 0 },
  config,
});

function promptToText(prompt: string): FlowGraph {
  return {
    nodes: [node("prompt-1", "prompt", { text: prompt }), node("generate-2", "generateText")],
    edges: [{ id: "e1", source: "prompt-1", sourcePort: "prompt", target: "generate-2", targetPort: "prompt" }],
  };
}

function promptToVideo(): FlowGraph {
  return {
    nodes: [
      node("prompt-1", "prompt", { text: "a kite" }),
      node("video-2", "generateVideo", { outputFolderPath: "clips" }),
    ],
    edges: [{ id: "e1", source: "prompt-1", sourcePort: "prompt", target: "video-2", targetPort: "prompt" }],
  };
}

// Each video start answers once the test says so, with the job it names.
function heldStarts() {
  const answers: ((job: string) => void)[] = [];
  vi.mocked(requestFlowGenerateVideo).mockReset();
  vi.mocked(requestFlowGenerateVideo).mockImplementation(
    () =>
      new Promise((resolve) => {
        answers.push((job) => resolve({ job, take: 1, resumed: false }));
      }),
  );
  vi.mocked(cancelJob).mockClear();
  return answers;
}

const flowOf = (path: string, graph: FlowGraph): { file: FlowFileResponse; grantedCapabilities: Set<string> } => ({
  grantedCapabilities: new Set(),
  file: {
    kind: "flow",
    path,
    revision: "rev-1",
    version: "1.0",
    graph,
    capabilities: [],
    grantedCapabilities: [],
    runsUnattended: false,
  },
});

function setUp(graph: FlowGraph, path = "flows/a.flow.html") {
  let flow = flowOf(path, graph);
  let beside: BesideDocument | undefined;
  const besideListeners = new Set<() => void>();
  let shown = graph;
  const nodeEls = new Map<string, HTMLElement>();
  const draw = () => {
    nodeEls.clear();
    for (const each of shown.nodes) nodeEls.set(each.id, document.createElement("div"));
  };
  draw();
  const onRunsChange = vi.fn<(runs: readonly FlowRunInfo[]) => void>();
  const deps = {
    modelLists: emptyModelLists(),
    saveNow: vi.fn(async () => true),
    flushSave: vi.fn(async () => true),
    modelConsole: { logLlmCall: vi.fn(), logEntry: vi.fn() },
    fileWork: fakeFileWork(),
    spent: vi.fn(),
    documentWritten: vi.fn(),
    onRunsChange,
    flow: () => flow,
    locked: () => false,
    graph: () => shown,
    node: (id: string) => shown.nodes.find((each) => each.id === id),
    nodeEls,
    cards: {
      clearRunState: vi.fn(),
      showRunResult: vi.fn(),
      showGenerating: vi.fn(),
      refreshes: vi.fn(() => false),
      showsBrought: vi.fn(() => false),
      showBrought: vi.fn(),
      handOn: vi.fn(),
      followInputs: vi.fn(),
      emptyResults: vi.fn(),
      showNote: vi.fn(),
    },
    appMode: {
      clearResults: vi.fn(),
      showResults: vi.fn(),
      showConfig: vi.fn(),
      isActive: vi.fn(() => false),
      showAsk: vi.fn((_ask: AppModeAsk) => () => {}),
    },
    saves: { compose: () => "<html></html>", persist: vi.fn() },
    history: { settled: vi.fn() },
    remountNodes: vi.fn(),
    pickedImages: new Map(),
    ensureAgent: vi.fn(async () => true),
    ensureCapability: vi.fn(async () => true),
    ensureCapabilities: vi.fn(async (): Promise<RunAsk> => ({ allowed: true, asked: [] })),
    openToSide: vi.fn(async () => {}),
    besideDocument: () => beside,
    onBesideChange: (listener: () => void) => {
      besideListeners.add(listener);
      return () => besideListeners.delete(listener);
    },
    dialog: createDialogService(),
    zones: { show: vi.fn() },
  } satisfies FlowRunDeps;
  const flowRun = createFlowRun(deps);
  return {
    flowRun,
    deps,
    nodeEls,
    lastRuns: () => onRunsChange.mock.calls.at(-1)?.[0] ?? [],
    // The other group showing `next`, or nothing, as its tab session tells it.
    showBeside(next: BesideDocument | undefined) {
      beside = next;
      for (const listener of [...besideListeners]) listener();
    },
    besideListeners,
    // The view moving to another Flow, whose cards are drawn afresh.
    open(next: FlowGraph, nextPath: string) {
      shown = next;
      flow = flowOf(nextPath, next);
      draw();
      for (const id of nodeEls.keys()) flowRun.restyle(id);
    },
  };
}

// What each card was shown of a node's text output, in order.
function shownReplies(showRunResult: ReturnType<typeof vi.fn>, id: string): unknown[] {
  return showRunResult.mock.calls
    .filter(([, ids]) => (ids as string[]).includes(id))
    .map(([progress]) => (progress as { outputs: Map<string, Record<string, { value: unknown }>> }).outputs.get(id))
    .filter((output) => output !== undefined)
    .map((output) => output.text?.value);
}

describe("flowRun side by side", () => {
  it("starts a run per click while others go, each on the Flow as saved when it started", async () => {
    const { replies, instructions } = heldReplies();
    const graph = promptToText("a kite at dawn");
    const { flowRun, lastRuns } = setUp(graph);

    const first = flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(1));
    graph.nodes[0].config.text = "a kite at dusk";
    const second = flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(2));

    expect(instructions()).toEqual(["a kite at dawn", "a kite at dusk"]);
    expect(lastRuns().map((run) => [run.number, run.flowPath, run.nodes])).toEqual([
      [1, "flows/a.flow.html", ["Generate Text (AI)"]],
      [2, "flows/a.flow.html", ["Generate Text (AI)"]],
    ]);
    replies[1]("dusk");
    replies[0]("dawn");
    await Promise.all([first, second]);
    expect(lastRuns()).toEqual([]);
  });

  it("shows a Generate the prompt it starts on, before its result comes", async () => {
    const { replies, instructions } = heldReplies();
    const { flowRun, deps } = setUp(promptToText("a kite"));
    const run = flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(1));
    const [id, outputs] = deps.cards.showBrought.mock.calls.at(-1) ?? [];
    expect(id).toBe("generate-2");
    expect([...outputs.values()].map((each) => each.prompt?.text)).toEqual(["a kite"]);
    replies[0]("done");
    await run;
  });

  it("shows a card the newest run's result, which an older run finishing later never replaces", async () => {
    const { replies, instructions } = heldReplies();
    const { flowRun, deps } = setUp(promptToText("a kite"));
    const first = flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(1));
    const second = flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(2));

    replies[1]("newest");
    await second;
    replies[0]("oldest");
    await first;
    expect(shownReplies(deps.cards.showRunResult, "generate-2")).toEqual(["newest"]);
    expect(deps.appMode.showResults.mock.calls.some(([, ids]) => (ids as string[]).includes("generate-2"))).toBe(true);
  });

  it("keeps a node glowing while any run is in it", async () => {
    const { replies, instructions } = heldReplies();
    const { flowRun, nodeEls } = setUp(promptToText("a kite"));
    const glowing = () => nodeEls.get("generate-2")?.classList.contains("running");
    const first = flowRun.run();
    const second = flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(2));
    expect(glowing()).toBe(true);

    replies[0]("one");
    await first;
    expect(glowing()).toBe(true);
    replies[1]("two");
    await second;
    expect(glowing()).toBe(false);
  });

  it("sweeps a Generate node as its fresh result lands, after its card shows it", async () => {
    const { replies, instructions } = heldReplies();
    const { flowRun, deps, nodeEls } = setUp(promptToText("a kite"));
    vi.mocked(sweep).mockClear();
    const running = flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(1));
    expect(sweep).not.toHaveBeenCalled();

    replies[0]("a red kite");
    await running;
    expect(vi.mocked(sweep).mock.calls).toEqual([[nodeEls.get("generate-2")]]);
    const shown = deps.cards.showRunResult.mock.calls.findIndex(([, ids]) => (ids as string[]).includes("generate-2"));
    expect(deps.cards.showRunResult.mock.invocationCallOrder[shown]).toBeLessThan(
      vi.mocked(sweep).mock.invocationCallOrder[0],
    );
  });

  it("sweeps no error, and no older run's result the card doesn't show", async () => {
    vi.mocked(requestFlowGenerate).mockReset();
    vi.mocked(requestFlowGenerate).mockRejectedValue(new Error("The model is busy"));
    const failing = setUp(promptToText("a kite"));
    vi.mocked(sweep).mockClear();
    await failing.flowRun.run();
    expect(sweep).not.toHaveBeenCalled();

    const { replies, instructions } = heldReplies();
    const { flowRun } = setUp(promptToText("a kite"));
    const older = flowRun.run();
    const newer = flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(2));
    replies[1]("newer");
    await newer;
    replies[0]("older");
    await older;
    expect(sweep).toHaveBeenCalledTimes(1);
  });

  it("sweeps no cancelled run", async () => {
    const { replies, instructions } = heldReplies();
    const { flowRun, lastRuns } = setUp(promptToText("a kite"));
    vi.mocked(sweep).mockClear();
    const running = flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(1));
    lastRuns()[0].cancel();
    replies[0]("too late");
    await running;
    expect(sweep).not.toHaveBeenCalled();
  });

  it("sweeps no result held from the last run, nor a clip found on disk", async () => {
    const { replies, instructions } = heldReplies();
    const repeat = setUp(twoGenerates("a kite"));
    const first = repeat.flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(1));
    replies[0]("a red kite");
    await vi.waitFor(() => expect(instructions()).toHaveLength(2));
    replies[1]("an answer");
    await first;
    vi.mocked(sweep).mockClear();
    const again = repeat.flowRun.generate("answer-3");
    await vi.waitFor(() => expect(instructions()).toHaveLength(3));
    replies[2]("another answer");
    await again;
    expect(vi.mocked(sweep).mock.calls).toEqual([[repeat.nodeEls.get("answer-3")]]);

    const clip = { path: "clips/kite.mp4", model: "test/video", take: 1, resumed: false, warnings: [] };
    vi.mocked(requestFlowGenerateVideo).mockReset();
    vi.mocked(requestFlowGenerateVideo).mockResolvedValueOnce({ ...clip, reused: true });
    vi.mocked(requestFlowGenerateVideo).mockResolvedValueOnce({ ...clip, reused: false });
    const video = setUp(promptToVideo());
    vi.mocked(sweep).mockClear();
    await video.flowRun.run();
    expect(sweep).not.toHaveBeenCalled();
    await video.flowRun.run();
    expect(vi.mocked(sweep).mock.calls).toEqual([[video.nodeEls.get("video-2")]]);
  });

  it("moves an Int on as soon as a run has used it, so the next run gets the next value", async () => {
    const { replies, instructions } = heldReplies();
    const graph = promptToText("a kite");
    // First, so it has run by the time the run waits on the model.
    const int = node("int-3", "int", { value: "1", control: "increment" });
    graph.nodes.unshift(int);
    const { flowRun, deps } = setUp(graph);
    const ints = () =>
      deps.cards.showRunResult.mock.calls
        .filter(([, ids]) => (ids as string[]).includes("int-3"))
        .map(([progress]) => (progress as { outputs: Map<string, Record<string, { value: unknown }>> }).outputs)
        .map((outputs) => outputs.get("int-3")?.int?.value);

    const first = flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(1));
    expect(int.config.value).toBe("2");
    const second = flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(2));
    expect(ints()).toEqual([1, 2]);
    expect(int.config.value).toBe("3");

    replies[0]("one");
    replies[1]("two");
    await Promise.all([first, second]);
  });

  it("leaves the cards of a Flow opened meanwhile alone, and shows its run on that Flow's again", async () => {
    const { replies, instructions } = heldReplies();
    const { flowRun, deps, nodeEls, lastRuns, open } = setUp(promptToText("a kite"));
    const first = flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(1));
    // Node ids repeat across Flows: every Flow's first Prompt is prompt-1.
    open(promptToText("another Flow"), "flows/b.flow.html");
    expect(nodeEls.get("generate-2")?.classList.contains("running")).toBe(false);
    expect(lastRuns().map((run) => run.flowPath)).toEqual(["flows/a.flow.html"]);

    replies[0]("for a");
    await first;
    expect(shownReplies(deps.cards.showRunResult, "generate-2")).toEqual([]);
    expect(lastRuns()).toEqual([]);
  });
});

// A prompt written by one Generate Text, answered by a second, then shown.
function twoGenerates(prompt: string): FlowGraph {
  return {
    nodes: [
      node("prompt-1", "prompt", { text: prompt }),
      node("writer-2", "generateText"),
      node("answer-3", "generateText"),
      node("show-4", "showText"),
    ],
    edges: [
      { id: "e1", source: "prompt-1", sourcePort: "prompt", target: "writer-2", targetPort: "prompt" },
      { id: "e2", source: "writer-2", sourcePort: "prompt", target: "answer-3", targetPort: "prompt" },
      { id: "e3", source: "answer-3", sourcePort: "text", target: "show-4", targetPort: "text" },
    ],
  };
}

describe("flowRun Generate", () => {
  // Answers each model call at once, with the prompt it was sent.
  const echo = () => {
    vi.mocked(requestFlowGenerate).mockReset();
    vi.mocked(requestFlowGenerate).mockImplementation(async (_kind, _path, body) => ({
      reply: `re: ${body.instruction}`,
      model: "test/text",
    }));
    return () => vi.mocked(requestFlowGenerate).mock.calls.map((call) => call[2].instruction);
  };

  it("runs the node and what feeds it, and nothing after it", async () => {
    const sent = echo();
    const { flowRun, deps } = setUp(twoGenerates("a kite"));
    await flowRun.generate("writer-2");
    expect(sent()).toEqual(["a kite"]);
    expect(deps.cards.clearRunState).toHaveBeenCalledWith(["prompt-1", "writer-2"]);
    expect(deps.cards.showRunResult.mock.calls.some(([, ids]) => (ids as string[]).includes("show-4"))).toBe(false);
  });

  // A new answer keeps its prompt: the writer is held until what it
  // receives changes.
  it("makes the node anew and holds a Generate above it while what that receives repeats", async () => {
    const sent = echo();
    const graph = twoGenerates("a kite");
    const { flowRun } = setUp(graph);
    await flowRun.run();
    expect(sent()).toEqual(["a kite", "re: a kite"]);

    await flowRun.generate("answer-3");
    expect(sent()).toEqual(["a kite", "re: a kite", "re: a kite"]);

    graph.nodes[0].config.text = "a boat";
    await flowRun.generate("answer-3");
    expect(sent().slice(3)).toEqual(["a boat", "re: a boat"]);

    // The toolbar's Run holds nothing.
    await flowRun.run();
    expect(sent().slice(5)).toEqual(["a boat", "re: a boat"]);
  });

  it("reads Stop while its run goes, and a second press stops that run", async () => {
    const { replies, instructions } = heldReplies();
    const { flowRun, deps, lastRuns } = setUp(promptToText("a kite"));
    const running = flowRun.generate("generate-2");
    await vi.waitFor(() => expect(instructions()).toHaveLength(1));
    expect(deps.cards.showGenerating).toHaveBeenLastCalledWith("generate-2", true);

    await flowRun.generate("generate-2");
    expect(deps.cards.showGenerating).toHaveBeenLastCalledWith("generate-2", false);
    expect(lastRuns()).toEqual([]);
    expect(instructions()).toHaveLength(1);
    replies[0]("too late");
    await running;
    expect(shownReplies(deps.cards.showRunResult, "generate-2")).toEqual([]);
  });

  // A card drawn afresh, by a take written or a tab switch, reads Stop again.
  it("gives a card drawn afresh its Stop while its run goes", async () => {
    const { replies, instructions } = heldReplies();
    const { flowRun, deps } = setUp(promptToText("a kite"));
    const running = flowRun.generate("generate-2");
    await vi.waitFor(() => expect(instructions()).toHaveLength(1));
    deps.cards.showGenerating.mockClear();
    flowRun.restyle("generate-2");
    expect(deps.cards.showGenerating).toHaveBeenCalledExactlyOnceWith("generate-2", true);
    replies[0]("done");
    await running;
    expect(deps.cards.showGenerating).toHaveBeenLastCalledWith("generate-2", false);
  });

  // Problems stay with their nodes: the report names another branch's, and
  // a Generate whose own branch is sound runs as before.
  it("runs a node beside a branch the Flow's report names", async () => {
    const sent = echo();
    const graph = twoGenerates("a kite");
    graph.nodes.push(node("future-5", "noSuchType"), node("still-6", "loadImage"), node("show-7", "showText"));
    graph.edges.push(
      { id: "e4", source: "still-6", sourcePort: "image", target: "future-5", targetPort: "image" },
      { id: "e5", source: "still-6", sourcePort: "image", target: "show-7", targetPort: "text" },
    );
    const report = vi.fn();
    createFlowProblemReport(report).opened("flows/a.flow.html", graph);
    expect(report.mock.calls.at(-1)?.[1]).toEqual([
      '"future-5" is a noSuchType node, a type this version of Pragma doesn\'t have.',
      'Show Text "show-7": Load Image\'s image is wired into text, a pin of another type.',
    ]);

    const { flowRun, deps } = setUp(graph);
    await flowRun.generate("writer-2");
    expect(sent()).toEqual(["a kite"]);
    expect(shownReplies(deps.cards.showRunResult, "writer-2")).toEqual(["re: a kite"]);
  });

  it("runs nothing for a disabled node or one it feeds", async () => {
    const sent = echo();
    const graph = twoGenerates("a kite");
    graph.nodes[1].mode = "disabled";
    const { flowRun, lastRuns } = setUp(graph);
    await flowRun.generate("writer-2");
    await flowRun.generate("answer-3");
    expect(sent()).toEqual([]);
    expect(lastRuns()).toEqual([]);
  });
});

// A note open in the other group, its selection "two" unless it says, as a
// click takes it.
function noteBeside(path = "draft.md", from = 4, to = 7): BesideDocument {
  const text = "one two three";
  const access: DocumentAccess = {
    assertAccessible: () => {},
    snapshot: () => ({ content: text, text, from, to, readOnly: false }),
    editor: () => {
      throw new Error("No editor in this test");
    },
  };
  return { path, group: "beside", source: { kind: "text", access }, openToSide: vi.fn(async () => {}) };
}

const wire = (source: string, sourcePort: string, target: string, targetPort: string) => ({
  id: `${source}-${target}`,
  source,
  sourcePort,
  target,
  targetPort,
});

// A Button whose selection a Show Text shows, beside a branch of its own.
function buttonBesideBranch(config: Record<string, unknown> = {}): FlowGraph {
  const other = promptToText("a kite");
  return {
    nodes: [node("btn", "button", config), node("show", "showText"), ...other.nodes],
    edges: [wire("btn", "selection", "show", "text"), ...other.edges],
  };
}

describe("flowRun Button's Run", () => {
  it("runs the Button's branch on the document beside, and nothing else", async () => {
    heldReplies();
    vi.mocked(logRun).mockClear();
    const { flowRun, deps, showBeside } = setUp(buttonBesideBranch());
    showBeside(noteBeside());
    await flowRun.generate("btn");
    expect(shownReplies(deps.cards.showRunResult, "show")).toEqual(["two"]);
    expect(requestFlowGenerate).not.toHaveBeenCalled();
    expect(vi.mocked(logRun).mock.calls[0][0]).toMatchObject({
      event: "start",
      started: "toolkit",
      node: "btn",
      document: "draft.md",
    });
  });

  it("says on its card that nothing is beside, and saves and runs nothing", async () => {
    const { flowRun, deps } = setUp(buttonBesideBranch());
    await flowRun.generate("btn");
    const errors = new Map([["btn", NOTHING_BESIDE]]);
    expect(deps.cards.showRunResult).toHaveBeenCalledWith({ outputs: new Map(), errors }, ["btn"]);
    expect(deps.saveNow).not.toHaveBeenCalled();
  });

  it("stops at the Button when its own check fails, before asking for any grant", async () => {
    const { flowRun, deps, showBeside } = setUp(buttonBesideBranch({ requireSelection: "true" }));
    showBeside(noteBeside("draft.md", 4, 4));
    await flowRun.generate("btn");
    const errors = new Map([["btn", "Select some text first"]]);
    expect(deps.cards.showRunResult).toHaveBeenCalledWith({ outputs: new Map(), errors }, ["btn"]);
    expect(deps.ensureCapabilities).not.toHaveBeenCalled();
    expect(deps.saveNow).not.toHaveBeenCalled();
  });

  it("stops its run once the other group shows another document, and only then", async () => {
    const { replies, instructions } = heldReplies();
    const graph: FlowGraph = {
      nodes: [node("btn", "button"), node("say", "prompt"), node("gen", "generateText")],
      edges: [wire("btn", "selection", "say", "text"), wire("say", "prompt", "gen", "prompt")],
    };
    const { flowRun, deps, showBeside, lastRuns, besideListeners } = setUp(graph);
    const draft = noteBeside();
    showBeside(draft);
    const run = flowRun.generate("btn");
    await vi.waitFor(() => expect(instructions()).toHaveLength(1));
    showBeside(draft);
    expect(lastRuns()).toHaveLength(1);
    showBeside(noteBeside("other.md"));
    expect(lastRuns()).toEqual([]);
    expect(deps.cards.showGenerating).toHaveBeenLastCalledWith("btn", false);
    replies[0]("late");
    await run;
    expect(shownReplies(deps.cards.showRunResult, "gen")).toEqual([]);
    expect(besideListeners.size).toBe(0);
  });

  it("opens a file beside the document it is bound to, not beside the Flow", async () => {
    const graph: FlowGraph = {
      nodes: [node("btn", "button"), node("open", "openToSide")],
      edges: [wire("btn", "path", "open", "path")],
    };
    const { flowRun, deps, showBeside } = setUp(graph);
    const draft = noteBeside();
    showBeside(draft);
    await flowRun.generate("btn");
    expect(draft.openToSide).toHaveBeenCalledWith("draft.md");
    expect(deps.openToSide).not.toHaveBeenCalled();
  });

  it("leaves the toolbar's Run unbound: the Button fails, and the other branch runs", async () => {
    const { replies, instructions } = heldReplies();
    const { flowRun, deps, showBeside } = setUp(buttonBesideBranch());
    showBeside(noteBeside());
    const run = flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(1));
    replies[0]("a reply");
    await run;
    const shown = deps.cards.showRunResult.mock.calls.map(([outcome]) => outcome as { errors: Map<string, string> });
    expect(shown.some(({ errors }) => errors.has("btn"))).toBe(true);
    expect(shownReplies(deps.cards.showRunResult, "generate-2")).toEqual(["a reply"]);
  });
});

describe("flowRun generations", () => {
  it("totals each run separately, excluding results held for another Generate", async () => {
    const { replies } = heldReplies();
    const { flowRun, deps } = setUp(twoGenerates("a kite"));
    const first = flowRun.run();
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    replies[0]("one", { input: 10, output: 1 });
    await vi.waitFor(() => expect(replies).toHaveLength(2));
    const second = flowRun.run();
    await vi.waitFor(() => expect(replies).toHaveLength(3));
    replies[2]("two", { input: 20, output: 2 });
    await vi.waitFor(() => expect(replies).toHaveLength(4));
    replies[3]("two done", { input: 22, output: 3 });
    await second;
    replies[1]("one done", { input: 11, output: 4 });
    await first;
    const again = flowRun.generate("answer-3");
    await vi.waitFor(() => expect(replies).toHaveLength(5));
    replies[4]("new answer", { input: 4, output: 8 });
    await again;

    expect(deps.modelConsole.logLlmCall).toHaveBeenCalledTimes(5);
    expect(deps.modelConsole.logLlmCall).toHaveBeenLastCalledWith(
      "flows/a.flow.html · Run 3 · Generate Text (AI)",
      expect.objectContaining({ usage: { input: 4, output: 8 } }),
    );
    expect(deps.modelConsole.logEntry.mock.calls).toEqual([
      ["info", "LLM", "flows/a.flow.html · Run 2 total", "42 tokens in · 5 out"],
      ["info", "LLM", "flows/a.flow.html · Run 1 total", "21 tokens in · 5 out"],
    ]);
  });

  it("writes each to the Console under the Flow and the node, and gives the card only its warnings", async () => {
    const context = {
      path: "/flows/scene.md",
      files: ["/flows/AGENTS.md"],
      searches: ["kite"],
      messages: [{ level: "warn" as const, text: "Left out /flows/secret.md: it's private." }],
    };
    vi.mocked(requestFlowGenerate).mockReset();
    vi.mocked(requestFlowGenerate).mockResolvedValue({ reply: "a kite", model: "test/text", context });
    const { flowRun, deps } = setUp(promptToText("a kite"));

    await flowRun.run();

    expect(deps.modelConsole.logLlmCall).toHaveBeenCalledWith("flows/a.flow.html · Run 1 · Generate Text (AI)", {
      failed: false,
      model: "test/text",
      options: ["a kite"],
      context: [
        "Sent as context:",
        "/flows/AGENTS.md",
        'Searched for "kite".',
        "Left out /flows/secret.md: it's private.",
      ],
      warn: true,
    });
    const [outcome] = deps.cards.showRunResult.mock.calls.at(-1) ?? [];
    expect((outcome as { reports: Map<string, string[]> }).reports.get("generate-2")).toEqual([
      "Left out /flows/secret.md: it's private.",
    ]);
  });

  it("names in the Console the pictures its context sent and those it passed on", async () => {
    const context = {
      path: "/flows/scene.md",
      files: ["/flows/Lina.md"],
      searches: [],
      messages: [],
      pictures: ["/flows/Lina.png"],
    };
    const picture = {
      pin: 1,
      path: "/flows/Lina.png",
      note: "/flows/Lina.md",
      mediaType: "image/png" as const,
      data: "AAAA",
    };
    vi.mocked(requestFlowGenerate).mockReset();
    vi.mocked(requestFlowGenerate).mockResolvedValue({
      reply: "@image_1 waits",
      model: "test/text",
      context,
      pictures: [picture],
    });
    const { flowRun, deps } = setUp(promptToText("a kite"));

    await flowRun.run();

    expect(vi.mocked(deps.modelConsole.logLlmCall).mock.calls.at(-1)?.[1]).toMatchObject({
      context: [
        "Sent as context:",
        "/flows/Lina.md",
        "With the pictures they show:",
        "/flows/Lina.png",
        "Passed on with the reply:",
        "/flows/Lina.png",
      ],
    });
  });

  it("writes a failed one's error alone", async () => {
    vi.mocked(requestFlowGenerate).mockReset();
    vi.mocked(requestFlowGenerate).mockRejectedValue(new Error("The model refused."));
    const { flowRun, deps } = setUp(promptToText("a kite"));

    await flowRun.run();

    expect(deps.modelConsole.logLlmCall).toHaveBeenCalledWith("flows/a.flow.html · Run 1 · Generate Text (AI)", {
      failed: true,
      message: "The model refused.",
      need: undefined,
    });
  });
});

describe("flowRun Cancel", () => {
  it("ends a run at once: it leaves the list, stops glowing, and shows nothing more", async () => {
    const { replies, instructions } = heldReplies();
    const { flowRun, deps, nodeEls, lastRuns } = setUp(promptToText("a kite"));
    const first = flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(1));
    expect(deps.fileWork.going).toHaveLength(1);
    lastRuns()[0].cancel();
    expect(lastRuns()).toEqual([]);
    expect(deps.fileWork.going).toEqual([]);
    expect(nodeEls.get("generate-2")?.classList.contains("running")).toBe(false);

    replies[0]("too late");
    await first;
    expect(shownReplies(deps.cards.showRunResult, "generate-2")).toEqual([]);
  });

  it("gives a node back to the run before a cancelled one", async () => {
    const { replies, instructions } = heldReplies();
    const { flowRun, deps, lastRuns } = setUp(promptToText("a kite"));
    const older = flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(1));
    const newer = flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(2));
    lastRuns()[1].cancel();
    replies[1]("cancelled");
    await newer;
    replies[0]("older");
    await older;
    expect(shownReplies(deps.cards.showRunResult, "generate-2")).toEqual(["older"]);
  });

  it("leaves the nodes to an older run when cancelled before it reached them", async () => {
    const { replies, instructions } = heldReplies();
    const { flowRun, deps, lastRuns } = setUp(promptToText("a kite"));
    const older = flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(1));
    let saved: (ok: boolean) => void = () => {};
    deps.saveNow.mockImplementationOnce(() => new Promise((resolve) => (saved = resolve)));
    const newer = flowRun.run();
    lastRuns()[1].cancel();
    saved(true);
    await newer;
    replies[0]("older");
    await older;
    expect(instructions()).toHaveLength(1);
    expect(shownReplies(deps.cards.showRunResult, "generate-2")).toEqual(["older"]);
  });

  it("tells the Tools tab the id each of its starts went with, as the start's request carries it", async () => {
    const answers = heldStarts();
    const { flowRun, lastRuns } = setUp(promptToVideo());
    const running = flowRun.run();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const { startId } = vi.mocked(requestFlowGenerateVideo).mock.calls[0][2];
    expect(startId).toMatch(/^[0-9a-f]{32}$/);
    expect(lastRuns()[0]).toMatchObject({ starts: [startId], startingJob: true, jobs: [] });
    answers[0]("job-1");
    await vi.waitFor(() => expect(lastRuns()[0]).toMatchObject({ starts: [startId], jobs: ["job-1"] }));
    lastRuns()[0].cancel();
    await running;
  });

  it("cancels the job a cancelled run started, and one it hears of only afterwards", async () => {
    const answers = heldStarts();
    const { flowRun, lastRuns } = setUp(promptToVideo());
    const known = flowRun.run();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    expect(lastRuns()[0].startingJob).toBe(true);
    answers[0]("job-1");
    await vi.waitFor(() => expect(lastRuns()[0].jobs).toEqual(["job-1"]));
    expect(lastRuns()[0].startingJob).toBe(false);
    lastRuns()[0].cancel();
    expect(cancelJob).toHaveBeenCalledWith("job-1");
    await known;

    const late = flowRun.run();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    lastRuns()[0].cancel();
    expect(cancelJob).not.toHaveBeenCalledWith("job-2");
    answers[1]("job-2");
    await late;
    expect(cancelJob).toHaveBeenCalledWith("job-2");
  });
});

describe("flowRun permissions", () => {
  it("checks the saved dependencies together after consent and stops every branch on a failure", async () => {
    const graph = promptToText("a kite");
    graph.nodes.push(node("shots", "loadTableRows", { tablePath: "shots.table.html" }));
    const { flowRun, deps } = setUp(graph);
    const check = vi.mocked(requestFlowDependencies).mockClear();
    check.mockResolvedValueOnce([{ nodeId: "shots", message: "No table at shots.table.html" }]);
    vi.mocked(requestFlowGenerate).mockClear();
    vi.mocked(requestFlowRead).mockClear();
    await flowRun.run();
    expect(check).toHaveBeenCalledExactlyOnceWith(
      "flows/a.flow.html",
      ["generate-2", "shots"],
      [],
      // The run's own clock, which a dated name is filled with.
      expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/),
      expect.any(AbortSignal),
    );
    expect(deps.ensureCapabilities.mock.invocationCallOrder[0]).toBeLessThan(check.mock.invocationCallOrder[0]);
    expect(requestFlowGenerate).not.toHaveBeenCalled();
    expect(requestFlowRead).not.toHaveBeenCalled();
    expect(deps.cards.showRunResult).toHaveBeenCalledWith(
      expect.objectContaining({ errors: new Map([["shots", "No table at shots.table.html"]]) }),
      ["shots"],
    );
    expect(deps.appMode.showResults).toHaveBeenCalledWith(expect.objectContaining({ refused: true }), ["shots"]);
  });

  it("asks for every grant the run will use together, before any node starts", async () => {
    const { replies, instructions } = heldReplies();
    const { flowRun, deps } = setUp(promptToText("a kite"));

    const running = flowRun.run();
    await vi.waitFor(() => expect(instructions()).toHaveLength(1));

    expect(deps.ensureCapabilities).toHaveBeenCalledTimes(1);
    expect(deps.ensureCapabilities).toHaveBeenCalledWith([{ type: "generateText" }], { folders: false });
    expect(deps.ensureCapabilities.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(requestFlowGenerate).mock.invocationCallOrder[0],
    );
    replies[0]("a kite, flying");
    await running;
  });

  it.each([
    ["codex", "useCodex"],
    ["antigravity", "useAntigravity"],
  ] as const)("waits for the default and asks only for %s before the run", async (agent, grant) => {
    const { flowRun, deps } = setUp(promptToText("a kite"));
    const model = agentModelRef(agent, "vendor/model");
    const ready = Promise.withResolvers<boolean>();
    deps.modelLists.ready = () => ready.promise;
    deps.modelLists.defaultOf = () => model;
    vi.mocked(requestFlowGenerate).mockReset().mockResolvedValue({ reply: "ok", model });
    const running = flowRun.run();
    await vi.waitFor(() => expect(deps.saveNow).toHaveBeenCalled());
    expect(deps.ensureCapabilities).not.toHaveBeenCalled();
    ready.resolve(true);
    await running;
    expect(deps.ensureCapabilities).toHaveBeenCalledWith([{ type: "generateText" }, { type: grant }], {
      folders: false,
    });
    expect(deps.ensureAgent).toHaveBeenCalledWith(agent);
    expect(vi.mocked(requestFlowGenerate).mock.calls[0][2].model).toBeUndefined();
    expect(vi.mocked(requestFlowGenerate).mock.calls[0][2].expectedDefault).toBe(model);
  });

  it("stops a blank choice on a failed listing but an explicit direct model needs no default", async () => {
    const graph = promptToText("a kite");
    const { flowRun, deps } = setUp(graph);
    const ready = vi.fn(async () => false);
    deps.modelLists.ready = ready;
    vi.mocked(requestFlowGenerate).mockReset().mockResolvedValue({ reply: "ok", model: "api/m" });
    await flowRun.run();
    expect(requestFlowGenerate).not.toHaveBeenCalled();
    graph.nodes[1].config.model = "api/m";
    await flowRun.run();
    expect(ready).toHaveBeenCalledOnce();
    expect(deps.ensureAgent).not.toHaveBeenCalled();
    expect(vi.mocked(requestFlowGenerate).mock.calls[0][2].model).toBe("api/m");
  });

  it("asks only for the agent named by a wire even when both the node and the default name a different one", async () => {
    const graph = promptToText("a kite");
    const fallback = agentModelRef("codex", "gpt");
    const chosen = agentModelRef("claude-subscription", "opus");
    graph.nodes[1].config.model = fallback;
    graph.nodes.push(node("pick", "text", { text: chosen }));
    graph.edges.push({ id: "model", source: "pick", sourcePort: "text", target: "generate-2", targetPort: "model" });
    const { flowRun, deps } = setUp(graph);
    deps.modelLists.defaultOf = () => fallback;
    vi.mocked(requestFlowGenerate).mockReset().mockResolvedValue({ reply: "ok", model: chosen });
    await flowRun.run();
    expect(deps.ensureCapabilities).toHaveBeenCalledWith([{ type: "generateText" }], { folders: false });
    expect(deps.ensureCapability).toHaveBeenCalledWith({ type: "useClaudeCode" });
    expect(deps.ensureCapability).not.toHaveBeenCalledWith({ type: "useCodex" });
    expect(deps.ensureAgent).toHaveBeenCalledExactlyOnceWith("claude-subscription");
    expect(vi.mocked(requestFlowGenerate).mock.calls[0][2].model).toBe(chosen);
  });

  it("lets a folder stand for the files asked for only where the run may find others as it goes", async () => {
    const load = (id: string, config = {}) => ({ id, type: "loadNote", position: { x: 0, y: 0 }, config });
    const first = load("first", { notePath: "a.md" });
    const path = { id: "path", source: "first", sourcePort: "raw", target: "second", targetPort: "path" };
    for (const [graph, folders] of [
      [{ nodes: [first], edges: [] }, false],
      [{ nodes: [first, load("second")], edges: [path] }, true],
    ] as const) {
      const { flowRun, deps } = setUp(graph as unknown as FlowGraph);
      await flowRun.run();
      expect(deps.ensureCapabilities.mock.calls[0]).toEqual([
        [{ type: "readFile", path: "space:flows/a.md" }],
        { folders },
      ]);
    }
  });

  it("runs nothing when they're refused, and marks each node whose grant was refused", async () => {
    heldReplies();
    const { flowRun, deps } = setUp(promptToText("a kite"));
    deps.ensureCapabilities.mockResolvedValueOnce({ allowed: false, asked: ["generateText"] });

    await flowRun.run();

    expect(requestFlowGenerate).not.toHaveBeenCalled();
    const [outcome, ids] = deps.cards.showRunResult.mock.calls.at(-1) ?? [];
    expect(ids).toEqual(["generate-2"]);
    expect((outcome as { errors: Map<string, string> }).errors).toEqual(
      new Map([["generate-2", "Permission denied, so nothing ran."]]),
    );
  });

  it("marks the node whose refused file has a # in its name", async () => {
    const load = { id: "load", type: "loadNote", position: { x: 0, y: 0 }, config: { notePath: "Shot%20%233.md" } };
    const { flowRun, deps } = setUp({ nodes: [load], edges: [] });
    deps.ensureCapabilities.mockResolvedValueOnce({ allowed: false, asked: ["readFile:space:flows/Shot #3.md"] });
    await flowRun.run();
    const [outcome] = deps.cards.showRunResult.mock.calls.at(-1) ?? [];
    expect((outcome as { errors: Map<string, string> }).errors).toEqual(
      new Map([["load", "Permission denied, so nothing ran."]]),
    );
  });

  it("sends no prompt when an explicit Antigravity model lacks permission", async () => {
    const graph = promptToText("a kite");
    graph.nodes[1].config.model = agentModelRef("antigravity", "flash");
    const { flowRun, deps } = setUp(graph);
    deps.ensureCapabilities.mockResolvedValueOnce({ allowed: false, asked: ["useAntigravity"] });
    vi.mocked(requestFlowGenerate).mockClear();
    await flowRun.run();
    expect(deps.ensureCapabilities).toHaveBeenCalledWith([{ type: "generateText" }, { type: "useAntigravity" }], {
      folders: false,
    });
    expect(deps.ensureAgent).not.toHaveBeenCalled();
    expect(requestFlowGenerate).not.toHaveBeenCalled();
  });

  it("waits for the space's approval once for two generations with the same agent", async () => {
    const graph = twoGenerates("a kite");
    const model = agentModelRef("codex", "gpt");
    graph.nodes[1].config.model = graph.nodes[2].config.model = model;
    const { flowRun, deps } = setUp(graph);
    const approval = Promise.withResolvers<boolean>();
    deps.ensureAgent.mockReturnValueOnce(approval.promise);
    vi.mocked(requestFlowGenerate).mockReset().mockResolvedValue({ reply: "ok", model });
    const running = flowRun.run();
    await vi.waitFor(() => expect(deps.ensureAgent).toHaveBeenCalledWith("codex"));
    expect(requestFlowGenerate).not.toHaveBeenCalled();
    approval.resolve(true);
    await running;
    expect(deps.ensureAgent).toHaveBeenCalledTimes(1);
    expect(requestFlowGenerate).toHaveBeenCalledTimes(2);
  });

  it("sends no prompt after a declined approval or a run stopped during approval", async () => {
    const graph = promptToText("a kite");
    graph.nodes[1].config.model = agentModelRef("codex", "gpt");
    const { flowRun, deps, lastRuns } = setUp(graph);
    deps.ensureAgent.mockResolvedValueOnce(false);
    vi.mocked(requestFlowGenerate).mockClear();
    await flowRun.generate("generate-2");
    expect(deps.ensureAgent).toHaveBeenCalledWith("codex");
    expect(requestFlowGenerate).not.toHaveBeenCalled();

    const approval = Promise.withResolvers<boolean>();
    deps.ensureAgent.mockReturnValueOnce(approval.promise);
    const retry = flowRun.generate("generate-2");
    await vi.waitFor(() => expect(deps.ensureAgent).toHaveBeenCalledTimes(2));
    lastRuns()[0].cancel();
    approval.resolve(true);
    await retry;
    expect(requestFlowGenerate).not.toHaveBeenCalled();
  });
});

describe("flowRun Select Item", () => {
  function chooseTitle() {
    vi.mocked(requestFlowRead).mockResolvedValue({
      kind: "table",
      columns: [{ id: "title", type: "text", label: "Title" }],
      rows: ["First", "Second"].map((title) => ({ values: { title } })),
    });
    return setUp({
      nodes: [
        node("rows", "loadTableRows", { tablePath: "titles.table.html" }),
        node("pick", "selectItem", { question: "Pick a title", template: "{{title}}", allowSkip: "true" }),
        node("title", "getField", { field1Key: "title" }),
        node("show", "showResult"),
      ],
      edges: [
        { id: "a", source: "rows", sourcePort: "rows", target: "pick", targetPort: "list" },
        { id: "b", source: "pick", sourcePort: "item", target: "title", targetPort: "object" },
        { id: "c", source: "title", sourcePort: "field_1", target: "show", targetPort: "text" },
      ],
    });
  }

  it.each([false, true])("waits for a choice and passes on its row, App mode %s", async (app) => {
    const { flowRun, deps } = chooseTitle();
    deps.appMode.isActive.mockReturnValue(app);
    const running = flowRun.run();
    await vi.waitFor(() => expect(deps.dialog.isOpen()).toBe(true));
    const radios = document.querySelectorAll<HTMLInputElement>(".flow-item-choice input");
    expect(document.activeElement).toBe(radios[0]);
    radios[1].click();
    document.querySelector<HTMLButtonElement>(".flow-item-choice .primary")?.click();
    await running;
    expect(deps.dialog.isOpen()).toBe(false);
    expect(shownReplies(deps.cards.showRunResult, "show")).toContain("Second");
  });

  it.each(["escape", "cancel"])("stops without answering on %s", async (how) => {
    const { flowRun, deps, lastRuns } = chooseTitle();
    const running = flowRun.run();
    await vi.waitFor(() => expect(deps.dialog.isOpen()).toBe(true));
    if (how === "escape") deps.dialog.escape();
    else lastRuns()[0].cancel();
    await running;
    expect(deps.dialog.isOpen()).toBe(false);
    expect(vi.mocked(logRun).mock.calls.at(-1)?.[0]).toMatchObject({ event: "end", outcome: "cancelled" });
    expect(shownReplies(deps.cards.showRunResult, "show")).toEqual([]);
  });
});

describe("flowRun For Each zones", () => {
  // Three rows, each summarized by a model call, joined after the zone.
  const summaries = (): FlowGraph => ({
    nodes: [
      node("rows-1", "loadTableRows", { tablePath: "shots.table.html" }),
      node("each-2", "forEach"),
      node("field-3", "getField", { field1Key: "title" }),
      node("ask-7", "prompt"),
      node("gen-4", "generateText"),
      node("end-5", "forEachEnd", { forEach: "each-2" }),
      node("join-6", "joinText", { separator: ", " }),
    ],
    edges: [
      { id: "e1", source: "rows-1", sourcePort: "rows", target: "each-2", targetPort: "list" },
      { id: "e2", source: "each-2", sourcePort: "item", target: "field-3", targetPort: "object" },
      { id: "e3", source: "field-3", sourcePort: "field_1", target: "ask-7", targetPort: "text" },
      { id: "e6", source: "ask-7", sourcePort: "prompt", target: "gen-4", targetPort: "prompt" },
      { id: "e4", source: "gen-4", sourcePort: "text", target: "end-5", targetPort: "value_1" },
      { id: "e5", source: "end-5", sourcePort: "list_1", target: "join-6", targetPort: "list" },
    ],
  });
  const rows = () =>
    vi.mocked(requestFlowRead).mockResolvedValue({
      kind: "table",
      columns: [{ id: "title", type: "text", label: "Title" }],
      rows: ["A", "B", "C"].map((title) => ({ values: { title } })),
    });
  const lastView = (deps: FlowRunDeps) => vi.mocked(deps.zones.show).mock.calls.at(-1)?.[2] as ZoneView | undefined;

  it("asks on the zone's label once a row has generated, and runs the rest on Continue", async () => {
    rows();
    const { replies } = heldReplies();
    const { flowRun, deps, nodeEls } = setUp(summaries());
    const running = flowRun.run();
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    expect(nodeEls.get("join-6")?.classList.contains("flow-node-waiting")).toBe(true);
    expect(nodeEls.get("join-6")?.dataset.waits).toBe("Waits for every row");

    replies[0]("one");
    await vi.waitFor(() => expect(lastView(deps)?.ask).toBeDefined());
    expect([lastView(deps)?.ask?.rest, lastView(deps)?.shown]).toEqual([2, 0]);
    lastView(deps)?.ask?.answer(true);
    await vi.waitFor(() => expect(replies).toHaveLength(3));
    replies[1]("two");
    replies[2]("three");
    await running;

    const done = lastView(deps);
    expect([done?.total, done?.shown, done?.settled, done?.running, done?.ask]).toEqual([3, 2, 3, false, undefined]);
    expect(nodeEls.get("join-6")?.classList.contains("flow-node-waiting")).toBe(false);
  });

  // The item the zone's last run ended with, read again from nothing.
  it("runs a node's Generate in the zone on the last item alone", async () => {
    rows();
    const sent = () => vi.mocked(requestFlowGenerate).mock.calls.map((call) => call[2].instruction);
    vi.mocked(requestFlowGenerate).mockReset();
    vi.mocked(requestFlowGenerate).mockImplementation(async () => ({ reply: "ok", model: "test/text" }));
    const { flowRun, deps } = setUp(summaries());
    const running = flowRun.run();
    await vi.waitFor(() => expect(lastView(deps)?.ask).toBeDefined());
    lastView(deps)?.ask?.answer(true);
    await running;
    expect(sent()).toEqual(["A", "B", "C"]);
    vi.mocked(requestFlowRead).mockClear();

    await flowRun.generate("gen-4");
    expect(sent()).toEqual(["A", "B", "C", "C"]);
    expect(requestFlowRead).not.toHaveBeenCalled();
  });

  it("runs the zone's whole list on a node's Generate before any run reached it", async () => {
    rows();
    const sent = () => vi.mocked(requestFlowGenerate).mock.calls.map((call) => call[2].instruction);
    vi.mocked(requestFlowGenerate).mockReset();
    vi.mocked(requestFlowGenerate).mockImplementation(async () => ({ reply: "ok", model: "test/text" }));
    const { flowRun, deps } = setUp(summaries());
    const running = flowRun.generate("gen-4");
    await vi.waitFor(() => expect(lastView(deps)?.ask).toBeDefined());
    lastView(deps)?.ask?.answer(true);
    await running;
    expect(sent()).toEqual(["A", "B", "C"]);
  });

  // The remembered item would stand in for what lists the items, so the
  // disabled node is seen only on the whole graph.
  it("runs and asks nothing for a Generate in the zone once what lists its items is disabled", async () => {
    rows();
    vi.mocked(requestFlowGenerate).mockReset();
    vi.mocked(requestFlowGenerate).mockImplementation(async () => ({ reply: "ok", model: "test/text" }));
    const graph = summaries();
    const { flowRun, deps } = setUp(graph);
    const running = flowRun.run();
    await vi.waitFor(() => expect(lastView(deps)?.ask).toBeDefined());
    lastView(deps)?.ask?.answer(true);
    await running;
    vi.mocked(requestFlowGenerate).mockClear();
    vi.mocked(requestFlowRead).mockClear();
    deps.ensureCapabilities.mockClear();

    (graph.nodes[0] as FlowNodeInstance).mode = "disabled";
    await flowRun.generate("gen-4");
    expect(requestFlowGenerate).not.toHaveBeenCalled();
    expect(requestFlowRead).not.toHaveBeenCalled();
    expect(deps.ensureCapabilities).not.toHaveBeenCalled();
  });

  // Its label shows the newer run from then on, so its question could never
  // be answered, and the run would wait until cancelled.
  it("stops a run waiting on the zone's label once another run of the Flow takes the zone", async () => {
    rows();
    const { replies } = heldReplies();
    const { flowRun, deps, lastRuns } = setUp(summaries());
    const first = flowRun.run();
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    replies[0]("one");
    await vi.waitFor(() => expect(lastView(deps)?.ask).toBeDefined());

    const second = flowRun.run();
    await first;
    await vi.waitFor(() => expect(replies).toHaveLength(2));
    replies[1]("one again");
    await vi.waitFor(() => expect(lastView(deps)?.ask).toBeDefined());
    lastView(deps)?.ask?.answer(true);
    await vi.waitFor(() => expect(replies).toHaveLength(4));
    replies[2]("two");
    replies[3]("three");
    await second;
    expect(lastRuns()).toEqual([]);
  });

  it("ends the run at Stop, running nothing after the zone", async () => {
    rows();
    const { replies } = heldReplies();
    const { flowRun, deps } = setUp(summaries());
    const running = flowRun.run();
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    replies[0]("one");
    await vi.waitFor(() => expect(lastView(deps)?.ask).toBeDefined());
    lastView(deps)?.ask?.answer(false);
    await running;

    expect(replies).toHaveLength(1);
    const result = vi.mocked(deps.cards.showRunResult).mock.calls.at(-1)?.[0];
    expect(result?.skipped.get("join-6")).toBe("each-2");
  });

  it("steps the zone's cards to the row its label picks, and keeps them there", async () => {
    rows();
    const { replies } = heldReplies();
    const { flowRun, deps } = setUp(summaries());
    const running = flowRun.run();
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    replies[0]("one");
    await vi.waitFor(() => expect(lastView(deps)?.ask).toBeDefined());
    lastView(deps)?.ask?.answer(true);
    await vi.waitFor(() => expect(replies).toHaveLength(3));
    replies[1]("two");
    replies[2]("three");
    await running;

    vi.mocked(deps.cards.showRunResult).mockClear();
    lastView(deps)?.step(0);
    const [shown, ids] = vi.mocked(deps.cards.showRunResult).mock.calls[0] ?? [];
    expect(ids).toEqual(["field-3", "ask-7", "gen-4"]);
    expect(shown?.outputs.get("gen-4")?.text).toEqual({ type: "text", value: "one" });
    // What feeds the zone from outside comes along, for a card that shows it.
    expect(shown?.outputs.get("rows-1")?.rows).toBeDefined();
    expect(lastView(deps)?.shown).toBe(0);
  });

  // A Generate in the zone runs one item, so the label stays the last loop's.
  describe("the label's arrows after a node's Generate", () => {
    // A run through all three rows, answered "one", "two" and "three".
    async function allRows() {
      rows();
      const { replies } = heldReplies();
      const made = setUp(summaries());
      const { flowRun, deps } = made;
      const running = flowRun.run();
      await vi.waitFor(() => expect(replies).toHaveLength(1));
      replies[0]("one");
      await vi.waitFor(() => expect(lastView(deps)?.ask).toBeDefined());
      lastView(deps)?.ask?.answer(true);
      await vi.waitFor(() => expect(replies).toHaveLength(3));
      replies[1]("two");
      replies[2]("three");
      await running;
      // The row the label shows, the cards drawn for it and the reply on them.
      const step = (index: number) => {
        vi.mocked(deps.cards.showRunResult).mockClear();
        lastView(deps)?.step(index);
        const [shown, ids] = vi.mocked(deps.cards.showRunResult).mock.calls[0] ?? [];
        return [lastView(deps)?.shown, ids, shown?.outputs.get("gen-4")?.text];
      };
      return { ...made, replies, step };
    }
    const all = ["field-3", "ask-7", "gen-4"];
    const text = (value: string) => ({ type: "text", value });

    it("step through the run's rows, the last with its new take", async () => {
      const { flowRun, replies, step } = await allRows();
      const again = flowRun.generate("gen-4");
      await vi.waitFor(() => expect(replies).toHaveLength(4));
      replies[3]("three again");
      await again;
      expect(step(0)).toEqual([0, all, text("one")]);
      expect(step(2)).toEqual([2, all, text("three again")]);
      const last = flowRun.generate("gen-4");
      await vi.waitFor(() => expect(replies).toHaveLength(5));
      replies[4]("three, once more");
      await last;
      expect(step(1)).toEqual([1, all, text("two")]);
      expect(step(2)).toEqual([2, all, text("three, once more")]);
    });

    it("step while it goes, leaving the cards of the nodes it is in to it", async () => {
      const { flowRun, deps, replies, step } = await allRows();
      const again = flowRun.generate("gen-4");
      await vi.waitFor(() => expect(replies).toHaveLength(4));
      expect(step(0)).toEqual([0, [], text("one")]);
      replies[3]("three again");
      await again;
      expect(shownReplies(deps.cards.showRunResult, "gen-4")).toEqual(["three again"]);
      expect(step(2)).toEqual([2, all, text("three again")]);
    });

    it("bring the take that landed while another Flow showed", async () => {
      const { flowRun, open, replies, step } = await allRows();
      const again = flowRun.generate("gen-4");
      await vi.waitFor(() => expect(replies).toHaveLength(4));
      open(promptToText("elsewhere"), "flows/b.flow.html");
      replies[3]("three again");
      await again;
      open(summaries(), "flows/a.flow.html");
      expect(step(0)).toEqual([0, all, text("one")]);
      expect(step(2)).toEqual([2, all, text("three again")]);
    });

    it("leave a run waiting at the zone to wait for its answer", async () => {
      const { flowRun, deps, replies } = await allRows();
      const second = flowRun.run();
      await vi.waitFor(() => expect(replies).toHaveLength(4));
      replies[3]("one, second run");
      await vi.waitFor(() => expect(lastView(deps)?.ask).toBeDefined());
      const again = flowRun.generate("gen-4");
      await vi.waitFor(() => expect(replies).toHaveLength(5));
      replies[4]("three again");
      await again;
      lastView(deps)?.ask?.answer(true);
      await vi.waitFor(() => expect(replies).toHaveLength(7));
      replies[5]("two, second run");
      replies[6]("three, second run");
      await second;
      const done = lastView(deps);
      expect([done?.settled, done?.running, done?.ask]).toEqual([3, false, undefined]);
    });

    it("go back to the run before one that was cancelled", async () => {
      const { flowRun, deps, lastRuns, replies, step } = await allRows();
      const second = flowRun.run();
      await vi.waitFor(() => expect(replies).toHaveLength(4));
      replies[3]("one, second run");
      await vi.waitFor(() => expect(lastView(deps)?.ask).toBeDefined());
      lastRuns()[0]?.cancel();
      await second;
      const shown = lastView(deps);
      expect([shown?.settled, shown?.running, shown?.ask]).toEqual([3, false, undefined]);
      expect(step(0)).toEqual([0, all, text("one")]);
    });
  });

  it("asks above App mode's results when App mode shows, and goes on with the answer", async () => {
    rows();
    const { replies } = heldReplies();
    const { flowRun, deps } = setUp(summaries());
    vi.mocked(deps.appMode.isActive).mockReturnValue(true);
    const removed = vi.fn();
    vi.mocked(deps.appMode.showAsk).mockReturnValue(removed);
    const running = flowRun.run();
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    replies[0]("one");
    await vi.waitFor(() => expect(deps.appMode.showAsk).toHaveBeenCalled());
    const ask = vi.mocked(deps.appMode.showAsk).mock.calls[0]?.[0];
    expect([ask?.flowPath, ask?.title, ask?.rest, ask?.files]).toEqual(["flows/a.flow.html", "Row 1 done", 2, []]);
    expect(lastView(deps)?.ask).toBeUndefined();
    ask?.answer(true);
    await vi.waitFor(() => expect(replies).toHaveLength(3));
    replies[1]("two");
    replies[2]("three");
    await running;
    expect(removed).toHaveBeenCalledOnce();
  });
});

describe("a Save Image's own Save", () => {
  const wire = (from: string, to: string) => {
    const [source, sourcePort] = from.split(".");
    const [target, targetPort] = to.split(".");
    return { id: `${from}>${to}`, source, sourcePort, target, targetPort };
  };
  const inverted = (media: Media) => adjustMedia(media, { filter: "invert", amount: 100 });
  const photo = (name: string) =>
    fileMedia(`space:flows/${name}`, name.charCodeAt(0).toString(16).repeat(32), "image/png", {
      width: 40,
      height: 30,
    });
  // A generated picture, told from any other by its bytes.
  const take = (says: string) => ({
    image: { mediaType: "image/png", data: btoa(`picture ${says}`) },
    path: `renders/${says}.png`,
    model: "test/image",
    take: 1,
    reused: false,
    warnings: [],
  });
  const madeOf = (says: string) => inverted(inlineMedia("image/png", btoa(`picture ${says}`))).id;

  const loaded = (): FlowGraph => ({
    nodes: [
      node("load-1", "loadImage", { imagePath: "a.png" }),
      node("invert-2", "invert"),
      node("save-3", "saveImage", { folderPath: "shots", name: "kite" }),
    ],
    edges: [wire("load-1.image", "invert-2.media"), wire("invert-2.media", "save-3.image")],
  });
  const generated = (): FlowGraph => ({
    nodes: [
      node("ask-1", "prompt", { text: "a kite" }),
      node("make-2", "generateImage", { outputFolderPath: "renders" }),
      node("invert-3", "invert"),
      node("save-4", "saveImage", { folderPath: "shots", name: "kite" }),
    ],
    edges: [
      wire("ask-1.prompt", "make-2.prompt"),
      wire("make-2.image", "invert-3.media"),
      wire("invert-3.media", "save-4.image"),
    ],
  });
  // A picture made for each row, inverted and saved under the row's title.
  const eachMade = (): FlowGraph => ({
    nodes: [
      node("rows-1", "loadTableRows", { tablePath: "shots.table.html" }),
      node("each-2", "forEach"),
      node("title-3", "getField", { field1Key: "title" }),
      node("ask-4", "prompt"),
      node("make-5", "generateImage", { outputFolderPath: "renders" }),
      node("invert-6", "invert"),
      node("save-7", "saveImage", { folderPath: "shots" }),
      node("end-8", "forEachEnd", { forEach: "each-2" }),
    ],
    edges: [
      wire("rows-1.rows", "each-2.list"),
      wire("each-2.item", "title-3.object"),
      wire("title-3.field_1", "ask-4.text"),
      wire("title-3.field_1", "save-7.name"),
      wire("ask-4.prompt", "make-5.prompt"),
      wire("make-5.image", "invert-6.media"),
      wire("invert-6.media", "save-7.image"),
      wire("save-7.path", "end-8.value_1"),
    ],
  });

  function ready(graph: FlowGraph) {
    vi.mocked(requestFlowRead).mockReset();
    vi.mocked(requestFlowRead).mockImplementation(async (_kind, _path, target) =>
      target.endsWith(".table.html")
        ? {
            kind: "table",
            columns: [{ id: "title", type: "text", label: "Title" }],
            rows: ["dawn", "dusk"].map((title) => ({ values: { title } })),
          }
        : { kind: "image", mediaType: "image/png", digest: photo("a.png").id, size: 3, width: 40, height: 30 },
    );
    vi.mocked(requestFlowGenerateImage).mockReset();
    vi.mocked(requestFlowFindImage).mockReset().mockResolvedValue(null);
    vi.mocked(requestFlowSaveImage)
      .mockReset()
      .mockImplementation(async (_kind, _path, { targetPath }) => ({
        path: targetPath.replace("space:", ""),
        kept: false,
      }));
    vi.mocked(logRun).mockClear();
    const made = setUp(graph);
    const [saveId] = graph.nodes.flatMap((each) => (each.type === "saveImage" ? [each.id] : []));
    return {
      ...made,
      press: () => made.flowRun.generate(saveId),
      // What was saved: each picture by its id, under the name it was given.
      saved: () =>
        vi.mocked(requestFlowSaveImage).mock.calls.map(([, , { targetPath, image }]) => [targetPath, image.id]),
      // What the card was last told: an error, or a line.
      says: () => {
        const [outcome] =
          made.deps.cards.showRunResult.mock.calls.filter(([, ids]) => ids?.includes(saveId)).at(-1) ?? [];
        return outcome?.errors.get(saveId) ?? outcome?.reports?.get(saveId)?.join();
      },
      view: () => vi.mocked(made.deps.zones.show).mock.calls.at(-1)?.[2] as ZoneView | undefined,
      // A Run through every row, answering the ask after the first.
      async runAll() {
        const running = made.flowRun.run();
        await vi.waitFor(() => expect(vi.mocked(made.deps.zones.show).mock.calls.at(-1)?.[2]?.ask).toBeDefined());
        vi.mocked(made.deps.zones.show).mock.calls.at(-1)?.[2]?.ask?.answer(true);
        await running;
        vi.mocked(requestFlowSaveImage).mockClear();
      },
    };
  }

  it("saves what reaches it, asking for its folder and its reads together, and is no run", async () => {
    const { deps, lastRuns, press, saved, says } = ready(loaded());
    await press();
    expect(saved()).toEqual([["space:flows/shots/kite.png", inverted(photo("a.png")).id]]);
    expect(deps.ensureCapabilities.mock.calls).toEqual([
      [
        [
          { type: "readFile", path: "space:flows/a.png" },
          { type: "writeDocument", path: "space:flows/shots" },
        ],
        { folders: false },
      ],
    ]);
    expect(says()).toBe("Saved as kite.png.");
    expect(deps.flushSave).toHaveBeenCalledWith("flows/a.flow.html");
    expect([logRun, deps.saveNow, deps.spent].map((each) => vi.mocked(each).mock.calls.length)).toEqual([0, 0, 0]);
    expect(lastRuns()).toEqual([]);
    expect(deps.cards.showGenerating.mock.calls).toEqual([
      ["save-3", true],
      ["save-3", false],
    ]);
  });

  it("takes a Generate's last result, and generates nothing", async () => {
    const { flowRun, deps, press, saved } = ready(generated());
    vi.mocked(requestFlowGenerateImage).mockResolvedValue(take("one"));
    await flowRun.run();
    deps.ensureCapabilities.mockClear();
    await press();
    expect(saved()).toEqual([
      ["space:flows/shots/kite.png", madeOf("one")],
      ["space:flows/shots/kite.png", madeOf("one")],
    ]);
    expect(requestFlowGenerateImage).toHaveBeenCalledOnce();
    expect(requestFlowFindImage).not.toHaveBeenCalled();
    expect(deps.ensureCapabilities.mock.calls).toEqual([
      [[{ type: "writeDocument", path: "space:flows/shots" }], { folders: false }],
    ]);
  });

  // As after the page reloads.
  it("looks for the result once where the page has none, and goes by it from then on", async () => {
    const { press, saved } = ready(generated());
    vi.mocked(requestFlowFindImage).mockResolvedValue(take("found"));
    await press();
    await press();
    expect(saved()).toEqual([
      ["space:flows/shots/kite.png", madeOf("found")],
      ["space:flows/shots/kite.png", madeOf("found")],
    ]);
    expect(requestFlowFindImage).toHaveBeenCalledOnce();
    expect(requestFlowGenerateImage).not.toHaveBeenCalled();
  });

  it("says what to press where there is nothing to save, on its own card", async () => {
    const none = ready(generated());
    await none.press();
    expect(none.says()).toBe('Nothing to save yet. Press Generate on "Generate Image (AI)" first.');

    // A text the Flow never made can't be looked for, so nothing is asked.
    const graph = loaded();
    graph.nodes.push(node("ask-4", "prompt", { text: "name it" }), node("name-5", "generateText"));
    graph.edges.push(wire("ask-4.prompt", "name-5.prompt"), wire("name-5.text", "save-3.name"));
    const text = ready(graph);
    await text.press();
    expect(text.says()).toBe('Nothing to save yet. Press Generate on "Generate Text (AI)" first.');
    expect(text.deps.ensureCapabilities).not.toHaveBeenCalled();
    expect(requestFlowSaveImage).not.toHaveBeenCalled();
  });

  it("saves nothing without the permission, or while the Flow can't be saved", async () => {
    const { deps, press, says } = ready(loaded());
    deps.ensureCapabilities.mockResolvedValueOnce({ allowed: false, asked: ["writeDocument:space:flows/shots"] });
    await press();
    expect(says()).toBe("Permission denied, so nothing was saved.");
    deps.ensureCapabilities.mockClear();
    deps.flushSave.mockResolvedValueOnce(false);
    await press();
    expect(says()).toBe("Couldn't save the Flow first. The status bar says why.");
    expect(deps.ensureCapabilities).not.toHaveBeenCalled();
    expect(requestFlowSaveImage).not.toHaveBeenCalled();
  });

  it("stops when it is pressed again, writing nothing", async () => {
    const { deps, press, saved } = ready(loaded());
    let answer = () => {};
    const read = vi.mocked(requestFlowRead).getMockImplementation();
    vi.mocked(requestFlowRead).mockImplementation(async (...given) => {
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return read?.(...given) as never;
    });
    const first = press();
    await vi.waitFor(() => expect(requestFlowRead).toHaveBeenCalled());
    await press();
    expect(deps.cards.showGenerating).toHaveBeenLastCalledWith("save-3", false);
    answer();
    await first;
    expect(saved()).toEqual([]);
  });

  it("saves the row its card shows, in a For Each zone", async () => {
    const { press, runAll, saved, view, deps } = ready(eachMade());
    vi.mocked(requestFlowGenerateImage).mockImplementation(async (_kind, _path, { prompt }) => take(prompt));
    await runAll();
    await press();
    view()?.step(0);
    // Its line comes back with it.
    const [shown] = deps.cards.showRunResult.mock.calls.at(-1) ?? [];
    expect(shown?.reports?.get("save-7")).toEqual(["Saved as dawn.png."]);
    await press();
    expect(saved()).toEqual([
      ["space:flows/shots/dusk.png", madeOf("dusk")],
      ["space:flows/shots/dawn.png", madeOf("dawn")],
    ]);
    expect(requestFlowGenerateImage).toHaveBeenCalledTimes(2);
  });

  // With nothing made for the first row, there is no question before the rest.
  it("never saves another row's picture where the row shown has none", async () => {
    const { flowRun, press, saved, says, view } = ready(eachMade());
    vi.mocked(requestFlowGenerateImage).mockImplementation(async (_kind, _path, { prompt }) => {
      if (prompt === "dawn") throw new Error("Refused");
      return take(prompt);
    });
    await flowRun.run();
    expect(saved()).toEqual([["space:flows/shots/dusk.png", madeOf("dusk")]]);
    vi.mocked(requestFlowSaveImage).mockClear();
    view()?.step(0);
    await press();
    expect(vi.mocked(requestFlowFindImage).mock.calls.map(([, , { prompt }]) => prompt)).toEqual(["dawn"]);
    expect([saved(), says()]).toEqual([[], 'Nothing to save yet. Press Generate on "Generate Image (AI)" first.']);
  });

  // Cards in a zone aren't refreshed, so without this the only way to save a
  // new take through the nodes after it is a Run, which pays for every row.
  describe("after a Generate in a For Each zone", () => {
    const handed = (deps: ReturnType<typeof ready>["deps"]) =>
      deps.cards.handOn.mock.calls.map(([outputs, to]) => {
        const image = (outputs as ReadonlyMap<string, Record<string, unknown>>).get("make-5")?.image as
          | Media
          | undefined;
        return [image?.id, [...(to as string[])].sort()];
      });
    const takeId = (says: string) => inlineMedia("image/png", btoa(`picture ${says}`)).id;

    it("goes by the new take, as the cards after it do", async () => {
      const { deps, flowRun, press, runAll, saved } = ready(eachMade());
      vi.mocked(requestFlowGenerateImage).mockImplementation(async (_kind, _path, { prompt }) => take(prompt));
      await runAll();
      deps.cards.handOn.mockClear();
      vi.mocked(requestFlowGenerateImage).mockResolvedValue(take("dusk again"));
      await flowRun.generate("make-5");
      expect(handed(deps)).toEqual([[takeId("dusk again"), ["invert-6", "save-7"]]]);
      await press();
      expect(saved()).toEqual([["space:flows/shots/dusk.png", madeOf("dusk again")]]);
    });

    // It runs on the last row, whichever the zone's label shows.
    it("keeps the row its card shows where the take is another row's", async () => {
      const { deps, flowRun, press, runAll, saved, view } = ready(eachMade());
      vi.mocked(requestFlowGenerateImage).mockImplementation(async (_kind, _path, { prompt }) => take(prompt));
      await runAll();
      view()?.step(0);
      deps.cards.handOn.mockClear();
      vi.mocked(requestFlowGenerateImage).mockResolvedValue(take("dusk again"));
      await flowRun.generate("make-5");
      expect(handed(deps)).toEqual([]);
      await press();
      expect(saved()).toEqual([["space:flows/shots/dawn.png", madeOf("dawn")]]);
      view()?.step(1);
      await press();
      expect(saved().at(-1)).toEqual(["space:flows/shots/dusk.png", madeOf("dusk again")]);
    });

    it("goes by the row the label shows, once a first Generate ran them all", async () => {
      const { deps, flowRun, press, saved, view } = ready(eachMade());
      vi.mocked(requestFlowGenerateImage).mockImplementation(async (_kind, _path, { prompt }) => take(prompt));
      const running = flowRun.generate("make-5");
      await vi.waitFor(() => expect(view()?.ask).toBeDefined());
      view()?.ask?.answer(true);
      await running;
      expect(handed(deps).at(-1)).toEqual([takeId("dusk"), ["invert-6", "save-7"]]);
      view()?.step(0);
      expect(handed(deps).at(-1)).toEqual([takeId("dawn"), ["invert-6", "save-7"]]);
      await press();
      expect(saved()).toEqual([["space:flows/shots/dawn.png", madeOf("dawn")]]);
    });

    it("goes by a take from outside the zone, which every row is given", async () => {
      const graph = eachMade();
      graph.nodes.push(
        node("ask-9", "prompt", { text: "a frame" }),
        node("frame-10", "generateImage", { outputFolderPath: "renders" }),
      );
      graph.edges = graph.edges.filter((edge) => edge.target !== "invert-6");
      graph.edges.push(wire("ask-9.prompt", "frame-10.prompt"), wire("frame-10.image", "invert-6.media"));
      const { flowRun, press, runAll, saved, view } = ready(graph);
      vi.mocked(requestFlowGenerateImage).mockImplementation(async (_kind, _path, { prompt }) => take(prompt));
      await runAll();
      view()?.step(0);
      vi.mocked(requestFlowGenerateImage).mockResolvedValue(take("a new frame"));
      await flowRun.generate("frame-10");
      await press();
      view()?.step(1);
      await press();
      expect(saved()).toEqual([
        ["space:flows/shots/dawn.png", madeOf("a new frame")],
        ["space:flows/shots/dusk.png", madeOf("a new frame")],
      ]);
    });
  });
});
