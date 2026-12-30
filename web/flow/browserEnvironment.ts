// The browser's backing for a flow executor's environment seam
// (src/protocol/flowExecutors.ts). The executors are isomorphic; these are
// the things they cannot be: HTTP to the Flow access routes, an image decoder,
// and the space's scopes. A headless runner supplies its own instead.
import { flowAgentOf } from "../../src/protocol/agentSetup.ts";
import type {
  AccessKind,
  GenerateImageRequestBody,
  GenerateImageResponse,
  GenerateVideoRequestBody,
  GenerateVideoResponse,
  JobView,
} from "../../src/protocol/api.ts";
import { bytesToBase64 } from "../../src/protocol/base64.ts";
import { formatClock, readClock } from "../../src/protocol/datePlaceholders.ts";
import {
  describeContextSent,
  type FlowAccess,
  type NodeExecutionContext,
  type PortValue,
  type TextGeneration,
} from "../../src/protocol/flowExecutors.ts";
import type { ClassQuery } from "../../src/protocol/loadClassNode.ts";
import { formatAddressLink, resolveDeclaredPath } from "../../src/protocol/relativeReference.ts";
import { dirnameOf, formatRootedPath, parseRootedPath } from "../../src/protocol/rootedPath.ts";
import { setupNeedOf } from "../../src/protocol/setupNeed.ts";
import { usageOf } from "../../src/protocol/tokenUsage.ts";
import type { FlowCapabilityDeclaration } from "../../src/protocol/types.ts";
import { wholeValues } from "../../src/protocol/wholeValue.ts";
import {
  fetchCanvasLayers,
  fetchFile,
  fetchFileRaw,
  fetchKeptFile,
  requestFlowAddRow,
  requestFlowAddToNote,
  requestFlowClassRows,
  requestFlowContextScopes,
  requestFlowDependencies,
  requestFlowFindImage,
  requestFlowFindVideo,
  requestFlowGenerate,
  requestFlowGenerateImage,
  requestFlowGenerateObjects,
  requestFlowGenerateOptions,
  requestFlowGenerateVideo,
  requestFlowImage,
  requestFlowMatchDocuments,
  requestFlowRead,
  requestFlowReferenceNotes,
  requestFlowSaveImage,
  requestFlowUpdateRow,
  requestFlowWrite,
  requestFlowWriteTable,
} from "../core/apiClient.ts";
import type { ChatAgent } from "../core/chatAgents.ts";
import { scopesOf } from "../core/spaceTree.ts";
import { randomId } from "../lib/randomId.ts";
import type { DialogService } from "../services/dialog.ts";
import type { LlmCallOutcome } from "../services/modelConsole.ts";
import type { AppletCalls } from "./appletCalls.ts";
import { flowCanvasPicture } from "./canvasPreviews.ts";
import { flowTreePath } from "./flowPaths.ts";
import { jobsFeed } from "./jobsFeed.ts";
import { fitImagesForModel } from "./modelImages.ts";

// The route answers once the job is recorded, and the run waits on the job
// through the window's jobs feed, never holding a request for a result's
// minutes: a browser keeps only a few connections to one host open at once.
//
// The start is never aborted with the run: the job may be paid for by the
// time the host answers, and its id is what lets a cancelled run cancel it.
async function generateVideo(
  kind: AccessKind,
  path: string,
  body: GenerateVideoRequestBody,
  signal?: AbortSignal,
  jobStarting?: JobStarting,
): Promise<GenerateVideoResponse> {
  const started = await answered((startId) => requestFlowGenerateVideo(kind, path, { ...body, startId }), jobStarting);
  if (!("job" in started)) return started;
  const job = await savedJob(path, started.job, signal, "clip", body.folder);
  return {
    path: job.result,
    model: job.model,
    take: started.take,
    reused: false,
    resumed: started.resumed,
    warnings: job.warnings ?? [],
    ...(!started.resumed && job.notes?.length ? { notes: job.notes } : {}),
    ...(!started.resumed && job.quote ? { quote: job.quote } : {}),
  };
}

