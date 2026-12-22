// Copy, Cut, Paste and Clone on the Flow canvas. A copy is the selected
// node, a For Each with its End, and the wires between them, as text holding
// the Flow format's own node and wire entries: pasted into a note or the thread
// it reads as the nodes, and a paste takes only text marked as such a copy.

import { readGraph } from "../../src/protocol/flowGraph.ts";
import { wireId } from "../../src/protocol/flowIds.ts";
import { FLOW_NODE_REGISTRY } from "../../src/protocol/flowNodes.ts";
import { FOR_EACH_END_TYPE, FOR_EACH_PAIR_KEY, FOR_EACH_TYPE } from "../../src/protocol/flowZones.ts";
import { resolveDeclaredPath } from "../../src/protocol/relativeReference.ts";
import { dirnameOf, type RootedPath } from "../../src/protocol/rootedPath.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";
import { paneFlowPosition } from "./canvasDrop.ts";
import { flowStoredPath } from "./flowPaths.ts";
import type { NodeSelection } from "./nodeSelection.ts";
import { pairOf } from "./zones.ts";

const MARK = "flow-nodes";
// How far a clone sits from its source, and a paste from a copy already on
// the spot it would take.
const STEP = 30;
// Every node setting holding a path has a key ending in `Path` or `Paths`,
// read from the Flow's folder (nodeClipboard.test.ts holds the registry to
// it). A paste into a Flow in another folder writes each one again, so it
// names the entry it named.
const PATH_KEY = /Paths?$/;

/** Nodes copied out of the Flow at `from`, with the wires between them. */
export interface NodeCopy {
  from?: string;
  nodes: FlowNodeInstance[];
  edges: FlowEdgeInstance[];
}

/** A copy of `nodeId` with its For Each or End. None for a type this version
 * doesn't have, whose stand-in leaves the node only as it was read. */
function copyOf(graph: FlowGraph, nodeId: string, from: string): NodeCopy | undefined {
  const ids = pairOf(graph, nodeId);
  const nodes = graph.nodes.filter((node) => ids.has(node.id));
  if (nodes.length === 0 || nodes.some((node) => !FLOW_NODE_REGISTRY[node.type])) return undefined;
  const edges = graph.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target));
  return { from, nodes, edges };
}

/** The clipboard's text for a copy of `nodeId`, out of the Flow at `flowPath`. */
export function copyText(graph: FlowGraph, nodeId: string, flowPath: string): string | undefined {
  const copy = copyOf(graph, nodeId, flowPath);
  return copy && JSON.stringify({ pragma: MARK, ...copy }, null, 2);
}

/** The copy `text` holds, read as a Flow file's graph is, keeping the nodes
 * of a type this version has and the wires between them. None when the text
 * isn't a copy or keeps no node. */
export function readCopy(text: string): NodeCopy | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object" || (value as { pragma?: unknown }).pragma !== MARK) return undefined;
  const from = (value as { from?: unknown }).from;
  const graph = readGraph(value);
  const nodes = graph.nodes.filter((node) => FLOW_NODE_REGISTRY[node.type]);
  if (nodes.length === 0) return undefined;
  const ids = new Set(nodes.map((node) => node.id));
  const edges = graph.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target));
  return { ...(typeof from === "string" ? { from } : {}), nodes, edges };
}

export interface Placement {
  // The Flow the copies join, whose nodes' spots they step past, and its path.
  graph: FlowGraph;
  flowPath: string;
  // Where the copies' top left corner goes.
  at: { x: number; y: number };
  newId(type: string): string;
}

/** `copy` as new nodes and wires: each node and wire renamed, an End naming
 * its new For Each, and each path written from the Flow they join. An End
 * copied without its For Each is left out: kept, it would name a For Each
 * of the Flow it joins. */
export function placeCopy(
  copy: NodeCopy,
  { graph, flowPath, at, newId }: Placement,
): { nodes: FlowNodeInstance[]; edges: FlowEdgeInstance[] } {
  const copies = copy.nodes
    .filter(
      (node) =>
        node.type !== FOR_EACH_END_TYPE ||
        copy.nodes.some((other) => other.type === FOR_EACH_TYPE && other.id === node.config[FOR_EACH_PAIR_KEY]),
    )
    .map((source) => ({ source, id: newId(source.type) }));
  const renamed = new Map(copies.map(({ source, id }) => [source.id, id]));
  const corner = topLeft(copies.map(({ source }) => source));
  const spot = (node: FlowNodeInstance, shift: number) => ({
    x: Math.round(at.x) + shift + node.position.x - corner.x,
    y: Math.round(at.y) + shift + node.position.y - corner.y,
  });
  const taken = new Set(graph.nodes.map(({ position }) => `${position.x},${position.y}`));
  const lands = (shift: number) =>
    copies.some(({ source }) => {
      const { x, y } = spot(source, shift);
      return taken.has(`${x},${y}`);
    });
  let shift = 0;
  while (lands(shift)) shift += STEP;
  const nodes = copies.map(({ source, id }): FlowNodeInstance => {
    // A copy keeps the source's type version even if the registry has moved on.
    const node = { ...structuredClone(source), id, position: spot(source, shift) };
    rewritePaths(node.config, copy.from ?? flowPath, flowPath);
    if (node.type === FOR_EACH_END_TYPE) {
      node.config[FOR_EACH_PAIR_KEY] = renamed.get(String(node.config[FOR_EACH_PAIR_KEY]));
    }
    return node;
  });
  const edges = copy.edges.flatMap((edge): FlowEdgeInstance[] => {
    const [source, target] = [renamed.get(edge.source), renamed.get(edge.target)];
    if (!source || !target) return [];
    const ends = { source, sourcePort: edge.sourcePort, target, targetPort: edge.targetPort };
    return [{ id: wireId(ends), ...ends }];
  });
  return { nodes, edges };
}

