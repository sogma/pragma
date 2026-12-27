import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MockVideoModelV4 } from "ai/test";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ImageCheck } from "../../src/protocol/imageGeneration.ts";
import type { VideoJob, VideoStatusResult } from "../../src/protocol/videoGeneration.ts";
import { checkPause, createJobRunner, type JobRunner, type JobRunnerDeps } from "../../src/server/jobRunner.ts";
import { createFileJobStore, type JobRecord, type JobStore } from "../../src/server/jobs.ts";
import type { ResolvedImageModel, ResolvedVideoModel } from "../../src/server/mediaModels.ts";
import type { ChatImageData } from "../../src/server/threadStore.ts";
import { tempDir } from "../support/isolation.ts";
import { memoryJobStore } from "../support/memoryJobStore.ts";

// The host's half of an async job: checking it on its own schedule, saving its
// clip with or without a run waiting, picking unfinished jobs up at startup,
// and keeping a job through what goes wrong. A clock the runner's sleeps move
// forward stands in for the hours a job can take.

const MINUTE = 60_000;
const MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]);
const response = { timestamp: new Date(), modelId: "m", headers: undefined };

let space: string;
const records = new Map<string, JobRecord>();
let store: JobStore;
let clock: number;
let status: () => Promise<VideoStatusResult>;
let resolve: () => ResolvedVideoModel;
let resolveImage: () => ResolvedImageModel;
let deps: JobRunnerDeps;
let runner: JobRunner;
// A thread's image job keeps its image here, under the name the thread gives
// it; undefined stands for a thread deleted meanwhile.
let keptInThread: Array<{ job: JobRecord; image: ChatImageData }>;
let keepInThread: (job: JobRecord, image: ChatImageData) => Promise<string | undefined>;

const done = async (): Promise<VideoStatusResult> => ({
  status: "completed",
  videos: [{ type: "binary", data: MP4, mediaType: "video/mp4" }],
  warnings: [],
  response,
});

const model = (): ResolvedVideoModel => ({
  model: new MockVideoModelV4({
    doStart: async () => {
      throw new Error("a runner never starts a job");
    },
    doStatus: async () => status(),
  }),
  providerId: "test",
  modelId: "m",
});

const job = (id: string, fields: Partial<JobRecord> = {}): JobRecord => ({
  id,
  kind: "video",
  digest: "b".repeat(64),
  take: 1,
  spaceId: "spc_1",
  document: "v.flow.html",
  folder: "clips",
  folderName: "clips",
  stem: "",
  prefix: "",
  model: "test/m",
  summary: "Steam rises from the red cup",
  stage: "running",
  startedAt: clock - 3 * MINUTE,
  provider: { operation: { job: id }, warnings: [], notes: [] },
  ...fields,
});

const add = (record: JobRecord) => {
  records.set(record.id, record);
  return record;
};

beforeEach(() => {
  space = tempDir("pragma-job-runner-");
  mkdirSync(path.join(space, "clips"));
  records.clear();
  store = memoryJobStore(records);
  clock = Date.UTC(2026, 10, 10, 12);
  status = done;
  resolve = model;
  resolveImage = () => {
    throw new Error("no image models here");
  };
  keptInThread = [];
  keepInThread = async (job, image) => {
    keptInThread.push({ job, image });
    return `fox ${keptInThread.length}.png`;
  };
  deps = {
    store: () => store,
    resolve: () => resolve(),
    resolveImage: () => resolveImage(),
    sleep: async (ms) => {
      clock += ms;
      await new Promise((wake) => setTimeout(wake, 0));
    },
    now: () => clock,
    spaceRoot: (spaceId) => (spaceId === "spc_1" ? space : undefined),
    keepChatImage: async (job, image) => keepInThread(job, image),
  };
  runner = createJobRunner(deps);
});

