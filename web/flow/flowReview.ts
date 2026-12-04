// A copilot change drawn on the canvas, for the writer to take or leave
// whole: Changes marks what it adds, removes and changes over the live graph,
// Result shows the graph Accept leaves. The canvas takes no edit while the
// change waits, so what is drawn is what Accept lands.

import { nodeLabel } from "../../src/protocol/flowInputs.ts";
import { type FlowMerge, type KeptEdit, mergeFlowChange, type NodeValue } from "../../src/protocol/flowMerge.ts";
import { FLOW_NODE_REGISTRY } from "../../src/protocol/flowNodes.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";
import type { ProposalLine, ProposalLines } from "../editProposal.ts";
import { buildProposalAction, countText, el, iconButton } from "../lib/dom.ts";
import { createSegmented } from "../lib/segmented.ts";
import type { FlowElements } from "./flowElements.ts";
import type { FlowView } from "./xyflowAdapter.ts";

type Showing = "changes" | "result";
type Tag = "added" | "removed" | "changed" | "kept";

const TAG_TEXT: Record<Tag, string> = { added: "Added", removed: "Removed", changed: "Changed", kept: "Yours kept" };

// What one node shows: its tags, the name and old value of each config key
// the change sets, and the keys whose value stayed the writer's.
interface NodeMarks {
  tags: Set<Tag>;
  was: Map<string, { name: string; old: unknown }>;
  kept: Set<string>;
}

interface Drawing {
  merge: FlowMerge;
  // The live graph with the change marked on it: what the change adds and
  // keeps, and what it removes, nodes and wires both.
  changes: FlowGraph;
  nodes: Map<string, NodeMarks>;
  wires: Map<string, "added" | "removed">;
  // What ‹ and › step through, in the graph's order: the chat card's lines.
  entries: ProposalLine[];
  note?: string;
}

export interface FlowReviewDeps {
  view: Pick<FlowView, "review" | "reveal">;
  elements: Pick<FlowElements, "root" | "viewport" | "edgeGroup" | "appModePane">;
  // Accept or Reject, from the bar.
  decide(accept: boolean): void;
}

export interface FlowReview {
  /** Draws the change from `base` to `theirs` over the live graph: gives the
   * merge and how many changes the bar counts, or none on a locked Flow.
   * `shown` hears the lines and which one shows, on every redraw. */
  draw(
    base: FlowGraph,
    theirs: FlowGraph,
    shown?: (lines: ProposalLines) => void,
  ): { merge: FlowMerge; count: number } | undefined;
  /** Steps to line `index` in Changes: false with nothing drawn. */
  show(index: number): boolean;
  /** Takes the drawing and its bar off, and brings the live graph back. */
  end(): void;
}

const wireKey = (edge: FlowEdgeInstance): string =>
  JSON.stringify([edge.source, edge.sourcePort, edge.target, edge.targetPort]);

function valueName(node: FlowNodeInstance, value: NodeValue): string {
  if ("field" in value) return value.field === "label" ? "name" : value.field;
  const definition = FLOW_NODE_REGISTRY[node.type];
  const key = value.config;
  const port = key === "affixMode" ? definition?.affix?.portId : key;
  return (
    definition?.configFields.find((field) => field.key === key)?.label ??
    definition?.inputs.find((input) => input.id === port)?.label ??
    key
  );
}

// What a change does to one value, old to new.
function valueChange(before: FlowNodeInstance, after: FlowNodeInstance | undefined, value: NodeValue): string {
  if ("field" in value && value.field === "position") return "moved";
  const read = (node: FlowNodeInstance | undefined) =>
    "config" in value
      ? node?.config[value.config]
      : (node as unknown as Record<string, unknown> | undefined)?.[value.field];
  return `${shortValue(read(before))} → ${shortValue(read(after))}`;
}

// A value as the note quotes it: short, blank said in words, and in quotes
// when it starts or ends with a space, or a separator of " / " would lose
// the spaces that make it.
function shortValue(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  if (!text) return "blank";
  const short = text.length > 40 ? `${text.slice(0, 39)}…` : text;
  return text === text.trim() ? short : JSON.stringify(short);
}

