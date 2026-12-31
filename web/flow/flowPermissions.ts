// A Flow's capabilities as its permissions show them: what its
// Permissions panel lists, and what a run asks for. Shared by the graph and
// the toolkit runner, so a key is spelled one way wherever it is asked.
import { flowAgentOf } from "../../src/protocol/agentSetup.ts";
import type { PreparedRun } from "../../src/protocol/flowCompile.ts";
import {
  capabilityToAsk,
  flowPermissionRows,
  resolveFlowCapability,
  wiredPathAccess,
} from "../../src/protocol/flowNodes.ts";
import { canvasReadsForRun, replacedCanvasLayers } from "../../src/protocol/loadCanvasNode.ts";
import { formatAddressLink } from "../../src/protocol/relativeReference.ts";
import { basenameOf, formatRootedPath, parseRootedPath } from "../../src/protocol/rootedPath.ts";
import {
  type FlowCapabilityDeclaration,
  type FlowGraph,
  type FlowReadFileCapability,
  type FlowReadLayersCapability,
  flowCapabilityKey,
  isCanvasFile,
  isColumnCapability,
  type TableColumn,
} from "../../src/protocol/types.ts";
import { type FlowFileResponse, fetchCanvasLayers, fetchFile, requestFlowUnattended } from "../core/apiClient.ts";
import { stripExtension } from "../core/paths.ts";
import type { ModelLists } from "../services/modelLists.ts";
import type {
  AskOptions,
  PermissionSubject,
  Permissions,
  PromptCapability,
  RunAsk,
  UnattendedGrant,
} from "../services/permissions.ts";

// Said beside a path a wire chose: the Flow computed it, so the next run may
// ask for another file.
const WIRED = "a path from a connected node";

/** A capability of the Flow at `flowPath` as a prompt asks for it, its
 * path resolved to the address its key and prompt name. Throws, naming why,
 * for a path that names nothing. */
export function promptCapability(capability: FlowCapabilityDeclaration, flowPath: string): PromptCapability {
  return resolvedCapability(resolveFlowCapability(capability, flowPath), flowPath);
}

// A grant already holds the literal address. Reading it as Markdown again
// would drop a filename's # and everything after it from the revocation key.
function resolvedCapability(resolved: FlowCapabilityDeclaration, flowPath: string): PromptCapability {
  return {
    key: flowCapabilityKey(resolved),
    type: resolved.type,
    ...("path" in resolved ? { path: resolved.path } : {}),
    ...(isColumnCapability(resolved) ? { column: resolved.column } : {}),
    ...(isColumnCapability(resolved) && resolved.shown ? { columnShown: resolved.shown } : {}),
    ...("wired" in resolved && resolved.wired ? { description: WIRED } : {}),
    ...("layerOf" in resolved && resolved.layerOf ? { description: layerDescription(resolved.layerOf, flowPath) } : {}),
  };
}

// Said beside a scope a canvas draws layers from: the canvas by name, as the
// tree names it.
function layerDescription(canvas: string, flowPath: string): string {
  const path = addressOf({ type: "readFile", path: canvas }, flowPath);
  const name = stripExtension(basenameOf(path === undefined ? canvas : parseRootedPath(path).path));
  return `layers of the ${name} canvas`;
}

// The address a capability's path names, or undefined for a path that
// names nothing.
function addressOf(capability: FlowCapabilityDeclaration, flowPath: string): string | undefined {
  try {
    const resolved = resolveFlowCapability(capability, flowPath);
    return "path" in resolved ? resolved.path : undefined;
  } catch {
    return undefined;
  }
}

/** A capability a run asks for, by the node that uses it. */
export interface CapabilityNeed {
  nodeId: string;
  capability: FlowCapabilityDeclaration;
}

// Ask for the default agent together with the run's other grants. A wired
// model can override it, so only the executor can ask for that choice.
export async function runTextModel(prepared: PreparedRun, lists: ModelLists) {
  const needs = [...prepared.needs];
  const defaults: string[] = [];
  let wired = false;
  for (const { nodeId, capability } of needs) {
    if (capability.type !== "generateText") continue;
    const model = prepared.nodesById.get(nodeId)?.config.model;
    if (prepared.incoming.get(nodeId)?.some((edge) => edge.targetPort === "model")) wired = true;
    else if (typeof model !== "string" || !model) defaults.push(nodeId);
  }
  if (!defaults.length && !wired) return { needs };
  const defaultTextModel = (await lists.ready("text")) ? lists.defaultOf("text") : null;
  const agent = flowAgentOf(defaultTextModel ?? undefined);
  if (agent) {
    for (const nodeId of defaults) {
      if (prepared.nodesById.get(nodeId)?.type === "generateText")
        needs.push({ nodeId, capability: { type: agent.grant } });
    }
  }
  return { needs, defaultTextModel };
}

/** Whether a run can ask for a file its opening prompt doesn't name: one a
 * wire brings a node, or one a Resolve References finds in a text. Only then
 * does that prompt offer a folder. A node whose wire a column's or a Class's
 * grant covers asks for that grant, which is named. */
export function findsFilesAsItRuns({
  graph,
  given,
  pathGrants,
}: Pick<PreparedRun, "graph" | "given" | "pathGrants">): boolean {
  const nodes = graph.nodes.filter(({ id }) => !given.has(id) && !pathGrants.has(id));
  const access = wiredPathAccess({ ...graph, nodes });
  return access.has("read") || access.has("referenceMedia");
}

/** A prepared run's needs, which it holds resolved, as its prompt asks for
 * them, including the scopes each canvas draws from with its wires. */
