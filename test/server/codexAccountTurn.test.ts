import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, expect, it, vi } from "vitest";
import { chatStore } from "../../src/server/chatStore.ts";
import { listChats, openChat } from "../../src/server/chats.ts";
import type { AcpLaunch } from "../../src/server/workArea/acpAdapter.ts";
import { runAcpTurn } from "../../src/server/workArea/acpTurn.ts";
import { createEditorSandbox } from "../../src/server/workArea/editorSandbox.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";

const chat = "a".repeat(32);
const account = { id: "1".repeat(64), matches: async () => true };

function fixture() {
  isolateConfig();
  const root = tempSpace();
  const cwd = tempDir();
  const host = () => {
    const sandbox = createEditorSandbox(root);
    assert(sandbox);
    return sandbox;
  };
  const send = (id: string, codexAccount?: AcpLaunch["account"], message = "First") =>
    runAcpTurn(
      root,
      host(),
      async () => ({
        executable: process.execPath,
        args: [join(import.meta.dirname, "../support/acpStandIn.ts"), "codex", cwd],
        cwd,
        sessionCwd: cwd,
        env: {},
        timeoutMs: 3500,
        account: codexAccount,
      }),
      { chat: id, scope: "", message, mode: "viewing" },
      new AbortController().signal,
      "codex",
    );
  const log = (id: string) => chatStore().read(host().spaceId, id);
  const path = join(cwd, "events");
  const events = () => (existsSync(path) ? readFileSync(path, "utf8").trim().split("\n") : []);
  return { root, host, send, log, events };
}

describe("a Codex account thread", () => {
  it("uses a different private binding in each chat for the same account", async () => {
    const { root, host, send, log } = fixture();
    const other = "b".repeat(32);
    const bindings = new Set<string>();
    const privateData = /codex-account|agent-session|[0-9a-f]{64}|private@example/;
    for (const id of [chat, other]) {
      expect(await send(id, account)).toEqual({ reply: "First" });
      const saved = await log(id);
      const binding = saved?.find((event) => event.type === "created")?.agent;
      assert(binding);
      expect(binding).toMatch(/^codex-account:[0-9a-f]{64}$/);
      expect(JSON.stringify(saved)).not.toContain(account.id);
      bindings.add(binding);
      const opened = await openChat(root, id, host());
      expect(opened?.chat.id).toBe(id);
      expect(opened?.chat.agent).toBe("codex");
      expect(JSON.stringify(opened)).not.toMatch(privateData);
    }
    expect(bindings.size).toBe(2);
    const summaries = await listChats(root, host().sandboxId);
    expect(summaries).toHaveLength(2);
    expect(summaries.map((summary) => summary.agent)).toEqual(["codex", "codex"]);
    expect(JSON.stringify(summaries)).not.toMatch(privateData);
  });

  it("rejects another account and generic Codex before recording, loading or approving anything", async () => {
    const { send, log, events } = fixture();
    await send(chat, account);
    const before = await log(chat);
    const calls = events();
    const matches = vi.fn(async () => true);
    for (const other of [{ id: "2".repeat(64), matches }, undefined]) {
      await expect(send(chat, other, "Blocked")).rejects.toMatchObject({ code: "conflict" });
      expect(await log(chat)).toEqual(before);
      expect(events()).toEqual(calls);
    }
    expect(matches).not.toHaveBeenCalled();
    expect(await send(chat, account, "Second")).toEqual({ reply: "Second" });
    expect(events().filter((call) => ["session/new", "session/load", "allow"].includes(call))).toEqual([
      "session/new",
      "allow",
      "session/load",
      "allow",
    ]);
    expect((await log(chat))?.filter((event) => event.type === "agentSession")).toHaveLength(1);
  });

  it("does not attach an account to an existing generic Codex session", async () => {
    const { send, log, events } = fixture();
    await send(chat);
    const before = await log(chat);
    const calls = events();
    await expect(send(chat, account, "Blocked")).rejects.toMatchObject({ code: "conflict" });
    expect(await log(chat)).toEqual(before);
    expect(events()).toEqual(calls);
  });

  it("refuses a missing or malformed account ID before starting a thread", async () => {
    const { send, log, events } = fixture();
    for (const id of [undefined, "", "1".repeat(63), "g".repeat(64), [account.id]]) {
      await expect(send(chat, { ...account, id } as typeof account)).rejects.toMatchObject({ code: "denied" });
    }
    expect(await log(chat)).toBeUndefined();
    expect(events()).toEqual([]);
  });
});
