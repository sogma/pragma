// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { ProposedFileEdit } from "../../../src/protocol/api.ts";
import { serializeFlowFile } from "../../../src/protocol/flowHtml.ts";
import type { FlowGraph, FlowNodeInstance } from "../../../src/protocol/types.ts";
import type { ProposalLines, ProposalOutcome } from "../../../web/editProposal.ts";
import { createFlowProposals } from "../../../web/flow/flowProposals.ts";
import type { SaveSource } from "../../../web/services/saveQueue.ts";

const PATH = "flows/a.flow.html";

function node(id: string, config: Record<string, unknown> = {}): FlowNodeInstance {
  return { id, type: "joinText", position: { x: 0, y: 0 }, config };
}

const text = (graph: FlowGraph) => serializeFlowFile({ version: "1.0", name: "A", graph });

function edit(base: FlowGraph, theirs: FlowGraph): ProposedFileEdit {
  return { path: PATH, before: text(base), newContent: text(theirs), revision: "r1" };
}

// The graph as the proposals see it: the live graph, taking what a change
// gives as the adapter does, a card for each node, and the graph a review
// shows in its place, held from edits until the review ends.
function setup(live: FlowGraph, { locked = false, shown = PATH } = {}) {
  const canvas = { graph: structuredClone(live), shown };
  let held: FlowGraph | undefined;
  const root = document.createElement("div");
  const viewport = document.createElement("div");
  const edgeGroup = document.createElementNS("http://www.w3.org/2000/svg", "g");
  root.append(viewport);
  const show = (graph: FlowGraph) => {
    canvas.graph = structuredClone(graph);
    viewport.replaceChildren(
      ...canvas.graph.nodes.map((each) => {
        const card = document.createElement("div");
        card.className = "flow-node";
        card.dataset.nodeId = each.id;
        return card;
      }),
    );
  };
  show(live);
  const announce = vi.fn<(text: string) => void>();
  const saves: (SaveSource | undefined)[] = [];
  const proposals = createFlowProposals({
    view: {
      applyChange(change, source) {
        const target = locked || held ? undefined : change(canvas.graph);
        if (!target) return undefined;
        show(target);
        saves.push(source);
        return canvas.graph;
      },
      review(change) {
        if (locked) return undefined;
        const was = held ?? structuredClone(canvas.graph);
        const drawn = change?.(was);
        if (!drawn && !held) return was;
        held = drawn && was;
        show(drawn ?? was);
        return was;
      },
      reveal: vi.fn(),
    },
    shown: () => canvas.shown,
    elements: { root, viewport, edgeGroup, appModePane: document.createElement("div") },
    announce,
    reportReadout: vi.fn(),
  });
  const flashed = () => [...viewport.querySelectorAll<HTMLElement>(".flash")].map((card) => card.dataset.nodeId);
  const ids = () => canvas.graph.nodes.map((each) => each.id);
  const bar = () => proposals.controls;
  return { bar, canvas, proposals, announce, flashed, ids, saves, viewport };
}

function propose(proposals: ReturnType<typeof setup>["proposals"], change: ProposedFileEdit, apply = true) {
  const outcomes: ProposalOutcome[] = [];
  const shown = proposals.propose(change, (outcome) => outcomes.push(outcome), apply);
  return { shown, outcome: outcomes[0] };
}

