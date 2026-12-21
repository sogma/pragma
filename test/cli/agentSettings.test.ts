import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, assert, describe, expect, it, onTestFinished, vi } from "vitest";
import * as installation from "../../src/cli/agentInstall.ts";
import * as login from "../../src/cli/agentLogin.ts";
import { localAgents } from "../../src/cli/agentSettings.ts";
import * as claude from "../../src/cli/claudeCode.ts";
import * as codex from "../../src/cli/codexHost.ts";
import { createFileCredentialStore } from "../../src/config/credentialStore.ts";
import { credentialStore, setCredentialStore } from "../../src/config/credentials.ts";
import { findSpaceId, loadGlobalConfig, rememberSpace, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import type { AgentSettings, AgentSetupResult, SetupAgent } from "../../src/protocol/agentSetup.ts";
import type { SpaceChangesResponse } from "../../src/protocol/api.ts";
import { chatStore } from "../../src/server/chatStore.ts";
import type { AcpHost } from "../../src/server/routes/shared.ts";
import { spaceRoutes } from "../../src/server/routes.ts";
import { createServedSpace } from "../../src/server/servedSpace.ts";
import { forgetSpaceStorage } from "../../src/server/spaceStorage.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";

const headers = { origin: "http://localhost", "content-type": "application/json", "sec-fetch-site": "same-origin" };
const options = { ownMachine: true, changes: { version: () => "stable" } };
const chat = "a".repeat(32);

function fixture(encrypted = false) {
  const config = isolateConfig();
  const home = tempDir();
  vi.stubEnv("HOME", home);
  const root = tempSpace();
  const space = findSpaceId(loadGlobalConfig(), root);
  assert(space);
  const previous = credentialStore();
  const store = encrypted
    ? createFileCredentialStore({
        root: () => config,
        backing: "encrypted",
        protector: {
          canSave: async () => ({ ok: true }),
          lastCheck: () => undefined,
          seal: async (text) => ({ protection: "fake", tag: "v11", data: Buffer.from(text).toString("base64") }),
          unseal: async (part) => ({ value: Buffer.from(part.data, "base64").toString(), reseal: false }),
        },
      })
    : previous;
  setCredentialStore(store);
  onTestFinished(() => setCredentialStore(previous));
  const prereq = vi.spyOn(installation, "agentPrerequisite").mockReturnValue(undefined);
  vi.spyOn(installation, "agentAdapterInstalled").mockReturnValue(true);
  const install = vi.spyOn(installation, "ensureAgentAdapter").mockResolvedValue();
  const profiles: string[] = [];
  const allow = Promise.withResolvers<void>();
  onTestFinished(() => allow.resolve());
  const file = (agent: SetupAgent, profile: string) =>
    join(profile, agent === "claude" ? ".credentials.json" : "auth.json");
  const sign = vi.spyOn(login, "loginAgent").mockImplementation(async (agent, _prefix, profile, signal, challenge) => {
    profiles.push(profile);
    expect(readdirSync(profile)).toEqual([]);
    challenge({ url: "https://auth.openai.com/codex/device", code: "TEST-ONLY" });
    await Promise.race([
      allow.promise,
      new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true })),
    ]);
    signal.throwIfAborted();
    writeFileSync(file(agent, profile), "example-secret", { mode: 0o600 });
    writeFileSync(join(profile, "settings.json"), "sensitive");
  });
  const launch = vi.fn<AcpHost["run"]>().mockResolvedValue({ reply: "Done." });
  const seen: string[] = [];
  function host(agent: SetupAgent, profile: string): AcpHost {
    profiles.push(profile);
    const name = file(agent, profile);
    seen.push(readFileSync(name, "utf8"));
    return {
      available: () => true,
      async run(...args) {
        writeFileSync(name, "refreshed");
        return launch(...args);
      },
    };
  }
  const verify = vi.spyOn(claude, "createClaudeCodeHost").mockImplementation(async (_root, _prefix, auth) => {
    assert(typeof auth !== "string");
    return { ...host("claude", auth.profile), subscription: true };
  });
  vi.spyOn(codex, "createCodexHost").mockImplementation(async (_root, _prefix, profile) => host("codex", profile));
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
  const connect = async (agent: SetupAgent = "claude") => {
    const { id } = await run({ action: "connect", agent });
    assert(id);
    const poll = () => run({ action: "poll", id });
    return {
      id,
      poll,
      finish: async () => {
        allow.resolve();
        await vi.waitFor(async () => expect(await poll()).toEqual({ phase: "done" }));
      },
    };
  };
  const send = (agent: string) =>
    routes().request("/api/chat", {
      method: "POST",
      headers,
      body: JSON.stringify({ agent, chat, message: "Read Draft", mode: "viewing", scope: "" }),
    });
  return {
    root,
    config,
    space,
    store: credentialStore(space),
    home,
    served,
    routes,
    settings,
    changes,
    post,
    run,
    connect,
    send,
    prereq,
    install,
    sign,
    profiles,
    allow,
    verify,
    seen,
    launch,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.skipIf(process.platform !== "linux" || process.arch !== "x64")("local agent setup", () => {
  it.each(["plain", "encrypted"])(
    "forgets the %s login with its space and blocks removal during sign-in",
    async (backing) => {
      const f = fixture(backing === "encrypted");
      const attempt = await f.connect();
      await vi.waitFor(() => expect(f.sign).toHaveBeenCalledOnce());
      await expect(forgetSpaceStorage(f.space)).rejects.toMatchObject({ code: "busy" });
      await attempt.finish();
      const file = f.store.where({ kind: "agent-sign-ins", id: `${f.space}-claude` });
      expect(existsSync(file)).toBe(true);
      f.served.switchTo(tempSpace());
      await forgetSpaceStorage(f.space);
      expect(existsSync(file)).toBe(false);
    },
  );

  it("never starts setup if the host credential directory is inside a registered space", async () => {
    const f = fixture();
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), f.config));
    expect((await f.settings()).agents.claude.state).toBe("missing");
    const { poll } = await f.connect();
    await vi.waitFor(async () => expect((await poll()).phase).toBe("failed"));
    expect(f.install).not.toHaveBeenCalled();
    expect(f.sign).not.toHaveBeenCalled();
  });

  it("leaves an ordinary editor usable when the root cannot host an isolated agent", async () => {
    const f = fixture();
    const alias = join(f.home, "alias");
    symlinkSync(f.root, alias);
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), alias));
    f.served.switchTo(alias);
    expect(await f.changes()).toEqual({ space: "stable" });
    expect((await f.routes().request("/api/agents")).status).toBe(404);
  });

  it("rejects a stale reconnect after another host has replaced the login", async () => {
    const f = fixture();
    await (await f.connect()).finish();
    f.verify.mockRejectedValueOnce(new Error("expired"));
    expect((await f.send("claude-subscription")).status).toBe(403);
    expect((await f.settings()).agents.claude.state).toBe("expired");
    const slot = { kind: "agent-sign-ins", id: `${f.space}-claude` } as const;
    const saved = await f.store.set(slot, (await f.store.inspect(slot)).observation, {
      endpoint: "https://api.anthropic.com",
      secrets: { login: "a different login" },
    });
    assert(saved.ok);
    const { poll } = await f.connect();
    await vi.waitFor(async () => expect((await poll()).phase).toBe("failed"));
    expect((await f.run({ action: "disconnect", agent: "claude" })).phase).toBe("failed");
    expect((await f.settings()).agents.claude.state).toBe("connected");
    expect(f.sign).toHaveBeenCalledOnce();
  });

  it.each([
    ["claude", "claude-subscription", "claudeSubscription"],
    ["codex", "codex", "codex"],
  ] as const)(
    "activates %s in the running panel, persists just the login and keeps sandbox reviews after disconnect",
    async (agent, tag, capability) => {
      const f = fixture(agent === "claude");
      expect((await f.settings()).agents[agent].state).toBe("available");
      expect(await f.changes()).toEqual({ space: "stable", agentSetup: true });
      expect(f.install).not.toHaveBeenCalled();
      expect(existsSync(join(f.home, ".pragma-agents"))).toBe(false);
      const { id, poll, finish } = await f.connect(agent);
      await vi.waitFor(async () => expect((await poll()).challenge?.code).toBe("TEST-ONLY"));
      const status = await f.settings();
      expect(status.agents[agent].state).toBe("busy");
      expect(JSON.stringify(status)).not.toMatch(/TEST-ONLY|https:|pragma-login/);
      expect((await f.post({ space: f.space, action: "poll", id: randomUUID() })).status).toBe(409);
      expect((await f.post({ space: f.space, action: "connect", agent })).status).toBe(409);
      expect(JSON.stringify(await f.changes())).not.toContain(id);
      await finish();
      expect(f.launch).not.toHaveBeenCalled();
      expect((await f.settings()).agents[agent].state).toBe("connected");
      expect(await f.changes()).toMatchObject({ sandbox: "default", [capability]: true });
      expect((await f.send(tag)).status).toBe(200);
      expect(f.seen).toEqual(["example-secret", "example-secret"]);
      expect(f.profiles.every((p) => !existsSync(p))).toBe(true);
      expect(readdirSync(f.root)).toEqual([]);
      const slot = { kind: "agent-sign-ins", id: `${f.space}-${agent}` } as const;
      const saved = f.store.where(slot);
      expect(statSync(saved).mode & 0o777).toBe(0o600);
      const text = readFileSync(saved, "utf8");
      expect(text).not.toMatch(/sensitive|example-secret/);
      if (agent === "claude") expect(text).not.toContain("refreshed");
      expect(readFileSync(join(f.config, "config.json"), "utf8")).not.toContain("refreshed");
      f.served.switchTo(tempSpace());
      expect(await f.changes()).not.toHaveProperty("sandbox");
      expect((await f.settings()).agents[agent].state).toBe("available");
      expect((await f.post({ space: f.space, action: "disconnect", agent })).status).toBe(409);
      f.served.switchTo(f.root);
      expect(await f.changes()).toMatchObject({ [capability]: true });
      expect((await f.send(tag)).status).toBe(200);
      expect(f.seen.at(-1)).toBe("refreshed");
      expect(f.sign).toHaveBeenCalledOnce();
      expect((await f.run({ action: "disconnect", agent })).phase).toBe("done");
      expect((await f.store.inspect(slot)).state).toBe("cleared");
      expect(await f.changes()).not.toHaveProperty(capability);
      expect((await f.send(tag)).status).toBe(403);
      f.served.switchTo(f.root);
      expect(await f.changes()).toMatchObject({ sandbox: "default", reviews: [] });
    },
  );

  it("cancels sign-in on demand and on a space switch without publishing the login", async () => {
    const f = fixture();
    const { id } = await f.connect();
    await vi.waitFor(() => expect(f.sign).toHaveBeenCalledOnce());
    expect((await f.run({ action: "cancel", id })).phase).toBe("failed");
    expect((await f.settings()).sandbox).toBe(false);
    const next = await f.connect();
    await vi.waitFor(() => expect(f.sign).toHaveBeenCalledTimes(2));
    f.served.switchTo(tempSpace());
    f.allow.resolve();
    await vi.waitFor(() => expect(f.profiles.every((p) => !existsSync(p))).toBe(true));
    f.served.switchTo(f.root);
    expect(await f.changes()).not.toHaveProperty("sandbox");
    expect((await f.post({ space: f.space, action: "poll", id: next.id })).status).toBe(409);
    expect(f.verify).not.toHaveBeenCalled();
  });

  it("keeps provider details private on failure and never sends a prompt during verification", async () => {
    const f = fixture();
    f.verify.mockRejectedValueOnce(new Error("raw provider output"));
    const job = await f.connect();
    f.allow.resolve();
    await vi.waitFor(async () => expect((await job.poll()).phase).toBe("failed"));
    expect(JSON.stringify(await job.poll())).not.toMatch(/raw provider|TEST-ONLY/);
    expect(f.launch).not.toHaveBeenCalled();
    expect((await f.settings()).sandbox).toBe(false);
    await (await f.connect()).finish();
    f.verify.mockRejectedValueOnce(new Error("invalid"));
    expect((await f.send("claude-subscription")).status).toBe(403);
    expect((await f.settings()).agents.claude.state).toBe("expired");
    await (await f.connect()).finish();
    expect((await f.settings()).agents.claude.state).toBe("connected");
    expect(f.launch).not.toHaveBeenCalled();
  });

  it("refuses another login operation while the CLI holds the account for a turn", async () => {
    const f = fixture();
    await (await f.connect()).finish();
    const gate = Promise.withResolvers<{ reply: string }>();
    f.launch.mockReturnValueOnce(gate.promise);
    const turn = f.send("claude-subscription");
    await vi.waitFor(() => expect(f.launch).toHaveBeenCalledOnce());
    expect((await f.run({ action: "disconnect", agent: "claude" })).phase).toBe("failed");
    gate.resolve({ reply: "Done" });
    expect((await turn).status).toBe(200);
    expect((await f.run({ action: "disconnect", agent: "claude" })).phase).toBe("done");
  });

  it("switches history on first connection without rewriting a thread or reusing its ID", async () => {
    const f = fixture();
    await chatStore().append(f.space, chat, [
      { type: "created", scope: "", at: 1 },
      { type: "asked", at: 2, text: "Original" },
    ]);
    const original = await chatStore().read(f.space, chat);
    const list = async () => (await f.routes().request("/api/chats")).json();
    const open = () => f.routes().request(`/api/chats/open?id=${chat}`);
    expect(await list()).toMatchObject({ chats: [{ id: chat }] });
    expect((await open()).status).toBe(200);
    await (await f.connect()).finish();
    expect(await list()).toEqual({ chats: [] });
    expect((await open()).status).toBe(404);
    expect((await f.send("claude-subscription")).status).toBe(409);
    expect(f.launch).not.toHaveBeenCalled();
    expect(await chatStore().read(f.space, chat)).toEqual(original);
  });

  it("accepts only local, same-origin requests with fixed choices and no caller-supplied paths", async () => {
    const f = fixture();
    const body = { space: f.space, action: "connect", agent: "claude" };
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
