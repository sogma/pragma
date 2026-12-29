// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type PortValue, promptOf } from "../../../src/protocol/flowExecutors.ts";
import { nodePorts } from "../../../src/protocol/flowNodes.ts";
import { adjustMedia } from "../../../src/protocol/mediaSteps.ts";
import { fileMedia, inlineMedia } from "../../../src/protocol/mediaValue.ts";
import type { FlowGraph, FlowNodeInstance } from "../../../src/protocol/types.ts";
import {
  type FlowFileResponse,
  fetchKeptFile,
  requestFlowCanvasPicture,
  requestFlowGenerate,
  requestFlowGenerateImage,
  requestFlowGenerateObjects,
  requestFlowGenerateOptions,
  requestFlowGenerateVideo,
  requestFlowRead,
  requestFlowSaveImage,
  requestFlowWrite,
} from "../../../web/core/apiClient.ts";
import { LIVE_LIMIT_MS, TOO_SLOW_TO_FOLLOW } from "../../../web/flow/appletCalls.ts";
import { runInputs } from "../../../web/flow/appletFrame.ts";
import { createLiveRefresh, REFRESH_DELAY_MS } from "../../../web/flow/liveRefresh.ts";
import { createRunMemory } from "../../../web/flow/runMemory.ts";
import { appletFile, fakeAppletFrames } from "../support/fakeAppletFrames.ts";
import { fakeFileWork } from "../support/fakeFileWork.ts";

