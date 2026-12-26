// The graph's Run, started from the toolbar, App mode's Run item, a node's
// Generate or a Button card's Run. Runs go side by side, each on a snapshot
// of the Flow saved as it starts: it shows each node's result as that node
// finishes, unless a newer run has reached the node, and moves on a node's
// value once the node has run (docs/protocol.md, Execution).
//
// A cancelled run shows nothing more, and cancels the async jobs it started.
import { analyzeFlow, prepareRun } from "../../src/protocol/flowCompile.ts";
import { rowsTableOf } from "../../src/protocol/flowExecutors.ts";
import { FLOW_NODE_REGISTRY, moveOnAfterRun } from "../../src/protocol/flowNodes.ts";
import { type RunHooks, type RunResult, runFailures, runPrepared } from "../../src/protocol/flowRuntime.ts";
import { type FlowZone, itemWord } from "../../src/protocol/flowZones.ts";
import { rowPlace } from "../../src/protocol/rowPlaces.ts";
import type { TokenUsage } from "../../src/protocol/tokenUsage.ts";
import {
  type FlowCapabilityDeclaration,
  type FlowGraph,
  type FlowNodeInstance,
  flowCapabilityKey,
} from "../../src/protocol/types.ts";
import { cancelJob, logRun } from "../core/apiClient.ts";
import { formatVersionPhrase } from "../lib/dom.ts";
import { randomId } from "../lib/randomId.ts";
import { sweep } from "../lib/sweep.ts";
import type { BesideDocument } from "../services/documentBinding.ts";
import type { Work } from "../services/fileWork.ts";
import { logRunUsage } from "../services/modelConsole.ts";
import type { RunAsk } from "../services/permissions.ts";
import { createAppletCalls } from "./appletCalls.ts";
import type { AppMode } from "./appMode.ts";
import { confirmRestDialog, createFlowContext } from "./browserEnvironment.ts";
import type { FlowHistory } from "./flowHistory.ts";
import { runTextModel, withCanvasLayers, withColumnsShown } from "./flowPermissions.ts";
import type { FlowSaves } from "./flowSaves.ts";
import { createLiveRefresh, type LiveRefresh, type LiveRefreshDeps } from "./liveRefresh.ts";
import type { NodeCards } from "./nodeCard.ts";
import { createRunMemory } from "./runMemory.ts";
import { bindDocument, clickStop } from "./toolkitAction.ts";
import type { FlowViewDeps } from "./xyflowAdapter.ts";
import type { Zones, ZoneView } from "./zones.ts";

/** One run going, as the Tools tab lists it. */
export interface FlowRunInfo {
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

export interface FlowRunDeps
  extends Pick<
    FlowViewDeps,
    | "modelLists"
    | "saveNow"
    | "flushSave"
    | "modelConsole"
    | "fileWork"
    | "spent"
    | "documentWritten"
    | "onRunsChange"
    | "dialog"
  > {
  // The open Flow, compared by identity once a run ends: node ids repeat
  // across Flows, so a run that ended after the view moved to another moves
  // nothing there.
  flow: LiveRefreshDeps["flow"];
  locked(): boolean;
  graph(): FlowGraph;
  node(nodeId: string): FlowNodeInstance | undefined;
  nodeEls: ReadonlyMap<string, HTMLElement>;
  cards: Pick<NodeCards, "clearRunState" | "showRunResult" | "showGenerating"> & LiveRefreshDeps["cards"];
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
  // The document the other group shows, which a Button card's Run binds its
  // run to, and what hears that it may have changed.
  besideDocument(): BesideDocument | undefined;
  onBesideChange(listener: () => void): () => void;
}

/** What a run from the graph takes from the group the Flow is open in. */
export type FlowRunHost = Pick<FlowRunDeps, "openToSide" | "besideDocument" | "onBesideChange">;

/** What a Button card's Run says with no document beside the Flow. */
export const NOTHING_BESIDE =
  "No document selected. Open a document beside this Flow, or link this Flow from a Class to use its Buttons in a document's Tools tab.";

export interface FlowRun {
  // The cards that follow an edit with no run (liveRefresh.ts), on the
  // results these runs left.
  refresh: LiveRefresh;
  run(): Promise<void>;
  // A node's Generate (docs/protocol.md, Run result reuse), or a Button
  // card's Run, which runs the Button's branch on the document beside as its
  // button in the Tools tab would. Pressed again while the run it started
  // goes, it stops that run.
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
  // Its spinner on the status bar, which stops when the run counts as over.
  work: Work;
  // The node whose Generate, or Button card's Run, started it.
  generating?: string;
  // Each zone it waits at for the user's go on the rest, by For Each id.
  asking: Map<string, (go: boolean) => void>;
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

export function createFlowRun(deps: FlowRunDeps): FlowRun {
  // Each Flow's runs, for the nodes a Generate or a refresh holds. Not reset
  // when the graph clears: every tab switch renders the Flow afresh, and
  // Generate after a glance at another tab still needs them.
  const runMemory = createRunMemory(() => `${deps.modelLists.defaultOf("text")} ${deps.modelLists.defaultEffort()}`);
  const refresh = createLiveRefresh({
    ...deps,
    paused: () => deps.locked() || deps.appMode.isActive(),
    memory: runMemory,
  });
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
    run.work.end();
    for (const job of run.jobs) void cancelJob(job).catch(() => undefined);
    release(run, (id) => id !== run.id);
    for (const id of run.running.keys()) glow(id);
    letGo(run);
    report();
  }

