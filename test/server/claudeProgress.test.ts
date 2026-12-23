import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, assert, describe, expect, it, onTestFinished, vi } from "vitest";
import type { SpaceChangesResponse } from "../../src/protocol/api.ts";
import type { ClaudeCodeHost } from "../../src/server/routes/shared.ts";
import { createSpaceApiRoutes, type SpaceApp } from "../../src/server/routes.ts";
import { threadStore } from "../../src/server/threadStore.ts";
import { newTurnId, registeredSpaceId } from "../../src/server/threads.ts";
import { runAcpTurn } from "../../src/server/workArea/acpTurn.ts";
import { chatTurns, startChatActivity, stopAcpActivity } from "../../src/server/workArea/chatProgress.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";

const thread = "a".repeat(32);
const initial = { thread, turn: expect.any(String), phase: "starting", listed: 0, read: 0, staged: 0, written: 0 };
const local = { ownMachine: true, editorSandbox: true, changes: { version: () => "stable" } };

async function changes(app: SpaceApp): Promise<SpaceChangesResponse> {
  const response = await app.request("/api/space/changes");
  expect(response.status).toBe(200);
  return response.json();
}

async function stop(app: SpaceApp, body: unknown, query = "", headers: Record<string, string> = {}) {
  const response = await app.request(`/api/threads/stop${query}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return response.status;
}

function fixture(mode: string) {
  isolateConfig();
  const root = tempSpace();
  const cwd = tempDir();
  const launching = Promise.withResolvers<AbortSignal>();
  const launch = Promise.withResolvers<void>();
  const controller = new AbortController();
  const available = vi.fn(() => true);
  const claudeCode: ClaudeCodeHost = {
    available,
    run(root, host, input, signal) {
      return runAcpTurn(
        root,
        host,
        async () => {
          launching.resolve(signal);
          await launch.promise;
          signal.throwIfAborted();
          return {
            executable: process.execPath,
            args: [join(import.meta.dirname, "../support/acpStandIn.ts"), mode, cwd],
            cwd,
            sessionCwd: cwd,
            env: {},
            timeoutMs: 3500,
          };
        },
        input,
        signal,
        "claude-code",
      );
    },
  };
  const app = createSpaceApiRoutes(root, undefined, { ...local, claudeCode });
  const post = () =>
    app.request("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent: "claude-code", thread, scope: "", message: "Private prompt", mode: "suggesting" }),
      signal: controller.signal,
    });
  const turns = async () => (await changes(app)).turns;
  const append = threadStore().append.bind(threadStore());
  const writes = vi.spyOn(threadStore(), "append");
  function pauseCommit() {
    const terminal = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    writes.mockImplementation(async (spaceId, thread, events) => {
      if (events.some((e) => e.type === "answered" || e.type === "failed")) {
        terminal.resolve();
        await release.promise;
      }
      return append(spaceId, thread, events);
    });
    onTestFinished(() => release.resolve());
    return { terminal, release };
  }
  onTestFinished(() => {
    controller.abort();
    launch.resolve();
  });
  return { root, cwd, turns, available, claudeCode, post, launching, launch, controller, pauseCommit };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("local Claude activity in space changes", () => {
  it("counts only host successes and hides replay, thought, tool names, arguments and session details", async () => {
    const { root, cwd, turns, available, claudeCode, post, launch, pauseCommit } = fixture("progress");
    const { terminal, release } = pauseCommit();
    const spaceId = registeredSpaceId(root);
    await threadStore().append(spaceId, thread, [
      { type: "created", scope: "", at: 1, agent: "claude-code", sandboxId: "default" },
      { type: "asked", text: "Earlier prompt", at: 2 },
      { type: "agentSession", sessionId: "agent-session", at: 3 },
    ]);
    expect(await turns()).toEqual([]);
    const pending = post();
    await vi.waitFor(async () => expect(await turns()).toEqual([initial]));
    const first = (await turns())?.[0];
    assert(first);
    expect(first.turn).toMatch(/^[\da-f]{32}$/);
    const rejected = await post();
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({ threadBusy: true });
    expect(await turns()).toEqual([first]);
    const remote = createSpaceApiRoutes(root, undefined, { ...local, claudeCode, ownMachine: false });
    expect(await changes(remote)).not.toHaveProperty("turns");
    expect(await changes(createSpaceApiRoutes(root, undefined, local))).not.toHaveProperty("turns");
    expect((await changes(createSpaceApiRoutes(tempSpace(), undefined, { ...local, claudeCode }))).turns).toEqual([]);
    available.mockReturnValue(false);
    expect(await turns()).toBeUndefined();
    available.mockReturnValue(true);
    launch.resolve();
    const working = { ...first, phase: "working", listed: 1, read: 1, staged: 1 };
    await vi.waitFor(async () => expect(await turns()).toEqual([working]), { timeout: 2500 });
    writeFileSync(join(cwd, "reply"), "");
    await terminal.promise;
    const observer = createSpaceApiRoutes(root, undefined, { ...local, claudeCode });
    expect(await stop(observer, { thread, turn: first.turn })).toBe(409);
    expect(await turns()).toEqual([{ ...working, phase: "replying" }]);
    release.resolve();
    expect(await (await pending).json()).toEqual({ reply: "Private prompt" });
    expect(await turns()).toEqual([]);
  });

  it("stays stopping during cancellation until the failure reaches the thread log", async () => {
    const { turns, controller, post, launch, pauseCommit } = fixture("cancel");
    const { terminal, release } = pauseCommit();
    launch.resolve();
    const pending = post();
    await vi.waitFor(async () => expect((await turns())?.[0]?.phase).toBe("replying"), { timeout: 2500 });
    controller.abort();
    await terminal.promise;
    expect(await turns()).toEqual([{ ...initial, phase: "stopping" }]);
    release.resolve();
    expect((await pending).status).toBe(409);
    expect(await turns()).toEqual([]);
  });

  it("stops startup from a second window and refuses a delayed stop against the next prompt", async () => {
    const { root, cwd, claudeCode, post, launching, launch, controller, pauseCommit } = fixture("cancel");
    const observer = createSpaceApiRoutes(root, undefined, { ...local, claudeCode });
    const turns = async () => (await changes(observer)).turns;
    const pending = post();
    const signal = await launching.promise;
    const first = (await turns())?.[0];
    assert(first);
    const target = { thread, turn: first.turn };
    expect(await stop(observer, target)).toBe(204);
    expect(signal.aborted).toBe(true);
    expect(controller.signal.aborted).toBe(false);
    expect(await turns()).toEqual([{ ...first, phase: "stopping" }]);
    expect(await stop(observer, target)).toBe(204);
    launch.resolve();
    expect((await pending).status).toBe(409);
    expect(existsSync(join(cwd, "events"))).toBe(false);
    expect(await turns()).toEqual([]);
    expect(await stop(observer, target)).toBe(409);

    const { terminal, release } = pauseCommit();
    const retry = post();
    await vi.waitFor(async () => expect((await turns())?.[0]?.phase).toBe("replying"), { timeout: 2500 });
    const second = (await turns())?.[0];
    assert(second);
    expect(second.turn).not.toBe(first.turn);
    expect(await stop(observer, target)).toBe(409);
    expect(await stop(observer, { thread: "b".repeat(32), turn: second.turn })).toBe(409);
    expect(await turns()).toEqual([second]);
    expect(await stop(observer, { thread, turn: second.turn })).toBe(204);
    await terminal.promise;
    expect(await stop(observer, { thread, turn: second.turn })).toBe(204);
    expect(await turns()).toEqual([{ ...second, phase: "stopping" }]);
    expect(
      readFileSync(join(cwd, "events"), "utf8")
        .split("\n")
        .filter((m) => m === "session/cancel"),
    ).toHaveLength(1);
    release.resolve();
    expect((await retry).status).toBe(409);
    expect(await turns()).toEqual([]);
    const events = await threadStore().read(registeredSpaceId(root), thread);
    expect(events?.map((event) => event.type)).toEqual([
      "created",
      "asked",
      "failed",
      "asked",
      "agentSession",
      "failed",
    ]);
  });

  it("requires a local JSON request naming the exact turn with its agent still available", async () => {
    const { root, claudeCode, available, post, launching, launch } = fixture("cancel");
    const app = createSpaceApiRoutes(root, undefined, { ...local, claudeCode });
    const pending = post();
    const signal = await launching.promise;
    const active = (await changes(app)).turns?.[0];
    assert(active);
    const target = { thread, turn: active.turn };
    for (const body of [
      null,
      { thread },
      { ...target, thread: "bad" },
      { thread, turn: "bad" },
      { ...target, agent: "codex" },
    ])
      expect(await stop(app, body)).toBe(400);
    expect(await stop(app, target, "?thread=other")).toBe(400);
    expect(await stop(app, undefined)).toBe(400);
    expect(await stop(app, target, "", { "content-type": "text/plain" })).toBe(415);
    expect(await stop(app, target, "", { origin: "https://other.example" })).toBe(403);
    for (const site of ["cross-site", "same-site"])
      expect(await stop(app, target, "", { "sec-fetch-site": site })).toBe(403);
    for (const restricted of [{ ownMachine: false }, { editorSandbox: false }]) {
      const remote = createSpaceApiRoutes(root, undefined, { ...local, claudeCode, ...restricted });
      expect(await stop(remote, target)).toBe(404);
    }
    const other = createSpaceApiRoutes(root, undefined, {
      ...local,
      claudeCode: { ...claudeCode, subscription: true },
    });
    expect(await stop(other, target)).toBe(409);
    available.mockReturnValue(false);
    expect(await stop(app, target)).toBe(409);
    expect(signal.aborted).toBe(false);
    available.mockReturnValue(true);
    expect(await stop(app, target)).toBe(204);
    launch.resolve();
    expect((await pending).status).toBe(409);
  });

  it("clears failed initialization and issues a new ID on a retry", async () => {
    const { turns, post, launch, pauseCommit } = fixture("noHttp");
    launch.resolve();
    const ids = new Set<string>();
    for (let attempt = 0; attempt < 2; attempt++) {
      const { terminal, release } = pauseCommit();
      const pending = post();
      await terminal.promise;
      const active = (await turns())?.[0];
      assert(active);
      ids.add(active.turn);
      release.resolve();
      expect((await pending).status).toBe(409);
      expect(await turns()).toEqual([]);
    }
    expect(ids.size).toBe(2);
  });

  it("keeps snapshots independent across root, space, sandbox and repeated receipts", () => {
    const view = { spaceId: "space", sandboxId: "default" };
    const cancel = vi.fn();
    const activity = startChatActivity(
      "root",
      view,
      { thread, turn: newTurnId() },
      new AbortController().signal,
      "claude-code",
      cancel,
    );
    try {
      const receipt = { operationId: "op", version: 1, paths: ["Draft.md"] };
      const captured = chatTurns("root", view, true);
      activity.working();
      for (const callId of ["one", "two"]) activity.tool({ kind: "staged", receipt, callId });
      expect(captured).toEqual([initial]);
      expect(chatTurns("other", view, true)).toEqual([]);
      expect(chatTurns("root", { ...view, spaceId: "other" }, true)).toEqual([]);
      expect(chatTurns("root", { ...view, sandboxId: "other" }, true)).toEqual([]);
      const target = { thread, turn: captured[0].turn };
      expect(stopAcpActivity("other", view, target, () => true)).toBe(false);
      expect(stopAcpActivity("root", { ...view, spaceId: "other" }, target, () => true)).toBe(false);
      expect(stopAcpActivity("root", { ...view, sandboxId: "other" }, target, () => true)).toBe(false);
      expect(cancel).not.toHaveBeenCalled();
      expect(chatTurns("root", view, true)).toEqual([{ ...initial, phase: "working", staged: 1 }]);
    } finally {
      activity.finish();
    }
  });
});
