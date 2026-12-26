// The host's half of an async job: it waits on every recorded job and saves
// the result whether or not a run still waits, unless the user cancels the
// job, and a host's startup picks up the unfinished ones (docs/architecture.md,
// Space identity and state ownership).
//
// A run asking for the same inputs joins a job's wait, and stopping ends only
// that run's own. Nothing here starts or resubmits a job on its own.

import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import { loadGlobalConfig } from "../config/loadConfig.ts";
import { extensionForMediaType, RASTER_IMAGE_EXTENSIONS, VIDEO_EXTENSIONS } from "../protocol/types.ts";
import { checkVideoJob, type VideoData, type VideoJob, type VideoOperation } from "../protocol/videoGeneration.ts";
import { contentFiles } from "./contentFiles.ts";
import { fetchPublic, fetchPublicToFile } from "./fetchPublic.ts";
import { findResult, saveResult } from "./generatedResults.ts";
import { recordJobEnd } from "./generationLog.ts";
import { type JobRecord, type JobStore, type JobThread, jobStore } from "./jobs.ts";
import {
  type ResolvedImageModel,
  type ResolvedVideoModel,
  resolveImageModel,
  resolveVideoModel,
} from "./mediaModels.ts";
import { resolveHeldPath } from "./rootedFiles.ts";
import { withFileLock, writeFileAtomic } from "./spaceFiles.ts";
import type { ChatImageData } from "./threadStore.ts";
import { keepChatImage } from "./threads.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// Long past any job's end: by then the provider has likely let the result
// go, so the job is given up on.
const KEEP_MS = 7 * 24 * HOUR;

// A start this recent may still be under way in another process, so a
// host's startup leaves it alone rather than calling it interrupted.
const START_GRACE_MS = 5 * MINUTE;

// A check failing this long is told once; a network that drops for a moment
// comes back on its own.
const FAILING_NOTICE_MS = 10 * MINUTE;

// How long a window's word that a run there waits on a job holds: its polls
// renew it every few seconds, so a closed window's lapses soon after.
const WATCH_MS = 30_000;

// A result that can't be saved is tried again after each of these, then left
// for the next startup.
const SAVE_RETRIES_MS = [MINUTE, 5 * MINUTE, 30 * MINUTE];

// What each kind of result is: its name in messages, the type each
// extension is taken for, and the most a download may be. A long 4K clip
// runs to a few hundred MB, a 4K PNG to tens; the download streams into its
// file, so it is never held whole.
const KINDS = {
  video: { noun: "clip", extensions: VIDEO_EXTENSIONS, fallback: "mp4", maxBytes: 1024 * 1024 * 1024 },
  image: { noun: "image", extensions: RASTER_IMAGE_EXTENSIONS, fallback: "png", maxBytes: 100 * 1024 * 1024 },
} as const;

// What one check of a job found, whatever its kind.
type JobCheck = { status: "running" } | { status: "completed"; file: VideoData } | { status: "failed"; error: string };

/** How long to wait before checking a job this old again: the provider's
 * pace while the job is young or a run waits on it, less often after. An
 * adapter whose check already waits on the provider answers within it. */
export function checkPause(ageMs: number, waited: boolean): number {
  if (waited || ageMs < 10 * MINUTE) return 10_000;
  if (ageMs < HOUR) return MINUTE;
  return 5 * MINUTE;
}

/** How a job ended: the saved result's file name, or why there is none. */
export type JobOutcome = { file: string; error?: undefined } | { error: string; file?: undefined };

/** What a run names when it starts a job; the runner adds the rest. */
export type NewJob = Omit<JobRecord, "id" | "stage" | "startedAt">;

/** The inputs a job makes and where it saves them. A run joins, or counts
 * the takes of, only a job matching all three: one with the same inputs in
 * another folder or space saves its result there, never in the run's. */
export type JobInputs = Pick<JobRecord, "spaceId" | "folder" | "digest">;

/** A result that is made but couldn't be saved yet: a run waiting on it
 * hears so, and the runner tries again. */
