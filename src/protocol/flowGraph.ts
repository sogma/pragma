// A Flow's graph as its file's graph block holds it. Isomorphic, unlike the
// Flow file module: the editor reads the graphs of a change made to the Flow
// it shows, and must read them as the server read the file it opened.
import type { AppModeSize, FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "./types.ts";
import { normalizeHexColor } from "./types.ts";

export function emptyGraph(): FlowGraph {
  return { nodes: [], edges: [] };
}

function readPosition(value: unknown): { x: number; y: number } {
  if (!value || typeof value !== "object") return { x: 0, y: 0 };
  const candidate = value as Partial<{ x: unknown; y: unknown }>;
  return {
    x: typeof candidate.x === "number" ? candidate.x : 0,
    y: typeof candidate.y === "number" ? candidate.y : 0,
  };
}

function readSize(value: unknown): { width: number; height: number } | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = value as Partial<{ width: unknown; height: unknown }>;
  if (typeof candidate.width !== "number" || typeof candidate.height !== "number") return undefined;
  return { width: candidate.width, height: candidate.height };
}

function readColor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = normalizeHexColor(value);
  return normalized || undefined;
}

function readButtonIcon(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) ? value : undefined;
}

function readExposed(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const ids = value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
  return ids.length > 0 ? ids : undefined;
}

function readAppModeOrder(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isCellCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

// Whole, positive counts or no size at all — never rounded or clamped here.
// Fitting a size to the columns it has is each host's call, at display, so
// a stored size outlives a narrow pane.
function readAppModeSize(value: unknown): AppModeSize | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = value as Partial<{ columns: unknown; rows: unknown }>;
  if (!isCellCount(candidate.columns) || !isCellCount(candidate.rows)) return undefined;
  return { columns: candidate.columns, rows: candidate.rows };
}

// The order each record's fields are read in, and so written in. Without it a
// field a toggle removes and sets again moves to the record's end, and back at
// the first save after the Flow is opened again: a diff nobody made.
export const GRAPH_FIELDS: readonly (keyof FlowGraph)[] = [
  "nodes",
  "edges",
  "viewport",
  "runAppModeOrder",
  "runAppModeSize",
  "appModeActive",
];
export const EDGE_FIELDS: readonly (keyof FlowEdgeInstance)[] = ["id", "source", "sourcePort", "target", "targetPort"];
export const NODE_FIELDS: readonly (keyof FlowNodeInstance)[] = [
  "id",
  "type",
  "typeVersion",
  "position",
  "config",
  "size",
  "label",
  "description",
  "color",
  "buttonLabel",
  "buttonIcon",
  "collapsed",
  "settingsFolded",
  "unusedPinsHidden",
  "mode",
  "exposed",
  "appModeOrder",
  "appModeSize",
];

/** What a graph, a node or a wire holds beyond its `known` fields. A save
 * writes each back as it was found.
 *
 * Never `__proto__`: a merge assigns a field by its name, and that one would
 * set the record's prototype. */
export function unknownFields(record: object, known: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !known.includes(key) && key !== "__proto__"));
}

function readNodes(value: unknown): FlowNodeInstance[] {
  if (!Array.isArray(value)) return [];
  const nodes: FlowNodeInstance[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const candidate = entry as Partial<FlowNodeInstance>;
    if (typeof candidate.id !== "string" || !candidate.id) continue;
    if (typeof candidate.type !== "string" || !candidate.type) continue;
    const button = candidate.type === "button" ? candidate : undefined;
    nodes.push({
      id: candidate.id,
      type: candidate.type,
      typeVersion: typeof candidate.typeVersion === "string" ? candidate.typeVersion : undefined,
      position: readPosition(candidate.position),
      config:
        candidate.config && typeof candidate.config === "object" ? (candidate.config as Record<string, unknown>) : {},
      size: readSize(candidate.size),
      label: typeof candidate.label === "string" && candidate.label ? candidate.label : undefined,
      description:
        typeof candidate.description === "string" && candidate.description.trim() ? candidate.description : undefined,
      color: readColor(candidate.color),
      buttonLabel: typeof button?.buttonLabel === "string" ? button.buttonLabel.trim() || undefined : undefined,
      buttonIcon: readButtonIcon(button?.buttonIcon),
      collapsed: typeof candidate.collapsed === "boolean" ? candidate.collapsed : undefined,
      settingsFolded: candidate.settingsFolded === true ? true : undefined,
      unusedPinsHidden: candidate.unusedPinsHidden === true ? true : undefined,
      mode: candidate.mode === "disabled" ? "disabled" : undefined,
      exposed: readExposed(candidate.exposed),
      appModeOrder: readAppModeOrder(candidate.appModeOrder),
      appModeSize: readAppModeSize(candidate.appModeSize),
      ...unknownFields(candidate, NODE_FIELDS),
    });
  }
  return nodes;
}

function readEdges(value: unknown): FlowEdgeInstance[] {
  if (!Array.isArray(value)) return [];
  const edges: FlowEdgeInstance[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const candidate = entry as Partial<FlowEdgeInstance>;
    if (
      typeof candidate.id === "string" &&
      candidate.id &&
      typeof candidate.source === "string" &&
      candidate.source &&
      typeof candidate.sourcePort === "string" &&
      candidate.sourcePort &&
      typeof candidate.target === "string" &&
      candidate.target &&
      typeof candidate.targetPort === "string" &&
      candidate.targetPort
    ) {
      edges.push({
        id: candidate.id,
        source: candidate.source,
        sourcePort: candidate.sourcePort,
        target: candidate.target,
        targetPort: candidate.targetPort,
        ...unknownFields(candidate, EDGE_FIELDS),
      });
    }
  }
  return edges;
}

function readViewport(value: unknown): { x: number; y: number; zoom: number } | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = value as Partial<{ x: unknown; y: unknown; zoom: unknown }>;
  if (typeof candidate.x !== "number" || typeof candidate.y !== "number" || typeof candidate.zoom !== "number") {
    return undefined;
  }
  return { x: candidate.x, y: candidate.y, zoom: candidate.zoom };
}

/** A graph block's JSON as a graph: a known field that isn't of its shape is
 * dropped or defaulted, never thrown on, and an unknown one is kept. */
export function readGraph(value: unknown): FlowGraph {
  if (!value || typeof value !== "object") return emptyGraph();
  const candidate = value as Partial<FlowGraph>;
  return {
    nodes: readNodes(candidate.nodes),
    edges: readEdges(candidate.edges),
    viewport: readViewport(candidate.viewport),
    runAppModeOrder: readAppModeOrder(candidate.runAppModeOrder),
    runAppModeSize: readAppModeSize(candidate.runAppModeSize),
    appModeActive: typeof candidate.appModeActive === "boolean" ? candidate.appModeActive : undefined,
    ...unknownFields(candidate, GRAPH_FIELDS),
  };
}
