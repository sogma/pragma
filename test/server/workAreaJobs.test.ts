import { describe, expect, it } from "vitest";
import { WorkAreaError } from "../../src/server/workArea/spaceFS.ts";
import { type SetupWorkArea, testStep, workAreas } from "../support/workAreaFixtures.ts";

const allow = () => undefined;
const deny = () => {
  throw new WorkAreaError("denied", "Approval revoked");
};
const image = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

async function fixture(create: SetupWorkArea) {
  const backend = await create({ "Notes/Plan.md": "test" }, { sandboxIds: ["default", "other"] });
  const set = backend.begin(backend.thread("scene"));
  const job = { set, jobId: "job", step: testStep, path: "Notes/result.png", inputs: "inputs" };
  return { backend, job, set };
}

describe.each(workAreas)("$storage pictures saved from a thread", ({ create }) => {
  it("saves one once in each folder of a set, and again in the set after it", async () => {
    const { backend, set } = await fixture(create);
    const picture = { set, image: "image.png", path: "Notes/image.png" };
    const first = await backend.savePicture(picture, image, allow);
    expect(first.paths).toEqual([picture.path]);
    const asked: string[] = [];
    const retry = { ...picture, path: "Notes/image copy.png" };
    expect(await backend.savePicture(retry, image, (path) => void asked.push(path))).toEqual(first);
    expect(asked).toEqual([picture.path]);
    await expect(backend.savePicture(picture, image, deny)).rejects.toMatchObject({ code: "denied" });
    const elsewhere = await backend.savePicture({ ...picture, path: "image.png" }, image, allow);
    expect(elsewhere.paths).toEqual(["image.png"]);
    const review = backend.review(set);
    expect(review.operations.map(({ by }) => by)).toEqual(Array(2).fill({ kind: "picture", image: "image.png" }));
    await backend.decide(review, "discard", allow);
    await expect(backend.savePicture(picture, image, allow)).rejects.toMatchObject({ code: "closed" });
    const next = backend.begin(backend.thread("scene"));
    expect((await backend.savePicture({ ...picture, set: next }, image, allow)).paths).toEqual([picture.path]);
  });
});

