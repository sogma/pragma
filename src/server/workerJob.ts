// Work in threads of its own: one job in one thread, or a crew of threads that
// share out job after job.
import { parentPort, type ResourceLimits, Worker } from "node:worker_threads";

// The key a job's answer travels under. A thread's port carries other
// messages too: run under `node --watch`, as `pragma dev` is, each module the
// thread loads is reported on it, and the first message is one of those.
const ANSWER = "workerJobAnswer";

const isAnswer = (message: unknown): message is Record<typeof ANSWER, unknown> =>
  typeof message === "object" && message !== null && ANSWER in message;

const stopped = (name: string, code: number) => new Error(`The ${name} stopped with exit code ${code}.`);

/** Runs the worker module at `url` on `job`, resolving with the one answer
 * it sends. A library's parse or conversion never pauses, so the only way to
 * stop one that runs too long is to stop its thread, which this does once the
 * job answers, fails or `signal` aborts. `name` says what stopped in the
 * error of a thread that exits without answering. */
export function runWorkerJob<Reply>(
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
      if (isAnswer(message)) resolve(message[ANSWER] as Reply);
    });
    worker.once("error", reject);
    worker.once("exit", (code) => reject(stopped(name, code)));
  }).finally(() => {
    signal.removeEventListener("abort", stop);
    void worker.terminate();
  });
}

/** Sends the answer of the job this thread runs. */
export function answerWorkerJob(reply: unknown): void {
  parentPort?.postMessage({ [ANSWER]: reply });
}

/** Threads that work on one job at a time, each on a share of it. */
export interface Crew {
  /** Gives `job` to `count` of the threads, or to all of them where there are
   * fewer, and resolves once each has done its share. */
  run(job: unknown, count: number): Promise<void>;
  stop(): Promise<void>;
}

/** Starts `count` threads of the worker module at `url`, which takes its jobs
 * with `takeWorkerJobs`. Once one of them fails, so does every job. */
export function startCrew(url: URL, count: number, name: string): Crew {
  const workers = Array.from({ length: count }, () => new Worker(url));
  const failed = new Promise<never>((_, reject) => {
    for (const worker of workers) {
      worker.once("error", reject);
      worker.once("exit", (code) => reject(stopped(name, code)));
    }
  });
  // A thread can fail between two jobs, and every one exits in the end.
  failed.catch(() => {});
  const share = (worker: Worker, job: unknown) =>
    new Promise<void>((resolve) => {
      const listen = (message: unknown) => {
        if (!isAnswer(message)) return;
        worker.off("message", listen);
        resolve();
      };
      worker.on("message", listen);
      worker.postMessage(job);
    });
  return {
    async run(job, most) {
      await Promise.race([failed, Promise.all(workers.slice(0, most).map((worker) => share(worker, job)))]);
    },
    async stop() {
      await Promise.all(workers.map((worker) => worker.terminate()));
    },
  };
}

/** Does this thread's share of each job its crew is given. */
export function takeWorkerJobs<Job>(work: (job: Job) => Promise<void>): void {
  parentPort?.on("message", async (job: Job) => {
    await work(job);
    answerWorkerJob(true);
  });
}
