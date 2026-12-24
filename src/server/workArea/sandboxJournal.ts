// Keep operation metadata in the shared log. Bytes stay in the sandbox that
// owns the record, including manual versions retained after Discard.
import { createHash } from "node:crypto";
import { z } from "zod";
import { isWithinAddress } from "../../protocol/rootedPath.ts";
import type { KeepStep } from "./keptTree.ts";
import { assertSandboxId, type createSandboxStore, type LogMark } from "./sandboxStore.ts";
import type { PendingSet, SpaceEntry } from "./spaceFS.ts";
import { address, check } from "./spaceSnapshot.ts";
import type { EntryChange, JobReservation, Operation } from "./stagingBackend.ts";
import { emptySet, emptyTree, heldFiles, type Pending, withoutRepeatedSaves } from "./workingTree.ts";

// A log this long starts over once that at least halves it.
const LONG = 1000;

const id = z.string().min(1);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const counter = z.number().int().nonnegative();
const set = z.strictObject({ sandboxId: id, threadId: id, setId: id });
const entry = z.strictObject({
  path: id,
  kind: z.enum(["file", "directory"]),
  revision: id,
  hash: digest.optional(),
  size: counter.optional(),
  sources: z.array(id).optional(),
});
const step = { test: id, run: id.optional(), flow: z.strictObject({ path: id, revision: id }), node: id };
const operation = {
  operationId: id,
  by: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("user") }),
    z.strictObject({ kind: z.literal("assistant"), turn: id, call: id, request: digest }),
    z.strictObject({ kind: z.literal("picture"), image: id }),
    z.strictObject({ kind: z.literal("test"), job: id.optional(), ...step }),
  ]),
  changes: z
    .array(
      z.strictObject({
        path: id,
        base: entry.optional(),
        before: entry.optional(),
        after: entry.optional(),
        from: id.optional(),
        needs: z.array(id),
      }),
    )
    .min(1),
};
const job = z.strictObject({ jobId: id, path: id, inputs: z.string(), step: z.strictObject(step) });
const target = z.union([z.null(), z.literal("directory"), digest]);
const page = z.strictObject({
  reviewed: digest,
  site: z.string(),
  id: id.optional(),
  queued: z.literal(true).optional(),
});
const body = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("change"), ...operation }),
  z.strictObject({ kind: z.literal("reserved"), job }),
  z.strictObject({ kind: z.literal("settled"), jobId: id }),
  z.strictObject({
    kind: z.literal("intent"),
    decisionId: id,
    steps: z.array(z.strictObject({ path: id, before: target, after: target, page: page.optional() })),
  }),
  z.strictObject({ kind: z.literal("progress"), decisionId: id, index: counter }),
  z.strictObject({ kind: z.literal("undone"), decisionId: id }),
  z.strictObject({ kind: z.literal("kept"), decisionId: id }),
  z.strictObject({ kind: z.literal("discarded"), decisionId: id, recovery: z.array(entry) }),
  z.strictObject({ kind: z.literal("deleted"), revisions: z.array(id).min(1) }),
]);
const line = z.strictObject({ sequence: counter, time: id, set, previous: counter, event: body, checksum: digest });

// The first line stands for every record before it, so it carries whatever a
// later request can still ask about. A decided set is gone for good.
const first = z.strictObject({
  kind: z.literal("start"),
  format: z.literal(1),
  spaceId: id,
  time: id,
  sequence: counter,
  keeps: counter,
  lastKeep: counter,
  sandboxes: z.record(id, counter),
  waiting: z.array(
    z.strictObject({
      set,
      version: counter,
      operations: z.array(z.strictObject({ version: counter, ...operation })),
      jobs: z.array(job),
      settled: z.array(job),
    }),
  ),
  recovered: z.array(z.strictObject({ set, last: counter, file: entry })),
  checksum: digest,
});

