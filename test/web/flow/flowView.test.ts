// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { type ConnectionState, XYHandle } from "@xyflow/system";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { parseFlowFile } from "../../../src/protocol/flowFile.ts";
import { serializeFlowFile } from "../../../src/protocol/flowHtml.ts";
import { FLOW_NODE_REGISTRY } from "../../../src/protocol/flowNodes.ts";
import { MEDIA_FORMAT, REFERENCE_TEMPLATE } from "../../../src/protocol/resolveReferencesNode.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "../../../src/protocol/types.ts";
import {
  type FlowFileResponse,
  requestFlowGenerate,
  requestFlowGenerateImage,
  requestFlowGrant,
} from "../../../web/core/apiClient.ts";
import { createFlowElements } from "../../../web/flow/flowElements.ts";
import { registerFlowKeys } from "../../../web/flow/flowKeys.ts";
import { freshNode } from "../../../web/flow/newNodes.ts";
import { createFlowView } from "../../../web/flow/xyflowAdapter.ts";
import { type CommandContext, createCommands } from "../../../web/services/commands.ts";
import { createKeybindings } from "../../../web/services/keybindings.ts";
import { polyfillRangeRects } from "../support/codemirrorJsdom.ts";
import { emptyModelLists } from "../support/emptyModelLists.ts";
import { fakeFileWork } from "../support/fakeFileWork.ts";

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchModelOptions: vi.fn(async () => []),
  fetchImageModelOptions: vi.fn(async () => []),
  requestFlowGrant: vi.fn(async () => {}),
  requestFlowDependencies: vi.fn(async () => []),
  requestFlowGenerate: vi.fn(async () => ({ reply: "a reply", model: "test/text" })),
  requestFlowGenerateImage: vi.fn(async (_kind: string, _path: string, body: { take: string }) => ({
    image: { mediaType: "image/png", data: "" },
    path: "out/result.png",
    model: "test/image",
    take: body.take === "new" ? 3 : 1,
    reused: false,
    warnings: [],
  })),
  // The one Table the opening cases below read.
  requestFlowRead: vi.fn(async () => ({
    kind: "table",
    columns: [{ id: "n", label: "N", type: "integer" }],
    rows: [{ values: { n: "1" } }],
  })),
}));

// The folders the opening cases below name, as the space tree lists them.
vi.mock("../../../web/core/spaceTree.ts", async (importOriginal) => {
  const folders: Record<string, { name: string; path: string; type: "file" }[]> = {
    notes: [{ name: "a.md", path: "notes/a.md", type: "file" }],
    stills: [{ name: "a.png", path: "stills/a.png", type: "file" }],
  };
  return { ...(await importOriginal<object>()), findDirectoryChildren: (dirPath: string) => folders[dirPath] };
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
polyfillRangeRects();
// jsdom lays nothing out, so there is no resize to observe.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function file(): FlowFileResponse {
  return {
    kind: "flow",
    path: "flows/sized.flow.html",
    revision: "rev-1",
    version: "1.0",
    graph: {
      nodes: [
        {
          id: "comment-1",
          type: "comment",
          typeVersion: "1.0",
          position: { x: 0, y: 0 },
          config: { text: "Brief" },
          size: { width: 300, height: 200 },
          label: "Brief",
          color: "#0b6e99",
          appModeOrder: 1,
          appModeSize: { columns: 3, rows: 2 },
        },
      ],
      edges: [],
      runAppModeOrder: 0,
      runAppModeSize: { columns: 2, rows: 1 },
    },
    capabilities: [],
    grantedCapabilities: [],
    runsUnattended: false,
  };
}

function setup() {
  const elements = createFlowElements();
  const scheduleSave = vi.fn();
  const contextMenu = { open: vi.fn() };
  const view = createFlowView(elements, {
    scheduleSave,
    contextMenu,
    modelLists: emptyModelLists(),
    onRendered: vi.fn(),
    onAppModeChange: vi.fn(),
    onSelectedNodeChange: vi.fn(),
    problems: { onGraphChange: vi.fn(), fileMissing: vi.fn() },
  } as unknown as Parameters<typeof createFlowView>[1]);
  view.render(file());
  const lastSave = () => parseFlowFile(scheduleSave.mock.calls.at(-1)?.[1])?.graph;
  return { contextMenu, elements, lastSave, scheduleSave, view };
}

describe("flowView", () => {
  // The view rebuilds its live graph from the file it renders, so a field it
  // fails to carry shows for the session and is gone from the next save.
  it("saves the App mode layout of the file it rendered", () => {
    const { lastSave, view } = setup();
    view.setMetadata([]); // saves without editing the graph
    const saved = lastSave();
    expect([saved?.runAppModeOrder, saved?.runAppModeSize]).toEqual([0, { columns: 2, rows: 1 }]);
    expect(saved?.nodes[0]?.appModeSize).toEqual({ columns: 3, rows: 2 });
  });

  it("writes the metadata block with the next autosave, and never over a locked flow", () => {
    const { scheduleSave, view } = setup();
    const savedMetadata = () => parseFlowFile(scheduleSave.mock.calls.at(-1)?.[1])?.metadata;
    const metadata = [
      { key: "description", values: ["Sizes the brief."] },
      { key: "tags", values: ["brief", "draft"] },
    ];
    view.setMetadata(metadata);
    expect(savedMetadata()).toEqual(metadata);
    view.setMetadata([]);
    expect(savedMetadata()).toEqual([]);

    view.render({ ...file(), locked: "newer-format" });
    const saves = scheduleSave.mock.calls.length;
    view.setMetadata(metadata);
    expect(scheduleSave.mock.calls.length).toBe(saves);
  });

  it("a clone carries every field of its source but its id and position", () => {
    const { contextMenu, elements, lastSave } = setup();
    const title = elements.pane.querySelector(".flow-node-title") as HTMLElement;
    title.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const items: { label: string; run?: () => void }[] = contextMenu.open.mock.calls[0][0].items;
    items.find((item) => item.label === "Clone")?.run?.();
    const [source, clone] = lastSave()?.nodes ?? [];
    expect(clone).toEqual({ ...source, id: "comment-2", position: { x: 30, y: 30 } });
  });

  // A read between two writes lays the whole canvas out again: measured as
  // each lands, opening a Flow would cost a layout of the graph per card.
  it("measures each card of a Flow it opens once, after every card is placed", () => {
    const { elements, view } = setup();
    const nodes = ["prompt", "generateImage", "comment"].map((type, index) =>
      freshNode(FLOW_NODE_REGISTRY[type], `${type}-1`, { x: index * 300, y: 0 }),
    );
    const placedAtEachRead: number[] = [];
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.classList.contains("flow-node")) {
        placedAtEachRead.push(elements.viewport.querySelectorAll(".flow-node").length);
      }
      return new DOMRect();
    });
    onTestFinished(() => rect.mockRestore());
    view.render({ ...file(), graph: { nodes, edges: [] } });
    expect(placedAtEachRead).toEqual([3, 3, 3]);
  });
});

function promptNode(text: string): FlowNodeInstance {
  return { id: "prompt-1", type: "prompt", typeVersion: "1.0", position: { x: 0, y: 0 }, config: { text } };
}

function imageFlow(prompt: string): FlowFileResponse {
  const image: FlowNodeInstance = {
    id: "generateImage-2",
    type: "generateImage",
    typeVersion: "1.0",
    position: { x: 300, y: 0 },
    config: { outputFolderPath: "out" },
  };
  const wire: FlowEdgeInstance = {
    id: "e1",
    source: "prompt-1",
    sourcePort: "prompt",
    target: "generateImage-2",
    targetPort: "prompt",
  };
  return flowFile("flows/image.flow.html", [promptNode(prompt), image], [wire]);
}

function flowFile(path: string, nodes: FlowNodeInstance[], edges: FlowEdgeInstance[] = []): FlowFileResponse {
  return {
    kind: "flow",
    path,
    revision: "rev-1",
    version: "1.0",
    graph: { nodes, edges },
    capabilities: [],
    grantedCapabilities: ["generateImage:space:flows/out", "generateText"],
    runsUnattended: false,
  };
}

// A Prompt into a Generate Text into a Generate Image.
function heldFlow(prompt: string): FlowFileResponse {
  const generate: FlowNodeInstance = {
    id: "generate-2",
    type: "generateText",
    typeVersion: "1.0",
    position: { x: 300, y: 0 },
    config: {},
  };
  const image: FlowNodeInstance = {
    id: "generateImage-3",
    type: "generateImage",
    typeVersion: "1.0",
    position: { x: 600, y: 0 },
    config: { outputFolderPath: "out" },
  };
  const wires: FlowEdgeInstance[] = [
    { id: "e1", source: "prompt-1", sourcePort: "prompt", target: "generate-2", targetPort: "prompt" },
    { id: "e2", source: "generate-2", sourcePort: "prompt", target: "generateImage-3", targetPort: "prompt" },
  ];
  return flowFile("flows/held.flow.html", [promptNode(prompt), generate, image], wires);
}

