// Topological execution over a FlowGraph — repeated-scan Kahn's algorithm:
// O(n^2) worst case, simple, and fine at the size of a hand-built graph.

import { isAgentModelRef } from "./agentSetup.ts";
import { shortDigest } from "./canonical.ts";
import { analyzeFlow, itemConsumers, type PreparedRun, prepareRun } from "./flowCompile.ts";
import {
  APPLET_NEEDS_WINDOW,
  forEachItems,
  generationModel,
  isHeld,
  isMediaValue,
  NeedsUserError,
  type NodeExecutionContext,
  type NodeExecutor,
  type PortValue,
  quotedText,
  rowsTableOf,
} from "./flowExecutors.ts";
import { decimalValue, definitionOf, type FlowNodeTypeDefinition, nodePorts } from "./flowNodes.ts";
import type { FlowNodeRegistry } from "./flowRegistry.ts";
import { forEachEndCollect, slotNumber } from "./flowSlots.ts";
import { type FlowZone, itemWord } from "./flowZones.ts";
import { type SetupNeed, setupNeedOf } from "./setupNeed.ts";
import {
  type FlowEdgeInstance,
  type FlowGraph,
  type FlowNodeInstance,
  type FlowPortType,
  flowPortTypesCompatible,
  mismatchHint,
} from "./types.ts";

// The editor only lets matching pins connect (see types.ts), so a type
// mismatch here means the graph on disk breaks the editor's rules. The node
// is failed rather than run: a wrongly-typed value nobody is watching for (a
// headless run) is worse than a run that stops and names the bad edge. See
// docs/architecture.md's Compatibility section.
function portTypeMismatch(value: PortValue, targetType: FlowPortType | undefined): boolean {
  return targetType !== undefined && !flowPortTypesCompatible(value.type, targetType);
}

/** Why a node failed, as a code another host can match whatever its own
 * words (conformance/flows/README.md). A code that shares its name with a
 * Flow's problem is that problem as a run meets it. */
export type RunFailureReason =
  | "upstream"
  | "unknownType"
  | "missingInput"
  | "missingOutput"
  | "typeMismatch"
  | "notAList"
  | "loop"
  | "zone"
  | "needsUser"
  | "stopped"
  | "node";

interface Failure {
  reason: RunFailureReason;
  message: string;
}

const upstream = (id: string): Failure => ({ reason: "upstream", message: `upstream node "${id}" failed` });
const itemStopped = (id: string): Failure => ({ reason: "stopped", message: `stopped after node "${id}" failed` });
const NEVER_RUNNABLE: Failure = { reason: "loop", message: "cyclic dependency: never became runnable" };
const unknownType = (node: FlowNodeInstance): Failure => ({
  reason: "unknownType",
  message: `unknown node type "${node.type}"`,
});
const mismatched = (wire: string): Failure => ({ reason: "typeMismatch", message: `edge type mismatch: ${wire}` });

// A saved wire naming a port its node lacks, as after a port is renamed. Run
// as unwired, the node would quietly work on less than the graph says.
function missingPort(
  node: FlowNodeInstance,
  edges: readonly FlowEdgeInstance[],
  nodesById: ReadonlyMap<string, FlowNodeInstance>,
  registry: FlowNodeRegistry,
): Failure | undefined {
  for (const edge of edges) {
    if (!nodePorts(node, registry).inputs.some((port) => port.id === edge.targetPort)) {
      return {
        reason: "missingInput",
        message: `A wire goes into "${edge.targetPort}", a pin this node doesn't have. Disconnect it.`,
      };
    }
    const source = nodesById.get(edge.source);
    if (source && !nodePorts(source, registry).outputs.some((port) => port.id === edge.sourcePort)) {
      return {
        reason: "missingOutput",
        message: `A wire comes from "${edge.sourcePort}", a pin node "${edge.source}" doesn't have. Disconnect it.`,
      };
    }
  }
  return undefined;
}

/** One item of a For Each zone: what each of the zone's nodes gave or failed
 * with for it, the fingerprints a host keeps to recall them, and whether
 * every node has settled for it. */
export interface ItemRun {
  outputs: Map<string, Record<string, PortValue>>;
  errors: Map<string, string>;
  reasons: Map<string, RunFailureReason>;
  fingerprints: Map<string, string>;
  done: boolean;
}

/** A For Each zone's run: its items in list order, one that never started
 * absent, and whether the user stopped it at the ask after the first
 * generation. */
export interface ZoneRun {
  items: (ItemRun | undefined)[];
  stopped: boolean;
}

