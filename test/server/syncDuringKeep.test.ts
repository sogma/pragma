import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assert, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import * as hostState from "../../src/config/hostStateFile.ts";
import { findSpaceId, globalSpaceStorageDir, loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import * as gitHandler from "../../src/server/gitHandler.ts";
import { createSpaceApiRoutes } from "../../src/server/routes.ts";
import { createEditorSandbox } from "../../src/server/workArea/editorSandbox.ts";
import { openSandboxBackend } from "../../src/server/workArea/sandboxBackend.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";
import type { SandboxTask } from "../support/sandboxWorker.ts";

// Each test runs many git commands and a second process, slow to start on
// Windows and on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const names = ["Cast.md", "Scene.md"];
const allow = () => undefined;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

beforeEach(() => {
  isolateConfig();
  // simple-git drops GIT_CONFIG_GLOBAL but keeps HOME, so a contributor's own
  // git config stays out of the test.
  const { HOME, XDG_CONFIG_HOME } = process.env;
  process.env.HOME = process.env.XDG_CONFIG_HOME = tempDir("pragma-git-home-");
  onTestFinished(() => {
    for (const [key, value] of Object.entries({ HOME, XDG_CONFIG_HOME })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
});

/** A trusted space, pushed to its remote, whose thread waits to rename Mara
 * in two files. */
async function fixture() {
  const spaceRoot = tempSpace();
  const config = loadGlobalConfig();
  const spaceId = findSpaceId(config, spaceRoot);
  assert(spaceId);
  saveGlobalConfig({
    ...config,
    spaces: { ...config.spaces, [spaceId]: { ...config.spaces?.[spaceId], path: spaceRoot, trusted: true } },
  });
  const remote = tempDir("pragma-git-remote-");
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(spaceRoot, "init", "-q", "-b", "main");
  git(spaceRoot, "config", "user.name", "t");
  git(spaceRoot, "config", "user.email", "t@t");
  git(spaceRoot, "remote", "add", "origin", remote);
  for (const name of names) writeFileSync(path.join(spaceRoot, name), "Mara");
  git(spaceRoot, "add", ".");
  git(spaceRoot, "commit", "-qm", "init");
  git(spaceRoot, "push", "-q", "-u", "origin", "main");

  const options = { spaceId, spaceRoot };
  const area = await openSandboxBackend(options);
  const set = area.begin(area.thread("a".repeat(32)));
  const edits = names.map((name) => {
    const entry = area.working().stat(name);
    assert(entry);
    return { kind: "replace", path: name, expected: entry.revision, content: "Mira" } as const;
  });
  await area.stage({ set, turnId: "turn", callId: "rename" }, edits, allow);
  const app = createSpaceApiRoutes(spaceRoot, undefined, { editorSandbox: true, ownMachine: true });
  const post = (action: string, body?: object) =>
    app.request(`/api/git/${action}`, { method: "POST", ...(body && { body: JSON.stringify(body) }) });
  return {
    area,
    spaceRoot,
    options,
    review: area.review(set),
    post,
    onDisk: () => names.map((name) => readFileSync(path.join(spaceRoot, name), "utf8")),
    committed: (repo = spaceRoot) => names.map((name) => git(repo, "show", `main:${name}`)),
    remote,
  };
}

/** Keeps the review in a process that dies the `step`th time it reaches
 * `boundary`. */
async function dieKeeping({ options, review }: Awaited<ReturnType<typeof fixture>>, boundary: string, step: number) {
  const task: SandboxTask = { action: "keep", boundary, step, review };
  const worker = new URL("../support/sandboxWorker.ts", import.meta.url);
  const child = fork(worker, [JSON.stringify(options), JSON.stringify(task)], { execArgv: [] });
  expect(await once(child, "exit")).toEqual([0, null]);
}

describe("git while a Keep is unfinished", () => {
  it.each([
    ["intent", 1],
    ["applied", 1],
    ["progress", 1],
    ["applied", 2],
    ["progress", 2],
    ["decided", 1],
  ] as const)("syncs the whole rename after the process died at %s %i", async (boundary, step) => {
    const space = await fixture();
    await dieKeeping(space, boundary, step);
    const response = await space.post("sync");
    expect(response.status, await response.clone().text()).toBe(200);
    expect(space.onDisk()).toEqual(["Mira", "Mira"]);
    expect(space.committed(space.remote)).toEqual(["Mira", "Mira"]);
    expect((await openSandboxBackend(space.options)).pendingReview("a".repeat(32))).toBeUndefined();
  });

  it("commits the whole rename, and finishes it before a pull", async () => {
    const committing = await fixture();
    await dieKeeping(committing, "applied", 1);
    expect((await committing.post("commit", { message: "Rename" })).status).toBe(200);
    expect(committing.committed()).toEqual(["Mira", "Mira"]);
    const pulling = await fixture();
    await dieKeeping(pulling, "applied", 1);
    expect((await pulling.post("pull")).status).toBe(200);
    expect(pulling.onDisk()).toEqual(["Mira", "Mira"]);
  });

  it("syncs the original pair when the Keep can only be undone", async () => {
    const space = await fixture();
    await dieKeeping(space, "applied", 1);
    writeFileSync(path.join(space.spaceRoot, "Scene.md"), "By hand");
    expect((await space.post("sync")).status).toBe(200);
    expect(space.committed(space.remote)).toEqual(["Mara", "By hand"]);
  });

  it("copies the files again when a Keep lands during the copy", async () => {
    const { area, review, spaceRoot, onDisk } = await fixture();
    const copies: string[][] = [];
    await createEditorSandbox(spaceRoot)?.wholeKeeps(async () => {
      if (!copies.length) await area.decide(review, "keep", allow);
      copies.push(onDisk());
    });
    expect(copies).toHaveLength(2);
    expect(copies[1]).toEqual(["Mira", "Mira"]);
  });

  it("waits for a Keep that is still writing", async () => {
    const { options, spaceRoot, post, committed, remote } = await fixture();
    // The store resolves macOS's /var and /tmp links before requesting the lock.
    const storage = realpathSync.native(globalSpaceStorageDir(options.spaceId));
    const { withHostStateLock } = hostState;
    const sync = vi.spyOn(gitHandler, "syncAll");
    onTestFinished(() => sync.mockRestore());
    const { syncing, before } = await withHostStateLock(storage, async () => {
      writeFileSync(path.join(spaceRoot, names[0]), "Mira");
      const queued = Promise.withResolvers<void>();
      const lock = vi.spyOn(hostState, "withHostStateLock").mockImplementation((file, run) => {
        const pending = withHostStateLock(file, run);
        if (file === storage) queued.resolve();
        return pending;
      });
      onTestFinished(() => lock.mockRestore());
      const syncing = post("sync");
      // A later lock protects the copy too, so check that even Git status
      // waits. Race the response so a missing lock cannot hang the test.
      await Promise.race([queued.promise, syncing]);
      const before = { syncs: sync.mock.calls.length, files: committed() };
      writeFileSync(path.join(spaceRoot, names[1]), "Mira");
      return { syncing, before };
    });
    const response = await syncing;
    expect(response.status, await response.text()).toBe(200);
    expect(before).toEqual({ syncs: 0, files: ["Mara", "Mara"] });
    expect(sync).toHaveBeenCalledOnce();
    expect(committed(remote)).toEqual(["Mira", "Mira"]);
  });
});
