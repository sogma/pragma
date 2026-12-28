// What a card shows of what its node's wires bring, with the node itself not
// run: a Generate's open Prompt section, and a Save Image's picture.
import { nodePorts } from "../../src/protocol/flowNodes.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";

const BROUGHT_TYPES = new Set(["prompt", "image", "video"]);

/** The wires that bring a node its prompt, pictures and clips. A wire into a
 * setting, such as the model or a file's name, is none of them. */
export function broughtWires(graph: FlowGraph, node: FlowNodeInstance): FlowEdgeInstance[] {
  const brought = new Set(nodePorts(node).inputs.flatMap(({ id, type }) => (BROUGHT_TYPES.has(type) ? [id] : [])));
  return graph.edges.filter((edge) => edge.target === node.id && brought.has(edge.targetPort));
}

/** Whether a wire goes into the pin its card shows nothing without: a
 * Generate's prompt, or the one picture a Save Image is given. */
export const isMainWire = ({ targetPort }: FlowEdgeInstance): boolean =>
  targetPort === "prompt" || targetPort === "image";