describe("flowProposals", () => {
  const base: FlowGraph = { nodes: [node("a", { text_1: "" }), node("b")], edges: [] };
  const theirs: FlowGraph = { nodes: [node("a", { text_1: "hi" }), node("b"), node("c")], edges: [] };

  it("lands the change on the graph, flashes its nodes and tells the status bar", () => {
    const { canvas, proposals, announce, flashed } = setup(base);
    const { shown, outcome } = propose(proposals, edit(base, theirs));
    expect(shown).toBe(2);
    expect(canvas.graph.nodes.map((each) => [each.id, each.config.text_1])).toEqual([
      ["a", "hi"],
      ["b", undefined],
      ["c", undefined],
    ]);
    expect(flashed()).toEqual(["a", "c"]);
    expect(announce).toHaveBeenCalledWith("The assistant changed 2 nodes.");
    expect(outcome).toEqual({ accepted: 2, rejected: 0, dropped: 0, replaced: false });
  });

  it("saves the change as the assistant's, naming the model its turn ran on", () => {
    const { proposals, saves } = setup(base);
    propose(proposals, { ...edit(base, theirs), model: "anthropic/claude-x" });
    propose(proposals, edit(theirs, { ...theirs, nodes: theirs.nodes.slice(0, 2) }));
    expect(saves).toEqual([{ source: "assistant", sourceRef: "anthropic/claude-x" }, { source: "assistant" }]);
  });

  it("keeps the user's value, and tells the assistant which", () => {
    const live: FlowGraph = { nodes: [node("a", { text_1: "mine" }), node("b")], edges: [] };
    const { canvas, proposals, announce } = setup(live);
    const { shown, outcome } = propose(proposals, edit(base, theirs));
    expect(canvas.graph.nodes.map((each) => each.id)).toEqual(["a", "b", "c"]);
    expect(canvas.graph.nodes[0].config.text_1).toBe("mine");
    expect(shown).toBe(2);
    expect(announce).toHaveBeenCalledWith("The assistant changed 1 node and kept 1 edit of yours.");
    expect(outcome).toMatchObject({ accepted: 1, dropped: 1 });
    expect(outcome.note).toBe(
      `(The user had changed these in "${PATH}" since you read it, so theirs stayed: \`text_1\` on node \`a\`.)`,
    );
  });

  it("tells the assistant the fresh id a new node took", () => {
    const added: FlowGraph = { nodes: [...base.nodes, node("joinText-1")], edges: [] };
    const live: FlowGraph = { nodes: [...base.nodes, node("joinText-1", { text_1: "the user's" })], edges: [] };
    const { canvas, proposals } = setup(live);
    const { outcome } = propose(proposals, edit(base, added));
    expect(canvas.graph.nodes.map((each) => each.id)).toEqual(["a", "b", "joinText-1", "joinText-2"]);
    expect(outcome.note).toContain("`joinText-1` is `joinText-2`");
  });

  it("undoes an applied change exactly when the thread sends it back reversed", () => {
    const { canvas, proposals, announce } = setup(base);
    const change = edit(base, theirs);
    propose(proposals, change);
    const { shown, outcome } = propose(proposals, { ...change, before: change.newContent, newContent: change.before });
    expect(shown).toBe(2);
    expect(canvas.graph.nodes).toEqual(base.nodes);
    expect(announce).toHaveBeenLastCalledWith("Undid the assistant's change to 2 nodes.");
    expect(outcome.note).toBeUndefined();
  });

  it("says nothing changed when the graph already reads as the change", () => {
    const { proposals, announce } = setup(theirs);
    const { shown, outcome } = propose(proposals, edit(base, theirs));
    expect(shown).toBe(0);
    expect(outcome).toBeUndefined();
    expect(announce).not.toHaveBeenCalled();
  });

  it("leaves another Flow and a locked canvas to the caller", () => {
    for (const [options, apply] of [
      [{ shown: "flows/b.flow.html" }, false],
      [{ shown: "flows/b.flow.html" }, true],
      [{ locked: true }, false],
      [{ locked: true }, true],
    ] as const) {
      const { canvas, proposals, announce } = setup(base, options);
      expect(propose(proposals, edit(base, theirs), apply).shown).toBeUndefined();
      expect(canvas.graph.nodes).toEqual(base.nodes);
      expect(announce).not.toHaveBeenCalled();
    }
  });

  it("leaves text that isn't a Flow to the caller", () => {
    const { proposals } = setup(base);
    expect(propose(proposals, { ...edit(base, theirs), newContent: "# a note" }).shown).toBeUndefined();
  });
});

