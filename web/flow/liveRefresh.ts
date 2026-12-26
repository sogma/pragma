// Refreshes the cards that show a value once an edit settles, with no run
// (docs/protocol.md, Execution). It runs only what planRefresh allows, asks
// for no grant and logs nothing: what needs either waits for Run.
//
// A Generate card's open Prompt section shows what the node's wires bring, so
// a pass runs the nodes they come from and never the Generate, which would
// call its model.
//
// One pass goes at a time, and an edit made meanwhile starts the next as it
// ends: a canvas can take longer to draw than the pauses in typing.
import { APPLET_NODE_TYPE } from "../../src/protocol/appletNode.ts";
import {
  analyzeFlow,
  type FlowAnalysis,
  planRefresh,
  prepareRun,
  type RefreshPlan,
  upstreamGraph,
} from "../../src/protocol/flowCompile.ts";
import { capabilityDigest } from "../../src/protocol/flowFile.ts";
import { type RunResult, runPrepared } from "../../src/protocol/flowRuntime.ts";
import { holdsGrant } from "../../src/protocol/folderGrants.ts";
import { LOAD_CANVAS_NODE_TYPE } from "../../src/protocol/loadCanvasNode.ts";
import { rowPlace } from "../../src/protocol/rowPlaces.ts";
import type { FlowCapabilityDeclaration, FlowEdgeInstance, FlowGraph } from "../../src/protocol/types.ts";
import type { FlowFileResponse } from "../core/apiClient.ts";
import type { FileWork, Work } from "../services/fileWork.ts";
import { createLiveAppletCalls, type LiveAppletCalls } from "./appletCalls.ts";
import { createFlowContext } from "./browserEnvironment.ts";
import { promptCapability } from "./flowPermissions.ts";
import type { NodeCards } from "./nodeCard.ts";
import { promptWires } from "./promptSection.ts";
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
  cards: Pick<
    NodeCards,
    | "refreshes"
    | "showsPrompt"
    | "clearRunState"
    | "showRunResult"
    | "showPrompt"
    | "followInputs"
    | "emptyResults"
    | "showNote"
  >;
  fileWork: Pick<FileWork, "start">;
}

type OpenFlow = NonNullable<ReturnType<LiveRefreshDeps["flow"]>>;

// The source of a value the graph may no longer give: it matches none, so the
// next pass computes the card again.
const UNKNOWN = "";