describe("checkPause", () => {
  it("checks at the provider's pace while a job is young or waited on, then less often", () => {
    expect(checkPause(0, false)).toBe(10_000);
    expect(checkPause(9 * MINUTE, false)).toBe(10_000);
    expect(checkPause(10 * MINUTE, false)).toBe(MINUTE);
    expect(checkPause(59 * MINUTE, false)).toBe(MINUTE);
    expect(checkPause(60 * MINUTE, false)).toBe(5 * MINUTE);
    expect(checkPause(120 * MINUTE, true)).toBe(10_000);
  });
});

describe("createJobRunner", () => {
  it("saves a clip with nobody waiting, and says a waiting run had it", async () => {
    add(job("alone"));
    await runner.resume();
    await vi.waitFor(() => expect(records.get("alone")?.stage).toBe("saved"));
    expect(records.get("alone")).toMatchObject({ delivered: false, owed: false, file: `_${"b".repeat(12)}_0001.mp4` });
    expect(readdirSync(path.join(space, "clips"))).toEqual([`_${"b".repeat(12)}_0001.mp4`]);

    add(job("waited", { digest: "c".repeat(64) }));
    expect(await runner.collect(job("waited", { digest: "c".repeat(64) }))).toEqual({
      file: `_${"c".repeat(12)}_0001.mp4`,
    });
    expect(records.get("waited")?.delivered).toBe(true);
  });

  it("names a result by its take", async () => {
    add(job("third", { take: 3 }));
    expect(await runner.collect(job("third", { take: 3 }))).toEqual({ file: `_${"b".repeat(12)}_0003.mp4` });
  });

  it("marks a job delivered when a run collects it after another host saved it", async () => {
    const shared = add(job("shared"));
    const ended = vi.fn(async () => {});
    deps.ended = ended;
    status = vi.fn(done);
    runner.follow(shared);
    await vi.waitFor(() => expect(records.get(shared.id)).toMatchObject({ stage: "saved", delivered: false }));
    const stored = records.get(shared.id);

    expect(await createJobRunner(deps).collect(shared)).toEqual({ file: stored?.file });
    expect(records.get(shared.id)).toEqual({ ...stored, delivered: true });
    expect(status).toHaveBeenCalledOnce();
    expect(ended).toHaveBeenCalledOnce();
  });

  it.each(["saved", "failed"])("gives both hosts the first outcome of a shared job (%s)", async (stage) => {
    const shared = add(job("shared"));
    const ended = vi.fn(async () => {});
    deps.ended = ended;
    const other = createJobRunner(deps);
    const first = Promise.withResolvers<VideoStatusResult>();
    const second = Promise.withResolvers<VideoStatusResult>();
    status = vi.fn(done).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const one = runner.collect(shared);
    const two = other.collect(shared);
    await vi.waitFor(() => expect(status).toHaveBeenCalledTimes(2));

    const failed: VideoStatusResult = { status: "error", error: "Result expired.", response };
    const file = `_${"b".repeat(12)}_0001.mp4`;
    const outcome = stage === "saved" ? { file } : { error: failed.error };
    first.resolve(stage === "saved" ? done() : failed);
    expect(await one).toEqual(outcome);
    const stored = records.get(shared.id);
    expect(stored).toMatchObject({ stage, ...outcome });

    second.resolve(stage === "saved" ? failed : done());
    expect(await two).toEqual(outcome);
    expect(await other.collect(shared)).toEqual(outcome);
    expect(status).toHaveBeenCalledTimes(2);
    expect(records.get(shared.id)).toEqual(stored);
    expect(ended).toHaveBeenCalledExactlyOnceWith(stored);
    expect(readdirSync(path.join(space, "clips"))).toEqual(stage === "saved" ? [file] : []);
  });

  it("tells live jobs apart by their take, and names the highest take one makes", async () => {
    const clips = { spaceId: "spc_1", folder: "clips", digest: "b".repeat(64) };
    add(job("take 2", { take: 2 }));
    add(job("take 5", { take: 5 }));
    add(job("other inputs", { digest: "c".repeat(64), take: 9 }));
    add(job("ended", { take: 7, stage: "saved", file: "x.mp4" }));
    expect((await runner.live(clips, 2))?.id).toBe("take 2");
    expect(await runner.live(clips, 3)).toBeUndefined();
    expect(await runner.highestTake(clips)).toBe(5);
    expect(await runner.highestTake({ ...clips, digest: "d".repeat(64) })).toBe(0);
  });

  it("joins and counts only a job saving into the same folder of the same space", async () => {
    const clips = { spaceId: "spc_1", folder: "clips", digest: "b".repeat(64) };
    add(job("frames", { folder: "frames", take: 1 }));
    add(job("other space", { spaceId: "spc_2", take: 4 }));
    expect(await runner.live(clips, 1)).toBeUndefined();
    expect(await runner.live(clips, 4)).toBeUndefined();
    expect(await runner.highestTake(clips)).toBe(0);
    expect((await runner.live({ ...clips, folder: "frames" }, 1))?.id).toBe("frames");
    expect(await runner.highestTake({ ...clips, spaceId: "spc_2" })).toBe(4);
  });

  it("starts another take of the same inputs as a job of its own, and joins the same take", async () => {
    const { id: _id, stage: _stage, startedAt: _startedAt, ...first } = job("unused");
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const call = (name: string) => async (): Promise<VideoJob> => {
      await gate;
      return { operation: { job: name }, warnings: [], notes: [] };
    };
    const one = runner.begin(first, call("x"));
    const two = runner.begin({ ...first, take: 2 }, call("y"));
    const again = runner.begin(first, call("z"));
    const elsewhere = runner.begin({ ...first, folder: "frames" }, call("w"));
    release();
    const [a, b, c, d] = await Promise.all([one, two, again, elsewhere]);
    expect([a.joined, b.joined, c.joined, d.joined]).toEqual([false, false, true, false]);
    expect(c.job.id).toBe(a.job.id);
    expect(b.job).toMatchObject({ take: 2 });
    expect(b.job.id).not.toBe(a.job.id);
    expect(d.job).toMatchObject({ folder: "frames", take: 1 });
    expect(d.job.id).not.toBe(a.job.id);
  });

  it("names a clip for its type, and a clip whatever else its provider calls it", async () => {
    const sent = (mediaType: string) => async (): Promise<VideoStatusResult> => ({
      status: "completed",
      videos: [{ type: "binary", data: MP4, mediaType }],
      warnings: [],
      response,
    });
    status = sent("video/quicktime");
    add(job("mov"));
    expect(await runner.collect(job("mov"))).toEqual({ file: `_${"b".repeat(12)}_0001.mov` });

    status = sent("image/png");
    const png = job("png", { digest: "c".repeat(64) });
    add(png);
    expect(await runner.collect(png)).toEqual({ file: `_${"c".repeat(12)}_0001.mp4` });
  });

  it("counts an outcome delivered and owed while a window's run waits on it", async () => {
    add(job("watched"));
    await runner.watched(["watched"]);
    await runner.resume();
    await vi.waitFor(() => expect(records.get("watched")?.stage).toBe("saved"));
    expect(records.get("watched")).toMatchObject({ delivered: true, owed: true });
  });

  it("stops following a job no longer recorded, and tells a run waiting on it", async () => {
    status = async () => ({ status: "pending", response });
    add(job("dropped"));
    const waited = runner.collect(job("dropped"));
    records.delete("dropped");
    await expect(waited).rejects.toThrow("This job is no longer recorded.");
  });

  it("picks up a running job at startup and calls an old start interrupted", async () => {
    add(job("running"));
    add(job("old start", { stage: "starting", startedAt: clock - 6 * MINUTE, provider: undefined }));
    add(job("new start", { stage: "starting", startedAt: clock - MINUTE, provider: undefined }));
    await runner.resume();
    expect(records.get("old start")).toMatchObject({
      stage: "failed",
      interrupted: true,
      error:
        "This job was starting when Pragma closed. It may have been charged, and Pragma has nothing to collect it with.",
    });
    expect(records.get("new start")?.stage).toBe("starting");
    await vi.waitFor(() => expect(records.get("running")?.stage).toBe("saved"));
  });

  it("ends a recent start nobody finished once its time is up, without another restart", async () => {
    add(job("cut off", { stage: "starting", startedAt: clock - MINUTE, provider: undefined }));
    await runner.resume();
    expect(records.get("cut off")?.stage).toBe("starting");
    await vi.waitFor(() => expect(records.get("cut off")).toMatchObject({ stage: "failed", interrupted: true }));
    expect(clock).toBe(Date.UTC(2026, 10, 10, 12) + 4 * MINUTE);
  });

  it("leaves a recent start alone that another process finished or cancelled meanwhile", async () => {
    add(job("finished", { stage: "starting", startedAt: clock - MINUTE, provider: undefined }));
    add(job("cancelled", { stage: "starting", startedAt: clock - MINUTE, provider: undefined }));
    await runner.resume();
    add(job("finished"));
    add(job("cancelled", { stage: "cancelled", endedAt: clock }));
    await vi.waitFor(() => expect(records.get("finished")?.stage).toBe("saved"));
    expect(records.get("cancelled")).toMatchObject({ stage: "cancelled" });
    expect(records.get("cancelled")?.interrupted).toBeUndefined();
  });

  it("forgets an ended job a week after it started, and never one not yet ended", async () => {
    const weekAgo = clock - 8 * 24 * 60 * MINUTE;
    add(job("stale", { stage: "saved", startedAt: weekAgo, file: "x.mp4" }));
    add(job("stale failure", { stage: "failed", startedAt: weekAgo, error: "No." }));
    add(job("recent", { stage: "saved", startedAt: clock - MINUTE, file: "y.mp4" }));
    add(job("old start", { stage: "starting", startedAt: weekAgo, provider: undefined }));
    await runner.forget();
    expect([...records.keys()].sort()).toEqual(["old start", "recent"]);
  });

  it("keeps a job through failed checks, and tells a failure only once it lasts", async () => {
    let failing = true;
    status = async () => {
      if (failing) throw new Error("fetch failed.");
      return done();
    };
    add(job("flaky"));
    runner.collect(job("flaky")).catch(() => undefined);
    await vi.waitFor(() =>
      expect(records.get("flaky")?.problem).toBe("Can't reach the provider: fetch failed. Checking again."),
    );
    expect(records.get("flaky")?.stage).toBe("running");
    failing = false;
    await vi.waitFor(() => expect(records.get("flaky")?.stage).toBe("saved"));
    expect(records.get("flaky")?.problem).toBeUndefined();
  });

  it("tells at once of a provider it can't reach any more, and saves the clip once it can", async () => {
    let gone = true;
    resolve = () => {
      if (gone) throw new Error('No provider named "test".');
      return model();
    };
    add(job("orphan"));
    runner.collect(job("orphan")).catch(() => undefined);
    await vi.waitFor(() =>
      expect(records.get("orphan")?.problem).toBe(
        'No provider named "test". The clip waits there and is saved once that is fixed.',
      ),
    );
    gone = false;
    await vi.waitFor(() => expect(records.get("orphan")?.stage).toBe("saved"));
  });

  it("tries again to save a clip whose folder is gone, and saves it once it is back", async () => {
    rmSync(path.join(space, "clips"), { recursive: true });
    add(job("homeless"));
    await expect(runner.collect(job("homeless"))).rejects.toThrow(
      "clips/ is gone. Put it back and the clip is saved at the next check. The clip is made, and Pragma tries saving it again.",
    );
    expect(records.get("homeless")?.stage).toBe("running");
    mkdirSync(path.join(space, "clips"));
    await vi.waitFor(() => expect(records.get("homeless")?.stage).toBe("saved"));
  });

  // docs/protocol.md's Symbolic links: a cloned or synced space can carry a
  // link under another prefix's name for the same inputs, pointing anywhere.
  it("saves its own clip rather than copying one through a link under another prefix", async () => {
    const outside = tempDir("pragma-job-runner-outside-");
    writeFileSync(path.join(outside, "secret.txt"), "SECRET");
    symlinkSync(path.join(outside, "secret.txt"), path.join(space, "clips", `_${"b".repeat(12)}_0001.mp4`));

    const poster = add(job("poster", { stem: "poster", prefix: "poster" }));
    expect(await runner.collect(poster)).toEqual({ file: `poster_${"b".repeat(12)}_0001.mp4` });
    expect([...readFileSync(path.join(space, "clips", `poster_${"b".repeat(12)}_0001.mp4`))]).toEqual([...MP4]);
  });

  it("ends a job the provider ended, and gives up on one a week old", async () => {
    status = async () => ({ status: "error", error: 'Higgsfield\'s job ended as "nsfw".', response });
    add(job("refused"));
    expect(await runner.collect(job("refused"))).toEqual({ error: 'Higgsfield\'s job ended as "nsfw".' });
    expect(records.get("refused")).toMatchObject({ stage: "failed", delivered: true });

    status = async () => ({ status: "pending", response });
    add(job("ancient", { startedAt: clock - 8 * 24 * 60 * MINUTE }));
    expect(await runner.collect(job("ancient", { startedAt: clock - 8 * 24 * 60 * MINUTE }))).toEqual({
      error: "Pragma gave up on this clip a week after it started.",
    });
  });

  it("ends a job whose clip the provider sent to other storage, saving nothing", async () => {
    status = async () => ({
      status: "completed",
      videos: [{ type: "uploaded", mediaType: "video/mp4" }],
      warnings: [],
      response,
    });
    add(job("elsewhere"));
    expect(await runner.collect(job("elsewhere"))).toEqual({
      error: "The provider sent the clip to other storage instead of back to Pragma.",
    });
    expect(records.get("elsewhere")).toMatchObject({ stage: "failed" });
    expect(readdirSync(path.join(space, "clips"))).toEqual([]);
  });
});

