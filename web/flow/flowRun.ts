// The graph's Run, started from the toolbar, App mode's Run item, a node's
// Generate or a Button card's Run. Runs go side by side, each on a snapshot
// of the Flow saved as it starts: it shows each node's result as that node
// finishes, unless a newer run has reached the node, and moves on a node's
// value once the node has run (docs/protocol.md, Execution).
//
// A cancelled run shows nothing more, and cancels the async jobs it started.
//
// A Save Image's Save is no run: it writes what the node's card shows, asks no
// model and is listed and logged nowhere.
import {
  analyzeFlow,
  type FlowAnalysis,
  type LastOutputs,
  type PreparedRun,
  planSave,
  prepareRun,
} from "../../src/protocol/flowCompile.ts";
import { type NodeExecutionContext, type PortValue, rowsTableOf } from "../../src/protocol/flowExecutors.ts";
import { nodeLabel } from "../../src/protocol/flowInputs.ts";
import { FLOW_NODE_REGISTRY, moveOnAfterRun } from "../../src/protocol/flowNodes.ts";
import { type RunHooks, type RunResult, runFailures, runPrepared } from "../../src/protocol/flowRuntime.ts";
import { type FlowZone, itemWord } from "../../src/protocol/flowZones.ts";
import { nothingToSave, SAVE_IMAGE_NODE_TYPE } from "../../src/protocol/savedMedia.ts";
import type { TokenUsage } from "../../src/protocol/tokenUsage.ts";
import type { FlowCapabilityDeclaration, FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";
import { cancelJob, logRun } from "../core/apiClient.ts";
import { el, formatVersionPhrase } from "../lib/dom.ts";
import { randomId } from "../lib/randomId.ts";
import { sweep } from "../lib/sweep.ts";
import type { BesideDocument } from "../services/documentBinding.ts";
import type { Work } from "../services/fileWork.ts";
import { logRunUsage } from "../services/modelConsole.ts";
import type { AskOptions, RunAsk } from "../services/permissions.ts";
import { createAppletCalls } from "./appletCalls.ts";
import type { AppMode } from "./appMode.ts";
import { confirmRestDialog, createFlowContext } from "./browserEnvironment.ts";
import type { FlowHistory } from "./flowHistory.ts";
import {
  findsFilesAsItRuns,
  promptCapability,
  runTextModel,
  withCanvasLayers,
  withColumnsShown,
} from "./flowPermissions.ts";
import type { FlowSaves } from "./flowSaves.ts";
import { chooseItem } from "./itemChoice.ts";
import { createLiveRefresh, type LiveRefresh, type LiveRefreshDeps } from "./liveRefresh.ts";
import type { NodeCards } from "./nodeCard.ts";
import { createRunMemory, rowGiven } from "./runMemory.ts";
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
    | "ensureAgent"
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
  cards: Pick<NodeCards, "clearRunState" | "showRunResult" | "showGenerating" | "handOn"> & LiveRefreshDeps["cards"];
  appMode: Pick<AppMode, "clearResults" | "showResults" | "showConfig" | "isActive" | "showAsk">;
  // Each For Each zone's label: its run's items, stepper and ask.
  zones: Pick<Zones, "show">;
  saves: Pick<FlowSaves, "compose" | "persist">;
  history: Pick<FlowHistory, "settled">;
  remountNodes(nodeIds: readonly string[]): void;
  pickedImages: Map<string, { mediaType: string; data: string; name: string }>;
  ensureCapability(capability: FlowCapabilityDeclaration): Promise<boolean>;
  // A run's grants, asked for together before any node starts.
  ensureCapabilities(needs: readonly FlowCapabilityDeclaration[], options?: AskOptions): Promise<RunAsk>;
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
  // A card's own button: a node's Generate (docs/protocol.md, Run result
  // reuse); a Button card's Run, which runs the Button's branch on the document
  // beside as its button in the Tools tab would; or a Save Image's Save.
  // Pressed again while what it started goes, it stops that.
  generate(nodeId: string): Promise<void>;
  // A card drawn afresh glows again while a run is in its node, and its
  // button reads Stop again while what it started goes.
  restyle(nodeId: string): void;
  // The open Flow's nodes that a run is in, whose cards glow.
  running(): ReadonlySet<string>;
}

