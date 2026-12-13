// The node types a Flow is analyzed and run against. Each entry binds a
// type's definition, which gives its ports and the capability it declares,
// to the executor that runs it, so a host can't register one without the
// other.
import { NODE_EXECUTORS, type NodeExecutor } from "./flowExecutors.ts";
import { FLOW_NODE_REGISTRY, type FlowNodeType, type FlowNodeTypeDefinition } from "./flowNodes.ts";

/** A node type a run can start: its definition, read by the analysis, and
 * `execute`, called by the run. */
export interface FlowNodeEntry extends FlowNodeTypeDefinition {
  execute: NodeExecutor;
}

/** The node types a host runs Flows with, by the type a node stores. */
export type FlowNodeRegistry = Readonly<Record<string, FlowNodeEntry>>;

/** Pragma's own node types: the registry an analysis uses unless it is
 * given another. */
export const BUILT_IN_NODES: FlowNodeRegistry = Object.fromEntries(
  (Object.keys(FLOW_NODE_REGISTRY) as FlowNodeType[]).map((type) => [
    type,
    { ...FLOW_NODE_REGISTRY[type], execute: NODE_EXECUTORS[type] },
  ]),
);