export type JournalEvent =
  | { kind: "change"; operation: Operation }
  | { kind: "reserved"; job: JobReservation }
  | { kind: "settled"; jobId: string }
  | { kind: "intent"; decisionId: string; steps: readonly KeepStep[] }
  | { kind: "progress"; decisionId: string; index: number }
  | { kind: "undone"; decisionId: string }
  | { kind: "kept"; decisionId: string }
  | { kind: "discarded"; decisionId: string; recovery: readonly SpaceEntry[] }
  | { kind: "deleted"; revisions: readonly string[] };

/** A manual edit that outlived the Discard of its set. */
interface RecoveredEdit {
  set: PendingSet;
  file: SpaceEntry;
}

export interface Intent {
  set: PendingSet;
  previous: number;
  decisionId: string;
  steps: readonly KeepStep[];
  completed: number;
}

function valid(condition: unknown): asserts condition {
  check(condition, "storage", "Invalid sandbox history");
}

function checksum(previous: string, data: unknown) {
  return createHash("sha256").update(previous).update(JSON.stringify(data)).digest("hex");
}

export function fileHash(file: SpaceEntry) {
  valid(file.kind === "file" && file.hash && file.size !== undefined);
  return file.hash;
}

function verifiedPath(path: string) {
  valid(address(path, true) === path);
}

function settle(state: Pending, jobId: string) {
  const job = state.jobs.get(jobId);
  valid(job);
  state.settled.set(jobId, job);
  state.jobs.delete(jobId);
  return job;
}

function addOperation(state: Pending, op: Operation) {
  const { by } = op;
  if (by.kind === "assistant") {
    valid(!state.operations.some((other) => other.by.kind === "assistant" && other.by.call === by.call));
  }
  for (const change of op.changes) {
    verifiedPath(change.path);
    if (change.from) verifiedPath(change.from);
    for (const need of change.needs) valid(address(need) === need);
    for (const value of [change.base, change.before, change.after]) {
      if (!value) continue;
      valid(value.path === change.path);
      if (value.kind === "file") fileHash(value);
      if (value.sources) {
        for (const source of value.sources) verifiedPath(source);
        Object.freeze(value.sources);
      }
      Object.freeze(value);
    }
    const old = state.changes.get(change.path);
    if (old) {
      valid(old.base?.revision === change.base?.revision);
      if (old.after?.kind !== "directory") valid(old.after?.revision === change.before?.revision);
    }
    state.changes.set(change.path, change);
  }
  state.operations.push(op);
}

// The record says which manual edits it retained. Each must be one the user
// saved in this set, in the order they were made.
function verifyRecovery(state: Pending, recovery: readonly SpaceEntry[]) {
  const saved = state.operations.filter((op) => op.by.kind === "user").flatMap((op) => op.changes);
  let next = 0;
  for (const file of recovery) {
    while (next < saved.length && saved[next].after?.revision !== file.revision) next++;
    valid(saved[next++]?.path === file.path);
  }
}

function targetOf(entry: SpaceEntry | undefined) {
  if (!entry) return null;
  return entry.kind === "directory" ? "directory" : fileHash(entry);
}

// The folders a new file brings with it, which no change names.
function isImpliedFolder({ path, before, after }: KeepStep, changes: ReadonlyMap<string, EntryChange>) {
  const within = (change: EntryChange) => !!change.after && isWithinAddress(path, change.path);
  return before === null && after === "directory" && [...changes.values()].some(within);
}

function verifySteps(steps: readonly KeepStep[], changes: ReadonlyMap<string, EntryChange>) {
  const targets = new Map<string, string | null>();
  for (const step of steps) {
    const change = changes.get(step.path);
    if (!change && isImpliedFolder(step, changes)) continue;
    valid(change);
    const before = targets.has(step.path) ? targets.get(step.path) : targetOf(change.base);
    // Nobody reviewed the dates a site's page is kept with.
    const { page, after } = step;
    valid(!page || (after !== null && after !== "directory"));
    const reviewed = page?.reviewed ?? after;
    valid(before === step.before && (reviewed === null || reviewed === targetOf(change.after)));
    targets.set(step.path, reviewed);
  }
  for (const [path, change] of changes) {
    const final = targets.has(path) ? targets.get(path) : targetOf(change.base);
    valid(final === targetOf(change.after));
  }
}

