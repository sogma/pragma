import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assert, describe, expect, it } from "vitest";
import {
  createApiToken,
  findSpaceId,
  globalSpaceStorageDir,
  loadGlobalConfig,
  saveGlobalConfig,
} from "../../src/config/loadConfig.ts";
import { createSpaceApiRoutes } from "../../src/server/routes.ts";
import { threadStore } from "../../src/server/threadStore.ts";
import { deleteThread } from "../../src/server/threads.ts";
import { createEditorSandbox } from "../../src/server/workArea/editorSandbox.ts";
import { openSandboxBackend } from "../../src/server/workArea/sandboxBackend.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";
import { testStep } from "../support/workAreaFixtures.ts";

const thread = "a".repeat(32);
const other = "b".repeat(32);
const allow = () => undefined;
const name = "New.md";

async function fixture(sandboxId = "default") {
  isolateConfig();
  const spaceRoot = tempSpace();
  const app = createSpaceApiRoutes(tempSpace(), undefined, { ownMachine: true });
  const config = loadGlobalConfig();
  const spaceId = findSpaceId(config, spaceRoot);
  assert(spaceId);
  const { record } = createApiToken({ label: "test", spaceId, access: "read-only" });
  saveGlobalConfig({ ...config, apiTokens: [record] });
  const registration = loadGlobalConfig();
  for (const id of [thread, other]) {
    await threadStore().append(spaceId, id, [
      { type: "created", scope: "", at: 1 },
      { type: "asked", text: "Make a draft", at: 2 },
    ]);
  }

  const options = { spaceRoot, spaceId, sandboxIds: ["alternate"] };
  const backend = await openSandboxBackend(options);
  const set = backend.begin(backend.thread(thread, sandboxId));
  const call = { set, turnId: "turn", callId: "draft" };
  const stage = () => backend.stage(call, [{ kind: "create", path: name, content: "pending" }], allow);
  const forget = () =>
    app.request("/api/space/forget", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: spaceId }),
    });
  const protectedWork = async () => {
    await expect(deleteThread(spaceRoot, thread)).rejects.toMatchObject({ code: "conflict" });
    expect((await forget()).status).toBe(409);
    expect(loadGlobalConfig()).toEqual(registration);
    expect(await threadStore().read(spaceId, thread)).toHaveLength(2);
  };
  return { spaceRoot, spaceId, options, backend, set, call, stage, forget, protectedWork };
}

describe("removing registered work", () => {
  it("protects a pending thread in another sandbox until Keep, then clears only host state", async () => {
    const { spaceRoot, spaceId, backend, set, stage, forget, protectedWork } = await fixture("alternate");
    await stage();
    await protectedWork();
    await deleteThread(spaceRoot, other);
    expect(await threadStore().read(spaceId, other)).toBeUndefined();
    await backend.decide(backend.review(set), "keep", allow);
    await deleteThread(spaceRoot, thread);
    expect(await threadStore().read(spaceId, thread)).toBeUndefined();
    expect((await forget()).status).toBe(204);
    const config = loadGlobalConfig();
    expect(config.spaces?.[spaceId]).toBeUndefined();
    expect(config.recentSpaceIds).not.toContain(spaceId);
    expect(config.apiTokens).toEqual([]);
    await expect(backend.refresh()).rejects.toMatchObject({ code: "closed" });
    expect(existsSync(globalSpaceStorageDir(spaceId))).toBe(false);
    expect(readFileSync(path.join(spaceRoot, name), "utf8")).toBe("pending");
  });

  it("protects a reserved job before any output exists and allows removal after Discard", async () => {
    const { backend, set, forget, protectedWork } = await fixture();
    const job = { set, jobId: "image", step: testStep, path: "Image.png", inputs: "request" };
    await backend.reserveJob(job, allow);
    await protectedWork();
    await backend.settleJob(job, undefined, allow);
    await backend.decide(backend.review(set), "discard", allow);
    expect((await forget()).status).toBe(204);
  });

  it("does not resume an interrupted Keep while checking whether removal is safe", async () => {
    const { options, spaceRoot, set, stage, protectedWork } = await fixture();
    await stage();
    const interrupted = await openSandboxBackend({
      ...options,
      onBoundary(boundary) {
        if (boundary === "intent") throw new Error("stopped before writing");
      },
    });
    await expect(interrupted.decide(interrupted.review(set), "keep", allow)).rejects.toThrow("stopped before writing");
    await protectedWork();
    expect(existsSync(path.join(spaceRoot, name))).toBe(false);
    const reopened = await openSandboxBackend(options);
    expect(reopened.kept().readText(name)).toBe("pending");
  });

  it("preserves a manual version after Discard until it is deleted, while another thread can go", async () => {
    const { spaceRoot, spaceId, backend, options, set, stage, protectedWork, forget } = await fixture();
    await stage();
    const file = backend.working().stat(name);
    assert(file);
    await backend.save(set.sandboxId, name, file.revision, "manual");
    await backend.decide(backend.review(set), "discard", allow);
    await protectedWork();
    await deleteThread(spaceRoot, other);
    expect(await threadStore().read(spaceId, other)).toBeUndefined();
    const reopened = await openSandboxBackend(options);
    const [recovery] = reopened.recoveries();
    expect(Buffer.from(reopened.readVersion(recovery)).toString()).toBe("manual");
    await createEditorSandbox(spaceRoot)?.forget(thread, [recovery.revision]);
    await deleteThread(spaceRoot, thread);
    expect((await forget()).status).toBe(204);
  });

  it("keeps a recovered outside edit after the thread has no remaining changes", async () => {
    const { spaceRoot, spaceId, backend, set, stage, forget } = await fixture();
    await stage();
    const folder = path.join(globalSpaceStorageDir(spaceId), "waiting", set.sandboxId);
    writeFileSync(path.join(folder, "files", name), "outside");
    await backend.refresh();
    await backend.decide(backend.review(set), "discard", allow);
    await deleteThread(spaceRoot, thread);
    expect((await forget()).status).toBe(409);
    expect(findSpaceId(loadGlobalConfig(), spaceRoot)).toBe(spaceId);
    const [copy] = readdirSync(path.join(folder, "recovery"));
    expect(readFileSync(path.join(folder, "recovery", copy, name), "utf8")).toBe("outside");
  });

  it("refuses both removals without repairing or dropping a torn record", async () => {
    const { spaceId, protectedWork } = await fixture();
    const log = path.join(globalSpaceStorageDir(spaceId), "waiting", "changes.jsonl");
    const whole = readFileSync(log, "utf8");
    appendFileSync(log, '{"sequence":');
    await protectedWork();
    expect(readFileSync(log, "utf8")).toBe(`${whole}{"sequence":`);
  });
});
