import {
  isThreadId,
  type ThreadReviewChange,
  type ThreadReviewChangeKind,
  type ThreadReviewResponse,
  type ThreadReviewSummary,
} from "../../protocol/api.ts";
import { fileKindForPath, vectorImageMediaTypeForPath } from "../../protocol/types.ts";
import type { Journal } from "./sandboxJournal.ts";
import { DEFAULT_SANDBOX, type SpaceEntry } from "./spaceFS.ts";
import { check } from "./spaceSnapshot.ts";
import type { EntryChange } from "./stagingBackend.ts";
import type { Pending } from "./workingTree.ts";

const TEXT_KINDS = ["note", "screenplay", "table", "flow", "class", "canvas", "applet"];

function isTextDocument(path: string): boolean {
  return TEXT_KINDS.includes(fileKindForPath(path) ?? "") || vectorImageMediaTypeForPath(path) !== undefined;
}

function changeKind({ base, after }: EntryChange): ThreadReviewChangeKind {
  if (!after) return "delete";
  if (after.kind === "directory") return "folder";
  return base ? "edit" : "create";
}

function summary(id: string, state?: Pending): ThreadReviewSummary {
  return {
    id,
    setId: state?.set.setId,
    version: state?.version ?? 0,
    changes: Array.from(state?.changes.values() ?? [], (change) => ({ path: change.path, kind: changeKind(change) })),
    jobs: state?.jobs.size ?? 0,
    recoveries: 0,
  };
}

// The editor follows the journal even after a decision. A retained manual
// version belongs to its original thread, including after a new set opens.
export function threadReviews({ tree, recovery }: Journal): ThreadReviewSummary[] {
  const reviews = new Map<string, ThreadReviewSummary>();
  for (const [id, state] of tree.pending) {
    if (isThreadId(id) && state.set.sandboxId === DEFAULT_SANDBOX) reviews.set(id, summary(id, state));
  }
  for (const { set } of recovery()) {
    const id = set.threadId;
    if (!isThreadId(id) || set.sandboxId !== DEFAULT_SANDBOX) continue;
    const item = reviews.get(id) ?? summary(id);
    item.recoveries++;
    reviews.set(id, item);
  }
  return [...reviews.values()];
}

export function retained(log: Journal, id: string) {
  return log.recovery().filter(({ set }) => set.sandboxId === DEFAULT_SANDBOX && set.threadId === id);
}

/** The space's copy of a pending document as its set first changed it, with
 * no `base` for one the set adds. An interrupted Keep can already have put
 * `written` in the space. */
export function threadOriginal(
  log: Journal,
  id: string,
  path: string,
): { setId: string; base?: SpaceEntry; written?: string } {
  const state = log.tree.pending.get(id);
  const change = state?.set.sandboxId === DEFAULT_SANDBOX ? state.changes.get(path) : undefined;
  check(state && change && isTextDocument(path), "unavailable", "No such pending document");
  const file = (entry?: SpaceEntry) => (entry?.kind === "file" ? entry : undefined);
  const { setId } = state.set;
  const written = log.intent?.set.setId === setId && log.intent.steps.findLast((step) => step.path === path)?.after;
  return { setId, base: file(change.base), written: written || undefined };
}

export function threadReview(log: Journal, id: string, read: (file: SpaceEntry) => Uint8Array): ThreadReviewResponse {
  const state = log.tree.pending.get(id);
  check(!state || state.set.sandboxId === DEFAULT_SANDBOX, "unavailable", "Unknown review");
  const item = summary(id, state);
  const actors = new Map<string, Set<ThreadReviewChange["actors"][number]>>();
  for (const operation of state?.operations ?? []) {
    for (const change of operation.changes) {
      const held = actors.get(change.path) ?? new Set();
      held.add(operation.by.kind);
      actors.set(change.path, held);
    }
  }
  // Recovered copies are independently downloadable. A long editing session
  // must not send the entire version store to the panel on each refresh.
  let budget = 4 * 1024 * 1024;
  function text(entry?: SpaceEntry) {
    if (entry?.kind !== "file" || entry.size === undefined || entry.size > budget) return;
    if (!isTextDocument(entry.path)) return;
    budget -= entry.size;
    return new TextDecoder().decode(read(entry));
  }
  const changes: ThreadReviewChange[] = Array.from(state?.changes.values() ?? [], (change) => ({
    path: change.path,
    kind: changeKind(change),
    actors: [...(actors.get(change.path) ?? [])],
    before: text(change.base),
    after: text(change.after),
  }));
  const recovered = retained(log, id)
    .reverse()
    .map(({ file }) => ({ path: file.path, revision: file.revision, text: text(file) }));
  return {
    ...item,
    changes,
    pendingJobs: Array.from(state?.jobs.values() ?? [], (job) => job.path),
    recovered,
    recoveries: recovered.length,
  };
}
