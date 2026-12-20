import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, assert, describe, expect, it, onTestFinished, vi } from "vitest";
import type { SpaceChangesResponse } from "../../src/protocol/api.ts";
import { chatStore } from "../../src/server/chatStore.ts";
import { registeredSpaceId } from "../../src/server/chats.ts";
import type { ClaudeCodeHost } from "../../src/server/routes/shared.ts";
import { createSpaceApiRoutes, type SpaceApp } from "../../src/server/routes.ts";
import { claudeTurns, startClaudeActivity } from "../../src/server/workArea/claudeProgress.ts";
import { runClaudeTurn } from "../../src/server/workArea/claudeTurn.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";

const chat = "a".repeat(32);
const initial = { chat, turn: expect.any(String), phase: "starting", listed: 0, read: 0, staged: 0 };
const local = { ownMachine: true, editorSandbox: true, changes: { version: () => "stable" } };

async function changes(app: SpaceApp): Promise<SpaceChangesResponse> {
  const response = await app.request("/api/space/changes");
  expect(response.status).toBe(200);
  return response.json();
}

function fixture(mode: string) {
  isolateConfig();
  const root = tempSpace();
  const cwd = tempDir();
  const launch = Promise.withResolvers<void>();
  const controller = new AbortController();
  const available = vi.fn(() => true);
  const claudeCode: ClaudeCodeHost = {
    available,
    run(root, host, input, signal) {
      return runClaudeTurn(
        root,
        host,
        async () => {
          await launch.promise;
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
      );
    },
  };
  const app = createSpaceApiRoutes(root, undefined, { ...local, claudeCode });
  const post = () =>
    app.request("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent: "claude-code", chat, scope: "", message: "Private prompt", mode: "suggesting" }),
      signal: controller.signal,
    });
  const turns = async () => (await changes(app)).turns;
  const append = chatStore().append.bind(chatStore());
  const writes = vi.spyOn(chatStore(), "append");
  function pauseCommit() {
    const terminal = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    writes.mockImplementation(async (spaceId, chat, events) => {
      if (events.some((e) => e.type === "answered" || e.type === "failed")) {
        terminal.resolve();
        await release.promise;
      }
      return append(spaceId, chat, events);
    });
    onTestFinished(() => release.resolve());
    return { terminal, release };
  }
  onTestFinished(() => {
    controller.abort();
    launch.resolve();
  });
  return { root, cwd, turns, available, claudeCode, post, launch, controller, pauseCommit };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("local Claude activity in space changes", () => {
  it("counts only host successes and hides replay, thought, tool names, arguments and session details", async () => {
    const { root, cwd, turns, available, claudeCode, post, launch, pauseCommit } = fixture("progress");
    const { terminal, release } = pauseCommit();
    const spaceId = registeredSpaceId(root);
    await chatStore().append(spaceId, chat, [
      { type: "created", scope: "", at: 1, agent: "claude-code", sandboxId: "default" },
      { type: "asked", text: "Earlier prompt", at: 2 },
      { type: "agentSession", sessionId: "agent-session", at: 3 },
    ]);
    expect(await turns()).toEqual([]);
    const pending = post();
    await vi.waitFor(async () => expect(await turns()).toEqual([initial]));
    const first = (await turns())?.[0];
    assert(first);
    expect(first.turn).toMatch(/^[\da-f-]{36}$/);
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
    expect(await turns()).toEqual([{ ...working, phase: "replying" }]);
    release.resolve();
    expect(await (await pending).json()).toEqual({ reply: "Private prompt" });
    expect(await turns()).toEqual([]);
  });

  it("stays stopping during cancellation until the failure reaches the chat log", async () => {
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
    const activity = startClaudeActivity("root", view, chat, new AbortController().signal);
    try {
      const receipt = { operationId: "op", version: 1, paths: ["Draft.md"] };
      const captured = claudeTurns("root", view);
      activity.working();
      for (const callId of ["one", "two"]) activity.tool({ kind: "staged", receipt, callId });
      expect(captured).toEqual([initial]);
      expect(claudeTurns("other", view)).toEqual([]);
      expect(claudeTurns("root", { ...view, spaceId: "other" })).toEqual([]);
      expect(claudeTurns("root", { ...view, sandboxId: "other" })).toEqual([]);
      expect(claudeTurns("root", view)).toEqual([{ ...initial, phase: "working", staged: 1 }]);
    } finally {
      activity.finish();
    }
  });
});
