// A change the copilot made to the Flow on screen, reaching its canvas:
// merged with what the writer changed since the copilot read the file
// (src/protocol/flowMerge.ts). Suggesting draws it until the writer takes or
// leaves it whole (flowReview.ts); an applied one lands as one Undo step,
// its nodes flashed and the status bar told.
import type { ProposedFileEdit } from "../../src/protocol/api.ts";
import { emptyGraph, readGraph } from "../../src/protocol/flowGraph.ts";
import { type FlowChange, type FlowMerge, type KeptEdit, mergeFlowChange } from "../../src/protocol/flowMerge.ts";
import type { FlowGraph } from "../../src/protocol/types.ts";
import type { ProposalLines, ProposalOutcome } from "../editProposal.ts";
import { countText } from "../lib/dom.ts";
import { flash } from "../lib/flash.ts";
import { copilotSave } from "../services/saveQueue.ts";
import type { FlowElements } from "./flowElements.ts";
import { createFlowReview, linesOf } from "./flowReview.ts";
import type { FlowView } from "./xyflowAdapter.ts";

export interface FlowProposalsDeps {
  view: Pick<FlowView, "applyChange" | "review" | "reveal">;
  // The Flow shown, by space path.
  shown(): string | undefined;
  // Where its cards and wires are drawn.
  elements: Pick<FlowElements, "root" | "viewport" | "edgeGroup" | "appModePane">;
  announce(text: string): void;
}

export interface FlowProposals {
  /** A drawn change's Changes and Result, Accept and Reject, for the
   * group's toolbar. */
  readonly controls: HTMLElement;
  /** As a document pane's: undefined when the edit isn't for the Flow
   * shown. Suggesting's change is drawn until it is decided, and a newer one
   * for the same Flow takes its place. `onLines` hears a line per node the
   * change touches, and which one the canvas shows. */
  propose(
    edit: ProposedFileEdit,
    onSettled: (outcome: ProposalOutcome) => void,
    apply?: boolean,
    onLines?: (lines: ProposalLines) => void,
  ): number | undefined;
  /** Accepts or rejects the change drawn on the Flow at `path`: false when
   * none is drawn there. */
  decideProposal(path: string, accept: boolean): boolean;
  /** The Flow shown changed: a change still waiting for it is drawn again. */
  shownChanged(): void;
  /** Shows a line of a change to the Flow at `path`: the drawn change's
   * line `index`, else its node on the canvas. False when that Flow isn't
   * shown, or the line has nothing there to show. */
  showLine(path: string, index: number, node?: string): boolean;
}

interface Graphs {
  base: FlowGraph;
  theirs: FlowGraph;
  undo?: Applied;
}

// A drawn change, kept by its Flow's path while the writer looks elsewhere.
interface Waiting extends Graphs {
  edit: ProposedFileEdit;
  onSettled: (outcome: ProposalOutcome) => void;
  onLines?: (lines: ProposalLines) => void;
  // The lines last drawn, which the card keeps once the change is decided.
  lines: ProposalLines["lines"];
  count: number;
}

// One for both groups' panes: a Flow's tab moves to the other group with its
// change still waiting, and a pane that kept its own would draw it again
// after it was decided there.
const waiting = new Map<string, Waiting>();

// What one apply did. The chat's Undo sends the edit back reversed, and its
// text can't say which nodes the merge renamed or kept, so the Undo reverses
// these graphs instead. Copies: a card writes its node's config in place.
interface Applied {
  path: string;
  before: string;
  after: string;
  prior: FlowGraph;
  left: FlowGraph;
}

const KEPT_APPLIES = 20;

// A Flow file's graph, read as the server reads the file it opens
// (src/protocol/flowFile.ts): blank text is an empty graph, and text that
// isn't a Flow, or whose block isn't JSON, is none.
function graphOf(html: string): FlowGraph | undefined {
  if (!html.trim()) return emptyGraph();
  const page = new DOMParser().parseFromString(html, "text/html");
  if (page.documentElement.getAttribute("data-format") !== "flow") return undefined;
  const block = page.querySelector('script[data-role="graph"]')?.textContent?.trim();
  try {
    return block ? readGraph(JSON.parse(block)) : emptyGraph();
  } catch {
    return undefined;
  }
}

