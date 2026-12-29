// The Flow on screen as a view beside its graph reads it: the nodes and where
// their cards sit, what each holds, which is selected, which run and what is
// wrong with them. It says only that something changed, at most once a frame,
// and the view then reads what it shows.
import { type InternalNodeBase, nodeToRect } from "@xyflow/system";
import type { FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";
import type { MapArea, MapStage } from "../lib/navigator.ts";
import type { AppMode } from "./appMode.ts";
import type { FlowProblemReport } from "./flowProblemReport.ts";
import type { FlowRun } from "./flowRun.ts";
import type { FlowViewport } from "./flowViewport.ts";
import type { FlowZoom } from "./flowZoom.ts";
import type { ModelFields } from "./modelOptions.ts";
import { NODE_WIDTH } from "./newNodes.ts";
import type { NodeSelection } from "./nodeSelection.ts";
import { type NodeText, nodeText } from "./nodeText.ts";

export interface FlowReader extends MapStage {
  /** The graph drawn; undefined with no Flow open, or in App mode. */
  graph(): FlowGraph | undefined;
  isAppMode(): boolean;
  /** Where a node's card sits on the graph. */
  placeOf(node: FlowNodeInstance): MapArea;
  textOf(node: FlowNodeInstance): NodeText;
  selected(): string | undefined;
  running(): ReadonlySet<string>;
  problems(): ReadonlyMap<string, readonly string[]>;
  /** Selects a node and brings it into view. */
  select(nodeId: string): void;
  onChange(listener: () => void): () => void;
  /** The part of the graph on screen, now and as it changes. */
  onView: FlowViewport["onView"];
  /** Something it reads has changed. */
  changed(): void;
}

/** The Flow on screen. */
export interface OpenFlow {
  readonly path: string;
  readonly reader: FlowReader;
  /** Gives its group the focus. */
  focus(): void;
}

export interface FlowReaderParts {
  graph(): FlowGraph;
  // The open Flow's path, "" with none.
  flowPath(): string;
  modelFields: Pick<ModelFields, "name">;
  nodeLookup: ReadonlyMap<string, InternalNodeBase>;
  viewport: Pick<FlowViewport, "onView" | "centerOn" | "wheelAt">;
  zoom: Pick<FlowZoom, "reveal">;
  selection: Pick<NodeSelection, "id" | "select">;
  appMode: Pick<AppMode, "isActive">;
  flowRun: Pick<FlowRun, "running">;
}

export function createFlowReader(
  { problems }: { problems: Pick<FlowProblemReport, "byNode"> },
  { graph, flowPath, modelFields, nodeLookup, viewport, zoom, selection, appMode, flowRun }: FlowReaderParts,
): FlowReader {
  const listeners = new Set<() => void>();
  let queued = false;
  return {
    graph: () => (flowPath() && !appMode.isActive() ? graph() : undefined),
    isAppMode: () => appMode.isActive(),
    placeOf({ id, position }) {
      const internal = nodeLookup.get(id);
      return internal ? nodeToRect(internal) : { ...position, width: NODE_WIDTH, height: NODE_WIDTH };
    },
    textOf: (node) => nodeText(node, modelFields.name),
    selected: () => selection.id ?? undefined,
    running: flowRun.running,
    problems: problems.byNode,
    select(nodeId) {
      selection.select(nodeId);
      zoom.reveal(nodeId);
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onView: viewport.onView,
    centerOn: viewport.centerOn,
    wheelAt: viewport.wheelAt,
    changed() {
      if (queued || listeners.size === 0) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        for (const listener of listeners) listener();
      });
    },
  };
}