describe("createJobRunner for a thread's image", () => {
  const PNG = new Uint8Array([137, 80, 78, 71]);
  // A thread's job names no folder: its image goes to the thread that asked.
  const threadImageJob = (id: string): JobRecord =>
    job(id, {
      kind: "image",
      document: "",
      folder: "",
      folderName: "",
      thread: { id: "a".repeat(32), card: "c1", prompt: "a red fox" },
    });
  const imageJobs = (check: () => Promise<ImageCheck>): ResolvedImageModel => ({
    model: {} as ResolvedImageModel["model"],
    providerId: "test",
    modelId: "img",
    jobs: {
      start: async () => {
        throw new Error("a runner never starts a job");
      },
      check,
    },
  });
  const made = async (): Promise<ImageCheck> => ({
    status: "completed",
    image: { type: "binary", data: PNG, mediaType: "image/png" },
  });

  it("resumes a Flow image at the space root and skips a chat image with the same empty folder", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warning.mockRestore());
    const dir = tempDir("pragma-jobs-");
    store = createFileJobStore(dir);
    const { thread: chat, ...fields } = threadImageJob("fox");
    writeFileSync(path.join(dir, "fox.json"), JSON.stringify({ ...fields, chat }));
    await store.add(job("flow", { kind: "image", digest: "c".repeat(64), folder: "", folderName: "" }));
    const check = vi.fn(made);
    resolveImage = () => imageJobs(check);

    await runner.resume();
    await vi.waitFor(async () => expect((await store.get("flow"))?.stage).toBe("saved"));
    expect(check).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("cannot resume"));
    expect(keptInThread).toEqual([]);
    expect(readdirSync(space).sort()).toEqual([`_${"c".repeat(12)}_0001.png`, "clips"]);
  });

  it("keeps the image with its thread, writing nothing in the space", async () => {
    resolveImage = () => imageJobs(made);
    add(threadImageJob("fox"));
    expect(await runner.collect(threadImageJob("fox"))).toEqual({ file: "fox 1.png" });
    expect(keptInThread).toEqual([
      { job: expect.objectContaining({ id: "fox" }), image: { mediaType: "image/png", data: PNG } },
    ]);
    expect(records.get("fox")).toMatchObject({ stage: "saved", file: "fox 1.png" });
    expect(readdirSync(space)).toEqual(["clips"]);
    expect(readdirSync(path.join(space, "clips"))).toEqual([]);
  });

  it("ends the job without its image once its thread is deleted, rather than trying again", async () => {
    resolveImage = () => imageJobs(made);
    keepInThread = async () => undefined;
    add(threadImageJob("orphan"));
    expect(await runner.collect(threadImageJob("orphan"))).toEqual({
      error: "Its thread was deleted, so the image isn't kept.",
    });
    expect(records.get("orphan")?.stage).toBe("failed");
  });

  it("keeps the image once, when another process kept it while this one checked", async () => {
    resolveImage = () =>
      imageJobs(async () => {
        const stored = records.get("twice");
        if (stored) records.set("twice", { ...stored, stage: "saved", file: "fox 7.png" });
        return made();
      });
    add(threadImageJob("twice"));
    expect(await runner.collect(threadImageJob("twice"))).toEqual({ file: "fox 7.png" });
    expect(keptInThread).toEqual([]);
  });
});