// The nodes a change touched, as the writer sees them: a wire counts with
// a node added or removed at either end, else with the node it feeds.
function touchedNodes(changes: readonly FlowChange[]): { all: Set<string>; removed: Set<string> } {
  const all = new Set<string>();
  const removed = new Set<string>();
  const comesOrGoes = new Set<string>();
  for (const change of changes) {
    if (change.kind === "wire" || change.kind === "graph") continue;
    all.add(change.node);
    if (change.kind === "removed") removed.add(change.node);
    if (change.kind !== "changed") comesOrGoes.add(change.node);
  }
  for (const change of changes) {
    if (change.kind !== "wire") continue;
    const ends = [change.node, change.from?.node, change.to?.node];
    if (!ends.some((end) => end !== undefined && comesOrGoes.has(end))) all.add(change.node);
  }
  return { all, removed };
}

function keptText(kept: KeptEdit): string {
  if (kept.kind === "value") {
    const name = "config" in kept.value ? kept.value.config : kept.value.field;
    return `\`${name}\` on node \`${kept.node}\``;
  }
  if (kept.kind === "node") return `node \`${kept.node}\`, which they changed, so it wasn't removed`;
  if (kept.kind === "gone") return `node \`${kept.node}\`, which they removed`;
  if (kept.kind === "wire") return `the wire into \`${kept.port}\` on node \`${kept.node}\``;
  return `the Flow's \`${kept.field}\``;
}

// What the model is told: which values stayed the writer's, and the fresh
// ids its new nodes took, since its next edit names them.
function noteFor(path: string, { changes, kept }: FlowMerge): string | undefined {
  const renamed = changes.flatMap((change) =>
    change.kind === "added" && change.proposedId ? [`\`${change.proposedId}\` is \`${change.node}\``] : [],
  );
  const sentences = [
    kept.length > 0 &&
      `The writer had changed these in "${path}" since you read it, so theirs stayed: ${kept.map(keptText).join("; ")}.`,
    renamed.length > 0 && `Your new nodes whose ids the writer had used took fresh ones: ${renamed.join(", ")}.`,
  ].filter((sentence) => sentence !== false);
  return sentences.length > 0 ? `(${sentences.join(" ")})` : undefined;
}

