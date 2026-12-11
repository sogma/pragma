// The canvas's Run, started from the toolbar, App mode's Run item or a
// node's Generate. Runs go side by side, each on a snapshot of the Flow
// saved as it starts: it shows each node's result as that node finishes,
// unless a newer run has reached the node, and moves on a node's value once
// the node has run (docs/protocol.md, Execution).
//
// A cancelled run shows nothing more, and cancels the async jobs it started.
import { upstreamGraph } from "../../src/protocol/flowActions.ts";
import type { PortValue } from "../../src/protocol/flowExecutors.ts";
import {
  FLOW_NODE_REGISTRY,
  moveOnAfterRun,
  nodesLeftOut,
  runCapabilities,
  writeTake,
} from "../../src/protocol/flowNodes.ts";
import { type RunHooks, type RunResult, runFlow } from "../../src/protocol/flowRuntime.ts";
import { type FlowZone, flowZones, itemWord } from "../../src/protocol/flowZones.ts";
import { rowPlace } from "../../src/protocol/rowPlaces.ts";
import {
  type FlowCapabilityDeclaration,
  type FlowGraph,
  type FlowNodeInstance,
  flowCapabilityKey,
} from "../../src/protocol/types.ts";
import { cancelJob, type FlowFileResponse, logRun } from "../core/apiClient.ts";
import { formatVersionPhrase } from "../lib/dom.ts";
import { randomId } from "../lib/randomId.ts";
import { sweep } from "../lib/sweep.ts";
import type { RunAsk } from "../services/capabilityBroker.ts";
import type { AppMode } from "./appMode.ts";
import { confirmRestDialog, createFlowContext } from "./browserEnvironment.ts";
import type { FlowHistory } from "./flowHistory.ts";
import { withColumnsShown } from "./flowPermissions.ts";
import type { FlowSaves } from "./flowSaves.ts";
import type { NodeCards } from "./nodeCard.ts";
import { createRunMemory, type FlowRunMemory } from "./runMemory.ts";
import type { FlowViewDeps } from "./xyflowAdapter.ts";
import type { Zones, ZoneView } from "./zones.ts";

/** One run going, as the Tools tab lists it. */
export interface CanvasRunInfo {
  id: number;
  // Counted per Flow from 1 since the window opened.
  number: number;
  flowPath: string;
  startedAt: number;
  // The async jobs it started, the id each of its starts went with, whether
  // one is starting, and the nodes running in it now, by label.
  jobs: readonly string[];
  starts: readonly string[];
  startingJob: boolean;
  nodes: readonly string[];
  cancel(): void;
}

export interface CanvasRunDeps
  extends Pick<
    FlowViewDeps,
    "modelLists" | "saveNow" | "modelConsole" | "spent" | "documentWritten" | "onRunsChange" | "dialog"
  > {
  // The open Flow, compared by identity once a run ends: node ids repeat
  // across Flows, so a run that ended after the view moved to another moves
  // nothing there.
  flow(): { file: FlowFileResponse } | undefined;
  locked(): boolean;
  graph(): FlowGraph;
  node(nodeId: string): FlowNodeInstance | undefined;
  nodeEls: ReadonlyMap<string, HTMLElement>;
  cards: Pick<NodeCards, "clearRunState" | "showRunResult" | "showGenerating">;
  appMode: Pick<AppMode, "clearResults" | "showResults" | "showConfig" | "isActive" | "showAsk">;
  // Each For Each zone's label: its run's items, stepper and ask.
  zones: Pick<Zones, "show">;
  saves: Pick<FlowSaves, "compose" | "persist">;
  history: Pick<FlowHistory, "settled">;
  remountNodes(nodeIds: readonly string[]): void;
  pickedImages: Map<string, { mediaType: string; data: string; name: string }>;
  ensureCapability(capability: FlowCapabilityDeclaration): Promise<boolean>;
  // A run's grants, asked for together before any node starts.
  ensureCapabilities(needs: readonly FlowCapabilityDeclaration[]): Promise<RunAsk>;
  // A file a run opens to the side, in the group beside the Flow's.
  openToSide(path: string): Promise<void>;
}

