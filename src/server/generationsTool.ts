// The space's generation log as a model or an agent reads it: each Flow run
// with the calls and reads it made, or the assistant's own calls, newest
// first. A reader sees a run only where it may see the Flow, and a call's
// prompts and replies only where it may see every file that went into them.
import { z } from "zod";
import { keepsGenerationLog, loadGlobalConfig } from "../config/loadConfig.ts";
import type { GenerationCost, RunStart } from "../protocol/api.ts";
import { localDay } from "../protocol/localDay.ts";
import { formatUsage, isTokenUsage, sumUsage } from "../protocol/tokenUsage.ts";
import { type CallFacts, GENERATION_KEEP_MS, spaceIdOf } from "./generationLog.ts";
import { type GenerationLine, generationStore } from "./generationStore.ts";
import { addressKey } from "./proposedChanges.ts";
import type { SpaceReader, SpaceTool } from "./spaceReader.ts";

/** A call as a reader gets it: a job's call ends as its job did. `withheld`
 * says its prompts and replies were left out. */
export interface LoggedCall extends Omit<CallFacts, "outcome"> {
  at: number;
  outcome: CallFacts["outcome"] | "saved" | "cancelled";
  short?: boolean;
  withheld?: boolean;
}

export interface LoggedRun {
  run: string;
  flow: string;
  at: number;
  endedAt?: number;
  started?: RunStart;
  node?: string;
  document?: string;
  outcome?: "finished" | "failed" | "cancelled";
  errors: { node: string; message: string }[];
  calls: LoggedCall[];
  reads: string[];
  withheld?: boolean;
}

export type LoggedEntry = ({ type: "run" } & LoggedRun) | ({ type: "call" } & LoggedCall);

export interface GenerationsQuery {
  flow?: string;
  node?: string;
  failed?: boolean;
  /** The assistant's own calls in place of Flow runs. */
  assistant?: boolean;
  limit?: number;
}

// Off, the days kept from before aren't read either: off means nothing from
// the log reaches a model.
const GENERATION_LOG_OFF =
  "The generation log is off, so no runs are kept to read. Turn on Log generations in Settings → AI Models.";

const DEFAULT_ENTRIES = 5;
const MOST_ENTRIES = 50;
const TEXT_FIELDS = ["prompt", "values", "reply", "searches"] as const;

const segments = (address: string) => address.split("/").filter(Boolean);

// An address as the moves after its line left it: a move of it, or of a
// folder holding it. After is by place in the log, since a move and a call
// can share a millisecond.
function forward(address: string, index: number, moves: readonly (readonly [number, GenerationLine])[]): string {
  let parts = segments(address);
  for (const [at, move] of moves) {
    if (at <= index || typeof move.from !== "string" || typeof move.to !== "string") continue;
    const from = segments(move.from);
    if (from.length > parts.length || addressKey(parts.slice(0, from.length).join("/")) !== addressKey(move.from)) {
      continue;
    }
    parts = [...segments(move.to), ...parts.slice(from.length)];
  }
  return parts.join("/");
}

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

function callOf(line: GenerationLine, ends: ReadonlyMap<string, GenerationLine>): LoggedCall {
  const { id: _id, spaceId: _space, kind: _kind, ...facts } = line;
  const call = facts as unknown as LoggedCall;
  if (!isTokenUsage(call.usage)) delete call.usage;
  const end = call.job === undefined ? undefined : ends.get(call.job);
  if (!end) return call;
  const output = text(end.output);
  const error = text(end.error);
  return {
    ...call,
    outcome: (text(end.outcome) as LoggedCall["outcome"] | undefined) ?? call.outcome,
    ...(output ? { outputs: [output] } : {}),
    ...(error ? { error } : {}),
    ms: end.at - call.at,
  };
}

function withoutText(call: LoggedCall): LoggedCall {
  const kept: Record<string, unknown> = { ...call, withheld: true };
  for (const field of TEXT_FIELDS) delete kept[field];
  return kept as unknown as LoggedCall;
}

// A call as far as the reader may see what went into it: files it can't
// see are left out, and with them the text they could have reached.
async function shownCall(call: LoggedCall, reader: SpaceReader, tainted: boolean): Promise<LoggedCall> {
  const files: string[] = [];
  for (const file of call.files ?? []) if (await reader.sees(file)) files.push(file);
  const hidden = files.length < (call.files?.length ?? 0);
  const shown = { ...call, ...(call.files ? { files } : {}) };
  return tainted || hidden ? withoutText(shown) : shown;
}

