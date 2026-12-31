// A Flow's compile step: the whole document is analyzed once, and each run
// is prepared from that analysis, so the editor, a toolkit button and the
// headless runner pick their nodes and derive their grants by one set of
// rules. Neither step reads a file, asks for a grant or starts a node.
import { compileFlowDependencies, type FlowDependencies } from "./flowDependencies.ts";
import type { PortValue } from "./flowExecutors.ts";
import {
  capabilityToAsk,
  definitionOf,
  nodesLeftOut,
  runRequirements,
  runUserNeeds,
  type UserNeed,
  wiredOutputs,
} from "./flowNodes.ts";
import { type FlowProblem, flowAuthoringProblems } from "./flowProblems.ts";
import { BUILT_IN_NODES, type FlowNodeRegistry } from "./flowRegistry.ts";
import { type FlowZone, flowZones, zoneProblems } from "./flowZones.ts";
import { LOAD_CANVAS_NODE_TYPE } from "./loadCanvasNode.ts";
import type { FlowCapabilityDeclaration, FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "./types.ts";

type Outputs = Record<string, PortValue>;

/** A whole Flow document, checked once: what each run of it is prepared
 * from. */
export interface FlowAnalysis {
  graph: FlowGraph;
  // The node types it was read against, which every run of it starts.
  registry: FlowNodeRegistry;
  nodesById: ReadonlyMap<string, FlowNodeInstance>;
  // Each node a run leaves out, mapped to the disabled node it traces back to.
  leftOut: ReadonlyMap<string, string>;
  zones: ReadonlyMap<string, FlowZone>;
  // Every problem the file holds, a disabled branch's included; a run still
  // fails only the nodes it reaches, so none of these refuses a run.
  problems: readonly FlowProblem[];
}

export function analyzeFlow(graph: FlowGraph, registry: FlowNodeRegistry = BUILT_IN_NODES): FlowAnalysis {
  return {
    graph,
    registry,
    nodesById: new Map(graph.nodes.map((node) => [node.id, node])),
    leftOut: nodesLeftOut(graph),
    zones: flowZones(graph),
    problems: flowAuthoringProblems(graph, registry),
  };
}

/** What a run is for. Every node, its outputs taken as given for a node in
 * `given`; a node's Generate, a zone holding it running on the item
 * `remembered` gives for its For Each; a Button's click, the Button first;
 * an editor's refresh of the nodes it shows (see `planRefresh`); or a node's
 * own Save (see `planSave`).
 *
 * `shown` are wires into nodes the refresh leaves out, whose values the editor
 * shows. Their outputs count as wired: a Prompt reads its images only for a
 * wired `prompt`. */
export type RunTarget =
  | { kind: "all"; given?: ReadonlyMap<string, Outputs> }
  | { kind: "node"; nodeId: string; remembered?: (forEach: string) => Outputs | undefined }
  | { kind: "button"; buttonId: string }
  | { kind: "activeRow"; nodeId: string }
  | { kind: "refresh"; nodeIds: readonly string[]; last: LastOutputs; shown?: readonly FlowEdgeInstance[] }
  | { kind: "save"; nodeId: string; last: LastOutputs };

/** What a node gave in the last run that reached it, from the host's memory. */
export type LastOutputs = (nodeId: string) => Outputs | undefined;

export interface RunInvocation {
  flowPath: string;
  target: RunTarget;
  // The Table a toolkit button was clicked in, whose columns a Button's rows hand on.
  rowsTable?: string;
}

/** One run, prepared: the part of the document it runs and every fact
 * about that part the run needs before its first node starts. */
export interface PreparedRun {
  graph: FlowGraph;
  registry: FlowNodeRegistry;
  nodesById: ReadonlyMap<string, FlowNodeInstance>;
  incoming: ReadonlyMap<string, readonly FlowEdgeInstance[]>;
  upstreamOf: ReadonlyMap<string, ReadonlySet<string>>;
  wired: ReadonlyMap<string, ReadonlySet<string>>;
  leftOut: ReadonlyMap<string, string>;
  given: ReadonlyMap<string, Outputs>;
  // The node that runs before any other, and what it waits on.
  lead?: string;
  feedsLead: ReadonlySet<string>;
  // The node a Generate makes anew, holding every other: the run reads it
  // from here, never from its caller, so the two can't disagree.
  regenerating?: string;
  // Whether it is an editor's refresh, which keeps a random pick.
  refreshing: boolean;
  // Whether it is a node's own Save, in which a Generate node only finds what
  // it made before.
  saving: boolean;
  // Every zone the part holds, and those that loop: a zone whose For Each
  // is given runs once, on the item it was given.
  zones: ReadonlyMap<string, FlowZone>;
  loops: ReadonlyMap<string, FlowZone>;
  zoneProblems: ReadonlyMap<string, string>;
  // Each node a looping zone settles, by its For Each, and what each For
  // Each waits on from outside its zone.
  ownedBy: ReadonlyMap<string, string>;
  waitsOn: ReadonlyMap<string, ReadonlySet<string>>;
  // Each node a Table column or a Load Class hands its path to, with the
  // grant it asks for in place of each file's.
  pathGrants: ReadonlyMap<string, FlowCapabilityDeclaration>;
  // What the run asks for, all at once, before any node starts.
  needs: readonly { nodeId: string; capability: FlowCapabilityDeclaration }[];
  dependencies: FlowDependencies;
  // What only a user gives it: a run with no one present fails these nodes.
  userNeeds: readonly { nodeId: string; need: UserNeed }[];
}

// The nodes `from` holds and everything their inputs reach, transitively,
// short of what feeds a node in `given`.
function withUpstream(graph: FlowGraph, from: Iterable<string>, given?: ReadonlySet<string>): FlowGraph {
  const keep = new Set<string>();
  const pending = [...from];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (keep.has(id)) continue;
    keep.add(id);
    if (given?.has(id)) continue;
    for (const edge of graph.edges) if (edge.target === id) pending.push(edge.source);
  }
  return {
    ...graph,
    nodes: graph.nodes.filter((node) => keep.has(node.id)),
    edges: graph.edges.filter((edge) => keep.has(edge.target)),
  };
}