describe("createJobRunner starting", () => {
  it("records the settings sent as a job starts, then what the provider says it makes, when it says", async () => {
    let answer: (begun: VideoJob) => void = () => {};
    const sent = { aspectRatio: "16:9", resolution: "4K", duration: 7 };
    const { id: _id, stage: _stage, startedAt: _startedAt, ...fields } = job("unused", { settings: sent });
    const started = runner.begin(fields, () => new Promise((resolve) => (answer = resolve)));
    await vi.waitFor(() => expect(records.size).toBe(1));
    const [id] = records.keys();
    expect(records.get(id)?.settings).toEqual(sent);
    const took = { aspectRatio: "16:9", resolution: "1080p", duration: 8 };
    answer({ operation: { job: "x" }, warnings: [], notes: [], settings: took });
    expect((await started).job.settings).toEqual(took);
    expect(records.get(id)?.settings).toEqual(took);

    const {
      id: _id2,
      stage: _stage2,
      startedAt: _startedAt2,
      ...other
    } = job("unused", {
      digest: "c".repeat(64),
      settings: { duration: 5 },
    });
    const quiet = await runner.begin(other, async () => ({ operation: { job: "y" }, warnings: [], notes: [] }));
    expect(quiet.job.settings).toEqual({ duration: 5 });
  });

  // A run hears its job's id only once the provider has taken the job, and
  // lists the job before then by its start's id.
  it("keeps the id the start was sent with on the job from the moment it is recorded", async () => {
    let answer: (begun: VideoJob) => void = () => {};
    const { id: _id, stage: _stage, startedAt: _startedAt, ...fields } = job("unused", { startId: "start-1" });
    const started = runner.begin(fields, () => new Promise((resolve) => (answer = resolve)));
    await vi.waitFor(() => expect(records.size).toBe(1));
    expect([...records.values()][0]).toMatchObject({ stage: "starting", startId: "start-1" });
    answer({ operation: { job: "x" }, warnings: [], notes: [] });
    expect((await started).job).toMatchObject({ stage: "running", startId: "start-1" });
  });

  it("leaves nothing recorded when the provider refuses the start, and starts afresh the next time", async () => {
    const { id: _id, stage: _stage, startedAt: _startedAt, ...fields } = job("unused");
    const refused = async () => {
      throw new Error("No credits left");
    };
    await expect(runner.begin(fields, refused)).rejects.toThrow("No credits left");
    expect(records.size).toBe(0);
    const again = await runner.begin(fields, async () => ({ operation: { job: "x" }, warnings: [], notes: [] }));
    expect(again).toMatchObject({ joined: false, job: { stage: "running" } });
  });
});