function runnableView() {
  const elements = createFlowElements();
  const onRunsChange = vi.fn();
  const openToSide = vi.fn(async (_path: string) => {});
  const view = createFlowView(elements, {
    scheduleSave: vi.fn(),
    saveNow: vi.fn(async () => true),
    contextMenu: { open: vi.fn() },
    modelLists: emptyModelLists(),
    onRendered: vi.fn(),
    onAppModeChange: vi.fn(),
    problems: { onGraphChange: vi.fn(), fileMissing: vi.fn() },
    onRunsChange,
    showRuns: vi.fn(),
    modelConsole: { logLlmCall: vi.fn(), logEntry: vi.fn() },
    fileWork: fakeFileWork(),
    spent: vi.fn(),
    documentWritten: vi.fn(),
    openToSide,
  } as unknown as Parameters<typeof createFlowView>[1]);
  // Clicks the Generate Image node's Generate and resolves the prompt its
  // image call was sent, once the run has ended.
  async function generate(): Promise<string | undefined> {
    const reports = onRunsChange.mock.calls.length;
    const card = elements.pane.querySelector('[data-node-id^="generateImage-"]');
    const button = [...(card?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "Generate");
    button?.click();
    await vi.waitFor(() => {
      expect(onRunsChange.mock.calls.length).toBeGreaterThan(reports);
      expect(onRunsChange.mock.calls.at(-1)?.[0]).toEqual([]);
    });
    return vi.mocked(requestFlowGenerateImage).mock.calls.at(-1)?.[2].prompt;
  }
  return { view, generate, elements, openToSide };
}

// Your view, the graph's place and the App mode switch, is only reported:
// the file keeps the Flow's default view, which a user sets on purpose
// (docs/flow.md, Graph shape).
describe("flowView default view", () => {
  function viewportView() {
    const elements = createFlowElements();
    const scheduleSave = vi.fn();
    const saveNow = vi.fn(async (_path: string, _content: string) => true);
    const onViewportChange = vi.fn();
    const onAppModeChange = vi.fn();
    const view = createFlowView(elements, {
      scheduleSave,
      saveNow,
      contextMenu: { open: vi.fn() },
      modelLists: emptyModelLists(),
      onRendered: vi.fn(),
      onAppModeChange,
      onViewportChange,
      onSelectedNodeChange: vi.fn(),
      problems: { onGraphChange: vi.fn(), fileMissing: vi.fn() },
    } as unknown as Parameters<typeof createFlowView>[1]);
    const zoomTo = async (percent: number) => {
      const input = elements.viewportToolbar.querySelector('input[aria-label="Zoom"]') as HTMLInputElement;
      input.value = String(percent);
      input.dispatchEvent(new Event("input"));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await tick();
    };
    const lastSaved = (save: typeof scheduleSave | typeof saveNow) =>
      parseFlowFile(save.mock.calls.at(-1)?.[1] as string)?.graph;
    return { elements, lastSaved, onAppModeChange, onViewportChange, saveNow, scheduleSave, view, zoomTo };
  }

  it("zooms the graph live from 25% to 200% as the toolbar icon is dragged", async () => {
    const { elements, onViewportChange, scheduleSave, view } = viewportView();
    view.render(file());
    document.body.append(elements.viewportToolbar);
    const mark = elements.viewportToolbar.querySelector(".field-mark") as HTMLElement;
    const pointer = (type: string, clientX: number) =>
      mark.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true, button: 0, clientX }));
    pointer("pointerdown", 200);
    pointer("pointermove", 0);
    expect(elements.viewport.style.transform).toContain("scale(0.25)");
    pointer("pointermove", 440);
    expect(elements.viewport.style.transform).toContain("scale(2)");
    pointer("pointerup", 440);
    await tick();
    expect(onViewportChange).toHaveBeenLastCalledWith({ x: 0, y: 0, zoom: 2 });
    expect(scheduleSave).not.toHaveBeenCalled();
    elements.viewportToolbar.remove();
  });

  it("reports a zoom and an App mode switch without saving, and an edit keeps the file's view", async () => {
    const { lastSaved, onAppModeChange, onViewportChange, scheduleSave, view, zoomTo } = viewportView();
    view.render(file());
    await zoomTo(150);
    view.toggleAppMode();
    expect(onViewportChange).toHaveBeenCalledExactlyOnceWith({ x: 0, y: 0, zoom: 1.5 });
    expect(onAppModeChange).toHaveBeenCalledExactlyOnceWith(true);
    expect(scheduleSave).not.toHaveBeenCalled();

    view.setMetadata([{ key: "description", values: ["Sizes the brief."] }]);
    expect(lastSaved(scheduleSave)?.viewport).toBeUndefined();
    expect(lastSaved(scheduleSave)?.appModeActive).toBeUndefined();
  });

  it("opens in the view it's handed over the file's, reporting none for the open", async () => {
    const { elements, lastSaved, onAppModeChange, onViewportChange, scheduleSave, view } = viewportView();
    const opened = file();
    opened.graph.viewport = { x: 10, y: 20, zoom: 1 };
    view.render(opened, { viewport: { x: -30, y: 40, zoom: 0.5 }, appMode: true });
    await tick();
    expect(elements.viewport.style.transform).toBe("translate(-30px, 40px) scale(0.5)");
    expect(view.isAppModeActive()).toBe(true);
    expect([onViewportChange, onAppModeChange].map((hook) => hook.mock.calls.length)).toEqual([0, 0]);

    view.setMetadata([]);
    expect(lastSaved(scheduleSave)?.viewport).toEqual({ x: 10, y: 20, zoom: 1 });
    expect(lastSaved(scheduleSave)?.appModeActive).toBeUndefined();
  });

  it("makes the view shown the default in one awaited save, and then has nothing to set", async () => {
    const { lastSaved, saveNow, view, zoomTo } = viewportView();
    view.render(file());
    expect(view.defaultViewDiffers()).toBe(false);
    await zoomTo(150);
    view.toggleAppMode();
    expect(view.defaultViewDiffers()).toBe(true);

    expect(await view.setDefaultView()).toBe(true);
    expect([lastSaved(saveNow)?.viewport, lastSaved(saveNow)?.appModeActive]).toEqual([
      { x: 0, y: 0, zoom: 1.5 },
      true,
    ]);
    expect(view.defaultViewDiffers()).toBe(false);

    // Back on the graph, the flag goes rather than reading false.
    view.toggleAppMode();
    await view.setDefaultView();
    expect(saveNow.mock.calls.at(-1)?.[1]).not.toContain("appModeActive");
    expect(saveNow).toHaveBeenCalledTimes(2);
  });

  it("offers nothing to set on a locked Flow", async () => {
    const { saveNow, view } = viewportView();
    view.render({ ...file(), locked: "newer-format" }, { viewport: { x: 5, y: 5, zoom: 1 }, appMode: true });
    expect(view.defaultViewDiffers()).toBe(false);
    expect(await view.setDefaultView()).toBe(false);
    expect(saveNow).not.toHaveBeenCalled();
  });
});