/** The part of `graph` one button's click runs: the Button, every node a
 * wire reaches from it, and whatever those nodes need, transitively. Nothing
 * outside it runs, so a click pays only for its own work. */
export function actionGraph(graph: FlowGraph, buttonId: string): FlowGraph {
  return withUpstream(graph, downstream(graph, [buttonId]));
}

function downstream(graph: FlowGraph, pending: string[]): Set<string> {
  const ahead = new Set<string>();
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (ahead.has(id)) continue;
    ahead.add(id);
    for (const edge of graph.edges) if (edge.source === id) pending.push(edge.target);
  }
  return ahead;
}

/** The branch that can run only with an explicit choice. The index and
 * selected outputs still run on Skip, so neither guards a write. */
export function itemConsumers(graph: FlowGraph, nodeId: string): Set<string> {
  return downstream(
    graph,
    graph.edges.flatMap((edge) => (edge.source === nodeId && edge.sourcePort === "item" ? [edge.target] : [])),
  );
}

/** The part of `graph` one node needs: the node and everything its inputs
 * reach, and nothing after it, so running it alone redoes no later work. A
 * node in `given`, its outputs handed to the run, needs nothing before it. */
export function upstreamGraph(graph: FlowGraph, nodeId: string, given?: ReadonlySet<string>): FlowGraph {
  return withUpstream(graph, [nodeId], given);
}

// One object, so an editor comparing what it was given sees no change.
const NOTHING_GIVEN: Outputs = {};

/** What a refresh may run of the nodes an editor asks it to show. */
export interface RefreshPlan {
  // Those that only live nodes and results already made feed.
  ready: readonly string[];
  // Those a node that has given nothing yet feeds: there is nothing to show.
  waiting: readonly string[];
  // What stands in for each node that waits for a run.
  given: ReadonlyMap<string, Outputs>;
}

/** Plans a refresh (docs/protocol.md, Execution). A type that isn't live
 * never runs in one: its last result stands in for it, and with none, what it
 * feeds waits. A node a For Each zone holds is in neither list, since its
 * card shows one item of a run.
 *
 * A Load Canvas waits for no pin: with nothing brought, it draws the layer
 * the canvas has saved. */
export function planRefresh(analysis: FlowAnalysis, nodeIds: readonly string[], last: LastOutputs): RefreshPlan {
  const { graph, registry, leftOut } = analysis;
  const inZone = new Set([...analysis.zones.values()].flatMap((zone) => [...zone.members]));
  const given = new Map<string, Outputs>();
  const waits = new Set([...leftOut.keys(), ...inZone]);
  for (const node of graph.nodes) {
    if (waits.has(node.id) || definitionOf(node.type, registry)?.live) continue;
    const outputs = last(node.id);
    if (outputs) given.set(node.id, outputs);
    else waits.add(node.id);
  }
  for (const pending = [...waits]; pending.length > 0; ) {
    const id = pending.pop();
    for (const { source, target } of graph.edges) {
      if (source !== id || waits.has(target) || given.has(target)) continue;
      if (analysis.nodesById.get(target)?.type === LOAD_CANVAS_NODE_TYPE) continue;
      waits.add(target);
      pending.push(target);
    }
  }
  for (const { source, target } of graph.edges)
    if (waits.has(source) && !waits.has(target)) given.set(source, NOTHING_GIVEN);
  const shown = nodeIds.filter((id) => analysis.nodesById.has(id) && !given.has(id) && !inZone.has(id));
  return { ready: shown.filter((id) => !waits.has(id)), waiting: shown.filter((id) => waits.has(id)), given };
}