function inLog({ sandboxId, threadId, setId }: PendingSet) {
  return { sandboxId, threadId, setId };
}

function jobInLog({ jobId, path, inputs, step }: JobReservation) {
  return { jobId, path, inputs, step };
}

/** Everything a log says, up to its last record. One that was read is shared
 * by every request until the log grows, so it is copied before any change. */
interface LogState {
  tree: ReturnType<typeof emptyTree>;
  /** Each decided set the log still names, with the last record that does. */
  closed: Map<string, number>;
  recovery: RecoveredEdit[];
  /** When each stored file was last let go. A reader can still be using one,
   * so it isn't removed the moment nothing in the log needs it. */
  released: Map<string, number>;
  intent?: Intent;
  keeps: number;
  chain: string;
  /** The first record: its checksum, its time and the number it stands at. */
  first: { checksum: string; time: number; sequence: number };
}

function emptyLog(spaceId: string): LogState {
  return {
    tree: emptyTree(spaceId),
    closed: new Map(),
    recovery: [],
    released: new Map(),
    keeps: 0,
    chain: "",
    first: { checksum: "", time: 0, sequence: 0 },
  };
}

function copyState(state: LogState): LogState {
  const { tree } = state;
  const pending = [...tree.pending].map(([thread, held]): [string, Pending] => [
    thread,
    {
      ...held,
      changes: new Map(held.changes),
      operations: [...held.operations],
      jobs: new Map(held.jobs),
      settled: new Map(held.settled),
    },
  ]);
  return {
    ...state,
    tree: {
      ...tree,
      threads: new Map(tree.threads),
      pending: new Map(pending),
      versions: new Map(tree.versions),
      bytes: new Map(),
    },
    closed: new Map(state.closed),
    recovery: [...state.recovery],
    released: new Map(state.released),
    intent: state.intent && { ...state.intent },
  };
}

// Hash the written field order, which a schema parse may rearrange.
function verified<T extends { checksum: string }>(schema: z.ZodType<T>, chain: string, raw: unknown) {
  valid(schema.safeParse(raw).success);
  const { checksum: stored, ...data } = raw as T;
  valid(stored === checksum(chain, data));
  return raw as T;
}

function release({ released }: LogState, sandboxId: string, files: readonly (SpaceEntry | undefined)[], time: string) {
  for (const file of files) {
    if (file?.kind === "file") released.set(`${sandboxId}/${fileHash(file)}`, Date.parse(time));
  }
}

function openSet({ tree }: LogState, set: PendingSet) {
  const { sandboxId, threadId } = set;
  assertSandboxId(sandboxId);
  const thread = tree.threads.get(threadId);
  valid(!thread || thread.sandboxId === sandboxId);
  tree.threads.set(threadId, Object.freeze({ spaceId: tree.spaceId, sandboxId, threadId }));
  const state = tree.pending.get(threadId) ?? emptySet(Object.freeze(set));
  valid(state.set.setId === set.setId);
  tree.pending.set(threadId, state);
  return state;
}