/** The space's runs and calls a reader may see, newest first. `threads` lets
 * the assistant's own calls be asked for. */
export async function readGenerations(
  spaceId: string,
  reader: SpaceReader,
  query: GenerationsQuery,
  threads: boolean,
): Promise<LoggedEntry[]> {
  const lines = await generationStore().read(spaceId, Date.now() - GENERATION_KEEP_MS);
  const moves = lines.flatMap((line, index) => (line.kind === "moved" ? [[index, line] as const] : []));
  const ends = new Map(lines.filter((line) => line.kind === "job").map((line) => [String(line.job), line]));
  const runs = new Map<string, LoggedRun>();
  const loose: LoggedCall[] = [];
  const runOf = (line: GenerationLine, index: number): LoggedRun | undefined => {
    const id = text(line.run);
    const flow = text(line.flow);
    if (id === undefined || flow === undefined) return undefined;
    let run = runs.get(id);
    if (!run) {
      run = { run: id, flow: forward(flow, index, moves), at: line.at, errors: [], calls: [], reads: [] };
      runs.set(id, run);
    }
    return run;
  };
  for (const [index, line] of lines.entries()) {
    if (line.kind === "call") {
      const call = callOf(line, ends);
      const flow = text(line.flow);
      if (flow !== undefined) call.flow = forward(flow, index, moves);
      const run = runOf(line, index);
      if (run) run.calls.push(call);
      else loose.push(call);
    } else if (line.kind === "read") {
      const path = text(line.path);
      if (path !== undefined) runOf(line, index)?.reads.push(forward(path, index, moves));
    } else if (line.kind === "run") {
      const run = runOf(line, index);
      if (!run) continue;
      if (line.event === "start") {
        run.at = line.at;
        Object.assign(run, {
          ...(text(line.started) ? { started: line.started } : {}),
          ...(text(line.node) ? { node: line.node } : {}),
          ...(text(line.document) ? { document: forward(String(line.document), index, moves) } : {}),
        });
      } else {
        run.endedAt = line.at;
        if (text(line.outcome)) run.outcome = line.outcome as LoggedRun["outcome"];
        if (Array.isArray(line.errors)) run.errors = line.errors as LoggedRun["errors"];
      }
    }
  }

  const wanted = query.flow?.trim().replace(/^\/+/, "");
  const failed = (call: LoggedCall) => call.outcome === "failed" || call.outcome === "cancelled";
  const entries: LoggedEntry[] = [];
  if (query.assistant) {
    if (!threads) return [];
    for (const call of loose) {
      if (call.thread === undefined || !(await reader.sees(call.scope ?? "", true))) continue;
      if (query.failed && !failed(call)) continue;
      entries.push({ type: "call", ...(await shownCall(call, reader, false)) });
    }
  } else {
    const flowCalls = loose.filter((call) => call.flow !== undefined && call.thread === undefined);
    const all: LoggedRun[] = [
      ...runs.values(),
      ...flowCalls.map((call) => ({
        run: "",
        flow: call.flow as string,
        at: call.at,
        errors: [],
        calls: [call],
        reads: [],
      })),
    ];
    for (const run of all) {
      if (wanted !== undefined && addressKey(run.flow) !== addressKey(wanted)) continue;
      if (!(await reader.sees(run.flow))) continue;
      const node = query.node;
      const calls = node === undefined ? run.calls : run.calls.filter((call) => call.node === node);
      const errors = node === undefined ? run.errors : run.errors.filter((error) => error.node === node);
      if (node !== undefined && calls.length === 0 && errors.length === 0 && run.node !== node) continue;
      if (query.failed && run.outcome !== "failed" && errors.length === 0 && !calls.some(failed)) continue;
      const reads: string[] = [];
      for (const read of new Set(run.reads)) if (await reader.sees(read)) reads.push(read);
      const documentSeen = run.document === undefined || (await reader.sees(run.document));
      const tainted = reads.length < new Set(run.reads).size || !documentSeen;
      const shown: LoggedCall[] = [];
      for (const call of calls) shown.push(await shownCall(call, reader, tainted));
      const { document, ...rest } = run;
      entries.push({
        type: "run",
        ...rest,
        ...(documentSeen && document !== undefined ? { document } : {}),
        errors,
        calls: shown,
        reads,
        ...(tainted ? { withheld: true } : {}),
      });
    }
  }
  const limit = Math.min(Math.max(1, Math.trunc(query.limit ?? DEFAULT_ENTRIES)), MOST_ENTRIES);
  // Reversed first, so entries of the same millisecond keep the later first.
  return entries
    .reverse()
    .sort((a, b) => b.at - a.at)
    .slice(0, limit);
}

