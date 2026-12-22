// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PortValue } from "../../../src/protocol/flowExecutors.ts";
import type { FlowGraph, FlowNodeInstance } from "../../../src/protocol/types.ts";
import {
  type FlowFileResponse,
  requestFlowCanvasPicture,
  requestFlowGenerate,
  requestFlowRead,
  requestFlowWrite,
} from "../../../web/core/apiClient.ts";
import { createLiveRefresh, REFRESH_DELAY_MS } from "../../../web/flow/liveRefresh.ts";
import { createRunMemory } from "../../../web/flow/runMemory.ts";
import { fakeFileWork } from "../support/fakeFileWork.ts";

// Cards that follow an edit with nobody pressing Run: what they show, what
// they never do, and how they give way to a run.

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requestFlowGenerate: vi.fn(),
  requestFlowWrite: vi.fn(),
  requestFlowRead: vi.fn(),
  requestFlowCanvasPicture: vi.fn(),
  fetchCanvasLayers: vi.fn(async () => []),
}));

const PATH = "flows/a.flow.html";
const node = (id: string, type: string, config: Record<string, unknown> = {}): FlowNodeInstance => ({
  id,
  type,
  position: { x: 0, y: 0 },
  config,
});
const wire = (source: string, sourcePort: string, target: string, targetPort: string) => ({
  id: `${source}.${sourcePort}>${target}.${targetPort}`,
  source,
  sourcePort,
  target,
  targetPort,
});
// One text layer, so one pin.
const CANVAS = node("canvas-2", "loadCanvas", {
  canvasPath: "a.canvas.html",
  layers: [{ id: "l_00000001", name: "title", kind: "text" }],
});
const typed = (value: string): FlowGraph => ({
  nodes: [node("text-1", "text", { text: value }), node("show-2", "showText")],
  edges: [wire("text-1", "text", "show-2", "text")],
});

function setUp(graph: FlowGraph, granted: string[] = []) {
  const state = { graph, paused: false, path: PATH, saves: true };
  const values = new Map<string, unknown>();
  const notes = new Map<string, string>();
  const REFRESHED = new Set(["showText", "showObject", "chart", "loadCanvas"]);
  const typeOf = (id: string) => state.graph.nodes.find((each) => each.id === id)?.type ?? "";
  const cards = {
    refreshes: (id: string) => REFRESHED.has(typeOf(id)),
    clearRunState: vi.fn((only?: readonly string[]) => {
      for (const id of only ?? [...values.keys()]) {
        if (typeOf(id) !== "loadCanvas") values.delete(id);
        notes.delete(id);
      }
    }),
    showRunResult: vi.fn(
      (outcome: { outputs: ReadonlyMap<string, Record<string, PortValue | undefined>> }, only?: readonly string[]) => {
        for (const id of only ?? []) {
          const { text, object, image } = outcome.outputs.get(id) ?? {};
          const shown = text ?? object ?? image;
          if (cards.refreshes(id) && shown) values.set(id, "value" in shown ? shown.value : shown);
        }
      },
    ),
    emptyResults: vi.fn((ids: readonly string[]) => {
      for (const id of ids) if (typeOf(id) !== "loadCanvas") values.delete(id);
    }),
    showNote: vi.fn((id: string, message: string | undefined) => {
      if (message === undefined) notes.delete(id);
      else notes.set(id, message);
    }),
  };
  const memoryOf = createRunMemory(() => "");
  const flushSave = vi.fn(async () => state.saves);
  const file = () => ({ path: state.path }) as FlowFileResponse;
  const pickedImages = new Map<string, { mediaType: string; data: string; name: string }>();
  const grantedCapabilities = new Set(granted);
  const fileWork = fakeFileWork();
  const refresh = createLiveRefresh({
    flow: () => ({ file: file(), grantedCapabilities }),
    graph: () => state.graph,
    paused: () => state.paused,
    flushSave,
    memory: memoryOf,
    pickedImages,
    cards,
    fileWork,
  });
  return {
    state,
    values,
    notes,
    cards,
    flushSave,
    pickedImages,
    grantedCapabilities,
    fileWork,
    refresh,
    memory: memoryOf(PATH),
    // The Flow opened: each card built, then left to settle.
    async open() {
      for (const each of state.graph.nodes) refresh.drawn(each.id);
      await settle();
    },
    async edit(change: (graph: FlowGraph) => void) {
      change(state.graph);
      refresh.changed();
      await settle();
    },
    // A run that gave `outputs`, as flowRun.ts reports one.
    remember(outputs: Record<string, Record<string, PortValue>>) {
      const none = { errors: new Map(), reasons: new Map(), needs: new Map() };
      memoryOf(PATH).record({
        ...none,
        outputs: new Map(Object.entries(outputs)),
        fingerprints: new Map(),
        skipped: new Map(),
      });
    },
  };
}

