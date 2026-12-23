// Published maps stay immutable so readers can finish against their original
// view while a new transaction checks the next set of changes.
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { formatSkillAddress, isSpaceSkillAddress, parseSkillAddress } from "../../protocol/agentsAddress.ts";
import { entryNameKey } from "../../protocol/entryName.ts";
import { dirnameOf, isWithinAddress } from "../../protocol/rootedPath.ts";
import { SKILL_FILE } from "../../protocol/skills.ts";
import { byteHash, type FileBytes } from "./byteSource.ts";
import { DEFAULT_SANDBOX, type PendingSet, type SpaceEntry, type WorkThread } from "./spaceFS.ts";
import { address, check, directory, type Entries, snapshotFiles, stampFolders } from "./spaceSnapshot.ts";
import type {
  ChangedBy,
  Content,
  EntryChange,
  JobReservation,
  Mutation,
  Operation,
  Receipt,
  StagingBackend,
} from "./stagingBackend.ts";

export interface Pending {
  set: PendingSet;
  version: number;
  changes: Map<string, EntryChange>;
  operations: Operation[];
  jobs: Map<string, JobReservation>;
  settled: Map<string, JobReservation>;
}

function key(path: string): string {
  return path.split("/").map(entryNameKey).join("/");
}

export function overlaps(left: string, right: string) {
  return isWithinAddress(key(left), key(right)) || isWithinAddress(key(right), key(left));
}

// A file's missing folders come with it. Staged as entries of their own, the
// first thread to put a file in a new folder would hold every other one's.
// Undefined where one of them would take a file's place.
function missingFolders(find: (path: string) => SpaceEntry | undefined, path: string): string[] | undefined {
  const missing: string[] = [];
  for (let at = dirnameOf(path); ; at = dirnameOf(at)) {
    const kind = find(at)?.kind;
    if (kind === "directory") return missing;
    if (kind === "file") return;
    missing.unshift(at);
  }
}

// A skill's SKILL.md stands for its folders: without it, a file would make a
// skill nobody can use.
function hasSkill(path: string, entries: Entries) {
  if (!isSpaceSkillAddress(path)) return true;
  const head = formatSkillAddress(parseSkillAddress(path).skill, SKILL_FILE);
  return path === head || entries.has(head);
}

/** The folders a new entry brings with it, outermost first. Refuses one with
 * no place to go, or whose name or folder reads as one already there. */
function checkNew(entries: Entries, path: string): string[] {
  const folders = missingFolders((at) => entries.get(at), path);
  check(folders && hasSkill(path, entries), "conflict", "Missing parent folder");
  const names = new Set([...folders, path].map(key));
  for (const name of entries.keys()) check(!names.has(key(name)), "conflict", "Name already taken");
  return folders;
}

function sameThread(left: WorkThread | undefined, right: WorkThread) {
  return left?.threadId === right.threadId && left.spaceId === right.spaceId && left.sandboxId === right.sandboxId;
}

function matches(held: JobReservation, job: JobReservation) {
  return held.path === job.path && held.inputs === job.inputs && isDeepStrictEqual(held.step, job.step);
}

function receiptOf({ operationId, version, changes }: Operation): Receipt {
  return { operationId, version, paths: [...new Set(changes.map((change) => change.path))] };
}

export function emptySet(set: PendingSet): Pending {
  return {
    set,
    version: 0,
    changes: new Map(),
    operations: [],
    jobs: new Map(),
    settled: new Map(),
  };
}

export function emptyTree(spaceId: string, sandboxIds: readonly string[] = []) {
  return {
    spaceId,
    threads: new Map<string, WorkThread>(),
    pending: new Map<string, Pending>(),
    versions: new Map([DEFAULT_SANDBOX, ...sandboxIds].map((id) => [id, 0])),
    sequence: 0,
    keptVersion: 0,
    externalChanges: 0,
    bytes: new Map<string, FileBytes>(),
  };
}

export type TreeState = ReturnType<typeof emptyTree>;

// The user's saves to a file in a row count as one edit, ended by anyone else
// changing that file. Only the last text of each run outlives a Discard.
function manualEdits(operations: readonly Operation[]): SpaceEntry[] {
  const next = new Map<string, ChangedBy["kind"]>();
  const edits: SpaceEntry[] = [];
  for (const { by, changes } of operations.toReversed()) {
    for (const { path, after } of changes) {
      if (by.kind === "user" && after && next.get(path) !== "user") edits.push(after);
      next.set(path, by.kind);
    }
  }
  return edits.reverse();
}

/** The same operations with each run of the user's saves to a file as its
 * last one. That one keeps its own ID, which an open editor's next save
 * names, and takes the text from before the run. */
