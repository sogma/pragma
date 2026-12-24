// The space's generation log: a line for each model call, for each Flow
// run's start, end and reads, and for a moved file, kept a week for the
// assistant and agents to read.
//
// Nothing in Pragma reads it back to decide what to do: reuse, retries and
// results stay with run memory and the job store. A failed write is said on
// the console and never fails the call it records.
import { randomUUID } from "node:crypto";
import { findSpaceId, keepsGenerationLog, loadGlobalConfig } from "../config/loadConfig.ts";
import type { GenerationCost, RunStart } from "../protocol/api.ts";
import type { TokenUsage } from "../protocol/tokenUsage.ts";
import { generationStore } from "./generationStore.ts";
import type { JobRecord } from "./jobs.ts";

export const GENERATION_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

// A prompt or a reply, a value, one item of a list, and how many items.
const TEXT_LIMIT = 4000;
const ITEM_LIMIT = 500;
const LIST_LIMIT = 50;
const VALUE_KEYS = 30;
// Past this many calls in one run, a call keeps where it came from and how
// it ended, so a long For Each can't fill the log with prompts.
const FULL_CALLS_PER_RUN = 100;
const LINE_LIMIT = 64 * 1024;

export type CallMedia = "text" | "options" | "objects" | "image" | "video" | "turn";

export type CallOutcome = "answered" | "failed" | "reused" | "started" | "joined";

/** One model call: where it came from (a Flow's run and node, or a thread and
 * its scope), what was sent and what came back. A job's call is kept as it
 * starts, and its end as a line of its own naming the job. */
export interface CallFacts {
  media: CallMedia;
  flow?: string;
  run?: string;
  node?: string;
  thread?: string;
  scope?: string;
  model: string;
  effort?: string;
  prompt?: string;
  values?: Record<string, string>;
  settings?: Record<string, string | number | boolean>;
  files?: readonly string[];
  searches?: readonly string[];
  reply?: string;
  outputs?: readonly string[];
  outcome: CallOutcome;
  error?: string;
  warnings?: readonly string[];
  notes?: readonly string[];
  cost?: GenerationCost;
  usage?: TokenUsage;
  steps?: number;
  finish?: string;
  job?: string;
  ms?: number;
  contextPrepMs?: number;
}

/** A Flow run's start or end. */
export interface RunFacts {
  flow: string;
  run: string;
  event: "start" | "end";
  started?: RunStart;
  node?: string;
  document?: string;
  outcome?: "finished" | "failed" | "cancelled";
  errors?: readonly { node: string; message: string }[];
}

const TRACE_ID = /^[\w.:-]{1,128}$/;

/** The run and node a request says it belongs to, each left out unless it
 * is a short id: a request's own word, which only files its line. */
export function traceOf(body: { run?: unknown; node?: unknown }): { run?: string; node?: string } {
  const id = (value: unknown) => (typeof value === "string" && TRACE_ID.test(value) ? value : undefined);
  const run = id(body.run);
  const node = id(body.node);
  return { ...(run ? { run } : {}), ...(node ? { node } : {}) };
}

/** The id a space's lines are kept under; undefined for a space not
 * registered, whose calls go unlogged. */
export function spaceIdOf(spaceRoot: string): string | undefined {
  return findSpaceId(loadGlobalConfig(), spaceRoot);
}

