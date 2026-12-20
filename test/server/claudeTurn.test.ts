import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, expect, it, vi } from "vitest";
import { chatStore } from "../../src/server/chatStore.ts";
import { openChat, runChatTurn } from "../../src/server/chats.ts";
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
      { ...body, message },
      new AbortController().signal,
    );
  const run = vi.fn(async () => ({ reply: "Built in" }));
  const builtin = () => runChatTurn(root, body, run, { sandboxId: host().sandboxId, title: async () => undefined });
  const log = () => chatStore().read(host().spaceId, chat);
  return { root, cwd, host, chat, send, builtin, run, log };
}

describe("a Claude Code thread", () => {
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