export function withoutRepeatedSaves(operations: readonly Operation[]): Operation[] {
  const latest = new Map<string, Operation>();
  const kept = new Set<Operation>();
  for (const operation of operations) {
    const [change] = operation.changes;
    const run = operation.by.kind === "user" && operation.changes.length === 1 && latest.get(change.path);
    const joins = run && run.by.kind === "user" && run.changes.length === 1;
    if (joins) kept.delete(run);
    const next = joins ? { ...operation, changes: [{ ...change, before: run.changes[0].before }] } : operation;
    kept.add(next);
    for (const { path } of next.changes) latest.set(path, next);
  }
  return [...kept];
}

/** Every stored file a pending set still needs: to review it, to keep it or
 * undo that Keep, and to recover the user's edits after a Discard. */
export function heldFiles({ changes, operations }: Pending): SpaceEntry[] {
  const held = manualEdits(operations);
  for (const { base, after } of changes.values()) {
    for (const entry of [base, after]) if (entry?.kind === "file") held.push(entry);
  }
  return held;
}

// A manual edit can replace only an existing pending file. Its base and
// dependencies belong to the original operation even after several saves.
export function savePending(tree: TreeState, state: Pending, path: string, expected: string, content: Content) {
  const prior = state.changes.get(path);
  const before = prior?.after;
  check(prior && before?.kind === "file" && before.revision === expected, "conflict", "The pending file changed");
  const after = snapshotFiles(tree.bytes).file(path, content, tree.sequence + 1, before.sources);
  const change: EntryChange = { path, base: prior.base, before, after, needs: prior.needs };
  state.version = ++tree.sequence;
  const operation: Operation = {
    operationId: randomUUID(),
    version: state.version,
    by: { kind: "user" },
    changes: [change],
  };
  state.changes.set(path, change);
  state.operations.push(operation);
  tree.versions.set(state.set.sandboxId, state.version);
  return { operation, after };
}

