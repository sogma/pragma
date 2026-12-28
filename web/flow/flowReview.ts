// An assistant change drawn on the graph, for the user to take or leave
// whole: Original shows the live graph, Changes marks what the change adds,
// removes and changes over it, and Edited shows the graph Accept leaves. The
// graph takes no edit while the change waits, so what is drawn is what Accept
// lands.

import { nodeLabel } from "../../src/protocol/flowInputs.ts";
import { type FlowMerge, mergeFlowChange, type NodeValue } from "../../src/protocol/flowMerge.ts";
import { FLOW_NODE_REGISTRY } from "../../src/protocol/flowNodes.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";
import {
  inWords,
  type ProposalLine,
  type ProposalLines,
  type ProposalShowing,
  shortValue,
  wholeChangeControls,
} from "../editProposal.ts";
import { countText, el } from "../lib/dom.ts";
import type { FlowElements } from "./flowElements.ts";
import type { FlowView } from "./xyflowAdapter.ts";

type Tag = "added" | "removed" | "changed" | "kept";

const TAG_TEXT: Record<Tag, string> = { added: "Added", removed: "Removed", changed: "Changed", kept: "Yours kept" };

// What one node shows: its tags, the old value of each config key the
// change sets, the keys whose value stayed the user's, and whether the
// user kept anything no field shows.
interface NodeMarks {
  tags: Set<Tag>;
  was: Map<string, unknown>;
  kept: Set<string>;
  keptElsewhere: boolean;
}

interface Drawing {
  merge: FlowMerge;
  // The live graph with the change marked on it: what the change adds and
  // keeps, and what it removes, nodes and wires both.
  changes: FlowGraph;
  nodes: Map<string, NodeMarks>;
  wires: Map<string, "added" | "removed">;
  // The chat card's lines, in the graph's order.
  entries: ProposalLine[];
}

export interface FlowReviewDeps {
  view: Pick<FlowView, "review" | "reveal">;
  elements: Pick<FlowElements, "root" | "viewport" | "edgeGroup" | "appModePane">;
  // Accept or Reject, from the toolbar.
  decide(accept: boolean): void;
  // The status bar's line: how many nodes the view chosen has, in Changes as
  // Accept leaves the graph, and "" once nothing is drawn.
  reportReadout(text: string): void;
}

