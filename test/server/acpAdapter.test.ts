import { closeSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type AcpAgent, type AcpLaunch, createAcpAdapter } from "../../src/server/workArea/acpAdapter.ts";
import { createAgentHost } from "../../src/server/workArea/agentHost.ts";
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
  const adapter = createAcpAdapter(
    agent,
    {
      ...options,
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

function accountFixture(mode: string, agent: "claude-subscription" | "codex", matches = async () => true) {
  const sessions: string[] = [];
  const test = fixture(
    mode,
    async (id) => {
      sessions.push(id);
    },
    agent,
    { account: { id: "a".repeat(64), matches } },
  );
  return { ...test, sessions };
}

const first = ["initialize", "session/new", "session/prompt"];
const completed = { status: "completed", sessionId: "agent-session" };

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
    expect(operations().map((op) => [op.turnId, op.changes[0].path])).toEqual([
      ["First", "First.md"],
      ["Second", "Second.md"],
    ]);
    expect(backend.working().stat("Replay.md")).toBeUndefined();
    expect(backend.kept().stat("First.md")).toBeUndefined();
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
