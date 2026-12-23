import type { ChatTurnProgress } from "../../src/protocol/api.ts";
import { countText } from "../lib/dom.ts";
import { Emitter } from "../lib/emitter.ts";

export function turnCounts({ listed, read, staged, written }: ChatTurnProgress): string {
  const parts: string[] = [];
  if (listed) parts.push(countText(listed, "listing"));
  if (read) parts.push(countText(read, "read"));
  if (written) parts.push(countText(written, "change"));
  if (staged) parts.push(countText(staged, "staged change"));
  return parts.join(" · ");
}

export type ChatTurns = ReturnType<typeof createChatTurns>;

/** A local reply can land before a poll that saw the turn running. Ignore
 * that poll and any last sighting of the same turn while a stop settles. */
export function createChatTurns() {
  const active = new Emitter<ReadonlyMap<string, ChatTurnProgress>>(new Map());
  const finished = new Map<string, string>();
  const owners = new Map<string, () => void>();
  let generation = 0;
  let suspended = false;
  let resume: (previous: ReadonlyMap<string, ChatTurnProgress>) => void;
  function replace(next: Map<string, ChatTurnProgress>) {
    for (const [thread, old] of active.get()) {
      if (next.get(thread)?.turn !== old.turn) finished.set(thread, old.turn);
    }
    active.set(next);
  }
  return {
    get: (thread: string) => (suspended ? undefined : active.get().get(thread)),
    busy: (thread: string) => active.get().has(thread) || owners.has(thread),
    suspend() {
      // Keep the busy guard, but withdraw Stop until a fresh poll confirms
      // which turn, if any, still belongs to the other window.
      suspended = true;
      if (active.get().size) active.set(active.get());
    },
    onResume(listener: typeof resume) {
      resume = listener;
    },
    observe(thread: string, recheck?: () => void) {
      const before = owners.has(thread);
      if (recheck) owners.set(thread, recheck);
      else owners.delete(thread);
      if (before !== !!recheck) active.set(active.get());
    },
    subscribe: (listener: (turns: ReadonlyMap<string, ChatTurnProgress>) => void) => active.subscribe(listener),
    beginPoll() {
      const ticket = ++generation;
      return (snapshot: readonly ChatTurnProgress[] = []) => {
        if (ticket !== generation) return;
        const previous = active.get();
        const next = new Map<string, ChatTurnProgress>();
        for (const turn of snapshot) {
          const old = previous.get(turn.thread);
          if (finished.get(turn.thread) === turn.turn) {
            if (old) next.set(turn.thread, old);
          } else {
            next.set(turn.thread, turn);
          }
        }
        const resumed = suspended;
        suspended = false;
        if (previous.size || next.size) replace(next);
        // A different process can hold the thread without reporting any
        // progress here. A disappearing local turn already triggers a read.
        for (const [thread, recheck] of owners) {
          if (!next.has(thread) && !previous.has(thread)) recheck();
        }
        if (resumed) resume?.(previous);
      };
    },
    finish(thread: string) {
      generation++;
      const next = new Map(active.get());
      if (next.delete(thread)) replace(next);
    },
  };
}