export class UnsavedResult extends Error {}

// A result with nowhere left to keep it, its thread deleted: the job ends
// without it rather than trying again.
class Unkept extends Error {}

const cancelledText = (job: JobRecord) => `This job was cancelled, so its ${KINDS[job.kind].noun} is never saved.`;

export interface JobRunner {
  /** The model a run's ref resolves to, on this runner's providers. */
  model(ref: string | undefined): ResolvedVideoModel;
  /** The job not yet ended for these inputs and take, if any. */
  live(inputs: JobInputs, take: number): Promise<JobRecord | undefined>;
  /** The highest take of these inputs that a job not yet ended makes; 0
   * when none does. */
  highestTake(inputs: JobInputs): Promise<number>;
  /** Records a job as starting, starts it with `call`, and records it
   * running. A start already going for the same inputs is joined. A start
   * that throws leaves nothing recorded. */
  begin(job: NewJob, call: () => Promise<VideoJob>): Promise<{ job: JobRecord; joined: boolean }>;
  /** Makes sure this host waits on a recorded job, with no caller waiting. */
  follow(job: JobRecord): void;
  /** Waits on a recorded job until it ends, joining the wait already going.
   * `signal` ends only this caller's wait. */
  collect(job: JobRecord, signal?: AbortSignal): Promise<JobOutcome>;
  /** A run in a window waits on these jobs, so an outcome reached meanwhile
   * is delivered, and each is checked at the provider's pace. */
  watched(ids: readonly string[]): Promise<void>;
  /** Cancels a job not yet ended: its result is never downloaded, and whoever
   * waits on it hears so. Resolves with the job as recorded, if it is. */
  cancel(id: string): Promise<JobRecord | undefined>;
  /** Picks up every unfinished job, at a host's startup. */
  resume(): Promise<void>;
  /** Forgets every ended job that started over a week ago. */
  forget(): Promise<void>;
}

export interface JobRunnerDeps {
  store(): JobStore;
  resolve(ref: string | undefined): ResolvedVideoModel;
  resolveImage(ref: string | undefined): ResolvedImageModel;
  sleep(ms: number): Promise<void>;
  now(): number;
  spaceRoot(spaceId: string): string | undefined;
  /** Keeps a thread's image with its thread, resolving with the name it took,
   * or undefined when the thread is gone. */
  keepChatImage(job: JobRecord & { thread: JobThread }, image: ChatImageData): Promise<string | undefined>;
  /** Told once a job ends, saved, failed or cancelled, as recorded. */
  ended?(job: JobRecord): Promise<void>;
}