const settle = () => vi.advanceTimersByTimeAsync(REFRESH_DELAY_MS);
const say = (value: string): Record<string, PortValue> => ({ text: { type: "text", value } });
const textOf = (graph: FlowGraph, value: string) => {
  graph.nodes[0].config.text = value;
};

beforeEach(() => {
  vi.useFakeTimers();
  for (const call of [requestFlowGenerate, requestFlowWrite, requestFlowRead, requestFlowCanvasPicture])
    vi.mocked(call).mockReset();
  // jsdom loads no picture, so its size never comes.
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 4;
      naturalHeight = 2;
      onload?: () => void;
      set src(_: string) {
        queueMicrotask(() => this.onload?.());
      }
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a refresh", () => {
  it("shows what the graph gives on opening it, writing nothing", async () => {
    const { open, values, flushSave } = setUp(typed("a kite"));
    await open();
    expect(values.get("show-2")).toBe("a kite");
    // It only waits for what is queued: opening a Flow queues nothing.
    expect(flushSave).toHaveBeenCalledWith(PATH);
  });

  it("follows a value and a wire once the edit settles", async () => {
    const { edit, open, refresh, state, values } = setUp(typed("a kite"));
    await open();
    textOf(state.graph, "a red k");
    refresh.changed();
    await vi.advanceTimersByTimeAsync(REFRESH_DELAY_MS - 1);
    textOf(state.graph, "a red kite");
    refresh.changed();
    await vi.advanceTimersByTimeAsync(REFRESH_DELAY_MS - 1);
    expect(values.get("show-2")).toBe("a kite");
    await vi.advanceTimersByTimeAsync(1);
    expect(values.get("show-2")).toBe("a red kite");

    await edit((graph) => {
      graph.edges = [];
    });
    expect(values.has("show-2")).toBe(false);
  });

  it("runs nothing for an edit that changes no card's value, a drag above all", async () => {
    const { cards, edit, fileWork, flushSave, open } = setUp(typed("a kite"));
    await open();
    cards.showRunResult.mockClear();
    flushSave.mockClear();
    await edit((graph) => {
      graph.nodes[0].position = { x: 90, y: 40 };
      graph.nodes.push(node("text-3", "text", { text: "loose" }));
    });
    expect(cards.showRunResult).not.toHaveBeenCalled();
    expect(flushSave).not.toHaveBeenCalled();
    expect(fileWork.start).toHaveBeenCalledOnce();
  });

  it("does nothing while paused, or while the save it reads from hasn't landed", async () => {
    const { edit, open, refresh, state, values } = setUp(typed("a kite"));
    state.paused = true;
    await open();
    expect(values.size).toBe(0);
    state.paused = false;
    state.saves = false;
    refresh.retry();
    await settle();
    expect(values.size).toBe(0);
    state.saves = true;
    await edit(() => {});
    expect(values.get("show-2")).toBe("a kite");
  });

  it("never calls a model or writes, and passes on what the last run gave", async () => {
    const graph: FlowGraph = {
      nodes: [
        node("text-1", "text", { text: "Describe a kite" }),
        node("prompt-2", "prompt"),
        node("gen-3", "generateText"),
        node("show-4", "showText"),
        node("write-5", "writeNote", { notePath: "out.md" }),
      ],
      edges: [
        wire("text-1", "text", "prompt-2", "text"),
        wire("prompt-2", "prompt", "gen-3", "prompt"),
        wire("gen-3", "text", "show-4", "text"),
        wire("show-4", "text", "write-5", "text"),
      ],
    };
    const all = ["generateText", "writeDocument:space:flows/out.md"];
    const { edit, open, remember, values } = setUp(graph, all);
    await open();
    expect(values.has("show-4")).toBe(false);
    remember({ "gen-3": say("A red kite.") });
    await edit((live) => textOf(live, "Describe a boat"));
    expect(values.get("show-4")).toBe("A red kite.");
    expect(requestFlowGenerate).not.toHaveBeenCalled();
    expect(requestFlowWrite).not.toHaveBeenCalled();
  });

  it("goes one at a time, and ends on the newest edit", async () => {
    const canvas: FlowGraph = {
      nodes: [node("text-1", "text", { text: "one" }), CANVAS],
      edges: [wire("text-1", "text", "canvas-2", "l_00000001.text")],
    };
    const drawn: ((data: string) => void)[] = [];
    vi.mocked(requestFlowCanvasPicture).mockImplementation(
      () =>
        new Promise((resolve) => {
          drawn.push((data) => resolve({ kind: "image", mediaType: "image/png", data }));
        }),
    );
    const { edit, fileWork, open, refresh, state, values } = setUp(canvas, ["readFile:space:flows/a.canvas.html"]);
    await open();
    await edit((graph) => textOf(graph, "two"));
    await edit((graph) => textOf(graph, "three"));
    expect(drawn).toHaveLength(1);
    drawn[0]("first");
    await settle();
    expect(values.get("canvas-2")).toMatchObject({ data: "first" });
    expect(vi.mocked(requestFlowCanvasPicture).mock.calls.map((call) => call[3][0].text)).toEqual(["one", "three"]);
    // One spinner over both, an edit waiting out its pause included.
    textOf(state.graph, "four");
    refresh.changed();
    drawn[1]("last");
    await vi.advanceTimersByTimeAsync(0);
    expect(values.get("canvas-2")).toMatchObject({ data: "last" });
    expect(fileWork.going).toEqual([`Updating ${PATH} on ${PATH}`]);
    await settle();
    drawn[2]("after");
    await settle();
    expect(fileWork.start).toHaveBeenCalledOnce();
    expect(fileWork.going).toEqual([]);
  });
});