export interface RunResult {
  // No node started. A host keeps the last run's remembered outputs.
  refused?: true;
  outputs: Map<string, Record<string, PortValue>>;
  errors: Map<string, string>;
  // Each failed node's reason, beside its message in `errors`.
  reasons: Map<string, RunFailureReason>;
  // Each failed node a setting would fix, mapped to what it needs.
  needs: Map<string, SetupNeed>;
  // The fingerprint behind each output of a node the host remembers,
  // taken only when the run was given a recall: what a host keeps beside
  // the outputs to recall them on a later run.
  fingerprints: Map<string, string>;
  // Each node left out for a disabled node it is fed by, mapped to that
  // node. A disabled node itself is in no map: it was never meant to run.
  skipped: Map<string, string>;
  // Each For Each zone's items, by the For Each's id. A zone's nodes also
  // hold, in the maps above, the latest item's outputs and their first
  // failure, named by its row.
  zones?: Map<string, ZoneRun>;
  // Each node that gave some of its outputs but failed others, mapped to
  // why, a line per output: an End's sum. Such a node is in no other map,
  // and each node wired to a failed output fails with its reason.
  outputFailures?: Map<string, string>;
}

/** Every failure of a run, by node: each node that failed, and each that
 * gave some outputs but failed others, so a run whose only failure is an
 * End's sum still reads as failed wherever it is reported. */
export function runFailures(result: Pick<RunResult, "errors" | "outputFailures">): Map<string, string> {
  return new Map([...result.errors, ...(result.outputFailures ?? [])]);
}

/** A host's memory of a node it remembers: the outputs it gave
 * for exactly this fingerprint, if the host still holds them. */
export type Recall = (nodeId: string, fingerprint: string) => Record<string, PortValue> | undefined;

export interface RunHooks {
  // Fired immediately before/after a node's executor is awaited — lets the
  // view highlight whichever node is currently running. Not fired for a
  // node that's skipped without ever reaching the executor (unknown type,
  // failed upstream, cyclic dependency): there's nothing "active" about
  // those. A zone's node fires once per item, with the item's place from 0.
  onNodeStart?: (nodeId: string, item?: number) => void;
  // `progress` is the run so far, this node's output or error included, so
  // a view can show a result while slower nodes are still running. Also
  // fired for a node answered from a host's memory, with no start before it.
  onNodeFinish?: (nodeId: string, progress: RunResult, item?: number) => void;
}

const HELD = "Held: its inputs and settings repeated.";

// How many items of a zone run side by side: they don't depend on each
// other, and a clip each takes minutes. A cap, so a long list doesn't start
// every generation at once.
const ITEMS_AT_ONCE = 4;

// What a node the host remembers is compared by: its type, its config and
// the values on its inputs. Never config alone, since an edited note
// upstream changes an input with no config touched.
export function fingerprintOf(node: FlowNodeInstance, inputs: Record<string, PortValue>): string {
  return shortDigest({ type: node.type, config: node.config, inputs: comparedValues(inputs) });
}

/** Values as they are compared: an image, a clip or a sound by its id, which
 * names what it is wherever it was read from. */
export function comparedValues(values: Record<string, PortValue>): Record<string, unknown> {
  const compared = (value: PortValue): unknown => {
    if (isMediaValue(value)) return { type: value.type, id: value.id };
    if (value.type !== "prompt") return value;
    return { ...value, images: value.images.map(({ id, path, pin, note }) => ({ id, path, pin, note })) };
  };
  return Object.fromEntries(Object.entries(values).map(([port, value]) => [port, compared(value)]));
}

// A stored type may name no executor, or a key every object inherits.
function executorOf(type: string, registry: FlowNodeRegistry): NodeExecutor | undefined {
  return Object.hasOwn(registry, type) ? registry[type].execute : undefined;
}

// Why a stopped run stopped, as a node's error. The signal's reason when it
// carries one, since that names the limit that tripped.
function stopped(signal: AbortSignal): Failure {
  return { reason: "stopped", message: signal.reason instanceof Error ? signal.reason.message : "the run was stopped" };
}

// An executor's own failure, or the user it needed when none was present.
function thrown(error: unknown): Failure {
  const message = error instanceof Error ? error.message : String(error);
  return { reason: error instanceof NeedsUserError ? "needsUser" : "node", message };
}

