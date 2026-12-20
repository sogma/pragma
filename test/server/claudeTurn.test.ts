import { fork } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, expect, it, onTestFinished, vi } from "vitest";
import { globalSpaceStorageDir } from "../../src/config/loadConfig.ts";
import { chatStore } from "../../src/server/chatStore.ts";
import { deleteChat, openChat, runChatTurn } from "../../src/server/chats.ts";
import { forgetSpaceStorage } from "../../src/server/spaceStorage.ts";
import { runClaudeTurn } from "../../src/server/workArea/claudeTurn.ts";
import { createEditorSandbox } from "../../src/server/workArea/editorSandbox.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";

function fixture() {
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
    runClaudeTurn(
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
    );
  const run = vi.fn(async () => ({ reply: "Built in" }));
  const builtin = () => runChatTurn(root, body, run, { sandboxId: host().sandboxId, title: async () => undefined });
  const log = () => chatStore().read(host().spaceId, chat);
  return { root, cwd, host, chat, send, builtin, run, log };
}

describe("a Claude Code thread", () => {
  it("rejects competing turns and removal in a second process and releases the lease on process death", async () => {
    const { root, chat, host, send, log } = fixture();
    const { spaceId } = host();
    const child = fork(new URL("../support/claudeTurnHolder.ts", import.meta.url), [root, chat], { execArgv: [] });
    const exited = once(child, "exit");
    const stop = async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
    };
    onTestFinished(stop);
    const [event] = await Promise.race([once(child, "message"), exited]);
    expect(event).toBe("launching");
    const before = await log();
    expect(before?.map((event) => event.type)).toEqual(["created", "asked"]);
    await expect(send("normal", "Second")).rejects.toMatchObject({ code: "busy" });
    await expect(deleteChat(root, chat)).rejects.toMatchObject({ code: "busy" });
    await expect(forgetSpaceStorage(spaceId)).rejects.toMatchObject({ code: "busy" });
    expect(await log()).toEqual(before);
    await host().withAgentTurn("b".repeat(32), async () => {});
    await stop();
    expect(await send("readonly", "Retry")).toEqual({ reply: "Retry" });
    await deleteChat(root, chat);
    expect(await log()).toBeUndefined();
  });

  it("protects a first turn before its chat file exists without blocking the space", async () => {
    const { root, chat, host, send, log } = fixture();
    await host().withAgentTurn(chat, async () => {
      await expect(deleteChat(root, chat)).rejects.toMatchObject({ code: "busy" });
      await expect(send("normal")).rejects.toMatchObject({ code: "busy" });
      expect(await log()).toBeUndefined();
      await deleteChat(root, "b".repeat(32));
    });
  });

  it("does not record a prompt cancelled during lease acquisition", async () => {
    const { root, chat, host, log } = fixture();
    const stop = new AbortController();
    const launch = vi.fn();
    const pending = runClaudeTurn(root, host(), launch, { chat, scope: "", message: "First" }, stop.signal);
    stop.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(launch).not.toHaveBeenCalled();
    expect(await log()).toBeUndefined();
    await deleteChat(root, chat);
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

  it("does not create an agent lease for ordinary chats or their deletion", async () => {
    const { root, chat, host, builtin } = fixture();
    const leases = join(globalSpaceStorageDir(host().spaceId), "sandboxes", ".turns");
    await builtin();
    expect(existsSync(leases)).toBe(false);
    await deleteChat(root, chat);
    expect(existsSync(leases)).toBe(false);
  });

  it("keeps the session private and reloads it after reopening the host", async () => {
    const { send, log, host, root, chat, cwd } = fixture();
    expect(await send("normal")).toEqual({ reply: "First" });
    expect(await send("normal", "Second")).toEqual({ reply: "Second" });
    expect((await log())?.filter((event) => event.type === "agentSession")).toEqual([
      { type: "agentSession", at: expect.any(Number), sessionId: "agent-session" },
    ]);
    expect(JSON.stringify(await openChat(root, chat))).not.toContain("agent-session");
    expect(JSON.stringify(await log())).not.toContain("Bearer");
    expect((await host().review(chat)).paths).toEqual(["First.md", "Second.md"]);
    expect(readFileSync(join(cwd, "events"), "utf8").trim().split("\n")).toEqual([
      "initialize",
      "session/new",
      "session/prompt",
      "initialize",
      "session/load",
      "session/prompt",
    ]);
  });

  it("keeps the review and binding after an agent exit and an unavailable session", async () => {
    const { send, host, chat, root, log, cwd } = fixture();
    await expect(send("exit")).rejects.toThrow("connection failed");
    expect((await log())?.some((event) => event.type === "agentSession")).toBe(true);
    const staged = await host().review(chat);
    expect(staged.paths).toEqual(["Draft.md"]);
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
