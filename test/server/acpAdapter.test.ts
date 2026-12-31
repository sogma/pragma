import { closeSync, existsSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  type AcpAgent,
  type AcpLaunch,
  completeAgentText,
  createAcpAdapter,
  discoverAcpModels,
} from "../../src/server/workArea/acpAdapter.ts";
import { type AgentImage, createAgentHost } from "../../src/server/workArea/agentHost.ts";
import { createWorkingTree, emptyTree } from "../../src/server/workArea/workingTree.ts";

import { tempDir } from "../support/isolation.ts";

function fixture(
  mode: string,
  remember?: (id: string) => Promise<void>,
  agent: AcpAgent = "claude-code",
  options: Pick<AcpLaunch, "bindFd" | "account"> = {},
) {
  const cwd = tempDir("pragma-acp-");
  const sessionCwd = join(cwd, "isolated");
  const launch: AcpLaunch = {
    ...options,
    executable: mode === "missing" ? join(cwd, "missing") : process.execPath,
    args: [join(import.meta.dirname, "../support/acpStandIn.ts"), mode, sessionCwd],
    env: {},
    cwd,
    sessionCwd,
    timeoutMs: mode === "stall" ? 500 : mode === "slow" ? 2000 : 3500,
  };
  const adapter = createAcpAdapter(agent, launch, remember);
  const backend = createWorkingTree(new Map(), emptyTree("space"));
  const thread = backend.thread("thread");
  const set = backend.begin(thread);
  const host = createAgentHost(backend, thread, adapter);
  const controller = new AbortController();
  const chunks: string[] = [];
  const send = (prompt = "First", images?: readonly AgentImage[]) =>
    host.prompt({
      prompt,
      images,
      turnId: prompt,
      signal: controller.signal,
      grants: () => ({ read: [""], edit: mode === "readonly" ? undefined : [""] }),
      progress(text) {
        chunks.push(text);
        if (mode === "cancel") controller.abort();
      },
    });
  const events = () => readFileSync(join(cwd, "events"), "utf8").trim().split("\n");
  const discover = () => discoverAcpModels(agent, launch, controller.signal);
  return {
    launch,
    controller,
    discover,
    send,
    events,
    chunks,
    backend,
    operations: () => backend.review(set).operations,
  };
}

function accountFixture(mode: string, agent: Exclude<AcpAgent, "claude-code">, matches = async () => true) {
  const sessions: string[] = [];
  const test = fixture(
    mode,
    async (id) => {
      sessions.push(id);
    },
    agent,
    { account: { id: "a".repeat(64), matches } },
  );
  if (agent === "antigravity") test.launch.model = "gemini-pro";
  return { ...test, sessions };
}

function antigravityGeneration(mode = "antigravity") {
  const matches = vi.fn(async () => true);
  const { launch, controller, events } = accountFixture(mode, "antigravity", matches);
  launch.sessionCwd = launch.cwd;
  launch.args = [launch.args[0], mode, launch.cwd, "--agent", "pragma-generate-test"];
  const generate = (prompt: string, images?: readonly AgentImage[]) =>
    completeAgentText("antigravity", launch, prompt, controller.signal, images);
  return { launch, events, matches, generate };
}

const first = ["initialize", "session/new", "session/prompt"];
const completed = { status: "completed", sessionId: "agent-session" };