// An image a provider makes within the request comes back in it; one it
// makes as a job is waited on as a clip is, then read from where it saved.
async function generateImage(
  kind: AccessKind,
  path: string,
  body: GenerateImageRequestBody,
  signal?: AbortSignal,
  jobStarting?: JobStarting,
): Promise<GenerateImageResponse> {
  const started = await answered((startId) => requestFlowGenerateImage(kind, path, { ...body, startId }), jobStarting);
  if (!("job" in started)) return started;
  const job = await savedJob(path, started.job, signal, "image", body.folder);
  const file = await fetchFileRaw(job.file ?? job.result);
  if (!file.ok) throw new Error(`The image was saved, but couldn't be read: ${file.status} ${file.statusText}`);
  return {
    image: {
      mediaType: file.headers.get("content-type") ?? "application/octet-stream",
      data: bytesToBase64(new Uint8Array(await file.arrayBuffer())),
    },
    path: job.result,
    model: job.model,
    take: started.take,
    reused: false,
    warnings: job.warnings ?? [],
    ...(!started.resumed && job.notes?.length ? { notes: job.notes } : {}),
    ...(!started.resumed && job.quote ? { cost: job.quote } : {}),
  };
}

// A run's job once it saved its result. A stopped wait says the host still
// saves it, as it does.
async function savedJob(
  path: string,
  id: string,
  signal: AbortSignal | undefined,
  noun: "clip" | "image",
  folder: string,
): Promise<JobView & { result: string }> {
  let job: JobView;
  try {
    job = await jobsFeed().wait(path, id, signal);
  } catch (error) {
    if (!signal?.aborted) throw error;
    const reason = signal.reason instanceof Error ? signal.reason.message : "the run stopped";
    throw new Error(
      `Stopped waiting for the ${noun}: ${reason}. It is still being made, and Pragma saves it into ${folder.replace(/\/+$/, "")}/ when it's done.`,
    );
  }
  if (job.stage !== "saved" || job.result === undefined) {
    throw new Error(job.error ?? `The job ended without ${noun === "clip" ? "a clip" : "an image"}.`);
  }
  return { ...job, result: job.result };
}

/** Called as an async job's start is sent, with the id the start goes with,
 * which the job carries from the moment it is recorded; the function it
 * returns hears the job's id once the host answers, or nothing when no job
 * started. */
export type JobStarting = (startId: string) => (job?: string) => void;

export type EnsureAgent = (agent: ChatAgent) => Promise<boolean>;

async function answered<T>(send: (startId?: string) => Promise<T>, jobStarting: JobStarting | undefined): Promise<T> {
  if (!jobStarting) return send();
  const startId = randomId();
  const started = jobStarting(startId);
  let answer: T | undefined;
  try {
    answer = await send(startId);
    return answer;
  } finally {
    const job = (answer as { job?: unknown } | undefined)?.job;
    started(typeof job === "string" ? job : undefined);
  }
}

const browserAccess: FlowAccess = {
  read: requestFlowRead,
  image: requestFlowImage,
  canvasPicture: flowCanvasPicture,
  classRows: requestFlowClassRows,
  matchDocuments: requestFlowMatchDocuments,
  referenceNotes: requestFlowReferenceNotes,
  write: requestFlowWrite,
  addRow: requestFlowAddRow,
  updateRow: requestFlowUpdateRow,
  writeTable: requestFlowWriteTable,
  addToNote: requestFlowAddToNote,
  saveImage: requestFlowSaveImage,
  findImage: requestFlowFindImage,
  findVideo: requestFlowFindVideo,
  generate: async (kind, path, body, signal) => requestFlowGenerate(kind, path, await fitImagesForModel(body), signal),
  generateOptions: async (kind, path, body, signal) =>
    requestFlowGenerateOptions(kind, path, await fitImagesForModel(body), signal),
  generateObjects: async (kind, path, body, signal) =>
    requestFlowGenerateObjects(kind, path, await fitImagesForModel(body), signal),
  generateImage,
  generateVideo,
  // A canvas that can't be read here asks for nothing: the read that follows
  // says why.
  canvasLayers: (_kind, path, targetPath) =>
    fetchCanvasLayers(formatRootedPath(resolveDeclaredPath(dirnameOf(path), targetPath))).catch(() => []),
};

/** Where a run records each text generation, by the node that made it: the
 * Console entry, written as every Flow's is, and what the model couldn't
 * have as context, for the surface the run reports on. */