/** What a node's own Save may run. */
export interface SavePlan {
  // What stands in for each node that isn't run again.
  given: ReadonlyMap<string, Outputs>;
  // The nodes it needs that have given nothing and that a Save can't run. With
  // any, it saves nothing. One no other of them waits on comes first: its own
  // Generate makes what it waits on too.
  missing: readonly string[];
}

/** Plans the Save on a node that writes a file: it saves what the node's card
 * shows and never asks a model (docs/protocol.md, Execution). What only
 * computes or reads runs again, and any other node's last result stands in.
 * With none, a Generate node looks for the result it has in its folder; for
 * any other there is nothing to save.
 *
 * `last` answers for a node of a For Each zone as the item its card shows,
 * so a Save there works on that item. */
export function planSave(analysis: FlowAnalysis, nodeId: string, last: LastOutputs): SavePlan {
  const { graph, registry, leftOut } = analysis;
  const given = new Map<string, Outputs>();
  const waits = (node: FlowNodeInstance) => node.id !== nodeId && !definitionOf(node.type, registry)?.live;
  for (const node of graph.nodes) {
    const outputs = waits(node) && !leftOut.has(node.id) ? last(node.id) : undefined;
    if (outputs) given.set(node.id, outputs);
  }
  const part = upstreamGraph(graph, nodeId, new Set(given.keys()));
  const finds = (node: FlowNodeInstance) => definitionOf(node.type, registry)?.reuse === "found";
  const missing = part.nodes.flatMap((node) => (waits(node) && !given.has(node.id) && !finds(node) ? [node.id] : []));
  const feeds = new Set(
    missing.flatMap((id) => upstreamGraph(graph, id).nodes.flatMap((node) => (node.id === id ? [] : [node.id]))),
  );
  return { given, missing: missing.sort((a, b) => Number(feeds.has(a)) - Number(feeds.has(b))) };
}

// The part a target runs and what it is given, or undefined for a target
// that runs nothing. A Generate is judged on the whole document: cut first,
// at a remembered For Each, it would no longer see a disabled node that
// built the zone's list.
function selected(
  analysis: FlowAnalysis,
  target: RunTarget,
): { part: FlowGraph; given: ReadonlyMap<string, Outputs>; lead?: string } | undefined {
  if (target.kind === "all") return { part: analysis.graph, given: target.given ?? new Map() };
  if (target.kind === "node") {
    if (!analysis.nodesById.has(target.nodeId) || analysis.leftOut.has(target.nodeId)) return undefined;
    const given = new Map<string, Outputs>();
    for (const [forEach, zone] of analysis.zones) {
      const item = zone.members.has(target.nodeId) ? target.remembered?.(forEach) : undefined;
      if (item) given.set(forEach, item);
    }
    return { part: upstreamGraph(analysis.graph, target.nodeId, new Set(given.keys())), given };
  }
  if (target.kind === "refresh") {
    const { ready, given } = planRefresh(analysis, target.nodeIds, target.last);
    return ready.length > 0 ? { part: withUpstream(analysis.graph, ready, new Set(given.keys())), given } : undefined;
  }
  if (target.kind === "save") {
    if (!analysis.nodesById.has(target.nodeId) || analysis.leftOut.has(target.nodeId)) return undefined;
    const { given, missing } = planSave(analysis, target.nodeId, target.last);
    if (missing.length > 0) return undefined;
    return { part: upstreamGraph(analysis.graph, target.nodeId, new Set(given.keys())), given };
  }
  if (target.kind === "activeRow") {
    const trigger = analysis.nodesById.get(target.nodeId);
    if (trigger?.type !== "activeRow" || analysis.leftOut.has(trigger.id)) return undefined;
    return { part: actionGraph(analysis.graph, trigger.id), given: new Map(), lead: trigger.id };
  }
  const button = analysis.nodesById.get(target.buttonId);
  if (!button || !definitionOf(button.type, analysis.registry)?.action || analysis.leftOut.has(button.id)) {
    return undefined;
  }
  return { part: actionGraph(analysis.graph, button.id), given: new Map(), lead: button.id };
}

