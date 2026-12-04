// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { parseFlowFile } from "../../../src/protocol/flowFile.ts";
import type { FlowMerge } from "../../../src/protocol/flowMerge.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "../../../src/protocol/types.ts";
import type { FlowFileResponse } from "../../../web/core/apiClient.ts";
import type { ProposalLines } from "../../../web/editProposal.ts";
import { createFlowElements } from "../../../web/flow/flowElements.ts";
import { createFlowReview, linesOf } from "../../../web/flow/flowReview.ts";
import { createFlowView } from "../../../web/flow/xyflowAdapter.ts";
import { emptyModelLists } from "../support/emptyModelLists.ts";

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchModelOptions: vi.fn(async () => []),
  fetchImageModelOptions: vi.fn(async () => []),
}));

// jsdom lays nothing out, so there is no resize to observe.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const join = (id: string, config: Record<string, unknown> = {}, x = 0): FlowNodeInstance => ({
  id,
  type: "joinText",
  position: { x, y: 0 },
  config,
});
const show = (id: string): FlowNodeInstance => ({ id, type: "showText", position: { x: 400, y: 0 }, config: {} });
const wire: FlowEdgeInstance = {
  id: "e1",
  source: "joinText-1",
  sourcePort: "text",
  target: "showText-2",
  targetPort: "text",
};

// What the copilot read, and the change it made from that: Separator set,
// the Show Text and its wire removed, a second Join Text added.
const base: FlowGraph = { nodes: [join("joinText-1", { separator: " " }), show("showText-2")], edges: [wire] };
const theirs: FlowGraph = { nodes: [join("joinText-1", { separator: " / " }), join("joinText-3", {}, 200)], edges: [] };

function flowFile(graph: FlowGraph): FlowFileResponse {
  return {
    kind: "flow",
    path: "flows/review.flow.html",
    revision: "rev-1",
    version: "1.0",
    graph: structuredClone(graph),
    capabilities: [],
    grantedCapabilities: [],
    runsUnattended: false,
  };
}

function setup(live: FlowGraph = base) {
  const elements = createFlowElements();
  document.body.append(elements.root);
  const scheduleSave = vi.fn();
  const view = createFlowView(elements, {
    scheduleSave,
    saveNow: vi.fn(async () => true),
    contextMenu: { open: vi.fn() },
    modelLists: emptyModelLists(),
    onRendered: vi.fn(),
    onAppModeChange: vi.fn(),
    onSelectedNodeChange: vi.fn(),
    onViewportChange: vi.fn(),
    problems: { onGraphChange: vi.fn(), fileMissing: vi.fn() },
    onRunsChange: vi.fn(),
    showRuns: vi.fn(),
    spent: vi.fn(),
    documentWritten: vi.fn(),
  } as unknown as Parameters<typeof createFlowView>[1]);
  onTestFinished(() => {
    view.clear();
    elements.root.remove();
  });
  view.render(flowFile(live));
  const decide = vi.fn<(accept: boolean) => void>();
  const review = createFlowReview({ view, elements, decide });
  const card = (id: string) => elements.viewport.querySelector<HTMLElement>(`.flow-node[data-node-id="${id}"]`);
  const cards = () =>
    [...elements.viewport.querySelectorAll<HTMLElement>(":scope > .flow-node")]
      .map((each) => each.dataset.nodeId)
      .sort();
  // A press on a card selects it, and the canvas takes the keyboard: the
  // right button, since a left press starts a drag, which jsdom can't.
  const select = (id: string) => {
    for (const type of ["pointerdown", "mousedown"])
      card(id)?.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 2 }));
    elements.pane.focus();
  };
  const tags = (id: string) =>
    [...(card(id)?.querySelectorAll(".flow-review-tags > *") ?? [])].map((tag) => tag.textContent);
  const wires = () =>
    [...elements.edgeGroup.querySelectorAll<SVGElement>(".edge-path")].map((path) => [
      path.dataset.edgeId,
      [...path.classList].filter((name) => name.startsWith("flow-review")),
    ]);
  const bar = () => elements.root.querySelector<HTMLElement>(".flow-review");
  const button = (name: string) =>
    [...(bar()?.querySelectorAll<HTMLElement>("button") ?? [])].find(
      (each) => each.textContent === name || each.getAttribute("aria-label") === name,
    );
  const text = (selector: string) => bar()?.querySelector(selector)?.textContent;
  return { bar, button, card, cards, decide, elements, review, scheduleSave, select, tags, text, view, wires };
}