// A node's inputs from the values its wires bring, or the edge whose value
// has the wrong type.
function gatherInputs(
  node: FlowNodeInstance,
  edges: readonly FlowEdgeInstance[],
  brought: (edge: FlowEdgeInstance) => PortValue | undefined,
  registry: FlowNodeRegistry,
): { inputs: Record<string, PortValue>; mismatch?: string } {
  const inputs: Record<string, PortValue> = {};
  for (const edge of edges) {
    const value = brought(edge);
    if (!value) continue;
    const targetType = nodePorts(node, registry).inputs.find((p) => p.id === edge.targetPort)?.type;
    if (portTypeMismatch(value, targetType)) {
      const hint = targetType ? mismatchHint(value.type, targetType) : "";
      return {
        inputs,
        mismatch: `${edge.source}.${edge.sourcePort} (${value.type}) is wired to ${edge.targetPort} (${targetType})${hint ? `.${hint}` : ""}`,
      };
    }
    inputs[edge.targetPort] = value;
  }
  return { inputs };
}

// "rows 4 and 7", items named by their places.
function itemsNamed(word: string, indexes: readonly number[]): string {
  const places = indexes.map((index) => String(index + 1));
  const list = places.length === 1 ? places[0] : `${places.slice(0, -1).join(", ")} and ${places.at(-1)}`;
  return `${word}${indexes.length === 1 ? "" : "s"} ${list}`;
}

// "12 rows; rows 4 and 7 failed", as a zone's End reports its items.
function itemsLine(word: string, total: number, failed: readonly number[]): string {
  const noun = (count: number) => `${word}${count === 1 ? "" : "s"}`;
  if (total === 0) return `No ${noun(0)}`;
  if (failed.length === 0) return `${total} ${noun(total)}`;
  return `${total - failed.length} of ${total} ${noun(total)}; ${itemsNamed(word, failed)} failed`;
}

// A slot's sum over its finished items, or why it has none. A failed item
// would leave it short, which a sum must never be read as.
function sumOf(
  values: readonly string[],
  finished: readonly number[],
  failed: readonly number[],
  word: string,
  name: string,
): PortValue | string {
  if (failed.length > 0) return `${itemsNamed(word, failed)} failed, so ${name} isn't summed`;
  let sum = 0;
  for (const [at, text] of values.entries()) {
    const value = decimalValue(text);
    if (value === undefined) {
      return `${itemsNamed(word, [finished[at] as number])}'s ${name} is ${quotedText(text)}, not a number, so ${name} isn't summed`;
    }
    sum += value;
  }
  return { type: "number", value: sum };
}

/** Runs every node of the graph: its analysis, preparation and run in one.
 * A node in `known` is not executed again: its outputs are taken as given. */
export function runFlow(
  graph: FlowGraph,
  context: NodeExecutionContext,
  hooks?: RunHooks,
  known?: ReadonlyMap<string, Record<string, PortValue>>,
  recall?: Recall,
): Promise<RunResult> {
  const prepared = prepareRun(analyzeFlow(graph), {
    flowPath: context.flowPath,
    target: { kind: "all", ...(known ? { given: known } : {}) },
    rowsTable: rowsTableOf(context.document),
  });
  return runPrepared(prepared, context, hooks, recall);
}

/** Runs a prepared run. A node it is given is not executed again, which is
 * how a node in a For Each zone runs on the item its last run ended with.
 * With `recall`, a node the host remembers is fingerprinted, and one a
 * Generate holds is answered from the host's memory when its fingerprint
 * repeats.
 *
 * A lead runs before any other node starts, and if it fails, nothing else
 * does. */