describe("a refresh that can't show a value", () => {
  const noted = (): FlowGraph => ({
    nodes: [node("note-1", "loadNote", { notePath: "a.md" }), node("show-2", "showText"), ...typed("a kite").nodes],
    edges: [wire("note-1", "body", "show-2", "text")],
  });
  const graph = (): FlowGraph => {
    const { nodes, edges } = noted();
    const [note, show, text] = nodes;
    return {
      nodes: [note, show, text, node("show-4", "showText")],
      edges: [...edges, wire("text-1", "text", "show-4", "text")],
    };
  };

  it("says a grant is missing on the node that needs it, asking nobody, and tries again once it's given", async () => {
    vi.mocked(requestFlowRead).mockResolvedValue({ kind: "text", content: "Once." });
    const { grantedCapabilities, notes, open, refresh, values } = setUp(graph());
    await open();
    expect([...notes]).toEqual([["note-1", "Needs permission. Run asks for it."]]);
    expect(requestFlowRead).not.toHaveBeenCalled();
    expect(values.get("show-4")).toBe("a kite");

    grantedCapabilities.add("readFile:space:flows/a.md");
    refresh.retry();
    await settle();
    expect(notes.size).toBe(0);
    expect(values.get("show-2")).toBe("Once.");
  });

  it("says why a node failed on its own card, and empties what it feeds", async () => {
    vi.mocked(requestFlowRead).mockRejectedValue(new Error("No file at flows/a.md"));
    const { notes, open, remember, values } = setUp(graph(), ["readFile:space:flows/a.md"]);
    remember({});
    values.set("show-2", "from an earlier run");
    await open();
    expect([...notes]).toEqual([["note-1", "No file at flows/a.md"]]);
    expect([...values.keys()]).toEqual(["show-4"]);
  });
});