/** What a canvas run takes from the group the Flow is open in. */
export type CanvasRunHost = Pick<CanvasRunDeps, "openToSide">;

export interface CanvasRun {
  run(): Promise<void>;
  // A node's Generate (docs/protocol.md, Run result reuse). Pressed again
  // while the run it started goes, it stops that run.
  generate(nodeId: string): Promise<void>;
  // A card drawn afresh glows again while a run is in its node, and its
  // Generate reads Stop again while its run goes.
  restyle(nodeId: string): void;
}

interface RunState {
  id: number;
  number: number;
  flowPath: string;
  startedAt: number;
  jobs: string[];
  starts: string[];
  starting: number;
  // How many of this run's nodes are running, by node id.
  running: Map<string, number>;
  labels: Map<string, string>;
  // The nodes it has reached, by their key in the claims.
  claimed: string[];
  controller: AbortController;
  cancelled: boolean;
  // The node whose Generate started it.
  generating?: string;
}

type Given = Map<string, Record<string, PortValue>>;

// What a node's Generate runs: the node and what feeds it, nothing after it.
// In a For Each zone the For Each is given the item the zone's last run
// ended with, so one item runs, not the whole list, and nothing before the
// For Each runs; before any run reaches the zone, the whole list runs.
function generatePart(graph: FlowGraph, nodeId: string, memory: FlowRunMemory): { part: FlowGraph; known?: Given } {
  const known: Given = new Map();
  for (const [forEach, zone] of flowZones(graph)) {
    const item = zone.members.has(nodeId) ? memory.outputs(forEach) : undefined;
    if (item) known.set(forEach, item);
  }
  return { part: upstreamGraph(graph, nodeId, new Set(known.keys())), ...(known.size > 0 ? { known } : {}) };
}

// Every node `from` feeds, however far: what waits on a zone's End.
function downstreamOf(graph: FlowGraph, from: string): string[] {
  const reached = new Set<string>();
  const pending = [from];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    for (const edge of graph.edges) {
      if (edge.source !== id || reached.has(edge.target)) continue;
      reached.add(edge.target);
      pending.push(edge.target);
    }
  }
  return [...reached];
}