export function createWorkingTree(initial: ReadonlyMap<string, Content | null>, tree: TreeState): StagingBackend {
  const { spaceId, threads, pending, versions } = tree;
  const files = snapshotFiles(tree.bytes);
  let kept: Entries = new Map([["", directory("")]]);

  for (const [input, content] of initial) {
    const path = address(input);
    for (let parent = dirnameOf(path); parent; parent = dirnameOf(parent)) {
      if (!kept.has(parent)) kept.set(parent, directory(parent));
    }
    kept.set(path, content === null ? directory(path) : files.file(path, content));
  }
  stampFolders(kept);

  function active(set: PendingSet): Pending {
    const state = pending.get(set.threadId);
    check(state && sameThread(state.set, set) && state.set.setId === set.setId, "closed", "The pending set is closed");
    return state;
  }

  function sharing(sandboxId: string) {
    check(versions.has(sandboxId), "unavailable", "Unknown sandbox");
    return [...pending.values()].filter(({ set }) => set.sandboxId === sandboxId);
  }

  function owner(sandboxId: string, path: string) {
    return sharing(sandboxId).find((state) => [...state.changes.keys()].some((other) => overlaps(path, other)));
  }

  function checkReservations(state: Pending, path: string, jobId?: string) {
    for (const other of sharing(state.set.sandboxId)) {
      for (const job of other.jobs.values()) {
        if (other === state && job.jobId === jobId) continue;
        check(!overlaps(path, address(job.path)), "owned", "Pending output owns this path");
      }
    }
  }

  function project(sets: Pending[]) {
    const result = new Map(kept);
    for (const { changes } of sets) {
      for (const [path, change] of changes) {
        if (!change.after) {
          for (const name of result.keys()) if (isWithinAddress(path, name)) result.delete(name);
        }
      }
      for (const [path, change] of changes) {
        if (!change.after) continue;
        // The folders a file brings are no change of their own, and the space
        // can lose one since: listings reach the file either way.
        for (let parent = dirnameOf(path); parent; parent = dirnameOf(parent)) {
          if (result.get(parent)?.kind === "directory") break;
          result.set(parent, directory(parent));
        }
        result.set(path, change.after);
      }
    }
    stampFolders(result);
    return result;
  }

  function bump(state: Pending) {
    state.version = ++tree.sequence;
    versions.set(state.set.sandboxId, tree.sequence);
  }

  function commit(state: Pending, by: ChangedBy, mutations: readonly Mutation[]): Receipt {
    check(mutations.length, "invalid", "Empty operation");
    const { sandboxId } = state.set;
    const entries = project(sharing(sandboxId));
    const changes: EntryChange[] = [];
    function change(path: string, after: SpaceEntry | undefined, needs?: readonly string[], from?: string) {
      checkReservations(state, path, by.kind === "test" ? by.job : undefined);
      const holder = owner(sandboxId, path);
      check(!holder || holder === state, "owned", "Another thread owns this path");
      const previous = state.changes.get(path);
      const before = entries.get(path);
      const inherited = after && state.changes.get(from ?? path)?.needs;
      changes.push({
        path,
        base: previous ? previous.base : kept.get(path),
        before,
        after,
        from,
        needs: needs ?? inherited ?? [],
      });
      if (after) entries.set(path, after);
      else entries.delete(path);
    }

    // Later changes of the operation find the folders an earlier one brought.
    const bring = (path: string) => {
      for (const folder of checkNew(entries, path)) entries.set(folder, directory(folder));
    };

    for (const mutation of mutations) {
      const path = address(mutation.path, true);
      const needs = mutation.needs?.map((need) => address(need));
      if (mutation.kind === "create" || mutation.kind === "mkdir") {
        bring(path);
        change(
          path,
          mutation.kind === "mkdir" ? directory(path) : files.file(path, mutation.content, tree.sequence + 1),
          needs,
        );
        continue;
      }
      const existing = entries.get(path);
      check(existing && existing.revision === mutation.expected, "conflict", "The entry changed");
      if (mutation.kind === "replace") {
        check(existing.kind === "file", "invalid", "Cannot replace a folder with text");
        change(path, files.file(path, mutation.content, tree.sequence + 1, existing.sources), needs);
        continue;
      }
      const removed = [...entries.values()].filter((e) => isWithinAddress(path, e.path));
      for (const entry of removed) change(entry.path, undefined);
      if (mutation.kind === "move") {
        const to = address(mutation.to, true);
        check(!isWithinAddress(path, to), "invalid", "Cannot move inside the source");
        for (const entry of removed.sort((a, b) => a.path.length - b.path.length)) {
          const target = to + entry.path.slice(path.length);
          bring(target);
          const sources = Object.freeze([...(entry.sources ?? []), entry.path]);
          change(target, Object.freeze({ ...entry, path: target, sources }), needs, entry.path);
        }
      }
    }
    for (const { needs } of changes) {
      for (const need of needs) check(entries.has(need), "unavailable", "Missing dependency");
    }
    stampFolders(entries);
    for (const [i, change] of changes.entries()) {
      if (change.after?.kind === "directory") changes[i] = { ...change, after: entries.get(change.path) };
      state.changes.set(change.path, changes[i]);
    }
    bump(state);
    const operation: Operation = { operationId: randomUUID(), version: state.version, by, changes };
    state.operations.push(operation);
    return receiptOf(operation);
  }

  return {
    thread(threadId, sandboxId = DEFAULT_SANDBOX) {
      check(versions.has(sandboxId), "unavailable", "Unknown sandbox");
      const thread = Object.freeze({ spaceId, sandboxId, threadId });
      const previous = threads.get(threadId);
      check(!previous || sameThread(previous, thread), "conflict", "Thread belongs to another sandbox");
      threads.set(threadId, thread);
      return thread;
    },
    begin(thread) {
      check(sameThread(threads.get(thread.threadId), thread), "invalid", "Unknown thread");
      const opened = pending.get(thread.threadId);
      if (opened) return opened.set;
      const set = Object.freeze({ ...thread, setId: randomUUID() });
      pending.set(set.threadId, emptySet(set));
      return set;
    },
    kept: () => files.snapshot({ kind: "kept", spaceId }, tree.keptVersion + tree.externalChanges, kept),
    working(sandboxId = DEFAULT_SANDBOX) {
      const entries = project(sharing(sandboxId));
      return files.snapshot(
        { kind: "working", spaceId, sandboxId },
        Math.max(versions.get(sandboxId) ?? 0, tree.keptVersion) + tree.externalChanges,
        entries,
      );
    },
    readVersion: files.readVersion,
    reviewView(set) {
      const state = active(set);
      return files.snapshot(
        { kind: "review", ...state.set },
        Math.max(state.version, tree.keptVersion) + tree.externalChanges,
        project([state]),
      );
    },
    review(set) {
      const state = active(set);
      return structuredClone({
        set: state.set,
        version: state.version,
        operations: state.operations,
        jobs: [...state.jobs.values()],
      });
    },
    owner(sandboxId, input) {
      const path = address(input);
      const holds = ({ jobs }: Pending) => [...jobs.values()].some((job) => overlaps(path, address(job.path)));
      return (owner(sandboxId, path) ?? sharing(sandboxId).find(holds))?.set.threadId;
    },
    async stage({ set, turnId, callId }, mutations, authorize) {
      authorize();
      const state = active(set);
      const inputs = mutations.map((mutation) => {
        if (!("content" in mutation) || typeof mutation.content === "string") return mutation;
        return { ...mutation, content: { hash: byteHash(mutation.content) } };
      });
      const request = createHash("sha256")
        .update(JSON.stringify([turnId, inputs]))
        .digest("hex");
      for (const operation of state.operations) {
        if (operation.by.kind !== "assistant" || operation.by.call !== callId) continue;
        check(operation.by.request === request, "conflict", "Call ID already used");
        return receiptOf(operation);
      }
      return commit(state, { kind: "assistant", turn: turnId, call: callId, request }, mutations);
    },
    async savePicture({ set, image, path: input }, content, authorize) {
      const path = address(input, true);
      const state = active(set);
      for (const operation of state.operations) {
        const [{ path: saved }] = operation.changes;
        if (operation.by.kind !== "picture" || operation.by.image !== image) continue;
        if (dirnameOf(saved) !== dirnameOf(path)) continue;
        authorize(saved);
        return receiptOf(operation);
      }
      authorize(path);
      return commit(state, { kind: "picture", image }, [{ kind: "create", path, content }]);
    },
    async save(sandboxId, input, expected, content) {
      const path = address(input, true);
      const state = owner(sandboxId, path);
      if (state) {
        const { operation } = savePending(tree, state, path, expected, content);
        return { operationId: operation.operationId, version: state.version, paths: [path] };
      }
      const entry = kept.get(path);
      check(entry?.kind === "file" && entry.revision === expected, "conflict", "The kept file changed");
      kept = new Map(kept).set(path, files.file(path, content, tree.sequence + 1));
      stampFolders(kept);
      tree.keptVersion = ++tree.sequence;
      return { operationId: randomUUID(), version: tree.sequence, paths: [path] };
    },
    async reserveJob(job, authorize) {
      authorize();
      const state = active(job.set);
      const path = address(job.path, true);
      const previous = state.jobs.get(job.jobId) ?? state.settled.get(job.jobId);
      if (previous) {
        check(matches(previous, job), "conflict", "Job ID already used");
        return;
      }
      checkReservations(state, path);
      const holder = owner(state.set.sandboxId, path);
      check(!holder || holder === state, "owned", "Another thread owns this path");
      checkNew(project(sharing(state.set.sandboxId)), path);
      state.jobs.set(job.jobId, structuredClone(job));
      bump(state);
    },
    async settleJob(job, content, authorize) {
      authorize();
      const state = active(job.set);
      const { jobId, step, path } = job;
      const held = state.jobs.get(jobId);
      check(held && matches(held, job), "conflict", "Job does not match its reservation");
      if (content === undefined) bump(state);
      else commit(state, { kind: "test", job: jobId, ...step }, [{ kind: "create", path, content }]);
      state.jobs.delete(jobId);
      state.settled.set(jobId, held);
    },
    async decide({ set, version }, action, validate) {
      const state = active(set);
      check(state.version === version, "conflict", "Refresh the review");
      const recovery: SpaceEntry[] = [];
      if (action === "keep") {
        check(!state.jobs.size, "busy", "A job can still change this set");
        const result = project([state]);
        const spellings = Map.groupBy(result.keys(), key);
        const own = (path: string) => {
          const change = state.changes.get(path);
          return change ? change.after : kept.get(path);
        };
        for (const { path, base, after, needs } of state.changes.values()) {
          const current = kept.get(path);
          check(current?.kind === base?.kind && current?.revision === base?.revision, "conflict", "Kept entry changed");
          if (after) {
            const folders = missingFolders(own, path);
            check(folders && hasSkill(path, result), "conflict", "Parent folder changed");
            for (const name of [...folders, path]) {
              check(spellings.get(key(name))?.length === 1, "conflict", "Name already taken");
            }
            for (const need of needs) {
              // A folder is the same one whoever else has a file waiting in it.
              const dependency = result.get(need)?.kind === "directory" ? undefined : owner(state.set.sandboxId, need);
              check(
                result.has(need) && (!dependency || dependency === state),
                "conflict",
                "Keep requires a different pending entry",
              );
            }
          }
        }
        const prior = tree.sequence;
        validate(
          files.snapshot(
            { kind: "review", ...state.set },
            Math.max(state.version, tree.keptVersion) + tree.externalChanges,
            result,
          ),
        );
        check(tree.sequence === prior, "conflict", "Changes during validation");
        kept = new Map(result);
        for (const [path, entry] of result) {
          if (entry.sources) kept.set(path, Object.freeze({ ...entry, sources: undefined }));
        }
        tree.keptVersion = tree.sequence + 1;
      } else {
        recovery.push(...manualEdits(state.operations));
      }
      bump(state);
      pending.delete(set.threadId);
      return { outcome: action === "keep" ? "kept" : "discarded", recovery };
    },
  };
}