describe.each(workAreas)("$storage jobs in a pending set", ({ create }) => {
  it("blocks Keep while an output is due and credits its arrival to the test that asked for it", async () => {
    const { backend, job, set } = await fixture(create);
    await backend.reserveJob(job, allow);
    const waiting = backend.review(set);
    expect(waiting.jobs).toEqual([job]);
    await expect(backend.decide(waiting, "keep", allow)).rejects.toMatchObject({ code: "busy" });

    await backend.settleJob(job, image, allow);
    const ready = backend.review(set);
    expect(ready.jobs).toEqual([]);
    expect(ready.operations).toMatchObject([
      { by: { kind: "test", job: "job", ...testStep }, changes: [{ path: job.path }] },
    ]);
    await expect(backend.decide(waiting, "discard", allow)).rejects.toMatchObject({ code: "conflict" });
    expect(backend.kept().stat(job.path)).toBeUndefined();
    await expect(backend.decide(ready, "keep", allow)).resolves.toMatchObject({ outcome: "kept" });
    expect(backend.kept().readBytes(job.path)).toEqual(image);
  });

  it("invalidates the review when a job ends without an output and never reopens it on retry", async () => {
    const { backend, job, set } = await fixture(create);
    await backend.reserveJob(job, allow);
    const waiting = backend.review(set);
    await backend.settleJob(job, undefined, allow);
    const settled = backend.review(set);
    expect(settled).toMatchObject({ jobs: [], operations: [] });
    await expect(backend.decide(waiting, "keep", allow)).rejects.toMatchObject({ code: "conflict" });
    await backend.reserveJob(job, allow);
    await expect(backend.settleJob(job, image, allow)).rejects.toMatchObject({ code: "conflict" });
    expect(backend.review(set)).toEqual(settled);
    expect(backend.working().stat(job.path)).toBeUndefined();
  });

  it("reserves once on retry and refuses to reuse the job ID for different inputs", async () => {
    const { backend, job, set } = await fixture(create);
    const before = backend.review(set);
    await backend.reserveJob(job, allow);
    const waiting = backend.review(set);
    await backend.reserveJob({ ...job }, allow);
    await expect(backend.reserveJob({ ...job, inputs: "new" }, allow)).rejects.toMatchObject({ code: "conflict" });
    expect(backend.review(set)).toEqual(waiting);
    await expect(backend.decide(before, "discard", allow)).rejects.toMatchObject({ code: "conflict" });
  });

  it("checks for an absent output at reservation and again when it arrives", async () => {
    const { backend, job } = await fixture(create);
    await expect(backend.reserveJob({ ...job, path: "Notes/Plan.md" }, allow)).rejects.toMatchObject({
      code: "conflict",
    });
    await backend.reserveJob(job, allow);
    const set = backend.begin(backend.thread("alternate", "other"));
    await backend.stage(
      { set, turnId: "turn", callId: "create" },
      [{ kind: "create", path: job.path, content: "" }],
      allow,
    );
    await backend.decide(backend.review(set), "keep", allow);
    await expect(backend.settleJob(job, image, allow)).rejects.toMatchObject({ code: "conflict" });
    expect(backend.working().readText(job.path)).toBe("");
  });

  it("protects the output and its parent from competing writes until release", async () => {
    const { backend, job } = await fixture(create);
    const other = { ...job, set: backend.begin(backend.thread("alternate")) };
    await backend.reserveJob(job, allow);
    await expect(backend.reserveJob(other, allow)).rejects.toMatchObject({ code: "owned" });
    const folder = backend.working().stat("Notes");
    if (!folder) throw new Error("Missing folder");
    const remove = [{ kind: "delete", path: "Notes", expected: folder.revision }] as const;
    await expect(
      backend.stage({ set: other.set, turnId: "turn", callId: "remove" }, remove, allow),
    ).rejects.toMatchObject({ code: "owned" });
    await backend.settleJob(job, undefined, allow);
    await backend.reserveJob(other, allow);
    await backend.settleJob(other, image, allow);
    expect(backend.working().readBytes(other.path)).toEqual(image);
  });

  it("checks approval both before reservation and before accepting an output", async () => {
    const { backend, job, set } = await fixture(create);
    await expect(backend.reserveJob(job, deny)).rejects.toMatchObject({ code: "denied" });
    expect(backend.review(set).jobs).toEqual([]);
    await backend.reserveJob(job, allow);
    await expect(backend.reserveJob(job, deny)).rejects.toMatchObject({ code: "denied" });
    await expect(backend.settleJob(job, image, deny)).rejects.toMatchObject({ code: "denied" });
    expect(backend.review(set)).toMatchObject({ jobs: [job], operations: [] });
    expect(backend.working().stat(job.path)).toBeUndefined();
  });

  it("refuses a result with a different origin, input or destination", async () => {
    const { backend, job, set } = await fixture(create);
    await backend.reserveJob(job, allow);
    for (const wrong of [
      { jobId: "changed" },
      { inputs: "changed" },
      { path: "Notes/other.png" },
      { step: { ...testStep, node: "changed" } },
      { step: { ...testStep, flow: { ...testStep.flow, revision: "changed" } } },
    ]) {
      const changed = { ...job, ...wrong };
      await expect(backend.settleJob(changed, image, allow)).rejects.toMatchObject({ code: "conflict" });
    }
    expect(backend.review(set)).toMatchObject({ jobs: [job], operations: [] });
  });

  it("keeps a late result out of a new set in the same thread after Discard", async () => {
    const { backend, job, set } = await fixture(create);
    await backend.reserveJob(job, allow);
    await expect(backend.decide(backend.review(set), "discard", allow)).resolves.toMatchObject({
      outcome: "discarded",
    });
    const next = backend.begin(backend.thread("scene"));
    await expect(backend.settleJob(job, image, allow)).rejects.toMatchObject({ code: "closed" });
    expect(backend.review(next)).toMatchObject({ jobs: [], operations: [] });
    expect(backend.working().stat(job.path)).toBeUndefined();
    expect(backend.kept().stat(job.path)).toBeUndefined();
  });

  it("separates identical job IDs, destinations and inputs across sandboxes", async () => {
    const { backend, job, set } = await fixture(create);
    const other = { ...job, set: backend.begin(backend.thread("alternate", "other")) };
    await backend.reserveJob(job, allow);
    await backend.reserveJob(other, allow);
    const wrong = { ...job, set: { ...set, sandboxId: "other" } };
    await expect(backend.settleJob(wrong, image, allow)).rejects.toMatchObject({ code: "closed" });
    await backend.settleJob(other, image, allow);
    expect(backend.working("other").readBytes(job.path)).toEqual(image);
    expect(backend.working().stat(job.path)).toBeUndefined();
    expect(backend.review(set).jobs).toEqual([job]);
    expect(backend.kept().stat(job.path)).toBeUndefined();
  });
});
