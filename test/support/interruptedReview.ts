import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SpaceChangesResponse, ThreadLogResponse, ThreadReviewResponse } from "../../src/protocol/api.ts";
import type { AcpHost } from "../../src/server/routes/shared.ts";
import { createSpaceApiRoutes, type SpaceApp } from "../../src/server/routes.ts";
import { threadStore } from "../../src/server/threadStore.ts";
import { registeredSpaceId } from "../../src/server/threads.ts";
import type { EditorSandbox } from "../../src/server/workArea/editorSandbox.ts";
import type { Receipt } from "../../src/server/workArea/stagingBackend.ts";

export const interruptedThreads = ["d".repeat(32), "e".repeat(32)];
const scope = "Project";
const extra = "Extra";
const brief = "Project/Brief.md";

// Pause after the tool accepted a full read and checked the grant, but
// before the write takes the lock. Even a disconnected MCP client can
// leave the host finishing a write, so wait for its actual outcome.
function pauseWrite(launcher: AcpHost, path: string) {
  const reached = Promise.withResolvers<{ write: Promise<Receipt> }>();
  const resume = Promise.withResolvers<void>();
  const wrap = (host: EditorSandbox): EditorSandbox => ({
    ...host,
    async backend(check) {
      const backend = await host.backend(check);
      return {
        ...backend,
        stage(call, changes, authorize) {
          if (!changes.some((change) => change.path === path)) return backend.stage(call, changes, authorize);
          const write = resume.promise.then(() => backend.stage(call, changes, authorize));
          reached.resolve({ write });
          return write;
        },
      };
    },
  });
  const host: AcpHost = {
    ...launcher,
    run: (root, host, input, signal) => launcher.run(root, wrap(host), input, signal),
  };
  async function waitForWrite(pending: Promise<Response>) {
    const first = await Promise.race([reached.promise, pending]);
    if (first instanceof Response) assert.fail(`Turn ended before the second write: ${first.status}`);
    return first;
  }
  return { host, waitForWrite, resume: resume.resolve };
}

async function get<T>(app: SpaceApp, path: string): Promise<T> {
  const response = await app.request(`/api/${path}`);
  assert.equal(response.status, 200, path);
  return response.json();
}

