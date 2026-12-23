// Keep operation metadata in the shared log. Bytes stay in the sandbox that
// owns the record, including manual versions retained after Discard.
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { KeepStep } from "./keptTree.ts";
import { assertSandboxId } from "./sandboxStore.ts";
import type { PendingSet, SpaceEntry } from "./spaceFS.ts";
import { address, check } from "./spaceSnapshot.ts";
import type { EntryChange, JobReservation, Operation } from "./stagingBackend.ts";
import { emptySet, emptyTree, heldFiles, type Pending } from "./workingTree.ts";

const id = z.string().min(1);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const counter = z.number().int().nonnegative();
const set = z.strictObject({ spaceId: id, sandboxId: id, threadId: id, setId: id });
const entry = z.strictObject({
  path: id,
  kind: z.enum(["file", "directory"]),
  revision: id,
  hash: digest.optional(),
  size: counter.optional(),
  sources: z.array(id).optional(),
});
const operation = z.strictObject({
  operationId: id,
  actor: z.enum(["agent", "user", "job"]),
  turnId: id.optional(),
  callId: id.optional(),
  jobId: id.optional(),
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
});
const job = z.strictObject({ set, turnId: id, callId: id, jobId: id, path: id, inputs: z.string() });
const target = z.union([z.null(), z.literal("directory"), digest]);
const body = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("change"), operation, fingerprint: digest.optional() }),
  z.strictObject({ kind: z.literal("reserved"), job }),
  z.strictObject({ kind: z.literal("settled"), jobId: id }),
  z.strictObject({
    kind: z.literal("intent"),
    decisionId: id,
    steps: z.array(z.strictObject({ path: id, before: target, after: target })),
  }),
  z.strictObject({ kind: z.literal("progress"), decisionId: id, index: counter }),
  z.strictObject({ kind: z.literal("undone"), decisionId: id }),
  z.strictObject({ kind: z.literal("kept"), decisionId: id }),
  z.strictObject({ kind: z.literal("discarded"), decisionId: id, recovery: z.array(entry) }),
  z.strictObject({ kind: z.literal("deleted"), revisions: z.array(id).min(1) }),
]);
const schema = z.strictObject({
  format: z.literal(1),
  sequence: counter,
  recordId: id,
  time: id,
  rootId: id,
  set,
  previous: counter,
  event: body,
  checksum: digest,
});

export type JournalEvent =
  | { kind: "change"; operation: Operation; fingerprint?: string }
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