describe("createJobRunner cancelling", () => {
  const quoted = { operation: { job: "x" }, warnings: [], notes: [], quote: { amount: 70, unit: "credits" } };

  it("tells a run waiting on a cancelled job at once, keeps its record, and never saves its clip", async () => {
    let ready = false;
    status = async () => (ready ? done() : { status: "pending", response });
    // The next check never comes, so only the cancel can end the wait.
    const asleep = new Promise<void>((resolve) => {
      deps.sleep = () => {
        resolve();
        return new Promise(() => {});
      };
    });
    add(job("given up", { provider: quoted }));
    const waited = runner.collect(job("given up"));
    await asleep;
    expect(await runner.cancel("given up")).toMatchObject({
      stage: "cancelled",
      endedAt: clock,
      error: "This job was cancelled, so its clip is never saved.",
      provider: quoted,
    });
    await expect(waited).rejects.toThrow("This job was cancelled, so its clip is never saved.");
    ready = true;
    await runner.resume();
    await new Promise((wake) => setTimeout(wake, 20));
    expect(records.get("given up")?.stage).toBe("cancelled");
    expect(readdirSync(path.join(space, "clips"))).toEqual([]);
    expect(await runner.live(job("given up"), 1)).toBeUndefined();
  });

  it("names what an image job makes when it is cancelled, and when its model can't be reached", async () => {
    add(job("picture", { kind: "image" }));
    expect((await runner.cancel("picture"))?.error).toBe("This job was cancelled, so its image is never saved.");

    add(job("orphaned picture", { kind: "image" }));
    runner.collect(job("orphaned picture", { kind: "image" })).catch(() => undefined);
    await vi.waitFor(() =>
      expect(records.get("orphaned picture")?.problem).toBe(
        "no image models here The image waits there and is saved once that is fixed.",
      ),
    );
  });

  it("leaves an ended job as it ended", async () => {
    add(job("kept", { stage: "saved", file: "a.mp4" }));
    expect((await runner.cancel("kept"))?.stage).toBe("saved");
    expect(await runner.cancel("missing")).toBeUndefined();
  });

  it("drops a clip that finished downloading as its job was cancelled", async () => {
    add(job("late"));
    const update = store.update;
    // The cancel lands between the download and the save being recorded.
    store.update = async (id, change) => {
      const current = records.get(id);
      if (current && change(current).stage === "saved") records.set(id, { ...current, stage: "cancelled" });
      return update(id, change);
    };
    try {
      await expect(runner.collect(job("late"))).rejects.toThrow("This job was cancelled, so its clip is never saved.");
    } finally {
      store.update = update;
    }
    expect(records.get("late")?.stage).toBe("cancelled");
    expect(readdirSync(path.join(space, "clips"))).toEqual([]);
  });

  it("keeps a job cancelled while it started cancelled, with what it was quoted", async () => {
    let answer: (begun: typeof quoted) => void = () => {};
    const { id: _id, stage: _stage, startedAt: _startedAt, ...fields } = job("unused");
    const started = runner.begin(fields, () => new Promise((resolve) => (answer = resolve)));
    await vi.waitFor(() => expect(records.size).toBe(1));
    const [id] = records.keys();
    await runner.cancel(id);
    answer(quoted);
    const { job: begun } = await started;
    expect(begun).toMatchObject({ stage: "cancelled", provider: quoted });
    expect(records.get(id)?.stage).toBe("cancelled");
  });
});
