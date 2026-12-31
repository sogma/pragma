// A Flow run from a toolkit button (docs/protocol.md, Flows → Actions): the
// clicked action and what it depends on, bound to the document the button
// was clicked in. The graph is read fresh at the click, as every Flow run
// reads it, and its grants are asked for as it starts through the toolkit
// runner's permissions, as the graph asks through its own.
import type { FileResponse } from "../../src/protocol/api.ts";
import { analyzeFlow, itemConsumers, type PreparedRun, prepareRun } from "../../src/protocol/flowCompile.ts";
import {
  buttonStop,
  clipFile,
  type DocumentPort,
  type PortValue,
  promptMediaSummary,
  rowsTableOf,
  type SelectItemRequest,
} from "../../src/protocol/flowExecutors.ts";
import { flowRunOutputs, nodeLabel } from "../../src/protocol/flowInputs.ts";
import { FLOW_NODE_REGISTRY } from "../../src/protocol/flowNodes.ts";
import { type RunHooks, type RunResult, runPrepared } from "../../src/protocol/flowRuntime.ts";
import { holdsGrant } from "../../src/protocol/folderGrants.ts";
import { withSetupNeed } from "../../src/protocol/setupNeed.ts";
import type { TokenUsage } from "../../src/protocol/tokenUsage.ts";
import type { FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";
import { logRun } from "../core/apiClient.ts";
import { proposeReplacement } from "../editProposal.ts";
import { randomId } from "../lib/randomId.ts";
import type { DocumentAccess } from "../services/documentAccess.ts";
import type { TableAtClick, ToolkitSource } from "../services/documentBinding.ts";
import type { FileNotices } from "../services/fileNotices.ts";
import type { Work } from "../services/fileWork.ts";
import { failedCallEntry, logRunUsage, type ModelConsole } from "../services/modelConsole.ts";
import type { ModelLists } from "../services/modelLists.ts";
import type { PermissionSubject, Permissions, PromptCapability } from "../services/permissions.ts";
import { createAppletCalls } from "./appletCalls.ts";
import { createFlowContext, type EnsureAgent, type JobStarting } from "./browserEnvironment.ts";
import { resultTreePath } from "./flowPaths.ts";
import {
  findsFilesAsItRuns,
  flowPromptCapabilities,
  promptCapability,
  runTextModel,
  withCanvasLayers,
  withColumnsShown,
} from "./flowPermissions.ts";

export interface ToolkitInvocation {
  /** Only a press on the row tool may bring up a grant prompt on focus. */
  activeRow?: "follow" | "review";
  flow: { path: string; name: string };
  // The document the button was clicked in.
  path: string;
  source: ToolkitSource;
  // Opens a file beside the group the button was clicked in, focus staying
  // in the document.
  openToSide(path: string): Promise<void>;
  // A file the run wrote, by its path from the space root: a tab holding its
  // own copy, as the Table the button was clicked in does, reads it again.
  wrote(path: string): void;
}

/** The ask after a For Each zone's first generation, as a run's row shows
 * it: what the item made, by tree path, and how many items are left. */
export interface ToolkitAsk {
  title: string;
  files: readonly string[];
  rest: number;
}

/** A run's row in the Tools tab: what hears of its async jobs, where it asks
 * before a zone's other items start, answering false once `signal` stops the
 * run, and what hears the nodes running in it, by label. */
export interface ToolkitRow {
  selectItem?(request: SelectItemRequest, signal: AbortSignal): Promise<number>;
  jobStarting?: JobStarting;
  ask?(ask: ToolkitAsk, signal: AbortSignal): Promise<boolean>;
  running?(nodes: readonly string[]): void;
}

/** What a click leaves under its button: the lines its Show Result nodes
 * showed and a row per exposed output, then what the model couldn't have as
 * context, which is drawn apart from the result. */
export interface ToolkitRun {
  lines: string[];
  warnings: string[];
  emptyChoice?: boolean;
}

// Check the fresh branch, including dependencies on other branches. A
// checked box, the score or a false "selected" still gives a value on Skip.
function checkRowBranch(prepared: PreparedRun): void {
  const { graph, leftOut, lead } = prepared;
  const confirmed = new Set<string>();
  for (const node of graph.nodes) {
    if (node.type !== "selectItem" || leftOut.has(node.id) || prepared.ownedBy.has(node.id)) continue;
    for (const id of itemConsumers(graph, node.id)) confirmed.add(id);
  }
  for (const node of graph.nodes) {
    if (node.id === lead || leftOut.has(node.id) || confirmed.has(node.id)) continue;
    if (node.type === "selectItem" || node.type === "showResult" || FLOW_NODE_REGISTRY[node.type]?.live) continue;
    throw new Error(`${nodeLabel(node)} cannot run on row focus. Connect it after the item output of Select Item.`);
  }
}

export class RowAccessRequired extends Error {
  constructor() {
    super("Allow this Flow to look up the active row.");
  }
}

export interface ToolkitActionDeps {
  permissions: Permissions;
  ensureAgent?: EnsureAgent;
  modelLists: ModelLists;
  loadFile(path: string): Promise<FileResponse>;
  modelConsole: Pick<ModelConsole, "logLlmCall" | "logEntry">;
  // The run's spinner on its document's status bar, told of each model call.
  work: Pick<Work, "callStarted" | "callEnded">;
  // A model call that failed, as an error on the document the button ran on
  // until a button runs on it again.
  notices: Pick<FileNotices, "begin" | "add">;
}

/** The document a run reads, and why a Replace Selection in it is refused
 * before anything runs or asks, when it is. */
export interface BoundDocument {
  port: DocumentPort;
  refusesProposal?: string;
}

// The run reads and replaces the document as the user left it at the
// click, wherever the cursor goes meanwhile. What a Show Result node shows
// is collected into `shown`, drawn under the button when the run ends. A
// read-only editor, as reading view makes it, can't accept a proposal, and a
// selection made in reading view never reaches the run.
function textPort(path: string, flowPath: string, access: DocumentAccess, shown: string[]): BoundDocument {
  const at = access.snapshot(path);
  const selection = at.text.slice(at.from, at.to);
  const port: DocumentPort = {
    path,
    hasSelection: at.from !== at.to,
    read() {
      access.assertAccessible(path);
      return { content: at.content, selection };
    },
    replaceSelection(alternatives) {
      const range = { base: at.text, from: at.from, to: at.to };
      const shown = proposeReplacement(access.editor(path), range, alternatives, flowPath);
      if (!shown && alternatives.some((text) => text !== selection)) {
        throw new Error("The selected text was edited while the flow ran, so its result wasn't proposed");
      }
    },
    showResult(lines) {
      shown.push(...lines);
    },
  };
  return at.readOnly ? { port, refusesProposal: "requires editing. Switch the document to editing mode." } : { port };
}

// A Table holds no text to select or replace: a run reads its file and the
// rows ticked, as they stood at the click.
function tablePort(path: string, at: TableAtClick, shown: string[]): BoundDocument {
  const port: DocumentPort = {
    path,
    hasSelection: false,
    rows: { columns: at.columns, rows: at.rows, places: at.places },
    activeRow: at.activeRow,
    read() {
      if (at.private) throw new Error("This Table is `visibility: private`, so a toolkit can't read or change it.");
      return { content: at.content, selection: "" };
    },
    replaceSelection() {
      throw new Error("A Table has no selected text to replace");
    },
    showResult(lines) {
      shown.push(...lines);
    },
  };
  return { port, refusesProposal: "needs a text document, and this button is a Table's." };
}

/** Binds a run to the document a click took, as it stood then. What its
 * Show Result nodes show is collected into `shown`. */
export function bindDocument(path: string, flowPath: string, source: ToolkitSource, shown: string[]): BoundDocument {
  return source.kind === "text" ? textPort(path, flowPath, source.access, shown) : tablePort(path, source.at, shown);
}

/** Why a click on `buttonId` stops before anything runs or asks, when it
 * does: a Replace Selection the document can't take, or the Button's own
 * check, which names the Button as `at`. */
export function clickStop(
  prepared: PreparedRun,
  buttonId: string,
  bound: BoundDocument,
): { message: string; at?: FlowNodeInstance } | undefined {
  const { replaceSelection } = FLOW_NODE_REGISTRY;
  if (bound.refusesProposal && prepared.graph.nodes.some((node) => node.type === replaceSelection.type)) {
    return { message: `${replaceSelection.label} ${bound.refusesProposal}` };
  }
  const clicked = prepared.graph.nodes.find((node) => node.id === buttonId);
  const stop = clicked && buttonStop(clicked, bound.port, prepared.wired.get(buttonId) ?? new Set());
  return clicked && stop ? { message: stop, at: clicked } : undefined;
}

// A node whose own inputs all ran is where the run went wrong; everything
// downstream of it only repeats that something upstream failed. The error
// names the setting the first such failure needs, when one would fix it.
function rootFailure(graph: FlowGraph, result: RunResult): Error | undefined {
  const failedInput = (nodeId: string) =>
    graph.edges.some((edge) => edge.target === nodeId && result.errors.has(edge.source));
  const roots = graph.nodes.filter((node) => result.errors.has(node.id) && !failedInput(node.id));
  if (roots.length === 0) return undefined;
  const messages = new Set(roots.map((node) => `${nodeLabel(node)}: ${result.errors.get(node.id)}`));
  const need = roots.map((node) => result.needs.get(node.id)).find((each) => each !== undefined);
  return withSetupNeed(new Error([...messages].join("\n")), need);
}

function display(value: PortValue): string {
  if (value.type === "text") return value.value;
  if (value.type === "image") return "(image)";
  if (value.type === "video" || value.type === "audio") return clipFile(value)?.path ?? `(${value.type})`;
  if (value.type === "prompt") {
    const summary = promptMediaSummary(value);
    return summary ? `${value.text}\n(${summary})` : value.text;
  }
  if (value.type === "object") return JSON.stringify(value.value, null, 2);
  return String(value.value);
}

// Tells `running` the nodes going, by label, as one starts or its last item
// finishes: a zone's node runs for several items at once, and one that fails
// before it runs finishes with no start.
function runningHooks(graph: FlowGraph, running: (nodes: readonly string[]) => void): RunHooks {
  const labels = new Map(graph.nodes.map((node) => [node.id, nodeLabel(node)]));
  const going = new Map<string, Set<number | undefined>>();
  const tell = () => running([...going.keys()].map((id) => labels.get(id) ?? id));
  return {
    onNodeStart: (id, item) => {
      const items = going.get(id);
      if (items) {
        items.add(item);
        return;
      }
      going.set(id, new Set([item]));
      tell();
    },
    onNodeFinish: (id, _progress, item) => {
      const items = going.get(id);
      if (!items?.delete(item) || items.size > 0) return;
      going.delete(id);
      tell();
    },
  };
}

// What the flow exposes, as App mode would show it, from the part that ran.
function resultRows(graph: FlowGraph, result: RunResult): string[] {
  return flowRunOutputs(graph).flatMap(({ nodeId, port, label }) => {
    const value = result.outputs.get(nodeId)?.[port];
    return value ? [`${label}: ${display(value)}`] : [];
  });
}

/** Runs one action of a flow toolkit. Resolves with the lines its Show Result
 * nodes showed, then a row per exposed output the run produced, and what the
 * model couldn't have as context; rejects naming the node that failed and
 * why. */
export async function runToolkitAction(
  invocation: ToolkitInvocation,
  actionId: string,
  deps: ToolkitActionDeps,
  signal: AbortSignal,
  row: ToolkitRow = {},
): Promise<ToolkitRun> {
  const shown: string[] = [];
  const warnings: string[] = [];
  // Taken at the click, before anything awaits.
  const { path, source } = invocation;
  const { ask, running, selectItem } = row;
  const bound = bindDocument(path, invocation.flow.path, source, shown);
  const document = bound.port;
  if (invocation.activeRow) {
    if (source.kind !== "table" || source.at.private || !document.activeRow)
      throw new Error("Focus a Table row first.");
  } else deps.notices.begin(path, "toolkit");
  const file = await deps.loadFile(invocation.flow.path);
  // Stopped while the file loaded: the shared permissions may belong to whatever
  // started since, so this run must not mount on it.
  signal.throwIfAborted();
  if (file.kind !== "flow") throw new Error(`"${invocation.flow.path}" is no longer a Flow`);
  if (file.locked === "newer-format")
    throw new Error("This Flow was saved by a newer version of Pragma, so it can't run here");
  if (file.locked === "unreadable") throw new Error("This Flow's file couldn't be read, so it can't run");
  // A Table's column grants name the Table clicked in.
  const prepared = prepareRun(analyzeFlow(file.graph), {
    flowPath: file.path,
    target: invocation.activeRow ? { kind: "activeRow", nodeId: actionId } : { kind: "button", buttonId: actionId },
    rowsTable: rowsTableOf(document),
  });
  if (!prepared) {
    if (invocation.activeRow) throw new Error("The row trigger changed. Reopen the Table to refresh its tools.");
    throw new Error("This Flow no longer has that button. Reopen the document to refresh its buttons.");
  }
  const { graph } = prepared;
  if (invocation.activeRow) checkRowBranch(prepared);
  // A click about to stop asks for nothing, as the Button checks before any grant.
  const stop = clickStop(prepared, actionId, bound);
  if (stop) throw new Error(stop.at ? `${nodeLabel(stop.at)}: ${stop.message}` : stop.message);
  const selection = await runTextModel(prepared, deps.modelLists);
  signal.throwIfAborted();
  const granted = new Set(file.grantedCapabilities);
  let mayAsk = invocation.activeRow !== "follow";
  let missingAccess = false;
  function checkAccess(needs: readonly PromptCapability[]): void {
    signal.throwIfAborted();
    if (mayAsk || needs.every((need) => holdsGrant(granted, need.key))) return;
    missingAccess = true;
    throw new RowAccessRequired();
  }
  const subject: PermissionSubject = {
    kind: "flow",
    path: file.path,
    name: file.name ?? "",
    capabilities: () => flowPromptCapabilities(file.graph, granted, file.path),
    grantedCapabilities: granted,
  };
  const run = randomId();
  // A focus change is a refresh. Only a click or a confirmed choice starts
  // a run in the activity log, even if the tool asks several questions.
  let logged = false;
  const logStart = () => {
    if (logged) return;
    logged = true;
    if (invocation.activeRow) deps.notices.begin(path, "toolkit");
    void logRun({ path: file.path, run, event: "start", started: "toolkit", node: actionId, document: path }).catch(
      () => undefined,
    );
  };
  const calls: (TokenUsage | undefined)[] = [];
  const applets = createAppletCalls(file.path);
  const context = createFlowContext({
    flowPath: file.path,
    applets,
    defaultTextModel: selection.defaultTextModel,
    ensureAgent: deps.ensureAgent,
    run,
    pickedImages: new Map(),
    ensureCapability: async (capability) => {
      const prompt = promptCapability(capability, file.path);
      checkAccess([prompt]);
      const allowed = await deps.permissions.ensure(prompt, subject);
      signal.throwIfAborted();
      return allowed;
    },
    ensureCapabilities: async (needs) => {
      const prompts = needs.map((need) => promptCapability(need, file.path));
      checkAccess(prompts);
      return (await deps.permissions.ensureAll(prompts, subject)).allowed;
    },
    beginLlmActivity: deps.work.callStarted,
    endLlmActivity: deps.work.callEnded,
    signal,
    selectItem:
      selectItem &&
      (async (request) => {
        const index = await selectItem(request, signal);
        signal.throwIfAborted();
        if (index > 0) {
          mayAsk = true;
          logStart();
        }
        return index;
      }),
    jobStarting: row.jobStarting,
    document,
    openToSide: invocation.openToSide,
    wrote: invocation.wrote,
    confirmRest:
      ask &&
      (({ done, rest, word, files }) => {
        const made = files.map((each) => resultTreePath(file.path, each));
        return ask({ title: `${word} ${done} done`, files: made, rest }, signal);
      }),
    generations: {
      // A failure is an error on the document until a button runs on it
      // again, its entry written by the notice.
      log: (id, outcome) => {
        calls.push(outcome.usage);
        const node = graph.nodes.find((each) => each.id === id);
        const label = `${file.name || file.path} · ${node ? nodeLabel(node) : id} on ${path}`;
        if (outcome.failed) {
          const entry = failedCallEntry(label, outcome);
          deps.notices.add(path, "toolkit", { level: "error", count: 1, ...entry });
        } else {
          deps.modelConsole.logLlmCall(label, outcome);
        }
      },
      warned: (_id, found) => warnings.push(...found),
    },
  });
  deps.permissions.mount(subject);
  if (!invocation.activeRow) logStart();
  let ended: RunResult | undefined;
  try {
    // Asked for together, before the Button runs: a refusal leaves nothing
    // spent or written.
    const needs = await withCanvasLayers(selection.needs, file.path, prepared.graph);
    signal.throwIfAborted();
    const described = await withColumnsShown(
      needs.map((need) => need.capability),
      file.path,
    );
    signal.throwIfAborted();
    const asked = described.map((capability) => promptCapability(capability, file.path));
    checkAccess(asked);
    if (!(await deps.permissions.ensureAll(asked, subject, { folders: findsFilesAsItRuns(prepared) })).allowed)
      throw new Error("Permission denied, so nothing ran.");
    const result = await runPrepared(prepared, context, running && runningHooks(graph, running));
    ended = result;
    if (missingAccess) throw new RowAccessRequired();
    const failure = rootFailure(graph, result);
    if (failure) throw failure;
    const emptyChoice =
      invocation.activeRow &&
      graph.nodes.some(
        (node) =>
          node.type === "selectItem" && result.outputs.get(node.id)?.item === undefined && result.outputs.has(node.id),
      );
    return { lines: [...shown, ...resultRows(graph, result)], warnings, ...(emptyChoice && { emptyChoice: true }) };
  } finally {
    applets.dispose();
    logRunUsage(deps.modelConsole, `${file.name || file.path} on ${path} · Run`, calls);
    const errors = [...(ended?.errors ?? [])].map(([node, message]) => ({ node, message }));
    const outcome = signal.aborted ? "cancelled" : ended && errors.length === 0 ? "finished" : "failed";
    if (logged) void logRun({ path: file.path, run, event: "end", outcome, errors }).catch(() => undefined);
    deps.permissions.unmount();
  }
}