  // What a run wrote into a node, settled: Undo takes back a user's edits,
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

  // A press that stops before anything runs: the reason on its card.
  function stopAt(id: string, message: string): void {
    deps.cards.clearRunState([id]);
    deps.cards.showRunResult({ outputs: new Map(), errors: new Map([[id, message]]) }, [id]);
  }

  function generate(nodeId: string): Promise<void> {
    const flow = deps.flow();
    const going = flow && generates.get(nodeKey(flow.file.path, nodeId));
    if (going) {
      cancel(going);
      return Promise.resolve();
    }
    if (!FLOW_NODE_REGISTRY[deps.node(nodeId)?.type ?? ""]?.action) return run(nodeId);
    // Taken at the press, before anything awaits, as a click in the Tools
    // tab takes its document.
    const beside = deps.besideDocument();
    if (beside) return run(nodeId, beside);
    stopAt(nodeId, NOTHING_BESIDE);
    return Promise.resolve();
  }

  async function run(generating?: string, beside?: BesideDocument): Promise<void> {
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
          : "Accept or reject the assistant's change before running the Flow.",
      );
      return;
    }
    // The graph the save below writes, so an edit made while the run goes
    // never reaches it.
    const graph = structuredClone(deps.graph());
    const bound = beside && bindDocument(beside.path, flow.file.path, beside.source, []);
    // A node's Generate runs it and what feeds it. In a For Each zone the
    // For Each is given the item the zone's last run ended with, so one item
    // runs; before any run reaches the zone, the whole list runs. A node a
    // run leaves out runs nothing, so its Generate makes no take. A Button's
    // Run runs its branch, as its button in the Tools tab does.
    const prepared = prepareRun(analyzeFlow(graph), {
      flowPath: flow.file.path,
      target:
        generating === undefined
          ? { kind: "all" }
          : bound
            ? { kind: "button", buttonId: generating }
            : { kind: "node", nodeId: generating, remembered: (forEach) => runMemory(flow.file.path).outputs(forEach) },
      rowsTable: rowsTableOf(bound?.port),
    });
    if (!prepared) return;
    const { graph: target, given: known } = prepared;
    const stop = bound && generating !== undefined && clickStop(prepared, generating, bound);
    if (generating !== undefined && stop) return stopAt(generating, stop.message);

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
      work: deps.fileWork.start("Running", flow.file.path),
      ...(generating !== undefined ? { generating } : {}),
      asking: new Map(),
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
    const runLabel = `${flow.file.name || flow.file.path} · Run ${number}`;
    const calls: (TokenUsage | undefined)[] = [];
    // Bound to the document beside, it stops once the other group shows
    // another, as a toolkit run stops when its document's group does.
    const unwatch = beside
      ? deps.onBesideChange(() => {
          if (deps.besideDocument()?.path !== beside.path) cancel(state);
        })
      : undefined;
    const applets = createAppletCalls(flow.file.path);
    const hold = refresh.runStarting(
      state.flowPath,
      target.nodes.map((node) => node.id),
    );
    try {
      const only = generating === undefined ? undefined : target.nodes.map((node) => node.id);
      const show = (progress: Parameters<NodeCards["showRunResult"]>[0], ids: readonly string[]) => {
        deps.cards.showRunResult(progress, ids);
        for (const id of ids) hold.shown(id);
      };
      deps.cards.clearRunState(only);
      deps.appMode.clearResults(only);

      // Pre-flight save, awaited rather than debounced: the run has to fail
      // loudly right here if the write didn't land, rather than let the
      // server check grants against stale on-disk content while the queue
      // quietly retries.
      const content = deps.saves.compose(flow.file);
      const where = content === undefined ? "The notice on the graph" : "The status bar";
      if (content === undefined || !(await deps.saveNow(flow.file.path, content))) {
        window.alert(`Couldn't save before running. ${where} says why.`);
        return;
      }
      if (state.cancelled) return;
      for (const node of graph.nodes) {
        state.labels.set(node.id, node.label || FLOW_NODE_REGISTRY[node.type]?.label || node.type);
      }
      logged = randomId();
      const started = beside
        ? "toolkit"
        : generating !== undefined
          ? "generate"
          : deps.appMode.isActive()
            ? "app"
            : "graph";
      void logRun({
        path: flow.file.path,
        run: logged,
        event: "start",
        started,
        ...(generating !== undefined ? { node: generating } : {}),
        ...(beside ? { document: beside.path } : {}),
      }).catch(() => undefined);

      const reports = new Map<string, string[]>();
      const selection = await runTextModel(prepared, deps.modelLists);
      if (state.cancelled || deps.flow() !== flow) return;
      const memory = runMemory(flow.file.path);
      // The image and video nodes that found their result on disk, not paid for it.
      const reused = new Set<string>();
      const context = createFlowContext({
        flowPath: flow.file.path,
        defaultTextModel: selection.defaultTextModel,
        run: logged,
        applets,
        pickedImages: new Map(deps.pickedImages),
        ensureCapability: deps.ensureCapability,
        ensureCapabilities: async (needs) => (await deps.ensureCapabilities(needs)).allowed,
        beginLlmActivity: state.work.callStarted,
        endLlmActivity: state.work.callEnded,
        report: (id, lines) => reports.set(id, lines),
        generations: {
          log: (id, outcome) => {
            calls.push(outcome.usage);
            deps.modelConsole.logLlmCall(`${runLabel} · ${state.labels.get(id) ?? id}`, outcome);
          },
          warned: (id, warnings) => reports.set(id, [...warnings]),
        },
        spent: (id, spend) => {
          if (spend.reused) reused.add(id);
          deps.spent(flow.file.path, spend);
        },
        wrote: deps.documentWritten,
        document: bound?.port,
        openToSide: beside?.openToSide ?? deps.openToSide,
        // On the zone's label, where its first item's results already show;
        // App mode keeps the graph out of sight, so it asks above its results.
        // A run a newer one took the zone from stops as Stop would: the label
        // and App mode's results show the newer run, so it could ask nowhere.
        confirmRest: (ask) =>
          !owns(ask.forEach)
            ? Promise.resolve(false)
            : deps.appMode.isActive()
              ? askInAppMode(ask)
              : latest
                ? askOnLabel(ask)
                : askInDialog(ask),
        signal: state.controller.signal,
        lastRow: (id) => {
          const row = memory.outputs(id)?.row;
          return row?.type === "object" ? rowPlace(row.value) : undefined;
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
      const zoneOf = new Map<string, string>();
      for (const [forEach, zone] of prepared.zones) {
        zones.set(forEach, zone);
        for (const id of zone.members) zoneOf.set(id, forEach);
        if (zone.end) afterZone.set(forEach, downstreamOf(target, zone.end));
      }
      // What each zone's label shows: the item its cards show, the user's
      // pick over the latest to finish, and the ask while one waits.
      const pinned = new Map<string, number>();
      const latestItem = new Map<string, number>();
      const asking = new Map<string, NonNullable<ZoneView["ask"]>>();
      let latest: RunResult | undefined;
      let zonesRunning = true;
      // Whether this run is the newest to hold a node of the Flow, shown or not:
      // a label waits for the user to come back to its Flow.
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
          const members = zones.get(forEach)?.members ?? new Set<string>();
          const none = { needs: new Map(), fingerprints: new Map(), skipped: new Map() };
          // A card that shows what is wired into it reads the node it came
          // from, which can sit outside the zone.
          const outside = [...(latest?.outputs ?? [])].filter(([id]) => !members.has(id));
          const outputs = new Map([...outside, ...item.outputs]);
          deps.cards.showRunResult({ outputs, errors: item.errors, ...none, reports }, [...members]);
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
      type Ask = { forEach: string; done: number; rest: number; word: string; files: readonly string[] };
      const askInAppMode = (ask: Ask) =>
        new Promise<boolean>((resolve) => {
          let remove = () => {};
          const answer = (go: boolean) => {
            if (state.asking.get(ask.forEach) !== answer) return;
            state.asking.delete(ask.forEach);
            remove();
            resolve(go);
          };
          state.asking.set(ask.forEach, answer);
          const title = `${ask.word} ${ask.done} done`;
          remove = deps.appMode.showAsk({ flowPath: state.flowPath, title, files: ask.files, rest: ask.rest, answer });
          state.controller.signal.addEventListener("abort", () => answer(false), { once: true });
        });
      const askOnLabel = (ask: { forEach: string; rest: number }) =>
        new Promise<boolean>((resolve) => {
          const answer = (go: boolean) => {
            if (!asking.delete(ask.forEach)) return;
            state.asking.delete(ask.forEach);
            resolve(go);
            showZones(latest);
          };
          asking.set(ask.forEach, { rest: ask.rest, answer });
          state.asking.set(ask.forEach, answer);
          state.controller.signal.addEventListener("abort", () => answer(false), { once: true });
          showZones(latest);
        });
      // Asked for together, before any node starts: a refusal leaves nothing
      // spent or written, where a prompt partway through leaves half a run.
      const needs = await withCanvasLayers(selection.needs, flow.file.path, prepared.graph, context.pickedImages);
      if (state.cancelled || deps.flow() !== flow) return;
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
          reasons: new Map(),
          needs: new Map(),
          fingerprints: new Map(),
          skipped: new Map(),
        };
        ended = denied;
        show({ ...denied, reports }, ids);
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
      // Another run of this Flow waiting at a zone this run now holds stops
      // there, as Stop would: its label and App mode's results show this run
      // from here on, so its question could never be answered.
      const held = new Set(target.nodes.map((node) => node.id));
      for (const other of active) {
        if (other === state || other.flowPath !== state.flowPath) continue;
        for (const [forEach, answer] of other.asking) {
          if (!held.has(forEach)) continue;
          answer(false);
          deps.zones.show(state.flowPath, forEach, undefined);
        }
      }
      const hooks: RunHooks = {
        onNodeStart: (id, item) => {
          state.running.set(id, (state.running.get(id) ?? 0) + 1);
          glow(id);
          report();
          // As it starts, so a clip that takes minutes shows what it is
          // being made from. In a zone the card shows an item once it is done.
          if (item === undefined && latest && newest(id)) deps.cards.showPrompt(id, latest.outputs);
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
          // A zone's card follows its items, unless the user picked one on
          // the zone's label.
          const lands = newest(id) && !(zone !== undefined && pinned.has(zone));
          if (lands) {
            show({ ...progress, reports }, [id]);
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
      const ran = await runPrepared(prepared, context, hooks, memory.recall);
      ended = ran;
      latest = ran;
      zonesRunning = false;
      showZones(ran);
      if (state.cancelled) return;
      if (!ran.refused && state.id > (newestRecorded.get(state.flowPath) ?? 0)) {
        newestRecorded.set(state.flowPath, state.id);
        memory.record(ran, known);
      }
      const rest = target.nodes
        .map((node) => node.id)
        .filter((id) => !shown.has(id) && newest(id) && (!ran.refused || ran.errors.has(id)));
      show({ ...ran, reports }, rest);
      deps.appMode.showResults(ran, rest);
      release(state, (id) => id >= state.id);
    } finally {
      unwatch?.();
      applets.dispose();
      if (logged !== undefined) {
        logRunUsage(deps.modelConsole, runLabel, calls);
        const errors = [...(ended ? runFailures(ended) : [])].map(([node, message]) => ({ node, message }));
        const outcome = state.cancelled ? "cancelled" : ended && errors.length === 0 ? "finished" : "failed";
        void logRun({ path: state.flowPath, run: logged, event: "end", outcome, errors }).catch(() => undefined);
      }
      active.delete(state);
      state.work.end();
      hold.ended();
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
    refresh,
    run: () => run(),
    generate,
    restyle: (id) => {
      glow(id);
      syncGenerate(id);
    },
  };
}