async function post(app: SpaceApp, path: string, body: object, signal = AbortSignal.timeout(45_000)) {
  return app.request(`/api/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
}

function mount(root: string, agent: "claude-code" | "codex", host: AcpHost) {
  return createSpaceApiRoutes(root, undefined, {
    ownMachine: true,
    editorSandbox: true,
    [agent === "codex" ? "codex" : "claudeCode"]: host,
  });
}

async function checkPartialTurn(app: SpaceApp, id: string) {
  const { turns } = await get<SpaceChangesResponse>(app, "space/changes");
  assert.equal(turns?.length, 1);
  assert.equal(turns[0].thread, id);
  assert.equal(turns[0].read, 2);
  assert.equal(turns[0].staged, 1);
  const running = await get<ThreadLogResponse>(app, `threads/open?id=${id}`);
  assert.equal(running.agentBusy, true);
  assert.equal(running.entries.at(-1)?.kind, "asked");
  assert(!running.entries.some((entry) => entry.kind === "asked" && entry.interrupted));
  return turns[0];
}

export async function verifyHostExit(
  root: string,
  agent: "claude-code" | "codex",
  launcher: AcpHost,
  model: { requests: readonly unknown[]; prepare(paths: readonly string[], viewing: boolean): void },
  exit?: () => never,
) {
  const id = "f".repeat(32);
  const first = "One.md";
  const second = "Two.md";
  const snapshot = join(dirname(root), "before-exit.json");
  const app = mount(root, agent, launcher);
  const open = () => get<ThreadLogResponse>(app, `threads/open?id=${id}`);
  const review = () => get<ThreadReviewResponse>(app, `threads/review?id=${id}`);
  const events = () => threadStore().read(registeredSpaceId(root), id);
  const input = { agent, thread: id, scope: "" };
  if (exit) {
    for (const path of [first, second]) writeFileSync(join(root, path), "Mara");
    const paused = pauseWrite(launcher, second);
    model.prepare([first, second], false);
    const pending = post(mount(root, agent, paused.host), "chat", {
      ...input,
      mode: "suggesting",
      message: "Rename Mara in both notes.",
    });
    await paused.waitForWrite(pending);
    await checkPartialTurn(app, id);
    const saved = await review();
    assert.deepEqual(
      saved.changes.map((change) => change.path),
      [first],
    );
    writeFileSync(snapshot, JSON.stringify({ saved, log: await events() }), { flag: "wx" });
    exit();
  }

  const { entries, thread, agentBusy } = await open();
  assert.equal(thread.agent, agent);
  assert.equal(agentBusy, undefined);
  assert.deepEqual(entries, [{ kind: "asked", text: "Rename Mara in both notes.", interrupted: true }]);
  assert.deepEqual((await get<SpaceChangesResponse>(app, "space/changes")).turns, []);
  const saved = await review();
  const log = await events();
  assert.deepEqual({ saved, log }, JSON.parse(readFileSync(snapshot, "utf8")));
  assert.deepEqual(
    log?.map((event) => event.type),
    ["created", "asked", "agentSession"],
  );
  assert.deepEqual(saved.changes, [
    { kind: "edit", path: first, before: "Mara", after: "Mira", actors: ["assistant"] },
  ]);
  for (const path of [first, second]) assert.equal(readFileSync(join(root, path), "utf8"), "Mara");

  assert.equal(model.requests.length, 0, "Recovery sent a prompt");
  model.prepare([first], true);
  const response = await post(app, "chat", { ...input, mode: "viewing", message: "Read One.md." });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reply: "Confirmed." });
  const reopened = await open();
  assert.equal(reopened.agentBusy, undefined);
  assert.deepEqual(reopened.entries, [
    ...entries,
    { kind: "asked", text: "Read One.md." },
    { kind: "answered", reply: "Confirmed." },
  ]);
  assert.deepEqual(
    (await events())?.map((event) => event.type),
    ["created", "asked", "agentSession", "asked", "answered"],
  );
  assert.deepEqual(await review(), saved);
  const keep = await post(app, "threads/review", {
    id,
    setId: saved.setId,
    version: saved.version,
    action: "keep",
    outside: [],
  });
  assert.equal(keep.status, 204);
  assert.equal(readFileSync(join(root, first), "utf8"), "Mira");
  assert.equal(readFileSync(join(root, second), "utf8"), "Mara");
  assert.deepEqual((await review()).changes, []);
}

export async function verifyInterruptedReview(
  root: string,
  start: boolean,
  agent: "claude-code" | "codex",
  launcher: AcpHost,
  prepare: (paths: readonly string[], viewing: boolean) => void,
) {
  if (start) {
    for (const folder of [scope, extra]) {
      mkdirSync(join(root, folder));
      writeFileSync(join(root, folder, "AGENTS.md"), "---\npragma:\n---\n");
      for (const file of ["One.md", "Two.md"]) writeFileSync(join(root, folder, file), "Mara");
    }
    writeFileSync(join(root, brief), "Read the project notes.");
  }
  for (const id of interruptedThreads) {
    const revoke = id === interruptedThreads[0];
    const folder = revoke ? extra : scope;
    const first = `${folder}/One.md`;
    const second = `${folder}/Two.md`;
    const observer = mount(root, agent, launcher);
    const review = () => get<ThreadReviewResponse>(observer, `threads/review?id=${id}`);
    const open = () => get<ThreadLogResponse>(observer, `threads/open?id=${id}`);
    const allow = async (allow: boolean) => {
      const response = await post(observer, "threads/allow", { id, folder, allow });
      assert.equal(response.status, 200);
    };
    const decide = async ({ setId, version }: ThreadReviewResponse, action: "keep" | "discard", status: number) => {
      const result = await post(observer, "threads/review", { id, setId, version, action, outside: [] });
      assert.equal(result.status, status);
    };
    async function read(path: string) {
      prepare([path], true);
      const response = await post(observer, "chat", {
        agent,
        thread: id,
        scope,
        mode: "viewing",
        message: `Read ${path}`,
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { reply: "Confirmed." });
    }
    if (start) {
      if (revoke) {
        await read(brief);
        await allow(true);
      }
      const paused = pauseWrite(launcher, second);
      const editor = mount(root, agent, paused.host);
      prepare([first, second], false);
      const pending = post(editor, "chat", {
        agent,
        thread: id,
        scope,
        mode: "suggesting",
        message: `Rename Mara in both notes in ${folder}.`,
      });
      const { write } = await paused.waitForWrite(pending);
      try {
        const { thread, turn } = await checkPartialTurn(observer, id);
        const partial = await review();
        assert.deepEqual(
          partial.changes.map((change) => change.path),
          [first],
        );
        await decide(partial, "keep", 409);
        await decide(partial, "discard", 409);
        if (revoke) await allow(false);
        else assert.equal((await post(observer, "threads/stop", { thread, turn })).status, 204);
      } finally {
        paused.resume();
      }
      const response = await pending;
      await assert.rejects(write, { code: revoke ? "unavailable" : "denied" });
      assert.equal(response.status, revoke ? 200 : 409);
      if (revoke) assert.deepEqual(await response.json(), { reply: "Access withdrawn." });
      else assert.equal(await response.text(), "The agent turn was cancelled.");
    }

    const saved = await review();
    assert.deepEqual(saved.changes, [
      {
        kind: "edit",
        path: first,
        before: "Mara",
        after: "Mira",
        actors: ["assistant"],
        // The folder was taken back, so the change is no longer the thread's
        // own to make.
        ...(revoke && { outside: folder }),
      },
    ]);
    assert.equal(readFileSync(join(root, first), "utf8"), "Mara");
    assert.equal(readFileSync(join(root, second), "utf8"), "Mara");
    assert.deepEqual((await get<SpaceChangesResponse>(observer, "space/changes")).turns, []);
    const { entries, thread, agentBusy } = await open();
    assert.equal(agentBusy, undefined);
    assert(!entries.some((entry) => entry.kind === "asked" && entry.interrupted));
    assert.deepEqual(thread.allowed ?? [], []);
    assert.deepEqual(
      entries.map((entry) => entry.kind),
      revoke ? ["asked", "answered", "asked", "answered"] : ["asked", "failed"],
    );
    if (!revoke) assert.deepEqual(entries.at(-1), { kind: "failed", message: "The agent turn was cancelled." });
    const sessions = async () => {
      const events = await threadStore().read(registeredSpaceId(root), id);
      return events?.filter((event) => event.type === "agentSession");
    };
    const binding = await sessions();
    assert.equal(binding?.length, 1);
    if (start) continue;

    await read(revoke ? brief : first);
    const reopened = await open();
    assert.deepEqual(reopened.entries.slice(0, -2), entries);
    assert.deepEqual(await review(), saved);
    assert.deepEqual(await sessions(), binding);
    if (revoke) {
      await decide(saved, "keep", 409);
      await decide(saved, "discard", 204);
    } else await decide(saved, "keep", 204);
    assert.equal(readFileSync(join(root, first), "utf8"), revoke ? "Mara" : "Mira");
    assert.equal(readFileSync(join(root, second), "utf8"), "Mara");
    assert.deepEqual((await review()).changes, []);
  }
}
