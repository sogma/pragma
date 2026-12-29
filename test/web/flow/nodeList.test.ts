// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowGraph, FlowNodeInstance } from "../../../src/protocol/types.ts";
import type { FlowReader, OpenFlow } from "../../../web/flow/flowReader.ts";
import { createNodeList } from "../../../web/flow/nodeList.ts";
import { nodeText } from "../../../web/flow/nodeText.ts";

beforeEach(() =>
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  ),
);
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const node = (id: string, type: string, x: number, y: number, rest: Partial<FlowNodeInstance> = {}) =>
  ({ id, type, position: { x, y }, config: {}, ...rest }) as FlowNodeInstance;

const wire = (source: string, target: string) => ({
  id: `${source}-${target}`,
  source,
  sourcePort: "text",
  target,
  targetPort: "text",
});

// Two Buttons with a branch each, and a node that neither runs.
const TOOLKIT: FlowGraph = {
  nodes: [
    node("tighten", "button", 0, 0, { buttonLabel: "Tighten" }),
    node("tighten-prompt", "prompt", 300, 0, { config: { text: "Cut every word the camera shows" } }),
    node("tighten-result", "replaceSelection", 600, 0),
    node("expand", "button", 0, 400, { buttonLabel: "Expand" }),
    node("expand-prompt", "prompt", 300, 400, { label: "Longer", config: { text: "Add what is heard" } }),
    node("lone", "text", 0, 900, { config: { text: "A note to self" } }),
  ],
  edges: [wire("tighten", "tighten-prompt"), wire("tighten-prompt", "tighten-result"), wire("expand", "expand-prompt")],
};

const LOOP: FlowGraph = {
  nodes: [
    node("run", "button", 0, 0, { buttonLabel: "Translate" }),
    node("each", "forEach", 300, 0),
    node("vars", "templateVariables", 600, 0),
    node("end", "forEachEnd", 900, 0, { config: { forEach: "each" } }),
  ],
  edges: [wire("run", "each"), wire("each", "vars"), wire("vars", "end")],
};

function flowOf(path: string, graph: FlowGraph) {
  const state = {
    graph: graph as FlowGraph | undefined,
    selected: undefined as string | undefined,
    running: new Set<string>(),
    problems: new Map<string, readonly string[]>(),
  };
  const focus = vi.fn();
  const select = vi.fn((id: string) => {
    state.selected = id;
  });
  const reader = {
    graph: () => state.graph,
    textOf: (each: FlowNodeInstance) => nodeText(each, (_kind, ref) => ref),
    selected: () => state.selected,
    running: () => state.running,
    problems: () => state.problems,
    select,
  } as unknown as FlowReader;
  return { state, focus, select, flow: { path, reader, focus } satisfies OpenFlow };
}

function setup(path = "tools/toolkit.flow.html", graph = TOOLKIT) {
  const show = vi.fn();
  const list = createNodeList(show);
  document.body.append(list.problemCount, list.element);
  const open = flowOf(path, graph);
  list.setFlow(open.flow);
  list.draw();
  const tree = list.element.querySelector('[role="tree"]') as HTMLElement;
  const filter = list.element.querySelector("input") as HTMLInputElement;
  const rows = () => [...tree.querySelectorAll<HTMLElement>('[role="treeitem"]')];
  return {
    ...open,
    list,
    show,
    tree,
    filter,
    rows,
    row: (id: string) => rows().find((row) => row.dataset.node === id) as HTMLElement,
    names: () => rows().map((row) => row.querySelector(".node-row-name")?.textContent),
    text: (id: string) =>
      rows()
        .find((row) => row.dataset.node === id)
        ?.querySelector(".node-row-text")?.textContent,
    message: () => {
      const said = list.element.querySelector<HTMLElement>(".section-message");
      return said?.hidden ? undefined : said?.textContent;
    },
    type(value: string) {
      filter.value = value;
      filter.dispatchEvent(new Event("input"));
    },
    press: (key: string, on: HTMLElement = tree) =>
      on.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })),
    fold: (id: string) =>
      rows()
        .find((row) => row.dataset.node === id)
        ?.querySelector<HTMLElement>(".disclosure")
        ?.click(),
    cursor: () => tree.querySelector<HTMLElement>(".cursor")?.dataset.node,
  };
}