// Cards that follow an edit with nobody pressing Run: what they show, what
// they never do, and how they give way to a run.

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requestFlowGenerate: vi.fn(),
  requestFlowGenerateImage: vi.fn(),
  requestFlowGenerateObjects: vi.fn(),
  requestFlowGenerateOptions: vi.fn(),
  requestFlowGenerateVideo: vi.fn(),
  requestFlowWrite: vi.fn(),
  requestFlowSaveImage: vi.fn(),
  requestFlowRead: vi.fn(),
  fetchKeptFile: vi.fn(),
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
  const heard = new Map<string, Record<string, PortValue>>();
  const REFRESHED = new Set(["showText", "showObject", "chart", "loadCanvas"]);
  const typeOf = (id: string) => state.graph.nodes.find((each) => each.id === id)?.type ?? "";
  const takesInputs = (id: string) => {
    const applet = state.graph.nodes.find((each) => each.id === id);
    return !!applet && nodePorts(applet).inputs.length > 0;
  };
  // The Generate cards with their Prompt section open, and what each shows.
  const sections = new Set<string>();
  const prompts = new Map<string, string | undefined>();
  const cards = {
    refreshes: (id: string) => REFRESHED.has(typeOf(id)) || (typeOf(id) === "applet" && takesInputs(id)),
    showsBrought: (id: string) => sections.has(id),
    showBrought: vi.fn(
      (id: string, outputs: ReadonlyMap<string, Record<string, PortValue | undefined>> | undefined) => {
        const edge = state.graph.edges.find((each) => each.target === id && each.targetPort === "prompt");
        prompts.set(id, outputs && edge && promptOf(outputs.get(edge.source)?.[edge.sourcePort]).text);
      },
    ),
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
    // What each Applet heard last, whether or not it differs.
    followInputs: vi.fn((outputs: Parameters<typeof runInputs>[1]["outputs"], ids: readonly string[]) => {
      for (const id of ids) if (takesInputs(id)) heard.set(id, runInputs(state.graph, { outputs }, id));
    }),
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
    heard,
    sections,
    prompts,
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

const MODEL_CALLS = [
  requestFlowGenerate,
  requestFlowGenerateImage,
  requestFlowGenerateObjects,
  requestFlowGenerateOptions,
  requestFlowGenerateVideo,
];
const settle = () => vi.advanceTimersByTimeAsync(REFRESH_DELAY_MS);
const say = (value: string): Record<string, PortValue> => ({ text: { type: "text", value } });
const textOf = (graph: FlowGraph, value: string) => {
  graph.nodes[0].config.text = value;
};

beforeEach(() => {
  vi.useFakeTimers();
  for (const call of [...MODEL_CALLS, requestFlowWrite, requestFlowRead, requestFlowCanvasPicture])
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

  it("waits for typing to settle", async () => {
    const { open, refresh, state, values } = setUp(typed("a kite"));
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
  });

  it("follows a wire on the next task, including replacement, remount and disconnect", async () => {
    const { nodes, edges } = typed("a kite");
    nodes.push(node("text-3", "text", { text: "a boat" }));
    const graph: FlowGraph = { nodes, edges: [] };
    const { open, refresh, values, flushSave } = setUp(graph);
    await open();
    graph.edges = edges;
    refresh.changed();
    refresh.drawn("show-2");
    expect(flushSave).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(values.get("show-2")).toBe("a kite");

    textOf(graph, "a red kite");
    refresh.changed();
    graph.edges = [wire("text-3", "text", "show-2", "text")];
    refresh.changed();
    await vi.advanceTimersByTimeAsync(0);
    expect(values.get("show-2")).toBe("a boat");

    graph.edges = [];
    refresh.changed();
    await vi.advanceTimersByTimeAsync(0);
    expect(values.has("show-2")).toBe(false);
    await settle();
    expect(flushSave).toHaveBeenCalledTimes(2);
  });

  it("leaves typing its pause when a wire edit was waiting for another refresh", async () => {
    const read = Promise.withResolvers<{ kind: "text"; content: string }>();
    vi.mocked(requestFlowRead).mockReturnValue(read.promise);
    const { nodes, edges } = typed("a kite");
    nodes.push(node("note-3", "loadNote", { notePath: "a.md" }));
    const graph = { nodes, edges: [wire("note-3", "body", "show-2", "text")] };
    const { open, refresh, values, flushSave } = setUp(graph, ["readFile:space:flows/a.md"]);
    await open();
    graph.edges = edges;
    refresh.changed();
    await vi.advanceTimersByTimeAsync(0);
    expect(flushSave).toHaveBeenCalledOnce();

    textOf(graph, "a red kite");
    refresh.changed();
    read.resolve({ kind: "text", content: "Earlier." });
    await vi.advanceTimersByTimeAsync(REFRESH_DELAY_MS - 1);
    expect(flushSave).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(values.get("show-2")).toBe("a red kite");
  });

  it("follows what an Applet reports, with no run, and says on the Applet when it has reported nothing", async () => {
    const curve = (y: number) => ({ rows: { type: "object", value: [{ x: 1, y }] } });
    const ports = { inputs: [], outputs: [{ id: "rows", type: "object" }] };
    const applet = node("applet-1", "applet", { appletPath: "dials.applet.html", ports });
    const { cards, edit, notes, open } = setUp({
      nodes: [applet, node("chart-2", "chart", { chartType: "line", x: "x", y: "y" })],
      edges: [wire("applet-1", "rows", "chart-2", "rows")],
    });
    const drawn = () => cards.showRunResult.mock.lastCall?.[0].outputs.get("chart-2")?.rows;
    await open();
    expect(drawn()).toBeUndefined();
    expect([...notes.keys()]).toEqual(["applet-1"]);

    for (const y of [2, 3]) {
      await edit(() => {
        applet.config.outputs = curve(y);
      });
      expect(drawn()).toEqual(curve(y).rows);
      expect(notes.size).toBe(0);
    }
  });

  // Text into an Applet, which gives it to a Show Text with its own setting.
  function throughApplet(): { graph: FlowGraph; applet: FlowNodeInstance } {
    const port = (id: string) => ({ id, type: "text" as const, label: id });
    const ports = { inputs: [port("words")], outputs: [port("said")] };
    vi.mocked(fetchKeptFile).mockImplementation(async () => appletFile(ports));
    const applet = node("applet-1", "applet", {
      appletPath: "say.applet.html",
      appletHash: "hash-1",
      ports,
      state: "!",
    });
    return {
      applet,
      graph: {
        nodes: [node("text-1", "text", { text: "a kite" }), applet, node("show-2", "showText")],
        edges: [wire("text-1", "text", "applet-1", "words"), wire("applet-1", "said", "show-2", "text")],
      },
    };
  }

  it("follows an Applet's function as its inputs or its own settings change, handing the Applet its inputs", async () => {
    const answer = vi.fn((inputs: Record<string, PortValue>, state: unknown) => ({
      said: `${promptOf(inputs.words).text}${state}`,
    }));
    fakeAppletFrames(answer);
    const { graph, applet } = throughApplet();
    const { cards, edit, heard, open, refresh, values } = setUp(graph);
    await open();
    expect(values.get("show-2")).toBe("a kite!");
    expect(heard.get("applet-1")).toEqual({ words: { type: "text", value: "a kite" } });

    await edit((each) => textOf(each, "a red kite"));
    expect(values.get("show-2")).toBe("a red kite!");
    await edit(() => {
      applet.config.state = "?";
    });
    expect(values.get("show-2")).toBe("a red kite?");
    expect(answer).toHaveBeenCalledTimes(3);

    // Its card shows its inputs, so its own settings alone never make it due.
    cards.followInputs.mockClear();
    await edit((each) => {
      each.edges = each.edges.filter((edge) => edge.target !== "show-2");
      applet.config.state = "…";
    });
    expect([cards.followInputs.mock.calls.flatMap(([, ids]) => ids), answer.mock.calls.length]).toEqual([
      ["show-2"],
      3,
    ]);
    await edit((each) => {
      each.edges = [];
    });
    expect(heard.get("applet-1")).toEqual({});
    refresh.stop();
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("says on an Applet too slow to follow edits that Run updates it, and tries it again after one", async () => {
    let slow = true;
    fakeAppletFrames(() => (slow ? new Promise(() => {}) : { said: "at last" }));
    const { graph } = throughApplet();
    const { edit, notes, open, refresh, values } = setUp(graph);
    await open();
    await vi.advanceTimersByTimeAsync(LIVE_LIMIT_MS);
    expect([...notes]).toEqual([["applet-1", TOO_SLOW_TO_FOLLOW]]);
    expect(values.has("show-2")).toBe(false);
    slow = false;
    await edit((each) => textOf(each, "a red kite"));
    expect(notes.get("applet-1")).toBe(TOO_SLOW_TO_FOLLOW);

    refresh.runStarting(PATH, ["applet-1"]).ended();
    await settle();
    expect([notes.size, values.get("show-2")]).toEqual([0, "at last"]);
    refresh.stop();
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

  it("goes one at a time and never paints an edit that a newer one overtook", async () => {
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
    drawn[0]("AAAA");
    await settle();
    expect(values.has("canvas-2")).toBe(false);
    expect(vi.mocked(requestFlowCanvasPicture).mock.calls.map(([body]) => body.replacements[0].text)).toEqual([
      "one",
      "three",
    ]);
    // One spinner over both, an edit waiting out its pause included.
    textOf(state.graph, "four");
    refresh.changed();
    drawn[1]("BBBB");
    await vi.advanceTimersByTimeAsync(0);
    expect(values.has("canvas-2")).toBe(false);
    expect(fileWork.going).toEqual([`Updating ${PATH} on ${PATH}`]);
    await settle();
    drawn[2]("CCCC");
    await settle();
    expect(values.get("canvas-2")).toMatchObject(inlineMedia("image/png", "CCCC"));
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

describe("an open Prompt section", () => {
  const GENERATES = ["generateText", "generateOptions", "generateObjects", "generateImage", "generateVideo"];
  // A Generate allowed everything it asks for, so only the refresh's own rule
  // keeps it from running.
  const ALLOWED = [
    "generateText",
    "generateImage:space:flows/out",
    "generateVideo:space:flows/out",
    "readFile:space:flows/a.png",
  ];
  const promptTo = (type: string): FlowGraph => ({
    nodes: [
      node("text-1", "text", { text: "a kite" }),
      node("prompt-2", "prompt"),
      node("gen-3", type, { outputFolderPath: "out" }),
    ],
    edges: [wire("text-1", "text", "prompt-2", "text"), wire("prompt-2", "prompt", "gen-3", "prompt")],
  });

  it.each(GENERATES)("follows what feeds a %s and never calls its model", async (type) => {
    const { edit, open, prompts, sections } = setUp(promptTo(type), ALLOWED);
    sections.add("gen-3");
    await open();
    expect(prompts.get("gen-3")).toBe("a kite");
    await edit((graph) => textOf(graph, "a red kite"));
    expect(prompts.get("gen-3")).toBe("a red kite");
    for (const call of MODEL_CALLS) expect(call).not.toHaveBeenCalled();
  });

  // A Prompt reads its images only for a wired `prompt`, and the Generate it
  // is wired to is left out of the refresh.
  it("brings the images a Prompt holds, which a run would send with it", async () => {
    vi.mocked(requestFlowRead).mockResolvedValue({
      kind: "image",
      mediaType: "image/png",
      digest: "a".repeat(64),
      size: 3,
      width: 40,
      height: 30,
    });
    const graph = promptTo("generateVideo");
    graph.nodes[1].config.imagePaths = ["a.png"];
    const { cards, open, sections } = setUp(graph, ALLOWED);
    sections.add("gen-3");
    await open();
    const outputs = cards.showBrought.mock.calls.at(-1)?.[1];
    expect(promptOf(outputs?.get("prompt-2")?.prompt).images.map((image) => image.path)).toEqual(["/flows/a.png"]);
  });

  it("works nothing out while folded, and fills once opened", async () => {
    const { cards, open, prompts, refresh, sections } = setUp(promptTo("generateVideo"), ALLOWED);
    await open();
    expect(cards.showRunResult).not.toHaveBeenCalled();
    expect(prompts.size).toBe(0);
    sections.add("gen-3");
    refresh.drawn("gen-3");
    await settle();
    expect(prompts.get("gen-3")).toBe("a kite");
  });

  it("shows a prompt and its pictures together when the last wire arrives", async () => {
    const read = Promise.withResolvers<Awaited<ReturnType<typeof requestFlowRead>>>();
    vi.mocked(requestFlowRead).mockReturnValue(read.promise);
    const graph = promptTo("generateImage");
    graph.nodes.push(node("image-4", "loadImage", { imagePath: "a.png" }));
    graph.edges.push(wire("image-4", "image", "gen-3", "image_1"));
    const { cards, open, prompts, sections } = setUp(graph, ALLOWED);
    sections.add("gen-3");
    await open();
    expect(requestFlowRead).toHaveBeenCalledOnce();
    expect(cards.showBrought).not.toHaveBeenCalled();
    read.resolve({ kind: "image", mediaType: "image/png", digest: "a".repeat(64), size: 3, width: 40, height: 30 });
    await settle();
    expect(cards.showBrought).toHaveBeenCalledOnce();
    expect(prompts.get("gen-3")).toBe("a kite");
    expect(cards.showBrought.mock.lastCall?.[1]?.get("image-4")?.image?.type).toBe("image");
  });

  it("does nothing for an edit that changes none of what it shows", async () => {
    const { cards, edit, open, sections } = setUp(promptTo("generateVideo"), ALLOWED);
    sections.add("gen-3");
    await open();
    cards.showBrought.mockClear();
    await edit((graph) => {
      graph.nodes[2].config.duration = "5";
      graph.nodes[2].position = { x: 90, y: 40 };
    });
    expect(cards.showBrought).not.toHaveBeenCalled();
  });

  it("waits for a model's text with no result yet, then shows the last one, still calling nothing", async () => {
    const graph: FlowGraph = {
      nodes: [node("gen-1", "generateText"), node("gen-2", "generateVideo", { outputFolderPath: "out" })],
      edges: [wire("gen-1", "prompt", "gen-2", "prompt")],
    };
    const { cards, edit, open, prompts, remember, sections } = setUp(graph, ALLOWED);
    sections.add("gen-2");
    await open();
    expect([prompts.has("gen-2"), prompts.get("gen-2")]).toEqual([true, undefined]);
    remember({ "gen-1": { prompt: { type: "prompt", text: "A red kite.", images: [] } } });
    await edit(() => {});
    expect(prompts.get("gen-2")).toBe("A red kite.");
    expect(cards.clearRunState).not.toHaveBeenCalled();
    for (const call of MODEL_CALLS) expect(call).not.toHaveBeenCalled();
  });

  it("asks for no permission: a file it may not read is a note on that file's card", async () => {
    const graph = promptTo("generateImage");
    graph.nodes.push(node("image-4", "loadImage", { imagePath: "b.png" }));
    graph.edges.push(wire("image-4", "image", "gen-3", "image_1"));
    const { notes, open, prompts, sections } = setUp(graph, ALLOWED);
    sections.add("gen-3");
    await open();
    expect(notes.get("image-4")).toBe("Needs permission. Run asks for it.");
    expect(prompts.get("gen-3")).toBe("a kite");
    expect(requestFlowRead).not.toHaveBeenCalled();
  });

  it("leaves a node in a For Each zone the item its run left it", async () => {
    const graph: FlowGraph = {
      nodes: [node("list-1", "forEach"), node("prompt-2", "prompt"), node("gen-3", "generateText")],
      edges: [wire("list-1", "item", "prompt-2", "text"), wire("prompt-2", "prompt", "gen-3", "prompt")],
    };
    const { cards, edit, open, sections } = setUp(graph, ALLOWED);
    sections.add("gen-3");
    await open();
    await edit(() => {});
    expect(cards.showBrought).not.toHaveBeenCalled();
  });

  it("gives way to a run, and works it out again if the run stops short", async () => {
    const { edit, open, prompts, refresh, sections } = setUp(promptTo("generateVideo"), ALLOWED);
    sections.add("gen-3");
    await open();
    const hold = refresh.runStarting(PATH, ["text-1", "prompt-2", "gen-3"]);
    await edit((graph) => textOf(graph, "a boat"));
    expect(prompts.get("gen-3")).toBe("a kite");
    hold.ended();
    await settle();
    expect(prompts.get("gen-3")).toBe("a boat");
  });
});

describe("a Save Image's picture", () => {
  const PHOTO = fileMedia("space:flows/a.png", "a".repeat(64), "image/png", { width: 40, height: 30 });
  const inverted = (amount: number) => adjustMedia(PHOTO, { filter: "invert", amount }).id;
  const saved = (): FlowGraph => ({
    nodes: [
      node("load-1", "loadImage", { imagePath: "a.png" }),
      node("invert-2", "invert"),
      node("save-3", "saveImage", { folderPath: "shots", name: "kite" }),
    ],
    edges: [wire("load-1", "image", "invert-2", "media"), wire("invert-2", "media", "save-3", "image")],
  });
  function opened() {
    vi.mocked(requestFlowRead).mockResolvedValue({
      kind: "image",
      mediaType: "image/png",
      digest: PHOTO.id,
      size: 3,
      width: 40,
      height: 30,
    });
    const made = setUp(saved(), ["readFile:space:flows/a.png", "writeDocument:space:shots"]);
    made.sections.add("save-3");
    // The picture its card was last given, by its id.
    const shows = () => {
      const [id, outputs] = made.cards.showBrought.mock.calls.at(-1) ?? [];
      const media = outputs?.get("invert-2")?.media;
      return id === "save-3" && media?.type === "image" ? media.id : undefined;
    };
    return { ...made, shows };
  }

  it("follows what feeds it, and a refresh never saves it", async () => {
    const { cards, edit, open, shows } = opened();
    await open();
    expect(shows()).toBe(inverted(100));

    // Its name, folder and format say where the picture goes, not what it is.
    cards.showBrought.mockClear();
    await edit((graph) => {
      graph.nodes[2].config = { folderPath: "other", name: "boat", format: "jpeg" };
    });
    expect(cards.showBrought).not.toHaveBeenCalled();
    await edit((graph) => {
      graph.nodes[1].config.adjust = "invert(40%)";
    });
    expect(shows()).toBe(inverted(40));
    expect(requestFlowSaveImage).not.toHaveBeenCalled();
  });

  it("goes with its wire", async () => {
    const { cards, edit, open } = opened();
    await open();
    await edit((graph) => {
      graph.edges = graph.edges.slice(0, 1);
    });
    expect(cards.showBrought).toHaveBeenLastCalledWith("save-3", undefined);
  });
});

it("shows a canvas and what it brings to Save Image once, before the next node finishes", async () => {
  const later = Promise.withResolvers<{ kind: "lut"; digest: string }>();
  vi.mocked(requestFlowRead).mockReturnValue(later.promise);
  vi.mocked(requestFlowCanvasPicture).mockResolvedValue({ kind: "image", mediaType: "image/png", data: "AAAA" });
  const graph: FlowGraph = {
    nodes: [
      node("text-1", "text", { text: "one" }),
      CANVAS,
      node("lut-3", "lut", { lutPath: "a.cube" }),
      node("save-4", "saveImage"),
      node("save-5", "saveImage"),
    ],
    edges: [
      wire("text-1", "text", "canvas-2", "l_00000001.text"),
      wire("canvas-2", "image", "lut-3", "media"),
      wire("canvas-2", "image", "save-4", "image"),
      wire("lut-3", "media", "save-5", "image"),
    ],
  };
  const { cards, memory, open, sections, values } = setUp(graph, [
    "readFile:space:flows/a.canvas.html",
    "readFile:space:flows/a.cube",
  ]);
  sections.add("save-4");
  sections.add("save-5");
  await open();
  expect(requestFlowRead).toHaveBeenCalledOnce();
  expect(values.get("canvas-2")).toMatchObject(inlineMedia("image/png", "AAAA"));
  const pictures = () => cards.showBrought.mock.calls.map(([id]) => id);
  expect(pictures()).toEqual(["save-4"]);

  later.resolve({ kind: "lut", digest: "b".repeat(64) });
  await settle();
  expect(pictures()).toEqual(["save-4", "save-5"]);
  expect(cards.showRunResult.mock.calls.filter(([, ids]) => ids?.includes("canvas-2"))).toHaveLength(1);
  expect(memory.outputs("canvas-2")).toBeUndefined();
  expect(memory.outputs("lut-3")).toBeUndefined();
  expect(requestFlowSaveImage).not.toHaveBeenCalled();
});

it("remembers a random pick as soon as it shows, even when a run interrupts the refresh", async () => {
  const later = Promise.withResolvers<{ kind: "image"; mediaType: string; data: string }>();
  vi.mocked(requestFlowCanvasPicture).mockReturnValue(later.promise);
  vi.mocked(requestFlowRead).mockResolvedValue({
    kind: "table",
    columns: [{ id: "scene", label: "Scene", type: "text" }],
    rows: [{ id: "r1", values: { scene: "A kite" } }],
  });
  const graph: FlowGraph = {
    nodes: [node("pick", "loadRandomRow", { tablePath: "a.table.html" }), node("show", "showText"), CANVAS],
    edges: [wire("pick", "selected", "show", "text"), wire("pick", "selected", "canvas-2", "l_00000001.text")],
  };
  const { memory, open, refresh, values } = setUp(graph, [
    "readFile:space:flows/a.canvas.html",
    "readFile:space:flows/a.table.html",
  ]);
  await open();
  expect(requestFlowCanvasPicture).toHaveBeenCalledOnce();
  expect(values.get("show")).toBe("A kite");
  const hold = refresh.runStarting(PATH, ["pick", "show", "canvas-2"]);
  expect(memory.outputs("pick")?.selected).toEqual({ type: "text", value: "A kite" });
  later.resolve({ kind: "image", mediaType: "image/png", data: "AAAA" });
  await settle();
  expect(values.has("canvas-2")).toBe(false);
  hold.ended();
  refresh.stop();
});