// The note above the bar, naming what Accept keeps of the writer's.
function keptNote(kept: readonly KeptEdit[], byId: Map<string, FlowNodeInstance>): string | undefined {
  if (kept.length === 0) return undefined;
  if (kept.length > 1) {
    return `You changed ${countText(kept.length, "thing")} this change also changes after Copilot read the Flow. Accept keeps yours.`;
  }
  const [edit] = kept;
  const node = "node" in edit ? byId.get(edit.node) : undefined;
  const label = node ? nodeLabel(node) : "node" in edit ? edit.node : "";
  const after = "after Copilot read the Flow";
  switch (edit.kind) {
    case "value":
      return `You set ${label} · ${node ? valueName(node, edit.value) : ""} to ${shortValue(edit.yours)} ${after}. Accept keeps your ${shortValue(edit.yours)}.`;
    case "node":
      return `You changed ${label} ${after}, so Accept keeps it.`;
    case "gone":
      return `You removed ${label} ${after}, so its changes are left out.`;
    case "wire":
      return `You rewired ${label} ${after}. Accept keeps your wire.`;
    default:
      return `You changed the Flow's ${edit.field} ${after}. Accept keeps yours.`;
  }
}

function drawingOf(merge: FlowMerge, live: FlowGraph): Drawing {
  const liveById = new Map(live.nodes.map((node) => [node.id, node]));
  const nodes = new Map<string, NodeMarks>();
  const values = new Map<string, NodeValue[]>();
  const marks = (id: string): NodeMarks => {
    const found = nodes.get(id) ?? { tags: new Set<Tag>(), was: new Map(), kept: new Set<string>() };
    nodes.set(id, found);
    return found;
  };
  const named = (id: string, value: NodeValue) => values.set(id, [...(values.get(id) ?? []), value]);
  const changedValues = new Map<string, NodeValue[]>();
  // A wire counts with a node added or removed at either end, else with the
  // node it feeds.
  const comesOrGoes = new Set<string>();
  for (const change of merge.changes) {
    if (change.kind === "added" || change.kind === "removed") {
      marks(change.node).tags.add(change.kind);
      comesOrGoes.add(change.node);
    } else if (change.kind === "changed") {
      const node = marks(change.node);
      node.tags.add("changed");
      const liveNode = liveById.get(change.node);
      changedValues.set(change.node, change.values);
      for (const value of change.values) {
        named(change.node, value);
        if ("config" in value && liveNode) {
          node.was.set(value.config, { name: valueName(liveNode, value), old: liveNode.config[value.config] });
        }
      }
    }
  }
  for (const change of merge.changes) {
    if (change.kind !== "wire") continue;
    const ends = [change.node, change.from?.node, change.to?.node];
    if (!ends.some((end) => end !== undefined && comesOrGoes.has(end))) marks(change.node).tags.add("changed");
  }
  for (const kept of merge.kept) {
    if (kept.kind === "graph" || kept.kind === "gone") continue;
    const node = marks(kept.node);
    node.tags.add("kept");
    if (kept.kind === "value") {
      named(kept.node, kept.value);
      if ("config" in kept.value) node.kept.add(kept.value.config);
    }
  }

  const removed = live.nodes.filter((node) => nodes.get(node.id)?.tags.has("removed"));
  const liveWires = new Set(live.edges.map(wireKey));
  const mergedWires = new Set(merge.graph.edges.map(wireKey));
  const ids = new Set(merge.graph.edges.map((edge) => edge.id));
  const gone = live.edges
    .filter((edge) => !mergedWires.has(wireKey(edge)))
    .map((edge) => (ids.has(edge.id) ? { ...edge, id: `${edge.id}-removed` } : edge));
  const wires = new Map<string, "added" | "removed">();
  for (const edge of merge.graph.edges) if (!liveWires.has(wireKey(edge))) wires.set(edge.id, "added");
  for (const edge of gone) wires.set(edge.id, "removed");
  const changes = { ...merge.graph, nodes: [...merge.graph.nodes, ...removed], edges: [...merge.graph.edges, ...gone] };

  const mergedById = new Map(merge.graph.nodes.map((node) => [node.id, node]));
  // What each node's line says: how it came or went, else whether the
  // writer's value stayed, else what changed on it.
  const lineOf = (node: FlowNodeInstance, { tags }: NodeMarks): Pick<ProposalLine, "said" | "kind"> => {
    if (tags.has("added")) return { kind: "added", said: "added" };
    if (tags.has("removed")) return { kind: "removed", said: "removed" };
    if (tags.has("kept")) return { kind: "kept", said: tags.has("changed") ? "changed, yours kept" : "yours kept" };
    const changed = changedValues.get(node.id) ?? [];
    if (changed.length === 0) return { kind: "changed", said: "rewired" };
    const said =
      changed.length === 1
        ? valueChange(node, mergedById.get(node.id), changed[0])
        : countText(changed.length, "value");
    return { kind: "changed", said };
  };
  const entries: ProposalLine[] = changes.nodes.flatMap((node) => {
    const marked = nodes.get(node.id);
    if (!marked) return [];
    const named = values.get(node.id) ?? [];
    const name = nodeLabel(node);
    const before = liveById.get(node.id) ?? node;
    return [
      {
        node: node.id,
        name: named.length === 1 ? `${name} · ${valueName(node, named[0])}` : name,
        ...lineOf(before, marked),
      },
    ];
  });
  for (const kept of merge.kept)
    if (kept.kind === "gone") entries.push({ name: kept.node, kind: "kept", said: "removed by you" });
  if (merge.changes.some((change) => change.kind === "graph"))
    entries.push({ name: "The Flow", kind: "changed", said: "changed" });
  return { merge, changes, nodes, wires, entries, note: keptNote(merge.kept, liveById) };
}

