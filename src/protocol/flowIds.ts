// The ids a Flow's nodes and wires get, wherever one is made: the canvas,
// or a merge that lands another graph's nodes on it.
import type { FlowEdgeInstance } from "./types.ts";

/** A new node's id: its type and a number. */
export function newNodeId(type: string, suffix: number): string {
  return `${type}-${suffix}`;
}

// The count must start past every number a loaded id already ends in: an id
// minted twice overwrites the first node in the canvas's maps, orphaning its
// card.
export function nextIdSuffix(nodes: readonly { id: string }[]): number {
  let next = 1;
  for (const { id } of nodes) {
    const match = /-(\d+)$/.exec(id);
    if (match) next = Math.max(next, Number(match[1]) + 1);
  }
  return next;
}

/** A wire's id names its two ends, so the same wire drawn again finds the
 * first by its id. */
export function wireId(ends: Omit<FlowEdgeInstance, "id">): string {
  return `e-${ends.source}-${ends.sourcePort}-${ends.target}-${ends.targetPort}`;
}