// What a provider's message may carry that never belongs in a log: a key, a
// token, a signed link's signature, a password in a link.
const SECRETS: readonly [RegExp, string][] = [
  [/\b(https?:\/\/)[^\s/@:"'<>]+:[^\s/@"'<>]+@/gi, "$1[removed]@"],
  [
    /(\bhttps?:\/\/[^\s?#"'<>]+)\?(?=[^\s"'<>]*\b(?:x-amz-[\w-]*|signature|sig|token|key|credential|auth|expires|policy|secret|password|session)\w*=)[^\s"'<>]*/gi,
    "$1?[removed]",
  ],
  [/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, "$1 [removed]"],
  [
    /\b((?:api[_-]?key|access[_-]?token|secret|password|token|authorization)["']?\s*[:=]\s*["']?)[^\s"',;&]{6,}/gi,
    "$1[removed]",
  ],
  [
    /\b(?:sk-[\w-]{16,}|AIza[\w-]{30,}|xai-[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|r8_[A-Za-z0-9]{20,}|gsk_[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16})/g,
    "[removed]",
  ],
];

/** A message with every key, token and signature the log never keeps taken
 * out. */
export function withoutSecrets(text: string): string {
  return SECRETS.reduce((kept, [pattern, replacement]) => kept.replace(pattern, replacement), text);
}

function cut(text: string, limit = TEXT_LIMIT): string {
  return text.length > limit
    ? `${text.slice(0, limit)}… (${text.length.toLocaleString("en-US")} characters in all)`
    : text;
}

function listed(items: readonly string[] | undefined, secret = false): string[] | undefined {
  if (!items?.length) return undefined;
  return items.slice(0, LIST_LIMIT).map((item) => cut(secret ? withoutSecrets(item) : item, ITEM_LIMIT));
}

function valuesCut(values: Record<string, string> | undefined): Record<string, string> | undefined {
  const entries = Object.entries(values ?? {});
  if (entries.length === 0) return undefined;
  return Object.fromEntries(entries.slice(0, VALUE_KEYS).map(([key, value]) => [key, cut(value)]));
}

const defined = (fields: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

function callFields(call: CallFacts, full: boolean): Record<string, unknown> {
  const { prompt, values, settings, files, searches, reply, outputs, error, warnings, notes, ...rest } = call;
  return defined({
    ...rest,
    outputs: listed(outputs),
    error: error === undefined ? undefined : cut(withoutSecrets(error), ITEM_LIMIT * 2),
    warnings: listed(warnings, true),
    notes: listed(notes, true),
    ...(full
      ? {
          prompt: prompt === undefined ? undefined : cut(prompt),
          values: valuesCut(values),
          settings,
          files: listed(files),
          searches: listed(searches),
          reply: reply === undefined ? undefined : cut(reply),
        }
      : { short: true }),
  });
}

// Calls kept whole so far, by space and run; the oldest runs are forgotten.
const callsByRun = new Map<string, number>();

function keepsWhole(spaceId: string, run: string | undefined): boolean {
  if (run === undefined) return true;
  const key = `${spaceId}/${run}`;
  const count = (callsByRun.get(key) ?? 0) + 1;
  callsByRun.delete(key);
  callsByRun.set(key, count);
  if (callsByRun.size > 500) callsByRun.delete(callsByRun.keys().next().value as string);
  return count <= FULL_CALLS_PER_RUN;
}

async function append(spaceId: string | undefined, kind: string, fields: Record<string, unknown>): Promise<void> {
  if (spaceId === undefined || !keepsGenerationLog(loadGlobalConfig())) return;
  try {
    await generationStore().append({ id: randomUUID(), spaceId, at: Date.now(), kind, ...fields });
  } catch (error) {
    console.error("Couldn't write to the generation log:", error);
  }
}

export function recordCall(spaceId: string | undefined, call: CallFacts): Promise<void> {
  if (spaceId === undefined) return Promise.resolve();
  const whole = callFields(call, keepsWhole(spaceId, call.run));
  return append(spaceId, "call", JSON.stringify(whole).length > LINE_LIMIT ? callFields(call, false) : whole);
}

export function recordRun(spaceId: string | undefined, run: RunFacts): Promise<void> {
  const errors = run.errors?.slice(0, LIST_LIMIT).map(({ node, message }) => ({
    node: cut(node, ITEM_LIMIT),
    message: cut(withoutSecrets(message), ITEM_LIMIT * 2),
  }));
  return append(spaceId, "run", defined({ ...run, errors: errors?.length ? errors : undefined }));
}

/** A file a run read, by its address: what decides who may read the run's
 * prompts. */
export function recordRead(
  spaceId: string | undefined,
  read: { flow: string; run: string; path: string },
): Promise<void> {
  return append(spaceId, "read", read);
}

/** An entry moved or renamed, so a reader finds its lines under its new path. */
export function recordMove(spaceId: string | undefined, from: string, to: string): Promise<void> {
  return append(spaceId, "moved", { from, to });
}

/** How a job ended, under the job's id, which its call's line names. */
export function recordJobEnd(job: JobRecord): Promise<void> {
  const output = job.file === undefined ? undefined : job.folder ? `${job.folder}/${job.file}` : job.file;
  return append(
    job.spaceId,
    "job",
    defined({
      job: job.id,
      outcome: job.stage,
      output,
      thread: job.thread?.id,
      error: job.error === undefined ? undefined : cut(withoutSecrets(job.error), ITEM_LIMIT * 2),
    }),
  );
}

/** Renames a run's start kept as "canvas" to "graph", before a host serves.
 * A failure is said on the console and leaves the lines for the next start. */
export async function moveCanvasStarts(): Promise<void> {
  for (const spaceId of Object.keys(loadGlobalConfig().spaces ?? {})) {
    await generationStore()
      .rewrite(spaceId, (line) =>
        line.kind === "run" && line.started === "canvas" ? { ...line, started: "graph" satisfies RunStart } : line,
      )
      .catch((error: unknown) => console.error("Couldn't update the generation log:", error));
  }
}

/** Lets each registered space's days past the week go. */
export async function pruneGenerationLogs(): Promise<void> {
  const before = Date.now() - GENERATION_KEEP_MS;
  for (const spaceId of Object.keys(loadGlobalConfig().spaces ?? {})) {
    await generationStore()
      .prune(spaceId, before)
      .catch((error: unknown) => console.error("Couldn't clear old generation log days:", error));
  }
}
