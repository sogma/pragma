import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, assert, describe, expect, it, onTestFinished, vi } from "vitest";
import * as login from "../../src/cli/agentLogin.ts";
import * as sdk from "../../src/cli/agentSdk.ts";
import { localAgents } from "../../src/cli/agentSettings.ts";
import * as native from "../../src/cli/nativeAgent.ts";
import * as locks from "../../src/config/fileLock.ts";
import { findSpaceId, loadGlobalConfig, rememberSpace, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import {
  type AgentSettings,
  type AgentSetupResult,
  agentModelRef,
  type SetupAgent,
} from "../../src/protocol/agentSetup.ts";
import type { SpaceChangesResponse, ThreadReviewResponse } from "../../src/protocol/api.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { performFlowGenerate, readFlowDocument } from "../../src/server/flowAccess.ts";
import { generationStore } from "../../src/server/generationStore.ts";
import { spaceRoutes } from "../../src/server/routes.ts";
import { createServedSpace } from "../../src/server/servedSpace.ts";
import { forgetSpaceStorage } from "../../src/server/spaceStorage.ts";
import { threadStore } from "../../src/server/threadStore.ts";
import { agentFiles } from "../../src/server/workArea/sandboxStore.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";

const headers = { origin: "http://localhost", "content-type": "application/json", "sec-fetch-site": "same-origin" };
const options = { ownMachine: true, changes: { version: () => "stable" } };
const thread = "a".repeat(32);
const account = "1".repeat(64);
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAE0lEQVQImWP4z8DwnwGM/zMwAAAf7gP9qS/A4gAAAABJRU5ErkJggg==";
const block = { type: "image", mimeType: "image/png", data: png };

function prompts(session: string) {
  return readFileSync(join(session, "prompts"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

function fixture() {
  const config = isolateConfig();
  const home = tempDir();
  const root = tempSpace();
  const space = findSpaceId(loadGlobalConfig(), root);
  assert(space);
  const binary = { fingerprint: "original", build: "1", missing: false, claudeMode: "normal", record: false };
  const launch = vi.fn((agent: SetupAgent, cwd: string) => ({
    executable: process.execPath,
    args: [
      join(import.meta.dirname, "../support/acpStandIn.ts"),
      agent === "claude" ? binary.claudeMode : agent,
      cwd,
      ...(binary.record ? ["--record-prompts"] : []),
    ],
    cwd,
    sessionCwd: cwd,
    env: {},
  }));
  vi.spyOn(native, "nativeAgent").mockImplementation((agent, cwd) =>
    binary.missing
      ? undefined
      : {
          command: { executable: join(home, agent), cwd, env: {} },
          location: join(home, agent),
          fingerprint: binary.fingerprint,
          build: binary.build,
          launch: (session) => launch(agent, session),
        },
  );
  const install = vi.spyOn(sdk, "ensureAgentSdk").mockResolvedValue("file:///example/sdk.mjs");
  const installed = vi.spyOn(sdk, "installedAgentSdk").mockReturnValue("file:///example/sdk.mjs");
  const verify = vi.spyOn(login, "agentAccount").mockResolvedValue(account);
  const verifyAgent = vi.spyOn(login, "verifyAntigravityAgent").mockResolvedValue(undefined);
  const allow = Promise.withResolvers<void>();
  onTestFinished(() => allow.resolve());
  const sign = vi.spyOn(login, "loginAgent").mockImplementation(async (_agent, _command, signal, challenge) => {
    challenge({ url: "https://auth.openai.com/codex/device", code: "TEST-ONLY" });
    await Promise.race([
      allow.promise,
      new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true })),
    ]);
    signal.throwIfAborted();
  });
  const served = createServedSpace(root);
  const routes = spaceRoutes(served, options, localAgents());
  onTestFinished(routes.close);
  const settings = async (): Promise<AgentSettings> => (await routes().request("/api/agents")).json();
  const changes = async (): Promise<SpaceChangesResponse> => (await routes().request("/api/space/changes")).json();
  const post = (body: unknown, overrides: Record<string, string> = {}, query = "") =>
    routes().request(`/api/agents${query}`, {
      method: "POST",
      headers: { ...headers, ...overrides },
      body: JSON.stringify(body),
    });
  const run = async (body: object): Promise<AgentSetupResult> => {
    const res = await post({ space, ...body });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    return res.json();
  };
  const select = async (agent: SetupAgent, enabled: string[]) =>
    run({ action: "select-models", agent, enabled, provider: (await settings()).agents[agent].configured });
  const connect = async (agent: SetupAgent = "claude", token?: string, firstUse?: true) => {
    const current = await settings();
    const approval = token ?? current.agents[agent].approval;
    assert(approval);
    const { id } = await run({ action: "connect", agent, approval, space: current.space, firstUse });
    assert(id);
    const poll = () => run({ action: "poll", id, space: current.space });
    return {
      id,
      poll,
      finish: async (phase = "done") => {
        allow.resolve();
        await vi.waitFor(async () => expect((await poll()).phase).toBe(phase));
      },
    };
  };
  // Connects an agent and loads its models, leaving no launch on record.
  const ready = async (agent: SetupAgent = "claude") => {
    await (await connect(agent)).finish();
    expect((await run({ action: "discover-models", agent })).phase).toBe("done");
    launch.mockClear();
  };
  const chat = (body: object) =>
    routes().request("/api/chat", {
      method: "POST",
      headers,
      body: JSON.stringify({ thread, message: "First", mode: "suggesting", scope: "", ...body }),
    });
  const send = (
    agent: string,
    message = "First",
    agentModel: unknown = agent === "antigravity" ? "gemini-pro" : agent === "codex" ? "gpt-6.3-astra" : "opus",
    agentImages?: unknown,
  ) => chat({ agent, agentModel, agentImages, message });
  return {
    root,
    config,
    space,
    home,
    served,
    routes,
    settings,
    changes,
    post,
    run,
    select,
    connect,
    ready,
    chat,
    send,
    binary,
    install,
    installed,
    sign,
    allow,
    verify,
    verifyAgent,
    launch,
  };
}

afterEach(() => vi.restoreAllMocks());

async function flowFixture(
  model = agentModelRef("claude-subscription", "opus"),
  wired = false,
  agent: SetupAgent = "claude",
) {
  const f = fixture();
  const path = "test.flow.html";
  const position = { x: 0, y: 0 };
  const graph = {
    nodes: [
      { id: "prompt", type: "text", position, config: { text: "Test" } },
      { id: "gen", type: "generateText", position, config: { model } },
    ],
    edges: wired ? [{ id: "choice", source: "prompt", sourcePort: "text", target: "gen", targetPort: "model" }] : [],
  };
  writeFileSync(join(f.root, path), serializeFlowFile({ version: "1.0", graph }));
  await f.ready(agent);
  const post = async (route: string, body: object, signal?: AbortSignal, origin = headers.origin) =>
    f.routes().request(`/api/flow/${route}`, {
      method: "POST",
      headers: { ...headers, origin },
      body: JSON.stringify({ kind: "flow", path, ...body }),
      signal,
    });
  const grant = (key: string, revoke = false) => post(revoke ? "revoke" : "grant", { capabilityKey: key });
  const generate = (fields = {}, signal?: AbortSignal) =>
    post(
      "generate",
      { node: "gen", model, instruction: "Describe {{shot}}", values: { shot: "a cloud" }, ...fields },
      signal,
    );
  const setDefault = (ref: string) =>
    f.routes().request("/api/models/default", {
      method: "POST",
      headers,
      body: JSON.stringify({ space: f.space, model: ref }),
    });
  return { ...f, path, post, grant, generate, setDefault };
}

describe("connected text defaults", () => {
  it("stops an inherited generation if the default changes in the agent queue", async () => {
    const f = await flowFixture("", false, "codex");
    const expectedDefault = agentModelRef("codex", "gpt-6.3-astra");
    expect((await f.setDefault(expectedDefault)).status).toBe(204);
    await f.grant("generateText");
    await f.grant("useCodex");
    const { lock } = agentFiles(f.space, "codex", [f.root]);
    let pending: Promise<Response> | undefined;
    await locks.withFileLock(lock, async () => {
      const waiting = vi.spyOn(locks, "withFileLock");
      pending = f.generate({ expectedDefault });
      await vi.waitFor(() => expect(waiting.mock.calls.some(([path]) => path === lock)).toBe(true));
      expect((await f.setDefault("")).status).toBe(204);
    });
    expect((await pending)?.status).toBe(409);
    expect(f.launch).not.toHaveBeenCalled();
  });

  it.each([
    ["claude", "claude-subscription", "useClaudeCode", "sonnet", "opus"],
    ["codex", "codex", "useCodex", "gpt-6.3-astra", "gpt-6-luna"],
    ["antigravity", "antigravity", "useAntigravity", "gemini-flash", "gemini-pro"],
  ] as const)(
    "checks %s grants and account models before sending an inherited prompt with images",
    async (agent, tag, permission, initial, pick) => {
      const f = await flowFixture("", false, agent);
      f.binary.record = true;
      saveGlobalConfig({ ...loadGlobalConfig(), defaultTextEffort: "high" });
      expect((await f.changes()).flowAgents).toEqual([tag]);
      expect((await f.setDefault(agentModelRef(tag, initial))).status).toBe(204);
      await f.grant("generateText");
      const denied = await f.generate({ model: undefined });
      expect(denied.status).toBe(403);
      expect(await denied.text()).toContain(permission);
      expect(f.launch).not.toHaveBeenCalled();
      await f.grant(permission);
      for (const route of ["generate-objects", "generate-options"]) {
        const blocked = await f.post(route, { instruction: "Example", numOptions: 2 });
        expect(blocked.status).toBe(400);
        expect(await blocked.text()).toContain("only in Generate Text");
      }
      expect((await f.post("generate", { instruction: "Test" }, undefined, "https://other.test")).status).toBe(403);
      expect((await f.generate({ effort: "high" })).status).toBe(400);
      expect((await f.generate({ context: "Note.md" })).status).toBe(400);
      expect(f.launch).not.toHaveBeenCalled();
      const first = await f.generate({
        model: undefined,
        expectedDefault: agentModelRef(tag, initial),
        images: { image_1: { mediaType: "image/png", data: png } },
      });
      expect(first.status).toBe(200);
      expect(await first.json()).toMatchObject({
        model: agentModelRef(tag, initial),
        reply: expect.stringContaining("Describe a cloud"),
      });
      const cwd = f.launch.mock.calls[0][1];
      expect(prompts(cwd)[0].prompt[1]).toEqual(block);
      const ref = agentModelRef(tag, pick);
      expect((await f.setDefault(ref)).status).toBe(204);
      const second = await f.generate();
      expect(await second.json()).toMatchObject({ model: ref });
      expect(prompts(cwd).map(({ loaded }) => loaded)).toEqual([false, false]);
      if (agent === "antigravity") {
        const sessions = f.verifyAgent.mock.calls.map(([command]) => command.cwd);
        expect(new Set(sessions).size).toBe(2);
        for (const session of sessions) expect(existsSync(session)).toBe(false);
        expect(readdirSync(join(cwd, ".gemini", "config", "agents"))).toEqual([]);
      } else expect(readFileSync(join(cwd, "models"), "utf8")).toContain(pick);
      expect(await (await f.routes().request("/api/threads")).json()).toEqual({ threads: [] });
      await f.select(agent, []);
      const unavailable = await f.generate();
      expect(unavailable.ok).toBe(false);
      expect(await unavailable.text()).toContain("unavailable");
      await f.run({ action: "disconnect", agent });
      expect((await f.generate()).status).toBe(400);
      expect((await f.changes()).textDefault).toBe(ref);
      expect(prompts(cwd)).toHaveLength(2);
    },
  );

  it("removes the isolated Antigravity agent and never prompts if discovery fails or the grant changes", async () => {
    const f = await flowFixture(agentModelRef("antigravity", "gemini-pro"), false, "antigravity");
    f.binary.record = true;
    const { cwd } = agentFiles(f.space, "antigravity", [f.root]);
    const agents = join(cwd, ".gemini", "config", "agents");
    await f.grant("generateText");
    await f.grant("useAntigravity");
    f.verifyAgent.mockRejectedValueOnce(new Error("Missing agent"));
    expect((await f.generate()).ok).toBe(false);
    expect(readdirSync(agents)).toEqual([]);
    f.verifyAgent.mockImplementationOnce(async (command, name) => {
      expect(command.cwd).toBe(join(cwd, name));
      expect(readdirSync(command.cwd)).toEqual([]);
      const definition = readFileSync(join(agents, `${name}.md`), "utf8");
      expect(definition).toContain(`name: ${name}\n`);
      expect(definition).toContain("tools: []");
      expect(definition).toContain("mcpServers: []");
      expect(definition).toContain("inheritMcp: false");
      expect(definition).toContain("inheritCustomizations: false");
      expect(definition).toContain("excludeDefaultComponents: true");
      expect(definition).toContain('commandExecutionPolicy: "off"');
      await f.grant("useAntigravity", true);
    });
    expect((await f.generate()).status).toBe(403);
    expect(f.verifyAgent).toHaveBeenCalledTimes(2);
    for (const [command] of f.verifyAgent.mock.calls) expect(existsSync(command.cwd)).toBe(false);
    expect(readdirSync(agents)).toEqual([]);
    expect(existsSync(join(cwd, "prompts"))).toBe(false);
  });

  it("never reuses another provider's grant after a default change and respects a fixed model", async () => {
    const f = await flowFixture("");
    await f.ready("codex");
    expect((await f.changes()).flowAgents).toEqual(["claude-subscription", "codex"]);
    await f.grant("generateText");
    await f.grant("useClaudeCode");
    await f.setDefault(agentModelRef("codex", "gpt-6.3-astra"));
    for (const expectedDefault of ["", "direct/model", agentModelRef("claude-subscription", "opus")]) {
      expect((await f.generate({ expectedDefault })).status).toBe(409);
    }
    const res = await f.generate();
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("useCodex");
    expect(f.launch).not.toHaveBeenCalled();
    const model = agentModelRef("claude-subscription", "opus");
    expect(await (await f.generate({ model })).json()).toMatchObject({ model });
    expect(f.launch.mock.calls.map(([agent]) => agent)).toEqual(["claude"]);
  });
});

describe("Claude Code in Generate Text", () => {
  it("delivers the numbered image inline through the connected account without saving the image in the generation log", async () => {
    const f = await flowFixture();
    f.binary.record = true;
    await f.grant("generateText");
    await f.grant("useClaudeCode");
    const instruction = "Describe @image_2";
    const result = await f.generate({ instruction, images: { image_2: { mediaType: "image/png", data: png } } });
    expect(result.status).toBe(200);
    expect(prompts(f.launch.mock.calls[0][1])).toEqual([
      {
        loaded: false,
        prompt: [
          { type: "text", text: "@image_2" },
          block,
          { type: "text", text: expect.stringContaining(instruction) },
        ],
      },
    ]);
    expect(JSON.stringify(await generationStore().read(f.space, 0))).not.toContain(png);
  });

  it("uses separate tool-free sessions for two models and records only Flow calls", async () => {
    const model = agentModelRef("claude-subscription", "opus");
    const f = await flowFixture(model);
    expect((await f.changes()).flowAgents).toEqual(["claude-subscription"]);
    expect((await f.grant("generateText")).status).toBe(204);
    const denied = await f.generate();
    expect(denied.status).toBe(403);
    expect(await denied.text()).toContain("useClaudeCode");
    expect((await f.grant("useClaudeCode")).status).toBe(204);
    const [first, second] = await Promise.all([
      f.generate(),
      f.generate({ instruction: "/help", model: agentModelRef("claude-subscription", "sonnet") }),
    ]);
    expect(await first.json()).toEqual({ model, reply: expect.stringContaining("Describe a cloud") });
    expect(await second.json()).toEqual({
      model: agentModelRef("claude-subscription", "sonnet"),
      reply: expect.stringContaining("/help"),
    });
    const { cwd } = agentFiles(f.space, "claude", [f.root]);
    const events = readFileSync(join(cwd, "events"), "utf8");
    expect(events.match(/session\/new/g)).toHaveLength(2);
    expect(events.match(/session\/prompt/g)).toHaveLength(2);
    expect(events).not.toContain("session/load");
    expect(readFileSync(join(cwd, "models"), "utf8").trim().split("\n").sort()).toEqual(["opus", "sonnet"]);
    expect(await (await f.routes().request("/api/threads")).json()).toEqual({ threads: [] });
    expect(await generationStore().read(f.space, 0)).toEqual(
      expect.arrayContaining([expect.objectContaining({ flow: f.path, node: "gen", outcome: "answered", model })]),
    );
    expect(f.sign).not.toHaveBeenCalled();
  });

  it("keeps running after an update, and starts nothing before its permission", async () => {
    const f = await flowFixture();
    f.binary.build = "2";
    await f.grant("generateText");
    expect((await f.generate()).status).toBe(403);
    expect(f.launch).not.toHaveBeenCalled();
    await f.grant("useClaudeCode");
    expect((await f.generate()).status).toBe(200);
    expect(f.launch).toHaveBeenCalledTimes(2);
    expect((await f.generate()).status).toBe(200);
    expect(f.launch).toHaveBeenCalledTimes(3);
  });

  it("refuses an undeclared Claude choice even with a generation grant", async () => {
    const f = await flowFixture("test/plain");
    expect((await f.grant("generateText")).status).toBe(204);
    expect((await f.grant("useClaudeCode")).status).toBe(400);
    expect((await f.generate({ model: agentModelRef("claude-subscription", "opus") })).status).toBe(400);
    expect(f.launch).not.toHaveBeenCalled();
  });

  it("enforces the grant on a wired model and rejects untrusted origins and unattended calls", async () => {
    const f = await flowFixture("test/plain", true);
    const body = { model: agentModelRef("claude-subscription", "opus"), instruction: "Example" };
    expect((await f.grant("generateText")).status).toBe(204);
    expect((await f.generate(body)).status).toBe(403);
    expect((await f.grant("useClaudeCode")).status).toBe(204);
    expect((await f.post("generate", body, undefined, "https://example.invalid")).status).toBe(403);
    const doc = await readFlowDocument(f.root, "flow", f.path);
    await expect(performFlowGenerate(f.root, doc, body, new AbortController().signal)).rejects.toThrow("local editor");
    expect(f.launch).not.toHaveBeenCalled();
    expect((await f.generate(body)).status).toBe(200);
    expect((await f.grant("generateText", true)).status).toBe(204);
    expect((await f.generate(body)).status).toBe(403);
    expect(f.launch).toHaveBeenCalledOnce();
  });

  it("never launches on incompatible input, disabled models, or a disconnected subscription", async () => {
    const f = await flowFixture();
    await f.grant("generateText");
    await f.grant("useClaudeCode");
    for (const fields of [
      { effort: "high" },
      { context: "Note.md" },
      { model: agentModelRef("claude-subscription", "") },
      { instruction: "" },
      { images: { image_1: { mediaType: "image/png", data: "AA==" } } },
    ]) {
      expect((await f.generate(fields)).status).toBe(400);
    }
    for (const route of ["generate-objects", "generate-options"]) {
      const res = await f.post(route, {
        model: agentModelRef("claude-subscription", "opus"),
        instruction: "Example",
        numOptions: 2,
      });
      expect(res.status).toBe(400);
      expect(await res.text()).toContain("only in Generate Text");
    }
    const refused = async (id: string) => {
      const res = await f.generate({ model: agentModelRef("claude-subscription", id) });
      expect(res.ok).toBe(false);
      expect(await res.text()).toContain("unavailable");
    };
    // The agent advertises this alias, but it names no model.
    await refused("default");
    await f.select("claude", []);
    await refused("opus");
    await f.run({ action: "disconnect", agent: "claude" });
    expect((await f.changes()).flowAgents).toBeUndefined();
    expect((await f.generate()).status).toBe(400);
    expect(f.launch).not.toHaveBeenCalled();
  });

  it("checks grants again after queuing and honors cancellation before launch", async () => {
    const f = await flowFixture();
    await f.grant("generateText");
    await f.grant("useClaudeCode");
    const { lock } = agentFiles(f.space, "claude", [f.root]);
    const controller = new AbortController();
    let pending: Promise<Response> | undefined;
    await locks.withFileLock(lock, async () => {
      const waiting = vi.spyOn(locks, "withFileLock");
      const queued = () => waiting.mock.calls.filter(([path]) => path === lock).length;
      const stopped = f.generate({}, controller.signal);
      await vi.waitFor(() => expect(queued()).toBe(1));
      controller.abort();
      expect((await stopped).ok).toBe(false);
      pending = f.generate();
      await vi.waitFor(() => expect(queued()).toBe(2));
      await f.grant("useClaudeCode", true);
    });
    expect((await pending)?.status).toBe(403);
    expect(f.launch).not.toHaveBeenCalled();
  });
});

describe("local agent setup", () => {
  it.each([
    ["claude", "claude-subscription", "opus", "sonnet"],
    ["codex", "codex", "gpt-6-luna", "gpt-6.3-astra"],
    ["antigravity", "antigravity", "gemini-pro", "gemini-flash"],
  ] as const)("shares %s models but requires approval in each space", async (agent, tag, model, alternative) => {
    const f = fixture();
    await f.ready(agent);
    await f.select(agent, [model]);
    const otherRoot = tempSpace();
    const other = findSpaceId(loadGlobalConfig(), otherRoot);
    assert(other);
    f.served.switchTo(otherRoot);
    f.verify.mockClear();
    const listed = await f.changes();
    expect(listed).toMatchObject({
      pendingAgents: [tag],
      agentSpace: other,
      agentModels: { [tag]: { enabled: [model] } },
    });
    expect(listed.sandbox).toBeUndefined();
    expect(listed.flowAgents).toBeUndefined();
    const { approval, configured, state } = (await f.settings()).agents[agent];
    assert(configured);
    expect(state).toBe("available");
    const run = (action: string, fields: object = {}) => f.run({ action, agent, space: other, ...fields });
    const setDefault = (choice: string) =>
      f.routes().request("/api/models/default", {
        method: "POST",
        headers,
        body: JSON.stringify({ space: other, model: agentModelRef(tag, choice) }),
      });
    expect((await setDefault(model)).status).toBe(204);
    expect((await setDefault(alternative)).status).toBe(409);
    expect((await f.send(tag, "Wait", model)).status).toBe(403);
    expect((await run("discover-models")).phase).toBe("failed");
    expect((await run("select-models", { provider: configured, enabled: [alternative] })).phase).toBe("done");
    expect(f.verify).not.toHaveBeenCalled();
    expect(f.launch).not.toHaveBeenCalled();
    await (await f.connect(agent, approval, true)).finish();
    expect((await f.changes()).pendingAgents).toBeUndefined();
    expect((await f.send(tag, "Blocked", model)).status).toBe(409);
    expect((await f.send(tag, "Allowed", alternative)).status).toBe(200);
    expect((await run("disconnect")).phase).toBe("done");
    expect((await f.changes()).pendingAgents).toEqual([tag]);
    f.served.switchTo(f.root);
    expect((await f.changes()).agentModels?.[tag]?.enabled).toEqual([alternative]);
    expect((await f.send(tag, "Allowed", alternative)).status).toBe(200);
    expect((await f.run({ action: "remove", agent, provider: configured })).phase).toBe("done");
    expect((await f.changes()).agentModels).toBeUndefined();
    expect((await f.send(tag, "Blocked", alternative)).status).toBe(403);
    f.served.switchTo(otherRoot);
    expect((await f.settings()).agents[agent].configured).toBeUndefined();
  });

  it("signs in to Google once and refuses to replace that login through a first-use prompt", async () => {
    const f = fixture();
    f.verify.mockResolvedValueOnce(undefined);
    await f.ready("antigravity");
    await f.select("antigravity", ["gemini-pro"]);
    const original = (await f.settings()).agents.antigravity.configured;
    f.served.switchTo(tempSpace());
    f.verify.mockResolvedValueOnce("2".repeat(64));
    await (await f.connect("antigravity", undefined, true)).finish("failed");
    expect(await f.settings()).toMatchObject({
      sandbox: false,
      agents: { antigravity: { configured: original, state: "available", modelList: { enabled: ["gemini-pro"] } } },
    });
    await (await f.connect("antigravity", undefined, true)).finish();
    expect(f.launch).not.toHaveBeenCalled();
    expect(f.sign).toHaveBeenCalledOnce();
    expect(new Set(f.verify.mock.calls.map(([, command]) => command.cwd))).toEqual(
      new Set([f.sign.mock.calls[0][1].cwd]),
    );
    expect((await f.send("antigravity")).status).toBe(200);
  });

  it("requires new approval after re-adding the same account and rejects stale global actions", async () => {
    const f = fixture();
    await f.ready();
    const provider = (await f.settings()).agents.claude.configured;
    const other = tempSpace();
    f.served.switchTo(other);
    await (await f.connect("claude", undefined, true)).finish();
    expect((await f.changes()).claudeSubscription).toBe(true);
    f.served.switchTo(f.root);
    const remove = { agent: "claude", action: "remove", provider };
    expect((await f.run(remove)).phase).toBe("done");
    await f.ready();
    expect((await f.run(remove)).phase).toBe("failed");
    expect((await f.run({ ...remove, action: "select-models", enabled: [] })).phase).toBe("failed");
    f.served.switchTo(other);
    expect((await f.changes()).pendingAgents).toEqual(["claude-subscription"]);
    expect((await f.send("claude-subscription")).status).toBe(403);
    expect(f.launch).not.toHaveBeenCalled();
  });

  it("allows approved Claude sessions to run concurrently in separate spaces", async () => {
    const f = fixture();
    await f.ready();
    const other = tempSpace();
    f.served.switchTo(other);
    await (await f.connect("claude", undefined, true)).finish();
    f.served.switchTo(f.root);
    const second = spaceRoutes(createServedSpace(other), options, localAgents());
    onTestFinished(second.close);
    const gate = Promise.withResolvers<string>();
    f.verify.mockClear().mockReturnValueOnce(gate.promise);
    const pending = f.send("claude-subscription");
    try {
      await vi.waitFor(() => expect(f.verify).toHaveBeenCalledOnce());
      const response = await second().request("/api/chat", {
        method: "POST",
        headers,
        body: JSON.stringify({
          thread,
          message: "Second",
          mode: "suggesting",
          scope: "",
          agent: "claude-subscription",
          agentModel: "opus",
        }),
      });
      expect(response.status).toBe(200);
    } finally {
      gate.resolve(account);
    }
    expect((await pending).status).toBe(200);
    expect(f.launch.mock.calls[0][1]).not.toBe(f.launch.mock.calls[1][1]);
  });

  it("lets the composer retry if saving an image failed before sending the prompt", async () => {
    const f = fixture();
    await f.ready();
    const store = threadStore();
    vi.spyOn(store, "addFile").mockRejectedValueOnce(new Error("ENOSPC /private/path"));
    const send = () => f.send("claude-subscription", "Describe", undefined, [{ name: "still.png", data: png }]);
    const failed = await send();
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ imageRejected: true, message: expect.stringMatching(/storage/) });
    expect((await store.read(f.space, thread))?.map(({ type }) => type)).toEqual(["created"]);
    expect((await send()).status).toBe(200);
    expect((await store.read(f.space, thread))?.filter(({ type }) => type === "asked")).toHaveLength(1);
  });

  it.each([
    ["claude", "claude-subscription"],
    ["codex", "codex"],
  ] as const)(
    "keeps image copies in the %s thread and sends them inline only on the attached turn",
    async (agent, tag) => {
      const f = fixture();
      f.binary.record = true;
      await f.ready(agent);
      const photo = { name: "frame.png", data: png };
      const regions = [{ label: "Car", box: [0.1, 0.2, 0.3, 0.4] }];
      const attached = [{ file: "frame.png", regions }, { file: "frame 2.png" }];
      const text = "Compare @car to @image_2";
      const first = await f.send(tag, text, undefined, [{ ...photo, regions }, photo]);
      expect(first.status).toBe(200);
      expect(await first.json()).toEqual({ reply: text, attached });
      const open = await (await f.routes().request(`/api/threads/open?id=${thread}`)).json();
      expect(open.entries[0]).toMatchObject({ kind: "asked", text, attached });
      expect(JSON.stringify(await threadStore().read(f.space, thread))).not.toContain(png);
      for (const { file } of attached) {
        const kept = await f.routes().request(`/api/threads/images?id=${thread}&name=${encodeURIComponent(file)}`);
        expect(kept.status).toBe(200);
        expect(Buffer.from(await kept.arrayBuffer()).toString("base64")).toBe(png);
        expect(existsSync(join(f.root, file))).toBe(false);
      }
      expect((await f.send(tag, "More")).status).toBe(200);
      expect(prompts(f.launch.mock.calls[0][1])).toEqual([
        {
          loaded: false,
          prompt: [
            { type: "text", text: expect.stringMatching(/^@image_1\n.*@car \[0\.100, 0\.200, 0\.300, 0\.400\]/) },
            block,
            { type: "text", text: "@image_2" },
            block,
            { type: "text", text },
          ],
        },
        { loaded: true, prompt: [{ type: "text", text: "More" }] },
      ]);
    },
  );

  it.each([
    ["claude", "claude-subscription", "opus"],
    ["codex", "codex", "gpt-6-luna"],
    ["antigravity", "antigravity", "gemini-pro"],
  ] as const)(
    "discovers %s models without a prompt and enforces the selection across turns",
    async (agent, tag, pick) => {
      const f = fixture();
      const discover = () => f.run({ action: "discover-models", agent });
      const select = (enabled: string[]) => f.select(agent, enabled);
      expect((await discover()).phase).toBe("failed");
      await (await f.connect(agent)).finish();
      if (agent === "antigravity") {
        expect((await f.settings()).agents.antigravity.modelList?.models).toHaveLength(2);
        expect(f.launch).toHaveBeenCalledOnce();
        f.launch.mockClear();
      } else {
        expect((await select([pick])).phase).toBe("failed");
        expect(f.launch).not.toHaveBeenCalled();
      }
      const { modelList } = await discover();
      assert(modelList);
      expect(modelList.models.some(({ id }) => id === pick)).toBe(true);
      expect(modelList.models.some(({ id }) => id === "default")).toBe(false);
      expect(modelList.enabled).toBeUndefined();
      const discovery = readFileSync(join(f.launch.mock.calls[0][1], "events"), "utf8");
      expect(discovery).toContain(agent === "antigravity" ? "session/new" : "session/options");
      expect(discovery).not.toContain("session/prompt");
      expect(await threadStore().read(f.space, thread)).toBeUndefined();
      expect((await select(["unlisted"])).phase).toBe("failed");
      expect((await select([pick, pick])).phase).toBe("failed");
      expect((await select([])).modelList?.enabled).toEqual([]);
      const disabled = await f.send(tag, "Blocked", pick);
      expect(disabled.status).toBe(409);
      expect(await disabled.json()).toMatchObject({ modelUnavailable: true });
      expect((await f.send(tag, "Blocked", "unlisted")).status).toBe(409);
      for (const invalid of ["", 1, "\0", {}, " ", "x".repeat(257)])
        expect((await f.send(tag, "Blocked", invalid)).status).toBe(400);
      expect(f.launch).toHaveBeenCalledOnce();
      expect(await threadStore().read(f.space, thread)).toBeUndefined();
      expect((await select([pick])).modelList?.enabled).toEqual([pick]);
      expect((await discover()).modelList?.enabled).toEqual([pick]);
      const list = { ...modelList, enabled: [pick] };
      expect((await f.settings()).agents[agent].modelList).toEqual(list);
      expect((await f.changes()).agentModels).toEqual({ [tag]: list });
      expect((await f.send(tag, "First", pick)).status).toBe(200);
      const open = async () => (await f.routes().request(`/api/threads/open?id=${thread}`)).json();
      expect((await open()).thread).toMatchObject({ agent: tag, agentModel: pick });
      expect((await f.changes()).agentModels).toEqual({ [tag]: list });
      f.served.switchTo(tempSpace());
      expect(await f.changes()).toMatchObject({ agentModels: { [tag]: list }, pendingAgents: [tag] });
      f.served.switchTo(f.root);
      expect((await f.changes()).agentModels).toEqual({ [tag]: list });
      const unpicked = await f.chat({ agent: tag });
      expect(unpicked.status).toBe(409);
      expect(await unpicked.json()).toEqual({ message: "Choose a model for this thread.", modelUnavailable: true });
      expect((await f.send(tag, "Second", pick)).status).toBe(200);
      const session = f.launch.mock.calls.at(-1)?.[1];
      assert(session);
      expect(readFileSync(join(session, "models"), "utf8").trim().split("\n")).toEqual([pick, pick]);
      expect((await open()).thread).toMatchObject({ agentModel: pick });
      expect((await f.run({ action: "disconnect", agent })).phase).toBe("done");
      expect(await f.changes()).toMatchObject({ agentModels: { [tag]: list }, pendingAgents: [tag] });
      expect((await f.settings()).agents[agent].modelList).toEqual(list);
    },
  );

  it("drops retired choices when a new thread refreshes the model list", async () => {
    const f = fixture();
    await (await f.connect()).finish();
    await f.run({ action: "discover-models", agent: "claude" });
    await f.select("claude", ["opus"]);
    f.binary.claudeMode = "retired";
    expect((await f.send("claude-subscription")).ok).toBe(false);
    expect((await f.settings()).agents.claude.modelList).toMatchObject({ models: [{ id: "sonnet" }], enabled: [] });
  });

  it.each([
    ["claude", "claude-subscription", "sonnet"],
    ["codex", "codex", "gpt-6-luna"],
  ] as const)("keeps %s connected across an update and reads its models again once", async (agent, tag, pick) => {
    const f = fixture();
    await f.ready(agent);
    await f.select(agent, [pick]);
    f.binary.build = "2";
    expect((await f.settings()).agents[agent]).toMatchObject({ state: "connected" });
    expect((await f.settings()).agents[agent].modelList).toBeUndefined();
    expect(await f.changes()).toMatchObject({ agentModels: { [tag]: { enabled: [pick] } } });
    expect(await f.changes()).not.toHaveProperty("expiredAgents");
    expect((await f.send(tag, "First", pick)).status).toBe(200);
    expect(f.launch).toHaveBeenCalledTimes(2);
    expect((await f.settings()).agents[agent].modelList).toMatchObject({ enabled: [pick] });
    expect((await f.send(tag, "Second", pick)).status).toBe(200);
    expect(f.launch).toHaveBeenCalledTimes(3);
    expect(f.sign).not.toHaveBeenCalled();
  });

  it("refuses a model an update retired before starting a session, and drops it from the list", async () => {
    const f = fixture();
    await f.ready();
    f.binary.build = "2";
    f.binary.claudeMode = "retired";
    const refused = await f.send("claude-subscription");
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ modelUnavailable: true });
    const [[, cwd]] = f.launch.mock.calls;
    expect(f.launch).toHaveBeenCalledOnce();
    expect(readFileSync(join(cwd, "events"), "utf8")).not.toMatch(/session\/(new|prompt)/);
    expect(await threadStore().read(f.space, thread)).toBeUndefined();
    expect((await f.changes()).agentModels?.["claude-subscription"]?.models).toMatchObject([{ id: "sonnet" }]);
    expect((await f.send("claude-subscription", "First", "sonnet")).status).toBe(200);
  });

  it("fetches a newer SDK at the next use without another approval", async () => {
    const f = fixture();
    await f.ready();
    f.install.mockClear();
    f.installed.mockReturnValue(undefined);
    expect((await f.settings()).agents.claude.state).toBe("connected");
    expect(f.install).not.toHaveBeenCalled();
    f.install.mockRejectedValueOnce(new TypeError("fetch failed"));
    const offline = await f.send("claude-subscription");
    expect(offline.status).toBe(500);
    expect(await offline.text()).toContain("Could not download the Claude Agent SDK");
    expect(f.launch).not.toHaveBeenCalled();
    expect((await f.send("claude-subscription")).status).toBe(200);
    expect(f.install).toHaveBeenCalledTimes(2);
    expect((await f.settings()).agents.claude.state).toBe("connected");
  });

  it("tells an expired connection from one never made or ended by the user", async () => {
    const f = fixture();
    const expired = async () => (await f.changes()).expiredAgents;
    expect(await expired()).toBeUndefined();
    await f.ready();
    expect(await expired()).toBeUndefined();
    f.binary.fingerprint = "another place";
    expect((await f.send("claude-subscription")).status).toBe(403);
    expect(await expired()).toEqual(["claude-subscription"]);
    await f.ready();
    expect(await expired()).toBeUndefined();
    f.verify.mockResolvedValue("2".repeat(64));
    expect((await f.send("claude-subscription")).status).toBe(403);
    expect(await expired()).toEqual(["claude-subscription"]);
    await f.settings();
    expect((await f.run({ action: "disconnect", agent: "claude" })).phase).toBe("done");
    expect(await expired()).toBeUndefined();
  });

  it("keeps the enabled choices across a reconnection only for the same login", async () => {
    const f = fixture();
    const discover = () => f.run({ action: "discover-models", agent: "claude" });
    await (await f.connect()).finish();
    await discover();
    await f.select("claude", ["sonnet"]);
    f.binary.fingerprint = "moved";
    expect((await f.send("claude-subscription", "Blocked", "sonnet")).status).toBe(403);
    expect(f.launch).toHaveBeenCalledOnce();
    await (await f.connect()).finish();
    expect((await f.settings()).agents.claude.modelList).toBeUndefined();
    expect((await discover()).modelList?.enabled).toEqual(["sonnet"]);
    f.binary.fingerprint = "moved again";
    f.verify.mockResolvedValue("2".repeat(64));
    await (await f.connect()).finish();
    expect(await discover()).toMatchObject({ phase: "done", modelList: { models: expect.any(Array) } });
    expect((await f.settings()).agents.claude.modelList?.enabled).toBeUndefined();
  });

  it("keeps catalog discovery bound to the approved account and command", async () => {
    const f = fixture();
    await (await f.connect()).finish();
    f.verify.mockResolvedValue("2".repeat(64));
    expect((await f.run({ action: "discover-models", agent: "claude" })).phase).toBe("failed");
    expect((await f.settings()).agents.claude.state).toBe("expired");
    await (await f.connect()).finish();
    f.binary.fingerprint = "changed";
    expect((await f.run({ action: "discover-models", agent: "claude" })).phase).toBe("failed");
    expect(f.launch).not.toHaveBeenCalled();
  });

  it("reports the connection only for agents selected at startup", async () => {
    isolateConfig();
    const root = tempSpace();
    const host = { available: vi.fn(), run: vi.fn() };
    const status = async (flags: Parameters<typeof localAgents>[0]) => {
      const setup = localAgents(flags)(root, vi.fn());
      assert(setup);
      onTestFinished(setup.close);
      return (await setup.settings()).agents;
    };
    const api = await status({ claudeCode: host });
    expect(api.claude).toMatchObject({ state: "managed", connection: "api" });
    expect(api.codex).not.toHaveProperty("connection");
    const both = await status({ claudeCode: { ...host, subscription: true }, codex: host });
    expect(both.claude.connection).toBe("subscription");
    expect(both.codex.connection).toBe("subscription");
    expect(both.antigravity).toMatchObject({ state: "managed" });
    expect(both.antigravity).not.toHaveProperty("connection");
    expect(host.run).not.toHaveBeenCalled();
  });

  it("never launches or prepares an agent on discovery or with another approval", async () => {
    const f = fixture();
    const { agents } = await f.settings();
    expect(agents.claude).toMatchObject({ state: "available", executable: join(f.home, "claude") });
    expect(await f.changes()).toEqual({
      space: "stable",
      agentSetup: true,
      textDefault: null,
      textDefaultEffort: null,
    });
    await (await f.connect("claude", agents.codex.approval)).finish("failed");
    f.binary.fingerprint = "replacement";
    await (await f.connect("claude", agents.claude.approval)).finish("failed");
    expect(f.install).not.toHaveBeenCalled();
    expect(f.verify).not.toHaveBeenCalled();
    expect(f.launch).not.toHaveBeenCalled();
    expect((await f.settings()).agents.claude.approval).not.toBe(agents.claude.approval);
  });

  it("never prepares an agent when host storage is in a space", async () => {
    const f = fixture();
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), f.config));
    expect((await f.settings()).agents.claude.state).toBe("missing");
    await (await f.connect("claude", randomUUID())).finish("failed");
    expect(f.install).not.toHaveBeenCalled();
    expect(f.sign).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === "win32")(
    "leaves an ordinary editor usable when the root cannot host an isolated agent",
    async () => {
      const f = fixture();
      const alias = join(f.home, "alias");
      symlinkSync(f.root, alias);
      saveGlobalConfig(rememberSpace(loadGlobalConfig(), alias));
      f.served.switchTo(alias);
      expect(await f.changes()).toEqual({
        space: "stable",
        textDefault: null,
        textDefaultEffort: null,
      });
      expect((await f.routes().request("/api/agents")).status).toBe(404);
    },
  );

  it("leaves the space unchanged if Google sign-in succeeds but ACP cannot start", async () => {
    const f = fixture();
    f.launch.mockImplementationOnce(() => {
      throw new Error("Unusable CLI");
    });
    await (await f.connect("antigravity")).finish("failed");
    const settings = await f.settings();
    expect(settings.sandbox).toBe(false);
    expect(settings.agents.antigravity.state).toBe("available");
    expect(await f.changes()).not.toHaveProperty("antigravity");
  });

  it("signs out only the approved Antigravity account and never on an ordinary disconnect", async () => {
    const f = fixture();
    const signOut = vi.spyOn(login, "signOutAntigravity").mockResolvedValue();
    const request = { action: "sign-out", agent: "antigravity", provider: randomUUID() };
    expect((await f.post({ ...request, space: f.space, agent: "claude" })).status).toBe(400);
    expect((await f.run(request)).phase).toBe("failed");
    await (await f.connect("antigravity")).finish();
    const registration = (await f.settings()).agents.antigravity.configured;
    assert(registration);
    const action = { ...request, provider: registration };
    f.verify.mockResolvedValueOnce("2".repeat(64));
    expect((await f.run(action)).phase).toBe("failed");
    expect((await f.run({ agent: "antigravity", action: "disconnect" })).phase).toBe("done");
    expect(signOut).not.toHaveBeenCalled();
    await (await f.connect("antigravity")).finish();
    expect((await f.run(action)).phase).toBe("done");
    expect(signOut).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        cwd: agentFiles(f.space, "antigravity", [f.root]).cwd,
      }),
      expect.any(AbortSignal),
    );
    expect((await f.settings()).agents.antigravity.state).toBe("available");
    expect((await f.settings()).agents.antigravity.configured).toBeUndefined();
    expect(await f.changes()).not.toHaveProperty("antigravity");
  });

  it.each([
    ["claude", "claude-subscription", "claudeSubscription"],
    ["codex", "codex", "codex"],
    ["antigravity", "antigravity", "antigravity"],
  ] as const)("uses the existing %s login and binds approval to this space", async (agent, tag, capability) => {
    const f = fixture();
    await (await f.connect(agent)).finish();
    expect(f.verify).toHaveBeenCalledTimes(agent === "antigravity" ? 3 : 1);
    expect(f.install).toHaveBeenCalledTimes(agent === "claude" ? 1 : 0);
    expect(f.launch).toHaveBeenCalledTimes(agent === "antigravity" ? 1 : 0);
    expect(f.sign).not.toHaveBeenCalled();
    expect((await f.settings()).agents[agent].state).toBe("connected");
    expect(await f.changes()).toMatchObject({ sandbox: "default", [capability]: true });
    expect((await f.changes()).flowAgents).toEqual([tag]);
    expect((await f.run({ action: "discover-models", agent })).phase).toBe("done");
    expect((await f.send(tag)).status).toBe(200);
    expect(f.launch.mock.calls[0][1]).not.toContain(f.root);
    expect(f.verify.mock.calls[0][1].cwd).not.toContain(f.root);
    expect(existsSync(join(f.root, "First.md"))).toBe(false);
    const { trust: receipt, provider } = agentFiles(f.space, agent, [f.root]);
    const saved = JSON.parse(readFileSync(provider, "utf8"));
    expect(saved).toMatchObject({ account, build: f.binary.build, catalog: { models: expect.any(Array) } });
    expect(JSON.parse(readFileSync(receipt, "utf8"))).toEqual({
      launch: expect.any(String),
      provider: saved.revision,
      revision: expect.any(String),
    });
    expect((await f.changes()).agentModels?.[tag]?.models).toHaveLength(2);
    f.served.switchTo(tempSpace());
    expect(await f.changes()).not.toHaveProperty("sandbox");
    expect((await f.settings()).agents[agent].state).toBe("available");
    expect((await f.post({ space: f.space, action: "disconnect", agent })).status).toBe(409);
    f.served.switchTo(f.root);
    expect(await f.changes()).toMatchObject({ [capability]: true });
    expect((await f.send(tag, "Second")).status).toBe(200);
    expect(f.install).toHaveBeenCalledTimes(agent === "claude" ? 1 : 0);
    expect((await f.run({ action: "disconnect", agent })).phase).toBe("done");
    expect(await f.changes()).not.toHaveProperty(capability);
    expect(await f.changes()).toMatchObject({ sandbox: "default" });
    expect(JSON.parse(readFileSync(receipt, "utf8"))).toEqual({ revision: expect.any(String) });
    if (agent === "claude") {
      const review: ThreadReviewResponse = await (await f.routes().request(`/api/threads/review?id=${thread}`)).json();
      expect(review.changes).toHaveLength(2);
      const { setId, version } = review;
      const decision = await f.routes().request("/api/threads/review", {
        method: "POST",
        headers,
        body: JSON.stringify({ id: thread, setId, version, action: "keep", outside: [] }),
      });
      expect(decision.status).toBe(204);
      expect(readFileSync(join(f.root, "First.md"), "utf8")).toBe("draft");
    }
    f.served.switchTo(tempSpace());
    await forgetSpaceStorage(f.space);
    expect(existsSync(receipt)).toBe(false);
  });

  it("signs in only when logged out and drops a changed launch while waiting for the browser", async () => {
    const f = fixture();
    f.verify.mockResolvedValueOnce(undefined);
    const attempt = await f.connect("codex");
    await vi.waitFor(async () => expect((await attempt.poll()).challenge?.code).toBe("TEST-ONLY"));
    const status = await f.settings();
    expect(status.agents.codex.state).toBe("busy");
    expect(JSON.stringify(status)).not.toMatch(/TEST-ONLY|https:/);
    await expect(forgetSpaceStorage(f.space)).rejects.toMatchObject({ code: "busy" });
    expect((await f.post({ space: f.space, action: "poll", id: randomUUID() })).status).toBe(409);
    expect((await f.post({ space: f.space, action: "connect", agent: "codex", approval: randomUUID() })).status).toBe(
      409,
    );
    f.binary.fingerprint = "changed";
    await attempt.finish("failed");
    expect(f.verify).toHaveBeenCalledOnce();
    expect((await f.settings()).sandbox).toBe(false);
    f.verify.mockResolvedValueOnce(undefined);
    await (await f.connect("codex")).finish();
    expect(f.sign).toHaveBeenCalledTimes(2);
    expect(f.verify).toHaveBeenCalledTimes(3);
  });

  it("cancels sign-in on demand and on a space switch", async () => {
    const f = fixture();
    f.verify.mockResolvedValue(undefined);
    const { id } = await f.connect();
    await vi.waitFor(() => expect(f.sign).toHaveBeenCalledOnce());
    expect((await f.run({ action: "cancel", id })).phase).toBe("failed");
    expect((await f.settings()).sandbox).toBe(false);
    const next = await f.connect();
    await vi.waitFor(() => expect(f.sign).toHaveBeenCalledTimes(2));
    f.served.switchTo(tempSpace());
    f.allow.resolve();
    await vi.waitFor(() => expect(f.sign.mock.calls[1][2].aborted).toBe(true));
    f.served.switchTo(f.root);
    expect(await f.changes()).not.toHaveProperty("sandbox");
    expect((await f.post({ space: f.space, action: "poll", id: next.id })).status).toBe(409);
  });

  it("keeps provider errors private and refuses to replace an unverified account", async () => {
    const f = fixture();
    f.verify.mockRejectedValueOnce(new Error("PRIVATE-ACCOUNT"));
    const attempt = await f.connect();
    await attempt.finish("failed");
    expect(JSON.stringify(await attempt.poll())).not.toContain("PRIVATE-ACCOUNT");
    expect(f.sign).not.toHaveBeenCalled();
    expect(f.launch).not.toHaveBeenCalled();
  });

  it("blocks a replacement before probing it and allows revocation when uninstalled", async () => {
    const f = fixture();
    await f.ready();
    f.verify.mockClear();
    f.binary.fingerprint = "changed";
    expect((await f.send("claude-subscription")).status).toBe(403);
    expect(f.verify).not.toHaveBeenCalled();
    expect(f.launch).not.toHaveBeenCalled();
    expect((await f.settings()).agents.claude.state).toBe("expired");
    f.binary.missing = true;
    expect((await f.settings()).agents.claude.approval).toBeUndefined();
    expect(await f.run({ action: "disconnect", agent: "claude" })).toEqual({ phase: "done" });
    expect((await f.settings()).agents.claude.state).toBe("missing");
  });

  it("rejects a second host's stale approval and honors a revocation across windows", async () => {
    const f = fixture();
    const other = localAgents()(f.root, vi.fn());
    assert(other);
    onTestFinished(other.close);
    const token = (await other.settings()).agents.claude.approval;
    assert(token);
    await (await f.connect()).finish();
    const run = await other.run({ action: "connect", space: f.space, agent: "claude", approval: token });
    const id = run.id;
    assert(id);
    await vi.waitFor(async () =>
      expect((await other.run({ action: "poll", space: f.space, id })).phase).toBe("failed"),
    );
    expect(f.verify).toHaveBeenCalledOnce();
    await other.settings();
    await other.run({ action: "disconnect", space: f.space, agent: "claude" });
    expect(await f.changes()).not.toHaveProperty("claudeSubscription");
    expect(f.launch).not.toHaveBeenCalled();
  });

  it.each([false, true])("rechecks approval from another window with an existing sandbox = %s", async (sandbox) => {
    const f = fixture();
    if (sandbox) await f.ready("codex");
    const other = spaceRoutes(createServedSpace(f.root), options, localAgents());
    onTestFinished(other.close);
    const changes = async () => (await other().request("/api/space/changes")).json();
    expect(await changes()).not.toHaveProperty("pendingAgents");
    await f.ready();
    expect((await changes()).pendingAgents).toEqual(["claude-subscription"]);
    const settings = await (await other().request("/api/agents")).json();
    expect(settings.agents.claude.state).toBe("connected");
    expect(await changes()).toMatchObject({ sandbox: "default", claudeSubscription: true });
    expect(f.launch).not.toHaveBeenCalled();
  });

  it("holds the approval lock until the running turn has released it", async () => {
    const f = fixture();
    await f.ready();
    f.verify.mockClear();
    const gate = Promise.withResolvers<string>();
    f.verify.mockReturnValueOnce(gate.promise);
    const pending = f.send("claude-subscription");
    try {
      await vi.waitFor(() => expect(f.verify).toHaveBeenCalledOnce());
      expect((await f.run({ action: "disconnect", agent: "claude" })).phase).toBe("failed");
    } finally {
      gate.resolve(account);
    }
    expect((await pending).status).toBe(200);
  });

  it("withdraws the prompt if the launch changes during the final account check", async () => {
    const f = fixture();
    await f.ready();
    f.verify.mockResolvedValueOnce(account).mockImplementationOnce(async () => {
      f.binary.fingerprint = "replacement";
      return account;
    });
    expect((await f.send("claude-subscription")).status).toBe(409);
    const session = f.launch.mock.calls[0][1];
    expect(readFileSync(join(session, "events"), "utf8")).not.toContain("session/prompt");
    expect((await f.settings()).agents.claude.state).toBe("expired");
  });

  it.each([
    ["claude", "claude-subscription", "before the agent starts", 0],
    ["claude", "claude-subscription", "just before the prompt", 1],
    ["codex", "codex", "before the agent starts", 0],
    ["codex", "codex", "just before the prompt", 2],
  ] as const)("keeps %s connected as %s when the account can't be checked %s", async (agent, tag, _when, passed) => {
    const f = fixture();
    await f.ready(agent);
    f.verify.mockClear();
    for (let i = 0; i < passed; i++) f.verify.mockResolvedValueOnce(account);
    f.verify.mockRejectedValueOnce(new Error("PRIVATE-ACCOUNT"));
    const failed = await f.send(tag);
    expect(failed.ok).toBe(false);
    expect(await failed.text()).toMatch(/Could not check your (Claude Code|Codex) account/);
    expect(f.verify).toHaveBeenCalledTimes(passed + 1);
    expect(f.launch).toHaveBeenCalledTimes(passed ? 1 : 0);
    if (passed) expect(readFileSync(join(f.launch.mock.calls[0][1], "events"), "utf8")).not.toContain("session/prompt");
    expect((await f.changes()).agentModels).toHaveProperty(tag);
    expect((await f.settings()).agents[agent].state).toBe("connected");
    expect(
      (await f.chat({ thread: "b".repeat(32), agent: tag, agentModel: agent === "codex" ? "gpt-6.3-astra" : "opus" }))
        .status,
    ).toBe(200);
  });

  it("asks to reconnect once the agent reports it is signed out", async () => {
    const f = fixture();
    await f.ready();
    f.verify.mockResolvedValueOnce(undefined);
    expect((await f.send("claude-subscription")).status).toBe(403);
    expect((await f.changes()).expiredAgents).toEqual(["claude-subscription"]);
    expect((await f.settings()).agents.claude.state).toBe("expired");
  });

  it.each([
    ["claude", "claude-subscription"],
    ["antigravity", "antigravity"],
  ] as const)("prevents another %s account from resuming a private thread even after reconnect", async (agent, tag) => {
    const f = fixture();
    await f.ready(agent);
    expect((await f.send(tag)).status).toBe(200);
    const stored = await threadStore().read(f.space, thread);
    expect(JSON.stringify(stored)).not.toContain(account);
    f.verify.mockResolvedValue("2".repeat(64));
    const refused = await f.send(tag);
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain("Reconnect in Settings → AI Models.");
    expect((await f.settings()).agents[agent].state).toBe("expired");
    await f.ready(agent);
    const image = { name: "private.png", data: png };
    expect((await f.send(tag, "Look", undefined, [image])).status).toBe(409);
    expect(await threadStore().readFile(f.space, thread, image.name)).toBeUndefined();
    expect(await threadStore().read(f.space, thread)).toEqual(stored);
  });

  it("switches history on first connection without rewriting a thread or reusing its ID", async () => {
    const f = fixture();
    await threadStore().append(f.space, thread, [
      { type: "created", scope: "", at: 1 },
      { type: "asked", at: 2, text: "Original" },
    ]);
    const original = await threadStore().read(f.space, thread);
    const list = async () => (await f.routes().request("/api/threads")).json();
    const open = () => f.routes().request(`/api/threads/open?id=${thread}`);
    expect(await list()).toMatchObject({ threads: [{ id: thread }] });
    expect((await open()).status).toBe(200);
    await (await f.connect()).finish();
    expect(await list()).toEqual({ threads: [] });
    expect((await open()).status).toBe(404);
    expect((await f.send("claude-subscription")).status).toBe(409);
    expect(f.launch).not.toHaveBeenCalled();
    expect(await threadStore().read(f.space, thread)).toEqual(original);
  });

  it("accepts only local, same-origin requests with fixed choices and no caller-supplied paths", async () => {
    const f = fixture();
    const request = { space: f.space, action: "connect", agent: "claude" };
    expect((await f.post(request)).status).toBe(400);
    const body = { ...request, approval: (await f.settings()).agents.claude.approval };
    for (const extra of [
      { agent: "other" },
      { command: "claude" },
      { profile: "dir" },
      { prefix: "adapter" },
      { apiKey: "key" },
      { url: "url" },
      { action: "install" },
    ])
      expect((await f.post({ ...body, ...extra })).status).toBe(400);
    expect((await f.post(body, {}, "?command=install")).status).toBe(400);
    expect((await f.post(body, { "content-type": "text/plain" })).status).toBe(415);
    for (const origin of ["", "null", "https://other.example"])
      expect((await f.post(body, { origin })).status).toBe(403);
    expect((await f.post(body, { "sec-fetch-site": "same-site" })).status).toBe(403);
    const remote = spaceRoutes(f.served, { ownMachine: false }, localAgents());
    expect((await remote().request("/api/agents")).status).toBe(404);
    expect(
      (await remote().request("/api/agents", { method: "POST", headers, body: JSON.stringify(body) })).status,
    ).toBe(404);
    expect(f.install).not.toHaveBeenCalled();
    expect(f.sign).not.toHaveBeenCalled();
  });
});
