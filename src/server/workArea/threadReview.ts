import {
  type ChatReviewChange,
  type ChatReviewResponse,
  type ChatReviewSummary,
  isChatId,
} from "../../protocol/api.ts";
import { fileKindForPath } from "../../protocol/types.ts";
import type { Journal } from "./sandboxJournal.ts";
import { DEFAULT_SANDBOX, type SpaceEntry } from "./spaceFS.ts";
import { check } from "./spaceSnapshot.ts";
import type { Pending } from "./workingTree.ts";

function summary(id: string, state?: Pending): ChatReviewSummary {
  return {
    id,
    setId: state?.set.setId,
    version: state?.version ?? 0,
    paths: state ? [...state.changes.keys()] : [],
    jobs: state?.jobs.size ?? 0,
    recoveries: 0,
  };
}

// The editor follows the journal even after a decision. A retained manual
// version belongs to its original thread, including after a new set opens.
export function threadReviews({ tree, recovery }: Journal): ChatReviewSummary[] {
  const reviews = new Map<string, ChatReviewSummary>();
  for (const [id, state] of tree.pending) {
    if (isChatId(id) && state.set.sandboxId === DEFAULT_SANDBOX) reviews.set(id, summary(id, state));
  }
  for (const { threadId: id, sandboxId } of recovery) {
    if (!isChatId(id) || sandboxId !== DEFAULT_SANDBOX) continue;
    const item = reviews.get(id) ?? summary(id);
    item.recoveries++;
    reviews.set(id, item);
  }
  return [...reviews.values()];
}

export function retained(log: Journal, id: string) {
  return log.recovery
    .filter((entry) => entry.sandboxId === DEFAULT_SANDBOX && entry.threadId === id)
    .map((entry) => entry.file);
}

export function threadReview(log: Journal, id: string, read: (file: SpaceEntry) => Uint8Array): ChatReviewResponse {
  const state = log.tree.pending.get(id);
  check(!state || state.set.sandboxId === DEFAULT_SANDBOX, "unavailable", "Unknown review");
  const item = summary(id, state);
  const actors = new Map<string, Set<ChatReviewChange["actors"][number]>>();
  for (const operation of state?.operations ?? []) {
    for (const change of operation.changes) {
      const held = actors.get(change.path) ?? new Set();
      held.add(operation.actor);
      actors.set(change.path, held);
    }
  }
  // Recovered copies are independently downloadable. A long editing session
  // must not send the entire version store to the panel on each refresh.
  let budget = 4 * 1024 * 1024;
  function text(entry?: SpaceEntry) {
    if (entry?.kind !== "file" || entry.size === undefined || entry.size > budget) return;
    if (!["note", "screenplay", "table", "flow", "class", "canvas"].includes(fileKindForPath(entry.path) ?? "")) return;
    budget -= entry.size;
    return new TextDecoder().decode(read(entry));
  }
  const changes: ChatReviewChange[] = Array.from(state?.changes.values() ?? [], ({ path, base, after }) => ({
    path,
    kind: !after ? "delete" : after.kind === "directory" ? "folder" : !base ? "create" : "edit",
    actors: [...(actors.get(path) ?? [])],
    before: text(base),
    after: text(after),
  }));
  const recovered = retained(log, id)
    .reverse()
    .map((file) => ({ path: file.path, revision: file.revision, text: text(file) }));
  return {
    ...item,
    changes,
    pendingJobs: Array.from(state?.jobs.values() ?? [], (job) => job.path),
    recovered,
    recoveries: recovered.length,
  };
}