describe("flowView live cards", () => {
  it("fills a Show Text and a wired Prompt on opening, after an edit and after an Undo, with no run, and saves only the edit", async () => {
    const elements = createFlowElements();
    const scheduleSave = vi.fn();
    const flushSave = vi.fn(async () => true);
    const onRunsChange = vi.fn();
    const contextMenu = { open: vi.fn() };
    const view = createFlowView(elements, {
      scheduleSave,
      flushSave,
      contextMenu,
      modelLists: emptyModelLists(),
      onRendered: vi.fn(),
      onRunsChange,
      onSelectedNodeChange: vi.fn(),
      fileWork: fakeFileWork(),
      problems: { onGraphChange: vi.fn(), fileMissing: vi.fn() },
    } as unknown as Parameters<typeof createFlowView>[1]);
    const show: FlowNodeInstance = { id: "show-2", type: "showText", position: { x: 300, y: 0 }, config: {} };
    const prompt: FlowNodeInstance = { id: "ask-3", type: "prompt", position: { x: 600, y: 0 }, config: {} };
    const between: FlowNodeInstance = { id: "ask-4", type: "prompt", position: { x: 300, y: 300 }, config: {} };
    const text: FlowNodeInstance = { id: "text-1", type: "text", position: { x: 0, y: 0 }, config: { text: "one" } };
    view.render(
      flowFile(
        "flows/live.flow.html",
        [text, show, between, prompt],
        [
          { id: "e1", source: "text-1", sourcePort: "text", target: "show-2", targetPort: "text" },
          { id: "e2", source: "text-1", sourcePort: "text", target: "ask-4", targetPort: "text" },
          { id: "e3", source: "ask-4", sourcePort: "prompt", target: "ask-3", targetPort: "prompt" },
        ],
      ),
    );
    const inCard = (id: string, selector: string) =>
      elements.pane.querySelector<HTMLElement>(`[data-node-id="${id}"] ${selector}`) as HTMLElement;
    const shown = () => (inCard("show-2", "textarea") as HTMLTextAreaElement).value;
    const box = () => inCard("ask-3", ".flow-prompt-received");
    const received = () => box()?.textContent;
    await vi.waitFor(() => expect([shown(), received()]).toEqual(["one", "one"]));
    expect(scheduleSave).not.toHaveBeenCalled();

    const editor = EditorView.findFromDOM(inCard("text-1", ".cm-editor"));
    editor?.dispatch({ changes: { from: 0, to: 3, insert: "two" } });
    await vi.waitFor(() => expect([shown(), received()]).toEqual(["two", "two"]));
    expect(scheduleSave).toHaveBeenCalledOnce();
    expect(prompt.config).toEqual({});
    expect(onRunsChange).not.toHaveBeenCalled();

    // The box a wire brings back is a new one, over a source already shown.
    for (const wait of [0, 500]) {
      const pin = inCard("ask-3", '.handle.target[data-handleid="prompt"]');
      // The press opens an undo step.
      pin.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 2 }));
      pin.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      const items: { label: string; run(): void }[] = contextMenu.open.mock.calls.at(-1)?.[0].items;
      items.find((item) => item.label === "Disconnect")?.run();
      expect(received()).toBeUndefined();
      await new Promise((resolve) => setTimeout(resolve, wait));
      view.edit("undo");
      expect([received(), box().getAttribute("aria-placeholder")]).toEqual(["", "Run the flow to see the prompt"]);
      await vi.waitFor(() => expect(received()).toBe("two"));
    }
  });
});

describe("flowView Open to the Side", () => {
  it("opens the file a graph's run names beside the Flow's group", async () => {
    const { view, openToSide } = runnableView();
    const open: FlowNodeInstance = {
      id: "openToSide-1",
      type: "openToSide",
      position: { x: 0, y: 0 },
      config: { documentPath: "space:notes/summary.md" },
    };
    view.render(flowFile("flows/open.flow.html", [open]));
    await view.run();
    expect(openToSide).toHaveBeenCalledWith("notes/summary.md");
  });
});

describe("flowView Generate", () => {
  // One view shows every Flow its group opens, and node ids repeat across
  // Flows: every Flow's first Prompt is prompt-1.
  it("never runs on another Flow's outputs under the same node id", async () => {
    const { view, generate } = runnableView();
    view.render(flowFile("flows/other.flow.html", [promptNode("from the other Flow")]));
    await view.run();
    view.render(imageFlow("from this Flow"));
    expect(await generate()).toBe("from this Flow");
  });

  // What feeds the node runs again, so an edit made since reaches it.
  it("runs on the Prompt as it now reads, after a tab switch too", async () => {
    const { view, generate } = runnableView();
    view.render(imageFlow("as run"));
    await view.run();
    view.render(flowFile("flows/other.flow.html", [promptNode("from the other Flow")]));
    view.render(imageFlow("edited since"));
    expect(await generate()).toBe("edited since");
  });

  // The host picks the new take, one past the highest in the folder, and
  // the folder keeps the count: nothing is written into the node.
  it("asks the host for a new take on every Run and Generate, writing none into the node", async () => {
    const { view, generate } = runnableView();
    const file = imageFlow("a fox");
    view.render(file);
    await view.run();
    expect(vi.mocked(requestFlowGenerateImage).mock.calls.at(-1)?.[2]).toMatchObject({ take: "new" });
    await generate();
    expect(vi.mocked(requestFlowGenerateImage).mock.calls.at(-1)?.[2]).toMatchObject({ take: "new" });
    expect(file.graph.nodes[1].config).toEqual({ outputFolderPath: "out" });
  });
});

describe("flowView holding a node", () => {
  const calls = () => vi.mocked(requestFlowGenerate).mock.calls.length;

  it("asks the model on every Run", async () => {
    const before = calls();
    const { view } = runnableView();
    view.render(heldFlow("a brief"));
    await view.run();
    await view.run();
    expect(calls()).toBe(before + 2);
  });

  // The memory outlives a tab switch, and only a change in what the node
  // receives sends it to the model again.
  it("holds a node a Generate further on is fed by while its inputs repeat, and asks again when they change", async () => {
    const { view, generate } = runnableView();
    view.render(heldFlow("a brief"));
    await view.run();
    const before = calls();
    expect(await generate()).toBe("a reply");
    expect(calls()).toBe(before);

    view.render(flowFile("flows/other.flow.html", [promptNode("elsewhere")]));
    view.render(heldFlow("a brief"));
    await generate();
    expect(calls()).toBe(before);

    view.render(heldFlow("another brief"));
    await generate();
    expect(calls()).toBe(before + 1);
  });
});

type OpenCase = { type: string; config: Record<string, unknown>; exposed?: string[]; appMode: boolean; saves: boolean };

// Each node type first and a marker after it, so a save composed while the
// cards are built shows whether it held the whole graph. An empty pick, or a
// stale weight column, makes the card save as it's built, and its App mode
// field too when the pick is exposed: those cases test a save mid-open.
describe("opening a Flow", () => {
  const savingPicks = [
    { type: "loadFolderNote", config: { folderPath: "../notes/" }, exposed: ["notePath"] },
    { type: "loadFolderImage", config: { folderPath: "../stills/" }, exposed: ["imagePath"] },
    { type: "loadRow", config: { tablePath: "t.table.html" }, exposed: ["selectedValue"] },
    { type: "loadRandomRow", config: { tablePath: "t.table.html", weightColumn: "gone" } },
  ];
  const cases: OpenCase[] = [
    ...Object.keys(FLOW_NODE_REGISTRY).map((type) => ({ type, config: {}, appMode: false, saves: false })),
    ...savingPicks.flatMap((pick) => [false, true].map((appMode) => ({ ...pick, appMode, saves: true }))),
  ];

  it.each(cases)("never saves fewer nodes than it holds: $type, App mode $appMode", async (open) => {
    const elements = createFlowElements();
    const scheduleSave = vi.fn();
    const saveNow = vi.fn(async () => true);
    const view = createFlowView(elements, {
      scheduleSave,
      saveNow,
      contextMenu: { open: vi.fn() },
      modelLists: emptyModelLists(),
      onRendered: vi.fn(),
      onAppModeChange: vi.fn(),
      onSelectedNodeChange: vi.fn(),
      problems: { onGraphChange: vi.fn(), fileMissing: vi.fn() },
    } as unknown as Parameters<typeof createFlowView>[1]);
    const first: FlowNodeInstance = {
      id: `${open.type}-1`,
      type: open.type,
      position: { x: 0, y: 0 },
      // A card repairs its pick in place, so each case gets its own copy.
      config: structuredClone(open.config),
      exposed: open.exposed,
    };
    const marker: FlowNodeInstance = { id: "showObject-9", type: "showObject", position: { x: 400, y: 0 }, config: {} };
    const flow = flowFile("flows/open.flow.html", [first, marker]);
    flow.graph.appModeActive = open.appMode;
    flow.grantedCapabilities = ["readFile:space:flows/t.table.html"];
    view.render(flow);
    for (let i = 0; i < 3; i++) await tick();

    const saved = [...scheduleSave.mock.calls, ...saveNow.mock.calls].map(([, content]) =>
      parseFlowFile(content as string)?.graph.nodes.map((node) => node.id),
    );
    if (open.saves) expect(saved.length).toBeGreaterThan(0);
    for (const ids of saved) expect(ids).toEqual([first.id, marker.id]);
    expect(elements.lockNotice.hidden).toBe(true);
  });
});