describe("a refresh beside a run", () => {
  it("leaves a run's cards to it, and its results standing until something they came from changes", async () => {
    const { cards, edit, open, refresh, state, values } = setUp(typed("a kite"));
    await open();
    const hold = refresh.runStarting(PATH, ["text-1", "show-2"]);
    cards.showRunResult.mockClear();
    refresh.retry();
    await settle();
    values.set("show-2", "what the run gave");
    hold.shown("show-2");
    // What a run moves on, an Int's value, isn't an edit.
    textOf(state.graph, "the next value");
    hold.ended();
    await settle();
    expect(values.get("show-2")).toBe("what the run gave");
    expect(cards.showRunResult).not.toHaveBeenCalled();
    await edit((graph) => textOf(graph, "typed after"));
    expect(values.get("show-2")).toBe("typed after");
  });

  it("shows an edit made while the run went, once the run has shown its own", async () => {
    const { edit, open, refresh, values } = setUp(typed("a kite"));
    await open();
    const hold = refresh.runStarting(PATH, ["text-1", "show-2"]);
    await edit((graph) => textOf(graph, "typed meanwhile"));
    expect(values.get("show-2")).toBe("a kite");
    values.set("show-2", "a kite, from the run");
    hold.shown("show-2");
    await settle();
    expect(values.get("show-2")).toBe("typed meanwhile");
    hold.ended();
    await settle();
    expect(values.get("show-2")).toBe("typed meanwhile");
  });

  it("fills the cards a stopped run emptied", async () => {
    const { cards, open, refresh, values } = setUp(typed("a kite"));
    await open();
    const hold = refresh.runStarting(PATH, ["text-1", "show-2"]);
    cards.clearRunState();
    hold.ended();
    await settle();
    expect(values.get("show-2")).toBe("a kite");
  });

  it("shows a Generate's new result in what it feeds", async () => {
    const graph: FlowGraph = {
      nodes: [node("gen-1", "generateText"), node("show-2", "showText")],
      edges: [wire("gen-1", "text", "show-2", "text")],
    };
    const { open, refresh, remember, values } = setUp(graph);
    await open();
    const hold = refresh.runStarting(PATH, ["gen-1"]);
    hold.shown("gen-1");
    remember({ "gen-1": say("A red kite.") });
    hold.ended();
    await settle();
    expect(values.get("show-2")).toBe("A red kite.");
  });

  it("drops a pass a run overtakes, and one left behind by another Flow", async () => {
    const canvas: FlowGraph = {
      nodes: [node("text-1", "text", { text: "one" }), CANVAS],
      edges: [wire("text-1", "text", "canvas-2", "l_00000001.text")],
    };
    const drawn: ((data: string) => void)[] = [];
    vi.mocked(requestFlowCanvasPicture).mockImplementation(
      () =>
        new Promise((resolve) => {
          drawn.push((data) => resolve({ kind: "image", mediaType: "image/png", data }));
        }),
    );
    const { open, refresh, state, values } = setUp(canvas, ["readFile:space:flows/a.canvas.html"]);
    await open();
    const hold = refresh.runStarting(PATH, ["text-1", "canvas-2"]);
    drawn[0]("overtaken");
    await settle();
    expect(values.size).toBe(0);
    hold.ended();
    await settle();
    expect(drawn).toHaveLength(2);

    refresh.stop();
    state.path = "flows/b.flow.html";
    state.graph = typed("another Flow");
    await open();
    drawn[1]("left behind");
    await settle();
    expect([...values]).toEqual([["show-2", "another Flow"]]);
  });
});