function addOperation(state: Pending, op: Operation, version: number, fingerprint?: string) {
  if (op.actor === "agent") {
    valid(op.turnId && op.callId && fingerprint && !state.receipts.has(op.callId));
    const paths = [...new Set(op.changes.map((change) => change.path))];
    state.receipts.set(op.callId, { fingerprint, receipt: { operationId: op.operationId, version, paths } });
  }
  if (op.actor === "job") {
    valid(op.jobId);
    const job = settle(state, op.jobId);
    valid(
      op.turnId === job.turnId &&
        op.callId === job.callId &&
        op.changes.length === 1 &&
        op.changes[0].path === address(job.path, true),
    );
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
  const saved = state.operations.filter((op) => op.actor === "user").flatMap((op) => op.changes);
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

function verifySteps(steps: readonly KeepStep[], changes: ReadonlyMap<string, EntryChange>) {
  const targets = new Map<string, string | null>();
  for (const step of steps) {
    const change = changes.get(step.path);
    valid(change);
    const before = targets.has(step.path) ? targets.get(step.path) : targetOf(change.base);
    valid(before === step.before && (step.after === null || step.after === targetOf(change.after)));
    targets.set(step.path, step.after);
  }
  for (const [path, change] of changes) {
    const final = targets.has(path) ? targets.get(path) : targetOf(change.base);
    valid(final === targetOf(change.after));
  }
}

// The recorded root names the folder each change was made in. A copied or
// restored space has another one, so the space's id decides whose log this
// is and the file hashes decide whether a change still fits.
export function readJournal(
  spaceId: string,
  rootId: string | undefined,
  sandboxIds: readonly string[],
  records: unknown[],
) {
  const tree = emptyTree(spaceId, sandboxIds);
  // Each decided set, with the last record that names it.
  const closed = new Map<string, number>();
  let recovery: RecoveredEdit[] = [];
  // When each stored file was last let go. A reader can still be using one,
  // so it isn't removed the moment nothing in the log needs it.
  const released = new Map<string, number>();
  let intent: Intent | undefined;
  let keeps = 0;
  let chain = "";
  let position = 0;

  function release(sandboxId: string, files: readonly (SpaceEntry | undefined)[], time: string) {
    for (const file of files) {
      if (file?.kind === "file") released.set(`${sandboxId}/${fileHash(file)}`, Date.parse(time));
    }
  }

  // Deleting takes no part in a view or a review, so it moves no version.
  function forget(set: PendingSet, revisions: readonly string[], time: string) {
    const gone = recovery.filter((item) => item.set.setId === set.setId && revisions.includes(item.file.revision));
    valid(gone.length === revisions.length);
    recovery = recovery.filter((item) => !gone.includes(item));
    const files = gone.map(({ file }) => file);
    release(set.sandboxId, files, time);
  }

  function replaced({ changes }: Operation) {
    return changes.map(({ before }) => before);
  }

  for (const raw of records) {
    const parsed = schema.safeParse(raw);
    valid(parsed.success);
    // Hash the written field order, which a schema parse may rearrange.
    const { checksum: stored, ...data } = raw as z.infer<typeof schema>;
    valid(stored === checksum(chain, data));
    chain = stored;
    const { set, previous, sequence, event, time } = data;
    valid(sequence === ++position && set.spaceId === spaceId);
    const { threadId, sandboxId, setId } = set;
    assertSandboxId(sandboxId);
    if (event.kind === "deleted") {
      valid(!intent && closed.get(setId) === previous);
      forget(set, event.revisions, time);
      closed.set(setId, sequence);
      continue;
    }
    valid(!closed.has(setId));
    const thread = tree.threads.get(threadId);
    valid(!thread || thread.sandboxId === sandboxId);
    tree.threads.set(threadId, Object.freeze({ spaceId, sandboxId, threadId }));
    const state = tree.pending.get(threadId) ?? emptySet(Object.freeze(set));
    valid(state.set.setId === setId && state.version === previous);
    tree.pending.set(threadId, state);
    if (intent) valid(intent.set.setId === setId && ["progress", "undone", "kept"].includes(event.kind));
    switch (event.kind) {
      case "change":
        addOperation(state, event.operation as Operation, sequence, event.fingerprint);
        release(sandboxId, replaced(event.operation as Operation), time);
        break;
      case "reserved":
        valid(
          event.job.set.setId === setId &&
            event.job.set.threadId === threadId &&
            event.job.set.sandboxId === sandboxId &&
            event.job.set.spaceId === spaceId,
        );
        valid(!state.jobs.has(event.job.jobId) && !state.settled.has(event.job.jobId));
        address(event.job.path, true);
        state.jobs.set(event.job.jobId, event.job);
        break;
      case "settled":
        settle(state, event.jobId);
        break;
      case "intent":
        valid(!state.jobs.size);
        verifySteps(event.steps, state.changes);
        intent = { set, previous, decisionId: event.decisionId, steps: event.steps, completed: 0 };
        keeps++;
        continue;
      case "progress":
        valid(
          intent &&
            event.decisionId === intent.decisionId &&
            event.index === intent.completed &&
            event.index < intent.steps.length,
        );
        intent.completed++;
        continue;
      // The files are back, so the review stays pending at the version its
      // reader saw. A new version would refuse their next decision.
      case "undone":
        valid(intent && event.decisionId === intent.decisionId);
        intent = undefined;
        continue;
      case "kept":
      case "discarded":
        if (event.kind === "kept") {
          valid(intent && intent.decisionId === event.decisionId && intent.completed === intent.steps.length);
          intent = undefined;
          tree.keptVersion = sequence;
        } else {
          verifyRecovery(state, event.recovery);
          for (const file of event.recovery) recovery.push({ set, file });
        }
        release(sandboxId, heldFiles(state), time);
        closed.set(setId, sequence);
        tree.pending.delete(threadId);
        break;
    }
    tree.versions.set(sandboxId, sequence);
    state.version = sequence;
  }
  tree.sequence = position;
  return {
    tree,
    closed,
    intent,
    /** Every Keep that ever started, one that was undone included. */
    keeps,
    recovery: () => recovery,
    /** The stored files a sandbox still needs, and when it let another go. */
    versions(sandboxId: string) {
      const files = recovery.filter(({ set }) => set.sandboxId === sandboxId).map(({ file }) => file);
      for (const state of tree.pending.values()) {
        if (state.set.sandboxId === sandboxId) files.push(...heldFiles(state));
      }
      return {
        held: new Set(files.map(fileHash)),
        released: (hash: string) => released.get(`${sandboxId}/${hash}`),
      };
    },
    record(set: PendingSet, previous: number, event: JournalEvent) {
      const data = {
        format: 1,
        sequence: ++position,
        recordId: randomUUID(),
        time: new Date().toISOString(),
        rootId,
        set,
        previous,
        event,
      };
      chain = checksum(chain, data);
      const record = { ...data, checksum: chain };
      valid(schema.safeParse(record).success);
      if (event.kind === "change") release(set.sandboxId, replaced(event.operation), data.time);
      if (event.kind === "deleted") {
        forget(set, event.revisions, data.time);
        closed.set(set.setId, position);
      }
      return record;
    },
  };
}

export type Journal = ReturnType<typeof readJournal>;