describe("flowReview", () => {
  it("marks the change over the live graph, and saves nothing while it waits", () => {
    const { bar, card, cards, review, scheduleSave, select, tags, text, view, wires } = setup();
    const drawn = review.draw(base, theirs);
    expect(drawn?.count).toBe(3);
    expect(cards()).toEqual(["joinText-1", "joinText-3", "showText-2"]);
    expect(tags("joinText-1")).toEqual(["Changed", 'separator was " "']);
    expect(tags("joinText-3")).toEqual(["Added"]);
    expect(tags("showText-2")).toEqual(["Removed"]);
    expect(card("joinText-1")?.querySelector(".flow-review-field-changed")?.getAttribute("data-config-key")).toBe(
      "separator",
    );
    expect(wires()).toEqual([["e1", ["flow-review-removed"]]]);
    expect(bar()?.hidden).toBe(false);
    expect(text(".edit-proposal-summary")).toBe("3 changes from Copilot");
    expect(text(".flow-review-position")).toBe("1 of 3");
    expect(text(".flow-review-entry")).toBe("Join Text · separator");
    expect(card("joinText-1")?.classList.contains("flow-review-current")).toBe(true);
    // The fields take no edit, and neither do the canvas's keys and menus.
    const fields = card("joinText-1")?.querySelectorAll<HTMLElement>(":scope > :not(.flow-review-tags)") ?? [];
    expect([...fields].every((child) => child.inert)).toBe(true);
    select("joinText-1");
    expect(view.canEdit("remove")).toBe(false);
    expect(scheduleSave).not.toHaveBeenCalled();
  });

  it("shows the graph Accept leaves under Result, unmarked", () => {
    const { button, cards, review, tags, wires } = setup();
    review.draw(base, theirs);
    button("Result")?.click();
    expect(cards()).toEqual(["joinText-1", "joinText-3"]);
    expect(tags("joinText-1")).toEqual([]);
    expect(wires()).toEqual([]);
  });

  it("steps through the changes in the graph's order, back in Changes", () => {
    const { button, card, review, text } = setup();
    review.draw(base, theirs);
    button("Result")?.click();
    button("Next change")?.click();
    expect(text(".flow-review-position")).toBe("2 of 3");
    expect(text(".flow-review-entry")).toBe("Join Text");
    expect(card("joinText-3")?.classList.contains("flow-review-current")).toBe(true);
    expect(card("joinText-1")?.classList.contains("flow-review-current")).toBe(false);
    button("Previous change")?.click();
    button("Previous change")?.click();
    expect(text(".flow-review-position")).toBe("3 of 3");
    expect(text(".flow-review-entry")).toBe("Show Text");
  });

  // The drawing isn't the Flow: what the writer may still change beside the
  // canvas is saved with the graph Accept or Reject comes back to.
  it("saves a metadata edit with the live graph, and keeps App mode's fields out of reach", () => {
    const { elements, review, scheduleSave, view } = setup();
    review.draw(base, theirs);
    expect(elements.appModePane.inert).toBe(true);
    const metadata = [{ key: "description", values: ["Joins the prompts."] }];
    view.setMetadata(metadata);
    const saved = parseFlowFile(scheduleSave.mock.calls.at(-1)?.[1]);
    expect(saved?.metadata).toEqual(metadata);
    expect(saved?.graph.nodes.map((each) => [each.id, each.config.separator])).toEqual([
      ["joinText-1", " "],
      ["showText-2", undefined],
    ]);
    review.end();
    expect(elements.appModePane.inert).toBe(false);
  });

  it("tells a line per node and the one shown, which the card can step to", () => {
    const { button, review } = setup();
    const shown = vi.fn<(lines: ProposalLines) => void>();
    review.draw(base, theirs, shown);
    expect(shown).toHaveBeenLastCalledWith({
      lines: [
        { node: "joinText-1", name: "Join Text · separator", kind: "changed", said: '" " → " / "' },
        { node: "joinText-3", name: "Join Text", kind: "added", said: "added" },
        { node: "showText-2", name: "Show Text", kind: "removed", said: "removed" },
      ],
      current: 0,
    });
    button("Next change")?.click();
    expect(shown.mock.lastCall?.[0].current).toBe(1);
    button("Result")?.click();
    expect(shown.mock.lastCall?.[0].current).toBe(-1);
    expect(review.show(2)).toBe(true);
    expect(shown.mock.lastCall?.[0].current).toBe(2);
    expect(review.show(3)).toBe(false);
    review.end();
    expect(review.show(0)).toBe(false);
  });

  it("hands Accept and Reject to its caller", () => {
    const { button, decide, review } = setup();
    review.draw(base, theirs);
    button("Reject")?.click();
    button("Accept")?.click();
    expect(decide.mock.calls).toEqual([[false], [true]]);
  });

  it("brings the live graph back unmarked when it ends", () => {
    const { bar, card, cards, review, select, tags, view, wires } = setup();
    review.draw(base, theirs);
    review.end();
    expect(cards()).toEqual(["joinText-1", "showText-2"]);
    expect(tags("joinText-1")).toEqual([]);
    expect(card("joinText-1")?.classList.contains("flow-review-changed")).toBe(false);
    expect([...(card("joinText-1")?.children ?? [])].some((child) => (child as HTMLElement).inert)).toBe(false);
    expect(wires()).toEqual([["e1", []]]);
    expect(bar()?.hidden).toBe(true);
    select("joinText-1");
    expect(view.canEdit("remove")).toBe(true);
  });

  it("says above the bar which of the writer's values Accept keeps", () => {
    const live: FlowGraph = { ...base, nodes: [join("joinText-1", { separator: "Replace" }), show("showText-2")] };
    const { card, review, tags, text } = setup(live);
    const drawn = review.draw(base, theirs);
    expect(drawn?.merge.kept).toHaveLength(1);
    expect(tags("joinText-1")).toEqual(["Yours kept"]);
    expect(linesOf(drawn?.merge as FlowMerge, live)[0]).toEqual({
      node: "joinText-1",
      name: "Join Text · separator",
      kind: "kept",
      said: "yours kept",
    });
    expect(card("joinText-1")?.querySelector(".flow-review-field-kept")).not.toBeNull();
    expect(text(".flow-review-note")).toBe(
      "You set Join Text · separator to Replace after Copilot read the Flow. Accept keeps your Replace.",
    );
  });

  it("draws nothing for a change the canvas already reads as, nor on a locked Flow", () => {
    const { bar, review, select, view } = setup(theirs);
    expect(review.draw(base, theirs)?.count).toBe(0);
    expect(bar()?.hidden).toBe(true);
    select("joinText-1");
    expect(view.canEdit("remove")).toBe(true);

    const locked = flowFile(base);
    locked.locked = "newer-format";
    view.render(locked);
    expect(review.draw(base, theirs)).toBeUndefined();
    expect(bar()?.hidden).toBe(true);
  });

  it("marks a card the canvas builds again while the change shows", async () => {
    const { card, elements, review, tags } = setup();
    review.draw(base, theirs);
    const built = document.createElement("div");
    built.className = "flow-node";
    built.dataset.nodeId = "joinText-3";
    card("joinText-3")?.replaceWith(built);
    expect(tags("joinText-3")).toEqual([]);
    await Promise.resolve();
    expect(tags("joinText-3")).toEqual(["Added"]);
    review.end();
    elements.viewport.append(built.cloneNode());
    await Promise.resolve();
    expect(elements.viewport.querySelectorAll(".flow-review-tags")).toHaveLength(0);
  });
});