function when(at: number): string {
  const date = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${localDay(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

const seconds = (ms: number) => (ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`);

const cost = (spent: GenerationCost) => `${Number(spent.amount.toFixed(4))} ${spent.unit}`;

const NODE_NAMES: Record<LoggedCall["media"], string> = {
  text: "Generate Text",
  options: "Generate Options",
  objects: "Generate Objects",
  image: "Generate Image",
  video: "Generate Video",
  turn: "Assistant turn",
};

const OUTCOME_WORDS: Record<LoggedCall["outcome"], string> = {
  answered: "answered",
  failed: "failed",
  reused: "found its result already made, nothing spent",
  started: "started a job, not yet ended",
  joined: "joined a job already running, not yet ended",
  saved: "made it as a job",
  cancelled: "cancelled",
};

function startWords(run: LoggedRun): string {
  switch (run.started) {
    case "graph":
      return "from the graph";
    case "app":
      return "in App mode";
    case "generate":
      return `by Generate on ${run.node ?? "a node"}`;
    case "toolkit":
      return `by a toolkit button${run.document ? ` on ${run.document}` : ""}`;
    case "cli":
      return "with pragma run";
    case "agent":
      return "by an agent";
    default:
      return "";
  }
}

function callLines(call: LoggedCall, indent: string): string[] {
  const kind = call.media === "turn" ? "Assistant turn" : call.media === "text" ? "Assistant text" : "Assistant image";
  const head = call.thread
    ? `${kind} at ${when(call.at)}, thread ${call.thread}${call.scope ? ` in \`${call.scope}\`` : ""}`
    : `${call.node ?? "A node"}, ${NODE_NAMES[call.media]}`;
  const facts = [
    call.model ? `on ${call.model}${call.effort ? ` at ${call.effort} effort` : ""}` : "",
    `${OUTCOME_WORDS[call.outcome] ?? call.outcome}${call.ms !== undefined ? ` after ${seconds(call.ms)}` : ""}`,
    call.contextPrepMs !== undefined ? `context prepared in ${call.contextPrepMs} ms` : "",
    call.steps !== undefined ? `${call.steps} steps` : "",
    call.usage ? formatUsage(call.usage) : "",
    call.cost ? cost(call.cost) : "",
  ].filter(Boolean);
  const more = `${indent}  `;
  const settings = Object.entries(call.settings ?? {}).map(([key, value]) => `${key} ${value}`);
  const values = Object.entries(call.values ?? {}).map(([key, value]) => `${key} = ${JSON.stringify(value)}`);
  return [
    `${indent}${head}: ${facts.join(", ")}`,
    ...(call.error ? [`${more}Error: ${call.error}`] : []),
    ...(call.prompt !== undefined ? [`${more}Prompt: ${call.prompt}`] : []),
    ...(values.length ? [`${more}Values: ${values.join("; ")}`] : []),
    ...(settings.length ? [`${more}Settings: ${settings.join(", ")}`] : []),
    ...(call.files?.length ? [`${more}Sent: ${call.files.join(", ")}`] : []),
    ...(call.searches?.length ? [`${more}Searched for: ${call.searches.join("; ")}`] : []),
    ...(call.reply !== undefined ? [`${more}Reply: ${call.reply}`] : []),
    ...(call.outputs?.length ? [`${more}Made: ${call.outputs.join(", ")}`] : []),
    ...(call.warnings?.length ? [`${more}Warnings: ${call.warnings.join("; ")}`] : []),
    ...(call.notes?.length ? [`${more}Provider notes: ${call.notes.join("; ")}`] : []),
    ...(call.short ? [`${more}(Kept short: the run had made a hundred calls before it.)`] : []),
    ...(call.withheld ? [`${more}(Its prompt and reply are left out: they used files you can't see.)`] : []),
  ];
}

function runLines(run: LoggedRun, named: boolean): string[] {
  const how = startWords(run);
  const textCalls = run.calls.filter(({ media }) => media === "text" || media === "objects" || media === "options");
  const usage = textCalls.length > 1 ? sumUsage(textCalls.map((call) => call.usage)) : undefined;
  const ended =
    run.outcome === undefined
      ? run.run
        ? "no end recorded"
        : ""
      : `${run.outcome}${run.endedAt !== undefined ? ` after ${seconds(run.endedAt - run.at)}` : ""}`;
  const title = run.run ? "Run" : "A call outside any run";
  const head = `${title}${named ? ` of ${run.flow}` : ""} at ${when(run.at)}${how ? `, started ${how}` : ""}${ended ? `; ${ended}` : ""}`;
  return [
    head,
    ...(usage ? [`  Text total · ${formatUsage(usage)}`] : []),
    ...run.calls.flatMap((call) => callLines(call, "  ")),
    ...run.errors.map((error) => `  Node ${error.node} failed: ${error.message}`),
    ...(run.reads.length ? [`  Read: ${run.reads.join(", ")}`] : []),
  ];
}

/** Entries as a model reads them, up to `limit` characters. */
export function describeGenerations(entries: readonly LoggedEntry[], query: GenerationsQuery, limit?: number): string {
  if (entries.length === 0) {
    const what = query.assistant ? "assistant calls" : query.flow ? `runs of ${query.flow}` : "Flow runs";
    return `The generation log holds no ${query.failed ? "failed " : ""}${what} from the last 7 days that you can see.`;
  }
  const blocks = entries.map((entry) =>
    entry.type === "run" ? runLines(entry, query.flow === undefined).join("\n") : callLines(entry, "").join("\n"),
  );
  let answer = "";
  for (const block of blocks) {
    const next = answer ? `${answer}\n\n${block}` : block;
    if (limit !== undefined && next.length > limit) {
      return answer
        ? `${answer}\n\n(More past this: ask for fewer, or for one node.)`
        : `${block.slice(0, limit)}… (cut short)`;
    }
    answer = next;
  }
  return answer;
}

/** The log's tool, for the assistant (`threads`, its own calls too) and agents. */
export function generationsTool(
  spaceRoot: string,
  reader: SpaceReader,
  { threads, answer }: { threads: boolean; answer?: number },
): SpaceTool {
  return {
    name: "read_generations",
    title: "Read the generation log",
    description:
      "What the space's Flows sent to their models and got back over the last 7 days, run by run, newest first: " +
      "how each run started and ended, each generation's prompt, values, settings, files sent, reply or files " +
      "made, warnings, errors, cost and time, and the files the run read. Use it to find why a Flow gave what it " +
      "gave before changing it. Pass a Flow's path for its runs alone, and a node id for that node's calls." +
      (threads
        ? " Pass assistant as true for the assistant's own calls instead: its turns and the images it made."
        : ""),
    input: {
      flow: z.string().optional().describe("A Flow's path, as the list gives it; leave it out for every Flow"),
      node: z.string().optional().describe("A node's id in that Flow, for its calls alone"),
      failed: z.boolean().optional().describe("True for only runs and calls that failed"),
      ...(threads ? { assistant: z.boolean().optional().describe("True for the assistant's own calls") } : {}),
      limit: z
        .number()
        .int()
        .min(1)
        .max(MOST_ENTRIES)
        .optional()
        .describe("How many runs, newest first; 5 if left out"),
    },
    run: async (input) => {
      if (!keepsGenerationLog(loadGlobalConfig())) return GENERATION_LOG_OFF;
      const spaceId = spaceIdOf(spaceRoot);
      if (spaceId === undefined) return "This space keeps no generation log.";
      const query: GenerationsQuery = {
        ...(typeof input.flow === "string" && input.flow.trim() ? { flow: input.flow } : {}),
        ...(typeof input.node === "string" && input.node.trim() ? { node: input.node.trim() } : {}),
        ...(input.failed === true ? { failed: true } : {}),
        ...(threads && input.assistant === true ? { assistant: true } : {}),
        ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
      };
      return describeGenerations(await readGenerations(spaceId, reader, query, threads), query, answer);
    },
  };
}