function guardedView(nodes: FlowNodeInstance[]) {
  const elements = createFlowElements();
  const scheduleSave = vi.fn();
  const onGraphChange = vi.fn();
  const contextMenu = { open: vi.fn() };
  const view = createFlowView(elements, {
    scheduleSave,
    contextMenu,
    modelLists: emptyModelLists(),
    dialog: { confirm: vi.fn(async () => true) },
    onRendered: vi.fn(),
    onAppModeChange: vi.fn(),
    onSelectedNodeChange: vi.fn(),
    problems: { onGraphChange, fileMissing: vi.fn() },
  } as unknown as Parameters<typeof createFlowView>[1]);
  view.render(flowFile("flows/guard.flow.html", nodes));
  const savedIds = () => parseFlowFile(scheduleSave.mock.calls.at(-1)?.[1])?.graph.nodes.map((node) => node.id);
  // The live graph the view last reported, for taking a node out behind its back.
  const liveGraph = () => onGraphChange.mock.calls.at(-1)?.[1] as FlowGraph;
  // Runs an item of the menu on the index-th node's title.
  const runNodeMenuItem = (index: number, label: string) => {
    const title = elements.pane.querySelectorAll(".flow-node-title")[index];
    title.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const items: { label: string; run?: () => void }[] = contextMenu.open.mock.calls.at(-1)?.[0].items;
    items.find((item) => item.label === label)?.run?.();
  };
  return { elements, liveGraph, runNodeMenuItem, savedIds, scheduleSave, view };
}

const commentNode = (id: string): FlowNodeInstance => ({
  id,
  type: "comment",
  position: { x: 0, y: 0 },
  config: { text: id },
});

// Whatever took a node out of the graph, a save without it deletes it from
// the file. Only Remove and Undo may.
describe("flowView saves", () => {
  it("refuses a save missing a node Remove didn't take out, and says so on the graph", () => {
    const { elements, liveGraph, scheduleSave, view } = guardedView([
      commentNode("comment-1"),
      commentNode("comment-2"),
    ]);
    view.setMetadata([]);
    liveGraph().nodes.pop();
    view.setMetadata([]);
    expect(scheduleSave).toHaveBeenCalledTimes(1);
    expect(elements.lockNotice.hidden).toBe(false);
    expect(elements.lockNotice.textContent).toContain("deleted 1 node");
  });

  it("saves without a node Remove took out", async () => {
    const { elements, runNodeMenuItem, savedIds } = guardedView([commentNode("comment-1"), commentNode("comment-2")]);
    runNodeMenuItem(1, "Remove");
    await tick();
    expect(savedIds()).toEqual(["comment-1"]);
    expect(elements.lockNotice.hidden).toBe(true);
  });

  it("keeps a node added since the file opened once a save has held it", () => {
    const { elements, liveGraph, runNodeMenuItem, savedIds, view } = guardedView([commentNode("comment-1")]);
    runNodeMenuItem(0, "Clone");
    expect(savedIds()).toEqual(["comment-1", "comment-2"]);
    liveGraph().nodes.pop();
    view.setMetadata([]);
    expect(savedIds()).toEqual(["comment-1", "comment-2"]);
    expect(elements.lockNotice.hidden).toBe(false);
  });
});

// A Flow on the page, with the graph's keys bound as the app binds them.
function keyedView(nodes: FlowNodeInstance[], edges: FlowEdgeInstance[] = []) {
  const elements = createFlowElements();
  document.body.append(elements.root);
  const scheduleSave = vi.fn();
  const contextMenu = { open: vi.fn() };
  const onSelectedNodeChange = vi.fn();
  const view = createFlowView(elements, {
    scheduleSave,
    saveNow: vi.fn(async () => true),
    contextMenu,
    modelLists: emptyModelLists(),
    onRendered: vi.fn(),
    onAppModeChange: vi.fn(),
    onViewportChange: vi.fn(),
    onSelectedNodeChange,
    problems: { onGraphChange: vi.fn(), fileMissing: vi.fn() },
    onRunsChange: vi.fn(),
    showRuns: vi.fn(),
    modelConsole: { logLlmCall: vi.fn(), logEntry: vi.fn() },
    // The cards refresh a moment after an edit. In a slow run that is still
    // mid-test, and it asks for these.
    fileWork: fakeFileWork(),
    flushSave: vi.fn(async () => false),
    spent: vi.fn(),
    documentWritten: vi.fn(),
  } as unknown as Parameters<typeof createFlowView>[1]);
  const commands = createCommands();
  const keybindings = createKeybindings(commands, { mac: false });
  const context = (): CommandContext => ({ tab: { kind: "empty" }, pane: undefined });
  const attached = keybindings.attach(document, context);
  registerFlowKeys(commands, keybindings, () => view);
  onTestFinished(() => {
    attached.dispose();
    view.clear();
    elements.root.remove();
  });
  view.render(flowFile("flows/keys.flow.html", nodes, edges));

  const card = (id: string) => elements.pane.querySelector<HTMLElement>(`.flow-node[data-node-id="${id}"]`);
  // A press on a card selects it, and the graph takes the keyboard. The
  // right button, since a left press starts a drag, which needs the event's
  // window and jsdom takes none.
  const click = (target: Element) => {
    for (const type of ["pointerdown", "mousedown"])
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 2 }));
    elements.pane.focus();
  };
  const press = (key: string, init: KeyboardEventInit = {}) =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
  const type = (input: HTMLInputElement, value: string) => {
    input.focus();
    press(value.at(-1) ?? "Backspace");
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const savedText = (): string => scheduleSave.mock.calls.at(-1)?.[1];
  const saved = () => parseFlowFile(savedText())?.graph;
  const savedIds = () => saved()?.nodes.map((node) => node.id);
  return { card, click, contextMenu, elements, onSelectedNodeChange, press, saved, savedIds, savedText, type, view };
}

const joinNode = (id: string, x = 0): FlowNodeInstance => ({ id, type: "joinText", position: { x, y: 0 }, config: {} });
const showNode = (id: string): FlowNodeInstance => ({ id, type: "showText", position: { x: 400, y: 0 }, config: {} });
const joinToShow: FlowEdgeInstance = {
  id: "e1",
  source: "joinText-1",
  sourcePort: "text",
  target: "showText-2",
  targetPort: "text",
};

describe("Resolve References template pins", () => {
  const action = "Create Text with default template";
  const refs = () => freshNode(FLOW_NODE_REGISTRY.resolveReferences, "refs-1", { x: 400, y: 40 });

  it("creates a connected Text from the prompt default with one Undo, and starts the format field on its own", () => {
    const node = refs();
    const { card, click, contextMenu, saved, press } = keyedView([node]);
    const open = (port: string, label = false): { label: string; run?: () => void }[] => {
      const dot = card(node.id)?.querySelector(`.handle.target[data-handleid="${port}"]`) as Element;
      const target = label ? (dot.parentElement?.querySelector(".flow-port-label") as Element) : dot;
      click(target);
      target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      return contextMenu.open.mock.calls.at(-1)?.[0].items;
    };
    const create = open("template").find((item) => item.label === action);
    create?.run?.();
    const first = saved();
    expect(first?.nodes[1]).toMatchObject({ type: "text", config: { text: REFERENCE_TEMPLATE } });
    expect(first?.nodes[1].position.x).toBeLessThan(node.position.x);
    expect(first?.edges).toMatchObject([
      { source: first?.nodes[1].id, sourcePort: "text", target: node.id, targetPort: "template" },
    ]);
    expect(open("template", true).map((item) => item.label)).toEqual(["TEXT", "Disconnect"]);
    create?.run?.();
    expect(saved()).toEqual(first);

    const format = card(node.id)?.querySelector<HTMLInputElement>('[data-config-key="format"] input');
    expect(format?.value).toBe(MEDIA_FORMAT);
    contextMenu.open.mockClear();
    open("format", true);
    const offered = contextMenu.open.mock.calls.flatMap(([menu]) =>
      menu.items.map((item: { label: string }) => item.label),
    );
    expect(offered).not.toContain(action);
    press("z", { ctrlKey: true });
    expect(saved()).toMatchObject({ nodes: [node], edges: [] });
  });

  it("offers no edit on a locked Flow", () => {
    const node = refs();
    const { card, contextMenu, view } = keyedView([]);
    view.render({ ...flowFile("locked.flow.html", [node]), locked: "newer-format" });
    const dot = card(node.id)?.querySelector('.handle.target[data-handleid="template"]') as Element;
    dot.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(contextMenu.open).not.toHaveBeenCalled();
  });
});