export interface GenerationRecord {
  log(nodeId: string, outcome: LlmCallOutcome): void;
  warned(nodeId: string, warnings: readonly string[]): void;
}

// What a call gave, as the Console's entries: its reply, each candidate, or
// each object as its JSON.
function givenEntries(result: Extract<TextGeneration, { failed: false }>["result"]): string[] {
  if ("reply" in result) return [result.reply];
  if ("objects" in result) return result.objects.map((object) => JSON.stringify(object));
  return result.options;
}

// What went as context is the Console's to show, whichever surface started
// the run; only a warning stays on the surface itself.
function recordGeneration(record: GenerationRecord, nodeId: string, generation: TextGeneration): void {
  if (generation.failed) {
    const { error } = generation;
    const message = error instanceof Error ? error.message : "Request failed.";
    record.log(nodeId, { failed: true, message, need: setupNeedOf(error), usage: usageOf(error) });
    return;
  }
  const { result } = generation;
  const options = givenEntries(result);
  const passedOn = "reply" in result ? (result.pictures ?? []).map((picture) => picture.path) : [];
  const described = result.context && describeContextSent(result.context);
  const context = described && [...described, ...(passedOn.length ? ["Passed on with the reply:", ...passedOn] : [])];
  const effort = result.effort ? { effort: result.effort } : {};
  const warnings = (result.context?.messages ?? []).filter((message) => message.level === "warn");
  const said = { ...(context ? { context } : {}), ...(warnings.length ? { warn: true } : {}) };
  const { model, usage, modelMs, inputEstimate } = result;
  record.log(nodeId, { failed: false, model, ...effort, options, ...said, usage, modelMs, inputEstimate });
  if (warnings.length) {
    record.warned(
      nodeId,
      warnings.map((message) => message.text),
    );
  }
}

/** A run's context, with the environment half filled in. The caller supplies
 * only what is specific to *this* Flow and *this* view of it; everything an
 * executor needs from the browser itself comes from here, so the view never
 * restates it. */
export function createFlowContext(
  flow: Omit<
    NodeExecutionContext,
    "access" | "decodeImageDimensions" | "scopes" | "clock" | "generated" | "ensureContext" | "computeApplet"
  > & {
    // The caller's to dispose of once its runs are over.
    applets: Pick<AppletCalls, "compute">;
    jobStarting?: JobStarting;
    ensureAgent?: EnsureAgent;
    generations: GenerationRecord;
    // Several grants in one prompt, true once all are allowed.
    ensureCapabilities: (needs: readonly FlowCapabilityDeclaration[]) => Promise<boolean>;
    // The id the generation log files this run's reads and calls under.
    run?: string;
  },
): NodeExecutionContext {
  const { applets, jobStarting, generations, ensureAgent, ensureCapabilities, run, ...context } = flow;
  // A wire can choose a different agent on each iteration. Ask once per
  // agent in this run, including when the user declines.
  const approvals = new Map<ChatAgent, Promise<boolean>>();
  const traced = <T extends object>(body: T): T => (run === undefined ? body : { ...body, run });
  return {
    ...context,
    ensureCapabilities,
    checkDependencies: async (checks, clock) => {
      // A column supplied by a toolkit's open Table has no saved target.
      // Its grant stays with the permissions and the runtime wire.
      const ids = new Set(
        checks.filter(({ file, capability }) => file || !("path" in capability)).map(({ node }) => node.id),
      );
      const picked = [...context.pickedImages.keys()];
      return ids.size
        ? requestFlowDependencies(context.flowPath, [...ids], picked, formatClock(clock), context.signal)
        : [];
    },
    ensureContext: async (address) => {
      const { scopes } = await requestFlowContextScopes("flow", context.flowPath, address, context.signal);
      return ensureCapabilities(
        scopes.map((scope) => ({ type: "sendContext", path: formatAddressLink(parseRootedPath(scope)) })),
      );
    },
    generated: (nodeId, generation) => recordGeneration(generations, nodeId, generation),
    computeApplet: (call) => applets.compute(call, context.signal),
    access: {
      ...browserAccess,
      read: (kind, path, targetPath) => requestFlowRead(kind, path, targetPath, run),
      image: (kind, path, image) => requestFlowImage(kind, path, image, run),
      canvasPicture: (kind, path, targetPath, replacements) =>
        flowCanvasPicture(kind, path, targetPath, replacements, { run, signal: context.signal }),
      classRows: (kind, path, targetPath, query) => requestFlowClassRows(kind, path, targetPath, query, run),
      referenceNotes: (kind, path, node, query) => requestFlowReferenceNotes(kind, path, node, query, run),
      saveImage: (kind, path, request) => requestFlowSaveImage(kind, path, traced(request)),
      findImage: (kind, path, body) => requestFlowFindImage(kind, path, traced(body)),
      findVideo: (kind, path, body) => requestFlowFindVideo(kind, path, traced(body)),
      generate: async (kind, path, body, signal) => {
        const choice = flowAgentOf(body.model ?? body.expectedDefault);
        if (choice && ensureAgent) {
          signal?.throwIfAborted();
          const approval = approvals.get(choice.agent) ?? ensureAgent(choice.agent);
          approvals.set(choice.agent, approval);
          if (!(await approval)) throw new Error(`Permission denied to use ${choice.name} in this space.`);
          signal?.throwIfAborted();
        }
        return browserAccess.generate(kind, path, traced(body), signal);
      },
      generateOptions: (kind, path, body, signal) => browserAccess.generateOptions(kind, path, traced(body), signal),
      generateObjects: (kind, path, body, signal) => browserAccess.generateObjects(kind, path, traced(body), signal),
      generateImage: (kind, path, body, signal) => generateImage(kind, path, traced(body), signal, jobStarting),
      generateVideo: (kind, path, body, signal) => generateVideo(kind, path, traced(body), signal, jobStarting),
    },
    decodeImageDimensions,
    scopes: async (dir) => scopesOf(dir),
    clock: readClock(new Date()),
  };
}

