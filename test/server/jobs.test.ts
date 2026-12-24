import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createFileJobStore, type JobRecord } from "../../src/server/jobs.ts";
import { tempDir } from "../support/isolation.ts";

// The async jobs a host started, one file each beside config.json until the
// result is saved and shown.

let dir: string;

beforeEach(() => {
  dir = tempDir("pragma-jobs-");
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
