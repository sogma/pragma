import { fork } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, expect, it, onTestFinished, vi } from "vitest";
import { globalSpaceStorageDir } from "../../src/config/loadConfig.ts";
import type { ChatLogResponse } from "../../src/protocol/api.ts";
import { chatStore } from "../../src/server/chatStore.ts";
import { deleteChat, listChats, openChat, runChatTurn } from "../../src/server/chats.ts";
import { createSpaceApiRoutes } from "../../src/server/routes.ts";
import { forgetSpaceStorage } from "../../src/server/spaceStorage.ts";
import type { AcpAgent } from "../../src/server/workArea/acpAdapter.ts";
import { runAcpTurn } from "../../src/server/workArea/acpTurn.ts";
import { decideChat } from "../../src/server/workArea/chatSandbox.ts";
import { createEditorSandbox } from "../../src/server/workArea/editorSandbox.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";

function fixture(agent: AcpAgent = "claude-code") {
  isolateConfig();
  const root = tempSpace();
  const cwd = tempDir();
  const chat = "a".repeat(32);
  const body = { chat, scope: "", message: "First" };
  const host = () => {
    const sandbox = createEditorSandbox(root);
    assert(sandbox);
    return sandbox;
  };
  const send = (mode: string, message = "First") =>
    runAcpTurn(
      root,
      host(),
      {
        executable: process.execPath,
        args: [join(import.meta.dirname, "../support/acpStandIn.ts"), mode, cwd],
        cwd,
        sessionCwd: cwd,
        env: {},
        timeoutMs: 3500,
      },
      { ...body, message, mode: mode === "readonly" ? "viewing" : "suggesting" },
      new AbortController().signal,
      agent,
    );
  const run = vi.fn(async () => ({ reply: "Built in" }));
  const builtin = () => runChatTurn(root, body, run, { sandboxId: host().sandboxId, title: async () => undefined });
  const log = () => chatStore().read(host().spaceId, chat);
  return { root, cwd, host, chat, send, builtin, run, log };
}

function chatReader(root: string, chat: string) {
  const app = createSpaceApiRoutes(root, undefined, { ownMachine: true, editorSandbox: true });
  return async (): Promise<ChatLogResponse> => {
    const response = await app.request(`/api/chats/open?id=${chat}`);
    expect(response.status).toBe(200);
    return response.json();
  };
}

async function holdTurn(root: string, chat: string, cwd?: string) {
  const args = cwd ? [root, chat, cwd] : [root, chat];
  const child = fork(new URL("../support/claudeTurnHolder.ts", import.meta.url), args, {
    execArgv: [],
    stdio: ["ignore", "pipe", "inherit", "ipc"],
  });
  const exited = once(child, "close");
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  };
  onTestFinished(stop);
  const [event] = await Promise.race([once(child, "message"), exited]);
  expect(event).toBe(cwd ? "second write" : "launching");
  return stop;
}