/** The capability-gated reads a run makes, made as the open Flow for the
 * editor's own pickers; nothing while no Flow is open. Then the files its
 * nodes name, read from its folder: an Applet as kept, since it runs. */
export function editorReads(flowPath: () => string | undefined) {
  return {
    loadFile: (stored: string) => fetchFile(flowTreePath(flowPath() ?? "", stored)),
    loadApplet: (stored: string) => fetchKeptFile(flowTreePath(flowPath() ?? "", stored)),
    read: async (targetPath: string) => {
      const path = flowPath();
      return path === undefined ? undefined : requestFlowRead("flow", path, targetPath);
    },
    // An Applet's frame takes each image as its bytes.
    wholeInputs: (inputs: Record<string, PortValue>) =>
      wholeValues({ access: browserAccess, flowPath: flowPath() ?? "" }, inputs),
    classRows: async (targetPath: string, query: ClassQuery) => {
      const path = flowPath();
      return path === undefined ? undefined : requestFlowClassRows("flow", path, targetPath, query);
    },
    referenceFields: async (node: string) => {
      const path = flowPath();
      return path === undefined ? undefined : requestFlowReferenceNotes("flow", path, node, { text: "" });
    },
  };
}

/** The ask a For Each zone makes once an item has generated, before the
 * rest start (docs/protocol.md, For Each zones): what the item made is
 * already where its results land, and Stop ends the run there. */
export function confirmRestDialog(
  dialog: Pick<DialogService, "confirm">,
): NonNullable<NodeExecutionContext["confirmRest"]> {
  return ({ done, rest, word }) => {
    const noun = word.toLowerCase();
    return dialog.confirm({
      title: `${word} ${done} done`,
      message:
        rest === 1
          ? `Look at what it made before the last ${noun} starts.`
          : `Look at what it made before the other ${rest} ${noun}s start.`,
      confirmLabel: `Continue with ${rest} more`,
      cancelLabel: "Stop",
    });
  };
}

// Reads the pixel dimensions out of the image bytes themselves, the same way
// the graph's own dropzone preview does, rather than trusting OS or space
// file metadata that either source could lack or lie about.
export function decodeImageDimensions(mediaType: string, data: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error("Could not read the image's dimensions"));
    img.src = `data:${mediaType};base64,${data}`;
  });
}
