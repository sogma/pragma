// A change the copilot made to the Flow on screen, landing on its canvas:
// merged with what the writer changed since the copilot read the file
// (src/protocol/flowMerge.ts), applied as one Undo step, its nodes flashed
// and the status bar told.
import type { ProposedFileEdit } from "../../src/protocol/api.ts";
import { emptyGraph, readGraph } from "../../src/protocol/flowGraph.ts";
import { type FlowChange, type FlowMerge, type KeptEdit, mergeFlowChange } from "../../src/protocol/flowMerge.ts";
import type { FlowGraph } from "../../src/protocol/types.ts";
import type { ProposalOutcome } from "../editProposal.ts";
import { countText } from "../lib/dom.ts";
import { flash } from "../lib/flash.ts";
import type { FlowView } from "./xyflowAdapter.ts";

export interface FlowProposalsDeps {
  view: Pick<FlowView, "applyChange">;
  // The Flow shown, by space path.
  shown(): string | undefined;
  // Where its cards are drawn.
  root: HTMLElement;
  announce(text: string): void;
}

export interface FlowProposals {
  /** As a document pane's: undefined when the edit isn't for the Flow
   * shown. Only an applied change lands, since the server keeps Suggesting's
   * changes off an open Flow. */
  propose(edit: ProposedFileEdit, onSettled: (outcome: ProposalOutcome) => void, apply?: boolean): number | undefined;
}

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

  function graphsFor(edit: ProposedFileEdit): { base: FlowGraph; theirs: FlowGraph; undo?: Applied } | undefined {
    const undo = applies.find(
      (each) => each.path === edit.path && each.after === edit.before && each.before === edit.newContent,
    );
    if (undo) return { base: undo.left, theirs: undo.prior, undo };
    const [base, theirs] = [graphOf(edit.before), graphOf(edit.newContent)];
    return base && theirs ? { base, theirs } : undefined;
  }

  function flashCards(ids: ReadonlySet<string>): void {
    for (const card of deps.root.querySelectorAll<HTMLElement>(".flow-node")) {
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

  return {
    propose(edit, onSettled, apply) {
      if (!apply || edit.path !== deps.shown()) return undefined;
      const graphs = graphsFor(edit);
      if (!graphs) return undefined;
      const landed: { merge?: FlowMerge; prior?: FlowGraph } = {};
      const left = deps.view.applyChange((live) => {
        const merge = mergeFlowChange(graphs.base, graphs.theirs, live);
        Object.assign(landed, { merge, prior: structuredClone(live) });
        return merge.changes.length > 0 ? merge.graph : undefined;
      });
      // A locked Flow takes no change, and is never saved over either.
      const { merge, prior } = landed;
      if (!merge) return undefined;
      const { all, removed } = touchedNodes(merge.changes);
      const accepted = merge.changes.length > 0 ? Math.max(all.size, 1) : 0;
      const dropped = merge.kept.length;
      if (accepted + dropped === 0) return 0;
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
      deps.announce(told(merge, graphs.undo !== undefined, all.size));
      const note = graphs.undo ? undefined : noteFor(edit.path, merge);
      onSettled({ accepted, rejected: 0, dropped, replaced: false, ...(note ? { note } : {}) });
      return accepted + dropped;
    },
  };
}
