import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assert, describe, expect, it, onTestFinished } from "vitest";
import { withHostStateLock } from "../../src/config/hostStateFile.ts";
import { openSandboxBackend } from "../../src/server/workArea/sandboxBackend.ts";
import { type PendingSet, type SpaceFS, WorkAreaError } from "../../src/server/workArea/spaceFS.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";
import type { SandboxTask } from "../support/sandboxWorker.ts";

const allow = () => undefined;

function fixture(files: Record<string, string> = { "A.md": "original" }) {
  const hostDir = path.join(isolateConfig(), "host");
  const spaceRoot = tempDir();
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(spaceRoot, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return { spaceId: "spc_1234abcd", hostDir, spaceRoot };
}

function call(set: PendingSet, callId = "edit") {
  return { set, turnId: "turn", callId };
}

function revision(files: SpaceFS, address: string) {
  const entry = files.stat(address);
  assert(entry);
  return entry.revision;
}

function replace(files: SpaceFS, path: string, content: string) {
  return { kind: "replace", path, expected: revision(files, path), content } as const;
}

function worker(options: ReturnType<typeof fixture>, task: SandboxTask) {
  const script = new URL("../support/sandboxWorker.ts", import.meta.url);
  const child = fork(script, [JSON.stringify(options), JSON.stringify(task)], { execArgv: [] });
  const exited = once(child, "exit").then(([code]) => code as number | null);
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  });
  return { child, exited };
}

async function race(options: ReturnType<typeof fixture>, first: PendingSet, second: PendingSet, expected: string) {
  const writers = [first, second].map((set, index) =>
    worker(options, { action: "race", set, path: "A.md", writer: index === 0 ? "first" : "second" }),
  );
  const ready = await Promise.all(
    writers.map(({ child, exited }) => Promise.race([once(child, "message").then(([stamp]) => stamp), exited])),
  );
  expect(ready).toEqual([expected, expected]);
  for (const { child } of writers) child.send("start");
  return Promise.all(writers.map(({ exited }) => exited));
}