/** Prepares one run of an analyzed document. Undefined when the target runs
 * nothing: a node or Button that is gone or that the run leaves out, a
 * refresh with nothing ready, or a Save with something missing. */
export function prepareRun(
  analysis: FlowAnalysis,
  invocation: RunInvocation & { target: { kind: "all" } },
): PreparedRun;
export function prepareRun(analysis: FlowAnalysis, invocation: RunInvocation): PreparedRun | undefined;
export function prepareRun(analysis: FlowAnalysis, invocation: RunInvocation): PreparedRun | undefined {
  const chosen = selected(analysis, invocation.target);
  if (!chosen) return undefined;
  const { part, given, lead } = chosen;
  const { registry } = analysis;
  const whole = part === analysis.graph;
  const nodesById = whole ? analysis.nodesById : new Map(part.nodes.map((node) => [node.id, node]));

  const incoming = new Map<string, FlowEdgeInstance[]>();
  for (const edge of part.edges) {
    const list = incoming.get(edge.target) ?? [];
    list.push(edge);
    incoming.set(edge.target, list);
  }
  const upstreamOf = new Map<string, Set<string>>();
  for (const node of part.nodes) {
    upstreamOf.set(node.id, new Set((incoming.get(node.id) ?? []).map((edge) => edge.source)));
  }
  // What feeds the lead runs ahead of it, or a lead with a wire into it, as
  // an old Button had, would wait on nodes waiting on it.
  const feedsLead = new Set<string>();
  for (const pending = lead === undefined ? [] : [...(upstreamOf.get(lead) ?? [])]; pending.length > 0; ) {
    const id = pending.pop() as string;
    if (feedsLead.has(id)) continue;
    feedsLead.add(id);
    pending.push(...(upstreamOf.get(id) ?? []));
  }

  // A zone runs as one step of the scan: its For Each waits on everything
  // its nodes take from outside the zone, then the zone settles each node it
  // owns.
  const zones = whole ? analysis.zones : flowZones(part);
  const loops = new Map([...zones].filter(([id]) => !given.has(id)));
  const ownedBy = new Map<string, string>();
  const waitsOn = new Map<string, Set<string>>();
  for (const zone of loops.values()) {
    const owned = [...zone.members, ...(zone.end ? [zone.end] : [])];
    const outside = new Set(upstreamOf.get(zone.forEach) ?? []);
    for (const id of owned) {
      ownedBy.set(id, zone.forEach);
      for (const dep of upstreamOf.get(id) ?? []) {
        if (dep !== zone.forEach && !zone.members.has(dep) && dep !== zone.end) outside.add(dep);
      }
    }
    waitsOn.set(zone.forEach, outside);
  }

  const saving = invocation.target.kind === "save";
  const required = runRequirements(part, invocation.flowPath, given, invocation.rowsTable, registry);
  const requirements = saving ? withoutGeneration(required) : required;
  const shown = invocation.target.kind === "refresh" ? (invocation.target.shown ?? []) : [];
  const pathGrants = new Map<string, FlowCapabilityDeclaration>();
  for (const { nodeId, capability, indirect } of requirements.requests) {
    if (indirect) pathGrants.set(nodeId, capabilityToAsk(capability));
  }

  return {
    graph: part,
    registry,
    nodesById,
    incoming,
    upstreamOf,
    wired: shown.length ? wiredOutputs({ ...part, edges: [...part.edges, ...shown] }) : requirements.wired,
    leftOut: whole ? analysis.leftOut : requirements.leftOut,
    given,
    ...(lead !== undefined ? { lead } : {}),
    feedsLead,
    ...(invocation.target.kind === "node" ? { regenerating: invocation.target.nodeId } : {}),
    refreshing: invocation.target.kind === "refresh",
    saving,
    zones,
    loops,
    zoneProblems: zoneProblems(part, loops),
    ownedBy,
    waitsOn,
    pathGrants,
    needs: requirements.needs,
    dependencies: compileFlowDependencies({ registry, nodesById, incoming, given }, invocation.flowPath, requirements),
    userNeeds: runUserNeeds(part, given, registry),
  };
}

// A Save finds what a Generate node made under the permission the Flow has,
// and never asks for one: it generates nothing.
function withoutGeneration(required: ReturnType<typeof runRequirements>): ReturnType<typeof runRequirements> {
  const kept = ({ capability }: { capability: FlowCapabilityDeclaration }) =>
    capability.type !== "generateImage" && capability.type !== "generateVideo";
  return { ...required, needs: required.needs.filter(kept), requests: required.requests.filter(kept) };
}