// The source of a Prompt section whose prompt has yet to come.
const NO_PROMPT = "no prompt";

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
  // The open Flow's Applets, kept loaded from one refresh to the next.
  let applets: { flowPath: string; calls: LiveAppletCalls } | undefined;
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
    const prompts = promptsIn(analysis);
    const asked = graph.nodes.map((node) => node.id).filter((id) => deps.cards.refreshes(id));
    const feeding = [...prompts.values()].flat().map((wire) => wire.source);
    const nodeIds = [...new Set([...asked, ...feeding])];
    return { analysis, prompts, plan: planRefresh(analysis, nodeIds, deps.memory(flowPath).outputs) };
  }

  // The open Prompt sections, each by its node with the wires it shows. A
  // node in a For Each zone keeps the item a run left it, as its card does.
  function promptsIn({ graph, leftOut, zones }: FlowAnalysis): Map<string, FlowEdgeInstance[]> {
    const inZone = new Set([...zones.values()].flatMap((zone) => [...zone.members]));
    const open = graph.nodes.filter(({ id }) => deps.cards.showsPrompt(id) && !leftOut.has(id) && !inZone.has(id));
    return new Map(open.map((node) => [node.id, promptWires(graph, node)]));
  }

  // Everything a Prompt section shows comes from, a wire at a time. One that
  // waits for a run counts as nothing until its node gives something.
  function promptSource(analysis: FlowAnalysis, plan: RefreshPlan, wires: readonly FlowEdgeInstance[]): string {
    const came = wires.filter(
      ({ source, sourcePort }) => plan.ready.includes(source) || plan.given.get(source)?.[sourcePort] !== undefined,
    );
    if (!came.some((wire) => wire.targetPort === "prompt")) return NO_PROMPT;
    return came
      .map((wire) => `${wire.targetPort} ${wire.sourcePort} ${sourceOf(analysis, plan.given, wire.source)}`)
      .join("\n");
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

  // What a card shows comes from the node's own settings too, except an
  // Applet's: its card shows its inputs, and one that saves its state as they
  // arrive would be due again each time.
  function cardSource(analysis: FlowAnalysis, given: ReadonlyMap<string, object>, nodeId: string): string {
    if (analysis.nodesById.get(nodeId)?.type !== APPLET_NODE_TYPE) return sourceOf(analysis, given, nodeId);
    return analysis.graph.edges
      .filter((edge) => edge.target === nodeId)
      .map((edge) => `${edge.targetPort} ${edge.sourcePort} ${sourceOf(analysis, given, edge.source)}`)
      .join("\n");
  }

  function appletCalls(flowPath: string): LiveAppletCalls {
    if (applets?.flowPath !== flowPath) {
      applets?.calls.dispose();
      applets = { flowPath, calls: createLiveAppletCalls(flowPath) };
    }
    return applets.calls;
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
    const { analysis, prompts, plan } = planFor(flowPath, graph);
    const held = new Set([...holds].flatMap((hold) => (hold.flowPath === flowPath ? [...hold.pending] : [])));
    const isCanvas = (id: string) => analysis.nodesById.get(id)?.type === LOAD_CANVAS_NODE_TYPE;
    const wired = new Set(graph.edges.map((edge) => edge.target));
    const { refreshes } = deps.cards;
    const emptied = plan.waiting.filter((id) => refreshes(id) && shownFrom.has(id) && !held.has(id) && !isCanvas(id));
    const targets = new Map<string, string>();
    for (const id of plan.ready.filter(refreshes)) {
      if (held.has(id) || (!wired.has(id) && !shownFrom.has(id))) continue;
      if (!wired.has(id) && !isCanvas(id)) {
        emptied.push(id);
        continue;
      }
      const source = cardSource(analysis, plan.given, id);
      if (shownFrom.get(id) !== source) targets.set(id, source);
    }
    const duePrompts = [...prompts].flatMap(([id, wires]) => {
      const source = promptSource(analysis, plan, wires);
      return held.has(id) || shownFrom.get(id) === source ? [] : [{ id, wires, source }];
    });
    return { analysis, plan, held, emptied, targets, duePrompts };
  }

  async function refresh(flow: OpenFlow, signal: AbortSignal): Promise<void> {
    const flowPath = flow.file.path;
    const { emptied, targets: due, duePrompts: promptsDue } = workFor(flowPath, deps.graph());
    for (const id of emptied) shownFrom.delete(id);
    if (emptied.length > 0) {
      deps.cards.clearRunState(emptied);
      deps.cards.followInputs(new Map(), emptied);
    }
    for (const { id, source } of promptsDue) {
      if (source !== NO_PROMPT) continue;
      deps.cards.showPrompt(id, undefined);
      shownFrom.set(id, source);
    }
    if (due.size === 0 && promptsDue.every((prompt) => prompt.source === NO_PROMPT)) return;
    work ??= deps.fileWork.start("Updating", flowPath);

    // The host checks each read against the Flow on disk. An edit made while
    // it is written goes with it, so the graph is read again after.
    if (!(await deps.flushSave(flowPath)) || signal.aborted || deps.paused()) return;
    const { analysis, plan, held, targets, duePrompts } = workFor(flowPath, structuredClone(deps.graph()));
    const memory = deps.memory(flowPath);
    const came = duePrompts.filter(({ source }) => source !== NO_PROMPT);
    const shown = came.flatMap(({ wires }) => wires);
    const prepared = prepareRun(analysis, {
      flowPath,
      target: {
        kind: "refresh",
        nodeIds: [...targets.keys(), ...shown.map((wire) => wire.source)],
        last: memory.outputs,
        shown,
      },
    });
    // Nothing to run where every wire comes from a result already made.
    const ran = prepared && (await runPrepared(prepared, contextOf(flow, memory, signal)));
    if (signal.aborted) return;
    if (ran) {
      memory.record(ran, prepared.given);
      const nodes = prepared.graph.nodes
        .map((node) => node.id)
        .filter((id) => !prepared.given.has(id) && !held.has(id));
      const failed = nodes.filter((id) => !ran.outputs.has(id));
      const isApplet = (id: string) => analysis.nodesById.get(id)?.type === APPLET_NODE_TYPE;
      deps.cards.showRunResult(
        ran,
        nodes.filter((id) => ran.outputs.has(id) && !isApplet(id)),
      );
      deps.cards.followInputs(ran.outputs, nodes.filter(isApplet));
      deps.cards.emptyResults(failed);
      for (const id of nodes) deps.cards.showNote(id, noteFor(ran, id));
      for (const [id, source] of targets) shownFrom.set(id, ran.outputs.has(id) ? source : UNKNOWN);
    }

    const outputs = new Map([...plan.given, ...(ran?.outputs ?? [])]);
    const gave = ({ source, sourcePort }: FlowEdgeInstance) => outputs.get(source)?.[sourcePort] !== undefined;
    for (const { id, wires, source } of came) {
      const prompt = wires.some((wire) => wire.targetPort === "prompt" && gave(wire));
      deps.cards.showPrompt(id, prompt ? outputs : undefined);
      const failed = wires.some((wire) => plan.ready.includes(wire.source) && !gave(wire));
      shownFrom.set(id, failed ? UNKNOWN : source);
    }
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
      applets: appletCalls(flowPath),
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
      if (!deps.cards.refreshes(nodeId) && !deps.cards.showsPrompt(nodeId)) return;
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
          applets?.calls.retry(nodeIds);
          // The run's results stand until something they came from changes.
          const { analysis, prompts, plan } = planFor(flowPath, deps.graph());
          for (const id of nodeIds.filter((each) => deps.cards.refreshes(each))) {
            const stands = edits === started && hold.shown.has(id) && plan.ready.includes(id);
            shownFrom.set(id, stands ? cardSource(analysis, plan.given, id) : UNKNOWN);
          }
          for (const [id, wires] of prompts) {
            if (!nodeIds.includes(id)) continue;
            const stands = edits === started && hold.shown.has(id);
            shownFrom.set(id, stands ? promptSource(analysis, plan, wires) : UNKNOWN);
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
      applets?.calls.dispose();
      applets = undefined;
      shownFrom.clear();
    },
  };
}