interface Waiter {
  resolve(outcome: JobOutcome): void;
  reject(error: unknown): void;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

// A job's model that can't be resolved now: its provider removed, signed
// out, or no longer making that kind as jobs.
class Unresolved extends Error {}

function resolving<T>(resolve: () => T): T {
  try {
    return resolve();
  } catch (error) {
    throw new Unresolved(errorText(error));
  }
}

// A start under way in this process, by its inputs and take.
const inputsKey = ({ spaceId, folder, digest }: JobInputs) => JSON.stringify([spaceId, folder, digest]);
const startKey = (inputs: JobInputs, take: number) => `${inputsKey(inputs)}:${take}`;
const makes = (job: JobRecord, inputs: JobInputs) =>
  job.digest === inputs.digest && job.folder === inputs.folder && job.spaceId === inputs.spaceId;
const hasEnded = (job: JobRecord) => job.stage !== "starting" && job.stage !== "running";

export function createJobRunner(deps: JobRunnerDeps): JobRunner {
  const starting = new Map<string, Promise<JobRecord>>();
  const following = new Map<string, Set<Waiter>>();

  async function setProblem(job: JobRecord, problem: string | undefined): Promise<JobRecord> {
    if (job.problem === problem) return job;
    const stored = await deps
      .store()
      .update(job.id, (current) => (hasEnded(current) ? current : { ...current, problem }));
    return stored ?? { ...job, problem };
  }

  async function settle(waiters: Set<Waiter>, job: JobRecord): Promise<void> {
    if (job.stage === "cancelled") {
      for (const waiter of waiters) waiter.reject(new Error(job.error ?? cancelledText(job)));
    } else {
      // A background check can finish before the run joins the wait.
      if (!job.delivered && waiters.size > 0) {
        await deps.store().update(job.id, (stored) => ({ ...stored, delivered: true }));
      }
      const outcome =
        job.stage === "saved" && job.file !== undefined
          ? { file: job.file }
          : { error: job.error ?? "The job ended without a result." };
      for (const waiter of waiters) waiter.resolve(outcome);
    }
    waiters.clear();
    if (following.get(job.id) === waiters) following.delete(job.id);
  }

  // Several hosts can follow a job. Only the first to end it reports the
  // outcome. All hosts give their waiters the same recorded result.
  async function finish(job: JobRecord, waiters: Set<Waiter>, outcome: JobOutcome, written?: string): Promise<void> {
    const ended =
      outcome.file !== undefined
        ? { stage: "saved" as const, file: outcome.file }
        : { stage: "failed" as const, error: outcome.error };
    let ending = false;
    const stored = await deps.store().update(job.id, (current) => {
      ending = !hasEnded(current);
      if (!ending) return current;
      return {
        ...current,
        ...ended,
        endedAt: deps.now(),
        delivered: waiters.size > 0 || (current.watchedUntil ?? 0) > deps.now(),
        owed: (current.watchedUntil ?? 0) > deps.now(),
        problem: undefined,
      };
    });
    if (written !== undefined && stored && stored.stage !== "saved") await rm(written, { force: true });
    if (ending && stored) await deps.ended?.(stored);
    return settle(waiters, stored ?? { ...job, ...ended });
  }

  // A thread's image, kept with the thread once: a record another process has
  // already ended as saved names the image it kept.
  async function keepWithThread(job: JobRecord & { thread: JobThread }, result: VideoData): Promise<{ file: string }> {
    const stored = await deps.store().get(job.id);
    if (stored?.stage === "saved" && stored.file !== undefined) return { file: stored.file };
    const { noun, maxBytes, extensions } = KINDS[job.kind];
    let image: ChatImageData;
    if (result.type === "url") {
      const { bytes, mediaType } = await fetchPublic(result.url, { maxBytes });
      const typed = extensionForMediaType(mediaType, extensions) !== undefined;
      image = { mediaType: typed ? mediaType : result.mediaType, data: bytes };
    } else {
      const data = result.type === "base64" ? Buffer.from(result.data, "base64") : result.data;
      image = { mediaType: result.mediaType, data };
    }
    const file = await deps.keepChatImage(job, image);
    if (file === undefined) throw new Unkept(`Its thread was deleted, so the ${noun} isn't kept.`);
    return { file };
  }

  // The saved file's name, and its path when this call wrote it.
  async function save(job: JobRecord, result: VideoData): Promise<{ file: string; written?: string }> {
    if (job.thread) return keepWithThread({ ...job, thread: job.thread }, result);
    const kind = KINDS[job.kind];
    const spaceRoot = deps.spaceRoot(job.spaceId);
    if (spaceRoot === undefined) throw new Error("Its space is no longer registered here.");
    const { filePath: folderPath } = resolveHeldPath(spaceRoot, job.folder, "write");
    if (!(await contentFiles.stat(folderPath).catch(() => undefined))?.isDirectory()) {
      throw new Error(`${job.folderName}/ is gone. Put it back and the ${kind.noun} is saved at the next check.`);
    }
    const digest = job.digest.slice(0, 12);
    const start = { filled: job.stem, typed: job.prefix };
    return withFileLock(contentFiles.path(folderPath, digest), async () => {
      // Another process, or a run with a new prefix, may have saved it.
      const existing = await findResult(folderPath, digest, job.take, start);
      if (existing?.carried) return { file: existing.found };
      const written = await saveResult(folderPath, start, digest, job.take, async (base) => {
        if (existing) {
          const copy = `${base}${path.extname(existing.found)}`;
          await writeFileAtomic(copy, contentFiles.stream(contentFiles.path(folderPath, existing.found)));
          return copy;
        }
        const extensionOf = (mediaType: string) => extensionForMediaType(mediaType, kind.extensions);
        const nameFor = (mediaType: string) =>
          `${base}.${extensionOf(mediaType) ?? extensionOf(result.mediaType) ?? kind.fallback}`;
        if (result.type === "url") return fetchPublicToFile(result.url, { maxBytes: kind.maxBytes }, nameFor);
        const filePath = nameFor(result.mediaType);
        await writeFileAtomic(filePath, result.type === "base64" ? Buffer.from(result.data, "base64") : result.data);
        return filePath;
      });
      return { file: path.basename(written), written };
    });
  }

  // Asks once how a job is doing, on the model its kind resolves to. A
  // model that can't be resolved throws `unresolved`, told at once.
  async function checkJob(job: JobRecord, operation: VideoOperation): Promise<JobCheck> {
    if (job.kind === "image") {
      const jobs = resolving(() => deps.resolveImage(job.model)).jobs;
      if (!jobs) throw new Unresolved(`${job.model} no longer makes its images as jobs.`);
      const check = await jobs.check(operation);
      return check.status === "completed" ? { status: "completed", file: check.image } : check;
    }
    const check = await checkVideoJob(resolving(() => deps.resolve(job.model)).model, operation);
    return check.status === "completed" ? { status: "completed", file: check.video } : check;
  }

  // One loop per job, whoever waits on it, reading the job afresh each round
  // for a window's word that a run waits. A failure to ask the provider keeps
  // the job and tries again, further apart each time.
  async function follow(start: JobRecord, waiters: Set<Waiter>): Promise<void> {
    let job = start;
    let failures = 0;
    let failingSince: number | undefined;
    let saveTries = 0;
    for (;;) {
      const stored = await deps.store().get(job.id);
      if (stored === undefined) {
        for (const waiter of waiters) waiter.reject(new Error("This job is no longer recorded."));
        waiters.clear();
        return;
      }
      job = stored;
      if (hasEnded(job)) return settle(waiters, job);
      const age = deps.now() - job.startedAt;
      const waited = waiters.size > 0 || (job.watchedUntil ?? 0) > deps.now();
      const noun = KINDS[job.kind].noun;
      if (age > KEEP_MS) {
        return finish(job, waiters, { error: `Pragma gave up on this ${noun} a week after it started.` });
      }
      const operation = job.provider?.operation;
      if (operation === undefined) return finish(job, waiters, { error: "This job names no job at its provider." });
      let check: JobCheck;
      try {
        try {
          check = await checkJob(job, operation);
        } catch (error) {
          // A provider removed or signed out needs the user, so it is told at once.
          if (error instanceof Unresolved) {
            job = await setProblem(job, `${error.message} The ${noun} waits there and is saved once that is fixed.`);
          }
          throw error;
        }
        failures = 0;
        failingSince = undefined;
      } catch (error) {
        failures++;
        failingSince ??= deps.now();
        if (deps.now() - failingSince >= FAILING_NOTICE_MS && job.problem === undefined) {
          job = await setProblem(job, `Can't reach the provider: ${errorText(error)} Checking again.`);
        }
        if (hasEnded(job)) return settle(waiters, job);
        const backoff = Math.min(5 * MINUTE, 10_000 * 2 ** (failures - 1));
        await deps.sleep(Math.max(checkPause(age, waited), backoff));
        continue;
      }
      if (check.status === "failed") return finish(job, waiters, { error: check.error });
      if (check.status === "running") {
        job = await setProblem(job, undefined);
        if (hasEnded(job)) return settle(waiters, job);
        await deps.sleep(checkPause(age, waited));
        continue;
      }
      // Another host may have ended the job while the provider answered.
      const latest = await deps.store().get(job.id);
      if (latest && hasEnded(latest)) return settle(waiters, latest);
      try {
        const { file, written } = await save(job, check.file);
        return finish(job, waiters, { file }, written);
      } catch (error) {
        if (error instanceof Unkept) return finish(job, waiters, { error: error.message });
        const message = `${errorText(error)} The ${noun} is made, and Pragma tries saving it again.`;
        job = await setProblem(job, message);
        if (hasEnded(job)) return settle(waiters, job);
        for (const waiter of waiters) waiter.reject(new UnsavedResult(message));
        waiters.clear();
        if (saveTries >= SAVE_RETRIES_MS.length) return;
        await deps.sleep(SAVE_RETRIES_MS[saveTries++]);
      }
    }
  }

  // The job's one loop, started if none is going. Following a job is not
  // waiting on it: only a run that waits makes its outcome delivered.
  function followed(job: JobRecord): Set<Waiter> {
    const going = following.get(job.id);
    if (going) return going;
    const waiters = new Set<Waiter>();
    following.set(job.id, waiters);
    void follow(job, waiters)
      .catch((error: unknown) => {
        for (const waiter of waiters) waiter.reject(error);
      })
      .finally(() => {
        if (following.get(job.id) === waiters) following.delete(job.id);
      });
    return waiters;
  }

  function collect(job: JobRecord, signal?: AbortSignal): Promise<JobOutcome> {
    return new Promise<JobOutcome>((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const waiters = followed(job);
      const waiter: Waiter = { resolve, reject };
      waiters.add(waiter);
      signal?.addEventListener(
        "abort",
        () => {
          waiters.delete(waiter);
          reject(signal.reason);
        },
        { once: true },
      );
    });
  }

  async function live(inputs: JobInputs, take: number): Promise<JobRecord | undefined> {
    const ours = starting.get(startKey(inputs, take));
    if (ours) return ours.catch(() => undefined);
    // A start under way in another process: wait for it to be recorded
    // running rather than pay for a second job.
    for (let waited = 0; ; waited += 1000) {
      const found = (await deps.store().list()).find(
        (job) => makes(job, inputs) && job.take === take && (job.stage === "running" || job.stage === "starting"),
      );
      if (!found || found.stage === "running") return found;
      if (deps.now() - found.startedAt > START_GRACE_MS || waited >= 2 * MINUTE) return undefined;
      await deps.sleep(1000);
    }
  }

  async function highestTake(inputs: JobInputs): Promise<number> {
    let highest = 0;
    const prefix = `${inputsKey(inputs)}:`;
    for (const key of starting.keys()) {
      if (key.startsWith(prefix)) highest = Math.max(highest, Number(key.slice(prefix.length)));
    }
    for (const job of await deps.store().list()) {
      const live = job.stage === "running" || job.stage === "starting";
      if (live && makes(job, inputs)) highest = Math.max(highest, job.take);
    }
    return highest;
  }

  function begin(fields: NewJob, call: () => Promise<VideoJob>): Promise<{ job: JobRecord; joined: boolean }> {
    const key = startKey(fields, fields.take);
    const going = starting.get(key);
    if (going) return going.then((job) => ({ job, joined: true }));
    const started = (async (): Promise<JobRecord> => {
      const job: JobRecord = { ...fields, id: randomUUID(), stage: "starting", startedAt: deps.now() };
      await deps.store().add(job);
      let begun: VideoJob;
      try {
        begun = await call();
      } catch (error) {
        await deps.store().remove(job.id);
        throw error;
      }
      const provider = { operation: begun.operation, warnings: begun.warnings, notes: begun.notes, quote: begun.quote };
      const settings = begun.settings ? { settings: begun.settings } : {};
      // Cancelled while it started, it stays cancelled, with what was quoted.
      const recorded = await deps
        .store()
        .update(job.id, (stored) =>
          stored.stage === "cancelled"
            ? { ...stored, provider, ...settings }
            : { ...stored, stage: "running", provider, ...settings },
        );
      if (recorded) return recorded;
      const running: JobRecord = { ...job, stage: "running", provider, ...settings };
      await deps.store().add(running);
      return running;
    })();
    starting.set(key, started);
    const settled = () => {
      if (starting.get(key) === started) starting.delete(key);
    };
    started.then(settled, settled);
    return started.then((job) => ({ job, joined: false }));
  }

  async function watched(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      await deps
        .store()
        .update(id, (stored) =>
          stored.stage === "starting" || stored.stage === "running"
            ? { ...stored, watchedUntil: deps.now() + WATCH_MS }
            : stored,
        );
    }
  }