export interface FlowReview {
  /** Original, Changes and Edited, Accept and Reject, for the group's
   * toolbar: hidden while nothing is drawn. */
  readonly controls: HTMLElement;
  /** Draws the change from `base` to `theirs` over the live graph: gives the
   * merge and how many lines it makes, or none on a locked Flow.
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
  if ("field" in value) {
    if (value.field === "label") return "name";
    if (value.field === "buttonLabel") return "button label";
    if (value.field === "buttonIcon") return "button icon";
    return value.field;
  }
  const definition = FLOW_NODE_REGISTRY[node.type];
  const key = value.config;
  const port = key === "affixMode" ? definition?.affix?.portId : key;
  return (
    definition?.configFields.find((field) => field.key === key)?.label ??
    definition?.inputs.find((input) => input.id === port)?.label ??
    key
  );
}

// A setting as its card shows it: a dropdown's choice by its label, a blank
// one as the first.
function settingText(type: string, key: string, value: unknown): string {
  const field = FLOW_NODE_REGISTRY[type]?.configFields.find((each) => each.key === key);
  return field?.optionLabels?.[String(value || field.options?.[0])]?.label ?? shortValue(value);
}

// What a change does to one value, old to new.
function valueChange(before: FlowNodeInstance, after: FlowNodeInstance | undefined, value: NodeValue): string {
  if ("field" in value && value.field === "position") return "moved";
  const read = (node: FlowNodeInstance | undefined) =>
    "config" in value
      ? settingText(before.type, value.config, node?.config[value.config])
      : shortValue((node as unknown as Record<string, unknown> | undefined)?.[value.field]);
  return `${read(before)} → ${read(after)}`;
}

function drawingOf(merge: FlowMerge, live: FlowGraph): Drawing {
  const liveById = new Map(live.nodes.map((node) => [node.id, node]));
  const nodes = new Map<string, NodeMarks>();
  const values = new Map<string, NodeValue[]>();
  const marks = (id: string): NodeMarks => {
    const found = nodes.get(id) ?? {
      tags: new Set<Tag>(),
      was: new Map(),
      kept: new Set<string>(),
      keptElsewhere: false,
    };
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
        if ("config" in value && liveNode) node.was.set(value.config, liveNode.config[value.config]);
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
    if (kept.kind === "value") named(kept.node, kept.value);
    if (kept.kind === "value" && "config" in kept.value) node.kept.add(kept.value.config);
    else node.keptElsewhere = true;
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
  // user's value stayed, else what changed on it.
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
        target: node.id,
        name: named.length === 1 ? `${name} · ${valueName(node, named[0])}` : name,
        ...lineOf(before, marked),
      },
    ];
  });
  for (const kept of merge.kept)
    if (kept.kind === "gone") entries.push({ name: kept.node, kind: "kept", said: "removed by you" });
  if (merge.changes.some((change) => change.kind === "graph"))
    entries.push({ name: "The Flow", kind: "changed", said: "changed" });
  return { merge, changes, nodes, wires, entries };
}

/** The lines a change makes on the chat card, as a drawing would list them. */
export const linesOf = (merge: FlowMerge, live: FlowGraph): ProposalLine[] => drawingOf(merge, live).entries;

const REVIEW_CLASSES = ["added", "removed", "changed", "kept", "current"].map((tag) => `flow-review-${tag}`);
const FIELD_CLASSES = ["flow-review-field-changed", "flow-review-field-kept"];
const FIELD_CONTROL = "select, input[type='text'], textarea, .flow-picker, .cm-editor";

// A field's mark takes its tooltip on a child of the card laid over its
// control: the card's own children are inert while a change waits, and an
// inert element takes no hover.
type HoverLook = "removed" | "removed-words" | "warning";

function hoverOver(card: HTMLElement, field: HTMLElement, text: string, look: HoverLook): HTMLElement {
  const over = el("span", "flow-review-hover");
  Object.assign(over.dataset, { tooltip: text, tooltipLook: look, tooltipAlign: "start" });
  const control = field.querySelector<HTMLElement>(FIELD_CONTROL) ?? field;
  let [left, top] = [0, 0];
  let at: Element | null = control;
  while (at instanceof HTMLElement && at !== card) {
    left += at.offsetLeft;
    top += at.offsetTop;
    at = at.offsetParent;
  }
  if (at === card) {
    const size = { width: `${control.offsetWidth}px`, height: `${control.offsetHeight}px` };
    Object.assign(over.style, { left: `${left}px`, top: `${top}px`, ...size });
  }
  return over;
}

function unmark(card: HTMLElement): void {
  card.classList.remove(...REVIEW_CLASSES);
  for (const added of card.querySelectorAll(".flow-review-tags, .flow-review-hover")) added.remove();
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
  let showing: ProposalShowing = "changes";
  let current = 0;
  // Bumped on every redraw: a card or wire that carries the last one is
  // marked already.
  let stamp = 0;

  const controls = wholeChangeControls({
    show(picked) {
      showing = picked;
      redraw();
    },
    decide: deps.decide,
  });

  function markCard(card: HTMLElement): void {
    if (card.dataset.reviewStamp === String(stamp)) return;
    unmark(card);
    card.dataset.reviewStamp = String(stamp);
    // Selecting a card still works, since an inert child passes its press
    // to the card, but no field takes an edit.
    for (const child of card.children) if (child instanceof HTMLElement) child.inert = true;
    const id = card.dataset.nodeId ?? "";
    const marks = showing === "changes" ? drawing?.nodes.get(id) : undefined;
    if (drawing?.entries[current]?.target === id && showing === "changes") card.classList.add("flow-review-current");
    if (!marks) return;
    const field = (key: string) => card.querySelector<HTMLElement>(`[data-config-key="${CSS.escape(key)}"]`);
    for (const [key, old] of marks.was) {
      const shown = field(key);
      shown?.classList.add("flow-review-field-changed");
      // A line through words would read as the words taken away.
      const look = inWords(old) ? "removed-words" : "removed";
      if (shown) card.append(hoverOver(card, shown, settingText(card.dataset.nodeType ?? "", key, old), look));
    }
    // "Yours kept" moves from the card to the field that keeps it, unless
    // some kept edit has no field to show it.
    let keptOnCard = marks.keptElsewhere;
    for (const key of marks.kept) {
      const shown = field(key);
      shown?.classList.add("flow-review-field-kept");
      if (shown) card.append(hoverOver(card, shown, TAG_TEXT.kept, "warning"));
      else keptOnCard = true;
    }
    // Above the card, out of its layout: a line inside it would move its pins
    // from where the view measured them.
    const tags = el("div", "flow-review-tags");
    for (const tag of marks.tags) {
      card.classList.add(`flow-review-${tag}`);
      if (tag !== "kept" || keptOnCard) tags.append(el("span", `flow-review-tag ${tag}`, TAG_TEXT[tag]));
    }
    if (tags.childElementCount > 0) card.prepend(tags);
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

  // The view builds a card again on its own, and draws every wire again
  // on any change of layout: each comes back unmarked.
  const redrawn = new MutationObserver(markAll);

  function end(): void {
    redrawn.disconnect();
    if (drawing) deps.reportReadout("");
    drawing = undefined;
    told = undefined;
    controls.close();
    elements.appModePane.inert = false;
    deps.view.review();
    for (const card of elements.viewport.querySelectorAll<HTMLElement>(":scope > .flow-node")) unmark(card);
    for (const path of elements.edgeGroup.querySelectorAll<SVGElement>(".edge-path")) markWire(path);
  }

  function redraw(): void {
    const shown = drawing;
    if (!shown) return;
    const live = deps.view.review(
      (graph) => ({ original: graph, changes: shown.changes, edited: shown.merge.graph })[showing],
    );
    stamp++;
    markAll();
    controls.select(showing);
    const { graph } = shown.merge;
    deps.reportReadout(countText((showing === "original" ? (live ?? graph) : graph).nodes.length, "node"));
    const entry = shown.entries[current];
    if (entry?.target && showing === "changes") deps.view.reveal(entry.target);
    told?.({ lines: shown.entries, current: showing === "changes" ? current : -1 });
  }

  return {
    controls: controls.element,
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
      controls.open();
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