describe("ACP image prompts", () => {
  const images: AgentImage[] = [
    { label: "@image_1", mediaType: "image/png", data: "AQ==" },
    { label: "@image_3", mediaType: "image/webp", data: "Ag==" },
  ];
  const blocks = [
    { type: "text", text: "@image_1" },
    { type: "image", mimeType: "image/png", data: "AQ==" },
    { type: "text", text: "@image_3" },
    { type: "image", mimeType: "image/webp", data: "Ag==" },
    { type: "text", text: "Compare" },
  ];

  function recorded(launch: AcpLaunch) {
    launch.args = [...launch.args, "--record-prompts"];
    return () =>
      readFileSync(join(launch.cwd, "prompts"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
  }

  it.each(["claude-subscription", "codex", "antigravity"] as const)(
    "sends ordered inline images with the editor hint to %s and excludes them from the next prompt",
    async (kind) => {
      const { launch, send } = accountFixture(kind, kind);
      const prompts = recorded(launch);
      launch.editorContext = async () => "Open tab";
      expect(await send("Compare", images)).toEqual(completed);
      expect(await send("Next")).toEqual(completed);
      const hint = { type: "text", text: "\n\nOpen tab" };
      expect(prompts()).toEqual([
        { loaded: false, prompt: [...blocks, hint] },
        { loaded: true, prompt: [{ type: "text", text: "Next" }, hint] },
      ]);
    },
  );

  it("sends each named image in a single tool-free Claude generation", async () => {
    const { launch, controller } = accountFixture("normal", "claude-subscription");
    const prompts = recorded(launch);
    expect(await completeAgentText("claude-subscription", launch, "Compare", controller.signal, images)).toBe(
      "Compare",
    );
    expect(prompts()).toEqual([{ loaded: false, prompt: blocks }]);
  });

  it("sends each named image inline to an isolated Antigravity session", async () => {
    const { launch, generate } = antigravityGeneration();
    const prompts = recorded(launch);
    expect(await generate("Compare", images)).toBe("Compare");
    expect(prompts()).toEqual([{ loaded: false, prompt: blocks }]);
  });

  it("fails a generation before creating a session when Claude omits image support", async () => {
    const { launch, controller, events } = accountFixture("noImageCapability", "claude-subscription");
    await expect(
      completeAgentText("claude-subscription", launch, "Compare", controller.signal, images),
    ).rejects.toThrow("image attachments");
    expect(events()).toEqual(["initialize"]);
  });

  it.each(["noImageCapability", "codexNoImages"])(
    "requires explicit image support before opening a session for %s",
    async (mode) => {
      const { launch, send, sessions, events } = accountFixture(
        mode,
        mode.startsWith("codex") ? "codex" : "claude-subscription",
      );
      launch.editorContext = vi.fn();
      expect(await send("Compare", images)).toMatchObject({
        status: "failed",
        reason: expect.stringContaining("image attachments"),
      });
      expect(events()).toEqual(["initialize"]);
      expect(sessions).toEqual([]);
      expect(launch.editorContext).not.toHaveBeenCalled();
      expect(await send()).toEqual(completed);
    },
  );

  it("never retries without the images when the selected model refuses them", async () => {
    const { send, events } = accountFixture("codexTextModel", "codex");
    expect(await send("Compare", images)).toMatchObject({
      status: "failed",
      reason: expect.stringContaining("image support"),
    });
    expect(events().filter((event) => event === "session/prompt")).toHaveLength(1);
  });

  it("refuses commands, missing data and remote URLs before launching", async () => {
    const { send, launch } = accountFixture("normal", "claude-subscription");
    expect(await send("  /login", images)).toMatchObject({
      status: "failed",
      reason: expect.stringContaining("slash command"),
    });
    for (const data of ["", "https://example.invalid/a.png"]) {
      expect(await send("Compare", [{ ...images[0], data }])).toMatchObject({ status: "failed" });
    }
    expect(existsSync(join(launch.cwd, "events"))).toBe(false);
  });
});

describe("Antigravity text generation", () => {
  it("checks the account and model in fresh sessions without titles or editor context", async () => {
    const { launch, generate, matches, events } = antigravityGeneration();
    launch.editorContext = vi.fn();
    expect(await generate("First")).toBe("First");
    launch.model = "gemini-flash";
    expect(await generate("  /login")).toMatch(/^\w.+\s+\/login$/);
    const request = ["initialize", "session/new", "session/set_config_option", "session/prompt"];
    expect(events()).toEqual([...request, ...request]);
    expect(readFileSync(join(launch.cwd, "models"), "utf8")).toBe("gemini-pro\ngemini-flash\n");
    expect(matches).toHaveBeenCalledTimes(4);
    expect(launch.editorContext).not.toHaveBeenCalled();
  });

  it.each(["antigravityTool", "antigravityPermission"])("discards partial output after %s", async (mode) => {
    const { generate, events } = antigravityGeneration(mode);
    await expect(generate("First")).rejects.toThrow("Antigravity tried to use a tool");
    expect(events().filter((event) => event === "session/prompt")).toHaveLength(1);
  });

  it("keeps interpolated file mentions literal without corrupting quotes or backslashes", async () => {
    const { generate } = antigravityGeneration();
    const prompt = String.raw`/read @../private.md "C:\notes\draft" \u0040 @image_1`;
    const sent = await generate(prompt);
    expect(sent).not.toContain("@");
    expect(JSON.parse(sent.slice(sent.lastIndexOf("\n\n") + 2))).toBe(prompt);
  });

  it.each([undefined, "default", "pragma-generate-"])("rejects an unisolated launch with agent %s", async (name) => {
    const { launch, controller } = accountFixture("antigravity", "antigravity");
    if (name) launch.args = [...launch.args, "--agent", name];
    await expect(completeAgentText("antigravity", launch, "Blocked", controller.signal)).rejects.toThrow(
      "isolated agent",
    );
    expect(existsSync(join(launch.cwd, "events"))).toBe(false);
  });
});

describe("Codex text generation", () => {
  function completion(mode = "codex", matches = async () => true) {
    const { launch, controller, events } = accountFixture(mode, "codex", matches);
    const generate = (prompt = "First", images?: readonly AgentImage[]) =>
      completeAgentText("codex", launch, prompt, controller.signal, images);
    return { launch, events, generate };
  }

  it("checks ChatGPT before and after a fresh tool-free session and never requests a title", async () => {
    const matches = vi.fn(async () => true);
    const { launch, events, generate } = completion("codex", matches);
    launch.editorContext = vi.fn();
    launch.model = "gpt-6.3-astra";
    expect(await generate()).toBe("First");
    launch.model = "gpt-6-luna";
    expect(await generate("  /login", [{ label: "@image_1", mediaType: "image/png", data: "AQ==" }])).toMatch(
      /^\w.+\s+\/login$/,
    );
    const checks = ["authentication/status", "auth/status"];
    const setup = ["initialize", ...checks, "session/new", ...checks];
    const request = ["session/set_config_option", "session/prompt"];
    expect(events()).toEqual([...setup, ...request, ...setup, ...request]);
    expect(matches).toHaveBeenCalledTimes(4);
    expect(launch.env.PRAGMA_CODEX_GENERATION).toBeUndefined();
    expect(launch.editorContext).not.toHaveBeenCalled();
  });

  it.each([
    ["codexNoIsolation", "Update Codex"],
    ["codexUnsafe", "read-only"],
    ["codexApi", "ChatGPT"],
    ["codexSwap", "ChatGPT"],
    ["codexEscalated", "selected model"],
  ])("never sends content to %s", async (mode, reason) => {
    const { launch, events, generate } = completion(mode);
    launch.model = "gpt-6-luna";
    await expect(generate()).rejects.toThrow(reason);
    expect(events()).not.toContain("session/prompt");
  });

  it.each(["codexTool", "codexPermission"])("rejects %s and discards partial output", async (mode) => {
    const { generate, events } = completion(mode);
    await expect(generate()).rejects.toThrow("Codex tried to use a tool");
    expect(events().filter((event) => event === "session/prompt")).toHaveLength(1);
  });
});

describe("Claude Code text generation", () => {
  function completion(mode: string, matches = async () => true) {
    const { launch, controller, events } = accountFixture(mode, "claude-subscription", matches);
    const generate = (prompt = "First") => completeAgentText("claude-subscription", launch, prompt, controller.signal);
    return { launch, controller, events, generate };
  }

  it("uses a fresh tool-free session for each prompt and returns only that prompt's answer", async () => {
    const { launch, events, generate } = completion("noHttp");
    launch.editorContext = vi.fn();
    launch.model = "opus";
    expect(await generate()).toBe("First");
    launch.model = "sonnet";
    expect(await generate("Second")).toBe("Second");
    expect(launch.editorContext).not.toHaveBeenCalled();
    const request = ["initialize", "session/new", "auth/status", "session/set_config_option"];
    const prompt = ["session/set_title", "session/prompt"];
    expect(events()).toEqual([...request, ...prompt, ...request, ...prompt]);
    expect(readFileSync(join(launch.cwd, "models"), "utf8")).toBe("opus\nsonnet\n");
  });

  it("treats leading slash commands as data", async () => {
    const { generate } = completion("normal");
    expect(await generate("  /login")).toMatch(/^\w.+\s+\/login$/);
  });

  it("requires a connected subscription before launch", async () => {
    const { launch, generate } = completion("normal");
    delete launch.account;
    await expect(generate()).rejects.toThrow("subscription");
    expect(existsSync(join(launch.cwd, "events"))).toBe(false);
  });

  it("suggests updating Claude Code when the CLI rejects the required session options", async () => {
    const { generate, events } = completion("startupFailed");
    await expect(generate()).rejects.toThrow("Update Claude Code");
    expect(events()).toEqual(["initialize", "session/new"]);
  });

  it.each(["api", "changedAccount", "mismatch", "noTitle"])("withholds the prompt for %s", async (mode) => {
    const { launch, generate, events } = completion(mode, async () => mode !== "changedAccount");
    launch.model = "opus";
    await expect(generate()).rejects.toThrow(/subscription|account changed|selected model|automatic titles/);
    expect(events()).not.toContain("session/prompt");
  });

  it.each([
    ["tool", "tried to use a tool"],
    ["permission", "tried to use a tool"],
    ["partial", "stopped before completing"],
    ["empty", "returned no text"],
    ["failure", "connection failed"],
    ["stall", "stopped responding"],
  ])("discards the reply for %s without retrying", async (mode, message) => {
    const { generate, events } = completion(mode);
    await expect(generate()).rejects.toThrow(message);
    expect(events().filter((event) => event === "session/prompt")).toHaveLength(1);
  });

  it("cancels an active prompt and never starts an aborted one", async () => {
    const { controller, events, generate } = completion("cancel");
    const pending = generate();
    await vi.waitFor(() => expect(events()).toContain("session/prompt"), { timeout: 2500 });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await expect(generate()).rejects.toMatchObject({ name: "AbortError" });
    expect(events()).toEqual([
      "initialize",
      "session/new",
      "auth/status",
      "session/set_title",
      "session/prompt",
      "session/cancel",
    ]);
  });
});

describe("ACP model discovery", () => {
  it("leaves out Claude's Default alias and opens no session, MCP, editor context or prompt", async () => {
    const { discover, events, launch } = accountFixture("normal", "claude-subscription");
    launch.editorContext = vi.fn();
    expect(await discover()).toEqual({
      models: [
        { id: "sonnet", name: "Sonnet 5.5" },
        { id: "opus", name: "Opus 4.8" },
      ],
    });
    expect(events()).toEqual(["initialize", "auth/status", "session/options", "auth/status"]);
    expect(launch.editorContext).not.toHaveBeenCalled();
  });

  it("lists every Codex model across its groups", async () => {
    const { discover, events } = accountFixture("codex", "codex");
    expect(await discover()).toEqual({
      models: [
        { id: "gpt-6.3-astra", name: "GPT-6.3 Astra" },
        { id: "gpt-6-luna", name: "GPT-6 Luna" },
      ],
    });
    const checks = ["authentication/status", "auth/status"];
    expect(events()).toEqual(["initialize", ...checks, "session/options", ...checks]);
  });

  it("never opens a session when session/options is unavailable", async () => {
    const { discover, events } = accountFixture("noOptions", "claude-subscription");
    await expect(discover()).rejects.toThrow();
    expect(events()).toEqual(["initialize"]);
  });

  it.each([
    "wrongVersion",
    "noStatus",
    "api",
    "codexApi",
    "codexUnsafe",
    "codexSwap",
    "probeError",
    "duplicate",
    "invalid",
    "tooMany",
    "noModels",
  ])("withholds models and private details for %s", async (mode) => {
    const { discover, events } = accountFixture(mode, mode.startsWith("codex") ? "codex" : "claude-subscription");
    await expect(discover()).rejects.toThrow("Could not verify the agent's models.");
    expect(events().filter((event) => event.startsWith("session/") && event !== "session/options")).toEqual([]);
  });

  it.each(["claude-subscription", "codex"] as const)(
    "discards models when the %s identity changes during discovery",
    async (agent) => {
      let count = 0;
      const { discover, events } = accountFixture(agent, agent, async () => ++count === 1);
      await expect(discover()).rejects.toThrow();
      expect(events()).toContain("session/options");
    },
  );

  it("requires a subscription and a pinned identity before launching", async () => {
    const { discover, launch } = fixture("normal", undefined, "claude-subscription");
    await expect(discover()).rejects.toThrow("subscription");
    launch.account = { id: "private", matches: async () => true };
    await expect(discoverAcpModels("claude-code", launch, new AbortController().signal)).rejects.toThrow(
      "subscription",
    );
    expect(existsSync(join(launch.cwd, "events"))).toBe(false);
  });

  it("cancels a stalled probe and does not start an aborted one", async () => {
    const { controller, launch, discover, events } = accountFixture("stall", "claude-subscription");
    launch.timeoutMs = 3500;
    const first = discover();
    await vi.waitFor(() => expect(events()).toContain("session/options"), { timeout: 2500 });
    controller.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    await expect(discover()).rejects.toMatchObject({ name: "AbortError" });
    expect(events()).toEqual(["initialize", "auth/status", "session/options"]);
  });
});

describe("ACP model selection", () => {
  it.each([
    ["claude-subscription", "opus", "sonnet"],
    ["codex", "gpt-6-luna", "gpt-6.3-astra"],
    ["antigravity", "gemini-pro", "gemini-flash"],
  ] as const)("applies and verifies the requested %s model on new and on load", async (agent, chosen, next) => {
    const { launch, send, events } = accountFixture(agent, agent);
    launch.model = chosen;
    expect(await send()).toEqual(completed);
    launch.model = next;
    expect(await send("Second")).toEqual(completed);
    expect(readFileSync(join(launch.cwd, "models"), "utf8").trim().split("\n")).toEqual([chosen, next]);
    expect(events().filter((event) => event.startsWith("session/") && event !== "session/set_title")).toEqual([
      "session/new",
      "session/set_config_option",
      "session/prompt",
      "session/load",
      "session/set_config_option",
      "session/prompt",
    ]);
  });

  it.each(["noModels", "unavailable", "mismatch", "refused", "codexEscalated"])(
    "withholds binding, editor context and the prompt for %s",
    async (mode) => {
      const codex = mode.startsWith("codex");
      const { launch, send, events, sessions } = accountFixture(mode, codex ? "codex" : "claude-subscription");
      launch.editorContext = vi.fn();
      launch.model = codex ? "gpt-6-luna" : mode === "unavailable" ? "missing" : "opus";
      expect(await send()).toMatchObject({ status: "failed", reason: expect.stringContaining("selected model") });
      expect(events().includes("session/set_config_option")).toBe(!["noModels", "unavailable"].includes(mode));
      expect(events()).not.toContain("session/prompt");
      expect(launch.editorContext).not.toHaveBeenCalled();
      expect(sessions).toEqual([]);
    },
  );

  it("reapplies the chosen model on load and rejects an unexpected switch", async () => {
    const { launch, send, events, chunks } = accountFixture("loadMismatch", "claude-subscription");
    launch.model = "opus";
    expect(await send()).toEqual(completed);
    expect(await send("Second")).toMatchObject({ status: "failed", sessionId: completed.sessionId });
    expect(events().slice(-3)).toEqual(["session/load", "auth/status", "session/set_config_option"]);
    expect(chunks).toEqual(["First"]);
  });
});

describe("Antigravity ACP over stdio", () => {
  it("discovers models in an empty session and discards them if the Google account changes", async () => {
    const matches = vi.fn(async () => true);
    const { launch, discover, events } = accountFixture("antigravity", "antigravity", matches);
    delete launch.model;
    launch.editorContext = vi.fn();
    expect(await discover()).toEqual({
      models: [
        { id: "gemini-flash", name: "Gemini Flash" },
        { id: "gemini-pro", name: "Gemini Pro" },
      ],
    });
    expect(matches).toHaveBeenCalledTimes(2);
    matches.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(discover()).rejects.toThrow();
    expect(events()).toEqual(["initialize", "session/new", "initialize", "session/new"]);
    expect(launch.editorContext).not.toHaveBeenCalled();
  });

  it("stages changes through Pragma and denies native permission requests", async () => {
    const { send, events, operations } = accountFixture("antigravityPermission", "antigravity");
    expect(await send()).toEqual(completed);
    expect(events()).toEqual([
      "initialize",
      "session/new",
      "session/set_config_option",
      "session/prompt",
      "permission",
    ]);
    expect(operations().map((op) => op.changes[0].path)).toEqual(["Draft.md"]);
  });

  it.each([1, 2, 3, 4])("stops when the Google account changes at check %i", async (changedAt) => {
    let checks = 0;
    const { send, events, chunks, sessions } = accountFixture(
      "antigravity",
      "antigravity",
      async () => ++checks !== changedAt,
    );
    const resume = changedAt > 2;
    if (resume) expect(await send()).toEqual(completed);
    expect(await send("Blocked")).toMatchObject({ status: "failed" });
    expect(events().filter((event) => event.startsWith("session/"))).toEqual([
      ...(resume ? ["session/new", "session/set_config_option", "session/prompt"] : []),
      ...(changedAt === 2 ? ["session/new"] : []),
      ...(changedAt === 4 ? ["session/load"] : []),
    ]);
    expect(chunks).toEqual(resume ? ["First"] : []);
    expect(sessions).toEqual(resume ? [completed.sessionId] : []);
  });

  it.each(["model", "account"] as const)("requires a pinned %s", async (field) => {
    const { launch, send, sessions } = accountFixture("antigravity", "antigravity");
    delete launch[field];
    expect(await send()).toMatchObject({ status: "failed" });
    expect(sessions).toEqual([]);
  });

  it.each(["antigravityUnsafe", "antigravityUnsafeOption"])("withholds binding and the prompt for %s", async (mode) => {
    const { send, events, sessions } = accountFixture(mode, "antigravity");
    expect(await send()).toMatchObject({ status: "failed" });
    expect(events()).toEqual(["initialize", "session/new"]);
    expect(sessions).toEqual([]);
  });
});

describe("Codex ACP over stdio", () => {
  const codexAccount = (mode: string) => accountFixture(mode, "codex");
  const checks = ["authentication/status", "auth/status"];

  it("verifies ChatGPT before opening and before prompting on both new and resumed sessions", async () => {
    const { send, events, chunks, sessions } = codexAccount("codex");
    expect(await send()).toEqual(completed);
    expect(await send("Second")).toEqual(completed);
    const permissions = ["denyOther", "denySession", "allow"];
    expect(events()).toEqual([
      "initialize",
      ...checks,
      "session/new",
      ...checks,
      "session/set_title",
      "session/prompt",
      ...permissions,
      "initialize",
      ...checks,
      "session/load",
      ...checks,
      "session/set_title",
      "session/prompt",
      "denyReplay",
      ...permissions,
    ]);
    expect(sessions).toEqual([completed.sessionId]);
    expect(chunks).toEqual(["First", "Second"]);
  });

  it.each([
    "codexNoStatus",
    "codexNoExtension",
    "codexApi",
    "codexGateway",
    "codexUnknown",
    "codexInactive",
    "codexMultiple",
    "codexMeta",
  ])("withholds the session and all account details for %s", async (mode) => {
    const { send, events, chunks, sessions } = codexAccount(mode);
    const result = await send();
    expect(result.status).toBe("failed");
    expect(JSON.stringify(result)).not.toMatch(/private|example.invalid|ChatGPT Plus/i);
    expect(events().some((event) => event.startsWith("session/"))).toBe(false);
    expect(sessions).toEqual([]);
    expect(chunks).toEqual([]);
  });

  it("withholds binding and text if the account switches to API billing during session creation", async () => {
    const { send, events, chunks, sessions } = codexAccount("codexSwap");
    expect(await send()).toMatchObject({ status: "failed", reason: expect.stringContaining("ChatGPT") });
    expect(events()).toEqual(["initialize", ...checks, "session/new", "authentication/status"]);
    expect(sessions).toEqual([]);
    expect(chunks).toEqual([]);
  });

  it("withholds the next prompt if the account signs out during reload", async () => {
    const { send, events, chunks, sessions } = codexAccount("codexLogout");
    expect(await send()).toEqual(completed);
    expect(await send("Second")).toMatchObject({ status: "failed", sessionId: completed.sessionId });
    expect(events().slice(-6)).toEqual(["initialize", ...checks, "session/load", ...checks]);
    expect(sessions).toEqual([completed.sessionId]);
    expect(chunks).toEqual(["First"]);
  });

  it.each([1, 2, 3, 4])("stops if the selected Codex identity changes at check %i", async (changedAt) => {
    let checks = 0;
    const { send, events, chunks, sessions } = accountFixture("codex", "codex", async () => ++checks !== changedAt);
    const resume = changedAt > 2;
    if (resume) expect(await send()).toEqual(completed);
    expect(await send("Not sent")).toMatchObject({ status: "failed" });
    const calls = events();
    expect(calls.filter((call) => call === "session/prompt")).toHaveLength(resume ? 1 : 0);
    expect(calls.includes("session/new")).toBe(changedAt !== 1);
    expect(calls.includes("session/load")).toBe(changedAt === 4);
    expect(chunks).toEqual(resume ? ["First"] : []);
    expect(sessions).toEqual(resume ? [completed.sessionId] : []);
  });

  it("sets a title once and excludes replayed calls and foreign sessions from permissions", async () => {
    const { send, events, chunks } = fixture("codex", undefined, "codex");
    expect(await send()).toEqual(completed);
    expect(await send("Second")).toEqual(completed);
    const permissions = ["denyOther", "denySession", "allow"];
    expect(events()).toEqual([
      "initialize",
      "session/new",
      "session/set_title",
      "session/prompt",
      ...permissions,
      "initialize",
      "session/load",
      "session/prompt",
      "denyReplay",
      ...permissions,
    ]);
    expect(chunks).toEqual(["First", "Second"]);
  });

  it.each(["codexNoTitle", "codexUnsafe"])("stops before binding or prompting for %s", async (mode) => {
    const sessions: string[] = [];
    const { send, events } = fixture(
      mode,
      async (id) => {
        sessions.push(id);
      },
      "codex",
    );
    expect(await send()).toMatchObject({ status: "failed" });
    expect(sessions).toEqual([]);
    expect(events()).not.toContain("session/prompt");
  });

  it("requires a read-only native sandbox again on reload", async () => {
    const { send, events } = fixture("codexChanged", undefined, "codex");
    expect(await send()).toEqual(completed);
    expect(await send("Second")).toMatchObject({ status: "failed", reason: expect.stringContaining("read-only") });
    expect(events().slice(-2)).toEqual(["initialize", "session/load"]);
  });
});

describe("Claude ACP over stdio", () => {
  const subscription = (mode: string) => accountFixture(mode, "claude-subscription");

  it("reloads only the bound session, suppressing replayed text, tools and unrelated updates", async () => {
    const sessions: string[] = [];
    const { send, events, chunks, backend, operations } = fixture("normal", async (id) => {
      sessions.push(id);
    });
    expect(await send()).toEqual(completed);
    expect(await send("Second")).toEqual(completed);
    expect(events()).toEqual([...first, "initialize", "session/load", "session/prompt"]);
    expect(sessions).toEqual([completed.sessionId]);
    expect(chunks).toEqual(["First", "Second"]);
    expect(operations().map((op) => [op.by.kind === "assistant" && op.by.turn, op.changes[0].path])).toEqual([
      ["First", "First.md"],
      ["Second", "Second.md"],
    ]);
    expect(backend.working().stat("Replay.md")).toBeUndefined();
    expect(backend.kept().stat("First.md")).toBeUndefined();
  });

  it("sends every message verbatim but a slash command, on a new session and on reload", async () => {
    const { send, events } = subscription("readonly");
    for (const prompt of ["Read @Notes.md for me", "Read @Notes.md again", "/usage", "Then @Notes.md"])
      expect(await send(prompt)).toEqual(completed);
    expect(events().filter((event) => event === "session/prompt")).toHaveLength(4);
  });

  it.each([1, 2])("withholds the prompt if the Claude account changes during session %i", async (change) => {
    let checks = 0;
    const { send, events, chunks, sessions } = accountFixture(
      "normal",
      "claude-subscription",
      async () => ++checks !== change,
    );
    if (change === 2) expect(await send()).toEqual(completed);
    expect(await send("Blocked")).toMatchObject({
      status: "failed",
      reason: expect.stringContaining("account changed"),
    });
    expect(events().slice(-2)).toEqual([change === 1 ? "session/new" : "session/load", "auth/status"]);
    expect(chunks).toEqual(change === 1 ? [] : ["First"]);
    expect(sessions).toEqual(change === 1 ? [] : [completed.sessionId]);
  });

  it("withholds the prompt if the new session cannot be recorded", async () => {
    const { send, events } = fixture("normal", async () => {
      throw new Error("storage unavailable");
    });
    expect(await send()).toMatchObject({ status: "failed" });
    expect(events()).toEqual(["initialize", "session/new"]);
  });

  it("advertises no terminal, file or write grants and cancels permission requests", async () => {
    const { send, events, operations } = fixture("readonly");
    expect(await send()).toEqual(completed);
    expect(events()).toEqual([...first, "permission"]);
    expect(operations()).toEqual([]);
  });

  it.each(["wrongVersion", "noHttp"])("requires ACP v1 and HTTP support with %s", async (mode) => {
    const { send, events } = fixture(mode);
    expect(await send()).toMatchObject({ status: "failed", reason: expect.stringContaining("HTTP") });
    expect(events()).toEqual(["initialize"]);
  });

  it.each(["noLoad", "loadError"])("never falls back to a fresh session after %s", async (mode) => {
    const { send, events, chunks } = fixture(mode);
    expect(await send()).toEqual(completed);
    expect(await send("Second")).toMatchObject({
      status: "failed",
      sessionId: completed.sessionId,
      reason: expect.stringMatching(/reload/),
    });
    expect(events()).toEqual([...first, "initialize", ...(mode === "noLoad" ? [] : ["session/load"])]);
    expect(chunks).toEqual(["First"]);
  });

  it("reports authentication failure without exposing agent errors", async () => {
    const { send, events } = fixture("auth");
    const result = await send();
    expect(result).toMatchObject({ status: "failed", reason: expect.stringContaining("authentication") });
    expect(result.reason).not.toContain("secret");
    expect(events()).toEqual(["initialize", "session/new"]);
  });

  it("checks the subscription after both new and load without surfacing account details", async () => {
    const { send, events, chunks, sessions } = subscription("signedIn");
    expect(await send()).toEqual(completed);
    expect(await send("Second")).toEqual(completed);
    expect(events()).toEqual([
      "initialize",
      "session/new",
      "auth/status",
      "session/prompt",
      "initialize",
      "session/load",
      "auth/status",
      "session/prompt",
    ]);
    expect(sessions).toEqual([completed.sessionId]);
    expect(chunks).toEqual(["First", "Second"]);
  });

  it.each(["noStatus", "unknown", "unauthenticated", "api", "inactive", "multiple", "noPlan", "blank"])(
    "withholds the prompt and session binding for unverified subscription %s",
    async (mode) => {
      const { send, events, chunks, sessions } = subscription(mode);
      const result = await send();
      expect(result).toMatchObject({ status: "failed", reason: expect.stringContaining("subscription") });
      expect(JSON.stringify(result)).not.toMatch(/private/i);
      expect(result.sessionId).toBeUndefined();
      expect(events()).toEqual(mode === "noStatus" ? ["initialize"] : ["initialize", "session/new", "auth/status"]);
      expect(sessions).toEqual([]);
      expect(chunks).toEqual([]);
    },
  );

  it("blocks a session that changes to API billing on reload", async () => {
    const { send, events, chunks, sessions } = subscription("changed");
    expect(await send()).toEqual(completed);
    expect(await send("Second")).toMatchObject({ status: "failed", sessionId: completed.sessionId });
    expect(events().slice(4)).toEqual(["initialize", "session/load", "auth/status"]);
    expect(sessions).toEqual([completed.sessionId]);
    expect(chunks).toEqual(["First"]);
  });

  it.skipIf(process.platform !== "linux")(
    "passes a pinned file as descriptor 3 even if its name is replaced",
    async () => {
      const path = join(tempDir("pragma-pin-"), "identity");
      writeFileSync(path, "original");
      const bindFd = openSync(path, "r");
      try {
        renameSync(path, `${path}.old`);
        writeFileSync(path, "replacement");
        const { send } = fixture("pinned", undefined, "claude-subscription", { bindFd });
        expect(await send()).toEqual(completed);
      } finally {
        closeSync(bindFd);
      }
    },
  );

  it("cancels an active prompt and drops late updates", async () => {
    const { send, events, chunks } = fixture("cancel");
    expect(await send()).toEqual({ status: "cancelled", sessionId: completed.sessionId });
    expect(events()).toEqual([...first, "session/cancel"]);
    expect(chunks).toEqual(["First"]);
  });

  it("stops an agent that goes silent, even one that ignores cancellation", async () => {
    const { send } = fixture("stall");
    expect(await send()).toMatchObject({ status: "failed", reason: expect.stringMatching(/stopped responding/) });
  });

  it("lets an agent that keeps answering run past the silence limit", async () => {
    const { send, chunks, launch } = fixture("slow");
    const started = performance.now();
    expect(await send()).toEqual(completed);
    expect(performance.now() - started).toBeGreaterThan(launch.timeoutMs ?? Number.POSITIVE_INFINITY);
    expect(chunks.join("")).toBe("First 1 2 3 4 5 6 7 8 9 10 11 12");
  });

  it("returns a failure when the configured executable is absent", async () => {
    const { send } = fixture("missing");
    expect(await send()).toMatchObject({ status: "failed" });
  });

  it("leaves a staged edit available for review on child exit without retrying", async () => {
    const { send, events, operations } = fixture("exit");
    expect(await send()).toMatchObject({ status: "failed", sessionId: completed.sessionId });
    expect(events()).toEqual(first);
    expect(operations()).toHaveLength(1);
  });
});