type OpenFlow = NonNullable<ReturnType<FlowRunDeps["flow"]>>;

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
  // The nodes it has reached, by their key in the claims, and the zones it
  // loops over, by their For Each's.
  claimed: string[];
  looped: string[];
  controller: AbortController;
  cancelled: boolean;
  // Its spinner on the status bar, which stops when the run counts as over.
  work: Work;
  // The node whose Generate, or Button card's Run, started it.
  generating?: string;
  // Each zone it waits at for the user's go on the rest, by For Each id.
  asking: Map<string, (go: boolean) => void>;
}

// What a node's Generate made of a zone it didn't loop over: its nodes'
// results for the item its For Each was given, or for every item where the
// node sits outside the zone.
interface Retake {
  item: Record<string, PortValue> | undefined;
  outputs: RunResult["outputs"];
  reports: ReadonlyMap<string, string[]>;
}

// A run that looped over a zone, as the zone's label holds it.
interface LabelRun {
  id: number;
  show(): void;
  retaken(take: Retake): void;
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
  // By Flow and For Each, the runs whose items the zone's label steps through,
  // kept as the claims are. Apart from them: a Generate in the zone claims its
  // nodes but runs one item, so the label stays the last loop's.
  const labelRuns = new Map<string, LabelRun[]>();
  const newestRecorded = new Map<string, number>();
  const nodeKey = (flowPath: string, id: string) => `${flowPath}\n${id}`;
  // By Flow and node, the run a node's Generate started, while it goes, and
  // what stops the Save a Save Image's started.
  const generates = new Map<string, RunState>();
  const saves = new Map<string, () => void>();
  // By Flow and node, what gave the item a For Each zone's card shows, which a
  // Save there goes by: the last item to finish, or the user's pick on the
  // zone's label.
  const shownItems = new Map<string, RunResult["outputs"]>();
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

  function runningNodes(): Set<string> {
    const path = deps.flow()?.file.path;
    const here = going().filter((run) => run.flowPath === path);
    return new Set(here.flatMap((run) => [...run.running.keys()]));
  }

  function glow(id: string): void {
    deps.nodeEls.get(id)?.classList.toggle("running", runningNodes().has(id));
  }

