// A Flow as a toolkit (docs/protocol.md, Flows → Actions): its buttons are
// its Button nodes, and a click runs the Button before anything else, then
// what its wires reach and what those need.
import { actionGraph } from "./flowCompile.ts";
import {
  definitionOf,
  FLOW_NODE_REGISTRY,
  type FlowNodeDefinitions,
  nodeCapabilities,
  nodesLeftOut,
} from "./flowNodes.ts";
import type { FlowGraph, FlowNodeInstance } from "./types.ts";

/** Keep the inferred `nodeType` even with a `buttonIcon`: a host that
 * doesn't know the chosen icon can still show what the click does. */
export interface FlowAction {
  nodeId: string;
  label: string;
  /** The node's own description, absent when it has none. */
  description?: string;
  nodeType: string;
  buttonIcon?: string;
  /** The node's own color; a category's color is the graph's to draw. */
  color?: string;
}

export function buttonLabel(node: FlowNodeInstance, definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY): string {
  return node.buttonLabel?.trim() || definitionOf(node.type, definitions)?.label || node.type;
}

// Whether a node changes or makes a file: a write through its path, or a
// generation saved into a folder.
function writes(node: FlowNodeInstance, definitions: FlowNodeDefinitions): boolean {
  const access = definitionOf(node.type, definitions)?.pathInput?.access;
  if (access === "write" || access === "generateImage" || access === "generateVideo") return true;
  return nodeCapabilities(node, undefined, definitions).some((capability) => capability.type === "writeDocument");
}

// The glyph says what a click does, by the most telling node it runs: an
// edit proposed in the document, then work elsewhere, then a file opened
// beside it, then an answer. A receipt shown after a write keeps the
// Button's own glyph, as the work is the point.
export function buttonGlyphType(
  graph: FlowGraph,
  nodeId: string,
  definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY,
): string {
  const part = actionGraph(graph, nodeId);
  const runs = (type: string) => part.nodes.some((node) => node.type === type);
  if (runs("replaceSelection")) return "replaceSelection";
  if (part.nodes.some((node) => writes(node, definitions))) return "button";
  if (runs("openToSide")) return "openToSide";
  if (runs("showResult")) return "showResult";
  return "button";
}

/** One button per Button node, top to bottom as the nodes sit in the graph,
 * then left to right. A repeated button label gets a number from its
 * second use on, so no two buttons read the same. A node a run leaves out
 * gives none: its click could run nothing. */
export function flowActions(graph: FlowGraph, definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY): FlowAction[] {
  const seen = new Map<string, number>();
  const leftOut = nodesLeftOut(graph);
  return graph.nodes
    .filter((node) => {
      const definition = definitionOf(node.type, definitions);
      return (definition?.action || definition?.type === "activeRow") && !leftOut.has(node.id);
    })
    .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
    .map((node) => {
      const row = node.type === "activeRow";
      const label = (row && node.label?.trim()) || buttonLabel(node, definitions);
      const count = (seen.get(label) ?? 0) + 1;
      seen.set(label, count);
      return {
        nodeId: node.id,
        label: count === 1 ? label : `${label} (${count})`,
        ...(node.description ? { description: node.description } : {}),
        nodeType: row ? node.type : buttonGlyphType(graph, node.id, definitions),
        ...(node.buttonIcon ? { buttonIcon: node.buttonIcon } : {}),
        ...(node.color ? { color: node.color } : {}),
      };
    });
}
