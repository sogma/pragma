// Keep operation metadata in the shared log. Bytes stay in the sandbox that
// owns the record, including manual versions retained after Discard.
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { KeepStep } from "./keptTree.ts";
import { assertSandboxId } from "./sandboxStore.ts";
import type { PendingSet, SpaceEntry } from "./spaceFS.ts";
import { address, check } from "./spaceSnapshot.ts";
import type { EntryChange, JobReservation, Operation } from "./stagingBackend.ts";
import { emptySet, emptyTree, type Pending } from "./workingTree.ts";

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
  | { kind: "discarded"; decisionId: string; recovery: readonly SpaceEntry[] };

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
  const closed = new Set<string>();
  const recovery: { sandboxId: string; threadId: string; file: SpaceEntry }[] = [];
  let intent: Intent | undefined;
  let chain = "";
  let position = 0;
  for (const raw of records) {
    const parsed = schema.safeParse(raw);
    valid(parsed.success);
    // Hash the written field order, which a schema parse may rearrange.
    const { checksum: stored, ...data } = raw as z.infer<typeof schema>;
    valid(stored === checksum(chain, data));
    chain = stored;
    const { set, previous, sequence, event } = data;
    valid(sequence === ++position && set.spaceId === spaceId && !closed.has(set.setId));
    const { threadId, sandboxId, setId } = set;
    assertSandboxId(sandboxId);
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
          const expected = state.operations
            .filter((op) => op.actor === "user")
            .flatMap((op) => op.changes.flatMap((c) => (c.after ? [c.after] : [])));
          valid(expected.length === event.recovery.length);
          for (const [i, file] of event.recovery.entries()) {
            valid(file.path === expected[i].path && file.revision === expected[i].revision);
            recovery.push({ sandboxId, threadId, file });
          }
        }
        closed.add(setId);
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
    recovery,
    intent,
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
      return record;
    },
  };
}

export type Journal = ReturnType<typeof readJournal>;
