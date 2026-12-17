// A Flow's compile step: the whole document is analyzed once, and each run
// is prepared from that analysis, so the editor, a toolkit button and the
// headless runner pick their nodes and derive their grants by one set of
// rules. Neither step reads a file, asks for a grant or starts a node.
import { compileFlowDependencies, type FlowDependencies } from "./flowDependencies.ts";
import type { PortValue } from "./flowExecutors.ts";
import { definitionOf, nodesLeftOut, runRequirements, runUserNeeds, type UserNeed } from "./flowNodes.ts";
import { type FlowProblem, flowAuthoringProblems } from "./flowProblems.ts";
import { BUILT_IN_NODES, type FlowNodeRegistry } from "./flowRegistry.ts";
import { type FlowZone, flowZones, zoneProblems } from "./flowZones.ts";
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
 * `remembered` gives for its For Each; or a Button's click, the Button
 * first. */
export type RunTarget =
  | { kind: "all"; given?: ReadonlyMap<string, Outputs> }
  | { kind: "node"; nodeId: string; remembered?: (forEach: string) => Outputs | undefined }
  | { kind: "button"; buttonId: string };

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
  const ahead = new Set<string>();
  const pending = [buttonId];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (ahead.has(id)) continue;
    ahead.add(id);
    for (const edge of graph.edges) if (edge.source === id) pending.push(edge.target);
  }
  return withUpstream(graph, ahead);
}

/** The part of `graph` one node needs: the node and everything its inputs
 * reach, and nothing after it, so running it alone redoes no later work. A
 * node in `given`, its outputs handed to the run, needs nothing before it. */
export function upstreamGraph(graph: FlowGraph, nodeId: string, given?: ReadonlySet<string>): FlowGraph {
  return withUpstream(graph, [nodeId], given);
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
  const button = analysis.nodesById.get(target.buttonId);
  if (!button || !definitionOf(button.type, analysis.registry)?.action || analysis.leftOut.has(button.id)) {
    return undefined;
  }
  return { part: actionGraph(analysis.graph, button.id), given: new Map(), lead: button.id };
}

/** Prepares one run of an analyzed document. Undefined when the target runs
 * nothing: a node or Button that is gone or that the run leaves out. */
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

  const requirements = runRequirements(part, invocation.flowPath, given, invocation.rowsTable, registry);
  const pathGrants = new Map<string, FlowCapabilityDeclaration>();
  for (const { nodeId, capability, indirect } of requirements.requests) {
    if (indirect) pathGrants.set(nodeId, capability);
  }

  return {
    graph: part,
    registry,
    nodesById,
    incoming,
    upstreamOf,
    wired: requirements.wired,
    leftOut: whole ? analysis.leftOut : requirements.leftOut,
    given,
    ...(lead !== undefined ? { lead } : {}),
    feedsLead,
    ...(invocation.target.kind === "node" ? { regenerating: invocation.target.nodeId } : {}),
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