function readFirst(spaceId: string, raw: unknown): LogState {
  const data = verified(first, "", raw);
  valid(data.spaceId === spaceId);
  const state = emptyLog(spaceId);
  const { tree } = state;
  tree.sequence = data.sequence;
  tree.keptVersion = data.lastKeep;
  state.keeps = data.keeps;
  state.chain = data.checksum;
  state.first = { checksum: data.checksum, time: Date.parse(data.time), sequence: data.sequence };
  for (const [sandboxId, version] of Object.entries(data.sandboxes)) {
    assertSandboxId(sandboxId);
    valid(version <= data.sequence);
    tree.versions.set(sandboxId, version);
  }
  for (const { set, version, operations, jobs, settled } of data.waiting) {
    valid(!tree.pending.has(set.threadId) && version <= data.sequence);
    const held = openSet(state, { spaceId, ...set });
    held.version = version;
    for (const operation of operations) {
      valid(operation.version <= version);
      addOperation(held, operation as Operation);
    }
    for (const job of jobs) held.jobs.set(job.jobId, { set: held.set, ...job });
    for (const job of settled) held.settled.set(job.jobId, { set: held.set, ...job });
  }
  for (const { set, last, file } of data.recovered) {
    valid(last <= data.sequence);
    verifiedPath(file.path);
    fileHash(file);
    state.closed.set(set.setId, last);
    state.recovery.push({ set: Object.freeze({ spaceId, ...set }), file: Object.freeze(file) });
  }
  return state;
}

// Deleting takes no part in a view or a review, so it moves no version.
function forget(state: LogState, set: PendingSet, revisions: readonly string[], time: string) {
  const gone = state.recovery.filter((item) => item.set.setId === set.setId && revisions.includes(item.file.revision));
  valid(gone.length === revisions.length);
  state.recovery = state.recovery.filter((item) => !gone.includes(item));
  release(
    state,
    set.sandboxId,
    gone.map(({ file }) => file),
    time,
  );
}

function readLine(log: LogState, raw: unknown) {
  const data = verified(line, log.chain, raw);
  const { tree, closed } = log;
  const { previous, sequence, event, time } = data;
  const set: PendingSet = { spaceId: tree.spaceId, ...data.set };
  const { threadId, sandboxId, setId } = set;
  valid(sequence === tree.sequence + 1);
  log.chain = data.checksum;
  tree.sequence = sequence;
  if (event.kind === "deleted") {
    valid(!log.intent && closed.get(setId) === previous);
    forget(log, set, event.revisions, time);
    closed.set(setId, sequence);
    return;
  }
  valid(!closed.has(setId));
  const state = openSet(log, set);
  valid(state.version === previous);
  if (log.intent) valid(log.intent.set.setId === setId && ["progress", "undone", "kept"].includes(event.kind));
  switch (event.kind) {
    case "change": {
      const { kind: _kind, ...made } = event;
      const operation = { ...made, version: sequence } as Operation;
      if (operation.by.kind === "test" && operation.by.job) {
        const { path } = settle(state, operation.by.job);
        valid(operation.changes.length === 1 && operation.changes[0].path === address(path, true));
      }
      addOperation(state, operation);
      release(
        log,
        sandboxId,
        operation.changes.map(({ before }) => before),
        time,
      );
      break;
    }
    case "reserved":
      valid(!state.jobs.has(event.job.jobId) && !state.settled.has(event.job.jobId));
      address(event.job.path, true);
      state.jobs.set(event.job.jobId, { set: state.set, ...event.job });
      break;
    case "settled":
      settle(state, event.jobId);
      break;
    case "intent":
      valid(!state.jobs.size);
      verifySteps(event.steps, state.changes);
      log.intent = { set: state.set, previous, decisionId: event.decisionId, steps: event.steps, completed: 0 };
      log.keeps++;
      return;
    case "progress":
      valid(
        log.intent &&
          event.decisionId === log.intent.decisionId &&
          event.index === log.intent.completed &&
          event.index < log.intent.steps.length,
      );
      log.intent.completed++;
      return;
    // The files are back, so the review stays pending at the version its
    // reader saw. A new version would refuse their next decision.
    case "undone":
      valid(log.intent && event.decisionId === log.intent.decisionId);
      log.intent = undefined;
      return;
    case "kept":
    case "discarded":
      if (event.kind === "kept") {
        const { intent } = log;
        valid(intent && intent.decisionId === event.decisionId && intent.completed === intent.steps.length);
        log.intent = undefined;
        tree.keptVersion = sequence;
      } else {
        verifyRecovery(state, event.recovery);
        for (const file of event.recovery) log.recovery.push({ set: state.set, file });
      }
      release(log, sandboxId, heldFiles(state), time);
      closed.set(setId, sequence);
      tree.pending.delete(threadId);
      break;
  }
  tree.versions.set(sandboxId, sequence);
  state.version = sequence;
}

