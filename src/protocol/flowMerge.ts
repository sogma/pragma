// How a change made from one read of a Flow lands on the graph as it is
// now: a three-way merge of the graph read (`base`), the changed graph
// (`theirs`) and the live one (`live`).
//
// The live graph's later edit wins. A value both changed keeps the live one;
// a node the live graph touched since the read stays, though `theirs`
// removed it; one the live graph removed stays removed.
import { APPLET_NODE_TYPE, withoutFrame } from "./appletNode.ts";
import { canonicalize } from "./canonical.ts";
import { newNodeId, nextIdSuffix, wireId } from "./flowIds.ts";
import { FOR_EACH_END_TYPE, FOR_EACH_PAIR_KEY } from "./flowZones.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "./types.ts";

/** One value of a node the merge decides on its own: a config key, or one
 * of the node's own fields. */
export type NodeValue = { config: string } | { field: string };

/** What feeds an input: the one wire it may have, by its source end. */
export interface WireSource {
  node: string;
  port: string;
}

/** What the change did to the live graph. A wire is named by the input it
 * feeds, `from` the source it had and `to` the one it has. */
export type FlowChange =
  | { kind: "added"; node: string; proposedId?: string }
  | { kind: "removed"; node: string }
  | { kind: "changed"; node: string; values: NodeValue[] }
  | { kind: "wire"; node: string; port: string; from?: WireSource; to?: WireSource }
  | { kind: "graph"; field: string };

/** What the live graph kept over the change. `node`: a node the change
 * removed, touched since the read. `gone`: a node the change changes,
 * removed since the read. */
export type KeptEdit =
  | { kind: "value"; node: string; value: NodeValue; yours: unknown; theirs: unknown }
  | { kind: "node"; node: string }
  | { kind: "gone"; node: string }
  | { kind: "wire"; node: string; port: string; yours?: WireSource; theirs?: WireSource }
  | { kind: "graph"; field: string; yours: unknown; theirs: unknown };

export interface FlowMerge {
  graph: FlowGraph;
  changes: FlowChange[];
  kept: KeptEdit[];
}

const same = (left: unknown, right: unknown): boolean =>
  JSON.stringify(canonicalize(left)) === JSON.stringify(canonicalize(right));

type Decision = "keep" | "take" | "kept";

function decide(base: unknown, theirs: unknown, live: unknown): Decision {
  if (same(theirs, base) || same(live, theirs)) return "keep";
  return same(live, base) ? "take" : "kept";
}

// Where the graph is panned to and which mode it opens in are the user's: a
// change never moves the view or leaves App mode.
const VIEW_FIELDS = new Set(["nodes", "edges", "viewport", "appModeActive"]);
const FRAME_KEYS = new Set(["state", "outputs"]);

const inputKey = (node: string, port: string): string => JSON.stringify([node, port]);
const sourceOf = (edge: FlowEdgeInstance | undefined): WireSource | undefined =>
  edge && { node: edge.source, port: edge.sourcePort };

function inputs(edges: readonly FlowEdgeInstance[]): Map<string, FlowEdgeInstance> {
  return new Map(edges.map((edge) => [inputKey(edge.target, edge.targetPort), edge]));
}

// A node's wires, to tell whether one was wired or unwired since the read.
function wiresAt(edges: readonly FlowEdgeInstance[], id: string): string {
  return edges
    .filter((edge) => edge.source === id || edge.target === id)
    .map((edge) => JSON.stringify([edge.source, edge.sourcePort, edge.target, edge.targetPort]))
    .sort()
    .join("\n");
}

function keysOf(...records: Record<string, unknown>[]): string[] {
  return [...new Set(records.flatMap((record) => Object.keys(record)))];
}

// The changed node in place of the live one, keeping the live node's frame.
function replaced(theirs: FlowNodeInstance, live: FlowNodeInstance): FlowNodeInstance {
  const node = withoutFrame(theirs);
  if (node.type !== APPLET_NODE_TYPE || live.type !== APPLET_NODE_TYPE) return node;
  const { state, outputs } = live.config;
  return { ...node, config: { ...node.config, state, outputs } };
}

