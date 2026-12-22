import type { SelectedRange } from "../protocol/api.ts";
import { parseFlowFile } from "../protocol/flowFile.ts";
import { FLOW_NODE_REGISTRY } from "../protocol/flowNodes.ts";
import { formatSelectedRange } from "../protocol/selectedRange.ts";
import { type FlowEdgeInstance, isFlowFile, isFountainFile, isMarkdownFile } from "../protocol/types.ts";

// A whole chapter can be selected. Name the range and let the model
// request the document if the selection matters to this turn.
const MAX_INLINE_SELECTION_CHARS = 2000;

// Match the editor’s line endings so a CRLF still counts as one break.
function fileLines(content: string): string[] {
  return content.split(/\r\n?|\n/);
}

/** One inclusive, 1-based line range of a file's text. */
export function sliceLines(content: string, startLine: number, endLine: number): string {
  return fileLines(content)
    .slice(startLine - 1, endLine)
    .join("\n");
}

/** The text a selected range covers and the whole lines it spans, or
 * undefined when the range doesn't fit the file. */
function sliceRange(content: string, range: SelectedRange): { text: string; lines: string[] } | undefined {
  const lines = fileLines(content).slice(range.startLine - 1, range.endLine);
  const last = lines.at(-1);
  if (last === undefined || lines.length !== range.endLine - range.startLine + 1) return undefined;
  if (range.startColumn > lines[0].length + 1 || range.endColumn > last.length + 1) return undefined;
  const spanned = lines.join("\n");
  return { text: spanned.slice(range.startColumn - 1, spanned.length - last.length + range.endColumn - 1), lines };
}

/** Quote the exact words when they fit. A model cannot reliably count
 * columns. The range may be stale after a save, and an incidental
 * highlight need not be the subject of the user's request. */
export function describeSelection(
  content: string,
  relativePath: string,
  range: SelectedRange,
  read = `read_current_document with startLine ${range.startLine} and endLine ${range.endLine}`,
): string | undefined {
  const selected = sliceRange(content, range);
  if (!selected || selected.text.trim() === "") return undefined;

  const { text, lines } = selected;
  const reference = `\`${relativePath}:${formatSelectedRange(range)}\``;
  const hedge = "This may or may not be what they're asking about.";
  if (text.length > MAX_INLINE_SELECTION_CHARS) {
    return `The user has ${reference} selected, too much to quote here. Call ${read} to read the lines it spans. ${hedge}`;
  }
  const parts = [`The user has ${reference} selected:\n\n\`\`\`\n${text}\n\`\`\``];
  const [line] = lines;
  if (lines.length === 1 && line !== text && line.length + text.length <= MAX_INLINE_SELECTION_CHARS) {
    parts.push(`It's part of line ${range.startLine}:\n\n\`\`\`\n${line}\n\`\`\``);
  }
  return [...parts, hedge].join("\n\n");
}

// Applet nodes share a spec section outside the node catalog.
function specSectionOf(type: string): string {
  return type === "applet" ? "applet-nodes" : type;
}

function describeWires(edges: readonly FlowEdgeInstance[], nodeId: string): string {
  const into = edges
    .filter((edge) => edge.target === nodeId)
    .map((edge) => `\`${edge.source}.${edge.sourcePort}\` → \`${edge.targetPort}\``);
  const out = edges
    .filter((edge) => edge.source === nodeId)
    .map((edge) => `\`${edge.sourcePort}\` → \`${edge.target}.${edge.targetPort}\``);
  if (into.length === 0 && out.length === 0) return "It has no wires.";
  return [
    into.length > 0 ? `Wired in: ${into.join(", ")}.` : "Nothing is wired in.",
    out.length > 0 ? `Wired out: ${out.join(", ")}.` : "Nothing is wired out.",
  ].join(" ");
}

/** Only describe a selected node that exists in the readable graph.
 * A save may have failed since the user selected it. */
export function describeSelectedNode(content: string, nodeId: string): string | undefined {
  const graph = parseFlowFile(content)?.graph;
  const node = graph?.nodes.find((each) => each.id === nodeId);
  if (!graph || !node) return undefined;

  const { position, size, color, buttonIcon, collapsed, appModeOrder, appModeSize, ...kept } = node;
  const definition = FLOW_NODE_REGISTRY[node.type];
  const named = definition
    ? `The user has selected the ${definition.label} node \`${node.id}\` in the graph` +
      (node.label ? `, labelled "${node.label}"` : "")
    : `The user has selected the node \`${node.id}\` in the graph, of type \`${node.type}\`, which this ` +
      "version of Pragma doesn't have";
  const quoted = JSON.stringify(kept);
  const parts = [
    quoted.length > MAX_INLINE_SELECTION_CHARS
      ? `${named}. It's too long to quote here: read it in the Flow's file with read_space_file when the ` +
        "answer needs it."
      : `${named}:\n\n\`\`\`json\n${quoted}\n\`\`\``,
    describeWires(graph.edges, node.id),
  ];
  if (definition) parts.push(`Its type's rules are in the spec section \`${specSectionOf(node.type)}\`.`);
  return [...parts, "This may or may not be what they're asking about."].join("\n\n");
}

export function describeSandboxSelection(
  content: string,
  path: string,
  selection?: SelectedRange,
  node?: string,
): string | undefined {
  if (selection && (isMarkdownFile(path) || isFountainFile(path)))
    return describeSelection(content, path, selection, "read_space_file");
  if (node && isFlowFile(path)) {
    // The node's label and wires can dwarf its quoted configuration.
    const description = describeSelectedNode(content, node);
    if (description && description.length > 2 * MAX_INLINE_SELECTION_CHARS) {
      const id = node.length <= MAX_INLINE_SELECTION_CHARS ? ` \`${node}\`` : "";
      return `The selected node${id} is too large to quote. Use read_space_file to inspect the Flow.`;
    }
    return description;
  }
}
