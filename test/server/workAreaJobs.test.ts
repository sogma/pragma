import { describe, expect, it } from "vitest";
import { WorkAreaError } from "../../src/server/workArea/spaceFS.ts";
import { type SetupWorkArea, workAreas } from "../support/workAreaFixtures.ts";

const allow = () => undefined;
const deny = () => {
  throw new WorkAreaError("denied", "Approval revoked");
};
const image = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

async function fixture(create: SetupWorkArea) {
  const backend = await create({ "Notes/Plan.md": "test" }, { sandboxIds: ["default", "other"] });
  const set = backend.begin(backend.thread("scene"));
  const job = { set, turnId: "turn", callId: "call", jobId: "job", path: "Notes/result.png", inputs: "inputs" };
  return { backend, job, set };
}

describe.each(workAreas)("$storage jobs in a pending set", ({ create }) => {
  it("blocks Keep while an output is due and credits its arrival to the originating call", async () => {
    const { backend, job, set } = await fixture(create);
    await backend.reserveJob(job, allow);
    const waiting = backend.review(set);
    expect(waiting.jobs).toEqual([job]);
    await expect(backend.decide(waiting, "keep", allow)).rejects.toMatchObject({ code: "busy" });

    await backend.settleJob(job, image, allow);
    const ready = backend.review(set);
    expect(ready.jobs).toEqual([]);
    expect(ready.operations).toMatchObject([
      { actor: "job", turnId: "turn", callId: "call", jobId: "job", changes: [{ path: job.path }] },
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
    await expect(backend.stage(other, remove, allow)).rejects.toMatchObject({ code: "owned" });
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
    for (const field of ["jobId", "turnId", "callId", "inputs", "path"]) {
      const changed = { ...job, [field]: field === "path" ? "Notes/other.png" : "changed" };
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
