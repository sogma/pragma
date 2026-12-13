// A Flow as a toolkit (docs/protocol.md, Flows → Actions): its buttons are
// its Button nodes, and a click runs the Button before anything else, then
// what its wires reach and what those need.
import { actionGraph } from "./flowCompile.ts";
import { nodeLabel } from "./flowInputs.ts";
import {
  definitionOf,
  FLOW_NODE_REGISTRY,
  type FlowNodeDefinitions,
  nodeCapabilities,
  nodesLeftOut,
} from "./flowNodes.ts";
import type { FlowGraph, FlowNodeInstance } from "./types.ts";

/** `nodeType` and `color` are display hints of pragma's own, for the
 * button's glyph and fill; docs/protocol.md leaves drawing to each host, so
 * they stay out of the spec. `nodeType` names the type whose glyph says what
 * the click does. */
export interface FlowAction {
  nodeId: string;
  label: string;
  /** The node's comment, absent when it has none. */
  comment?: string;
  nodeType: string;
  /** The node's own color; a category's color is the canvas's to draw. */
  color?: string;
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
function glyphOf(part: FlowGraph, definitions: FlowNodeDefinitions): string {
  const runs = (type: string) => part.nodes.some((node) => node.type === type);
  if (runs("replaceSelection")) return "replaceSelection";
  if (part.nodes.some((node) => writes(node, definitions))) return "button";
  if (runs("openToSide")) return "openToSide";
  if (runs("showResult")) return "showResult";
  return "button";
}

/** One button per Button node, top to bottom as the nodes sit on the canvas,
 * then left to right. A label the canvas repeats gets a number from its
 * second use on, so no two buttons read the same. A node a run leaves out
 * gives none: its click could run nothing. */
export function flowActions(graph: FlowGraph, definitions: FlowNodeDefinitions = FLOW_NODE_REGISTRY): FlowAction[] {
  const seen = new Map<string, number>();
  const leftOut = nodesLeftOut(graph);
  return graph.nodes
    .filter((node) => definitionOf(node.type, definitions)?.action && !leftOut.has(node.id))
    .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
    .map((node) => {
      const label = nodeLabel(node, definitions);
      const count = (seen.get(label) ?? 0) + 1;
      seen.set(label, count);
      return {
        nodeId: node.id,
        label: count === 1 ? label : `${label} (${count})`,
        ...(node.comment ? { comment: node.comment } : {}),
        nodeType: glyphOf(actionGraph(graph, node.id), definitions),
        ...(node.color ? { color: node.color } : {}),
      };
    });
}