  async function cancel(id: string): Promise<JobRecord | undefined> {
    let ending = false;
    const job = await deps.store().update(id, (stored) => {
      if (hasEnded(stored)) return stored;
      ending = true;
      return { ...stored, stage: "cancelled", endedAt: deps.now(), error: cancelledText(stored), problem: undefined };
    });
    const waiters = following.get(id);
    if (ending && job) await deps.ended?.(job);
    if (job?.stage === "cancelled" && waiters) await settle(waiters, job);
    return job;
  }

  // Another process may still finish or cancel a start, so one too recent to
  // call interrupted is looked at again when its time is up.
  async function pickUp(job: JobRecord): Promise<void> {
    if (job.stage === "running") followed(job);
    if (job.stage !== "starting") return;
    const left = START_GRACE_MS - (deps.now() - job.startedAt);
    if (left > 0) {
      deps
        .sleep(left)
        .then(() => deps.store().get(job.id))
        .then((stored) => stored && pickUp(stored))
        .catch((error: unknown) => console.error("Couldn't pick up an unfinished job:", error));
      return;
    }
    let ending = false;
    const ended = await deps.store().update(job.id, (stored) => {
      ending = stored.stage === "starting";
      if (!ending) return stored;
      return {
        ...stored,
        stage: "failed",
        interrupted: true,
        endedAt: deps.now(),
        error:
          "This job was starting when Pragma closed. It may have been charged, and Pragma has nothing to collect it with.",
      };
    });
    if (ending && ended) await deps.ended?.(ended);
  }

