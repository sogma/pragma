import { metadataBlock } from "./tableHtml.ts";
import type { FlowFile, FlowGraph, FlowNodeInstance } from "./types.ts";

// Pure string-building, no Node/DOM APIs — same isomorphic reasoning as
// tableHtml.ts (see its header comment): both server (scaffolding a new
// file) and client (persisting a graph edit) call this exact function
// rather than each re-deriving their own serialization.

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// `</script>` inside embedded JSON (e.g. a prompt node's config text
// containing that literal substring) would otherwise terminate the script
// block early — the same escaping an applet's manifest block needs.
function escapeScriptContent(json: string): string {
  return json.replace(/<\/script/gi, "<\\/script");
}

// Steps per unit a file keeps: whole canvas units, and zoom to hundredths.
// A drag leaves fractions that would rewrite both numbers at every move.
const POINT = { x: 1, y: 1 };
const SIZE = { width: 1, height: 1 };
const VIEW = { x: 1, y: 1, zoom: 100 };

// The same object when nothing rounds, so an already rounded graph is left
// as it is; otherwise a copy, never an edit, so rounding a shallow copy of a
// graph leaves the original's objects alone.
function rounded<T extends object>(record: T, steps: Record<string, number>): T {
  const values = record as Record<string, unknown>;
  const changed: Record<string, number> = {};
  for (const [key, step] of Object.entries(steps)) {
    const value = values[key];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    const settled = Math.round(value * step) / step;
    if (settled !== value) changed[key] = settled;
  }
  return Object.keys(changed).length === 0 ? record : { ...record, ...changed };
}

export function roundedViewport<T extends { x: number; y: number; zoom: number }>(viewport: T): T {
  return rounded(viewport, VIEW);
}

/** Rounds a graph's positions, sizes and viewport, in place, to what a
 * Flow file keeps of them. */
export function roundFlowGeometry(graph: FlowGraph): void {
  for (const node of graph.nodes) {
    if (node.position) node.position = rounded(node.position, POINT);
    if (node.size) node.size = rounded(node.size, SIZE);
  }
  if (graph.viewport) graph.viewport = roundedViewport(graph.viewport);
}

const json = (value: unknown): string => JSON.stringify(value);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function fields(record: object, indent: string, write: (key: string, value: unknown) => string): string {
  return Object.entries(record)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${indent}${json(key)}: ${write(key, value)}`)
    .join(",\n");
}

function nodeText(node: FlowNodeInstance): string {
  const config = (value: Record<string, unknown>) => {
    const body = fields(value, "      ", (_key, setting) => json(setting));
    return body ? `{\n${body}\n    }` : "{}";
  };
  return `{\n${fields(node, "    ", (key, value) => (key === "config" && isRecord(value) ? config(value) : json(value)))}\n  }`;
}

// One node field, one config setting and one wire to a line, and any other
// value whole on its line: an edit changes only the lines it touched, so git
// shows and merges it line by line.
function graphText(graph: FlowGraph): string {
  const list = (items: string[]) => (items.length === 0 ? "[]" : `[\n  ${items.join(",\n  ")}\n]`);
  const body = fields(graph, "", (key, value) => {
    if (key === "nodes" && Array.isArray(value)) return list(value.map(nodeText));
    if (key === "edges" && Array.isArray(value)) return list(value.map(json));
    return json(value);
  });
  return `{\n${body}\n}`;
}

/** Serializes a flow's metadata and graph back to `.flow.html` text —
 * takes `Omit<FlowFile, "html">` since `html` is an *output* of
 * serializing, not an input a caller would have on hand. Node/edge order is
 * exactly the order of the `graph.nodes`/`graph.edges` arrays passed in —
 * byte-stable for unchanged content. */
export function serializeFlowFile(file: Omit<FlowFile, "html">): string {
  const graph = { ...file.graph, nodes: file.graph.nodes.map((node) => ({ ...node })) };
  roundFlowGeometry(graph);
  const graphJson = escapeScriptContent(graphText(graph));

  return `<!DOCTYPE html>
<html data-format="flow" data-format-version="${escapeHtml(file.version)}">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(file.name ?? "")}</title>
  <script type="application/json" data-role="graph">${graphJson}</script>
</head>
<body>

${metadataBlock(file.metadata)}

</body>
</html>
`;
}