export async function runPrepared(
  prepared: PreparedRun,
  caller: NodeExecutionContext,
  hooks?: RunHooks,
  recall?: Recall,
): Promise<RunResult> {
  const { regenerating, refreshing, saving } = prepared;
  const context: NodeExecutionContext = { ...caller, regenerating, refreshing, saving };
  const { graph, registry, incoming, wired, nodesById, upstreamOf, feedsLead, ownedBy, waitsOn, pathGrants } = prepared;
  const { lead: leads, loops: zones, zoneProblems: problems } = prepared;
  const outputs = new Map<string, Record<string, PortValue>>();
  const errors = new Map<string, string>();
  const reasons = new Map<string, RunFailureReason>();
  // Every failure goes through here, so no message is kept without its reason.
  const fail = (id: string, { reason, message }: Failure) => {
    errors.set(id, message);
    reasons.set(id, reason);
  };
  const zoneProblem = (id: string): Failure | undefined => {
    const message = problems.get(id);
    return message === undefined ? undefined : { reason: "zone", message };
  };
  const needs = new Map<string, SetupNeed>();
  const fingerprints = new Map<string, string>();
  // The files behind a context pin, the agent's account and its default
  // model can all change without changing a single input.
  function remembered(
    node: FlowNodeInstance,
    inputs: Record<string, PortValue>,
    definition: FlowNodeTypeDefinition | undefined,
  ) {
    if (!recall || definition?.reuse !== "remembered") return;
    if (definition.contextPort && inputs[definition.contextPort] !== undefined) return;
    const { effective } = generationModel(node, inputs, context);
    if (effective === null || isAgentModelRef(effective)) return;
    return fingerprintOf(node, inputs);
  }
  const skipped = new Map<string, string>();
  const zoneRuns = new Map<string, ZoneRun>();
  // Each output a node failed to give while giving the rest, by node, then
  // port, mapped to why.
  const failedOutputs = new Map<string, Map<string, string>>();
  const outputFailures = (): Map<string, string> =>
    new Map(
      [...failedOutputs].map(([id, ports]) => [
        id,
        [...ports.values()].map((reason) => reason.charAt(0).toUpperCase() + reason.slice(1)).join("\n"),
      ]),
    );
  const progress = (): RunResult => ({
    outputs,
    errors,
    reasons,
    needs,
    fingerprints,
    skipped,
    ...(zoneRuns.size > 0 ? { zones: zoneRuns } : {}),
    ...(failedOutputs.size > 0 ? { outputFailures: outputFailures() } : {}),
  });
  const done = new Set<string>();
  function skipChoice(node: FlowNodeInstance, result: Record<string, PortValue>): void {
    if (node.type !== "selectItem" || result.selected?.type !== "boolean" || result.selected.value) return;
    for (const id of itemConsumers(graph, node.id)) {
      if (done.has(id)) continue;
      skipped.set(id, node.id);
      done.add(id);
    }
  }
  // Before anything is given: a node disabled since the last run gives
  // nothing, even to a Generate that would otherwise take its outputs.
  for (const [id, disabled] of prepared.leftOut) {
    done.add(id);
    if (id !== disabled) skipped.set(id, disabled);
  }
  for (const node of graph.nodes) {
    if (done.has(node.id)) continue;
    const given = prepared.given.get(node.id);
    if (!given) continue;
    outputs.set(node.id, given);
    skipChoice(node, given);
    done.add(node.id);
  }

  if (context.checkDependencies && !context.signal?.aborted) {
    const { checks, problems } = prepared.dependencies;
    for (const { nodeId, need } of prepared.userNeeds) {
      if (need === "pickedImage" && !context.pickedImages.has(nodeId)) {
        fail(nodeId, { reason: "needsUser", message: `No image picked for node "${nodeId}"` });
      }
      if (need === "window" && !context.computeApplet) {
        fail(nodeId, { reason: "needsUser", message: APPLET_NEEDS_WINDOW });
      }
      if (need === "choice" && !context.selectItem) {
        fail(nodeId, { reason: "needsUser", message: "Select Item needs a user to choose an item" });
      }
    }
    for (const { nodeId, message } of problems) fail(nodeId, { reason: "node", message });
    for (const { node, file } of checks) {
      if (!file || errors.has(node.id)) continue;
      const missing = missingPort(node, incoming.get(node.id) ?? [], nodesById, registry);
      if (missing) fail(node.id, missing);
    }
    if (checks.length && !errors.size) {
      try {
        for (const { nodeId, message } of await context.checkDependencies(checks, context.clock)) {
          if (!errors.has(nodeId)) fail(nodeId, { reason: "node", message });
        }
      } catch (error) {
        fail(checks[0].node.id, context.signal?.aborted ? stopped(context.signal) : thrown(error));
      }
    }
    if (errors.size) {
      // Keep the upstream explanation on the cards a failure reaches.
      // Independent nodes didn't start, so none of them has a result.
      for (const id of errors.keys()) {
        for (const edge of graph.edges) {
          if (edge.source === id && !done.has(edge.target) && !errors.has(edge.target)) fail(edge.target, upstream(id));
        }
      }
      return { ...progress(), refused: true };
    }
  }

  const contextFor = (id: string): NodeExecutionContext => {
    const grant = pathGrants.get(id);
    const wiredInputs = new Set(incoming.get(id)?.map((edge) => edge.targetPort));
    return grant?.type === "readColumn" || grant?.type === "writeColumn" || grant?.type === "readClass"
      ? { ...context, wiredInputs, pathGrant: grant }
      : { ...context, wiredInputs };
  };

  // Each node the zone owns, settled with what stopped the zone, a zone held
  // inside it included: the scan never reaches a node a zone owns.
  function settleOwned(zone: FlowZone, reason: Failure, seen = new Set<string>()): void {
    seen.add(zone.forEach);
    for (const id of [...zone.members, ...(zone.end ? [zone.end] : [])]) {
      if (!done.has(id)) {
        fail(id, reason);
        done.add(id);
      }
      const inner = zones.get(id);
      if (inner && !seen.has(id)) settleOwned(inner, reason, seen);
    }
  }

  // Every node `from` feeds, however far, left out for `cause` as a disabled
  // node's are: never run on a missing value, and not failed.
  function skipDownstream(from: string, cause: string): void {
    const pending = [from];
    for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
      for (const edge of graph.edges) {
        if (edge.source !== id || done.has(edge.target)) continue;
        skipped.set(edge.target, cause);
        done.add(edge.target);
        pending.push(edge.target);
      }
    }
  }

  // A For Each and its End run here, not through their executors, so the
  // registry is asked here too: a host lacking either type fails it as any
  // other unknown node, and never runs it from its stored name.
  function unrunnableHalf(node: FlowNodeInstance): Failure | undefined {
    if (!executorOf(node.type, registry)) return unknownType(node);
    return missingPort(node, incoming.get(node.id) ?? [], nodesById, registry);
  }

  async function runZone(zone: FlowZone): Promise<void> {
    const forEachId = zone.forEach;
    const forEachNode = nodesById.get(forEachId) as FlowNodeInstance;
    const failZone = (reason: Failure) => {
      fail(forEachId, reason);
      done.add(forEachId);
      settleOwned(zone, upstream(forEachId));
      hooks?.onNodeFinish?.(forEachId, progress());
    };
    const problem = zoneProblem(forEachId) ?? unrunnableHalf(forEachNode);
    if (problem) {
      failZone(problem);
      return;
    }
    const listEdge = (incoming.get(forEachId) ?? []).find((edge) => edge.targetPort === "list");
    let items: unknown[];
    try {
      items = forEachItems(listEdge && outputs.get(listEdge.source)?.[listEdge.sourcePort]);
    } catch (error) {
      failZone({ reason: "notAList", message: error instanceof Error ? error.message : String(error) });
      return;
    }

    // The zone's nodes in an order each item can run them in; one left in a
    // loop among them never becomes runnable.
    const order: string[] = [];
    const placed = new Set<string>();
    for (let grew = true; grew; ) {
      grew = false;
      for (const id of zone.members) {
        if (placed.has(id) || done.has(id)) continue;
        if (
          [...(upstreamOf.get(id) ?? [])].some((dep) => zone.members.has(dep) && !done.has(dep) && !placed.has(dep))
        ) {
          continue;
        }
        order.push(id);
        placed.add(id);
        grew = true;
      }
    }
    // A cycle would leave every item looking successful to the End, which
    // could send empty text to a writer in place of the missing values.
    const blocked = [...zone.members].filter((id) => !done.has(id) && !placed.has(id));
    if (blocked.length) {
      for (const id of blocked) {
        fail(id, NEVER_RUNNABLE);
        done.add(id);
      }
      failZone(NEVER_RUNNABLE);
      return;
    }
    const word: "Row" | "Item" = itemWord(graph, forEachId) === "row" ? "Row" : "Item";
    const run: ZoneRun = { items: Array.from({ length: items.length }, () => undefined), stopped: false };
    const omitted = new Set<number>();
    zoneRuns.set(forEachId, run);
    hooks?.onNodeStart?.(forEachId);

    // A node the zone holds is read from the item's own outputs alone, as the
    // End reads it: an output it left out stays absent, never falling through
    // to the shared map, where another item may have just put its own.
    const valueIn = (item: ItemRun, edge: FlowEdgeInstance) =>
      (zone.members.has(edge.source) || edge.source === forEachId ? item.outputs : outputs).get(edge.source)?.[
        edge.sourcePort
      ];

    // Nodes that go in list order: an item waits at one until every earlier
    // item is past it. Items start in that order, so none waits for an item
    // that hasn't started.
    const inOrder = order.filter((id) => definitionOf(nodesById.get(id)?.type ?? "", registry)?.inOrder);
    const past = new Map<string, Promise<unknown>>();
    function takeTurns(): Map<string, { comes: Promise<unknown>; pass: () => void }> {
      return new Map(
        inOrder.map((id) => {
          const comes = past.get(id) ?? Promise.resolve();
          let pass = () => {};
          const passed = new Promise<void>((resolve) => {
            pass = resolve;
          });
          past.set(
            id,
            comes.then(() => passed),
          );
          return [id, { comes, pass }];
        }),
      );
    }

    // One item through the zone's nodes. True when a Generate node ran for
    // it rather than being answered from memory.
    async function runItem(index: number): Promise<boolean> {
      const turns = takeTurns();
      try {
        return await runNodes(index, turns);
      } finally {
        for (const { pass } of turns.values()) pass();
      }
    }

    async function runNodes(index: number, turns: ReturnType<typeof takeTurns>): Promise<boolean> {
      const item: ItemRun = {
        outputs: new Map(),
        errors: new Map(),
        reasons: new Map(),
        fingerprints: new Map(),
        done: false,
      };
      run.items[index] = item;
      item.outputs.set(forEachId, {
        item: { type: "object", value: items[index] },
        index: { type: "number", value: index + 1 },
      });
      // A node's own failure shows on it, named by its row; one that only
      // follows a failure upstream drops the item without saying so twice.
      let failedFirst: string | undefined;
      const failed = (id: string, { reason, message }: Failure, shown: boolean) => {
        failedFirst ??= id;
        item.errors.set(id, message);
        item.reasons.set(id, reason);
        if (shown && !errors.has(id)) fail(id, { reason, message: `${word} ${index + 1}: ${message}` });
      };
      let generated = false;
      const bypass = new Set<string>();
      for (const id of order) {
        if (bypass.has(id)) continue;
        const node = nodesById.get(id) as FlowNodeInstance;
        const turn = turns.get(id);
        if (turn && !failedFirst) await turn.comes;
        if (context.signal?.aborted) {
          failed(id, stopped(context.signal), false);
          continue;
        }
        const failedUpstream = [...(upstreamOf.get(id) ?? [])].find((dep) => item.errors.has(dep));
        if (failedUpstream) {
          failed(id, upstream(failedUpstream), false);
          continue;
        }
        // A failed item's other nodes yet to start never do: a branch beside
        // the failure would still write for an item the End drops.
        if (failedFirst) {
          failed(id, itemStopped(failedFirst), false);
          continue;
        }
        const executor = executorOf(node.type, registry);
        const edges = incoming.get(id) ?? [];
        const unrunnable = executor ? missingPort(node, edges, nodesById, registry) : unknownType(node);
        const gathered = unrunnable ? undefined : gatherInputs(node, edges, (edge) => valueIn(item, edge), registry);
        if (!executor || !gathered || gathered.mismatch) {
          failed(id, unrunnable ?? mismatched(gathered?.mismatch ?? ""), true);
          hooks?.onNodeFinish?.(id, progress(), index);
          continue;
        }
        const { inputs } = gathered;
        const definition = definitionOf(node.type, registry);
        const fingerprint = remembered(node, inputs, definition);
        const held = fingerprint && isHeld(node, context) ? recall?.(id, fingerprint) : undefined;
        if (held && fingerprint) {
          item.outputs.set(id, held);
          item.fingerprints.set(id, fingerprint);
          outputs.set(id, held);
          fingerprints.set(id, fingerprint);
          context.report?.(id, [HELD]);
          hooks?.onNodeFinish?.(id, progress(), index);
          continue;
        }
        hooks?.onNodeStart?.(id, index);
        // A generation that found its own result on disk spent nothing, so
        // it counts for none, as one answered from memory does.
        const given = contextFor(id);
        let reusedOnly: boolean | undefined;
        const watched: NodeExecutionContext = {
          ...given,
          spent: (nodeId, spend) => {
            reusedOnly = (reusedOnly ?? true) && spend.reused;
            given.spent?.(nodeId, spend);
          },
        };
        try {
          const result = await executor(node, inputs, watched, wired.get(id) ?? new Set());
          if (node.type === "selectItem" && result.selected?.type === "boolean" && !result.selected.value) {
            for (const next of itemConsumers(graph, id)) bypass.add(next);
            if (zone.end && bypass.has(zone.end)) omitted.add(index);
          }
          item.outputs.set(id, result);
          outputs.set(id, result);
          if (fingerprint) {
            item.fingerprints.set(id, fingerprint);
            fingerprints.set(id, fingerprint);
          }
          if (definition?.category === "AI" && reusedOnly !== true) generated = true;
        } catch (error) {
          if (context.signal?.aborted) failed(id, stopped(context.signal), false);
          else {
            failed(id, thrown(error), true);
            const need = setupNeedOf(error);
            if (need && !needs.has(id)) needs.set(id, need);
          }
        } finally {
          turn?.pass();
          hooks?.onNodeFinish?.(id, progress(), index);
        }
      }
      item.done = true;
      return generated;
    }

    // Rows go one at a time until one generates, then the user sees it
    // before the rest start; without a Generate node they go side by side
    // from the first. With no one to ask, the rest go on.
    let next = 0;
    const generators = order.filter((id) => definitionOf(nodesById.get(id)?.type ?? "", registry)?.category === "AI");
    if (generators.length > 0) {
      let generated = false;
      while (!generated && next < items.length && !context.signal?.aborted) generated = await runItem(next++);
      if (generated && next < items.length && !context.signal?.aborted && context.confirmRest) {
        const made = run.items[next - 1]?.outputs;
        const files = generators.flatMap((id) => {
          const path = made?.get(id)?.path;
          return path?.type === "text" && path.value ? [path.value] : [];
        });
        const ask = { forEach: forEachId, done: next, rest: items.length - next, word, files };
        run.stopped = !(await context.confirmRest(ask));
      }
    }
    if (!run.stopped) {
      const worker = async () => {
        while (next < items.length && !context.signal?.aborted) await runItem(next++);
      };
      await Promise.all(Array.from({ length: Math.min(ITEMS_AT_ONCE, items.length - next) }, worker));
    }

    // The zone's nodes and its For Each show the last item that ran, which
    // is also the item a Generate of one of them runs on.
    const last = run.items.findLast((item) => item !== undefined);
    for (const id of order) {
      const shown = last?.outputs.get(id);
      if (shown) outputs.set(id, shown);
      else if (omitted.size) outputs.delete(id);
      const fingerprint = last?.fingerprints.get(id);
      if (fingerprint) fingerprints.set(id, fingerprint);
      if (context.signal?.aborted && !outputs.has(id) && !errors.has(id)) fail(id, stopped(context.signal));
      done.add(id);
    }
    const forEachOutputs = last?.outputs.get(forEachId);
    if (forEachOutputs) outputs.set(forEachId, forEachOutputs);
    done.add(forEachId);
    if (run.stopped) context.report?.(forEachId, [`Stopped after ${word.toLowerCase()} ${next}`]);
    hooks?.onNodeFinish?.(forEachId, progress());
    settleEnd(zone, run, items.length, word, omitted);
  }

  // The End collects each finished item's values into lists, in item order.
  // A failed item gives nothing to any list, so the lists stay aligned. An
  // empty list gives each slot its value for no items and runs on, as an
  // empty Table's rows do without a zone; only a list whose every item
  // failed gives nothing, and what the End feeds is skipped.
  function settleEnd(zone: FlowZone, run: ZoneRun, total: number, word: string, omitted: Set<number>): void {
    const end = zone.end;
    if (end === undefined || done.has(end)) return;
    done.add(end);
    if (context.signal?.aborted) {
      fail(end, stopped(context.signal));
      return;
    }
    if (run.stopped) {
      skipped.set(end, zone.forEach);
      skipDownstream(end, zone.forEach);
      return;
    }
    const endNode = nodesById.get(end) as FlowNodeInstance;
    const edges = incoming.get(end) ?? [];
    const finishEnd = (reason?: Failure) => {
      if (reason) fail(end, reason);
      hooks?.onNodeFinish?.(end, progress());
    };
    const unrunnable = zoneProblem(end) ?? unrunnableHalf(endNode);
    if (unrunnable) {
      finishEnd(unrunnable);
      return;
    }
    const spec = definitionOf(endNode.type, registry)?.slotGroups?.find((group) => group.kind === "collect");
    if (!spec) {
      finishEnd({ reason: "node", message: "For Each End has no collection slots." });
      return;
    }
    const finished: number[] = [];
    const failed: number[] = [];
    run.items.forEach((item, index) => {
      if (omitted.has(index) && !item?.errors.size) return;
      if (item && item.errors.size === 0) finished.push(index);
      else if (item) failed.push(index);
    });
    const lists: Record<string, PortValue> = {};
    const unsummed = new Map<string, string>();
    for (const edge of edges) {
      const slot = slotNumber(spec, edge.targetPort);
      if (slot === undefined) continue;
      const values: string[] = [];
      for (const index of finished) {
        const item = run.items[index] as ItemRun;
        const owned = zone.members.has(edge.source) || edge.source === zone.forEach;
        const value = (owned ? item.outputs.get(edge.source) : outputs.get(edge.source))?.[edge.sourcePort];
        if (value && value.type !== "text") {
          finishEnd(
            mismatched(`${edge.source}.${edge.sourcePort} (${value.type}) is wired to ${edge.targetPort} (text)`),
          );
          return;
        }
        values.push(value?.type === "text" ? value.value : "");
      }
      const port = spec.outputId(slot);
      const collect = forEachEndCollect(spec, endNode.config, slot);
      if (collect === "join") lists[port] = { type: "text", value: values.join("") };
      else if (collect === "last") lists[port] = { type: "text", value: values.at(-1) ?? "" };
      else if (collect === "list") lists[port] = { type: "object", value: values };
      else {
        const named = endNode.config[spec.configKey(slot)];
        const name = (typeof named === "string" && named.trim()) || edge.targetPort;
        const sum = sumOf(values, finished, failed, word.toLowerCase(), name);
        if (typeof sum === "string") unsummed.set(port, sum);
        else lists[port] = sum;
      }
    }
    context.report?.(end, [itemsLine(word.toLowerCase(), total, failed)]);
    if (finished.length === 0 && total > 0) {
      skipDownstream(end, end);
      finishEnd();
      return;
    }
    outputs.set(end, lists);
    if (unsummed.size > 0) failedOutputs.set(end, unsummed);
    finishEnd();
  }

  // Why a node can't run though all it waits on finished: a wire into it,
  // or into a zone it opens, from an output its node failed to give while
  // giving the rest.
  function failedFeed(ids: readonly string[]): Failure | undefined {
    for (const id of ids) {
      for (const edge of incoming.get(id) ?? []) {
        const reason = failedOutputs.get(edge.source)?.get(edge.sourcePort);
        if (reason) return { reason: "upstream", message: `upstream node "${edge.source}" failed: ${reason}` };
      }
    }
    return undefined;
  }

  let progressed = true;
  while (progressed) {
    progressed = false;
    // A failed lead ends the run with nothing else started, so no node is
    // reported failed for a node it doesn't take a wire from.
    if (leads !== undefined && errors.has(leads)) break;
    for (const node of graph.nodes) {
      if (done.has(node.id) || ownedBy.has(node.id)) continue;
      const waits = leads !== undefined && node.id !== leads && !feedsLead.has(node.id);
      if (waits && (!done.has(leads) || errors.has(leads))) continue;
      const zone = zones.get(node.id);
      const deps = zone ? (waitsOn.get(node.id) ?? new Set<string>()) : (upstreamOf.get(node.id) ?? new Set<string>());
      if ([...deps].some((depId) => !done.has(depId))) continue; // still waiting on an upstream node

      progressed = true;
      // A stopped run starts nothing further. Each remaining node fails with
      // the reason rather than reading as "upstream failed", which would
      // point at a node that never went wrong.
      if (context.signal?.aborted) {
        fail(node.id, stopped(context.signal));
        done.add(node.id);
        if (zone) settleOwned(zone, stopped(context.signal));
        continue;
      }
      const failedUpstream = [...deps].find((depId) => errors.has(depId));
      if (failedUpstream) {
        fail(node.id, upstream(failedUpstream));
        done.add(node.id);
        if (zone) settleOwned(zone, upstream(node.id));
        continue;
      }
      const unfed = failedFeed(zone ? [node.id, ...zone.members, ...(zone.end ? [zone.end] : [])] : [node.id]);
      if (unfed) {
        fail(node.id, unfed);
        done.add(node.id);
        if (zone) settleOwned(zone, unfed);
        continue;
      }
      if (zone) {
        await runZone(zone);
        continue;
      }

      const problem = zoneProblem(node.id);
      const executor = executorOf(node.type, registry);
      if (problem || !executor) {
        fail(node.id, problem ?? unknownType(node));
        done.add(node.id);
        continue;
      }

      const missing = missingPort(node, incoming.get(node.id) ?? [], nodesById, registry);
      if (missing) {
        fail(node.id, missing);
        done.add(node.id);
        continue;
      }

      const { inputs, mismatch } = gatherInputs(
        node,
        incoming.get(node.id) ?? [],
        (edge) => outputs.get(edge.source)?.[edge.sourcePort],
        registry,
      );
      if (mismatch) {
        fail(node.id, mismatched(mismatch));
        done.add(node.id);
        continue;
      }

      const fingerprint = remembered(node, inputs, definitionOf(node.type, registry));
      const held = fingerprint && isHeld(node, context) ? recall?.(node.id, fingerprint) : undefined;
      if (held && fingerprint) {
        outputs.set(node.id, held);
        fingerprints.set(node.id, fingerprint);
        context.report?.(node.id, [HELD]);
        hooks?.onNodeFinish?.(node.id, progress());
        done.add(node.id);
        continue;
      }

      hooks?.onNodeStart?.(node.id);
      try {
        const result = await executor(node, inputs, contextFor(node.id), wired.get(node.id) ?? new Set());
        outputs.set(node.id, result);
        skipChoice(node, result);
        if (fingerprint) fingerprints.set(node.id, fingerprint);
      } catch (error) {
        if (context.signal?.aborted) fail(node.id, stopped(context.signal));
        else {
          fail(node.id, thrown(error));
          const need = setupNeedOf(error);
          if (need) needs.set(node.id, need);
        }
      } finally {
        hooks?.onNodeFinish?.(node.id, progress());
      }
      done.add(node.id);
    }
  }

  // Anything still not done after the scan stopped making progress is part
  // of a cycle (or depends on one) — mark it rather than silently skipping.
  if (leads === undefined || !errors.has(leads)) {
    for (const node of graph.nodes) {
      if (!done.has(node.id)) fail(node.id, NEVER_RUNNABLE);
    }
  }

  return progress();
}