  async function resume(): Promise<void> {
    for (const job of await deps.store().list()) await pickUp(job);
  }

  async function forget(): Promise<void> {
    for (const job of await deps.store().list()) {
      if (job.stage === "starting" || job.stage === "running") continue;
      if (deps.now() - job.startedAt > KEEP_MS) await deps.store().remove(job.id);
    }
  }

  return {
    model: deps.resolve,
    live,
    highestTake,
    begin,
    follow: (job) => void followed(job),
    collect,
    watched,
    cancel,
    resume,
    forget,
  };
}

let runner: JobRunner | undefined;

/** This process's runner, on the configured providers and the installed
 * store. */
export function jobRunner(): JobRunner {
  runner ??= createJobRunner({
    store: jobStore,
    resolve: (ref) => resolveVideoModel(ref),
    resolveImage: (ref) => resolveImageModel(ref),
    // Unreferenced, so a one-off run's process can end while a job it left
    // waits: the next host to start picks the job up.
    sleep: (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms).unref?.();
      }),
    now: Date.now,
    spaceRoot: (spaceId) => loadGlobalConfig().spaces?.[spaceId]?.path,
    ended: recordJobEnd,
    keepChatImage: async ({ spaceId, model, thread }, image) =>
      (
        await keepChatImage(
          spaceId,
          thread.id,
          { card: thread.card, model, prompt: thread.prompt, references: thread.references },
          image,
        )
      )?.name,
  });
  return runner;
}

/** Picks up every job left unfinished, called once by a host that stays up:
 * the desktop app, `pragma start` and `pragma dev`. */
export function resumeJobs(): void {
  jobRunner()
    .resume()
    .catch((error: unknown) => console.error("Couldn't pick up unfinished jobs:", error));
}
