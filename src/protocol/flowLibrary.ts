// The Flow library's public API: what a host embedding the Flow core
// imports. Disk access, prompts, grant storage, model transport and decoding
// stay with the host, which reaches a run through its context, so nothing
// this module reaches may import the server, the UI or a Node-only module
// (test/protocol/flowLibrary.test.ts enforces it).
export type { SandboxReadResult } from "./api.ts";
export {
  analyzeFlow,
  type FlowAnalysis,
  type PreparedRun,
  prepareRun,
  type RunInvocation,
  type RunTarget,
} from "./flowCompile.ts";
export {
  type FlowDependencies,
  type FlowDependency,
  type FlowDependencyProblem,
  type FlowDependencySnapshot,
  flowDependencyProblem,
} from "./flowDependencies.ts";
export {
  type DocumentPort,
  NeedsUserError,
  type NodeExecutionContext,
  type NodeExecutor,
  type PortValue,
  type SandboxPort,
} from "./flowExecutors.ts";
export { capabilityDigest, emptyFlowFile, parseFlowFile } from "./flowFile.ts";
export { serializeFlowFile } from "./flowHtml.ts";
export {
  applyRunInputs,
  FlowInputError,
  type FlowRunInput,
  type FlowRunOutput,
  flowRunInputs,
  flowRunOutputs,
} from "./flowInputs.ts";
export { type FlowNodeCategory, type FlowNodeTypeDefinition, nodePorts, type UserNeed } from "./flowNodes.ts";
export { type FlowProblem, type FlowProblemCode, problemLine } from "./flowProblems.ts";
export { BUILT_IN_NODES, type FlowNodeEntry, type FlowNodeRegistry } from "./flowRegistry.ts";
export {
  fingerprintOf,
  type ItemRun,
  type Recall,
  type RunFailureReason,
  type RunHooks,
  type RunResult,
  runPrepared,
  type ZoneRun,
} from "./flowRuntime.ts";
export type { FlowZone } from "./flowZones.ts";
export { formatRootedPath, parseRootedPath, type RootedPath } from "./rootedPath.ts";
export {
  type FlowCapabilityDeclaration,
  type FlowEdgeInstance,
  type FlowFile,
  type FlowGraph,
  type FlowNodeInstance,
  type FlowPort,
  type FlowPortType,
  flowCapabilityKey,
} from "./types.ts";