describe("the shared sandbox log", () => {
  it("rechecks access and recognizes exactly one request after restart", async () => {
    const options = fixture();
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    const edits = [replace(area.working(), "A.md", "revised")];
    const receipt = await area.stage(call(set), edits, allow);
    const reopened = await openSandboxBackend(options);
    expect(reopened.begin(reopened.thread("A"))).toEqual(set);
    const deny = () => {
      throw new WorkAreaError("denied", "Revoked");
    };
    await expect(reopened.stage(call(set), edits, deny)).rejects.toMatchObject({ code: "denied" });
    await expect(reopened.stage(call(set), edits, allow)).resolves.toEqual(receipt);
    const different = [{ ...edits[0], content: "different" }];
    await expect(reopened.stage(call(set), different, allow)).rejects.toMatchObject({ code: "conflict" });
    expect(reopened.review(set).operations).toHaveLength(1);
    expect(reopened.working().readText("A.md")).toBe("revised");
    expect(readFileSync(path.join(options.spaceRoot, "A.md"), "utf8")).toBe("original");
  });

  it("replays two variants of the same path and blocks the second Keep against a changed base", async () => {
    const options = { ...fixture(), sandboxIds: ["alternate"] };
    const first = await openSandboxBackend(options);
    const second = await openSandboxBackend(options);
    const a = first.begin(first.thread("A"));
    const b = second.begin(second.thread("B", "alternate"));
    await Promise.all([
      first.stage(call(a), [replace(first.working(), "A.md", "one")], allow),
      second.stage(call(b), [replace(second.working("alternate"), "A.md", "two")], allow),
    ]);
    const both = await openSandboxBackend(options);
    expect(both.working().readText("A.md")).toBe("one");
    expect(both.working("alternate").readText("A.md")).toBe("two");
    const review = both.review(b);
    await both.decide(both.review(a), "keep", allow);
    const reopened = await openSandboxBackend(options);
    await expect(reopened.decide(review, "keep", allow)).rejects.toMatchObject({ code: "conflict" });
    expect(reopened.kept().readText("A.md")).toBe("one");
    expect(reopened.working("alternate").readText("A.md")).toBe("two");
  });

  it("rechecks the kept base and retains an overwritten manual version across Discard and restart", async () => {
    const options = fixture();
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    await area.stage(call(set), [replace(area.working(), "A.md", "pending")], allow);
    await area.save("default", "A.md", revision(area.working(), "A.md"), "manual");
    await area.stage(call(set, "again"), [replace(area.working(), "A.md", "revised")], allow);
    const review = area.review(set);
    writeFileSync(path.join(options.spaceRoot, "A.md"), "external");
    const reopened = await openSandboxBackend(options);
    await expect(reopened.decide(review, "keep", allow)).rejects.toMatchObject({ code: "conflict" });
    expect(await worker(options, { action: "discard", boundary: "decided", review }).exited).toBe(0);
    const finished = await openSandboxBackend(options);
    expect(finished.recoveries()).toMatchObject([{ path: "A.md" }]);
    expect(finished.recoveries().map((entry) => Buffer.from(finished.readVersion(entry)).toString())).toEqual([
      "manual",
    ]);
    expect(finished.working().readText("A.md")).toBe("external");
    expect(finished.begin(finished.thread("A")).setId).not.toBe(set.setId);
  });

  it("invalidates pending views on a kept edit and again on the next staged edit", async () => {
    const options = fixture({ "A.md": "original", "B.md": "other" });
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    await area.stage(call(set), [replace(area.working(), "A.md", "pending")], allow);
    const pinned = area.working();
    const priorReview = area.reviewView(set);
    writeFileSync(path.join(options.spaceRoot, "B.md"), "external");
    await area.refresh();
    const updated = area.working();
    expect(pinned.readText("B.md")).toBe("other");
    expect(updated.readText("B.md")).toBe("external");
    expect(updated.version).toBeGreaterThan(pinned.version);
    expect(area.reviewView(set).version).toBeGreaterThan(priorReview.version);
    await area.refresh();
    expect(area.working().version).toBe(updated.version);
    await area.stage(call(set, "next"), [replace(updated, "A.md", "revised")], allow);
    expect(area.working().version).toBeGreaterThan(updated.version);
  });

  it("replays an outstanding job, then its settlement and binary result together", async () => {
    const options = fixture();
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    const job = { ...call(set), jobId: "job", path: "image.png", inputs: "request" };
    await area.reserveJob(job, allow);
    const waiting = area.review(set);
    const resumed = await openSandboxBackend(options);
    expect(resumed.review(set).jobs).toEqual([job]);
    await expect(resumed.decide(waiting, "keep", allow)).rejects.toMatchObject({ code: "busy" });
    const bytes = new Uint8Array([0, 255, 128, 1]);
    await resumed.settleJob(job, bytes, allow);
    const ready = await openSandboxBackend(options);
    expect(ready.review(set)).toMatchObject({ jobs: [], operations: [{ actor: "job", jobId: "job" }] });
    await expect(ready.decide(waiting, "keep", allow)).rejects.toMatchObject({ code: "conflict" });
    expect(ready.working().readBytes(job.path)).toEqual(bytes);
    await ready.decide(ready.review(set), "keep", allow);
    const finished = await openSandboxBackend(options);
    expect(finished.kept().readBytes(job.path)).toEqual(bytes);
    await expect(finished.settleJob(job, bytes, allow)).rejects.toMatchObject({ code: "closed" });
  });

  it("repairs an incomplete tail before the next append and rejects a complete invalid record", async () => {
    const options = fixture();
    const log = path.join(options.hostDir, "sandboxes", "changes.jsonl");
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    await area.stage(call(set), [replace(area.working(), "A.md", "first")], allow);
    appendFileSync(log, '{"torn":');
    const reopened = await openSandboxBackend(options);
    expect(reopened.working().readText("A.md")).toBe("first");
    await reopened.stage(call(set, "next"), [replace(reopened.working(), "A.md", "second")], allow);
    expect((await openSandboxBackend(options)).working().readText("A.md")).toBe("second");
    appendFileSync(log, '{"torn":\n');
    const damaged = readFileSync(log, "utf8");
    await expect(openSandboxBackend(options)).rejects.toMatchObject({ code: "storage" });
    expect(readFileSync(log, "utf8")).toBe(damaged);
  });

  it("rejects a committed entry redirected outside its root before rebuilding copies", async () => {
    const options = fixture();
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    await area.stage(call(set), [replace(area.working(), "A.md", "pending")], allow);
    const log = path.join(options.hostDir, "sandboxes", "changes.jsonl");
    const original = readFileSync(log, "utf8");
    const redirected = original.replaceAll('"A.md"', '"../escaped.md"');
    expect(redirected).not.toBe(original);
    writeFileSync(log, redirected);
    await expect(openSandboxBackend(options)).rejects.toMatchObject({ code: "storage" });
    expect(readFileSync(log, "utf8")).toBe(redirected);
  });

  it("rejects an unrepresentable name before committing any part of the operation", async () => {
    const options = fixture();
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    const edits = [
      replace(area.working(), "A.md", "pending"),
      { kind: "create", path: "CON.md", content: "reserved" },
    ] as const;
    await expect(area.stage(call(set), edits, allow)).rejects.toMatchObject({ code: "invalid" });
    const reopened = await openSandboxBackend(options);
    expect(reopened.working().readText("A.md")).toBe("original");
    expect(reopened.working().stat("CON.md")).toBeUndefined();
  });
});

