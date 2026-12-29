// Running a Flow without the editor. The scheduler and the node executors
// are protocol code shared with the editor (src/protocol/flowRuntime.ts,
// flowExecutors.ts); this supplies the half of a run context the browser
// otherwise fills in (docs/protocol.md, Flows → Execution).
//
// Nothing here relaxes a permission. The capability calls go through the
// same flowAccess.ts checks the /api/flow/* routes use, so a headless run is
// checked by the same code an editor's run is.

import { randomUUID } from "node:crypto";
import { readClock } from "../protocol/datePlaceholders.ts";
import {
  describeCost,
  type GenerationSpend,
  type NodeExecutionContext,
  type PortValue,
} from "../protocol/flowExecutors.ts";
import { parseFlowFile } from "../protocol/flowFile.ts";
import { applyRunInputs, flowRunOutputs } from "../protocol/flowInputs.ts";
import { resolveFlowCapability } from "../protocol/flowNodes.ts";
import { type RunResult, runFailures, runFlow } from "../protocol/flowRuntime.ts";
import { defaultTextModel } from "../protocol/modelProvider.ts";
import { formatUsage, sumUsage, type TokenUsage, usageOf } from "../protocol/tokenUsage.ts";
import { type FlowGraph, flowCapabilityKey } from "../protocol/types.ts";
import { type WholeValue, wholeValue } from "../protocol/wholeValue.ts";
import { recordActivity } from "./activityLog.ts";
import { contentFiles } from "./contentFiles.ts";
import {
  performFlowAddRow,
  performFlowAddToNote,
  performFlowCanvasPicture,
  performFlowClassRows,
  performFlowGenerate,
  performFlowGenerateImage,
  performFlowGenerateObjects,
  performFlowGenerateOptions,
  performFlowGenerateVideo,
  performFlowImage,
  performFlowMatchDocuments,
  performFlowRead,
  performFlowReferenceNotes,
  performFlowSaveImage,
  performFlowUpdateRow,
  performFlowWrite,
  performFlowWriteTable,
  readFlowDocument,
} from "./flowAccess.ts";
import { checkFlowDependencies } from "./flowDependencies.ts";
import { recordRun, spaceIdOf } from "./generationLog.ts";
import { isCapabilityGranted, unattendedStanding } from "./grants.ts";
import { bytesReader } from "./headerReader.ts";
import { readImageDimensions } from "./imageHeader.ts";
import { resolveWithinSpace } from "./rootedFiles.ts";
import { rootScopesOnDisk } from "./tree.ts";

export interface FlowRunOutcome {
  usage?: TokenUsage;
  /** Every node that produced a value, in graph order, when the caller asked
   * for them (`everyNode`), else none. */
  outputs: { nodeId: string; nodeType: string; values: Record<string, WholeValue> }[];
  /** Nodes whose run failed, by id. Empty on a clean run. */
  errors: { nodeId: string; message: string }[];
  /** What the flow produced: the output ports a human marked with right-click
   * → Expose, in App mode's own order. **Empty when the flow exposes none** —
   * a flow that declares no outputs produces none, rather than having some
   * guessed for it from the graph's shape. */
  results: { nodeId: string; nodeType: string; port: string; value: WholeValue }[];
}

/** How long a headless run may take before it is stopped. Nobody is watching
 * to give up on a hung model call, and every minute of one may be billed. */
export const DEFAULT_RUN_TIMEOUT_MS = 5 * 60_000;

export interface FlowRunOptions {
  timeoutMs?: number;
  /** Values for the flow's exposed inputs, by `<nodeId>.<field>`, for this
   * run only. */
  inputs?: Record<string, unknown>;
  /** Set by a caller that is not the space's owner at a terminal — the agent
   * API. Such a run needs the flow's unattended grant on top of its
   * capability grants, and is refused before any node runs without it. */
  unattended?: boolean;
  /** Reports every node's values beside the results, for a debug view. Each
   * image among them is read again, so only a caller that shows them asks. */
  everyNode?: boolean;
  /** The caller's own lifetime. When it aborts — the client disconnected or
   * gave up — the run stops as it would at the time limit, rather than
   * spending on a result nobody will receive. */
  signal?: AbortSignal;
}

