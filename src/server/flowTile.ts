import { text } from "node:stream/consumers";
import type { FlowTileGraph } from "../protocol/api.ts";
import { parseFlowFile } from "../protocol/flowFile.ts";
import { definitionOf } from "../protocol/flowNodes.ts";
import { contentFiles } from "./contentFiles.ts";

// A gallery can ask for dozens of tiles at once. Bound both the bytes
// parsed here and the number of shapes each preview adds to the page.
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_NODES = 256;
const MAX_EDGES = 512;
const MAX_UNITS = 1_000_000;

export async function readFlowTile(file: string, bytes: number): Promise<FlowTileGraph | undefined> {
  if (!bytes || bytes > MAX_BYTES) return undefined;
  const html = await text(contentFiles.stream(file, { start: 0, end: bytes - 1 }));
  const graph = parseFlowFile(html)?.graph;
  if (!graph?.nodes.length || graph.nodes.length > MAX_NODES || graph.edges.length > MAX_EDGES) return undefined;

  const indices = new Map<string, number>();
  const nodes: FlowTileGraph["nodes"] = [];
  for (const { id, position, size, type, color, collapsed, mode } of graph.nodes) {
    const { x, y } = position;
    if (indices.has(id) || Math.abs(x) > MAX_UNITS || Math.abs(y) > MAX_UNITS) return undefined;
    indices.set(id, nodes.length);
    const sized = size && size.width > 0 && size.width <= MAX_UNITS && size.height > 0 && size.height <= MAX_UNITS;
    nodes.push({
      x,
      y,
      ...(sized ? { width: size.width, height: size.height } : {}),
      type: color ? undefined : definitionOf(type)?.type,
      color,
      collapsed: collapsed || undefined,
      disabled: mode === "disabled" || undefined,
    });
  }

  const edges: FlowTileGraph["edges"] = [];
  for (const edge of graph.edges) {
    const source = indices.get(edge.source);
    const target = indices.get(edge.target);
    if (source !== undefined && target !== undefined) edges.push({ source, target });
  }
  return { nodes, edges };
}
