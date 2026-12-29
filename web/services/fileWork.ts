// The work going on in each file, which a status bar shows as a spinner for
// the files open in its group: a Flow's run or refresh, a toolkit's run on the
// document it reads, a canvas's generative fill and its new pictures of 3D
// objects.
import { basenameOf } from "../../src/protocol/rootedPath.ts";
import { stripExtension } from "../core/paths.ts";
import { Emitter } from "../lib/emitter.ts";

/** How long work goes before it shows, and the least it then shows for: a
 * canvas that draws at once would otherwise flicker on every edit. */
export const WORK_SHOWS_AFTER_MS = 150;
export const WORK_SHOWS_FOR_MS = 500;

/** What each file with work going says of it, by path. */
export type WorkByPath = ReadonlyMap<string, string>;

/** One run or refresh, from its start until `end`. */
export interface Work {
  // A model call it makes, named by the model asked for, "" for the default.
  callStarted(model: string): void;
  callEnded(model: string): void;
  // Ends once, however often it's called.
  end(): void;
}

export interface FileWork {
  /** The file at `worker` runs, refreshes, is filled or draws, shown on the
   * file at `path`: the same one, unless a Flow runs on a document. */
  start(verb: "Running" | "Updating" | "Saving" | "Filling" | "Drawing", worker: string, path?: string): Work;
  subscribe(listener: (work: WorkByPath) => void): () => void;
}

interface Going {
  title: string;
  models: string[];
}

interface Entry {
  going: Set<Going>;
  // Not shown yet, shown for less than its least time, or free to go.
  state: "waiting" | "held" | "free";
  timer: ReturnType<typeof setTimeout>;
}

export function createFileWork(deps: { modelLabel(model: string): string }): FileWork {
  const emitter = new Emitter<WorkByPath>(new Map());
  const entries = new Map<string, Entry>();

  function show(path: string, { going }: Entry): void {
    const lines = [...going].map(({ title, models }) => {
      const named = new Set(models.filter(Boolean).map(deps.modelLabel));
      return named.size > 0 ? `${title} with ${[...named].join(", ")}` : title;
    });
    emitter.set(new Map(emitter.get()).set(path, [...new Set(lines)].join("\n")));
  }

  function drop(path: string, entry: Entry): void {
    clearTimeout(entry.timer);
    entries.delete(path);
    if (entry.state === "waiting") return;
    const next = new Map(emitter.get());
    next.delete(path);
    emitter.set(next);
  }

  // With nothing left going, what a held file last said stays.
  function changed(path: string, entry: Entry): void {
    if (entry.going.size === 0) {
      if (entry.state !== "held") drop(path, entry);
    } else if (entry.state !== "waiting") show(path, entry);
  }

  function entryFor(path: string): Entry {
    const known = entries.get(path);
    if (known) return known;
    const entry: Entry = {
      going: new Set(),
      state: "waiting",
      timer: setTimeout(() => {
        entry.state = "held";
        show(path, entry);
        entry.timer = setTimeout(() => {
          entry.state = "free";
          if (entry.going.size === 0) drop(path, entry);
        }, WORK_SHOWS_FOR_MS);
      }, WORK_SHOWS_AFTER_MS),
    };
    entries.set(path, entry);
    return entry;
  }

  return {
    start(verb, worker, path = worker) {
      const entry = entryFor(path);
      const work: Going = { title: `${verb} ${stripExtension(basenameOf(worker))}`, models: [] };
      entry.going.add(work);
      changed(path, entry);
      const calls = (change: () => void) => {
        if (!entry.going.has(work)) return;
        change();
        changed(path, entry);
      };
      return {
        callStarted: (model) => calls(() => work.models.push(model)),
        callEnded: (model) =>
          calls(() => {
            const at = work.models.indexOf(model);
            if (at !== -1) work.models.splice(at, 1);
          }),
        end: () => calls(() => entry.going.delete(work)),
      };
    },
    subscribe: (listener) => emitter.subscribe(listener),
  };
}
