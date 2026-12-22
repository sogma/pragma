// Refreshes the cards that show a value once an edit settles, with no run
// (docs/protocol.md, Execution). It runs only what planRefresh allows, asks
// for no grant and logs nothing: what needs either waits for Run.
//
// One pass goes at a time, and an edit made meanwhile starts the next as it
// ends: a canvas can take longer to draw than the pauses in typing.
import {
  analyzeFlow,
  type FlowAnalysis,
  planRefresh,
  prepareRun,
  upstreamGraph,
} from "../../src/protocol/flowCompile.ts";
import { capabilityDigest } from "../../src/protocol/flowFile.ts";
import { type RunResult, runPrepared } from "../../src/protocol/flowRuntime.ts";
import { holdsGrant } from "../../src/protocol/folderGrants.ts";
import { LOAD_CANVAS_NODE_TYPE } from "../../src/protocol/loadCanvasNode.ts";
import { rowPlace } from "../../src/protocol/rowPlaces.ts";
import type { FlowCapabilityDeclaration, FlowGraph } from "../../src/protocol/types.ts";
import type { FlowFileResponse } from "../core/apiClient.ts";
import type { FileWork, Work } from "../services/fileWork.ts";
import { createFlowContext } from "./browserEnvironment.ts";
import { promptCapability } from "./flowPermissions.ts";
import type { NodeCards } from "./nodeCard.ts";
import type { FlowRunMemory } from "./runMemory.ts";

/** How long the graph rests before its cards refresh. */
export const REFRESH_DELAY_MS = 300;

const NEEDS_PERMISSION = "Needs permission. Run asks for it.";

export interface LiveRefreshDeps {
  flow(): { file: FlowFileResponse; grantedCapabilities: ReadonlySet<string> } | undefined;
  graph(): FlowGraph;
  // While true nothing refreshes: a locked Flow, a change under review, or
  // App mode, which shows a run's results.
  paused(): boolean;
  // Writes what is queued for the Flow, and nothing when nothing is.
  flushSave(path: string): Promise<boolean>;
  memory(flowPath: string): FlowRunMemory;
  pickedImages: ReadonlyMap<string, { mediaType: string; data: string; name: string }>;
  cards: Pick<NodeCards, "refreshes" | "clearRunState" | "showRunResult" | "emptyResults" | "showNote">;
  fileWork: Pick<FileWork, "start">;
}

type OpenFlow = NonNullable<ReturnType<LiveRefreshDeps["flow"]>>;

// The source of a value the graph may no longer give: it matches none, so the
// next pass computes the card again.
const UNKNOWN = "";

/** A run's hold on the cards it is about to show a result on. */
export interface RunHold {
  // The run showed this node's result, or its failure.
  shown(nodeId: string): void;
  // Called once the run's results are remembered.
  ended(): void;
}

export interface LiveRefresh {
  // The graph changed, or an image was picked from the computer.
  changed(): void;
  // What held the cards back may be gone: a grant was given, or App mode left.
  retry(): void;
  // A card, or a box on it that shows a result, was built, showing nothing yet.
  drawn(nodeId: string): void;
  // A run starts with these nodes: no refresh draws on their cards until it
  // has.
  runStarting(flowPath: string, nodeIds: readonly string[]): RunHold;
  // The view shows another Flow, or none.
  stop(): void;
}

