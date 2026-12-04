// How a node comes to be on the canvas: a fresh one of a type.
import type { FlowNodeTypeDefinition } from "../../src/protocol/flowNodes.ts";
import type { FlowNodeInstance } from "../../src/protocol/types.ts";
import type { NodeConfig } from "./canvasDrop.ts";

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