function replay(spaceId: string, records: readonly unknown[], from?: LogState): LogState {
  if (!from && !records.length) return emptyLog(spaceId);
  const state = from ? copyState(from) : readFirst(spaceId, records[0]);
  for (const raw of from ? records : records.slice(1)) readLine(state, raw);
  return state;
}

/** The first record of a log that carries on from `state`. */
function firstRecord({ tree, closed, recovery, keeps }: LogState) {
  const waiting = [...tree.pending.values()]
    .filter(({ version }) => version > 0)
    .map(({ set, version, operations, jobs, settled }) => ({
      set: inLog(set),
      version,
      operations: withoutRepeatedSaves(operations),
      jobs: [...jobs.values()].map(jobInLog),
      settled: [...settled.values()].map(jobInLog),
    }));
  const data = {
    kind: "start",
    format: 1,
    spaceId: tree.spaceId,
    time: new Date().toISOString(),
    sequence: tree.sequence,
    keeps,
    lastKeep: tree.keptVersion,
    sandboxes: Object.fromEntries(tree.versions),
    waiting,
    recovered: recovery.map(({ set, file }) => ({ set: inLog(set), last: closed.get(set.setId), file })),
  };
  return { ...data, checksum: checksum("", data) };
}

/** What a log answers, for comparing one with the log it stands in for. */
function answers({ tree, closed, recovery, keeps }: LogState) {
  const waiting = [...tree.pending.values()].filter(({ version }) => version > 0);
  return JSON.stringify([
    tree.sequence,
    tree.keptVersion,
    keeps,
    [...tree.versions],
    waiting.map(({ set, version, changes, operations, jobs, settled }) => [
      set,
      version,
      [...changes.values()].map(({ before: _before, ...change }) => change),
      withoutRepeatedSaves(operations),
      [...jobs],
      [...settled],
    ]),
    recovery.map(({ set, file }) => [set, file, closed.get(set.setId)]),
  ]);
}

function journal(state: LogState, sandboxIds: readonly string[] = []) {
  const log = copyState(state);
  const { tree } = log;
  for (const sandboxId of sandboxIds) if (!tree.versions.has(sandboxId)) tree.versions.set(sandboxId, 0);
  let position = tree.sequence;
  return {
    tree,
    closed: log.closed,
    intent: log.intent,
    /** Every Keep that ever started, one that was undone included. */
    keeps: log.keeps,
    recovery: () => log.recovery,
    /** The stored files a sandbox still needs, and when it let another go.
     * The log doesn't know of one let go before it began. */
    versions(sandboxId: string) {
      const files = log.recovery.filter(({ set }) => set.sandboxId === sandboxId).map(({ file }) => file);
      for (const state of tree.pending.values()) {
        if (state.set.sandboxId === sandboxId) files.push(...heldFiles(state));
      }
      return {
        held: new Set(files.map(fileHash)),
        released: (hash: string) => log.released.get(`${sandboxId}/${hash}`),
        began: log.first.time,
      };
    },
    record(set: PendingSet, previous: number, event: JournalEvent) {
      // A plan its reader would refuse makes the whole log unreadable, so it
      // fails here and never reaches the log.
      if (event.kind === "intent") verifySteps(event.steps, log.tree.pending.get(set.threadId)?.changes ?? new Map());
      const data = {
        sequence: ++position,
        time: new Date().toISOString(),
        set: inLog(set),
        previous,
        event: eventInLog(event),
      };
      log.chain = checksum(log.chain, data);
      const record = { ...data, checksum: log.chain };
      valid(line.safeParse(record).success);
      if (event.kind === "change") {
        const replaced = event.operation.changes.map(({ before }) => before);
        release(log, set.sandboxId, replaced, data.time);
      }
      if (event.kind === "deleted") {
        forget(log, set, event.revisions, data.time);
        log.closed.set(set.setId, position);
      }
      return record;
    },
  };
}