describe("a Claude Code thread", () => {
  it("rejects competing turns and removal in a second process and releases the lease on process death", async () => {
    const { root, chat, host, send, log } = fixture();
    const { spaceId } = host();
    const stop = await holdTurn(root, chat);
    const before = await log();
    assert(before);
    expect(before.map((event) => event.type)).toEqual(["created", "asked"]);
    const card = { type: "card" as const, at: Date.now(), card: "note", text: ["Check the draft"] };
    await chatStore().append(spaceId, chat, [card]);
    const open = chatReader(root, chat);
    expect((await open()).agentBusy).toBe(true);
    await expect(send("normal", "Second")).rejects.toMatchObject({ code: "busy" });
    await expect(deleteChat(root, chat, host().sandboxId)).rejects.toMatchObject({ code: "busy" });
    await expect(forgetSpaceStorage(spaceId)).rejects.toMatchObject({ code: "busy" });
    expect(await log()).toEqual([...before, card]);
    await host().withAgentTurn("b".repeat(32), async () => {});
    await stop();
    expect((await open()).entries).toEqual([
      { kind: "asked", text: "First", interrupted: true },
      { kind: "card", text: card.text },
    ]);
    expect(await send("readonly", "Retry")).toEqual({ reply: "Retry" });
    await deleteChat(root, chat, host().sandboxId);
    expect(await log()).toBeUndefined();
  });

  it("rechecks a reply that landed between reading the question and checking the lease", async () => {
    const { root, chat, send, log } = fixture();
    const open = chatReader(root, chat);
    await send("readonly");
    const complete = await log();
    assert(complete && complete.at(-1)?.type === "answered");
    const read = vi.spyOn(chatStore(), "read").mockResolvedValueOnce(complete.slice(0, -1));
    onTestFinished(() => read.mockRestore());
    const reopened = await open();
    expect(reopened.agentBusy).toBeUndefined();
    expect(reopened.entries).toEqual([
      { kind: "asked", text: "First" },
      { kind: "answered", reply: "First" },
    ]);
  });

  it("recovers only the first staged file after the host dies during a second write", async () => {
    const { root, chat, cwd, host, send, log } = fixture();
    const stop = await holdTurn(root, chat, cwd);
    const review = await host().review(chat);
    const { id, setId, version } = review;
    assert(setId);
    expect(review.changes.map((change) => change.path)).toEqual(["First.md"]);
    const open = chatReader(root, chat);
    const running = await open();
    expect(running.agentBusy).toBe(true);
    expect(running.entries).toEqual([{ kind: "asked", text: "First" }]);
    expect(JSON.stringify(running)).not.toContain("agent-session");
    const keep = () => decideChat(root, host(), { id, setId, version, action: "keep" });
    await expect(keep()).rejects.toMatchObject({ code: "busy" });
    const before = await log();
    assert(before);
    expect(before.map((event) => event.type)).toEqual(["created", "asked", "agentSession"]);
    await stop();

    const interrupted = await open();
    expect(interrupted.agentBusy).toBeUndefined();
    expect(interrupted.entries).toEqual([{ kind: "asked", text: "First", interrupted: true }]);
    expect(await log()).toEqual(before);
    expect(await host().review(chat)).toEqual(review);
    expect(existsSync(join(root, "First.md"))).toBe(false);
    const events = () => readFileSync(join(cwd, "events"), "utf8").trim().split("\n");
    const started = ["initialize", "session/new", "session/prompt"];
    expect(events()).toEqual(started);
    expect(await send("readonly", "Continue")).toEqual({ reply: "Continue" });
    expect(events()).toEqual([...started, "initialize", "session/load", "session/prompt", "permission"]);
    const resumed = await open();
    expect(resumed.agentBusy).toBeUndefined();
    expect(resumed.entries).toEqual([
      ...interrupted.entries,
      { kind: "asked", text: "Continue" },
      { kind: "answered", reply: "Continue" },
    ]);
    expect(await log()).toEqual([
      ...before,
      expect.objectContaining({ type: "asked", text: "Continue" }),
      expect.objectContaining({ type: "answered", reply: "Continue" }),
    ]);
    await keep();
    expect(readFileSync(join(root, "First.md"), "utf8")).toBe("draft");
    expect(existsSync(join(root, "Second.md"))).toBe(false);
    expect((await host().review(chat)).changes).toEqual([]);
  });

  it("leaves edits reviewable but refuses Keep and Discard during local and remote turns", async () => {
    const { root, chat, host, send } = fixture();
    await send("normal");
    const editor = host();
    const review = await editor.review(chat);
    const { id, setId, version } = review;
    assert(setId);
    const decide = (action: "keep" | "discard") => decideChat(root, editor, { id, setId, version, action });
    const whileAnswering = async () => {
      await expect(decide("keep")).rejects.toMatchObject({ code: "busy" });
      await expect(decide("discard")).rejects.toMatchObject({ code: "busy" });
      expect(await editor.review(chat)).toEqual(review);
      expect(existsSync(join(root, "First.md"))).toBe(false);
    };
    await editor.withAgentTurn(chat, whileAnswering);
    const stop = await holdTurn(root, chat);
    await whileAnswering();
    await stop();
    await decide("keep");
    expect(readFileSync(join(root, "First.md"), "utf8")).toBe("draft");
    expect((await editor.review(chat)).changes).toEqual([]);
  });

  it("protects a first turn before its chat file exists without blocking the space", async () => {
    const { root, chat, host, send, log } = fixture();
    await host().withAgentTurn(chat, async () => {
      await expect(deleteChat(root, chat, host().sandboxId)).rejects.toMatchObject({ code: "busy" });
      await expect(send("normal")).rejects.toMatchObject({ code: "busy" });
      expect(await log()).toBeUndefined();
      await deleteChat(root, "b".repeat(32));
    });
  });

  it("does not record a prompt cancelled during lease acquisition", async () => {
    const { root, chat, host, log } = fixture();
    const stop = new AbortController();
    const launch = vi.fn();
    const pending = runAcpTurn(root, host(), launch, { chat, scope: "", message: "First" }, stop.signal, "claude-code");
    stop.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(launch).not.toHaveBeenCalled();
    expect(await log()).toBeUndefined();
    await deleteChat(root, chat, host().sandboxId);
  });

  it.each([true, false])(
    "binds only one agent when both first turns saw a fresh ID (external first: %s)",
    async (external) => {
      const { host, chat, log } = fixture();
      const { spaceId, sandboxId } = host();
      const start = (agent: boolean) =>
        chatStore().append(spaceId, chat, [
          { type: "created", at: 1, scope: "", sandboxId, ...(agent && { agent: "claude-code" }) },
          { type: "asked", at: 2, text: agent ? "external" : "built in" },
        ]);
      const [first, second] = await Promise.allSettled([start(external), start(!external)]);
      expect(first.status).toBe("fulfilled");
      expect(second).toMatchObject({ status: "rejected", reason: { code: "conflict" } });
      expect(await log()).toHaveLength(2);
    },
  );

  it("does not create an agent lease for ordinary chats or decisions on deleted threads", async () => {
    const { root, chat, host, builtin } = fixture();
    const leases = join(globalSpaceStorageDir(host().spaceId), "sandboxes", ".turns");
    const decide = () => decideChat(root, host(), { id: chat, setId: "missing", version: 1, action: "discard" });
    await builtin();
    await chatStore().append(host().spaceId, chat, [{ type: "asked", text: "Second", at: Date.now() }]);
    const open = chatReader(root, chat);
    const opened = await open();
    expect(opened.agentBusy).toBeUndefined();
    expect(opened.entries.at(-1)).toEqual({ kind: "asked", text: "Second" });
    await expect(decide()).rejects.toMatchObject({ code: "conflict" });
    expect(existsSync(leases)).toBe(false);
    await deleteChat(root, chat, host().sandboxId);
    await expect(decide()).rejects.toMatchObject({ code: "unavailable" });
    expect(existsSync(leases)).toBe(false);
  });

  it("keeps the session private and reloads it after reopening the host", async () => {
    const { send, log, host, root, chat, cwd } = fixture();
    expect(await send("normal")).toEqual({ reply: "First" });
    expect(await send("normal", "Second")).toEqual({ reply: "Second" });
    expect((await log())?.filter((event) => event.type === "agentSession")).toEqual([
      { type: "agentSession", at: expect.any(Number), sessionId: "agent-session" },
    ]);
    expect(JSON.stringify(await openChat(root, chat, host()))).not.toContain("agent-session");
    expect(JSON.stringify(await log())).not.toContain("Bearer");
    expect((await host().review(chat)).changes.map((change) => change.path)).toEqual(["First.md", "Second.md"]);
    expect(readFileSync(join(cwd, "events"), "utf8").trim().split("\n")).toEqual([
      "initialize",
      "session/new",
      "session/prompt",
      "initialize",
      "session/load",
      "session/prompt",
    ]);
  });

  it("checks editor privacy after Claude sign-in and sends slash commands alone on resume", async () => {
    const { root, host, chat, cwd } = fixture("claude-subscription");
    const note = join(root, "Draft.md");
    writeFileSync(note, "Before sign-in");
    writeFileSync(join(root, "Outline.md"), "Unselected words");
    const launch = {
      executable: process.execPath,
      args: [join(import.meta.dirname, "../support/acpStandIn.ts"), "readonly", cwd, "--record-prompts"],
      cwd,
      sessionCwd: cwd,
      env: {},
      timeoutMs: 3500,
      account: {
        id: "a".repeat(64),
        async matches() {
          writeFileSync(note, "---\nvisibility: private\n---\nAfter sign-in");
          return true;
        },
      },
    };
    const editor = {
      focused: "Draft.md",
      beside: "Outline.md",
      selection: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 7 },
    };
    for (const message of ["What's open?", "/usage"]) {
      const input = { chat, scope: "", mode: "viewing" as const, message, editor };
      await runAcpTurn(root, host(), launch, input, new AbortController().signal, "claude-subscription");
    }
    const [normal, command] = readFileSync(join(cwd, "prompts"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(normal.prompt[1].text).toContain("Outline.md");
    expect(normal.prompt[1].text).not.toMatch(/Draft|sign-in|Unselected/);
    expect(command).toEqual({ loaded: true, prompt: [{ type: "text", text: "/usage" }] });
  });

  it("requires subscription confirmation for the bound agent before recording a session", async () => {
    const { send, log, cwd } = fixture("claude-subscription");
    await expect(send("api")).rejects.toThrow(/subscription/);
    expect((await log())?.some((event) => event.type === "agentSession")).toBe(false);
    expect(readFileSync(join(cwd, "events"), "utf8")).not.toContain("session/prompt");
  });

  it("restores a subscription session only on its own agent and protects its pending review", async () => {
    const agent = "claude-subscription";
    const { root, chat, host, send, log } = fixture(agent);
    await send("normal");
    expect(await listChats(root, host().sandboxId)).toMatchObject([{ id: chat, agent }]);
    expect((await openChat(root, chat, host()))?.chat.agent).toBe(agent);
    const before = await log();
    const launch = vi.fn();
    const next = { chat, scope: "", message: "Second" };
    await expect(
      runAcpTurn(root, host(), launch, next, new AbortController().signal, "claude-code"),
    ).rejects.toMatchObject({
      code: "conflict",
    });
    expect(launch).not.toHaveBeenCalled();
    expect(await log()).toEqual(before);
    expect(await send("normal", next.message)).toEqual({ reply: "Second" });
    expect((await log())?.filter((item) => item.type === "agentSession")).toHaveLength(1);
    const { id, setId, version, changes } = await host().review(chat);
    assert(setId);
    expect(changes.map((change) => change.path)).toEqual(["First.md", "Second.md"]);
    const discard = () => decideChat(root, host(), { id, setId, version, action: "discard" });
    await host().withAgentTurn(chat, async () => {
      await expect(discard()).rejects.toMatchObject({ code: "busy" });
    });
    await discard();
    expect((await host().review(chat)).changes).toEqual([]);
  });

  it("keeps the review and binding after an agent exit and an unavailable session", async () => {
    const { send, host, chat, root, log, cwd } = fixture();
    await expect(send("exit")).rejects.toThrow("connection failed");
    expect((await log())?.some((event) => event.type === "agentSession")).toBe(true);
    const staged = await host().review(chat);
    expect(staged.changes.map((change) => change.path)).toEqual(["Draft.md"]);
    await expect(send("loadError", "Second")).rejects.toThrow("reload");
    expect(readFileSync(join(cwd, "events"), "utf8").trim().split("\n").at(-1)).toBe("session/load");
    expect(await host().review(chat)).toEqual(staged);
    expect(existsSync(join(root, "Draft.md"))).toBe(false);
  });

  it("will not give a built-in thread to the subprocess", async () => {
    const { send, builtin, cwd, log } = fixture();
    await builtin();
    const before = await log();
    await expect(send("normal")).rejects.toMatchObject({ code: "conflict" });
    expect(await log()).toEqual(before);
    expect(existsSync(join(cwd, "events"))).toBe(false);
  });

  it("will not send an external thread to the built-in provider", async () => {
    const { send, builtin, run, log } = fixture();
    await send("normal");
    const before = await log();
    await expect(builtin()).rejects.toMatchObject({ code: "conflict" });
    expect(run).not.toHaveBeenCalled();
    expect(await log()).toEqual(before);
  });
});