export function mergeFlowChange(base: FlowGraph, theirs: FlowGraph, live: FlowGraph): FlowMerge {
  const changes: FlowChange[] = [];
  const kept: KeptEdit[] = [];
  const byId = (graph: FlowGraph) => new Map(graph.nodes.map((node) => [node.id, node]));
  const [baseNodes, theirNodes, liveNodes] = [byId(base), byId(theirs), byId(live)];
  const differs = (other: FlowGraph, otherNode: FlowNodeInstance, baseNode: FlowNodeInstance) =>
    !same(withoutFrame(otherNode), withoutFrame(baseNode)) ||
    wiresAt(other.edges, baseNode.id) !== wiresAt(base.edges, baseNode.id);

  // A node `theirs` adds takes its own id unless the live graph has used it
  // since for another node; then it gets a fresh one, and its wires follow.
  // One the live graph added the same way is there already.
  const renamed = new Map<string, string>();
  const addedAlready = (node: FlowNodeInstance) => {
    const liveNode = liveNodes.get(node.id);
    return liveNode !== undefined && same(withoutFrame(liveNode), withoutFrame(node));
  };
  let suffix = nextIdSuffix([...base.nodes, ...theirs.nodes, ...live.nodes]);
  for (const node of theirs.nodes) {
    if (!baseNodes.has(node.id) && liveNodes.has(node.id) && !addedAlready(node)) {
      renamed.set(node.id, newNodeId(node.type, suffix++));
    }
  }
  const theirId = (id: string) => renamed.get(id) ?? id;
  const freshIds = new Set(renamed.values());
  // An End names its For Each in its config, so a renamed For Each takes its
  // End along as its wires go, or two Ends would name the live one.
  const paired = (node: FlowNodeInstance): FlowNodeInstance => {
    const pair = node.config[FOR_EACH_PAIR_KEY];
    if (node.type !== FOR_EACH_END_TYPE || typeof pair !== "string" || !renamed.has(pair)) return node;
    return { ...node, config: { ...node.config, [FOR_EACH_PAIR_KEY]: theirId(pair) } };
  };

  function mergeNode(baseNode: FlowNodeInstance, theirNode: FlowNodeInstance, liveNode: FlowNodeInstance) {
    // A node whose type changed on either side is one value: another type's
    // config means something else.
    if (baseNode.type !== theirNode.type || baseNode.type !== liveNode.type) {
      const decision = decide(withoutFrame(baseNode), withoutFrame(theirNode), withoutFrame(liveNode));
      if (decision === "take") changes.push({ kind: "changed", node: liveNode.id, values: [{ field: "type" }] });
      if (decision === "kept") {
        const value = { field: "type" };
        kept.push({ kind: "value", node: liveNode.id, value, yours: liveNode.type, theirs: theirNode.type });
      }
      return decision === "take" ? replaced(theirNode, liveNode) : liveNode;
    }
    const merged: Record<string, unknown> = { ...liveNode };
    const config: Record<string, unknown> = { ...liveNode.config };
    const values: NodeValue[] = [];
    const settle = (value: NodeValue, into: Record<string, unknown>, key: string, from: Record<string, unknown>[]) => {
      const [was, wants, has] = from.map((record) => record[key]);
      const decision = decide(was, wants, has);
      if (decision === "kept") kept.push({ kind: "value", node: liveNode.id, value, yours: has, theirs: wants });
      if (decision !== "take") return;
      if (wants === undefined) delete into[key];
      else into[key] = wants;
      values.push(value);
    };
    const records = [baseNode, theirNode, liveNode] as unknown as Record<string, unknown>[];
    for (const field of keysOf(...records)) {
      if (field !== "id" && field !== "config") settle({ field }, merged, field, records);
    }
    const configs = [baseNode.config, paired(theirNode).config, liveNode.config];
    for (const key of keysOf(...configs)) {
      if (liveNode.type !== APPLET_NODE_TYPE || !FRAME_KEYS.has(key)) settle({ config: key }, config, key, configs);
    }
    if (values.length === 0) return liveNode;
    changes.push({ kind: "changed", node: liveNode.id, values });
    return { ...merged, config } as unknown as FlowNodeInstance;
  }

  // Nodes: the live graph's in its order, then the ones `theirs` adds.
  const keptNodes = new Set<string>();
  const nodes: FlowNodeInstance[] = [];
  for (const liveNode of live.nodes) {
    const [baseNode, theirNode] = [baseNodes.get(liveNode.id), theirNodes.get(liveNode.id)];
    if (!baseNode) nodes.push(liveNode);
    else if (theirNode) nodes.push(mergeNode(baseNode, theirNode, liveNode));
    else if (differs(live, liveNode, baseNode)) {
      keptNodes.add(liveNode.id);
      kept.push({ kind: "node", node: liveNode.id });
      nodes.push(liveNode);
    } else changes.push({ kind: "removed", node: liveNode.id });
  }
  for (const baseNode of base.nodes) {
    const theirNode = theirNodes.get(baseNode.id);
    if (!liveNodes.has(baseNode.id) && theirNode && differs(theirs, theirNode, baseNode)) {
      kept.push({ kind: "gone", node: baseNode.id });
    }
  }
  for (const theirNode of theirs.nodes) {
    if (baseNodes.has(theirNode.id) || addedAlready(theirNode)) continue;
    const id = theirId(theirNode.id);
    nodes.push({ ...withoutFrame(paired(theirNode)), id });
    changes.push(
      id === theirNode.id ? { kind: "added", node: id } : { kind: "added", node: id, proposedId: theirNode.id },
    );
  }
  const present = new Set(nodes.map((node) => node.id));

  // Wires, by the input each feeds: an input takes at most one.
  const theirEdges = theirs.edges.map((edge) => ({
    ...edge,
    source: theirId(edge.source),
    target: theirId(edge.target),
  }));
  const [baseIn, theirIn, liveIn] = [inputs(base.edges), inputs(theirEdges), inputs(live.edges)];
  const edges = [...live.edges];
  const order = [...new Set([...liveIn.keys(), ...theirIn.keys(), ...baseIn.keys()])];
  for (const key of order) {
    const [was, wants, has] = [baseIn.get(key), theirIn.get(key), liveIn.get(key)];
    const decision = decide(sourceOf(was), sourceOf(wants), sourceOf(has));
    if (decision === "keep") continue;
    const [node, port] = JSON.parse(key) as [string, string];
    // A node kept over its removal keeps its wires too.
    if (!wants && (keptNodes.has(node) || (was && keptNodes.has(was.source)))) continue;
    // A wire goes with a node that's gone: one the change removed, or one
    // removed since the read, which its `gone` names.
    if (!present.has(node) || (wants && !present.has(wants.source))) continue;
    if (decision === "kept") {
      kept.push({ kind: "wire", node, port, yours: sourceOf(has), theirs: sourceOf(wants) });
      continue;
    }
    const at = has ? edges.indexOf(has) : -1;
    if (wants) {
      const ids = new Set(edges.filter((edge) => edge !== has).map((edge) => edge.id));
      const fresh = ids.has(wants.id) || freshIds.has(wants.source) || freshIds.has(wants.target);
      const edge = { ...wants, id: fresh ? wireId(wants) : wants.id };
      if (at >= 0) edges[at] = edge;
      else edges.push(edge);
    } else if (at >= 0) edges.splice(at, 1);
    changes.push({ kind: "wire", node, port, from: sourceOf(has), to: sourceOf(wants) });
  }

  const graph: FlowGraph = {
    ...live,
    nodes,
    edges: edges.filter((edge) => present.has(edge.source) && present.has(edge.target)),
  };
  const graphs = [base, theirs, live] as unknown as Record<string, unknown>[];
  for (const field of keysOf(...graphs).filter((key) => !VIEW_FIELDS.has(key))) {
    const [was, wants, has] = graphs.map((record) => record[field]);
    const decision = decide(was, wants, has);
    if (decision === "kept") kept.push({ kind: "graph", field, yours: has, theirs: wants });
    if (decision !== "take") continue;
    const record = graph as unknown as Record<string, unknown>;
    if (wants === undefined) delete record[field];
    else record[field] = wants;
    changes.push({ kind: "graph", field });
  }
  return { graph, changes, kept };
}
