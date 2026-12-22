import { type InternalNodeBase, nodeToRect } from "@xyflow/system";
import type { FlowNodeTypeDefinition } from "../../src/protocol/flowNodes.ts";
import type { FlowNodeInstance } from "../../src/protocol/types.ts";
import type { NodeConfig } from "./flowDrop.ts";

export const NODE_WIDTH = 240;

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

export function unmeasuredNode({ id, position }: FlowNodeInstance): InternalNodeBase {
  const userNode = { id, position, data: {} };
  return {
    ...userNode,
    measured: { width: NODE_WIDTH, height: 0 },
    internals: { positionAbsolute: { ...position }, z: 0, userNode, isParent: false },
  };
}

// Start beside the target and move down past occupied space. Measure the
// new card first, since a longer template can change which gaps fit it.
export function placeInputCard(card: InternalNodeBase, nodes: Iterable<InternalNodeBase>): void {
  const gap = 24;
  const width = card.measured.width || NODE_WIDTH;
  const height = card.measured.height || 160;
  const position = card.position;
  position.x -= Math.round(width) + 80;
  const others = [...nodes].filter((other) => other !== card).map((other) => nodeToRect(other));
  for (const rect of others.sort((a, b) => a.y - b.y)) {
    if (rect.x >= position.x + width + gap || rect.x + (rect.width || NODE_WIDTH) + gap <= position.x) continue;
    const below = rect.y + (rect.height || 160) + gap;
    if (position.y < below && position.y + height + gap > rect.y) position.y = Math.ceil(below);
  }
  card.internals.positionAbsolute = { ...position };
}