describe("separate sandbox processes", () => {
  it("lets one writer win on the same revision and pins old readers until refresh", async () => {
    const options = fixture();
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    await area.stage(call(set), [replace(area.working(), "A.md", "seed")], allow);
    const before = area.working();
    const statuses = await race(options, set, set, revision(before, "A.md"));
    expect([...statuses].sort()).toEqual([0, 2]);
    const winner = statuses[0] === 0 ? "first" : "second";
    expect(area.working().readText("A.md")).toBe("seed");
    await area.refresh();
    expect(before.readText("A.md")).toBe("seed");
    expect(area.working().readText("A.md")).toBe(winner);
    const reopened = await openSandboxBackend(options);
    expect(reopened.review(set).operations.map((op) => op.callId)).toEqual(["edit", winner]);
    expect(reopened.working().readText("A.md")).toBe(winner);
    expect(reopened.kept().readText("A.md")).toBe("original");
  });

  it("preserves simultaneous writes to the same path in different sandboxes on replay", async () => {
    const options = { ...fixture(), sandboxIds: ["alternate"] };
    const area = await openSandboxBackend(options);
    const a = area.begin(area.thread("A"));
    const b = area.begin(area.thread("B", "alternate"));
    for (const set of [a, b]) {
      await area.stage(call(set), [{ kind: "create", path: "Seed.md", content: set.threadId }], allow);
    }
    expect(await race(options, a, b, revision(area.kept(), "A.md"))).toEqual([0, 0]);
    const reopened = await openSandboxBackend(options);
    for (const [set, writer] of [
      [a, "first"],
      [b, "second"],
    ] as const) {
      const view = reopened.working(set.sandboxId);
      expect(view.readText("Seed.md")).toBe(set.threadId);
      expect(view.readText("A.md")).toBe(writer);
      expect(reopened.review(set).operations.map((op) => op.callId)).toEqual(["edit", writer]);
    }
    expect(reopened.kept().readText("A.md")).toBe("original");
  });

  it.each(["prepared", "committed", "materialized"])(
    "recovers a move and rewrite after exit at %s",
    async (boundary) => {
      const options = fixture({ "Notes/Cast.md": "Mara", "Index.md": "[[Notes/Cast]]" });
      const area = await openSandboxBackend(options);
      const set = area.begin(area.thread("A"));
      await area.stage(call(set), [replace(area.working(), "Notes/Cast.md", "Mira")], allow);
      const edits = [
        { kind: "move", path: "Notes", to: "Draft", expected: revision(area.working(), "Notes") },
        replace(area.working(), "Index.md", "[[Draft/Cast]]"),
      ] as const;
      const move = call(set, "move");
      expect(await worker(options, { action: "stage", boundary, call: move, edits }).exited).toBe(0);
      const reopened = await openSandboxBackend(options);
      const folder = boundary === "prepared" ? "Notes" : "Draft";
      const beforeRetry = reopened.review(set);
      expect(beforeRetry.operations).toHaveLength(boundary === "prepared" ? 1 : 2);
      expect(reopened.working().readText(`${folder}/Cast.md`)).toBe("Mira");
      expect(reopened.working().stat(folder === "Notes" ? "Draft" : "Notes")).toBeUndefined();
      expect(reopened.working().readText("Index.md")).toBe(`[[${folder}/Cast]]`);
      const receipt = await reopened.stage(move, edits, allow);
      if (boundary !== "prepared") expect(receipt.operationId).toBe(beforeRetry.operations[1].operationId);
      expect(reopened.review(set).operations).toHaveLength(2);
      expect(reopened.working().readText("Draft/Cast.md")).toBe("Mira");
      expect(reopened.kept().readText("Notes/Cast.md")).toBe("Mara");
    },
  );

  it.each([
    ["intent", 1],
    ["applied", 1],
    ["progress", 1],
    ["applied", 2],
    ["progress", 2],
    ["decided", 1],
  ] as const)("finishes a two-file Keep after exit at %s, step %i", async (boundary, step) => {
    const options = fixture({ "A.md": "original", "B.md": "other" });
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    await area.stage(
      call(set),
      [replace(area.working(), "A.md", "one"), replace(area.working(), "B.md", "two")],
      allow,
    );
    const review = area.review(set);
    expect(await worker(options, { action: "keep", boundary, step, review }).exited).toBe(0);
    const changed = ["A.md", "B.md"].filter((name) => {
      const current = readFileSync(path.join(options.spaceRoot, name), "utf8");
      return current === (name === "A.md" ? "one" : "two");
    });
    expect(changed).toHaveLength(boundary === "intent" ? 0 : boundary === "decided" ? 2 : step);
    const resumed = await openSandboxBackend(options);
    expect(resumed.kept().readText("A.md")).toBe("one");
    expect(resumed.kept().readText("B.md")).toBe("two");
    const reopened = await openSandboxBackend(options);
    await expect(reopened.decide(review, "keep", allow)).rejects.toMatchObject({ code: "closed" });
    expect(readFileSync(path.join(options.spaceRoot, "A.md"), "utf8")).toBe("one");
    expect(readFileSync(path.join(options.spaceRoot, "B.md"), "utf8")).toBe("two");
  });

  it.each(["applied", "progress"])("protects an external save after exit at %s", async (boundary) => {
    const options = fixture();
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    await area.stage(call(set), [replace(area.working(), "A.md", "pending")], allow);
    const review = area.review(set);
    expect(await worker(options, { action: "keep", boundary, step: 1, review }).exited).toBe(0);
    const file = path.join(options.spaceRoot, "A.md");
    expect(readFileSync(file, "utf8")).toBe("pending");
    const intervening = boundary === "applied" ? "external" : "original";
    writeFileSync(file, intervening);
    await expect(openSandboxBackend(options)).rejects.toMatchObject({ code: "conflict" });
    expect(readFileSync(file, "utf8")).toBe(intervening);
  });
});

