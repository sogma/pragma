// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { ProposedFileEdit } from "../../../src/protocol/api.ts";
import { serializeFlowFile } from "../../../src/protocol/flowHtml.ts";
import type { FlowGraph, FlowNodeInstance } from "../../../src/protocol/types.ts";
import type { ProposalOutcome } from "../../../web/editProposal.ts";
import { createFlowProposals } from "../../../web/flow/flowProposals.ts";

const PATH = "flows/a.flow.html";

function node(id: string, config: Record<string, unknown> = {}): FlowNodeInstance {
  return { id, type: "joinText", position: { x: 0, y: 0 }, config };
}

const text = (graph: FlowGraph) => serializeFlowFile({ version: "1.0", name: "A", graph });

function edit(base: FlowGraph, theirs: FlowGraph): ProposedFileEdit {
  return { path: PATH, before: text(base), newContent: text(theirs), revision: "r1" };
}

// The canvas as the proposals see it: the live graph, taking what a change
// gives as the adapter does, and a card for each node.
function setup(live: FlowGraph, { locked = false, shown = PATH } = {}) {
  const canvas = { graph: structuredClone(live) };
  const root = document.createElement("div");
  const cards = () => {
    root.replaceChildren(
      ...canvas.graph.nodes.map((each) => {
        const card = document.createElement("div");
        card.className = "flow-node";
        card.dataset.nodeId = each.id;
        return card;
      }),
    );
  };
  cards();
  const announce = vi.fn<(text: string) => void>();
  const proposals = createFlowProposals({
    view: {
      applyChange(change) {
        const target = locked ? undefined : change(canvas.graph);
        if (!target) return undefined;
        canvas.graph = structuredClone(target);
        cards();
        return canvas.graph;
      },
    },
    shown: () => shown,
    root,
    announce,
  });
  const flashed = () => [...root.querySelectorAll<HTMLElement>(".flash")].map((card) => card.dataset.nodeId);
  return { canvas, proposals, announce, flashed };
}

function propose(proposals: ReturnType<typeof setup>["proposals"], change: ProposedFileEdit, apply = true) {
  const outcomes: ProposalOutcome[] = [];
  const shown = proposals.propose(change, (outcome) => outcomes.push(outcome), apply);
  return { shown, outcome: outcomes[0] };
}

describe("flowProposals", () => {
  const base: FlowGraph = { nodes: [node("a", { text_1: "" }), node("b")], edges: [] };
  const theirs: FlowGraph = { nodes: [node("a", { text_1: "hi" }), node("b"), node("c")], edges: [] };

  it("lands the change on the canvas, flashes its nodes and tells the status bar", () => {
    const { canvas, proposals, announce, flashed } = setup(base);
    const { shown, outcome } = propose(proposals, edit(base, theirs));
    expect(shown).toBe(2);
    expect(canvas.graph.nodes.map((each) => [each.id, each.config.text_1])).toEqual([
      ["a", "hi"],
      ["b", undefined],
      ["c", undefined],
    ]);
    expect(flashed()).toEqual(["a", "c"]);
    expect(announce).toHaveBeenCalledWith("Copilot changed 2 nodes.");
    expect(outcome).toEqual({ accepted: 2, rejected: 0, dropped: 0, replaced: false });
  });

  it("keeps the writer's value, and tells the copilot which", () => {
    const live: FlowGraph = { nodes: [node("a", { text_1: "mine" }), node("b")], edges: [] };
    const { canvas, proposals, announce } = setup(live);
    const { shown, outcome } = propose(proposals, edit(base, theirs));
    expect(canvas.graph.nodes.map((each) => each.id)).toEqual(["a", "b", "c"]);
    expect(canvas.graph.nodes[0].config.text_1).toBe("mine");
    expect(shown).toBe(2);
    expect(announce).toHaveBeenCalledWith("Copilot changed 1 node and kept 1 edit of yours.");
    expect(outcome).toMatchObject({ accepted: 1, dropped: 1 });
    expect(outcome.note).toBe(
      `(The writer had changed these in "${PATH}" since you read it, so theirs stayed: \`text_1\` on node \`a\`.)`,
    );
  });

  it("tells the copilot the fresh id a new node took", () => {
    const added: FlowGraph = { nodes: [...base.nodes, node("joinText-1")], edges: [] };
    const live: FlowGraph = { nodes: [...base.nodes, node("joinText-1", { text_1: "the writer's" })], edges: [] };
    const { canvas, proposals } = setup(live);
    const { outcome } = propose(proposals, edit(base, added));
    expect(canvas.graph.nodes.map((each) => each.id)).toEqual(["a", "b", "joinText-1", "joinText-2"]);
    expect(outcome.note).toContain("`joinText-1` is `joinText-2`");
  });

  it("undoes an applied change exactly when the chat sends it back reversed", () => {
    const { canvas, proposals, announce } = setup(base);
    const change = edit(base, theirs);
    propose(proposals, change);
    const { shown, outcome } = propose(proposals, { ...change, before: change.newContent, newContent: change.before });
    expect(shown).toBe(2);
    expect(canvas.graph.nodes).toEqual(base.nodes);
    expect(announce).toHaveBeenLastCalledWith("Undid Copilot's change to 2 nodes.");
    expect(outcome.note).toBeUndefined();
  });

  it("says nothing changed when the canvas already reads as the change", () => {
    const { proposals, announce } = setup(theirs);
    const { shown, outcome } = propose(proposals, edit(base, theirs));
    expect(shown).toBe(0);
    expect(outcome).toBeUndefined();
    expect(announce).not.toHaveBeenCalled();
  });

  it("leaves Suggesting, another Flow and a locked canvas to the caller", () => {
    for (const [options, apply] of [
      [{}, false],
      [{ shown: "flows/b.flow.html" }, true],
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
