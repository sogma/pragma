import type { ThreadReviewSummary } from "../../src/protocol/api.ts";
import { dirnameOf } from "../../src/protocol/rootedPath.ts";
import type { putFile } from "../core/apiClient.ts";
import { iconButton } from "../lib/dom.ts";
import { Emitter } from "../lib/emitter.ts";

export type ThreadReviews = ReturnType<typeof createThreadReviews>;

/** How a pending entry differs from the space's own, and what its mark says. */
export type PendingKind = "create" | "edit" | "delete";
const LABELS: Record<PendingKind, string> = { create: "New", edit: "Edited", delete: "Deleted" };

export function sameReview(a: ThreadReviewSummary, b: ThreadReviewSummary): boolean {
  return (
    a.id === b.id &&
    a.setId === b.setId &&
    a.version === b.version &&
    a.jobs === b.jobs &&
    a.recoveries === b.recoveries &&
    a.changes.length === b.changes.length &&
    a.changes.every(({ path, kind }, index) => path === b.changes[index].path && kind === b.changes[index].kind)
  );
}

/** A pending path has one owner in the editor's sandbox. Recoverable versions
 * belong to a thread too, but never mark a kept page as pending. */
export function createThreadReviews(refresh: () => void) {
  const summaries = new Emitter<ReadonlyMap<string, ThreadReviewSummary> | undefined>(undefined);
  const owners = new Map<string, string>();
  const kinds = new Map<string, PendingKind>();
  // Every folder at or above a change, with the one kind its changes share.
  // Changes of several kinds read as an edit of the folder.
  const folders = new Map<string, PendingKind>();
  let open: (id: string, path: string) => void;
  // The version each of this page's own saves replaced, by set.
  const saved = new Map<string, number>();
  return {
    refresh,
    enabled: () => summaries.get() !== undefined,
    subscribe: (listener: () => void) => summaries.subscribe(listener),
    thread: (id: string) => summaries.get()?.get(id),
    owner: (path: string) => owners.get(path),
    kind: (path: string) => kinds.get(path),
    inFolder: (path: string) => folders.get(path),
    update(next: ThreadReviewSummary[] | undefined) {
      const current = summaries.get();
      const updated = next && new Map<string, ThreadReviewSummary>();
      let changed = current?.size !== next?.length;
      for (const review of next ?? []) {
        const previous = current?.get(review.id);
        const same = previous && sameReview(previous, review);
        updated?.set(review.id, same ? previous : review);
        if (!same) changed = true;
      }
      if (!changed) return;
      owners.clear();
      kinds.clear();
      folders.clear();
      for (const review of next ?? []) {
        if (!review.setId) continue;
        for (const change of review.changes) {
          const kind = change.kind === "folder" ? "create" : change.kind;
          owners.set(change.path, review.id);
          kinds.set(change.path, kind);
          for (let at = change.kind === "folder" ? change.path : dirnameOf(change.path); at; at = dirnameOf(at)) {
            folders.set(at, (folders.get(at) ?? kind) === kind ? kind : "edit");
          }
        }
      }
      summaries.set(updated);
    },
    /** Wraps the editor's saves, to know the versions they made. */
    follow(write: typeof putFile): typeof putFile {
      return async (...save) => {
        const reply = await write(...save);
        const { setId, previous, version } = reply.review ?? {};
        if (version !== undefined) saved.set(`${setId}/${previous}`, version);
        return reply;
      };
    },
    /** The version that this page's own saves alone have moved `version` to.
     * It stops short of a change by anyone else, another window included. */
    latest(setId: string, version: number): number {
      let next: number | undefined = version;
      while (next !== undefined) {
        version = next;
        next = saved.get(`${setId}/${version}`);
      }
      return version;
    },
    onOpen(listener: typeof open) {
      open = listener;
    },
    /** The mark of a pending file, which opens its thread's review. */
    mark(path: string, kind: PendingKind) {
      const button = iconButton("pending-mark", `${LABELS[kind]}: review changes`);
      button.tabIndex = -1;
      button.addEventListener("pointerdown", (event) => event.stopPropagation());
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        const id = owners.get(path);
        if (id) open?.(id, path);
      });
      return button;
    },
  };
}