describe("the list of a Flow's nodes", () => {
  it("starts with several Buttons folded, and a single one open with its loops", () => {
    const { names, row } = setup();
    expect(names()).toEqual(["Tighten", "Expand", "Text"]);
    expect(row("tighten").getAttribute("aria-expanded")).toBe("false");
    expect(row("lone").hasAttribute("aria-expanded")).toBe(false);

    const loop = setup("loop.flow.html", LOOP);
    expect(loop.names()).toEqual(["Translate", "For Each", "Template Variables", "For Each End"]);
    expect(loop.rows().map((each) => each.getAttribute("aria-level"))).toEqual(["1", "2", "3", "3"]);
  });

  it("folds at the chevron, picks elsewhere on the row, and keeps each Flow's folds", () => {
    const { list, flow, focus, select, fold, names, row } = setup();
    fold("tighten");
    expect(names()).toEqual(["Tighten", "Prompt", "Replace Selection", "Expand", "Text"]);
    expect(select).not.toHaveBeenCalled();

    row("tighten").click();
    expect(select).toHaveBeenCalledWith("tighten");
    // The group first: the node is selected in the Flow the focus is on.
    expect(focus.mock.invocationCallOrder[0]).toBeLessThan(select.mock.invocationCallOrder[0]);
    expect(names()).toHaveLength(5);

    list.setFlow(flowOf("other.flow.html", LOOP).flow);
    list.draw();
    expect(names()).toHaveLength(4);
    list.setFlow(flow);
    list.draw();
    expect(names()).toHaveLength(5);
  });

  it("opens the folders of a node picked on the graph, and leaves them to be folded again", () => {
    const { list, state, names, row, fold } = setup();
    state.selected = "expand-prompt";
    list.draw();
    expect(names()).toEqual(["Tighten", "Expand", "Longer", "Text"]);
    expect(row("expand-prompt").getAttribute("aria-selected")).toBe("true");
    fold("expand");
    list.draw();
    expect(names()).toEqual(["Tighten", "Expand", "Text"]);
  });

  it("filters by name, type and content, in the folders of what it finds, marking the words", () => {
    const { list, type, names, text, filter, press, message, fold } = setup();
    type("CAMERA");
    expect(names()).toEqual(["Tighten", "Prompt"]);
    expect(text("tighten-prompt")).toContain("the camera shows");
    expect([...list.element.querySelectorAll(".match-mark")].map((mark) => mark.textContent)).toEqual(["camera"]);
    // Folding what it found would hide it.
    fold("tighten");
    expect(names()).toEqual(["Tighten", "Prompt"]);

    // By its type, which its own name hides. A folder that only holds what is
    // found keeps its own text.
    type("prompt");
    expect(names()).toEqual(["Tighten", "Prompt", "Expand", "Longer"]);
    expect([text("expand-prompt"), text("tighten-prompt"), text("expand")]).toEqual([
      "Prompt",
      "Cut every word the camera shows",
      "",
    ]);
    type("nowhere");
    expect([names(), message()]).toEqual([[], "No nodes match."]);

    press("Escape", filter);
    expect([filter.value, names(), message()]).toEqual(["", ["Tighten", "Expand", "Text"], undefined]);
  });

  it("starts a row's text at the words found where it has no room to reach them", () => {
    const { type, text } = setup();
    type("camera");
    expect(text("tighten-prompt")).toBe("…very word the camera shows");
    // Laid out with its text cut at 60, where the ellipsis takes the last few.
    let end = 0;
    const layout = [
      vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(200),
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        return { right: this.matches(".match-mark") ? end : 60 } as DOMRect;
      }),
    ];
    const cutAfter = (right: number) => {
      end = right;
      type("");
      type("camera");
      return text("tighten-prompt");
    };
    expect(cutAfter(40)).toBe("…very word the camera shows");
    expect(cutAfter(55)).toBe("…camera shows");
    expect(cutAfter(90)).toBe("…camera shows");
    for (const each of layout) each.mockRestore();
  });

  it("starts another Flow unfiltered, and says so when one has no nodes", () => {
    const { list, type, filter, message } = setup();
    type("camera");
    list.setFlow(flowOf("empty.flow.html", { nodes: [], edges: [] }).flow);
    list.draw();
    expect([filter.value, message()]).toEqual(["", "No nodes in this Flow yet."]);
  });

  it("counts the nodes with problems, and pressed lists only those in the problem's words", () => {
    const { list, state, show, names, text, row } = setup();
    const { problemCount } = list;
    expect(problemCount.hidden).toBe(true);
    state.problems = new Map([
      ["tighten-prompt", ["No model selected."]],
      ["lone", ["No file.", "No folder."]],
    ]);
    list.draw();
    expect([problemCount.hidden, problemCount.textContent]).toEqual([false, "2"]);
    expect(problemCount.getAttribute("aria-label")).toBe("2 nodes with problems");
    // A folded folder tells of what is inside it.
    expect(row("tighten").dataset.tooltip).toBe("Prompt: No model selected.");
    expect(row("tighten").querySelector('[aria-label="Has a problem"]')).not.toBeNull();
    expect(row("expand").querySelector('[aria-label="Has a problem"]')).toBeNull();

    problemCount.click();
    expect(show).toHaveBeenCalledOnce();
    expect(problemCount.getAttribute("aria-pressed")).toBe("true");
    expect(names()).toEqual(["Tighten", "Prompt", "Text"]);
    expect([text("tighten-prompt"), text("lone")]).toEqual(["No model selected.", "No file. No folder."]);
    expect(row("tighten").dataset.tooltip).toBeUndefined();

    // The last one fixed brings the other nodes back.
    state.problems = new Map();
    list.draw();
    expect([problemCount.hidden, names()]).toEqual([true, ["Tighten", "Expand", "Text"]]);
    state.problems = new Map([["lone", ["No file."]]]);
    list.draw();
    expect(names()).toHaveLength(3);
  });

  it("marks a node a run is in, or the folded folder it is inside", () => {
    const { list, state, row, fold } = setup();
    const marked = (id: string) => row(id).querySelector('[aria-label="Running"]') !== null;
    state.running = new Set(["tighten-prompt"]);
    list.draw();
    expect([marked("tighten"), marked("expand")]).toEqual([true, false]);
    fold("tighten");
    expect([marked("tighten"), marked("tighten-prompt")]).toEqual([false, true]);
  });

  it("walks with the arrows, opens and shuts folders sideways, and picks with Enter", () => {
    const { tree, press, cursor, names, select, filter } = setup();
    tree.focus();
    expect(cursor()).toBe("tighten");
    press("ArrowRight");
    expect([cursor(), names().length]).toEqual(["tighten", 5]);
    press("ArrowRight");
    press("ArrowDown");
    expect(cursor()).toBe("tighten-result");
    expect(tree.getAttribute("aria-activedescendant")).toBe(tree.querySelector(".cursor")?.id);
    press("Enter");
    expect(select).toHaveBeenCalledExactlyOnceWith("tighten-result");
    press("ArrowLeft");
    expect(cursor()).toBe("tighten");
    press("ArrowLeft");
    expect(names()).toHaveLength(3);
    press("End");
    press("ArrowDown");
    expect(cursor()).toBe("lone");
    press("Home");
    expect(cursor()).toBe("tighten");

    filter.focus();
    press("End");
    press("ArrowDown", filter);
    expect([document.activeElement, cursor()]).toEqual([tree, "tighten"]);
  });

  it("keeps a node's row as the Flow is drawn again, and drops it with its node", () => {
    const { list, state, row, rows } = setup();
    const before = row("lone");
    const words = before.querySelector(".node-row-text");
    list.draw();
    expect(row("lone")).toBe(before);
    expect(before.querySelector(".node-row-text")).toBe(words);
    state.graph = { nodes: TOOLKIT.nodes.filter(({ id }) => id !== "lone"), edges: TOOLKIT.edges };
    list.draw();
    expect(rows()).not.toContain(before);
    // None on the graph to list, as in App mode.
    state.graph = undefined;
    list.draw();
    expect(rows()).toEqual([]);
  });
});