export function createCanvasRun(deps: CanvasRunDeps): CanvasRun {
  // Each Flow's runs, for Generate and Reuse result on repeat. Not reset
  // when the graph clears: every tab switch renders the Flow afresh, and
  // Generate after a glance at another tab still needs them.
  const runMemory = createRunMemory(() => `${deps.modelLists.defaultOf("text")} ${deps.modelLists.defaultEffort()}`);
  const active = new Set<RunState>();
  let nextId = 1;
  const counted = new Map<string, number>();
  // By Flow and node, the runs that reached the node and may still show their
  // result there, oldest first: its card shows the last one's. A run that
  // ends drops the older ones, and a cancelled run drops itself, so an older
  // run never replaces a newer run's result. By Flow, the newest run whose
  // outputs are remembered.
  const claims = new Map<string, number[]>();
  const newestRecorded = new Map<string, number>();
  const nodeKey = (flowPath: string, id: string) => `${flowPath}\n${id}`;
  // By Flow and node, the run a node's Generate started, while it goes.
  const generates = new Map<string, RunState>();
  const showing = (flowPath: string) => deps.flow()?.file.path === flowPath;
  const going = () => [...active].filter((run) => !run.cancelled);

  function report(): void {
    deps.onRunsChange(
      going().map((run) => ({
        id: run.id,
        number: run.number,
        flowPath: run.flowPath,
        startedAt: run.startedAt,
        jobs: [...run.jobs],
        starts: [...run.starts],
        startingJob: run.starting > 0,
        nodes: [...run.running.keys()].map((id) => run.labels.get(id) ?? id),
        cancel: () => cancel(run),
      })),
    );
  }

  // A node glows while any run of the open Flow is in it.
  function glow(id: string): void {
    const path = deps.flow()?.file.path;
    const lit = going().some((run) => run.flowPath === path && (run.running.get(id) ?? 0) > 0);
    deps.nodeEls.get(id)?.classList.toggle("running", lit);
  }

  function syncGenerate(id: string): void {
    const path = deps.flow()?.file.path;
    deps.cards.showGenerating(id, path !== undefined && generates.has(nodeKey(path, id)));
  }

  // A Generate's run, stopped or ended: its button reads Generate again.
  function letGo(run: RunState): void {
    if (run.generating === undefined) return;
    const key = nodeKey(run.flowPath, run.generating);
    if (generates.get(key) !== run) return;
    generates.delete(key);
    syncGenerate(run.generating);
  }

  function release(run: RunState, keep: (id: number) => boolean): void {
    for (const key of run.claimed) claims.set(key, (claims.get(key) ?? []).filter(keep));
  }

  // A job it has yet to hear of is cancelled as it hears of it.
  function cancel(run: RunState): void {
    if (run.cancelled) return;
    run.cancelled = true;
    run.controller.abort(new Error("The run was cancelled"));
    for (const job of run.jobs) void cancelJob(job).catch(() => undefined);
    release(run, (id) => id !== run.id);
    for (const id of run.running.keys()) glow(id);
    letGo(run);
    report();
  }

  // What a run wrote into a node, settled: Undo takes back a person's edits,
  // not what a run moved.
  function settle(id: string): void {
    deps.history.settled(deps.graph());
    deps.saves.persist();
    deps.remountNodes([id]);
    deps.appMode.showConfig([id]);
  }

  function moveOnAfter(id: string): void {
    const node = deps.node(id);
    if (node && moveOnAfterRun(node)) settle(id);
  }

  // The nodes after a zone wait while its items run, dimmed and saying so.
  function waiting(ids: readonly string[] | undefined, says: string | undefined): void {
    for (const id of ids ?? []) {
      const card = deps.nodeEls.get(id);
      if (!card) continue;
      card.classList.toggle("flow-node-waiting", says !== undefined);
      if (says === undefined) delete card.dataset.waits;
      else card.dataset.waits = says;
    }
  }

  function generate(nodeId: string): Promise<void> {
    const flow = deps.flow();
    const going = flow && generates.get(nodeKey(flow.file.path, nodeId));
    if (!going) return run(nodeId);
    cancel(going);
    return Promise.resolve();
  }

  async function run(generating?: string): Promise<void> {
    const flow = deps.flow();
    if (!flow) return;
    // A locked flow can't run, because running writes: the pre-flight save
    // below calls deps.saveNow directly, skipping the immediate-save
    // helper's lock check, so this is that path's guard, not a duplicate.
    // Running without the save would execute what's on disk instead of
    // what App mode's inputs show.
    if (deps.locked()) {
      window.alert(
        flow.file.locked
          ? `This Flow uses ${formatVersionPhrase(flow.file.version)}, so it can't be run here.`
          : "Accept or reject Copilot's change before running the Flow.",
      );
      return;
    }
    // A node a run leaves out runs nothing, so its Generate makes no take.
    if (generating !== undefined && (!deps.node(generating) || nodesLeftOut(deps.graph()).has(generating))) return;

    const number = (counted.get(flow.file.path) ?? 0) + 1;
    counted.set(flow.file.path, number);
    const state: RunState = {
      id: nextId++,
      number,
      flowPath: flow.file.path,
      startedAt: Date.now(),
      jobs: [],
      starts: [],
      starting: 0,
      running: new Map(),
      labels: new Map(),
      claimed: [],
      controller: new AbortController(),
      cancelled: false,
      ...(generating !== undefined ? { generating } : {}),
    };
    active.add(state);
    if (generating !== undefined) {
      generates.set(nodeKey(state.flowPath, generating), state);
      syncGenerate(generating);
    }
    report();
    // Each For Each zone the run holds, and the nodes waiting on its End.
    const zones = new Map<string, FlowZone>();
    const afterZone = new Map<string, string[]>();
    // The generation log's id for the run, once it has started, and how it ended.
    let logged: string | undefined;
    let ended: RunResult | undefined;
    try {
      const memory = runMemory(flow.file.path);
      const partOf = (from: FlowGraph) =>
        generating === undefined ? { part: from } : generatePart(from, generating, memory);
      const only = generating === undefined ? undefined : partOf(deps.graph()).part.nodes.map((node) => node.id);
      deps.cards.clearRunState(only);
      deps.appMode.clearResults(only);

      // Pre-flight save, awaited rather than debounced: the run has to fail
      // loudly right here if the write didn't land, rather than let the
      // server check grants against stale on-disk content while the queue
      // quietly retries.
      const content = deps.saves.compose(flow.file);
      // What was saved, so an edit made while the run goes never reaches it.
      const graph = structuredClone(deps.graph());
      const where = content === undefined ? "The notice on the canvas" : "The status bar";
      if (content === undefined || !(await deps.saveNow(flow.file.path, content))) {
        window.alert(`Couldn't save before running. ${where} says why.`);
        return;
      }
      if (state.cancelled) return;
      for (const node of graph.nodes) {
        state.labels.set(node.id, node.label || FLOW_NODE_REGISTRY[node.type]?.label || node.type);
      }
      logged = randomId();
      const started = generating !== undefined ? "generate" : deps.appMode.isActive() ? "app" : "canvas";
      void logRun({
        path: flow.file.path,
        run: logged,
        event: "start",
        started,
        ...(generating !== undefined ? { node: generating } : {}),
      }).catch(() => undefined);

      const reports = new Map<string, string[]>();
      // The image and video nodes that found their result on disk, not paid for it.
      const reused = new Set<string>();
      const name = flow.file.name || flow.file.path;
      const context = createFlowContext({
        flowPath: flow.file.path,
        run: logged,
        pickedImages: new Map(deps.pickedImages),
        ensureCapability: deps.ensureCapability,
        ensureCapabilities: async (needs) => (await deps.ensureCapabilities(needs)).allowed,
        beginLlmActivity: (model) => deps.modelConsole.beginLlmActivity(model),
        endLlmActivity: (model) => deps.modelConsole.endLlmActivity(model),
        report: (id, lines) => reports.set(id, lines),
        generations: {
          log: (id, outcome) => deps.modelConsole.logLlmCall(`${name} · ${state.labels.get(id) ?? id}`, outcome),
          warned: (id, warnings) => reports.set(id, [...warnings]),
        },
        spent: (id, spend) => {
          if (spend.reused) reused.add(id);
          deps.spent(flow.file.path, spend);
        },
        wrote: deps.documentWritten,
        openToSide: deps.openToSide,
        // On the zone's label, where its first item's results already show;
        // App mode keeps the canvas out of sight, so it asks above its results.
        confirmRest: (ask) =>
          deps.appMode.isActive() ? askInAppMode(ask) : latest ? askOnLabel(ask) : askInDialog(ask),
        signal: state.controller.signal,
        regenerating: generating,
        lastRow: (id) => {
          const row = memory.outputs(id)?.row;
          return row?.type === "object" ? rowPlace(row.value) : undefined;
        },
        madeTake: (id, take) => {
          const node = deps.flow() === flow ? deps.node(id) : undefined;
          if (node && writeTake(node, take)) settle(id);
        },
        jobStarting: (startId) => {
          state.starting++;
          state.starts.push(startId);
          report();
          return (job) => {
            state.starting--;
            if (job !== undefined) state.jobs.push(job);
            if (job !== undefined && state.cancelled) void cancelJob(job).catch(() => undefined);
            report();
          };
        },
      });
      const { part: target, known } = partOf(graph);
      const zoneOf = new Map<string, string>();
      for (const [forEach, zone] of flowZones(target)) {
        zones.set(forEach, zone);
        for (const id of zone.members) zoneOf.set(id, forEach);
        if (zone.end) afterZone.set(forEach, downstreamOf(target, zone.end));
      }
      // What each zone's label shows: the item its cards show, the person's
      // pick over the latest to finish, and the ask while one waits.
      const pinned = new Map<string, number>();
      const latestItem = new Map<string, number>();
      const asking = new Map<string, NonNullable<ZoneView["ask"]>>();
      let latest: RunResult | undefined;
      let zonesRunning = true;
      // Whether this run is the newest to hold a node of the Flow, shown or not:
      // a label waits for the person to come back to its Flow.
      const owns = (id: string) => !state.cancelled && claims.get(nodeKey(state.flowPath, id))?.at(-1) === state.id;
      const showZones = (progress: RunResult | undefined) => {
        for (const [forEach, zone] of progress?.zones ?? []) {
          if (!owns(forEach)) continue;
          const ask = asking.get(forEach);
          deps.zones.show(state.flowPath, forEach, {
            total: zone.items.length,
            shown: pinned.get(forEach) ?? latestItem.get(forEach),
            settled: zone.items.filter((item) => item?.done).length,
            failed: zone.items.flatMap((item, index) => (item?.done && item.errors.size > 0 ? [index] : [])),
            running: zonesRunning,
            ...(ask ? { ask } : {}),
            step: (index) => stepTo(forEach, index),
          });
        }
      };
      // The stepper: the zone's cards show the picked item's results, and stay
      // on it while later items land.
      const stepTo = (forEach: string, index: number) => {
        const item = latest?.zones?.get(forEach)?.items[index];
        if (!item || !owns(forEach)) return;
        pinned.set(forEach, index);
        if (showing(state.flowPath)) {
          const members = [...(zones.get(forEach)?.members ?? [])];
          const none = { needs: new Map(), fingerprints: new Map(), skipped: new Map() };
          deps.cards.showRunResult({ outputs: item.outputs, errors: item.errors, ...none, reports }, members);
        }
        showZones(latest);
      };
      // A zone done: what waited goes on, and its cards show its last item,
      // which is also the item a Generate of one of them runs on.
      const settleZone = (forEach: string, progress: RunResult) => {
        waiting(afterZone.get(forEach), undefined);
        const last = progress.zones?.get(forEach)?.items.findLastIndex((item) => item !== undefined) ?? -1;
        if (last !== -1) latestItem.set(forEach, last);
        const members = [...(zones.get(forEach)?.members ?? [])];
        if (!pinned.has(forEach) && newest(forEach)) deps.cards.showRunResult({ ...progress, reports }, members);
      };
      const askInDialog = confirmRestDialog(deps.dialog);
      const askInAppMode = (ask: { done: number; rest: number; word: string; files: readonly string[] }) =>
        new Promise<boolean>((resolve) => {
          let open = true;
          const answer = (go: boolean) => {
            if (!open) return;
            open = false;
            deps.appMode.showAsk(undefined);
            resolve(go);
          };
          deps.appMode.showAsk({ title: `${ask.word} ${ask.done} done`, files: ask.files, rest: ask.rest, answer });
          state.controller.signal.addEventListener("abort", () => answer(false), { once: true });
        });
      const askOnLabel = (ask: { forEach: string; rest: number }) =>
        new Promise<boolean>((resolve) => {
          const answer = (go: boolean) => {
            if (!asking.delete(ask.forEach)) return;
            resolve(go);
            showZones(latest);
          };
          asking.set(ask.forEach, { rest: ask.rest, answer });
          state.controller.signal.addEventListener("abort", () => answer(false), { once: true });
          showZones(latest);
        });
      // Asked for together, before any node starts: a refusal leaves nothing
      // spent or written, where a prompt partway through leaves half a run.
      const needs = runCapabilities(target, flow.file.path, known);
      const described = await withColumnsShown(
        needs.map((need) => need.capability),
        flow.file.path,
      );
      const ask = await deps.ensureCapabilities(described);
      if (state.cancelled || deps.flow() !== flow) return;
      if (!ask.allowed) {
        const refused = new Set(ask.asked);
        const ids = needs.filter((need) => refused.has(flowCapabilityKey(need.capability))).map((need) => need.nodeId);
        const denied: RunResult = {
          outputs: new Map(),
          errors: new Map(ids.map((id) => [id, "Permission denied, so nothing ran."])),
          needs: new Map(),
          fingerprints: new Map(),
          skipped: new Map(),
        };
        ended = denied;
        deps.cards.showRunResult({ ...denied, reports }, ids);
        deps.appMode.showResults(denied, ids);
        return;
      }
      // Success gets no display of its own: a node's inline fields, a
      // showText/showObject textbox, or a downstream node is the way to
      // inspect a value. A card's result box only surfaces failures.
      //
      // A node shows its result as it finishes; the run's end shows only the
      // rest, so an Applet isn't handed its inputs twice.
      const shown = new Set<string>();
      const newest = (id: string) =>
        !state.cancelled && showing(state.flowPath) && claims.get(nodeKey(state.flowPath, id))?.at(-1) === state.id;
      for (const node of target.nodes) {
        const key = nodeKey(state.flowPath, node.id);
        claims.set(key, [...(claims.get(key) ?? []), state.id]);
        state.claimed.push(key);
      }
      const hooks: RunHooks = {
        onNodeStart: (id, item) => {
          state.running.set(id, (state.running.get(id) ?? 0) + 1);
          glow(id);
          report();
          if (item === undefined && afterZone.has(id)) {
            waiting(afterZone.get(id), `Waits for every ${itemWord(target, id)}`);
          }
        },
        onNodeFinish: (id, progress, item) => {
          latest = progress;
          const zone = zoneOf.get(id);
          if (zone !== undefined && item !== undefined) latestItem.set(zone, item);
          // Fresh: it ran, where a result held from the last run finishes
          // without starting, and gave a result it didn't find on disk.
          const fresh = state.running.has(id) && progress.outputs.has(id) && !reused.has(id);
          const left = (state.running.get(id) ?? 1) - 1;
          if (left > 0) state.running.set(id, left);
          else state.running.delete(id);
          glow(id);
          report();
          shown.add(id);
          // A zone's card follows its items, unless the person picked one on
          // the zone's label.
          const lands = newest(id) && !(zone !== undefined && pinned.has(zone));
          if (lands) {
            deps.cards.showRunResult({ ...progress, reports }, [id]);
            deps.appMode.showResults(progress, [id]);
          }
          // At once, not at the run's end, so the next Run gets the next value.
          if (deps.flow() === flow && progress.outputs.has(id)) moveOnAfter(id);
          // An AI node's fresh result lands with the sweep. Last, on the card as
          // drawn now: a redraw replaces the card, and the sweep stops with it.
          const card = deps.nodeEls.get(id);
          if (card && lands && fresh && FLOW_NODE_REGISTRY[deps.node(id)?.type ?? ""]?.category === "AI") sweep(card);
          if (zones.has(id)) settleZone(id, progress);
          if (zone !== undefined || zones.has(id)) showZones(progress);
        },
      };
      const ran = await runFlow(target, context, hooks, known, memory.recall);
      ended = ran;
      latest = ran;
      zonesRunning = false;
      showZones(ran);
      if (state.cancelled) return;
      if (state.id > (newestRecorded.get(state.flowPath) ?? 0)) {
        newestRecorded.set(state.flowPath, state.id);
        memory.record(ran, known);
      }
      const rest = target.nodes.map((node) => node.id).filter((id) => !shown.has(id) && newest(id));
      deps.cards.showRunResult({ ...ran, reports }, rest);
      deps.appMode.showResults(ran, rest);
      release(state, (id) => id >= state.id);
    } finally {
      if (logged !== undefined) {
        const errors = [...(ended?.errors ?? [])].map(([node, message]) => ({ node, message }));
        const outcome = state.cancelled ? "cancelled" : ended && errors.length === 0 ? "finished" : "failed";
        void logRun({ path: state.flowPath, run: logged, event: "end", outcome, errors }).catch(() => undefined);
      }
      active.delete(state);
      letGo(state);
      for (const id of state.running.keys()) glow(id);
      for (const ids of afterZone.values()) waiting(ids, undefined);
      // A cancelled run's labels go back to rest where no run holds the zone.
      for (const forEach of zones.keys()) {
        if (state.cancelled && !claims.get(nodeKey(state.flowPath, forEach))?.length) {
          deps.zones.show(state.flowPath, forEach, undefined);
        }
      }
      report();
    }
  }

  return {
    run: () => run(),
    generate,
    restyle: (id) => {
      glow(id);
      syncGenerate(id);
    },
  };
}
