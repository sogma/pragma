// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecentFlow } from "../../../../src/protocol/api.ts";
import type { FlowGraph, FlowNodeInstance } from "../../../../src/protocol/types.ts";
import type { FlowReader, OpenFlow } from "../../../../web/flow/flowReader.ts";
import { nodeText } from "../../../../web/flow/nodeText.ts";
import { Emitter } from "../../../../web/lib/emitter.ts";
import type { MapArea } from "../../../../web/lib/navigator.ts";
import * as settings from "../../../../web/services/settings.ts";
import type { SidebarState } from "../../../../web/services/sidebarViews.ts";
import { createFlowsView, FLOWS_VIEW_ID } from "../../../../web/view/sidebar/flows.ts";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  for (const open of [
    settings.flowNodesOpen,
    settings.flowNavigatorOpen,
    settings.flowRecentOpen,
    settings.flowRecentUnderOpen,
  ])
    open.set(true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const text = (id: string, x: number, label: string) =>
  ({ id, type: "text", position: { x, y: 0 }, config: {}, label }) as FlowNodeInstance;
const graphOf = (...nodes: FlowNodeInstance[]): FlowGraph => ({ nodes, edges: [] });

function fakeFlow(path: string, graph: FlowGraph) {
  const state = {
    graph: graph as FlowGraph | undefined,
    appMode: false,
    problems: new Map<string, readonly string[]>(),
  };
  const changes = new Set<() => void>();
  const views = new Set<(shown: MapArea) => void>();
  const on =
    <T>(listeners: Set<T>) =>
    (listener: T) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
  const graphRead = vi.fn(() => state.graph);
  const centerOn = vi.fn();
  const reader = {
    graph: graphRead,
    isAppMode: () => state.appMode,
    placeOf: ({ position }) => ({ ...position, width: 200, height: 100 }),
    textOf: (node) => nodeText(node, (_kind, ref) => ref),
    selected: () => undefined,
    running: () => new Set(),
    problems: () => state.problems,
    select: vi.fn(),
    onChange: on(changes),
    onView: on(views),
    centerOn,
    wheelAt: vi.fn(),
    changed: vi.fn(),
  } as FlowReader;
  return {
    flow: { path, reader, focus: vi.fn() } satisfies OpenFlow,
    ...{ state, graphRead, centerOn },
    listening: () => [changes.size, views.size],
    changed() {
      for (const listener of changes) listener();
    },
    look(shown: MapArea) {
      for (const listener of views) listener(shown);
    },
  };
}

const RECENT: RecentFlow[] = [
  { path: "shots/frames.flow.html", modified: "2026-12-24T10:00:00.000Z", version: "1" },
  { path: "tools.flow.html", modified: "2026-12-20T10:00:00.000Z", version: "1" },
];

function setup({ open = true, showing = true, recent = RECENT } = {}) {
  const fake = fakeFlow("shots/frames.flow.html", graphOf(text("a", 0, "Prompt A"), text("b", 400, "Prompt B")));
  const flow = new Emitter<OpenFlow | undefined>(open ? fake.flow : undefined);
  const state = (activeId: string, hidden = false): SidebarState => ({ views: [], activeId, hidden });
  const sidebar = new Emitter<SidebarState>(state(showing ? FLOWS_VIEW_ID : "space"));
  const openSpacePath = vi.fn(async () => undefined);
  const newFlow = vi.fn();
  const fetchRecent = vi.fn(async () => ({ flows: recent }));
  const view = createFlowsView({
    tabs: { onActivate: () => () => {}, onGroupClosed: () => () => {}, openSpacePath },
    ...{ sidebar, flow, newFlow, fetchRecent },
    tiles: { watch: () => () => {} },
  });
  view.panel.hidden = false;
  document.body.append(view.panel);
  const $ = <E extends HTMLElement>(selector: string) => view.panel.querySelector<E>(selector) as E;
  const all = (selector: string) => [...view.panel.querySelectorAll<HTMLElement>(selector)];
  const button = (name: string) =>
    all("button").find((each) => each.textContent === name || each.ariaLabel === name) as HTMLButtonElement;
  return {
    ...fake,
    ...{ view, open: flow, sidebar, sidebarState: state, openSpacePath, newFlow, fetchRecent, $, button },
    sections: () =>
      all(".sidebar-section.fold").flatMap((section) =>
        section.closest("[hidden]") ? [] : (section.querySelector(".section-title")?.textContent ?? []),
      ),
    nodes: () => all(".node-row-name").map((name) => name.textContent),
    recentNames: () => all(".recent-file-name").map((name) => name.textContent),
    reason: () => ($(".document-app-reason").hidden ? undefined : $(".document-app-reason").textContent),
  };
}

describe("the Flows view", () => {
  it("holds the Flow's Nodes over Navigator and Recent Flows, and New Flow over the last with none open", async () => {
    const { $, sections, nodes, open, button, newFlow, view } = setup();
    expect($(".sidebar-title").textContent).toBe("Flows");
    expect(sections()).toEqual(["Nodes", "Navigator", "Recent Flows"]);
    expect(nodes()).toEqual(["Prompt A", "Prompt B"]);
    expect(button("New Flow").closest("[hidden]")).not.toBeNull();
    open.set(undefined);
    await vi.waitFor(() => expect(sections()).toEqual(["Recent Flows"]));
    expect(button("New Flow").querySelector<HTMLElement>("[data-entry-icon]")?.dataset.entryIcon).toBe("flow");
    button("New Flow").click();
    expect(newFlow).toHaveBeenCalledOnce();
    // Opening a Flow never brings the view up, and closing the last never
    // takes it away.
    expect(view.app.pickedOnly).toBe(true);
  });

  it("says why there are no nodes in App mode and while a change waits, with the recent ones still there", () => {
    const { state, changed, reason, sections, nodes } = setup();
    expect(reason()).toBeUndefined();
    Object.assign(state, { graph: undefined, appMode: true });
    changed();
    expect([reason(), sections(), nodes()]).toEqual(["App mode hides the graph.", ["Recent Flows"], []]);
    state.appMode = false;
    changed();
    expect(reason()).toBe("Keep or discard the assistant’s changes to see the nodes.");
    state.graph = graphOf(text("c", 0, "Prompt C"));
    changed();
    expect([reason(), sections(), nodes()]).toEqual([undefined, ["Nodes", "Navigator", "Recent Flows"], ["Prompt C"]]);
  });

  it("reads nothing of the Flow while hidden, and what is on screen of it only for an open Navigator", () => {
    const { graphRead, listening, sidebar, sidebarState, button, open, nodes } = setup({ showing: false });
    expect([listening(), nodes()]).toEqual([[0, 0], []]);
    graphRead.mockClear();
    sidebar.set(sidebarState(FLOWS_VIEW_ID));
    expect([listening(), nodes()]).toEqual([
      [1, 1],
      ["Prompt A", "Prompt B"],
    ]);
    button("Navigator").click();
    expect(listening()).toEqual([1, 0]);
    button("Navigator").click();
    const next = fakeFlow("tools.flow.html", graphOf(text("d", 0, "Prompt D")));
    open.set(next.flow);
    expect([listening(), next.listening(), nodes()]).toEqual([[0, 0], [1, 1], ["Prompt D"]]);
    // The whole sidebar put away counts too.
    sidebar.set(sidebarState(FLOWS_VIEW_ID, true));
    expect(next.listening()).toEqual([0, 0]);
  });

  it("frames the part of the graph on screen, and moves the graph from a press beside it", () => {
    const { $, look, centerOn, changed, state } = setup();
    const map = $(".navigator");
    const frame = $(".navigator-frame");
    expect(frame.hidden).toBe(true);
    expect(map.querySelectorAll("rect")).toHaveLength(2);
    // Two cards, 600 by 100 with the first at the origin.
    look({ x: 0, y: 0, width: 300, height: 100 });
    expect(frame.hidden).toBe(false);
    map.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect;
    map.setPointerCapture = vi.fn();
    map.dispatchEvent(new MouseEvent("pointerdown", { clientX: 190, clientY: 50, bubbles: true }));
    expect(centerOn.mock.lastCall?.[0].x).toBeGreaterThan(300);
    expect(centerOn.mock.lastCall?.[0].y).toBeCloseTo(50);
    // With no card left there is nothing to frame.
    state.graph = graphOf();
    changed();
    expect(frame.hidden).toBe(true);
  });

  it("opens folded Nodes from the count of those with problems, on just them", () => {
    const { state, changed, $, button, nodes } = setup();
    const count = $(".node-list-problems");
    expect(count.hidden).toBe(true);
    button("Nodes").click();
    state.problems = new Map([["b", ["No file."]]]);
    changed();
    expect([count.hidden, count.closest(".section-header")?.contains(button("Nodes"))]).toEqual([false, true]);
    count.click();
    expect([settings.flowNodesOpen.get(), nodes()]).toEqual([true, ["Prompt B"]]);
    count.click();
    expect(nodes()).toEqual(["Prompt A", "Prompt B"]);
  });

  it("lists the recent Flows, the one on screen marked, and opens the one clicked", async () => {
    const { recentNames, $, open, openSpacePath } = setup();
    await vi.waitFor(() => expect(recentNames()).toEqual(["frames", "tools"]));
    const current = () => $(".recent-file[aria-current]")?.dataset.path;
    expect(current()).toBe("shots/frames.flow.html");
    open.set(undefined);
    expect(current()).toBeUndefined();
    $('.recent-file[data-path="tools.flow.html"]').click();
    expect(openSpacePath).toHaveBeenCalledWith("tools.flow.html", { place: undefined });
  });

  it("remembers the recent list's fold under a Flow apart from the one with none open", () => {
    settings.flowRecentUnderOpen.set(false);
    const { button, open, fetchRecent } = setup();
    expect(button("Recent Flows").getAttribute("aria-expanded")).toBe("false");
    // Folded, it costs the host no walk of the space.
    expect(fetchRecent).not.toHaveBeenCalled();
    open.set(undefined);
    expect(button("Recent Flows").getAttribute("aria-expanded")).toBe("true");
    expect(fetchRecent).toHaveBeenCalledOnce();
  });

  it("offers a first Flow in a space with none", async () => {
    const { $, sections, newFlow } = setup({ open: false, recent: [] });
    const empty = $(".sidebar-panel-empty");
    await vi.waitFor(() => expect(empty.hidden).toBe(false));
    expect([empty.firstElementChild?.textContent, sections()]).toEqual(["No Flows in this space yet.", []]);
    empty.querySelector("button")?.click();
    expect(newFlow).toHaveBeenCalledOnce();
  });
});
