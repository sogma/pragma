import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, assert, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import * as providers from "../../src/protocol/modelProvider.ts";
import * as assistant from "../../src/server/chatHandler.ts";
import { createProductionServer } from "../../src/server/productionServer.ts";
import type { AcpHost } from "../../src/server/routes/shared.ts";
import { createSpaceApiRoutes, type SpaceApp, spaceRoutes } from "../../src/server/routes.ts";
import { createServedSpace } from "../../src/server/servedSpace.ts";
import { threadStore } from "../../src/server/threadStore.ts";
import * as threads from "../../src/server/threads.ts";
import { runAcpTurn } from "../../src/server/workArea/acpTurn.ts";
import { checkAgentImageBudget } from "../../src/server/workArea/agentImages.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";

const thread = "a".repeat(32);
const input = { thread, scope: "", message: "First", mode: "viewing" };
const local = { ownMachine: true, editorSandbox: true, changes: { version: () => "stable" } };

beforeEach(() => {
  isolateConfig();
});
afterEach(() => {
  vi.restoreAllMocks();
});

function host() {
  return {
    available: vi.fn<AcpHost["available"]>().mockReturnValue(true),
    run: vi.fn<AcpHost["run"]>().mockResolvedValue({ reply: "Done" }),
  };
}

function post(app: SpaceApp, body: unknown, query = "", headers: Record<string, string> = {}) {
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

const agents = [
  { capability: "claudeCode", agent: "claude-code" },
  { capability: "codex", agent: "codex" },
  { capability: "antigravity", agent: "antigravity" },
] as const;

describe.each(agents)("$agent editor routes", ({ capability, agent }) => {
  const turn = { ...input, agent };
  it("requires an opted-in host, local machine and registered sandbox", async () => {
    const launcher = host();
    const root = tempSpace();
    for (const app of [
      createSpaceApiRoutes(root, undefined, local),
      createSpaceApiRoutes(root, undefined, { ...local, [capability]: launcher, editorSandbox: false }),
      createSpaceApiRoutes(root, undefined, { ...local, [capability]: launcher, ownMachine: false }),
      createSpaceApiRoutes(tempDir(), undefined, { ...local, [capability]: launcher }),
    ]) {
      expect(await get(app)).not.toHaveProperty(capability);
      expect((await post(app, turn)).status).toBe(403);
    }
    expect(launcher.available).not.toHaveBeenCalled();
    expect(launcher.run).not.toHaveBeenCalled();
    expect(await threads.listThreads(root, "default")).toEqual([]);
  });

  it("checks availability on a fresh mount and after a stale browser saw the capability", async () => {
    const launcher = host();
    const root = tempSpace();
    const served = createServedSpace(root);
    const app = spaceRoutes(served, { ...local, [capability]: launcher });
    launcher.available.mockImplementation((space) => space === root);
    expect(await get(app())).toMatchObject({ [capability]: true });
    const other = tempSpace();
    served.switchTo(other);
    expect(await get(app())).not.toHaveProperty(capability);
    expect((await post(app(), turn)).status).toBe(403);
    launcher.available.mockReturnValue(true);
    expect(await get(app())).toMatchObject({ [capability]: true });
    launcher.available.mockReturnValue(false);
    expect((await post(app(), turn)).status).toBe(403);
    expect(launcher.run).not.toHaveBeenCalled();
    launcher.available.mockReturnValue(true);
    expect(await (await post(app(), turn)).json()).toEqual({ reply: "Done" });
    expect(launcher.run).toHaveBeenCalledWith(
      other,
      expect.objectContaining({ spaceId: threads.registeredSpaceId(other), sandboxId: "default" }),
      { ...input, pictures: expect.any(Object), stop: expect.any(Function) },
      expect.any(AbortSignal),
    );
  });

  it("forwards disconnects on the local listener and withholds the launcher on remote targets", async () => {
    const launcher = host();
    const served = createServedSpace(tempSpace());
    const send = async (externalUrl?: URL, signal?: AbortSignal) => {
      const { server } = createProductionServer({
        port: 0,
        served,
        staticRoot: tempDir(),
        externalUrl,
        ownMachine: true,
        editorSandbox: true,
        [capability]: launcher,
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
    expect(launcher.available).not.toHaveBeenCalled();
    const started = Promise.withResolvers<AbortSignal>();
    launcher.run.mockImplementation(async (_root, _sandbox, _input, signal) => {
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
    expect(launcher.run).toHaveBeenCalledOnce();
  });

  it("refuses unknown agents, origin mismatches and unexpected or authority fields before dispatch", async () => {
    const root = tempSpace();
    const launcher = host();
    const app = createSpaceApiRoutes(root, undefined, { ...local, [capability]: launcher });
    const builtin = vi.spyOn(assistant, "runChat");
    for (const extra of [
      { agent: "unknown" },
      { agent: `${agent}-account:${"a".repeat(64)}` },
      { account: "spoof" },
      { profile: "/tmp" },
      { agent: null },
      { thread: "wrong" },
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
      { editor: null },
      { editor: { focused: 123 } },
      { editor: { focused: "Draft.md", content: "spoof" } },
      { editor: { allowed: [""] } },
      { editor: { node: "abc\0" } },
      { launch: {} },
      { stop: true },
      { sessionId: "spoof" },
      { sandboxId: "spoof" },
      { allowed: [""] },
    ])
      expect((await post(app, { ...turn, ...extra })).status, JSON.stringify(extra)).toBe(400);
    for (const query of ["?scope=Other", "?selectedFile=Plan.md", "?folderPath=..", "?sessionId=spoof"])
      expect((await post(app, turn, query)).status).toBe(400);
    expect((await post(app, input, `?agent=${agent}`)).status).toBe(400);
    expect((await post(app, turn, "", { "content-type": "text/plain" })).status).toBe(415);
    for (const [header, value] of [
      ["origin", "null"],
      ["origin", "https://invalid.example"],
      ["sec-fetch-site", "same-site"],
      ["sec-fetch-site", "cross-site"],
    ]) {
      expect((await post(app, turn, "", { [header]: value })).status).toBe(403);
    }
    expect(launcher.run).not.toHaveBeenCalled();
    expect(builtin).not.toHaveBeenCalled();
    expect(await threads.listThreads(root, "default")).toEqual([]);
  });

  it("rejects invalid attachments before recording a message or calling an agent", async () => {
    const root = tempSpace();
    const launcher = host();
    const app = createSpaceApiRoutes(root, undefined, { ...local, [capability]: launcher });
    const picture = {
      name: "photo.png",
      data: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAE0lEQVQImWP4z8DwnwGM/zMwAAAf7gP9qS/A4gAAAABJRU5ErkJggg==",
    };
    for (const agentImages of [
      null,
      [],
      [picture, { ...picture, data: "iVBORw0KGgo=" }],
      Array(21).fill(picture),
      [{ ...picture, data: "https://example.org/picture.png" }],
      [{ ...picture, data: "%%%=" }],
      [{ ...picture, name: "../photo.png" }],
      [{ ...picture, name: "NUL.png" }],
      [{ ...picture, name: `${"ø".repeat(128)}.png` }],
      [{ ...picture, name: "photo.svg" }],
      [{ ...picture, name: "photo.jpg" }],
      [{ ...picture, path: "hidden.png" }],
      [{ ...picture, regions: [{ box: [0, 0, 2, 1] }] }],
    ]) {
      const result = await post(app, { ...turn, agentImages });
      expect(result.status).toBe(400);
      expect(await result.json()).toMatchObject({ imageRejected: true });
    }
    const command = await post(app, { ...turn, message: "/help", agentImages: [picture] });
    expect(await command.json()).toMatchObject({ imageRejected: true, message: expect.stringContaining("command") });
    expect((await post(app, { ...input, agentImages: [picture] })).status).toBe(400);
    expect(launcher.run).not.toHaveBeenCalled();
    expect(await threadStore().read(threads.registeredSpaceId(root), thread)).toBeUndefined();
  });

  function withStandIn(...flags: string[]) {
    const root = tempSpace();
    const cwd = tempDir();
    const launcher = host();
    launcher.run.mockImplementation((root, sandbox, input, signal) =>
      runAcpTurn(
        root,
        sandbox,
        {
          executable: process.execPath,
          args: [
            join(import.meta.dirname, "../support/acpStandIn.ts"),
            agent === "claude-code" ? "readonly" : agent,
            cwd,
            ...flags,
          ],
          cwd,
          sessionCwd: cwd,
          env: {},
          timeoutMs: 3500,
          account: agent === "claude-code" ? undefined : { id: "a".repeat(64), matches: async () => true },
          model: agent === "antigravity" ? "gemini-pro" : undefined,
        },
        input,
        signal,
        agent,
      ),
    );
    const app = createSpaceApiRoutes(root, undefined, { ...local, [capability]: launcher });
    return { app, root, cwd };
  }

  it("refreshes editor context on resume without changing the question in the prompt or thread log", async () => {
    const { app, root, cwd } = withStandIn("--record-prompts");
    writeFileSync(join(root, "Draft.md"), "blue sky\nunselected");
    writeFileSync(join(root, "Outline.md"), "gold sun");
    writeFileSync(join(root, "Private.md"), "---\nvisibility: private\n---\nsecret");
    const requests = [
      {
        message: "Describe this.\nKeep it brief.",
        editor: { focused: "Draft.md", beside: "Outline.md", selection: "1:1-1:9" },
      },
      { message: "Now this", editor: { focused: "Outline.md", beside: "Private.md", selection: "1:1-1:9" } },
      { message: "And here?", editor: { focused: "Private.md", beside: "Draft.md", selection: "4:1-4:7" } },
    ];
    for (const request of requests) {
      const response = await post(app, { ...turn, ...request });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ reply: request.message });
    }
    const prompts = readFileSync(join(cwd, "prompts"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(prompts).toEqual(
      requests.map(({ message }, index) => ({
        loaded: index > 0,
        prompt: [
          { type: "text", text: message },
          { type: "text", text: expect.any(String) },
        ],
      })),
    );
    const [first, next, last] = prompts.map(({ prompt }) => prompt[1].text);
    expect(first).toContain("Draft.md");
    expect(first).toContain("Outline.md");
    expect(first).toContain("blue sky");
    expect(first).not.toMatch(/unselected|gold sun/);
    expect(next).toContain("Outline.md");
    expect(next).toContain("gold sun");
    expect(next).not.toMatch(/Draft\.md|blue sky|Private\.md|secret/);
    expect(last).toContain("Draft.md");
    expect(last).not.toMatch(/Outline\.md|Private\.md|secret|blue sky|gold sun/);
    const log = await threadStore().read(threads.registeredSpaceId(root), thread);
    expect(log?.filter((event) => event.type === "asked")).toEqual(
      requests.map(({ message }) => ({
        type: "asked",
        at: expect.any(Number),
        turn: expect.any(String),
        mode: expect.any(String),
        text: message,
      })),
    );
  });

  it("hands back what an unfinished turn had said, beside why it stopped", async () => {
    const launcher = host();
    const app = createSpaceApiRoutes(tempSpace(), undefined, { ...local, [capability]: launcher });
    const message = "The agent stopped responding.";
    launcher.run.mockRejectedValueOnce(new threads.UnfinishedReplyError(message, "Half of it"));
    const partial = await post(app, turn);
    expect(partial.status).toBe(409);
    expect(await partial.json()).toEqual({ message, reply: "Half of it" });
    launcher.run.mockRejectedValueOnce(new threads.UnfinishedReplyError(message, ""));
    const nothing = await post(app, turn);
    expect(nothing.status).toBe(409);
    expect(await nothing.text()).toBe(message);
  });

  it("runs a viewing turn without built-in setup and returns the public agent tag on list and open", async () => {
    const { app } = withStandIn();
    const models = vi.spyOn(providers, "textCallOf");
    const builtin = vi.spyOn(assistant, "runChat");
    const titles = vi.spyOn(threads, "titleWith");
    const response = await post(app, turn, "", { origin: "http://localhost" });
    expect(await response.json()).toEqual({ reply: "First" });
    expect(models).not.toHaveBeenCalled();
    expect(builtin).not.toHaveBeenCalled();
    expect(titles).not.toHaveBeenCalled();
    const listed = await get(app, "threads");
    const opened = await get(app, `threads/open?id=${thread}`);
    expect(listed.threads).toEqual([opened.thread]);
    expect(opened.thread).toMatchObject({ id: thread, agent: turn.agent });
    expect(JSON.stringify(opened)).not.toMatch(/agent-session|sessionId|sandboxId|Bearer|-account:|[a-f0-9]{64}/);
    expect((await post(app, input)).status).toBe(409);
    expect(builtin).not.toHaveBeenCalled();
  });
});

describe("Selecting a thread agent", () => {
  const turn = { ...input, agent: "claude-code" };

  it("offers Antigravity text generation only with a completion host and marks an expired connection", async () => {
    const root = tempSpace();
    const models = { models: [{ id: "tier/model", name: "Example" }] };
    const antigravity = { ...host(), modelList: () => models, expired: () => true };
    const codex = { ...host(), completeText: vi.fn() };
    const app = createSpaceApiRoutes(root, undefined, { ...local, antigravity, codex });
    expect(await get(app)).toMatchObject({
      antigravity: true,
      codex: true,
      flowAgents: ["codex"],
      agentModels: { antigravity: models },
      agentSpace: threads.registeredSpaceId(root),
    });
    const withGeneration = createSpaceApiRoutes(root, undefined, {
      ...local,
      antigravity: { ...antigravity, completeText: vi.fn() },
      codex,
    });
    expect((await get(withGeneration)).flowAgents).toEqual(["codex", "antigravity"]);
    const request = { ...input, agent: "antigravity", agentModel: "tier/model" };
    expect((await post(app, request)).status).toBe(200);
    expect(antigravity.run.mock.calls[0][2]).toMatchObject({ agentModel: "tier/model" });
    antigravity.available.mockReturnValue(false);
    const changes = await get(app);
    expect(changes.expiredAgents).toEqual(["antigravity"]);
    expect(changes).not.toHaveProperty("antigravity");
    expect(changes.agentModels).not.toHaveProperty("antigravity");
    expect((await post(app, request)).status).toBe(403);
    expect(antigravity.run).toHaveBeenCalledOnce();
    expect(codex.run).not.toHaveBeenCalled();
  });

  it("requires a private Antigravity account binding to resume its threads", async () => {
    const root = tempSpace();
    const antigravity = host();
    const codex = host();
    const app = createSpaceApiRoutes(root, undefined, { ...local, antigravity, codex });
    const digest = "a".repeat(64);
    const binding = `antigravity-account:${digest}`;
    const bindings = ["antigravity", binding.slice(0, -1), `codex-account:${digest}`, binding];
    for (const [index, agent] of bindings.entries()) {
      const id = String(index).repeat(32);
      await threadStore().append(threads.registeredSpaceId(root), id, [
        { type: "created", at: 1, scope: "", agent, sandboxId: "default" },
        { type: "asked", at: 2, text: "Earlier", agentModel: "tier/model" },
        { type: "agentSession", at: 3, sessionId: "private-session" },
      ]);
      const opened = await get(app, `threads/open?id=${id}`);
      expect(JSON.stringify(opened)).not.toMatch(/-account:|private-session|[a-f0-9]{64}/);
      const continuation = { ...input, thread: id, agent: "antigravity" };
      if (agent === binding) {
        expect(opened.thread).toMatchObject({ agent: "antigravity", agentModel: "tier/model" });
        expect((await post(app, { ...continuation, agent: "codex" })).status).toBe(409);
        expect((await post(app, continuation)).status).toBe(200);
      } else {
        expect(opened.thread.agent).not.toBe("antigravity");
        expect((await post(app, continuation)).status).toBe(409);
      }
    }
    expect(antigravity.run).toHaveBeenCalledOnce();
    expect(codex.run).not.toHaveBeenCalled();
  });

  it("limits Antigravity to 30 MB of inline images without lowering the other agents' limits", () => {
    const image = { data: "A".repeat(4 * 1024 * 1024) };
    const images = Array(10).fill(image);
    checkAgentImageBudget(images, "antigravity");
    images.push({ data: "AA==" });
    expect(() => checkAgentImageBudget(images, "antigravity")).toThrow("30 MB");
    checkAgentImageBudget(images, "codex");
    checkAgentImageBudget(images, "claude-subscription");
  });

  it("offers both launchers independently without routing to another account or provider", async () => {
    const root = tempSpace();
    const codex = host();
    const claudeCode = { ...host(), subscription: true as const };
    const app = createSpaceApiRoutes(root, undefined, { ...local, claudeCode, codex });
    expect(await get(app)).toMatchObject({ codex: true, claudeSubscription: true, turns: [] });
    expect((await post(app, turn)).status).toBe(403);
    expect((await post(app, { ...input, agent: "codex" })).status).toBe(200);
    expect(codex.run).toHaveBeenCalledOnce();
    expect(claudeCode.run).not.toHaveBeenCalled();
    codex.available.mockReturnValue(false);
    const changes = await get(app);
    expect(changes).not.toHaveProperty("codex");
    expect(changes.claudeSubscription).toBe(true);
    expect((await post(app, { ...input, agent: "codex" })).status).toBe(403);
    expect((await post(app, { ...input, agent: "claude-subscription" })).status).toBe(200);
    expect(codex.run).toHaveBeenCalledOnce();
    expect(claudeCode.run).toHaveBeenCalledOnce();
  });

  it("rejects a different view, provider or malformed binding before entering the Codex host", async () => {
    const root = tempSpace();
    const codex = host();
    const claudeCode = host();
    const app = createSpaceApiRoutes(root, undefined, { ...local, claudeCode, codex });
    const binding = `codex-account:${"a".repeat(64)}`;
    const cases = [
      undefined,
      "claude-code",
      "claude-subscription",
      "codex",
      binding.slice(1),
      binding.slice(0, -1),
      binding,
    ];
    for (const [i, agent] of cases.entries()) {
      const id = String(i).repeat(32);
      const sandboxId = agent === binding ? "other" : "default";
      await threadStore().append(threads.registeredSpaceId(root), id, [
        { type: "created", at: 1, scope: "", agent, sandboxId },
        { type: "asked", at: 2, text: "Earlier" },
      ]);
      if (sandboxId === "other") expect((await app.request(`/api/threads/open?id=${id}`)).status).toBe(404);
      else expect((await get(app, `threads/open?id=${id}`)).thread.agent).not.toBe("codex");
      expect((await post(app, { ...input, thread: id, agent: "codex" })).status).toBe(409);
    }
    expect(codex.run).not.toHaveBeenCalled();
    expect(claudeCode.run).not.toHaveBeenCalled();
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
      expect(await threads.listThreads(root, "default")).toEqual([]);
      await threadStore().append(threads.registeredSpaceId(root), thread, [
        { type: "created", at: 1, scope: "", agent: other, sandboxId: "default" },
        { type: "asked", at: 2, text: "Earlier" },
      ]);
      expect((await post(app, { ...input, agent: selected })).status).toBe(409);
      expect(claudeCode.run).not.toHaveBeenCalled();
      expect(builtin).not.toHaveBeenCalled();
      expect((await post(app, { ...input, thread: "b".repeat(32), agent: selected })).status).toBe(200);
      expect(claudeCode.run).toHaveBeenCalledOnce();
    },
  );

  it("omits unknown saved agent tags and keeps the built-in route independent", async () => {
    const root = tempSpace();
    const claudeCode = host();
    const app = createSpaceApiRoutes(root, undefined, { ...local, claudeCode });
    const id = "b".repeat(32);
    await threadStore().append(threads.registeredSpaceId(root), id, [
      { type: "created", at: 1, scope: "", agent: "unknown", sandboxId: "default" },
      { type: "asked", at: 2, text: "Hello" },
    ]);
    expect((await get(app, `threads/open?id=${id}`)).thread).not.toHaveProperty("agent");
    const builtin = vi.spyOn(assistant, "runChat").mockResolvedValue({ reply: "Built in" });
    expect(await (await post(app, input, "?folderPath=")).json()).toEqual({ reply: "Built in" });
    expect(builtin).toHaveBeenCalledOnce();
    expect(claudeCode.run).not.toHaveBeenCalled();
    expect(claudeCode.available).not.toHaveBeenCalled();
  });
});