describe("the disk version behind a snapshot", () => {
  it("checks the selected kept file when two paths had identical media bytes", async () => {
    const options = fixture();
    const bytes = Buffer.alloc(2 * 1024 * 1024, 7);
    for (const name of ["A.mp4", "B.mp4"]) writeFileSync(path.join(options.spaceRoot, name), bytes);
    const area = await openSandboxBackend(options);
    const view = area.working();
    writeFileSync(path.join(options.spaceRoot, "A.mp4"), "changed");
    const range = { start: 0, end: 1 };
    expect(view.readBytes("B.mp4", range)).toEqual(new Uint8Array([7, 7]));
    expect(() => view.readBytes("A.mp4", range)).toThrow(expect.objectContaining({ code: "conflict" }));
  });

  it("prepares media before the lock, then drops stale input without publishing it", async () => {
    const options = fixture();
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    const data = Buffer.from("incoming");
    const tmp = path.join(options.hostDir, "sandboxes", "default", "tmp");
    let operation: Promise<unknown> | undefined;
    await withHostStateLock(options.hostDir, async () => {
      const edit = replace(area.working(), "A.md", "incoming");
      operation = area.stage(
        call(set),
        [
          {
            ...edit,
            content: {
              hash: createHash("sha256").update(data).digest("hex"),
              size: data.length,
              visit: (consume) => consume(data),
            },
          },
        ],
        allow,
      );
      expect(readdirSync(tmp)).toHaveLength(1);
      writeFileSync(path.join(options.spaceRoot, "A.md"), "outside");
    });
    await expect(operation).rejects.toMatchObject({ code: "conflict" });
    expect(readdirSync(tmp)).toEqual([]);
    expect(area.review(set).operations).toEqual([]);
    expect(area.working().readText("A.md")).toBe("outside");
  });

  it("keeps streamed job output independent of its source and serves ranges across chunk boundaries", async () => {
    const options = fixture();
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    const job = { ...call(set), jobId: "render", inputs: "scene", path: "Clip.mp4" };
    await area.reserveJob(job, allow);
    const chunk = Buffer.alloc(64 * 1024);
    const digest = createHash("sha256");
    for (let i = 0; i < 32; i++) digest.update(chunk.fill(i));
    const hash = digest.digest("hex");
    let visits = 0;
    await area.settleJob(
      job,
      {
        hash,
        size: chunk.length * 32,
        visit(consume) {
          visits++;
          for (let i = 0; i < 32; i++) consume(chunk.fill(i));
        },
      },
      allow,
    );
    chunk.fill(255);
    expect(visits).toBe(1);
    const view = area.working();
    const range = { start: chunk.length - 2, end: chunk.length + 1 };
    const expected = new Uint8Array([0, 0, 1, 1]);
    expect(view.readBytes(job.path, range)).toEqual(expected);
    const reopened = await openSandboxBackend(options);
    await reopened.decide(reopened.review(set), "keep", allow);
    expect(reopened.kept().readBytes(job.path, range)).toEqual(expected);
    expect(view.readBytes(job.path, range)).toEqual(expected);
    expect(visits).toBe(1);
    const moved = reopened.begin(reopened.thread("A"));
    await reopened.stage(
      call(moved),
      [{ kind: "move", path: job.path, to: "Movie.mp4", expected: revision(reopened.working(), job.path) }],
      allow,
    );
    await reopened.decide(reopened.review(moved), "keep", allow);
    expect(reopened.kept().readBytes("Movie.mp4", range)).toEqual(expected);
  });

  it("blocks reads and decisions after the authoritative version is corrupted", async () => {
    const options = fixture();
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    await area.stage(call(set), [replace(area.working(), "A.md", "pending")], allow);
    const review = area.review(set);
    const view = area.working();
    const hash = createHash("sha256").update("pending").digest("hex");
    writeFileSync(path.join(options.hostDir, "sandboxes", "default", "versions", hash), "corrupt");
    expect(() => view.readText("A.md")).toThrow(expect.objectContaining({ code: "storage" }));
    await expect(area.decide(review, "keep", allow)).rejects.toMatchObject({ code: "storage" });
    await expect(openSandboxBackend(options)).rejects.toMatchObject({ code: "storage" });
    expect(readFileSync(path.join(options.spaceRoot, "A.md"), "utf8")).toBe("original");
  });

  it("leaves a hidden child and all visible siblings intact when removing their parent would fail", async () => {
    const options = fixture({ "Notes/A.md": "original", "Notes/.secrets": "hidden" });
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    await area.stage(
      call(set),
      [{ kind: "delete", path: "Notes", expected: revision(area.working(), "Notes") }],
      allow,
    );
    await expect(area.decide(area.review(set), "keep", allow)).rejects.toMatchObject({ code: "conflict" });
    const reopened = await openSandboxBackend(options);
    expect(reopened.kept().readText("Notes/A.md")).toBe("original");
    expect(readFileSync(path.join(options.spaceRoot, "Notes/.secrets"), "utf8")).toBe("hidden");
    await reopened.decide(reopened.review(set), "discard", allow);
  });
});