describe("flowView keys", () => {
  it("keeps locked port values readable and blocks changes to rows on the graph and in App mode", () => {
    const { card, contextMenu, elements, view } = keyedView([]);
    const node = { ...joinNode("join"), config: { text_4: "saved", separator: "," }, exposed: ["text_4"] };
    view.render({ ...flowFile("locked.flow.html", [node]), locked: "newer-format" });
    const el = card(node.id) as HTMLElement;
    const extra = el.querySelector<HTMLInputElement>('[data-config-key="text_4"] input');
    expect(extra?.value).toBe("saved");
    expect(extra?.readOnly).toBe(true);
    expect(el.querySelector<HTMLInputElement>('[data-config-key="separator"] input')?.readOnly).toBe(true);
    for (const selector of [".flow-add-reference", ".flow-remove-variable-button"]) {
      const button = el.querySelector<HTMLButtonElement>(selector);
      expect(button?.disabled).toBe(true);
      button?.click();
    }
    expect(el.querySelectorAll("[data-slot]")).toHaveLength(3);
    const pin = el.querySelector('.handle.target[data-handleid="text_4"]') as HTMLElement;
    pin.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const items = contextMenu.open.mock.calls.at(-1)?.[0].items ?? [];
    expect(items.map((item: { label: string }) => item.label)).toEqual(["TEXT"]);
    view.toggleAppMode();
    const fields = elements.appModePane.querySelector<HTMLElement>(".flow-app-node-fields");
    expect(fields?.inert).toBe(false);
    expect(fields?.querySelector("input")?.readOnly).toBe(true);
  });

  it("removes the selected node on Delete, and Undo and Redo take it back and again", () => {
    const { card, click, press, saved, savedIds } = keyedView(
      [joinNode("joinText-1"), showNode("showText-2")],
      [joinToShow],
    );
    click(card("showText-2") as HTMLElement);
    press("Delete");
    expect(savedIds()).toEqual(["joinText-1"]);
    expect(saved()?.edges).toEqual([]);
    expect(card("showText-2")).toBeNull();

    press("z", { ctrlKey: true });
    expect(savedIds()).toEqual(["joinText-1", "showText-2"]);
    expect(saved()?.edges).toEqual([joinToShow]);
    expect(card("showText-2")).not.toBeNull();

    press("Z", { ctrlKey: true, shiftKey: true });
    expect(savedIds()).toEqual(["joinText-1"]);
    press("z", { ctrlKey: true });
    press("y", { ctrlKey: true });
    expect(savedIds()).toEqual(["joinText-1"]);
  });

  // Undo brings the whole graph back, and the next save writes all of it.
  it("saves the fields Pragma doesn't read through an edit and its Undo, in the same place", () => {
    const { card, click, press, savedText, view } = keyedView([]);
    const graph = {
      nodes: [{ ...joinNode("joinText-1"), tint: "warm" }, showNode("showText-2")],
      edges: [{ ...joinToShow, bend: 0.5 }],
      viewport: { x: 0, y: 0, zoom: 1 },
      runAppModeOrder: 2,
      groups: ["a"],
    };
    const opened = serializeFlowFile({ version: "1.0", graph });
    const file = flowFile("flows/later.flow.html", []);
    view.render({ ...file, graph: parseFlowFile(opened)?.graph ?? file.graph });
    click(card("showText-2") as HTMLElement);
    press("Delete");
    expect(parseFlowFile(savedText())?.graph).toMatchObject({ nodes: [{ tint: "warm" }], groups: ["a"] });
    press("z", { ctrlKey: true });
    expect(savedText()).toBe(opened);
  });

  // A Mac's Delete key sends Backspace.
  it("removes the selected node on Backspace", () => {
    const { card, click, press, savedIds } = keyedView([joinNode("joinText-1"), showNode("showText-2")]);
    click(card("joinText-1") as HTMLElement);
    press("Backspace");
    expect(savedIds()).toEqual(["showText-2"]);
  });

  it("leaves Delete and Ctrl+Z to a card's text field while it has focus", () => {
    const { card, click, elements, press, saved, type, view } = keyedView([joinNode("joinText-1")]);
    click(card("joinText-1") as HTMLElement);
    const input = card("joinText-1")?.querySelector<HTMLInputElement>("input.form-input") as HTMLInputElement;
    type(input, "a");
    press("Delete");
    expect(card("joinText-1")).not.toBeNull();
    expect(view.canEdit("undo")).toBe(false);
    press("z", { ctrlKey: true });
    expect(saved()?.nodes[0].config.text_1).toBe("a");

    elements.pane.focus();
    press("z", { ctrlKey: true });
    expect(saved()?.nodes[0].config.text_1).toBeUndefined();
  });

  // The browser drops the focus of a control that leaves the page.
  it("keeps the graph's keys when the focused control goes with its card or its pin", () => {
    const { card, click, elements, press, savedIds } = keyedView([joinNode("joinText-1")]);
    const slots = () => card("joinText-1")?.querySelectorAll("[data-slot]").length;
    const use = (selector: string) => {
      const button = card("joinText-1")?.querySelector<HTMLButtonElement>(selector);
      if (button) click(button);
      button?.focus();
      button?.click();
    };
    use(".flow-add-reference");
    use(".flow-add-reference");
    press("z", { ctrlKey: true });
    press("z", { ctrlKey: true });
    expect(slots()).toBe(2);
    press("Z", { ctrlKey: true, shiftKey: true });
    expect(slots()).toBe(3);

    use('[data-slot="3"] .flow-remove-variable-button');
    expect([slots(), document.activeElement]).toEqual([2, elements.pane]);
    press("z", { ctrlKey: true });
    expect(slots()).toBe(3);

    use(".flow-add-reference");
    press("Delete");
    expect(savedIds()).toEqual([]);
    press("z", { ctrlKey: true });
    expect(savedIds()).toEqual(["joinText-1"]);

    while (!card("joinText-1")?.querySelector<HTMLElement>(".flow-add-variable-row")?.hidden)
      use(".flow-add-reference");
    expect(document.activeElement).toBe(elements.pane);
  });

  // The graph would take the next Backspace typed as one for the node.
  it("takes no focus from a text field whose card an outside change redraws", () => {
    const { card, click, elements, view } = keyedView([joinNode("joinText-1")]);
    const before = card("joinText-1") as HTMLElement;
    click(before);
    before.querySelector<HTMLInputElement>("input.form-input")?.focus();
    view.applyChange((live) => ({
      ...live,
      nodes: live.nodes.map((node) => ({ ...node, config: { ...node.config, text_1: "outside" } })),
    }));
    expect(card("joinText-1")).not.toBe(before);
    expect(elements.pane.contains(document.activeElement)).toBe(false);
  });

  // Run results and an Applet's live frame are the card's, so a card whose
  // node the Undo leaves alone is never built again.
  it("builds again only the card whose node the Undo changes", () => {
    const { card, click, elements, press, saved, type } = keyedView([
      joinNode("joinText-1"),
      joinNode("joinText-2", 300),
    ]);
    const [first, second] = [card("joinText-1"), card("joinText-2")];
    click(first as HTMLElement);
    type(first?.querySelector("input.form-input") as HTMLInputElement, "typed");
    elements.pane.focus();
    press("z", { ctrlKey: true });
    expect(saved()?.nodes[0].config.text_1).toBeUndefined();
    expect(card("joinText-1")).not.toBe(first);
    expect(card("joinText-2")).toBe(second);
  });

  it("keeps a Flow's history through a tab switch", () => {
    const { card, click, elements, press, saved, savedIds, view } = keyedView([
      joinNode("joinText-1"),
      showNode("showText-2"),
    ]);
    click(card("showText-2") as HTMLElement);
    press("Delete");
    const graph = saved() as FlowGraph;
    view.render(flowFile("flows/other.flow.html", [joinNode("joinText-1")]));
    view.render(flowFile("flows/keys.flow.html", graph.nodes, graph.edges));
    elements.pane.focus();
    press("z", { ctrlKey: true });
    expect(savedIds()).toEqual(["joinText-1", "showText-2"]);
  });

  it("saves an Undo that takes out a node it added", () => {
    const { card, click, contextMenu, elements, press, savedIds } = keyedView([joinNode("joinText-1")]);
    const title = card("joinText-1")?.querySelector(".flow-node-title") as HTMLElement;
    click(title);
    title.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const items: { label: string; run?: () => void }[] = contextMenu.open.mock.calls[0][0].items;
    items.find((item) => item.label === "Clone")?.run?.();
    expect(savedIds()).toEqual(["joinText-1", "joinText-2"]);
    elements.pane.focus();
    press("z", { ctrlKey: true });
    expect(savedIds()).toEqual(["joinText-1"]);
    expect(elements.lockNotice.hidden).toBe(true);
  });

  // A pane shows one Flow after another: the last one's selection isn't
  // this one's, even where a node has the same id.
  it("selects nothing in a Flow just opened", () => {
    const { card, click, view } = keyedView([joinNode("joinText-1")]);
    click(card("joinText-1") as HTMLElement);
    view.render(flowFile("flows/other.flow.html", [joinNode("joinText-1")]));
    expect(view.canEdit("remove")).toBe(false);
    expect(view.selectedNode()).toBeUndefined();
    expect(card("joinText-1")?.classList.contains("selected")).toBe(false);
  });

  // What the assistant is told of and Info shows: the graph's selection,
  // which a press outside the graph, such as in the thread, leaves alone.
  it("reports the selected node until Escape or a press on empty pane, and none in App mode", () => {
    const { card, click, elements, onSelectedNodeChange, view } = keyedView([
      joinNode("joinText-1"),
      showNode("showText-2"),
    ]);
    const selected = () => view.selectedNode()?.id;
    const told = () => {
      const count = onSelectedNodeChange.mock.calls.length;
      onSelectedNodeChange.mockClear();
      return count > 0;
    };
    expect(selected()).toBeUndefined();
    click(card("showText-2") as HTMLElement);
    expect([selected(), view.selectedNode()?.type, told()]).toEqual(["showText-2", "showText", true]);
    click(document.body);
    expect([selected(), told()]).toEqual(["showText-2", false]);

    view.toggleAppMode();
    expect([selected(), told()]).toEqual([undefined, true]);
    view.toggleAppMode();
    expect([selected(), told()]).toEqual(["showText-2", true]);

    view.dismissTransient();
    expect([selected(), told()]).toEqual([undefined, true]);
    click(card("joinText-1") as HTMLElement);
    click(elements.pane);
    expect([selected(), told()]).toEqual([undefined, true]);
  });

  it("tells of a selected node's removal", () => {
    const { card, click, onSelectedNodeChange, press, view } = keyedView([joinNode("joinText-1")]);
    click(card("joinText-1") as HTMLElement);
    onSelectedNodeChange.mockClear();
    press("Delete");
    expect([view.selectedNode(), onSelectedNodeChange.mock.calls.length > 0]).toEqual([undefined, true]);
  });

  it("takes no keys in App mode or on a locked Flow", () => {
    const { card, click, view } = keyedView([joinNode("joinText-1")]);
    click(card("joinText-1") as HTMLElement);
    expect(view.canEdit("remove")).toBe(true);
    view.toggleAppMode();
    expect(view.canEdit("remove")).toBe(false);
    view.toggleAppMode();

    const locked = flowFile("flows/keys.flow.html", [joinNode("joinText-1")]);
    locked.locked = "newer-format";
    view.render(locked);
    click(card("joinText-1") as HTMLElement);
    expect(view.canEdit("remove")).toBe(false);
  });
});