function topLeft(nodes: readonly FlowNodeInstance[]): { x: number; y: number } {
  return {
    x: Math.min(...nodes.map((node) => node.position.x)),
    y: Math.min(...nodes.map((node) => node.position.y)),
  };
}

function rewritePaths(config: Record<string, unknown>, from: string, to: string): void {
  if (dirnameOf(from) === dirnameOf(to)) return;
  const rewrite = (value: unknown) => (typeof value === "string" ? pathFrom(value, from, to) : value);
  for (const [key, value] of Object.entries(config)) {
    if (PATH_KEY.test(key)) config[key] = Array.isArray(value) ? value.map(rewrite) : rewrite(value);
  }
}

/** `stored`, a path the Flow at `from` keeps, as the Flow at `to` keeps the
 * same entry: as written while it names that entry from there too. A path
 * that names nothing stays as written. */
function pathFrom(stored: string, from: string, to: string): string {
  const named = (flowPath: string): RootedPath | undefined => {
    try {
      return resolveDeclaredPath(dirnameOf(flowPath), stored);
    } catch {
      return undefined;
    }
  };
  const entry = stored ? named(from) : undefined;
  if (!entry) return stored;
  const there = named(to);
  if (there?.root === entry.root && there.path === entry.path) return stored;
  return flowStoredPath(to, entry, stored.endsWith("/"));
}

export interface NodeClipboardDeps {
  pane: HTMLElement;
  transform(): readonly [number, number, number];
  graph(): FlowGraph;
  flowPath(): string;
  selection: Pick<NodeSelection, "id" | "select">;
  // Focus is on the canvas, not a field, and App mode is off: Copy goes
  // ahead in a locked Flow, which only Cut, Paste and Clone change.
  focused(): boolean;
  locked(): boolean;
  newId(type: string): string;
  add(nodes: FlowNodeInstance[], edges: FlowEdgeInstance[]): void;
  remove(nodeId: string): void;
}

/** Copy, Cut and Paste are the page's clipboard events, which the keys and
 * the Edit menu's rows both fire. Text selected on the canvas, as in a
 * result box, is copied as text. */
export function wireNodeClipboard(deps: NodeClipboardDeps): { clone(nodeId: string): void } {
  let pointer: { clientX: number; clientY: number } | undefined;
  deps.pane.addEventListener("pointermove", ({ clientX, clientY }) => {
    pointer = { clientX, clientY };
  });
  deps.pane.addEventListener("pointerleave", () => {
    pointer = undefined;
  });

  const selectsText = (): boolean => {
    const text = document.getSelection();
    return !!text && !text.isCollapsed && deps.pane.contains(text.anchorNode);
  };
  function copy(event: ClipboardEvent, cut: boolean): void {
    const nodeId = deps.selection.id;
    if (event.defaultPrevented || !event.clipboardData || !nodeId || !deps.focused() || selectsText()) return;
    if (cut && deps.locked()) return;
    const text = copyText(deps.graph(), nodeId, deps.flowPath());
    if (!text) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
    if (cut) deps.remove(nodeId);
  }
  // Under the pointer while it is over the canvas, else at the middle of the
  // canvas, as for a paste from the Edit menu.
  function pastePoint(): { x: number; y: number } {
    const rect = deps.pane.getBoundingClientRect();
    const middle = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
    return paneFlowPosition(deps.pane, deps.transform(), pointer ?? middle);
  }
  function place(copy: NodeCopy, at: { x: number; y: number }): boolean {
    if (deps.locked()) return false;
    const placed = placeCopy(copy, { graph: deps.graph(), flowPath: deps.flowPath(), at, newId: deps.newId });
    if (placed.nodes.length === 0) return false;
    deps.add(placed.nodes, placed.edges);
    deps.selection.select(placed.nodes[0]?.id ?? null);
    return true;
  }

  document.addEventListener("copy", (event) => copy(event, false));
  document.addEventListener("cut", (event) => copy(event, true));
  document.addEventListener("paste", (event) => {
    if (event.defaultPrevented || !deps.focused()) return;
    const pasted = readCopy(event.clipboardData?.getData("text/plain") ?? "");
    if (pasted && place(pasted, pastePoint())) event.preventDefault();
  });
  return {
    clone(nodeId) {
      const copy = copyOf(deps.graph(), nodeId, deps.flowPath());
      if (!copy) return;
      const corner = topLeft(copy.nodes);
      place(copy, { x: corner.x + STEP, y: corner.y + STEP });
    },
  };
}
