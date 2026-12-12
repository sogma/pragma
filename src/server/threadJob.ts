// One job in a thread of its own. A library's parse or conversion never
// pauses, so the only way to stop one that runs too long is to stop its
// thread, which this does once the job answers, fails or `signal` aborts.
import { parentPort, type ResourceLimits, Worker } from "node:worker_threads";

// The key a job's answer travels under. A thread's port carries other
// messages too: run under `node --watch`, as `pragma dev` is, each module the
// thread loads is reported on it, and the first message is one of those.
const ANSWER = "threadJobAnswer";

/** Runs the worker module at `url` on `job`, resolving with the one answer
 * it sends. `name` says what stopped in the error of a thread that exits
 * without answering. */
export function runThreadJob<Reply>(
  url: URL,
  job: unknown,
  { signal, name, resourceLimits }: { signal: AbortSignal; name: string; resourceLimits?: ResourceLimits },
): Promise<Reply> {
  signal.throwIfAborted();
  const worker = new Worker(url, { workerData: job, ...(resourceLimits && { resourceLimits }) });
  let stop = () => {};
  return new Promise<Reply>((resolve, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    worker.on("message", (message: unknown) => {
      if (typeof message === "object" && message !== null && ANSWER in message) {
        resolve((message as Record<typeof ANSWER, Reply>)[ANSWER]);
      }
    });
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`The ${name} stopped with exit code ${code}.`)));
  }).finally(() => {
    signal.removeEventListener("abort", stop);
    void worker.terminate();
  });
}

/** Sends the answer of the job this thread runs. */
export function answerThreadJob(reply: unknown): void {
  parentPort?.postMessage({ [ANSWER]: reply });
}
