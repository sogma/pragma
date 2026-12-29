// A Flow's nodes as a list: a folder for each Button and each For Each, every
// folder in run order.
import { actionGraph } from "../../src/protocol/flowCompile.ts";
import { definitionOf } from "../../src/protocol/flowNodes.ts";
import { flowZones } from "../../src/protocol/flowZones.ts";
import type { FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";

export interface NodeRow {
  node: FlowNodeInstance;
  // The rows its folder holds, none for a node that has no folder.
  children: readonly NodeRow[];
}

/** The rows of `graph`. A Button holds the nodes that only its click runs: one
 * that several run, or none, sits below the Buttons, so no node is listed
 * twice. A For Each holds the nodes of its zone, its End last, wherever the
 * For Each itself sits. */
export function flowNodeTree(graph: FlowGraph): NodeRow[] {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const buttons = topToBottom([...nodes.values()].filter((node) => definitionOf(node.type)?.action));
  const holder = holders(graph, buttons);
  const feeders = feedersByRow(graph, nodes, holder);

  const held = new Map<string | undefined, FlowNodeInstance[]>();
  for (const node of nodes.values()) {
    const list = held.get(holder.get(node.id));
    if (list) list.push(node);
    else held.set(holder.get(node.id), [node]);
  }
  const ends = new Map([...flowZones(graph).values()].map((zone) => [zone.forEach, zone.end]));
  const rowsIn = (folder: string | undefined): NodeRow[] => {
    const last = folder === undefined ? undefined : ends.get(folder);
    const ordered = runOrder(held.get(folder) ?? [], feeders);
    const rows = [...ordered.filter((node) => node.id !== last), ...ordered.filter((node) => node.id === last)];
    return rows.map((node) => ({ node, children: rowsIn(node.id) }));
  };
  const isButton = new Set(buttons.map((node) => node.id));
  const top = rowsIn(undefined);
  const byId = new Map(top.map((row) => [row.node.id, row]));
  return [...buttons.flatMap((node) => byId.get(node.id) ?? []), ...top.filter((row) => !isButton.has(row.node.id))];
}

/** The folders that hold a node, the outermost first, or undefined for a
 * node the list doesn't have. */
export function foldersOf(rows: readonly NodeRow[], nodeId: string): string[] | undefined {
  for (const { node, children } of rows) {
    if (node.id === nodeId) return [];
    const inside = foldersOf(children, nodeId);
    if (inside) return [node.id, ...inside];
  }
  return undefined;
}

// As the graph shows them, so a tie goes the way the eye does.
function topToBottom(nodes: readonly FlowNodeInstance[]): FlowNodeInstance[] {
  return [...nodes].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
}

// Each held node's folder.
function holders(graph: FlowGraph, buttons: readonly FlowNodeInstance[]): Map<string, string> {
  const isButton = new Set(buttons.map((node) => node.id));
  const holder = new Map<string, string>();
  const shared = new Set<string>();
  for (const button of buttons) {
    for (const { id } of actionGraph(graph, button.id).nodes) {
      if (isButton.has(id)) continue;
      if (holder.has(id)) shared.add(id);
      holder.set(id, button.id);
    }
  }
  for (const id of shared) holder.delete(id);

  // Two For Each that feed each other each hold the other, and a folder inside
  // itself would take its nodes out of the list.
  const hold = (id: string, forEach: string) => {
    if (isButton.has(id)) return;
    for (let at: string | undefined = forEach; at !== undefined; at = holder.get(at)) if (at === id) return;
    holder.set(id, forEach);
  };
  // The smallest zone comes last and has the final word: of two that hold a
  // node, it is the inner one.
  const zones = [...flowZones(graph).values()].sort((a, b) => b.members.size - a.members.size);
  for (const zone of zones) for (const id of zone.members) hold(id, zone.forEach);
  for (const zone of zones) if (zone.end !== undefined) hold(zone.end, zone.forEach);
  return holder;
}

// What feeds each row among the rows beside it. A wire between two folders
// counts for the two rows of one list that its ends are in.
function feedersByRow(
  graph: FlowGraph,
  nodes: ReadonlyMap<string, FlowNodeInstance>,
  holder: ReadonlyMap<string, string>,
): Map<string, FlowNodeInstance[]> {
  const outward = (id: string) => {
    const path = [id];
    for (let at = holder.get(id); at !== undefined; at = holder.get(at)) path.push(at);
    return path;
  };
  const feeders = new Map<string, Set<string>>();
  for (const { source, target } of graph.edges) {
    if (!nodes.has(source) || !nodes.has(target)) continue;
    const from = outward(source);
    const to = outward(target);
    while (from.length > 0 && from.at(-1) === to.at(-1)) {
      from.pop();
      to.pop();
    }
    const [fed, feeder] = [to.at(-1), from.at(-1)];
    if (fed === undefined || feeder === undefined) continue;
    feeders.set(fed, (feeders.get(fed) ?? new Set()).add(feeder));
  }
  return new Map([...feeders].map(([id, ids]) => [id, topToBottom([...ids].flatMap((each) => nodes.get(each) ?? []))]));
}

// Every row after all that feeds it, and what feeds it right above it, so a
// chain reads in one piece. A loop, which a run refuses, still lists each of
// its nodes once.
function runOrder(
  rows: readonly FlowNodeInstance[],
  feeders: ReadonlyMap<string, readonly FlowNodeInstance[]>,
): FlowNodeInstance[] {
  const order: FlowNodeInstance[] = [];
  const seen = new Set<string>();
  const list = (node: FlowNodeInstance) => {
    if (seen.has(node.id)) return;
    seen.add(node.id);
    for (const feeder of feeders.get(node.id) ?? []) list(feeder);
    order.push(node);
  };
  const feeding = new Set(rows.flatMap((node) => (feeders.get(node.id) ?? []).map((feeder) => feeder.id)));
  const placed = topToBottom(rows);
  for (const node of placed) if (!feeding.has(node.id)) list(node);
  for (const node of placed) list(node);
  return order;
}