  function syncGenerate(id: string): void {
    const key = nodeKey(deps.flow()?.file.path ?? "", id);
    deps.cards.showGenerating(id, generates.has(key) || saves.has(key));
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
    for (const key of run.looped) {
      const left = (labelRuns.get(key) ?? []).filter(({ id }) => keep(id));
      labelRuns.set(key, left);
    }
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

  // Asked for together, before any node starts: a refusal leaves nothing spent
  // or written, where a prompt partway through leaves half a run. Answers the
  // nodes a refusal stops, or nothing once `stopped`, which also keeps a
  // stopped run from asking.
  async function askFor(
    requested: PreparedRun["needs"],
    prepared: PreparedRun,
    { flowPath, pickedImages }: Pick<NodeExecutionContext, "flowPath" | "pickedImages">,
    stopped: () => boolean,
  ): Promise<{ allowed: boolean; refused: string[] } | undefined> {
    const needs = await withCanvasLayers(requested, flowPath, prepared.graph, pickedImages);
    if (stopped()) return undefined;
    const described = await withColumnsShown(
      needs.map((need) => need.capability),
      flowPath,
    );
    const { allowed, asked } = await deps.ensureCapabilities(described, { folders: findsFilesAsItRuns(prepared) });
    if (stopped()) return undefined;
    const keys = new Set(asked);
    const refused = needs.filter((need) => !allowed && keys.has(promptCapability(need.capability, flowPath).key));
    return { allowed, refused: refused.map((need) => need.nodeId) };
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
    const { type = "" } = deps.node(nodeId) ?? {};
    if (type === SAVE_IMAGE_NODE_TYPE) return save(nodeId);
    if (!FLOW_NODE_REGISTRY[type]?.action) return run(nodeId);
    // Taken at the press, before anything awaits, as a click in the Tools
    // tab takes its document.
    const beside = deps.besideDocument();
    if (beside) return run(nodeId, beside);
    stopAt(nodeId, NOTHING_BESIDE);
    return Promise.resolve();
  }

  // A locked flow can't run, because running writes: a run's pre-flight save
  // calls deps.saveNow directly, skipping the immediate-save helper's lock
  // check, so this is that path's guard, not a duplicate. Running without the
  // save would execute what's on disk instead of what App mode's inputs show.
  function refused(flow: OpenFlow): boolean {
    if (!deps.locked()) return false;
    window.alert(
      flow.file.locked
        ? `This Flow uses ${formatVersionPhrase(flow.file.version)}, so it can't be run here.`
        : "Accept or reject the assistant's change before running the Flow.",
    );
    return true;
  }

  // What a Save's picture and name come from: a node of a For Each zone by the
  // item its card shows, any other by its last result. What the item lacks in
  // its zone stays lacking: a last result there is another item's.
  function lastFor(analysis: FlowAnalysis, flowPath: string, nodeId: string): LastOutputs {
    const memory = runMemory(flowPath);
    const zone = [...analysis.zones.values()].find((each) => each.members.has(nodeId));
    const item = zone && shownItems.get(nodeKey(flowPath, nodeId));
    const inside = (id: string) => item !== undefined && (id === zone?.forEach || zone?.members.has(id));
    return (id) => item?.get(id) ?? (inside(id) ? undefined : memory.outputs(id));
  }

  async function save(nodeId: string): Promise<void> {
    const flow = deps.flow();
    if (!flow) return;
    const flowPath = flow.file.path;
    const key = nodeKey(flowPath, nodeId);
    const going = saves.get(key);
    if (going) return going();
    if (refused(flow)) return;
    const analysis = analyzeFlow(structuredClone(deps.graph()));
    const last = lastFor(analysis, flowPath, nodeId);
    const prepared = prepareRun(analysis, { flowPath, target: { kind: "save", nodeId, last } });
    if (!prepared) {
      const missing = analysis.nodesById.get(planSave(analysis, nodeId, last).missing[0] ?? "");
      if (missing) {
        stopAt(nodeId, nothingToSave(nodeLabel(missing), FLOW_NODE_REGISTRY[missing.type]?.reuse !== undefined));
      }
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const work = deps.fileWork.start("Saving", flowPath);
    const over = () => {
      work.end();
      if (saves.get(key) !== stop) return;
      saves.delete(key);
      syncGenerate(nodeId);
    };
    const stop = () => {
      controller.abort(new Error("The save was stopped"));
      over();
    };
    saves.set(key, stop);
    syncGenerate(nodeId);
    const moved = () => signal.aborted || deps.flow() !== flow;
    const applets = createAppletCalls(flowPath);
    try {
      deps.cards.clearRunState([nodeId]);
      // The host checks every read, and the write, against the Flow on disk.
      if (!(await deps.flushSave(flowPath))) {
        if (!moved()) stopAt(nodeId, "Couldn't save the Flow first. The status bar says why.");
        return;
      }
      const pickedImages = new Map(deps.pickedImages);
      const ask = await askFor(prepared.needs, prepared, { flowPath, pickedImages }, moved);
      if (!ask) return;
      if (!ask.allowed) return stopAt(nodeId, "Permission denied, so nothing was saved.");
      const reports = new Map<string, string[]>();
      const context = createFlowContext({
        flowPath,
        run: randomId(),
        applets,
        pickedImages,
        ensureCapability: deps.ensureCapability,
        ensureCapabilities: async (needs) => (await deps.ensureCapabilities(needs)).allowed,
        beginLlmActivity: () => {},
        endLlmActivity: () => {},
        report: (id, lines) => reports.set(id, lines),
        generations: { log: () => {}, warned: () => {} },
        wrote: deps.documentWritten,
        signal,
        lastRow: (id) => rowGiven(last(id)),
      });
      const ran = await runPrepared(prepared, context);
      if (!ran.refused) {
        runMemory(flowPath).record(ran, prepared.given);
        const item = shownItems.get(key);
        if (item) shownItems.set(key, new Map([...item, ...ran.outputs]));
      }
      // Stopped too late, it saved all the same, and its card says so.
      if (showing(flowPath) && (!signal.aborted || ran.outputs.has(nodeId))) {
        // The card says what stopped the save, wherever on the way to it.
        const [at, message] = [...ran.errors].find(([id]) => ran.reasons.get(id) !== "upstream") ?? [];
        const need = at === undefined ? undefined : ran.needs.get(at);
        const errors = new Map(message === undefined ? [] : [[nodeId, message]]);
        deps.cards.showRunResult({ outputs: ran.outputs, errors, needs: new Map(need && [[nodeId, need]]), reports }, [
          nodeId,
        ]);
      }
      // What it found and gave is the last result of its nodes now, which the
      // cards after them show.
      refresh.retry();
    } catch (error) {
      if (!moved()) stopAt(nodeId, error instanceof Error ? error.message : String(error));
    } finally {
      applets.dispose();
      over();
    }
  }

  async function run(generating?: string, beside?: BesideDocument): Promise<void> {
    const flow = deps.flow();
    if (!flow || refused(flow)) return;
    // The graph the save below writes, so an edit made while the run goes
    // never reaches it.
    const graph = structuredClone(deps.graph());
    const bound = beside && bindDocument(beside.path, flow.file.path, beside.source, []);
    // A node's Generate runs it and what feeds it. In a For Each zone the
    // For Each is given the item the zone's last run ended with, so one item
    // runs; before any run reaches the zone, the whole list runs. A node a
    // run leaves out runs nothing, so its Generate makes no take. A Button's
    // Run runs its branch, as its button in the Tools tab does.
    const analysis = analyzeFlow(graph);
    const prepared = prepareRun(analysis, {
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
      looped: [],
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
        deps.cards.showRunResult({ ...progress, clock: context.clock }, ids);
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
        ensureAgent: deps.ensureAgent,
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
        selectItem: async (request) => {
          const { signal } = state.controller;
          signal.throwIfAborted();
          const content = el("div", "dialog-body");
          const choice = chooseItem(content, request, signal);
          const dialog = deps.dialog.open({
            title: runLabel,
            content,
            className: "dialog-wide",
            initialFocus: content.querySelector("input") ?? undefined,
          });
          try {
            const index = await Promise.race([choice, dialog.closed]);
            if (index !== undefined) return index;
            cancel(state);
            throw signal.reason;
          } finally {
            dialog.close();
          }
        },
        // On the zone's label, where its first item's results already show;
        // App mode keeps the graph out of sight, so it asks above its results.
        // A run a newer one took the label from stops as Stop would: the label
        // and App mode's results show the newer run, so it could ask nowhere.
        confirmRest: (ask) =>
          !labels(ask.forEach)
            ? Promise.resolve(false)
            : deps.appMode.isActive()
              ? askInAppMode(ask)
              : latest
                ? askOnLabel(ask)
                : askInDialog(ask),
        signal: state.controller.signal,
        lastRow: (id) => rowGiven(memory.outputs(id)),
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
      // What each zone's nodes reported for an item, by the zone's For Each and
      // the item: items go side by side, and the user can step back to one.
      const itemReports = new Map<string, Map<string, string[]>>();
      const reportsFor = (forEach: string, index: number): Map<string, string[]> => {
        const key = `${forEach} ${index}`;
        const held = itemReports.get(key) ?? new Map<string, string[]>();
        itemReports.set(key, held);
        return held;
      };
      // What gave a zone's nodes one item. Beside it, the nodes outside the
      // zone: a card that shows what is wired into it reads the node it came
      // from, which can sit there.
      const itemOutputs = (progress: RunResult, forEach: string, index: number): RunResult["outputs"] => {
        const members = zones.get(forEach)?.members ?? new Set<string>();
        const outside = [...progress.outputs].filter(([id]) => !members.has(id));
        return new Map([...outside, ...(progress.zones?.get(forEach)?.items[index]?.outputs ?? [])]);
      };
      const showsItem = (ids: Iterable<string>, outputs: RunResult["outputs"]) => {
        for (const id of ids) shownItems.set(nodeKey(state.flowPath, id), outputs);
      };
      // The cards of a zone this run holds no node of, such as those after a
      // node's Generate: no refresh reaches them, so the item shown here goes
      // on to them, and to a Save there.
      const held = new Set(target.nodes.map((node) => node.id));
      const beyond = (forEach: string) =>
        [...(analysis.zones.get(forEach)?.members ?? [])].filter((id) => !held.has(id) && !analysis.leftOut.has(id));
      // Whether this run is the newest to hold a node of the Flow, and a zone's
      // label, shown or not: a label waits for the user to come back to its Flow.
      const owns = (id: string) => !state.cancelled && claims.get(nodeKey(state.flowPath, id))?.at(-1) === state.id;
      const labels = (forEach: string) =>
        !state.cancelled && labelRuns.get(nodeKey(state.flowPath, forEach))?.at(-1)?.id === state.id;
      // What later Generates made of each zone, oldest first: one made again
      // for the same item takes the older one's place.
      const retakes = new Map<string, Retake[]>();
      const retaken = (forEach: string, take: Retake) => {
        const kept = (retakes.get(forEach) ?? []).filter(
          (each) => each.item !== take.item || [...each.outputs.keys()].some((id) => !take.outputs.has(id)),
        );
        retakes.set(forEach, [...kept, take]);
      };
      const showZones = (progress: RunResult | undefined) => {
        for (const [forEach, zone] of progress?.zones ?? []) {
          if (!labels(forEach)) continue;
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
      // Whether another run is still in a node: its card shows that one's result
      // once it is there.
      const elsewhere = (id: string) => {
        const last = claims.get(nodeKey(state.flowPath, id))?.at(-1);
        return [...active].some((run) => run !== state && run.id === last);
      };
      // The stepper: the zone's cards show the picked item's results, with what
      // a Generate has made of it since, and stay on it while later items land.
      const stepTo = (forEach: string, index: number) => {
        const item = latest?.zones?.get(forEach)?.items[index];
        if (!latest || !item || !labels(forEach)) return;
        pinned.set(forEach, index);
        const members = [...(zones.get(forEach)?.members ?? [])];
        const given = item.outputs.get(forEach);
        const since = (retakes.get(forEach) ?? []).filter((take) => take.item === undefined || take.item === given);
        const made = new Map(since.flatMap((take) => [...take.outputs]));
        const outputs = new Map([...itemOutputs(latest, forEach, index), ...made]);
        showsItem([...members, ...beyond(forEach)], outputs);
        if (showing(state.flowPath)) {
          const none = { needs: new Map(), fingerprints: new Map(), skipped: new Map() };
          const errors = new Map([...item.errors].filter(([id]) => !made.has(id)));
          const said = new Map([...reportsFor(forEach, index)].filter(([id]) => !made.has(id)));
          for (const take of since) for (const [id, lines] of take.reports) said.set(id, lines);
          deps.cards.showRunResult(
            { outputs, errors, ...none, reports: said, clock: context.clock },
            members.filter((id) => !elsewhere(id)),
          );
          deps.cards.handOn(outputs, beyond(forEach));
        }
        showZones(latest);
      };
      // A zone done: what waited goes on, and its cards show its last item,
      // which is also the item a Generate of one of them runs on.
      const settleZone = (forEach: string, progress: RunResult) => {
        waiting(afterZone.get(forEach), undefined);
        const last = progress.zones?.get(forEach)?.items.findLastIndex((item) => item !== undefined) ?? -1;
        if (last !== -1) latestItem.set(forEach, last);
        if (pinned.has(forEach) || !labels(forEach)) return;
        // A Generate that reached some of its nodes since shows there.
        const members = [...(zones.get(forEach)?.members ?? [])].filter(owns);
        const outputs = itemOutputs(progress, forEach, last);
        showsItem([...members, ...beyond(forEach)], outputs);
        if (!showing(state.flowPath)) return;
        const said = last === -1 ? reports : reportsFor(forEach, last);
        deps.cards.showRunResult({ ...progress, reports: said, clock: context.clock }, members);
        deps.cards.handOn(outputs, beyond(forEach));
      };
      // A Generate's take, handed to a zone it didn't loop over: to the runs its
      // label steps through, and to the cards showing the item it ran on, or
      // all of them where the node sits outside the zone and gives every item
      // the same.
      const handTake = ({ outputs }: RunResult) => {
        for (const forEach of analysis.zones.keys()) {
          if (prepared.loops.has(forEach)) continue;
          const item = known.get(forEach);
          const take = { item, outputs: new Map(outputs), reports: new Map(reports) };
          for (const run of labelRuns.get(nodeKey(state.flowPath, forEach)) ?? []) run.retaken(take);
          const shows = (id: string) => shownItems.get(nodeKey(state.flowPath, id));
          const after = beyond(forEach).filter((id) => {
            const each = shows(id)?.get(forEach);
            return each !== undefined && (item === undefined || each === item);
          });
          const [first] = after;
          if (first === undefined) continue;
          const now = new Map([...(shows(first) ?? []), ...outputs]);
          showsItem(after, now);
          if (showing(state.flowPath)) deps.cards.handOn(now, after);
        }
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
      const stoppedEarly = () => state.cancelled || deps.flow() !== flow;
      const ask = await askFor(selection.needs, prepared, context, stoppedEarly);
      if (!ask) return;
      if (!ask.allowed) {
        const ids = ask.refused;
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
      for (const forEach of prepared.loops.keys()) {
        const key = nodeKey(state.flowPath, forEach);
        const run = { id: state.id, show: () => showZones(latest), retaken: (take: Retake) => retaken(forEach, take) };
        labelRuns.set(key, [...(labelRuns.get(key) ?? []), run]);
        state.looped.push(key);
      }
      // Another run of this Flow waiting at a zone this run now loops over
      // stops there, as Stop would: its label and App mode's results show this
      // run from here on, so its question could never be answered.
      for (const other of active) {
        if (other === state || other.flowPath !== state.flowPath) continue;
        for (const [forEach, answer] of other.asking) {
          if (!prepared.loops.has(forEach)) continue;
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
          if (item === undefined && latest && newest(id)) deps.cards.showBrought(id, latest.outputs);
          if (item === undefined && afterZone.has(id)) {
            waiting(afterZone.get(id), `Waits for every ${itemWord(target, id)}`);
          }
        },
        onNodeFinish: (id, progress, item) => {
          latest = progress;
          const zone = zoneOf.get(id);
          // What it gave for this item, and what it said: with items side by
          // side, `progress` may already hold another's before it.
          let given: RunResult = progress;
          let said = reports;
          if (zone !== undefined && item !== undefined) {
            latestItem.set(zone, item);
            const lines = reports.get(id);
            reports.delete(id);
            said = reportsFor(zone, item);
            if (lines) said.set(id, lines);
            given = { ...progress, outputs: new Map([...progress.outputs, ...itemOutputs(progress, zone, item)]) };
          }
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
          const follows = !(zone !== undefined && pinned.has(zone));
          const lands = newest(id) && follows;
          if (follows && zone !== undefined && owns(id)) showsItem([id], given.outputs);
          if (lands) {
            show({ ...given, reports: said }, [id]);
            deps.appMode.showResults(progress, [id]);
          }
          // Shown or not, as the zone's label is there when the user comes back.
          if (id === prepared.regenerating && progress.outputs.has(id) && owns(id)) handTake(progress);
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
      // A cancelled run's labels go back to the run before it, or to rest.
      for (const forEach of state.cancelled ? prepared.loops.keys() : []) {
        const before = labelRuns.get(nodeKey(state.flowPath, forEach))?.at(-1);
        if (before) before.show();
        else deps.zones.show(state.flowPath, forEach, undefined);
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
    running: runningNodes,
  };
}
