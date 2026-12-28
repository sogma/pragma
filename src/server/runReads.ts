// Which grant let each run read a file. A run passes media on by reference,
// and the host opens the file again at every use, against the Flow as saved by
// then. Without this, picking another file in a node while a run goes would
// stop that run at the next node using the picture it has already read. The
// grant itself is checked at every use, so taking it back still stops the run.
//
// Kept in memory alone, for the latest runs: a run lost to a restart has
// ended, and one missing here is only checked as any other read is.

const RUNS_KEPT = 200;
const runs = new Map<string, Map<string, string>>();

const runKey = (flow: string, run: string): string => `${flow}\0${run}`;

/** Keeps the capability `key` that let `run` of the Flow at `flow` read the
 * file at `address`. */
export function keepRunRead(flow: string, run: string, address: string, key: string): void {
  const id = runKey(flow, run);
  const reads = runs.get(id) ?? new Map<string, string>();
  reads.set(address, key);
  // Set again, so the runs still reading are the last to go.
  runs.delete(id);
  runs.set(id, reads);
  for (const oldest of runs.keys()) {
    if (runs.size <= RUNS_KEPT) break;
    runs.delete(oldest);
  }
}

/** The capability key a read this run made was allowed by. */
export function runReadKey(flow: string, run: string, address: string): string | undefined {
  return runs.get(runKey(flow, run))?.get(address);
}
