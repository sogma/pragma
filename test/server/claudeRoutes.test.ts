import { once } from "node:events";
import { join } from "node:path";
import { afterEach, assert, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import * as providers from "../../src/protocol/modelProvider.ts";
import * as assistant from "../../src/server/chatHandler.ts";
import { chatStore } from "../../src/server/chatStore.ts";
import * as chats from "../../src/server/chats.ts";
import { createProductionServer } from "../../src/server/productionServer.ts";
import type { ClaudeCodeHost } from "../../src/server/routes/shared.ts";
import { createSpaceApiRoutes, type SpaceApp, spaceRoutes } from "../../src/server/routes.ts";
import { createServedSpace } from "../../src/server/servedSpace.ts";
import { runAcpTurn } from "../../src/server/workArea/acpTurn.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";

const chat = "a".repeat(32);
const input = { chat, scope: "", message: "First", mode: "viewing" };
const turn = { ...input, agent: "claude-code" };
const local = { ownMachine: true, editorSandbox: true, changes: { version: () => "stable" } };

beforeEach(() => {
  isolateConfig();
});
afterEach(() => {
  vi.restoreAllMocks();
});

function host() {
  return {
    available: vi.fn<ClaudeCodeHost["available"]>().mockReturnValue(true),
    run: vi.fn<ClaudeCodeHost["run"]>().mockResolvedValue({ reply: "Done" }),
  };
}

function post(app: SpaceApp, body: unknown = turn, query = "", headers: Record<string, string> = {}) {
  return app.request(`/api/chat${query}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function get(app: SpaceApp, route = "space/changes") {
  const result = await app.request(`/api/${route}`);
  expect(result.status).toBe(200);
  return result.json();
}

describe("Claude Code editor routes", () => {
  it("requires an opted-in host, local machine and registered sandbox", async () => {
    const claudeCode = host();
    const root = tempSpace();
    for (const app of [
      createSpaceApiRoutes(root, undefined, local),
      createSpaceApiRoutes(root, undefined, { ...local, claudeCode, editorSandbox: false }),
      createSpaceApiRoutes(root, undefined, { ...local, claudeCode, ownMachine: false }),
      createSpaceApiRoutes(tempDir(), undefined, { ...local, claudeCode }),
    ]) {
      expect(await get(app)).not.toHaveProperty("claudeCode");
      expect((await post(app)).status).toBe(403);
    }
    expect(claudeCode.available).not.toHaveBeenCalled();
    expect(claudeCode.run).not.toHaveBeenCalled();
    expect(await chats.listChats(root)).toEqual([]);
  });

  it("checks availability on a fresh mount and after a stale browser saw the capability", async () => {
    const claudeCode = host();
    const root = tempSpace();
    const served = createServedSpace(root);
    const app = spaceRoutes(served, { ...local, claudeCode });
    claudeCode.available.mockImplementation((space) => space === root);
    expect(await get(app())).toMatchObject({ claudeCode: true });
    const other = tempSpace();
    served.switchTo(other);
    expect(await get(app())).not.toHaveProperty("claudeCode");
    expect((await post(app())).status).toBe(403);
    claudeCode.available.mockReturnValue(true);
    expect(await get(app())).toMatchObject({ claudeCode: true });
    claudeCode.available.mockReturnValue(false);
    expect((await post(app())).status).toBe(403);
    expect(claudeCode.run).not.toHaveBeenCalled();
    claudeCode.available.mockReturnValue(true);
    expect(await (await post(app())).json()).toEqual({ reply: "Done" });
    expect(claudeCode.run).toHaveBeenCalledWith(
      other,
      expect.objectContaining({ spaceId: chats.registeredSpaceId(other), sandboxId: "default" }),
      input,
      expect.any(AbortSignal),
    );
  });

  it.each([true, false])(
    "refuses a different billing mode before dispatch (subscription: %s)",
    async (subscription) => {
      const root = tempSpace();
      const claudeCode = { ...host(), ...(subscription && { subscription: true as const }) };
      const app = createSpaceApiRoutes(root, undefined, { ...local, claudeCode });
      const selected = subscription ? "claude-subscription" : "claude-code";
      const other = subscription ? "claude-code" : "claude-subscription";
      const builtin = vi.spyOn(assistant, "runChat");
      expect((await post(app, { ...input, agent: other })).status).toBe(403);
      expect(claudeCode.available).not.toHaveBeenCalled();
      const changes = await get(app);
      expect(changes).toHaveProperty(subscription ? "claudeSubscription" : "claudeCode", true);
      expect(changes).not.toHaveProperty(subscription ? "claudeCode" : "claudeSubscription");
      expect(await chats.listChats(root)).toEqual([]);
      await chatStore().append(chats.registeredSpaceId(root), chat, [
        { type: "created", at: 1, scope: "", agent: other, sandboxId: "default" },
        { type: "asked", at: 2, text: "Earlier" },
      ]);
      expect((await post(app, { ...input, agent: selected })).status).toBe(409);
      expect(claudeCode.run).not.toHaveBeenCalled();
      expect(builtin).not.toHaveBeenCalled();
      expect((await post(app, { ...input, chat: "b".repeat(32), agent: selected })).status).toBe(200);
      expect(claudeCode.run).toHaveBeenCalledOnce();
    },
  );

  it("forwards disconnects on the local listener and withholds the launcher on remote targets", async () => {
    const claudeCode = host();
    const served = createServedSpace(tempSpace());
    const send = async (externalUrl?: URL, signal?: AbortSignal) => {
      const { server } = createProductionServer({
        port: 0,
        served,
        staticRoot: tempDir(),
        externalUrl,
        ownMachine: true,
        editorSandbox: true,
        claudeCode,
      });
      onTestFinished(() => server[Symbol.asyncDispose]());
      await once(server, "listening");
      const address = server.address();
      assert(address && typeof address !== "string");
      const origin = `http://127.0.0.1:${address.port}`;
      return fetch(`${origin}/api/chat`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(turn),
        signal,
      });
    };
    expect((await send(new URL("https://remote.example"))).status).toBe(403);
    expect(claudeCode.available).not.toHaveBeenCalled();
    const started = Promise.withResolvers<AbortSignal>();
    claudeCode.run.mockImplementation(async (_root, _sandbox, _input, signal) => {
      started.resolve(signal);
      await once(signal, "abort");
      return { reply: "" };
    });
    const controller = new AbortController();
    const pending = send(undefined, controller.signal);
    const signal = await started.promise;
    const cancelled = once(signal, "abort");
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await cancelled;
    expect(claudeCode.run).toHaveBeenCalledOnce();
  });

  it("refuses unknown agents, origin mismatches and non-text or authority fields before dispatch", async () => {
    const root = tempSpace();
    const claudeCode = host();
    const app = createSpaceApiRoutes(root, undefined, { ...local, claudeCode });
    const builtin = vi.spyOn(assistant, "runChat");
    for (const extra of [
      { agent: "unknown" },
      { agent: "codex" },
      { agent: null },
      { chat: "wrong" },
      { mode: undefined },
      { mode: "admin" },
      { message: [] },
      { message: "  " },
      { message: "\0" },
      { scope: 42 },
      { scope: "../elsewhere" },
      { scope: "lib:library" },
      { scope: ".hidden" },
      { model: "" },
      { effort: "low" },
      { attached: [] },
      { launch: {} },
      { sessionId: "spoof" },
      { sandboxId: "spoof" },
      { allowed: [""] },
    ])
      expect((await post(app, { ...turn, ...extra })).status, JSON.stringify(extra)).toBe(400);
    for (const query of ["?scope=Other", "?selectedFile=Plan.md", "?folderPath=..", "?sessionId=spoof"])
      expect((await post(app, turn, query)).status).toBe(400);
    expect((await post(app, input, "?agent=claude-code")).status).toBe(400);
    expect((await post(app, turn, "", { "content-type": "text/plain" })).status).toBe(415);
    for (const [header, value] of [
      ["origin", "null"],
      ["origin", "https://invalid.example"],
      ["sec-fetch-site", "same-site"],
      ["sec-fetch-site", "cross-site"],
    ]) {
      expect((await post(app, turn, "", { [header]: value })).status).toBe(403);
    }
    expect(claudeCode.run).not.toHaveBeenCalled();
    expect(builtin).not.toHaveBeenCalled();
    expect(await chats.listChats(root)).toEqual([]);
  });

  it("runs a viewing turn without built-in setup and returns the public agent tag on list and open", async () => {
    const root = tempSpace();
    const cwd = tempDir();
    const claudeCode = host();
    claudeCode.run.mockImplementation((root, sandbox, input, signal) =>
      runAcpTurn(
        root,
        sandbox,
        {
          executable: process.execPath,
          args: [join(import.meta.dirname, "../support/acpStandIn.ts"), "readonly", cwd],
          cwd,
          sessionCwd: cwd,
          env: {},
          timeoutMs: 3500,
        },
        input,
        signal,
        "claude-code",
      ),
    );
    const app = createSpaceApiRoutes(root, undefined, { ...local, claudeCode });
    const models = vi.spyOn(providers, "textCallOf");
    const builtin = vi.spyOn(assistant, "runChat");
    const titles = vi.spyOn(chats, "titleWith");
    const response = await post(app, turn, "", { origin: "http://localhost" });
    expect(await response.json()).toEqual({ reply: "First" });
    expect(models).not.toHaveBeenCalled();
    expect(builtin).not.toHaveBeenCalled();
    expect(titles).not.toHaveBeenCalled();
    const listed = await get(app, "chats");
    const opened = await get(app, `chats/open?id=${chat}`);
    expect(listed.chats).toEqual([opened.chat]);
    expect(opened.chat).toMatchObject({ id: chat, agent: turn.agent });
    expect(JSON.stringify(opened)).not.toMatch(/agent-session|sessionId|sandboxId|Bearer/);
    expect((await post(app, input)).status).toBe(409);
    expect(builtin).not.toHaveBeenCalled();
  });

  it("omits unknown saved agent tags and keeps the built-in route independent", async () => {
    const root = tempSpace();
    const claudeCode = host();
    const app = createSpaceApiRoutes(root, undefined, { ...local, claudeCode });
    const id = "b".repeat(32);
    await chatStore().append(chats.registeredSpaceId(root), id, [
      { type: "created", at: 1, scope: "", agent: "unknown", sandboxId: "default" },
      { type: "asked", at: 2, text: "Hello" },
    ]);
    expect((await get(app, `chats/open?id=${id}`)).chat).not.toHaveProperty("agent");
    const builtin = vi.spyOn(assistant, "runChat").mockResolvedValue({ reply: "Built in" });
    expect(await (await post(app, input, "?folderPath=")).json()).toEqual({ reply: "Built in" });
    expect(builtin).toHaveBeenCalledOnce();
    expect(claudeCode.run).not.toHaveBeenCalled();
    expect(claudeCode.available).not.toHaveBeenCalled();
  });
});
