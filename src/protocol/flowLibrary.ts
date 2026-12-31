// The Flow library's public API: what a host embedding the Flow core
// imports. Disk access, prompts, grant storage, model transport and decoding
// stay with the host, which reaches a run through its context, so nothing
// this module reaches may import the server, the UI or a Node-only module
// (test/protocol/flowLibrary.test.ts enforces it).
export type { FlowReadResult, PickedImagePayload } from "./api.ts";
export {
  analyzeFlow,
  type FlowAnalysis,
  type PreparedRun,
  planSave,
  prepareRun,
  type RunInvocation,
  type RunTarget,
  type SavePlan,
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
  type FlowAccess,
  NeedsUserError,
  type NodeExecutionContext,
  type NodeExecutor,
  type PortValue,
  type SelectItemRequest,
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
export {
  fileMedia,
  inlineMedia,
  type Media,
  type MediaFile,
  type MediaGraph,
  type MediaPart,
  madeFrom,
  ownBytes,
  readMedia,
} from "./mediaValue.ts";
export { formatRootedPath, parseRootedPath, type RootedPath } from "./rootedPath.ts";
export {
  type IfNameTaken,
  nameTaken,
  nothingToSave,
  numberedStem,
  type SaveImageSettings,
  typedNewFile,
} from "./savedMedia.ts";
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
