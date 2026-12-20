import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createClaudeAcpAdapter } from "../../src/server/workArea/acpAdapter.ts";
import { createAgentHost } from "../../src/server/workArea/agentHost.ts";
import { createWorkingTree, emptyTree } from "../../src/server/workArea/workingTree.ts";

import { tempDir } from "../support/isolation.ts";

function fixture(mode: string, remember?: (id: string) => Promise<void>) {
  const cwd = tempDir("pragma-acp-");
  const sessionCwd = join(cwd, "isolated");
  const adapter = createClaudeAcpAdapter(
    {
      executable: mode === "missing" ? join(cwd, "missing") : process.execPath,
      args: [join(import.meta.dirname, "../support/acpStandIn.ts"), mode, sessionCwd],
      env: {},
      cwd,
      sessionCwd,
      timeoutMs: mode === "stall" ? 500 : 3500,
    },
    remember,
  );
  const backend = createWorkingTree(new Map(), emptyTree("space"));
  const thread = backend.thread("thread");
  const set = backend.begin(thread);
  const host = createAgentHost(backend, thread, adapter);
  const controller = new AbortController();
  const chunks: string[] = [];
  const send = (prompt = "First") =>
    host.prompt({
      prompt,
      turnId: prompt,
      signal: controller.signal,
      grants: () => ({ read: [""], edit: mode === "readonly" ? undefined : [""] }),
      progress(text) {
        chunks.push(text);
        if (mode === "cancel") controller.abort();
      },
    });
  const events = () => readFileSync(join(cwd, "events"), "utf8").trim().split("\n");
  return { send, events, chunks, backend, operations: () => backend.review(set).operations };
}

const first = ["initialize", "session/new", "session/prompt"];
const completed = { status: "completed", sessionId: "agent-session" };

describe("Claude ACP over stdio", () => {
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
    expect(operations().map((op) => [op.turnId, op.changes[0].path])).toEqual([
      ["First", "First.md"],
      ["Second", "Second.md"],
    ]);
    expect(backend.working().stat("Replay.md")).toBeUndefined();
    expect(backend.kept().stat("First.md")).toBeUndefined();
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

  it("cancels an active prompt and drops late updates", async () => {
    const { send, events, chunks } = fixture("cancel");
    expect(await send()).toEqual({ status: "cancelled", sessionId: completed.sessionId });
    expect(events()).toEqual([...first, "session/cancel"]);
    expect(chunks).toEqual(["First"]);
  });

  it("bounds a turn when the agent ignores cancellation", async () => {
    const { send } = fixture("stall");
    expect(await send()).toMatchObject({ status: "failed", reason: expect.stringMatching(/timed out/) });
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