/** A run refused because the flow is not allowed to run unattended: never
 * allowed, or allowed until a day that has passed. */
export class UnattendedRunRefusedError extends Error {}

/** An unattended run refused because the same flow is already running one. */
export class FlowAlreadyRunningError extends Error {}

/** A run refused before any node runs: its file is gone, or isn't a Flow
 * this version reads. */
export class FlowUnreadableError extends Error {}

// Unattended runs in flight, by absolute file path. One at a time per flow:
// the unattended grant says a caller may start a run, not how many, and a
// client stuck retrying would otherwise stack them, each allowed the full
// time limit. By path rather than flow id, since a copied flow keeps its id.
const unattendedRuns = new Set<string>();

function describeLimit(ms: number): string {
  return ms % 60_000 === 0 ? `${ms / 60_000} min` : `${ms / 1000} s`;
}

/** Runs the flow at `relativePath` (space-relative) and reports what each
 * node produced.
 *
 * Grants are consulted, never requested: there is no one to prompt, so a
 * capability not already granted is refused and the executor that needed it
 * fails naming it. Approvals are created only by a human at the graph,
 * which keeps a headless runner unable to widen what a flow may do. */
export async function runFlowHeadless(
  spaceRoot: string,
  relativePath: string,
  options: FlowRunOptions = {},
): Promise<FlowRunOutcome> {
  // Throws if the path escapes the space, before anything reads it.
  const filePath = resolveWithinSpace(spaceRoot, relativePath);
  // One read, for the grants and the run alike, so a save between two reads
  // can't run a graph other than the one checked. Read strictly: a malformed
  // Flow read as empty would run nothing and report it finished.
  let html: string;
  try {
    html = await contentFiles.readText(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT")
      throw new FlowUnreadableError(`No such flow: ${relativePath}`);
    throw error;
  }
  const flow = parseFlowFile(html);
  if (!flow) throw new FlowUnreadableError(`${relativePath} couldn't be read as a Flow, so it didn't run.`);
  const doc = await readFlowDocument(spaceRoot, "flow", relativePath, flow.graph);
  if (options.unattended) {
    const standing = await unattendedStanding(spaceRoot, doc.subject);
    if (!standing.allowed) {
      throw new UnattendedRunRefusedError(
        standing.until === undefined
          ? `${relativePath} is not allowed to run unattended. Allow it in the flow's Permissions.`
          : `${relativePath} was allowed to run unattended until ${standing.until}. Allow it again in the flow's Permissions.`,
      );
    }
  }

  // Before the clock starts, so a bad input is refused rather than run.
  const graph = applyRunInputs(flow.graph, options.inputs ?? {});

  const runKey = filePath;
  if (options.unattended) {
    if (unattendedRuns.has(runKey)) {
      throw new FlowAlreadyRunningError(`${relativePath} is already running. Wait for that run to finish.`);
    }
    unattendedRuns.add(runKey);
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS;
  const stop = new AbortController();
  const timer = setTimeout(
    () => stop.abort(new Error(`the run passed its ${describeLimit(timeoutMs)} time limit`)),
    timeoutMs,
  );
  const callerGone = () => stop.abort(new Error("the caller stopped waiting for the run"));
  if (options.signal?.aborted) callerGone();
  options.signal?.addEventListener("abort", callerGone, { once: true });

  const spends: GenerationSpend[] = [];
  const calls: (TokenUsage | undefined)[] = [];
  const run = randomUUID();
  const spaceId = spaceIdOf(spaceRoot);
  const context: NodeExecutionContext = {
    flowPath: relativePath,
    headless: true,
    defaultTextModel: defaultTextModel() ?? "",
    checkDependencies: (checks, clock) =>
      checkFlowDependencies(spaceRoot, doc, checks, clock, stop.signal, { graph, headless: true }),
    access: {
      read: (_kind, _path, targetPath) => performFlowRead(spaceRoot, doc, targetPath, run),
      image: (_kind, _path, image) => performFlowImage(spaceRoot, doc, image, run),
      canvasPicture: (_kind, _path, targetPath, replacements) =>
        performFlowCanvasPicture(spaceRoot, doc, targetPath, replacements, run),
      classRows: (_kind, _path, targetPath, query) => performFlowClassRows(spaceRoot, doc, targetPath, query, run),
      matchDocuments: (_kind, _path, targetPath, text) => performFlowMatchDocuments(spaceRoot, doc, targetPath, text),
      referenceNotes: (_kind, _path, node, query) => performFlowReferenceNotes(spaceRoot, doc, node, query, run),
      write: (_kind, _path, targetPath, content) => performFlowWrite(spaceRoot, doc, targetPath, content),
      saveImage: (_kind, _path, request) => performFlowSaveImage(spaceRoot, doc, { ...request, run }),
      addRow: (_kind, _path, targetPath, values) => performFlowAddRow(spaceRoot, doc, targetPath, values),
      updateRow: (_kind, _path, targetPath, request) => performFlowUpdateRow(spaceRoot, doc, targetPath, request),
      writeTable: (_kind, _path, targetPath, shape, rows) =>
        performFlowWriteTable(spaceRoot, doc, targetPath, shape, rows),
      addToNote: (_kind, _path, targetPath, text, mode) => performFlowAddToNote(spaceRoot, doc, targetPath, text, mode),
      generate: (_kind, _path, body, signal) => performFlowGenerate(spaceRoot, doc, { ...body, run }, signal),
      generateOptions: (_kind, _path, body, signal) =>
        performFlowGenerateOptions(spaceRoot, doc, { ...body, run }, signal),
      generateObjects: (_kind, _path, body, signal) =>
        performFlowGenerateObjects(spaceRoot, doc, { ...body, run }, signal),
      generateImage: (_kind, _path, body, signal) => performFlowGenerateImage(spaceRoot, doc, { ...body, run }, signal),
      generateVideo: (_kind, _path, body, signal) => performFlowGenerateVideo(spaceRoot, doc, { ...body, run }, signal),
    },
    // Read from the image's own header rather than an <img>, by its signature
    // as an <img> reads it, so a loadImage node with a persisted path runs
    // here exactly as it does in the editor.
    decodeImageDimensions: async (_mediaType, data) => readImageDimensions(bytesReader(Buffer.from(data, "base64"))),
    // A picker's ephemeral bytes never exist here. A loadImage node with a
    // persisted `imagePath` runs unchanged; one without it fails naming the
    // node, which is the executor's own behaviour and the right one — a
    // silent different-result is worse than a stop.
    pickedImages: new Map(),
    ensureCapability: async (capability) =>
      isCapabilityGranted(spaceRoot, doc.subject, flowCapabilityKey(resolveFlowCapability(capability, relativePath))),
    beginLlmActivity: () => undefined,
    endLlmActivity: () => undefined,
    spent: (_nodeId, spend) => spends.push(spend),
    generated: (_nodeId, call) => calls.push(call.failed ? usageOf(call.error) : call.result.usage),
    signal: stop.signal,
    scopes: async (dir) => rootScopesOnDisk(spaceRoot, dir),
    // The host's own clock: an outside caller's run has no user's to send.
    clock: readClock(new Date()),
  };

  const started = options.unattended ? "agent" : "cli";
  await recordRun(spaceId, { flow: doc.path, run, event: "start", started });
  let nodes = 0;
  let outcome: FlowRunOutcome | undefined;
  try {
    const result = await runFlow(graph, context);
    nodes = result.outputs.size;
    outcome = await summarize(graph, result, context, options.everyNode === true);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", callerGone);
    if (options.unattended) unattendedRuns.delete(runKey);
    const errors = (outcome?.errors ?? []).map(({ nodeId, message }) => ({ node: nodeId, message }));
    const ended =
      errors.length > 0 || !(outcome || stop.signal.aborted) ? "failed" : outcome ? "finished" : "cancelled";
    await recordRun(spaceId, { flow: doc.path, run, event: "end", outcome: ended, errors });
  }
  const usage = sumUsage(calls);
  if (usage) outcome.usage = usage;
  // Nothing watches a headless run: there is no graph lighting up nodes and
  // no status bar counting the model calls it made. Recorded here rather than
  // at each caller so a new one cannot forget to.
  recordActivity(
    outcome.errors.length > 0 ? "warn" : "info",
    "FLOW",
    `Ran ${relativePath}`,
    [
      outcome.errors.length > 0
        ? outcome.errors.map((error) => `${error.nodeId}: ${error.message}`).join("\n")
        : `${nodes} node(s) produced a value`,
      ...describeSpends(spends),
      ...(usage ? [formatUsage(usage)] : []),
    ].join("\n"),
  );
  return outcome;
}

// Per kind of media, one line per unit spent and one for what was reused:
// the run's paid image and video calls, or nothing when it made none. A
// video's price is the quote asked before its job, so it says so.
export function describeSpends(spends: GenerationSpend[]): string[] {
  return (["image", "video"] as const).flatMap((media) => {
    const ofMedia = spends.filter((spend) => spend.media === media);
    const totals = new Map<string, { amount: number; count: number }>();
    let unpriced = 0;
    for (const spend of ofMedia) {
      if (spend.reused) continue;
      if (!spend.cost) {
        unpriced += 1;
        continue;
      }
      const total = totals.get(spend.cost.unit) ?? { amount: 0, count: 0 };
      total.amount += spend.cost.amount;
      total.count += 1;
      totals.set(spend.cost.unit, total);
    }
    const reused = ofMedia.filter((spend) => spend.reused).length;
    const counted = (n: number) => `${n} ${media}${n === 1 ? "" : "s"}`;
    const price = (unit: string, total: { amount: number; count: number }) =>
      media === "video"
        ? `Quoted ${describeCost({ amount: total.amount, unit })} for ${counted(total.count)}`
        : `Spent ${describeCost({ amount: total.amount, unit })} on ${counted(total.count)}`;
    return [
      ...[...totals].map(([unit, total]) => price(unit, total)),
      ...(unpriced ? [`${counted(unpriced)} generated at a price the provider didn't name`] : []),
      ...(reused ? [`${counted(reused)} reused, nothing spent`] : []),
    ];
  });
}

async function summarize(
  graph: FlowGraph,
  result: RunResult,
  context: NodeExecutionContext,
  everyNode: boolean,
): Promise<FlowRunOutcome> {
  const errors = [...runFailures(result)].map(([nodeId, message]) => ({ nodeId, message }));
  // An image leaves the run as its bytes. One whose file changed since the
  // run read it has none to give, so its node failed, as one after it would.
  const leaving = async (nodeId: string, value: PortValue): Promise<WholeValue | undefined> => {
    try {
      return await wholeValue(context, value);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!errors.some((each) => each.nodeId === nodeId)) errors.push({ nodeId, message });
      return undefined;
    }
  };

  // What a flow returns is what a human marked with Expose — the same
  // declaration App mode renders its published view from, rather than a
  // second notion of "the output" that could disagree with it.
  const types = new Map(graph.nodes.map((node) => [node.id, node.type]));
  const results: FlowRunOutcome["results"] = [];
  for (const { nodeId, port } of flowRunOutputs(graph)) {
    const value = result.outputs.get(nodeId)?.[port];
    const whole = value && (await leaving(nodeId, value));
    if (whole) results.push({ nodeId, nodeType: types.get(nodeId) ?? "", port, value: whole });
  }

  const outputs: FlowRunOutcome["outputs"] = [];
  for (const { id, type } of everyNode ? graph.nodes : []) {
    const given = result.outputs.get(id);
    if (!given) continue;
    const values: Record<string, WholeValue> = {};
    for (const [port, value] of Object.entries(given)) {
      const whole = await leaving(id, value);
      if (whole) values[port] = whole;
    }
    outputs.push({ nodeId: id, nodeType: type, values });
  }

  // No fallback when nothing is exposed. Inferring results from the graph's
  // shape — everything nothing consumes — promotes the graph's debris to an
  // answer, and a caller can't tell the guess from the real thing. Say so
  // rather than invent, as architecture.md's Compatibility section rules.
  // `--all` is how you see every node's value.
  return { outputs, errors, results };
}