describe("flowView Int", () => {
  const intNode = (id: string, config: Record<string, unknown>, exposed?: string[]): FlowNodeInstance => ({
    id,
    type: "int",
    position: { x: 0, y: 0 },
    config,
    ...(exposed ? { exposed } : {}),
  });
  const box = (root: ParentNode) => root.querySelector<HTMLInputElement>(".flow-int-stepper input")?.value;

  // Moved on after the run, so the run gave 5. Undo takes back a user's
  // edits, not what a run moved, as with a Generate's take.
  it("moves the value on once a run has used it, saved and shown on the card, as no Undo step", async () => {
    const { card, elements, saved, view } = keyedView([intNode("int-1", { value: "5", control: "increment" })]);
    await view.run();
    expect(saved()?.nodes[0].config).toEqual({ value: "6", control: "increment" });
    expect(box(card("int-1") as HTMLElement)).toBe("6");
    elements.pane.focus();
    expect(view.canEdit("undo")).toBe(false);
  });

  it("leaves a fixed value, and one the run failed on", async () => {
    const fixed = intNode("int-1", { value: "5", control: "fixed" });
    const failed = intNode("int-2", { value: "five", control: "increment" });
    const { card, view } = keyedView([fixed, failed]);
    await view.run();
    expect([fixed.config.value, failed.config.value]).toEqual(["5", "five"]);
    expect(card("int-2")?.querySelector(".flow-node-error")?.textContent).toMatch(/"five" isn't a whole number/);
  });

  it("shows the moved value in App mode when the run started there", async () => {
    const { elements, view } = keyedView([intNode("int-1", { value: "1", control: "decrement" }, ["value"])]);
    view.toggleAppMode();
    expect(box(elements.appModePane)).toBe("1");
    await view.run();
    expect(box(elements.appModePane)).toBe("0");
  });
});

describe("flowView Disable", () => {
  const prompt = (id: string, x = 0): FlowNodeInstance => ({
    id,
    type: "prompt",
    position: { x, y: 0 },
    config: { text: "hi" },
  });
  const wire = (source: string, target: string): FlowEdgeInstance => ({
    id: `${source}>${target}`,
    source,
    sourcePort: "text",
    target,
    targetPort: "text",
  });

  // A user's edit, so saved and one Undo step; the card greys, a card it
  // feeds dims, and every wire touching either dashes.
  it("disables the selected node on Mod+M, marks what a run leaves out, and Undo takes it back", () => {
    const { card, click, elements, press, saved } = keyedView(
      [prompt("prompt-1"), showNode("showText-2")],
      [wire("prompt-1", "showText-2")],
    );
    click(card("prompt-1") as HTMLElement);
    press("m", { ctrlKey: true });
    expect(saved()?.nodes[0].mode).toBe("disabled");
    expect(card("prompt-1")?.classList.contains("disabled")).toBe(true);
    expect(card("prompt-1")?.querySelector(".flow-node-disabled-tag")?.textContent).toBe("Disabled");
    expect(card("showText-2")?.classList.contains("skipped")).toBe(true);
    expect(elements.edgeGroup.querySelector(".edge-path")?.classList.contains("left-out")).toBe(true);

    elements.pane.focus();
    press("z", { ctrlKey: true });
    expect(saved()?.nodes[0].mode).toBeUndefined();
    expect(card("prompt-1")?.classList.contains("disabled")).toBe(false);
    expect(card("showText-2")?.classList.contains("skipped")).toBe(false);
    expect(elements.edgeGroup.querySelector(".edge-path")?.classList.contains("left-out")).toBe(false);
  });

  it("runs what a disabled node leaves alone, and tells a skipped card why", async () => {
    const disabled = { ...prompt("prompt-1"), mode: "disabled" as const };
    const { card, view } = keyedView(
      [
        disabled,
        showNode("showText-2"),
        prompt("prompt-3", 600),
        { ...showNode("showText-4"), position: { x: 900, y: 0 } },
      ],
      [wire("prompt-1", "showText-2"), wire("prompt-3", "showText-4")],
    );
    await view.run();
    expect(card("showText-2")?.querySelector(".flow-node-skipped")?.textContent).toBe("Skipped: Prompt is disabled");
    expect(card("showText-4")?.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("hi");
  });
});

describe("flowView Generate on a disabled node", () => {
  // It would run nothing, so it can't be pressed, makes no take and asks for nothing.
  it("leaves the take as it was and makes no image call", async () => {
    const calls = () => vi.mocked(requestFlowGenerateImage).mock.calls.length;
    const { view, elements } = runnableView();
    const file = imageFlow("a fox");
    view.render(file);
    await view.run();
    const before = calls();
    file.graph.nodes[1].mode = "disabled";
    file.graph.nodes[1].config.take = "7";
    view.render(file);
    const button = [...elements.pane.querySelectorAll("button")].find((b) => b.textContent === "Generate");
    expect(button?.disabled).toBe(true);
    button?.click();
    await tick();
    expect(file.graph.nodes[1].config.take).toBe("7");
    expect(calls()).toBe(before);
  });
});

describe("flowView App mode after a change from outside", () => {
  // The change replaces the node objects the form's controls were built over.
  it("edits the graph the change left from the form, keeping the group's title bar", () => {
    const { view, elements, lastSave } = setup();
    view.render(flowFile("flows/app.flow.html", [{ ...promptNode("first"), exposed: ["text"] }]), { appMode: true });
    const title = document.createElement("div");
    elements.appModePane.prepend(title);

    view.applyChange((live) => ({
      ...structuredClone(live),
      nodes: live.nodes.map((each) => ({ ...structuredClone(each), config: { text: "applied" } })),
    }));
    const field = elements.appModePane.querySelector("textarea") as HTMLTextAreaElement;
    expect(field.value).toBe("applied");
    field.value = "typed later";
    field.dispatchEvent(new Event("input"));
    expect(lastSave()?.nodes[0].config.text).toBe("typed later");
    expect(elements.appModePane.firstElementChild).toBe(title);
  });
});

describe("flowView drop", () => {
  // The drag's grant is asked for before its card is drawn.
  it("draws nothing into another Flow shown while a dropped file's grant was asked for", async () => {
    let granted: () => void = () => {};
    vi.mocked(requestFlowGrant).mockImplementationOnce(() => new Promise<void>((resolve) => (granted = resolve)));
    const grants = vi.mocked(requestFlowGrant).mock.calls.length;
    const elements = createFlowElements();
    const scheduleSave = vi.fn();
    const view = createFlowView(elements, {
      dialog: { confirm: async () => false },
      scheduleSave,
      saveNow: async () => true,
      contextMenu: { open: vi.fn() },
      modelLists: emptyModelLists(),
      onRendered: vi.fn(),
      onAppModeChange: vi.fn(),
      onSelectedNodeChange: vi.fn(),
      problems: { onGraphChange: vi.fn(), fileMissing: vi.fn() },
    } as unknown as Parameters<typeof createFlowView>[1]);
    view.render(file());
    const drop = new MouseEvent("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: { getData: () => "flows/movie.md", files: [] } });
    elements.pane.dispatchEvent(drop);
    await vi.waitFor(() => expect(vi.mocked(requestFlowGrant).mock.calls.length).toBeGreaterThan(grants));

    view.render({ ...file(), path: "flows/other.flow.html", graph: { nodes: [], edges: [] } });
    granted();
    await tick();
    expect(elements.pane.querySelectorAll(".flow-node")).toHaveLength(0);
    const saves = scheduleSave.mock.calls.filter(([path]) => path === "flows/other.flow.html");
    expect(saves.map(([, content]) => parseFlowFile(content)?.graph.nodes)).not.toContainEqual(
      expect.arrayContaining([expect.anything()]),
    );
  });
});

describe('a wire dropped on a "+"', () => {
  const at = (id: string, type: string, config: Record<string, unknown> = {}): FlowNodeInstance => ({
    id,
    type,
    position: { x: 0, y: 0 },
    config,
  });

  // The drag itself is the browser's (test/e2e/flowWires.spec.ts); this is
  // what it asks of the graph on the way and hands over at the end.
  function dragging(nodes: FlowNodeInstance[], from: [string, string], edges: FlowEdgeInstance[] = []) {
    const pointerDown = vi.spyOn(XYHandle, "onPointerDown").mockImplementation(() => {});
    onTestFinished(() => pointerDown.mockRestore());
    const keyed = keyedView(nodes, edges);
    const [source, sourceHandle] = from;
    const { pane } = keyed.elements;
    const pin =
      pane.querySelector(".flow-loose-end") ?? pane.querySelector(`[data-id="null-${source}-${sourceHandle}-source"]`);
    pin?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    pin?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    pane.focus();
    const drag = pointerDown.mock.calls[0]?.[1];
    const plus = (target: string) => keyed.card(target)?.querySelector(".flow-add-reference") as HTMLElement;
    const onto = (target: string) => ({
      source,
      sourceHandle,
      target,
      targetHandle: plus(target).dataset.handleid ?? null,
    });
    return {
      ...keyed,
      plus,
      takes: (target: string) => drag?.isValidConnection?.(onto(target)),
      drop: (target: string) => drag?.onConnect?.(onto(target)),
      over: (target: string, isValid: boolean) =>
        drag?.updateConnection({
          inProgress: true,
          isValid,
          from: { x: 0, y: 0 },
          to: { x: 0, y: 0 },
          fromHandle: { nodeId: source, id: sourceHandle, type: "source" },
          toHandle: { nodeId: target, id: onto(target).targetHandle, type: "target" },
        } as unknown as ConnectionState),
      end: () => drag?.cancelConnection(),
    };
  }

  it("adds the pin and wires it, for each node whose + adds inputs, as one Undo step", () => {
    const nodes = [
      at("text-1", "text", { text: "a" }),
      at("joinText-2", "joinText"),
      at("templateVariables-3", "templateVariables"),
    ];
    const { drop, press, saved, takes } = dragging(nodes, ["text-1", "text"]);
    expect([takes("joinText-2"), takes("templateVariables-3")]).toEqual([true, true]);
    drop("joinText-2");
    expect(saved()?.nodes[1].config.textSlots).toEqual([3]);
    expect(saved()?.edges).toMatchObject([
      { source: "text-1", sourcePort: "text", target: "joinText-2", targetPort: "text_3" },
    ]);
    press("z", { ctrlKey: true });
    expect([saved()?.nodes[1].config, saved()?.edges]).toEqual([{}, []]);
    drop("templateVariables-3");
    expect(saved()?.edges).toMatchObject([{ target: "templateVariables-3", targetPort: "var_2" }]);
  });

  it("adds a value to a For Each End", () => {
    const { drop, saved, takes } = dragging(
      [
        at("forEach-1", "forEach"),
        at("forEachEnd-2", "forEachEnd", { forEach: "forEach-1" }),
        at("getField-3", "getField", { field1Key: "title" }),
      ],
      ["getField-3", "field_1"],
      [{ id: "e1", source: "forEach-1", sourcePort: "item", target: "getField-3", targetPort: "object" }],
    );
    expect(takes("forEachEnd-2")).toBe(true);
    drop("forEachEnd-2");
    expect(saved()?.edges.at(-1)).toMatchObject({ target: "forEachEnd-2", targetPort: "value_2" });
  });

  it("moves a loose end there, keeping its wire until a pin is picked", () => {
    const loose = { id: "e1", source: "loadImage-1", sourcePort: "image", target: "gone-9", targetPort: "image" };
    const { contextMenu, drop, elements, saved } = dragging(
      [at("loadImage-1", "loadImage"), at("generateVideo-2", "generateVideo", { removedFrames: ["start"] })],
      ["loadImage-1", "image"],
      [loose],
    );
    drop("generateVideo-2");
    expect(elements.pane.querySelector(".flow-loose-end")).not.toBeNull();
    contextMenu.open.mock.calls[0][0].items[1].run();
    expect(saved()?.edges).toMatchObject([{ target: "generateVideo-2", targetPort: "image_1" }]);
  });

  it("refuses the wrong type and a loop, and gives Get Field's +, which adds outputs, no drop", () => {
    const nodes = [
      at("joinText-1", "joinText"),
      at("prompt-2", "prompt"),
      at("generateImage-3", "generateImage", { outputFolderPath: "out" }),
      at("getField-4", "getField"),
    ];
    const { plus, takes } = dragging(
      nodes,
      ["joinText-1", "text"],
      [{ id: "e1", source: "joinText-1", sourcePort: "text", target: "prompt-2", targetPort: "text" }],
    );
    expect(takes("joinText-1")).toBe(false);
    expect(takes("generateImage-3")).toBe(false);
    expect(plus("getField-4").dataset.handleid).toBeUndefined();
  });

  it("asks which pin an image goes to only when a frame and a reference both could take it", () => {
    const image = at("loadImage-1", "loadImage");
    const held = at("generateVideo-2", "generateVideo", { removedFrames: ["start"] });
    const { contextMenu, drop, press, saved } = dragging(
      [image, held, at("generateVideo-3", "generateVideo")],
      ["loadImage-1", "image"],
    );
    drop("generateVideo-3");
    expect(contextMenu.open).not.toHaveBeenCalled();
    expect(saved()?.edges).toMatchObject([{ target: "generateVideo-3", targetPort: "image_1" }]);
    press("z", { ctrlKey: true });

    drop("generateVideo-2");
    expect(saved()?.edges).toEqual([]);
    const { anchor, items } = contextMenu.open.mock.calls[0][0];
    expect(anchor.classList.contains("flow-add-reference")).toBe(true);
    expect(items.map((item: { label: string }) => item.label)).toEqual(["Start frame", "Image reference"]);
    items[0].run();
    expect(saved()?.edges).toMatchObject([{ target: "generateVideo-2", targetPort: "start_frame" }]);
    expect(saved()?.nodes[1].config).not.toHaveProperty("removedFrames");
  });

  it("adds nothing from a menu that outlived the wire's source", () => {
    const { contextMenu, drop, saved, view } = dragging(
      [at("loadImage-1", "loadImage"), at("generateVideo-2", "generateVideo", { removedFrames: ["start"] })],
      ["loadImage-1", "image"],
    );
    drop("generateVideo-2");
    view.applyChange((graph) => ({ ...graph, nodes: graph.nodes.filter((node) => node.id !== "loadImage-1") }));
    contextMenu.open.mock.calls[0][0].items[1].run();
    expect(saved()?.edges).toEqual([]);
    expect(saved()?.nodes[0].config).not.toHaveProperty("imageSlots");
  });

  it("lights the + under a wire it takes, and no longer than the drag", () => {
    const { elements, end, over, plus } = dragging(
      [at("text-1", "text"), at("joinText-2", "joinText")],
      ["text-1", "text"],
    );
    const lit = () => plus("joinText-2").classList.contains("drag-over");
    over("joinText-2", false);
    expect([lit(), elements.pane.classList.contains("connecting")]).toEqual([false, true]);
    over("joinText-2", true);
    expect(lit()).toBe(true);
    end();
    expect([lit(), elements.pane.classList.contains("connecting")]).toEqual([false, false]);
  });
});

describe("flowView wiring", () => {
  // Generate Image's output back into the Join Text that writes its prompt:
  // each would wait on the other, so neither could run.
  it("refuses a wire that would close a loop, and no other", () => {
    const pointerDown = vi.spyOn(XYHandle, "onPointerDown").mockImplementation(() => {});
    onTestFinished(() => pointerDown.mockRestore());
    const { view, elements } = runnableView();
    const file = imageFlow("a fox");
    file.graph.nodes.push(
      { id: "joinText-3", type: "joinText", position: { x: 150, y: 0 }, config: {} },
      { id: "prompt-4", type: "prompt", position: { x: 220, y: 0 }, config: {} },
    );
    file.graph.edges = [
      { id: "e1", source: "prompt-1", sourcePort: "text", target: "joinText-3", targetPort: "text_1" },
      { id: "e2", source: "joinText-3", sourcePort: "text", target: "prompt-4", targetPort: "text" },
      { id: "e3", source: "prompt-4", sourcePort: "prompt", target: "generateImage-2", targetPort: "prompt" },
    ];
    view.render(file);
    const pin = elements.pane.querySelector('[data-id="null-generateImage-2-file_name-source"]');
    pin?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    const accepts = (source: string, sourceHandle: string, target: string, targetHandle: string) =>
      pointerDown.mock.calls[0]?.[1].isValidConnection?.({ source, sourceHandle, target, targetHandle });
    expect(accepts("generateImage-2", "file_name", "joinText-3", "text_2")).toBe(false);
    expect(accepts("joinText-3", "text", "joinText-3", "text_2")).toBe(false);
    expect(accepts("prompt-1", "text", "joinText-3", "text_2")).toBe(true);
  });

  // A wire into an input replaces the one there, so it's judged without it.
  it("takes a wire replacing one from another zone, and still refuses a node fed from two zones", () => {
    const pointerDown = vi.spyOn(XYHandle, "onPointerDown").mockImplementation(() => {});
    onTestFinished(() => pointerDown.mockRestore());
    const { view, elements } = runnableView();
    const at = (id: string, type: string, config: Record<string, unknown> = {}): FlowNodeInstance => ({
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
    view.render(
      flowFile(
        "flows/zones.flow.html",
        [
          at("forEach-1", "forEach"),
          at("forEachEnd-2", "forEachEnd", { forEach: "forEach-1" }),
          at("getField-3", "getField", { field1Key: "title" }),
          at("forEach-4", "forEach"),
          at("forEachEnd-5", "forEachEnd", { forEach: "forEach-4" }),
          at("getField-6", "getField", { field1Key: "title" }),
          at("joinText-7", "joinText"),
        ],
        [
          wire("forEach-1", "item", "getField-3", "object"),
          wire("getField-3", "field_1", "joinText-7", "text_2"),
          wire("forEach-4", "item", "getField-6", "object"),
        ],
      ),
    );
    const pin = elements.pane.querySelector('[data-id="null-forEach-4-item-source"]');
    pin?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    const accepts = (source: string, sourceHandle: string, target: string, targetHandle: string) =>
      pointerDown.mock.calls[0]?.[1].isValidConnection?.({ source, sourceHandle, target, targetHandle });
    expect(accepts("forEach-4", "item", "getField-3", "object")).toBe(true);
    expect(accepts("getField-6", "field_1", "joinText-7", "text_1")).toBe(false);
  });
});

describe("flowView Copy, Cut, Paste and Clone", () => {
  // The page's clipboard event, as a key or the Edit menu fires it, with the
  // clipboard holding `text`.
  function clipboard(type: "copy" | "cut" | "paste", text = "") {
    const data = new Map([["text/plain", text]]);
    const clipboardData = {
      getData: (format: string) => data.get(format) ?? "",
      setData: (format: string, value: string) => void data.set(format, value),
    };
    const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { clipboardData });
    (document.activeElement ?? document.body).dispatchEvent(event);
    return { taken: event.defaultPrevented, text: data.get("text/plain") ?? "" };
  }
  const cards = (elements: { pane: HTMLElement }) => elements.pane.querySelectorAll(".flow-node").length;

  it("copies the selected node and pastes a new one, selected, which one Undo takes back", () => {
    const { card, click, elements, press, savedIds, view } = keyedView([joinNode("joinText-1")]);
    click(card("joinText-1") as HTMLElement);
    const copied = clipboard("copy");
    expect(copied.taken).toBe(true);
    expect(JSON.parse(copied.text).nodes.map((node: FlowNodeInstance) => node.id)).toEqual(["joinText-1"]);
    expect(clipboard("paste", copied.text).taken).toBe(true);
    expect(savedIds()).toEqual(["joinText-1", "joinText-2"]);
    expect(view.selectedNode()?.id).toBe("joinText-2");
    elements.pane.focus();
    press("z", { ctrlKey: true });
    expect(savedIds()).toEqual(["joinText-1"]);
  });

  it("takes the node out on Cut, and Paste puts a copy back", () => {
    const { card, click, savedIds } = keyedView([joinNode("joinText-1")]);
    click(card("joinText-1") as HTMLElement);
    const cut = clipboard("cut");
    expect(savedIds()).toEqual([]);
    clipboard("paste", cut.text);
    expect(savedIds()).toEqual(["joinText-2"]);
  });

  // Both Flows hold the read already, so the card reads the note asking nothing.
  it("writes a pasted node's path from the Flow it joins", () => {
    const note = { id: "loadNote-1", type: "loadNote", position: { x: 0, y: 0 }, config: { notePath: "a.md" } };
    const read = { grantedCapabilities: ["readFile:space:flows/a.md"] };
    const { card, click, elements, saved, view } = keyedView([]);
    view.render({ ...flowFile("flows/keys.flow.html", [note]), ...read });
    click(card("loadNote-1") as HTMLElement);
    const copied = clipboard("copy");
    view.render({ ...flowFile("other/pasted.flow.html", []), ...read });
    elements.pane.focus();
    clipboard("paste", copied.text);
    expect(saved()?.nodes.map((node) => node.config)).toEqual([{ notePath: "../flows/a.md" }]);
  });

  it("copies out of a locked Flow, but neither cuts nor pastes in one", () => {
    const { card, click, elements, view } = keyedView([]);
    view.render({ ...flowFile("flows/keys.flow.html", [joinNode("joinText-1")]), locked: "newer-format" });
    click(card("joinText-1") as HTMLElement);
    const copied = clipboard("copy");
    expect(copied.taken).toBe(true);
    expect(clipboard("cut").taken).toBe(false);
    expect(clipboard("paste", copied.text).taken).toBe(false);
    expect(cards(elements)).toBe(1);
  });

  it("leaves the clipboard to a field taking typing, and text that isn't a copy alone", () => {
    const { card, click, elements } = keyedView([joinNode("joinText-1")]);
    click(card("joinText-1") as HTMLElement);
    const copied = clipboard("copy").text;
    const field = document.createElement("textarea");
    card("joinText-1")?.append(field);
    field.focus();
    expect(clipboard("copy").taken).toBe(false);
    expect(clipboard("paste", copied).taken).toBe(false);
    elements.pane.focus();
    expect(clipboard("paste", "joinText-1").taken).toBe(false);
    expect(cards(elements)).toBe(1);
  });

  it("clones the selected node beside it on Mod+D, and selects the clone", () => {
    const { card, click, press, saved, view } = keyedView([joinNode("joinText-1")]);
    click(card("joinText-1") as HTMLElement);
    press("d", { ctrlKey: true });
    press("d", { ctrlKey: true });
    expect(saved()?.nodes.map((node) => [node.id, node.position])).toEqual([
      ["joinText-1", { x: 0, y: 0 }],
      ["joinText-2", { x: 30, y: 30 }],
      ["joinText-3", { x: 60, y: 60 }],
    ]);
    expect(view.selectedNode()?.id).toBe("joinText-3");
  });
});