export type Journal = ReturnType<typeof journal>;

// The record's own number is the version its operation made.
function eventInLog(event: JournalEvent) {
  if (event.kind === "reserved") return { kind: event.kind, job: jobInLog(event.job) };
  if (event.kind !== "change") return event;
  const { version: _version, ...operation } = event.operation;
  return { kind: event.kind, ...operation };
}

/** What `records` say, the whole of a log or none of one. */
export function readJournal(spaceId: string, records: readonly unknown[], sandboxIds?: readonly string[]): Journal {
  return journal(replay(spaceId, records), sandboxIds);
}

// Each log this process has read, as it stood. Its next reader starts there.
const logs = new Map<string, { mark: LogMark; state: LogState; tryAt: number }>();

type Store = ReturnType<typeof createSandboxStore>;

/** The log of `store`, read no further back than this process already has. */
export function openJournal(store: Store, spaceId: string, sandboxIds?: readonly string[]) {
  function known() {
    const read = logs.get(store.log);
    return read?.state.tree.spaceId === spaceId ? read : undefined;
  }

  function begin() {
    const record = firstRecord(emptyLog(spaceId));
    store.replaceLog(record, (records) => void replay(spaceId, records));
    return store.readLog();
  }

  function whole() {
    const prior = known()?.state;
    let read = store.readLog();
    if (!read.records.length) read = begin();
    const state = replay(spaceId, read.records);
    // Nothing on disk tells a log that lost its last records from one that
    // never had them. Only a process that read them can. One that starts at
    // zero belongs to a space that was removed and added again.
    if (prior) {
      const same = state.first.checksum === prior.first.checksum;
      const reached = same ? state.tree.sequence : state.first.sequence;
      const fresh = !same && reached === 0;
      check(fresh || reached >= prior.tree.sequence, "storage", "The sandbox log lost its latest changes");
    }
    return { mark: read.mark, state };
  }

  function added() {
    const prior = known();
    if (!prior) return;
    try {
      const read = store.readLog(prior.mark);
      if (read.whole) return;
      const state = read.records.length ? replay(spaceId, read.records, prior.state) : prior.state;
      return { mark: read.mark, state };
    } catch {
      // Reading it from the top says what is wrong with it, if anything.
    }
  }

  function current() {
    const read = { ...(added() ?? whole()), tryAt: known()?.tryAt ?? LONG };
    logs.set(store.log, read);
    return read;
  }

  return {
    /** Needs the space lock. */
    read: () => journal(current().state, sandboxIds),
    /** What this process last read, when the log hasn't changed since. Needs
     * no lock: a record that lands meanwhile is the next request's. */
    unchanged(): Journal | undefined {
      const read = known();
      return read && store.isAt(read.mark) ? journal(read.state, sandboxIds) : undefined;
    },
    /** Starts a long log over with what is still open, once a change has
     * landed. That change stands whether this works or not. */
    shorten() {
      try {
        const read = current();
        const { state, mark } = read;
        const length = state.tree.sequence - state.first.sequence;
        if (state.intent || length < read.tryAt) return;
        const record = firstRecord(state);
        read.tryAt = length * 2;
        if (Buffer.byteLength(JSON.stringify(record)) * 2 > mark.end) return;
        store.replaceLog(record, (records) =>
          check(answers(replay(spaceId, records)) === answers(state), "storage", "The shorter log differs"),
        );
        read.tryAt = LONG;
      } catch (error) {
        console.error("Couldn't shorten the log of pending changes:", error);
      }
    },
  };
}