/** The lines a change makes on the chat card, as a drawing would list them. */
export const linesOf = (merge: FlowMerge, live: FlowGraph): ProposalLine[] => drawingOf(merge, live).entries;

const REVIEW_CLASSES = ["added", "removed", "changed", "kept", "current"].map((tag) => `flow-review-${tag}`);
const FIELD_CLASSES = ["flow-review-field-changed", "flow-review-field-kept"];

function unmark(card: HTMLElement): void {
  card.classList.remove(...REVIEW_CLASSES);
  for (const added of card.querySelectorAll(".flow-review-tags")) added.remove();
  for (const field of card.querySelectorAll(FIELD_CLASSES.map((name) => `.${name}`).join(", "))) {
    field.classList.remove(...FIELD_CLASSES);
  }
  for (const child of card.children) if (child instanceof HTMLElement) child.inert = false;
  delete card.dataset.reviewStamp;
}

export function createFlowReview(deps: FlowReviewDeps): FlowReview {
  const { elements } = deps;
  let drawing: Drawing | undefined;
  let told: ((lines: ProposalLines) => void) | undefined;
  let showing: Showing = "changes";
  let current = 0;
  // Bumped on every redraw: a card or wire that carries the last one is
  // marked already.
  let stamp = 0;

  const root = el("div", "flow-review");
  root.setAttribute("role", "toolbar");
  root.setAttribute("aria-label", "Copilot's change");
  root.hidden = true;
  const note = el("div", "flow-review-note inline-warning");
  const bar = el("div", "flow-review-bar floating-toolbar");
  const summary = el("span", "edit-proposal-summary");
  const line = () => {
    const between = el("span", "floating-toolbar-line");
    between.setAttribute("aria-hidden", "true");
    return between;
  };
  const show = createSegmented<Showing>(
    "Show",
    [
      { value: "changes", label: "Changes", className: "edit-proposal-show-changes" },
      { value: "result", label: "Result", className: "edit-proposal-show-result" },
    ],
    (picked) => {
      showing = picked;
      redraw();
    },
  );
  const prev = iconButton("edit-proposal-step edit-proposal-prev", "Previous change");
  const next = iconButton("edit-proposal-step edit-proposal-next", "Next change");
  const entryName = el("span", "flow-review-entry");
  entryName.dataset.tooltipOverflow = "";
  const position = el("span", "caption flow-review-position");
  const reject = buildProposalAction("Reject", "decline", "reject");
  const accept = buildProposalAction("Accept", "apply", "accept");
  const step = (by: number) => {
    const count = drawing?.entries.length ?? 0;
    if (count === 0) return;
    current = (current + by + count) % count;
    showing = "changes";
    redraw();
  };
  prev.addEventListener("click", () => step(-1));
  next.addEventListener("click", () => step(1));
  reject.addEventListener("click", () => deps.decide(false));
  accept.addEventListener("click", () => deps.decide(true));
  bar.append(summary, line(), show.element, line(), prev, entryName, position, next, line(), reject, accept);
  root.append(note, bar);
  elements.root.append(root);

  function markCard(card: HTMLElement): void {
    if (card.dataset.reviewStamp === String(stamp)) return;
    unmark(card);
    card.dataset.reviewStamp = String(stamp);
    // Selecting a card still works, since an inert child passes its press
    // to the card, but no field takes an edit.
    for (const child of card.children) if (child instanceof HTMLElement) child.inert = true;
    const id = card.dataset.nodeId ?? "";
    const marks = showing === "changes" ? drawing?.nodes.get(id) : undefined;
    if (drawing?.entries[current]?.node === id && showing === "changes") card.classList.add("flow-review-current");
    if (!marks) return;
    // Above the card, out of its layout: a line inside it would move its pins
    // from where the canvas measured them.
    const tags = el("div", "flow-review-tags");
    for (const tag of marks.tags) {
      card.classList.add(`flow-review-${tag}`);
      tags.append(el("span", `flow-review-tag ${tag}`, TAG_TEXT[tag]));
    }
    const field = (key: string) => card.querySelector<HTMLElement>(`[data-config-key="${CSS.escape(key)}"]`);
    for (const [key, { name, old }] of marks.was) {
      field(key)?.classList.add("flow-review-field-changed");
      const was = el("span", "flow-review-was", `${name} was `);
      was.append(el("del", "", shortValue(old)));
      tags.append(was);
    }
    for (const key of marks.kept) field(key)?.classList.add("flow-review-field-kept");
    card.prepend(tags);
  }

  function markWire(path: SVGElement): void {
    const mark = showing === "changes" ? drawing?.wires.get(path.dataset.edgeId ?? "") : undefined;
    path.classList.toggle("flow-review-added", mark === "added");
    path.classList.toggle("flow-review-removed", mark === "removed");
  }

  function markAll(): void {
    if (!drawing) return;
    for (const card of elements.viewport.querySelectorAll<HTMLElement>(":scope > .flow-node")) markCard(card);
    for (const path of elements.edgeGroup.querySelectorAll<SVGElement>(".edge-path")) markWire(path);
  }

  // The canvas builds a card again on its own, and draws every wire again
  // on any change of layout: each comes back unmarked.
  const redrawn = new MutationObserver(markAll);

  function end(): void {
    redrawn.disconnect();
    drawing = undefined;
    told = undefined;
    root.hidden = true;
    elements.appModePane.inert = false;
    deps.view.review();
    for (const card of elements.viewport.querySelectorAll<HTMLElement>(":scope > .flow-node")) unmark(card);
    for (const path of elements.edgeGroup.querySelectorAll<SVGElement>(".edge-path")) markWire(path);
  }

  function redraw(): void {
    const shown = drawing;
    if (!shown) return;
    deps.view.review(() => (showing === "changes" ? shown.changes : shown.merge.graph));
    stamp++;
    markAll();
    const count = shown.entries.length;
    summary.textContent = `${countText(count, "change")} from Copilot`;
    show.select(showing);
    const entry = shown.entries[current];
    entryName.textContent = entry?.name ?? "";
    entryName.dataset.tooltip = entry?.name ?? "";
    position.textContent = count > 0 ? `${current + 1} of ${count}` : "";
    note.textContent = shown.note ?? "";
    note.hidden = !shown.note;
    if (entry?.node && showing === "changes") deps.view.reveal(entry.node);
    told?.({ lines: shown.entries, current: showing === "changes" ? current : -1 });
  }

  return {
    draw(base, theirs, shown) {
      const landed: { merge?: FlowMerge; drawing?: Drawing } = {};
      const live = deps.view.review((liveGraph) => {
        const merge = mergeFlowChange(base, theirs, liveGraph);
        landed.merge = merge;
        if (merge.changes.length + merge.kept.length === 0) return undefined;
        landed.drawing = drawingOf(merge, liveGraph);
        return landed.drawing.changes;
      });
      if (!live || !landed.merge) return undefined;
      drawing = landed.drawing;
      [showing, current] = ["changes", 0];
      if (!drawing) {
        end();
        return { merge: landed.merge, count: 0 };
      }
      told = shown;
      redrawn.observe(elements.viewport, { childList: true });
      redrawn.observe(elements.edgeGroup, { childList: true });
      // App mode's fields write the nodes the drawing stands in for.
      elements.appModePane.inert = true;
      root.hidden = false;
      redraw();
      return { merge: drawing.merge, count: drawing.entries.length };
    },
    show(index) {
      if (!drawing?.entries[index]) return false;
      [showing, current] = ["changes", index];
      redraw();
      return true;
    },
    end,
  };
}
