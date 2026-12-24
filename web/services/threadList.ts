// The threads the right sidebar's chat panel knows of: the space's kept threads as
// it last read them, the one it shows, the one a reply is on its way to, and
// those a reply reached out of sight. The panel keeps it; the Threads view
// draws from it and never fetches, so the two never disagree. Both name and
// draw a thread's context, and open its menu, by what this module exports.
import type { ThreadSummary } from "../../src/protocol/api.ts";
import { type EntryIcon, folderTitle, pathTitle } from "../core/paths.ts";
import { entryIconAt, rootIconAt } from "../core/spaceTree.ts";
import { Emitter } from "../lib/emitter.ts";

/** The menu a right-click on a listed thread opens. */
export const THREAD_ROW_MENU = "thread.row";

/** Each context by its folder's name, or by its path where two share one. */
export function contextNames(scopes: readonly string[]): Map<string, string> {
  const titles = scopes.map((scope) => folderTitle(scope));
  return new Map(
    scopes.map((scope, at) => [
      scope,
      titles.filter((title) => title === titles[at]).length > 1 ? pathTitle(scope) : titles[at],
    ]),
  );
}

/** A context's icon: the space's in its own colors, a library's at its root,
 * else its folder's as the tree draws it. */
export const scopeIconAt = (scope: string): EntryIcon =>
  scope === "" ? { glyph: "space-color" } : (rootIconAt(scope) ?? entryIconAt(scope, "directory"));

/** What a thread placed here from a folder gone since says of where it began. */
export const cameFrom = (folder: string) => `from ${folderTitle(folder)}`;

/** A thread by its id and the scope it was sent in. */
export interface ThreadPlace {
  readonly thread: string;
  readonly scope: string;
}

export interface ThreadListState {
  /** Newest first. */
  readonly threads: readonly ThreadSummary[];
  /** Threads a turn was sent from that no read has listed yet, newest first:
   * the host keeps a thread once it is asked something. */
  readonly started: readonly (ThreadPlace & { readonly at: number })[];
  /** The thread the right sidebar shows. */
  readonly showing: string;
  readonly working: ThreadPlace | undefined;
  /** Threads a reply reached while out of sight, this session. */
  readonly unread: ReadonlySet<string>;
}

export interface ThreadList {
  get(): ThreadListState;
  reset(): void;
  subscribe(listener: (state: ThreadListState) => void): () => void;
  /** A fresh read of the kept threads. A started thread it doesn't list stays
   * only while its reply is on the way: a turn that failed before the host
   * kept it leaves no thread behind. */
  setThreads(threads: readonly ThreadSummary[]): void;
  /** Showing a thread reads it, unless it shows folded, its replies out of
   * sight. */
  setShowing(thread: string, folded?: boolean): void;
  /** A turn sent from `place`, its reply on the way until `setWorking(undefined)`. */
  setWorking(place: ThreadPlace | undefined): void;
  /** Does nothing for a thread in sight. */
  markUnread(thread: string): void;
}

export function createThreadList(now: () => number = Date.now): ThreadList {
  const empty: ThreadListState = {
    threads: [],
    started: [],
    showing: "",
    working: undefined,
    unread: new Set(),
  };
  const state = new Emitter(empty);
  const update = (patch: Partial<ThreadListState>) => state.set({ ...state.get(), ...patch });
  const kept = (thread: string) => state.get().threads.some((summary) => summary.id === thread);
  let inSight = true;

  return {
    get: () => state.get(),
    reset: () => state.set(empty),
    subscribe: (listener) => state.subscribe(listener),
    setThreads(threads) {
      const ids = new Set(threads.map((summary) => summary.id));
      const { started, working } = state.get();
      update({
        threads,
        started: started.filter((place) => !ids.has(place.thread) && place.thread === working?.thread),
      });
    },
    setShowing(thread, folded = false) {
      inSight = !folded;
      const { showing, unread } = state.get();
      const reads = inSight && unread.has(thread);
      if (thread === showing && !reads) return;
      update({ showing: thread, unread: reads ? new Set([...unread].filter((id) => id !== thread)) : unread });
    },
    setWorking(place) {
      if (!place) return update({ working: undefined });
      const started = state.get().started.filter((held) => held.thread !== place.thread);
      update({
        working: place,
        started: kept(place.thread) ? started : [{ ...place, at: now() }, ...started],
      });
    },
    markUnread(thread) {
      const { showing, unread } = state.get();
      if ((inSight && thread === showing) || unread.has(thread)) return;
      update({ unread: new Set([...unread, thread]) });
    },
  };
}

/** The app's own list, unless a test hands in another. */
export const threadList = createThreadList();
