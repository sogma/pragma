import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { open, rename } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createFileJobStore, type JobRecord } from "../../src/server/jobs.ts";
import { tempDir } from "../support/isolation.ts";

// The async jobs a host started, one file each beside config.json until the
// result is saved and shown.

vi.mock("node:fs/promises", async (load) => {
  const actual = await load<typeof import("node:fs/promises")>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

let dir: string;

beforeEach(() => {
  dir = tempDir("pragma-jobs-");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(rename).mockReset();
});

const job = (id: string, fields: Partial<JobRecord> = {}): JobRecord => ({
  id,
  kind: "video",
  digest: "a".repeat(64),
  take: 1,
  spaceId: "spc_1",
  document: "v.flow.html",
  folder: "clips",
  folderName: "clips",
  stem: "video-aaaaaaaaaaaa",
  prefix: "",
  model: "higgsfield/seedance_2_5",
  summary: "Steam rises from the red cup",
  stage: "running",
  startedAt: 1,
  ...fields,
});

describe("createFileJobStore", () => {
  it("keeps one file per job, read back by a fresh store", async () => {
    await createFileJobStore(dir).add(job("one"));
    await createFileJobStore(dir).add(job("two", { stage: "starting" }));
    expect(readdirSync(dir).sort()).toEqual(["one.json", "two.json"]);
    const store = createFileJobStore(dir);
    expect((await store.list()).map((each) => each.id).sort()).toEqual(["one", "two"]);
    expect(await store.get("two")).toEqual(job("two", { stage: "starting" }));
  });

  it("reads back a job in every stage, a cancelled one kept as a record among them", async () => {
    const store = createFileJobStore(dir);
    for (const stage of ["starting", "running", "saved", "failed", "cancelled"] as const) {
      await store.add(job(stage, { stage }));
    }
    expect((await store.list()).map((each) => each.stage).sort()).toEqual([
      "cancelled",
      "failed",
      "running",
      "saved",
      "starting",
    ]);
  });

  it("changes one job as it is stored, and removes it", async () => {
    const store = createFileJobStore(dir);
    await store.add(job("one"));
    expect(await store.update("one", (stored) => ({ ...stored, stage: "saved", file: "a.mp4" }))).toMatchObject({
      stage: "saved",
      file: "a.mp4",
    });
    expect(await store.get("one")).toMatchObject({ stage: "saved", file: "a.mp4" });
    expect(await store.update("missing", (stored) => stored)).toBeUndefined();
    await store.remove("one");
    expect(await store.list()).toEqual([]);
  });

  it("loses no change when two land at once", async () => {
    const store = createFileJobStore(dir);
    await store.add(job("one"));
    await Promise.all([
      store.update("one", (stored) => ({ ...stored, problem: "a" })),
      store.update("one", (stored) => ({ ...stored, file: "b.mp4" })),
    ]);
    expect(await store.get("one")).toMatchObject({ problem: "a", file: "b.mp4" });
  });

  it.runIf(process.platform === "win32")("lets a reader close the job file while saving a watch", async () => {
    const store = createFileJobStore(dir);
    await store.add(job("one"));
    const reader = await open(path.join(dir, "one.json"), "r");
    let closing: Promise<void> | undefined;
    try {
      await store.update("one", (stored) => {
        closing = delay(50).then(() => reader.close());
        return { ...stored, watchedUntil: 30_000 };
      });
    } finally {
      await (closing ?? reader.close());
    }
    expect(await store.get("one")).toMatchObject({ watchedUntil: 30_000 });
  });

  it("retries only the rename of the same job update on Windows", async () => {
    const store = createFileJobStore(dir);
    await store.add(job("one"));
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    const replace = vi.mocked(rename).mockClear();
    for (const code of ["EPERM", "EACCES", "EBUSY"]) {
      replace.mockRejectedValueOnce(Object.assign(new Error("busy"), { code }));
    }
    const change = vi.fn((stored: JobRecord) => ({ ...stored, watchedUntil: 30_000 }));
    await store.update("one", change);
    expect(change).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledTimes(4);
    for (const call of replace.mock.calls) expect(call).toEqual(replace.mock.calls[0]);
    expect(await store.get("one")).toMatchObject({ watchedUntil: 30_000 });
  });

  it.each([
    { platform: "win32", code: "EPERM", attempts: 7 },
    { platform: "win32", code: "ENOENT", attempts: 1 },
    { platform: "linux", code: "EPERM", attempts: 1 },
  ])("keeps the previous job and reports $code on $platform", async ({ platform, code, attempts }) => {
    const store = createFileJobStore(dir);
    await store.add(job("one"));
    vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }));
    const error = Object.assign(new Error("rename failed"), { code });
    vi.mocked(rename).mockClear().mockRejectedValue(error);
    await expect(store.update("one", (stored) => ({ ...stored, problem: "lost" }))).rejects.toBe(error);
    expect(rename).toHaveBeenCalledTimes(attempts);
    expect(await store.get("one")).toEqual(job("one"));
    expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("does not recreate a job dismissed during an update", async () => {
    const store = createFileJobStore(dir);
    await store.add(job("one"));
    let removal: Promise<void> | undefined;
    await store.update("one", (stored) => {
      removal = store.remove("one");
      return { ...stored, watchedUntil: 30_000 };
    });
    await removal;
    expect(await store.get("one")).toBeUndefined();
  });

  it("reads back a thread's job with the references it was asked with, and skips one whose references aren't", async () => {
    const thread = { id: "a".repeat(32), card: "c1", prompt: "@image_1 at night" };
    const store = createFileJobStore(dir);
    const asked = job("fox", { kind: "image", thread: { ...thread, references: [{ pin: 1, path: "art/fox.png" }] } });
    await store.add(asked);
    await store.add(
      job("bad", { kind: "image", thread: { ...thread, references: [{ pin: 0, path: "art/fox.png" }] } }),
    );
    expect(await createFileJobStore(dir).list()).toEqual([asked]);
  });

  it("leaves a job with a chat destination unread and untouched", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warning.mockRestore());
    const file = path.join(dir, "fox.json");
    const chat = { id: "a".repeat(32), card: "c1", prompt: "a red fox" };
    const fields = job("fox", { kind: "image", document: "", folder: "", folderName: "" });
    const record = JSON.stringify({ ...fields, chat });
    writeFileSync(file, record);

    const store = createFileJobStore(dir);
    expect(await store.get("fox")).toBeUndefined();
    expect(await store.list()).toEqual([]);
    expect(await store.update("fox", (stored) => ({ ...stored, stage: "cancelled" }))).toBeUndefined();
    expect(readFileSync(file, "utf8")).toBe(record);
    expect(warning).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("cannot resume"));
  });

  it("reads a missing folder as no jobs, and skips a file that isn't a job", async () => {
    expect(await createFileJobStore(path.join(dir, "nowhere")).list()).toEqual([]);
    writeFileSync(path.join(dir, "broken.json"), "{");
    writeFileSync(path.join(dir, "other.json"), JSON.stringify({ id: "x" }));
    writeFileSync(path.join(dir, ".one.json.123.tmp"), JSON.stringify(job("tmp")));
    expect(await createFileJobStore(dir).list()).toEqual([]);
  });
});