export async function withCanvasLayers(
  needs: readonly CapabilityNeed[],
  flowPath: string,
  graph?: Pick<FlowGraph, "nodes" | "edges">,
  picked?: { has(id: string): boolean },
): Promise<CapabilityNeed[]> {
  const asked = new Set<string>();
  const result: CapabilityNeed[] = [];
  for (const { nodeId, capability } of needs) {
    const need = { nodeId, capability: capabilityToAsk(capability) };
    result.push(need);
    if (need.capability.type !== "readFile" || need.capability.wired) continue;
    const replaced = graph && replacedCanvasLayers(graph, need.nodeId, picked);
    const { scopes } = await canvasLayerPlan(need.capability, flowPath, replaced);
    for (const capability of scopes) {
      const key = flowCapabilityKey(capability);
      if (asked.has(key)) continue;
      asked.add(key);
      result.push({ nodeId: need.nodeId, capability });
    }
  }
  return result;
}

/** A grant for each scope the picture reads from. An unreadable canvas
 * offers no scopes to approve. */
export async function canvasLayerPlan(
  capability: FlowReadFileCapability,
  flowPath: string,
  replaced?: ReadonlySet<string>,
): Promise<{ scopes: FlowReadLayersCapability[]; replacesPicture: boolean }> {
  const canvas = addressOf(capability, flowPath);
  if (canvas === undefined || !isCanvasFile(canvas)) return { scopes: [], replacesPicture: false };
  const read = await fetchCanvasLayers(formatRootedPath(parseRootedPath(canvas))).catch(() => []);
  const layers = canvasReadsForRun(read, replaced);
  const scopes = [...new Set(layers.map((layer) => layer.scope))].map(
    (scope): FlowReadLayersCapability => ({
      type: "readLayers",
      path: formatAddressLink(parseRootedPath(scope)),
      layerOf: formatAddressLink(parseRootedPath(canvas)),
    }),
  );
  const replacesPicture = read.some(({ when, id }) => when && id && replaced?.has(id));
  return { scopes, replacesPicture };
}

/** Each column grant with its column as its Table names it, so a prompt
 * draws the column's label and type rather than its id. Read as the user
 * reads the space, not under the Flow's grants, which the prompt is about to
 * ask for; a Table that can't be read leaves the id. */
export async function withColumnsShown(
  capabilities: readonly FlowCapabilityDeclaration[],
  flowPath: string,
): Promise<FlowCapabilityDeclaration[]> {
  const tables = new Map<string, Promise<readonly TableColumn[] | undefined>>();
  const columnsOf = (address: string): Promise<readonly TableColumn[] | undefined> => {
    const read =
      tables.get(address) ??
      (async () => {
        const rooted = parseRootedPath(address);
        if (rooted.root !== "space") return undefined;
        const file = await fetchFile(rooted.path);
        return file.kind === "table" ? file.columns : undefined;
      })().catch(() => undefined);
    tables.set(address, read);
    return read;
  };
  return Promise.all(
    capabilities.map(async (capability) => {
      if (!isColumnCapability(capability)) return capability;
      const address = addressOf(capability, flowPath);
      const columns = address === undefined ? undefined : await columnsOf(address);
      const column = columns?.find((candidate) => candidate.id === capability.column);
      return column ? { ...capability, shown: { label: column.label, type: column.type } } : capability;
    }),
  );
}

/** What the graph derives, then each wired path a user has allowed. */
export function flowPromptCapabilities(
  graph: FlowGraph,
  granted: ReadonlySet<string>,
  flowPath: string,
): PromptCapability[] {
  return flowPermissionRows(graph, granted, flowPath).map((capability) => resolvedCapability(capability, flowPath));
}

/** The Flow as its permissions see it. Its capabilities are derived from the
 * graph as it is now, never stored: the server digests them. */
export function flowPermissionSubject(
  { file, grantedCapabilities }: { file: FlowFileResponse; grantedCapabilities: Set<string> },
  graph: () => FlowGraph,
): PermissionSubject {
  return {
    kind: "flow",
    path: file.path,
    name: file.name ?? "",
    capabilities: () => flowPromptCapabilities(graph(), grantedCapabilities, file.path),
    grantedCapabilities,
    unattended: flowUnattendedGrant(file),
  };
}

/** A Flow view's asks of its permissions, each for the Flow open when it asks.
 * They resolve false with no Flow open, on Deny, or for a Flow replaced while
 * the prompt waited, and reject, naming why, on a path that names nothing. */
export function flowCapabilityAsks(permissions: Permissions, flowPath: () => string | undefined) {
  return {
    async ensure(capability: FlowCapabilityDeclaration, consented?: boolean): Promise<boolean> {
      const path = flowPath();
      return path !== undefined && permissions.ensure(promptCapability(capability, path), undefined, consented);
    },
    async ensureAll(capabilities: readonly FlowCapabilityDeclaration[], options?: AskOptions): Promise<RunAsk> {
      const path = flowPath();
      if (path === undefined) return { allowed: false, asked: [] };
      const prompts = capabilities.map((capability) => promptCapability(capability, path));
      return permissions.ensureAll(prompts, undefined, options);
    },
  };
}

/** The Flow's leave to run unattended, as its file was read. */
function flowUnattendedGrant(file: FlowFileResponse): UnattendedGrant {
  return {
    granted: file.runsUnattended,
    until: file.unattendedUntil,
    set: (allowed, until) => requestFlowUnattended("flow", file.path, allowed, until),
  };
}