export function createLiveRefresh(deps: LiveRefreshDeps): LiveRefresh {
  // What each card's value was computed from, by node id. A card not listed
  // shows none, and one that failed is listed as unknown, so the next edit
  // tries it again.
  const shownFrom = new Map<string, string>();
  const holds = new Set<{ flowPath: string; pending: Set<string>; shown: Set<string> }>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: AbortController | undefined;
  let again = false;
  // The status bar's spinner, on from the first pass that computes a card
  // until none is due, so it never blinks between two while the user types.
  let work: Work | undefined;
  // Counts edits and Flows opened, so a run can tell whether the graph is
  // still the one it started on. An Int a run moves on counts for neither.
  let edits = 0;
  // A result or a picked image by identity, never by its bytes: one picture
  // can hold megabytes.
  const versions = new WeakMap<object, number>();
  let nextVersion = 1;
  const versionOf = (value: object): number => {
    const known = versions.get(value) ?? nextVersion++;
    versions.set(value, known);
    return known;
  };

  function schedule(): void {
    clearTimeout(timer);
    timer = setTimeout(() => void pass(), REFRESH_DELAY_MS);
  }

  function planFor(flowPath: string, graph: FlowGraph) {
    const analysis = analyzeFlow(graph);
    const asked = graph.nodes.map((node) => node.id).filter((id) => deps.cards.refreshes(id));
    return { analysis, plan: planRefresh(analysis, asked, deps.memory(flowPath).outputs) };
  }

  // Everything a card's value comes from but the files it reads.
  function sourceOf({ graph }: FlowAnalysis, given: ReadonlyMap<string, object>, nodeId: string): string {
    const part = upstreamGraph(graph, nodeId, new Set(given.keys()));
    const nodes = part.nodes.map((node) => (given.has(node.id) ? { ...node, config: {} } : node));
    const brought = part.nodes.flatMap(({ id }) => {
      const value = given.get(id) ?? deps.pickedImages.get(id);
      return value ? [`${id}:${versionOf(value)}`] : [];
    });
    return `${capabilityDigest({ nodes, edges: part.edges })} ${brought.join(" ")}`;
  }

  async function pass(): Promise<void> {
    timer = undefined;
    const flow = deps.flow();
    if (!flow || deps.paused()) return settle();
    if (current) {
      again = true;
      return;
    }
    const controller = new AbortController();
    current = controller;
    again = false;
    try {
      await refresh(flow, controller.signal);
    } catch (error) {
      console.error("Couldn't refresh the Flow's cards", error);
    } finally {
      if (current === controller) {
        current = undefined;
        if (again) void pass();
        else settle();
      }
    }
  }

  function settle(): void {
    if (timer !== undefined) return;
    work?.end();
    work = undefined;
  }

  // Which cards show a value the graph no longer gives, and what each gives
  // now. With no wire a card has nothing to show, but a Load Canvas whose last
  // wire went draws its saved picture again.
  function workFor(flowPath: string, graph: FlowGraph) {
    const { analysis, plan } = planFor(flowPath, graph);
    const held = new Set([...holds].flatMap((hold) => (hold.flowPath === flowPath ? [...hold.pending] : [])));
    const isCanvas = (id: string) => analysis.nodesById.get(id)?.type === LOAD_CANVAS_NODE_TYPE;
    const wired = new Set(graph.edges.map((edge) => edge.target));
    const emptied = plan.waiting.filter((id) => shownFrom.has(id) && !held.has(id) && !isCanvas(id));
    const targets = new Map<string, string>();
    for (const id of plan.ready) {
      if (held.has(id) || (!wired.has(id) && !shownFrom.has(id))) continue;
      if (!wired.has(id) && !isCanvas(id)) {
        emptied.push(id);
        continue;
      }
      const source = sourceOf(analysis, plan.given, id);
      if (shownFrom.get(id) !== source) targets.set(id, source);
    }
    return { analysis, held, emptied, targets };
  }

  async function refresh(flow: OpenFlow, signal: AbortSignal): Promise<void> {
    const flowPath = flow.file.path;
    const { emptied, targets: due } = workFor(flowPath, deps.graph());
    for (const id of emptied) shownFrom.delete(id);
    if (emptied.length > 0) deps.cards.clearRunState(emptied);
    if (due.size === 0) return;
    work ??= deps.fileWork.start("Updating", flowPath);

    // The host checks each read against the Flow on disk. An edit made while
    // it is written goes with it, so the graph is read again after.
    if (!(await deps.flushSave(flowPath)) || signal.aborted || deps.paused()) return;
    const { analysis, held, targets } = workFor(flowPath, structuredClone(deps.graph()));
    const memory = deps.memory(flowPath);
    const prepared = prepareRun(analysis, {
      flowPath,
      target: { kind: "refresh", nodeIds: [...targets.keys()], last: memory.outputs },
    });
    if (!prepared) return;
    const ran = await runPrepared(prepared, contextOf(flow, memory, signal));
    if (signal.aborted) return;
    memory.record(ran, prepared.given);

    const nodes = prepared.graph.nodes.map((node) => node.id).filter((id) => !prepared.given.has(id) && !held.has(id));
    const failed = nodes.filter((id) => !ran.outputs.has(id));
    deps.cards.showRunResult(
      ran,
      nodes.filter((id) => ran.outputs.has(id)),
    );
    deps.cards.emptyResults(failed);
    for (const id of nodes) deps.cards.showNote(id, noteFor(ran, id));
    for (const [id, source] of targets) shownFrom.set(id, ran.outputs.has(id) ? source : UNKNOWN);
  }

  // Why a node gave nothing, on its own card alone: what it feeds is only
  // waiting. A node with nothing picked isn't wrong yet, and what the graph
  // gets wrong its card says already.
  function noteFor(ran: RunResult, id: string): string | undefined {
    return ran.reasons.get(id) === "node" ? ran.errors.get(id) : undefined;
  }

  function contextOf(flow: OpenFlow, memory: FlowRunMemory, signal: AbortSignal) {
    const flowPath = flow.file.path;
    const granted = (capability: FlowCapabilityDeclaration): boolean =>
      holdsGrant(flow.grantedCapabilities, promptCapability(capability, flowPath).key);
    const ensureCapability = async (capability: FlowCapabilityDeclaration): Promise<boolean> => {
      if (granted(capability)) return true;
      throw new Error(NEEDS_PERMISSION);
    };
    const context = createFlowContext({
      flowPath,
      pickedImages: new Map(deps.pickedImages),
      ensureCapability,
      ensureCapabilities: async (needs) => needs.every(granted),
      beginLlmActivity: () => {},
      endLlmActivity: () => {},
      generations: { log: () => {}, warned: () => {} },
      signal,
      lastRow: (id) => {
        const row = memory.outputs(id)?.row;
        return row?.type === "object" ? rowPlace(row.value) : undefined;
      },
    });
    // A run refuses to start over one unreadable file. Here each card stands
    // alone, so a bad branch never stops the others.
    return { ...context, checkDependencies: undefined };
  }

  function changed(): void {
    edits++;
    schedule();
  }

  return {
    changed,
    retry: schedule,
    drawn(nodeId) {
      if (!deps.cards.refreshes(nodeId)) return;
      shownFrom.delete(nodeId);
      for (const hold of holds) hold.shown.delete(nodeId);
      schedule();
    },
    runStarting(flowPath, nodeIds) {
      const started = edits;
      const hold = { flowPath, pending: new Set(nodeIds), shown: new Set<string>() };
      holds.add(hold);
      // A pass under way would show, and remember, values older than the
      // run's: a random pick above all.
      if (current) {
        current.abort();
        again = true;
      }
      return {
        shown(nodeId) {
          hold.pending.delete(nodeId);
          hold.shown.add(nodeId);
          if (edits !== started) schedule();
        },
        ended() {
          holds.delete(hold);
          if (deps.flow()?.file.path !== flowPath) return;
          // The run's results stand until something they came from changes.
          const { analysis, plan } = planFor(flowPath, deps.graph());
          for (const id of nodeIds.filter((each) => deps.cards.refreshes(each))) {
            const stands = edits === started && hold.shown.has(id) && plan.ready.includes(id);
            shownFrom.set(id, stands ? sourceOf(analysis, plan.given, id) : UNKNOWN);
          }
          schedule();
        },
      };
    },
    stop() {
      edits++;
      clearTimeout(timer);
      timer = undefined;
      current?.abort();
      current = undefined;
      again = false;
      settle();
      shownFrom.clear();
    },
  };
}
