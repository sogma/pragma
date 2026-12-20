import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { codexIdentity } from "../../src/cli/codexIdentity.ts";
import { tempDir } from "../support/isolation.ts";

const active = new AbortController().signal;
const answer = "send({ id: 2, result });";

async function probe(reply: string, signal = active, executable = process.execPath) {
  const fd = openSync(tempDir(), "r");
  const script = `
    import assert from "node:assert/strict";
    import { fstatSync, writeFileSync } from "node:fs";
    import { createInterface } from "node:readline";
    assert(fstatSync(3).isDirectory());
    assert.deepEqual(Object.keys(process.env), []);
    assert.deepEqual(process.argv.slice(1), ["/bin/codex", "app-server"]);
    const send = (message) => console.log(JSON.stringify(message));
    const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
    const read = async () => JSON.parse((await lines.next()).value);
    const init = await read();
    assert.equal(init.id, 1);
    assert.equal(init.method, "initialize");
    assert.equal(init.params.capabilities.experimentalApi, true);
    send({ id: 1, result: { userAgent: "fixture" } });
    send({ method: "configWarning", params: { summary: "private" }, emittedAtMs: 1700000000000 });
    assert.deepEqual(await read(), { method: "initialized", params: {} });
    assert.deepEqual(await read(), { id: 2, method: "accountSession/list", params: { refreshWorkspaceMetadata: false } });
    const login = {
      sessionId: "login", isActive: true, userId: "user", selectedWorkspaceAccountId: "workspace",
      email: "private@example.invalid"
    };
    const result = { activeSessionId: login.sessionId, sessions: [login] };
    ${reply}
  `;
  try {
    return await codexIdentity(executable, ["--input-type=module", "-e", script], fd, signal);
  } finally {
    closeSync(fd);
  }
}

describe.skipIf(process.platform !== "linux")("Codex account continuity", () => {
  it("binds the user and workspace across sign-ins without including login or display data", async () => {
    const digest = createHash("sha256")
      .update(JSON.stringify(["user", "workspace"]))
      .digest("hex");
    expect(await probe(answer)).toBe(digest);
    expect(await probe(`login.email = null; result.activeSessionId = login.sessionId = "new"; ${answer}`)).toBe(digest);
    expect(await probe(`login.userId = "another"; ${answer}`)).not.toBe(digest);
    expect(await probe(`login.selectedWorkspaceAccountId = "other"; ${answer}`)).not.toBe(digest);
  });

  it.each([
    "result.sessions = []",
    'result.sessions.push({ ...login, isActive: false, sessionId: "second" })',
    'result.activeSessionId = "other"',
    "delete result.activeSessionId",
    "login.isActive = false",
    "delete login.userId",
    'login.userId = "  "',
    "login.selectedWorkspaceAccountId = null",
    "login.selectedWorkspaceAccountId = 12",
    'login.selectedWorkspaceAccountId = ""',
  ])("rejects incomplete or ambiguous identities for %s", async (change) => {
    await expect(probe(`${change}; ${answer}`)).rejects.toMatchObject({ code: "denied" });
  });

  it.each([
    'send({ id: 2, error: { message: "private" } })',
    'send({ id: 2, error: { message: "private" }, result })',
    "send({ id: 3, result })",
    'console.log("private")',
    'process.stdout.write("private".repeat(100000))',
    'console.error("private"); process.exit(1)',
  ])("rejects protocol failures without leaking process output", async (script) => {
    const result = probe(script);
    await expect(result).rejects.toMatchObject({ code: "denied" });
    await expect(result).rejects.not.toThrow(/private/);
  });

  it("keeps launcher errors private", async () => {
    const executable = join(tempDir(), "missing");
    const result = probe(answer, active, executable);
    await expect(result).rejects.toMatchObject({ code: "denied" });
    await expect(result).rejects.not.toThrow(executable);
  });

  it("propagates cancellation before launch and while waiting for the account list", async () => {
    const stop = new Error("cancelled");
    await expect(probe(answer, AbortSignal.abort(stop))).rejects.toBe(stop);
    const controller = new AbortController();
    const waiting = join(tempDir(), "waiting");
    const result = probe(`writeFileSync(${JSON.stringify(waiting)}, "");`, controller.signal);
    await vi.waitFor(() => expect(existsSync(waiting)).toBe(true));
    controller.abort(stop);
    await expect(result).rejects.toBe(stop);
  });
});
