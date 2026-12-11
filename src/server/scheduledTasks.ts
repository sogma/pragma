// The host's timed work, all of it listed here. Every host process runs the
// list, and the desktop app and a CLI may be up at once, so a task must be
// safe to run in two processes at the same time. A task never contacts a
// server: nothing does unless someone set it up and acted.
//
// The list is kept apart from the timers that run it, so whatever embeds the
// engine can run the same tasks from its own scheduler.
import { pruneGenerationLogs } from "./generationLog.ts";
import { pruneHistory } from "./history.ts";
import { jobRunner } from "./jobRunner.ts";

export interface ScheduledTask {
  name: string;
  everyMs: number;
  run(): Promise<void>;
}

const HOUR = 60 * 60 * 1000;

export const SCHEDULED_TASKS: readonly ScheduledTask[] = [
  { name: "Clear generation log days past the week", everyMs: HOUR, run: pruneGenerationLogs },
  { name: "Forget jobs that ended a week ago", everyMs: HOUR, run: () => jobRunner().forget() },
  { name: "Clear document versions past the week", everyMs: 24 * HOUR, run: pruneHistory },
];

// Past the startup's own reads, which a task listing every space's files
// would slow.
const START_DELAY_MS = 30_000;

/** Runs each task once soon after it's called, then `everyMs` after each run
 * ends, so a slow run never overlaps the next. A failed run is said on the
 * console and the task runs again on time. Returns a stop. */
export function startScheduledTasks(tasks: readonly ScheduledTask[] = SCHEDULED_TASKS): () => void {
  const timers = new Set<NodeJS.Timeout>();
  let stopped = false;
  const at = (ms: number, task: ScheduledTask) => {
    const timer = setTimeout(async () => {
      timers.delete(timer);
      try {
        await task.run();
      } catch (error) {
        console.error(`Scheduled task "${task.name}" failed:`, error);
      }
      if (!stopped) at(task.everyMs, task);
    }, ms);
    // A host ends when its work does, never held open by its next sweep.
    timer.unref();
    timers.add(timer);
  };
  for (const task of tasks) at(START_DELAY_MS, task);
  return () => {
    stopped = true;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  };
}