describe("flowProposals in Suggesting", () => {
  const base: FlowGraph = { nodes: [node("a", { text_1: "" }), node("b")], edges: [] };
  const theirs: FlowGraph = { nodes: [node("a", { text_1: "hi" }), node("b"), node("c")], edges: [] };

  it("draws the change until the user accepts it, landing it as one step", () => {
    const { bar, canvas, proposals, announce, flashed, ids } = setup(base);
    const outcomes: ProposalOutcome[] = [];
    expect(proposals.propose(edit(base, theirs), (outcome) => outcomes.push(outcome))).toBe(2);
    expect(ids()).toEqual(["a", "b", "c"]);
    expect(bar().hidden).toBe(false);
    expect(outcomes).toEqual([]);

    expect(proposals.decideProposal(PATH, true)).toBe(true);
    expect(bar().hidden).toBe(true);
    expect(canvas.graph.nodes.map((each) => [each.id, each.config.text_1])).toEqual([
      ["a", "hi"],
      ["b", undefined],
      ["c", undefined],
    ]);
    expect(flashed()).toEqual(["a", "c"]);
    expect(announce).toHaveBeenCalledWith("Accepted the assistant's change.");
    expect(outcomes).toEqual([{ accepted: 2, rejected: 0, dropped: 0, replaced: false }]);
    expect(proposals.decideProposal(PATH, true)).toBe(false);
  });

  it("leaves the graph as it was when the user rejects it", () => {
    const { bar, canvas, proposals, announce } = setup(base);
    const outcomes: ProposalOutcome[] = [];
    proposals.propose(edit(base, theirs), (outcome) => outcomes.push(outcome));
    expect(proposals.decideProposal("flows/b.flow.html", false)).toBe(false);
    expect(proposals.decideProposal(PATH, false)).toBe(true);
    expect(canvas.graph.nodes).toEqual(base.nodes);
    expect(bar().hidden).toBe(true);
    expect(announce).toHaveBeenCalledWith("Rejected the assistant's change.");
    expect(outcomes).toEqual([{ accepted: 0, rejected: 2, dropped: 0, replaced: false }]);
  });

  it("keeps the user's value on Accept, and tells the assistant which", () => {
    const live: FlowGraph = { nodes: [node("a", { text_1: "mine" }), node("b")], edges: [] };
    const { canvas, proposals } = setup(live);
    const outcomes: ProposalOutcome[] = [];
    expect(proposals.propose(edit(base, theirs), (outcome) => outcomes.push(outcome))).toBe(2);
    proposals.decideProposal(PATH, true);
    expect(canvas.graph.nodes.map((each) => [each.id, each.config.text_1])).toEqual([
      ["a", "mine"],
      ["b", undefined],
      ["c", undefined],
    ]);
    expect(outcomes[0]).toMatchObject({ accepted: 1, dropped: 1 });
    expect(outcomes[0].note).toContain("`text_1` on node `a`");
  });

  it("gives a waiting change's place to a newer one for its Flow", () => {
    const { canvas, proposals, ids } = setup(base);
    const outcomes: ProposalOutcome[] = [];
    proposals.propose(edit(base, theirs), (outcome) => outcomes.push(outcome));
    const second: FlowGraph = { nodes: [...base.nodes, node("d")], edges: [] };
    expect(proposals.propose(edit(base, second), (outcome) => outcomes.push(outcome))).toBe(1);
    expect(outcomes).toEqual([{ accepted: 0, rejected: 0, dropped: 0, replaced: true }]);
    expect(ids()).toEqual(["a", "b", "d"]);

    // An applied one lands on the live graph, not on the drawing.
    expect(proposals.propose(edit(base, theirs), (outcome) => outcomes.push(outcome), true)).toBe(2);
    expect(outcomes.at(-2)).toEqual({ accepted: 0, rejected: 0, dropped: 0, replaced: true });
    expect(canvas.graph.nodes.map((each) => each.id)).toEqual(["a", "b", "c"]);
    expect(proposals.decideProposal(PATH, true)).toBe(false);
  });

  it("draws a waiting change again when its Flow is shown again", () => {
    const { bar, canvas, proposals, ids } = setup(base);
    proposals.propose(edit(base, theirs), () => undefined);
    canvas.shown = "flows/b.flow.html";
    proposals.shownChanged();
    expect(ids()).toEqual(["a", "b"]);
    expect(bar().hidden).toBe(true);
    expect(proposals.decideProposal(PATH, true)).toBe(false);

    canvas.shown = PATH;
    proposals.shownChanged();
    expect(ids()).toEqual(["a", "b", "c"]);
    expect(bar().hidden).toBe(false);
    expect(proposals.decideProposal(PATH, false)).toBe(true);
  });

  it("follows its Flow to the other group's canvas", () => {
    const first = setup(base);
    const other = setup(base, { shown: "flows/b.flow.html" });
    first.proposals.propose(edit(base, theirs), () => undefined);
    first.canvas.shown = "flows/b.flow.html";
    first.proposals.shownChanged();
    other.canvas.shown = PATH;
    other.proposals.shownChanged();
    expect(other.ids()).toEqual(["a", "b", "c"]);
    expect(other.proposals.decideProposal(PATH, true)).toBe(true);
    first.canvas.shown = PATH;
    first.proposals.shownChanged();
    expect(first.ids()).toEqual(["a", "b"]);
    expect(first.bar().hidden).toBe(true);
  });

  it("tells the card a line per node, the one shown, and none once decided", () => {
    const { proposals } = setup(base);
    const heard = vi.fn<(lines: ProposalLines) => void>();
    proposals.propose(edit(base, theirs), () => undefined, false, heard);
    const lines = [
      { target: "a", name: "Join Text · text_1", kind: "changed", said: "blank → hi" },
      { target: "c", name: "Join Text", kind: "added", said: "added" },
    ];
    expect(heard).toHaveBeenLastCalledWith({ lines, current: 0 });

    expect(proposals.showLine(PATH, 1)).toBe(true);
    expect(heard.mock.lastCall?.[0].current).toBe(1);
    expect(proposals.showLine("flows/b.flow.html", 0)).toBe(false);

    proposals.decideProposal(PATH, true);
    expect(heard).toHaveBeenLastCalledWith({ lines, current: -1 });
  });

  it("tells the lines of an applied change, and shows one by its node", () => {
    const { proposals, flashed, viewport } = setup(base);
    const heard = vi.fn<(lines: ProposalLines) => void>();
    proposals.propose(edit(base, theirs), () => undefined, true, heard);
    expect(heard.mock.lastCall?.[0]).toEqual({
      lines: [
        { target: "a", name: "Join Text · text_1", kind: "changed", said: "blank → hi" },
        { target: "c", name: "Join Text", kind: "added", said: "added" },
      ],
      current: -1,
    });
    for (const card of viewport.querySelectorAll(".flash")) card.classList.remove("flash");
    expect(proposals.showLine(PATH, 1, "c")).toBe(true);
    expect(flashed()).toEqual(["c"]);
    expect(proposals.showLine(PATH, 0, "gone")).toBe(false);
    expect(proposals.showLine(PATH, 0)).toBe(false);
  });
});