export function createFlowProposals(deps: FlowProposalsDeps): FlowProposals {
  const applies: Applied[] = [];
  const review = createFlowReview({
    view: deps.view,
    elements: deps.elements,
    decide: (accept) => {
      const path = deps.shown();
      if (path !== undefined) decide(path, accept);
    },
  });

  function graphsFor(edit: ProposedFileEdit): Graphs | undefined {
    const undo = applies.find(
      (each) => each.path === edit.path && each.after === edit.before && each.before === edit.newContent,
    );
    if (undo) return { base: undo.left, theirs: undo.prior, undo };
    const [base, theirs] = [graphOf(edit.before), graphOf(edit.newContent)];
    return base && theirs ? { base, theirs } : undefined;
  }

  function flashCards(ids: ReadonlySet<string>): void {
    for (const card of deps.elements.viewport.querySelectorAll<HTMLElement>(".flow-node")) {
      if (ids.has(card.dataset.nodeId ?? "")) flash(card);
    }
  }

  function told({ changes, kept }: FlowMerge, undoing: boolean, count: number): string {
    const nodes = count > 0 ? countText(count, "node") : "the Flow";
    if (undoing) return `Undid Copilot's change to ${nodes}.`;
    const yours = kept.length > 0 ? ` and kept ${countText(kept.length, "edit")} of yours` : "";
    return changes.length > 0
      ? `Copilot changed ${nodes}${yours}.`
      : `Copilot kept ${countText(kept.length, "edit")} of yours.`;
  }

  // Lands the change as one Undo step: what it did, or none on a locked
  // Flow, which takes no change and is never saved over either.
  function land(edit: ProposedFileEdit, graphs: Graphs, onLines?: (lines: ProposalLines) => void) {
    const landed: { merge?: FlowMerge; prior?: FlowGraph } = {};
    const left = deps.view.applyChange((live) => {
      const merge = mergeFlowChange(graphs.base, graphs.theirs, live);
      Object.assign(landed, { merge, prior: structuredClone(live) });
      return merge.changes.length > 0 ? merge.graph : undefined;
    }, copilotSave(edit.model));
    const { merge, prior } = landed;
    if (!merge) return undefined;
    if (prior && !graphs.undo) onLines?.({ lines: linesOf(merge, prior), current: -1 });
    const { all, removed } = touchedNodes(merge.changes);
    if (left && prior) {
      const at = graphs.undo ? applies.indexOf(graphs.undo) : -1;
      if (at >= 0) applies.splice(at, 1);
      else
        applies.push({
          path: edit.path,
          before: edit.before,
          after: edit.newContent,
          prior,
          left: structuredClone(left),
        });
      if (applies.length > KEPT_APPLIES) applies.shift();
      flashCards(new Set([...all].filter((id) => !removed.has(id))));
    }
    const note = graphs.undo ? undefined : noteFor(edit.path, merge);
    const accepted = merge.changes.length > 0 ? Math.max(all.size, 1) : 0;
    const outcome: ProposalOutcome = { accepted, rejected: 0, dropped: merge.kept.length, replaced: false };
    return { merge, touched: all.size, outcome: note ? { ...outcome, note } : outcome };
  }

  // A change still drawn gives way to a newer one for its Flow.
  function replace(path: string): void {
    const was = waiting.get(path);
    if (!was) return;
    waiting.delete(path);
    review.end();
    was.onSettled({ accepted: 0, rejected: 0, dropped: 0, replaced: true });
  }

  function decide(path: string, accept: boolean): boolean {
    const was = waiting.get(path);
    if (!was || path !== deps.shown()) return false;
    waiting.delete(path);
    review.end();
    was.onLines?.({ lines: was.lines, current: -1 });
    if (!accept) {
      deps.announce("Rejected Copilot's change.");
      was.onSettled({ accepted: 0, rejected: was.count, dropped: 0, replaced: false });
      return true;
    }
    const landed = land(was.edit, was);
    deps.announce("Accepted Copilot's change.");
    was.onSettled(landed?.outcome ?? { accepted: 0, rejected: 0, dropped: 0, replaced: false });
    return true;
  }

  // Draws a waiting change, its lines kept as the canvas shows them.
  function draw(was: Waiting) {
    return review.draw(was.base, was.theirs, (lines) => {
      was.lines = lines.lines;
      was.onLines?.(lines);
    });
  }

  return {
    controls: review.controls,
    propose(edit, onSettled, apply, onLines) {
      if (edit.path !== deps.shown()) return undefined;
      const graphs = graphsFor(edit);
      if (!graphs) return undefined;
      replace(edit.path);
      if (!apply) {
        const was: Waiting = { ...graphs, edit, onSettled, onLines, lines: [], count: 0 };
        const drawn = draw(was);
        if (drawn && drawn.count > 0) waiting.set(edit.path, Object.assign(was, { count: drawn.count }));
        return drawn?.count;
      }
      const landed = land(edit, graphs, onLines);
      if (!landed) return undefined;
      const { merge, touched, outcome } = landed;
      const shown = outcome.accepted + outcome.dropped;
      if (shown === 0) return 0;
      deps.announce(told(merge, graphs.undo !== undefined, touched));
      onSettled(outcome);
      return shown;
    },
    decideProposal: decide,
    shownChanged() {
      review.end();
      const path = deps.shown();
      const was = path === undefined ? undefined : waiting.get(path);
      if (was) draw(was);
    },
    showLine(path, index, node) {
      if (path !== deps.shown()) return false;
      if (waiting.has(path)) return review.show(index);
      if (node === undefined || !deps.elements.viewport.querySelector(`[data-node-id="${CSS.escape(node)}"]`))
        return false;
      deps.view.reveal(node);
      flashCards(new Set([node]));
      return true;
    },
  };
}
