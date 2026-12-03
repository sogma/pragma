// How a node comes to be on the canvas: a fresh one of a type, and the id
// it gets.
import type { FlowNodeTypeDefinition } from "../../src/protocol/flowNodes.ts";
import type { FlowNodeInstance } from "../../src/protocol/types.ts";
import type { NodeConfig } from "./canvasDrop.ts";

// A new node's id is its type and a number a view counts up from 1. The
// count must start past every number a loaded id already ends in: an id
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

// A fresh node is stamped with its type's version, and its widgets'
// defaults fill what the seed leaves unset.
export function freshNode(
  definition: FlowNodeTypeDefinition,
  id: string,
  position: { x: number; y: number },
  seed?: NodeConfig,
): FlowNodeInstance {
  const config: NodeConfig = { ...seed };
  for (const widget of definition.inputWidgets ?? []) {
    if (widget.defaultValue !== undefined) config[widget.portId] ??= widget.defaultValue;
  }
  return { id, type: definition.type, typeVersion: definition.version, position, config };
}
