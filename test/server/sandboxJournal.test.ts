import { createHash } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { text as textOf } from "node:stream/consumers";
import { assert, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { withHostStateLock } from "../../src/config/hostStateFile.ts";
import { findSpaceId, globalSpaceStorageDir, loadGlobalConfig } from "../../src/config/loadConfig.ts";
import { openSandboxBackend } from "../../src/server/workArea/sandboxBackend.ts";
import { type Journal, openJournal, readJournal } from "../../src/server/workArea/sandboxJournal.ts";
import { createSandboxStore } from "../../src/server/workArea/sandboxStore.ts";
import type { PendingSet, SpaceFS } from "../../src/server/workArea/spaceFS.ts";
import type { Operation, StagingBackend } from "../../src/server/workArea/stagingBackend.ts";
import { savePending, withoutRepeatedSaves } from "../../src/server/workArea/workingTree.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";
import { rewriteFile } from "../support/rewriteFile.ts";
import { testStep } from "../support/workAreaFixtures.ts";

beforeEach(() => {
  isolateConfig();
});

const allow = () => undefined;
const writer = "a".repeat(32);
const earlier = "b".repeat(32);

type Records = Record<string, unknown>[];
const parse = (text: string): Records =>
  text
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
const format = (records: Records) => records.map((record) => `${JSON.stringify(record)}\n`).join("");

function revision(files: SpaceFS, name: string) {
  const entry = files.stat(name);
  assert(entry);
  return entry.revision;
}

function space(files: Record<string, string>) {
  const root = tempSpace();
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(root, name), content);
  const spaceId = findSpaceId(loadGlobalConfig(), root);
  assert(spaceId);
  const folder = path.join(globalSpaceStorageDir(spaceId), "waiting");
  const store = createSandboxStore(spaceId, root);
  return { root, spaceId, folder, log: path.join(folder, "changes.jsonl"), store };
}

const edit = (backend: StagingBackend, set: PendingSet, callId: string, name: string, content: string) =>
  backend.stage(
    { set, turnId: "turn", callId },
    [{ kind: "replace", path: name, expected: revision(backend.working(), name), content }],
    allow,
  );

/** Adds `count` saves by the user to a log, as an open editor would. */
function addSaves(spaceId: string, log: string, name: string, count: number) {
  const journal: Journal = readJournal(spaceId, parse(readFileSync(log, "utf8")));
  const state = journal.tree.pending.get(writer);
  assert(state);
  const records: Records = [];
  for (let i = 0; i < count; i++) {
    const before = state.changes.get(name)?.after;
    assert(before);
    const { version } = state;
    const { operation } = savePending(journal.tree, state, name, before.revision, i % 2 ? "even" : "odd");
    records.push(journal.record(state.set, version, { kind: "change", operation }));
  }
  appendFileSync(log, format(records));
}

async function spaceWithRecovery() {
  const made = space({ "A.md": "a", "B.md": "b", "C.md": "c" });
  const backend = await openSandboxBackend({ spaceRoot: made.root, spaceId: made.spaceId });
  const past = backend.begin(backend.thread(earlier));
  await edit(backend, past, "past", "C.md", "draft");
  await backend.save("default", "C.md", revision(backend.working(), "C.md"), "mine");
  await backend.decide(backend.review(past), "discard", allow);
  return { ...made, backend, past };
}

async function pendingSpace() {
  const made = await spaceWithRecovery();
  const { backend } = made;
  await edit(backend, backend.begin(backend.thread(writer)), "write", "A.md", "aa");
  return made;
}

async function saveTwice(backend: StagingBackend) {
  for (const text of ["even", "odd"]) {
    await backend.save("default", "A.md", revision(backend.working(), "A.md"), text);
  }
}

/** One space with something of each kind a log can still be asked about. */
async function busySpace() {
  const { backend, ...made } = await spaceWithRecovery();
  const kept = backend.begin(backend.thread(earlier));
  await edit(backend, kept, "kept", "B.md", "bb");
  await backend.decide(backend.review(kept), "keep", allow);

  const set = backend.begin(backend.thread(writer));
  const call = { set, turnId: "turn", callId: "write" };
  const mutation = { kind: "replace", path: "A.md", expected: revision(backend.working(), "A.md") } as const;
  const answered = await backend.stage(call, [{ ...mutation, content: "aa" }], allow);
  const output = (jobId: string, inputs = "prompt") => ({ set, jobId, step: testStep, inputs, path: `${jobId}.png` });
  for (const id of ["done", "late"]) await backend.reserveJob(output(id), allow);
  await backend.settleJob(output("done"), new Uint8Array([1]), allow);
  const picture = { set, image: "image-1.png", path: "Picture.png" };
  await backend.savePicture(picture, new Uint8Array([2]), allow);
  await saveTwice(backend);
  return { ...made, call, mutation, answered, output, picture };
}

type Busy = Awaited<ReturnType<typeof busySpace>>;

/** A host that has read nothing yet, as after a restart. */
async function restart() {
  vi.resetModules();
  const [{ createEditorSandbox }, { openSandboxBackend }] = await Promise.all([
    import("../../src/server/workArea/editorSandbox.ts"),
    import("../../src/server/workArea/sandboxBackend.ts"),
  ]);
  return { createEditorSandbox, openSandboxBackend };
}

const outcome = <T>(run: Promise<T>) =>
  run.then(
    (value) => value ?? "done",
    (error) => ({ refused: error.code, message: error.message }),
  );

/** Everything a page, an assistant, a late result or Sync asks of a log. */
async function ask(host: Awaited<ReturnType<typeof restart>>, busy: Busy, baseRevision: string) {
  const { root, spaceId, past, call, mutation, answered, output, picture } = busy;
  const editor = host.createEditorSandbox(root);
  assert(editor);
  const backend = await host.openSandboxBackend({ spaceRoot: root, spaceId });
  const reviews = async () => [await editor.review(writer), await editor.review(earlier)];
  const answers: unknown[] = [await reviews(), await editor.settleKeep()];
  const repeated = await backend.stage(call, [{ ...mutation, content: "aa" }], allow);
  expect(repeated).toEqual(answered);
  answers.push(await outcome(backend.stage(call, [{ ...mutation, content: "other" }], allow)));
  answers.push(await outcome(edit(backend, past, "late", "C.md", "late")));
  answers.push((await backend.savePicture(picture, new Uint8Array([2]), allow)).paths);
  answers.push(await outcome(backend.settleJob(output("done"), new Uint8Array([3]), allow)));
  answers.push(await outcome(backend.settleJob(output("late", "changed"), new Uint8Array([3]), allow)));
  answers.push(await outcome(backend.settleJob(output("late"), new Uint8Array([3]), allow)));
  const saved = await editor.save("A.md", { content: "last", baseRevision }, async () => {
    throw new Error("A pending file went to the space");
  });
  answers.push(await outcome(editor.save("A.md", { content: "x", baseRevision }, async () => ({ revision: "" }))));
  const [recovered] = backend.recoveries();
  answers.push(Buffer.from(backend.readVersion(recovered)).toString());
  answers.push(await textOf(await editor.recovery(earlier, recovered.revision)));
  answers.push(await outcome(editor.forget(earlier, [recovered.revision])));
  answers.push(await outcome(editor.forget(earlier, [recovered.revision])));
  answers.push(await reviews());
  await backend.refresh();
  const review = backend.review(call.set);
  expect(saved.review?.version).toBeLessThanOrEqual(review.version);
  await backend.decide(review, "keep", allow);
  answers.push(["A.md", "B.md", "C.md"].map((name) => readFileSync(path.join(root, name), "utf8")));
  answers.push(await editor.settleKeep(), await reviews());
  return answers;
}

describe("a log that starts over", () => {
  it("answers each later request as the long one does, in the same process and after a restart", async () => {
    const busy = await busySpace();
    const { root, folder, log, spaceId } = busy;
    addSaves(spaceId, log, "A.md", 1_000);
    const copies = path.join(tempDir(), "waiting");
    const texts = path.join(path.dirname(copies), "space");
    cpSync(folder, copies, { recursive: true });
    cpSync(root, texts, { recursive: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    const all: unknown[][] = [];
    for (const [shorter, restarts] of [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ]) {
      for (const [from, to] of [
        [copies, folder],
        [texts, root],
      ]) {
        for (const name of readdirSync(to)) rmSync(path.join(to, name), { recursive: true });
        cpSync(from, to, { recursive: true });
      }
      // A folder in the way is one of the things that can stop it.
      if (!shorter) mkdirSync(path.join(folder, "changes.next.jsonl"));
      error.mockClear();
      let host = await restart();
      const editor = host.createEditorSandbox(root);
      assert(editor);
      const current = await editor.review(writer);
      expect(current.changes[0]).toMatchObject({ path: "A.md", after: "even", actors: ["assistant", "user"] });
      const backend = await host.openSandboxBackend({ spaceRoot: root, spaceId });
      await backend.save("default", "A.md", revision(backend.working(), "A.md"), "crossing");
      expect(parse(readFileSync(log, "utf8")).length > 1_000).toBe(!shorter);
      expect(error).toHaveBeenCalledTimes(shorter ? 0 : 1);
      const operation = backend.review(busy.call.set).operations.findLast(({ by }) => by.kind === "user");
      assert(operation);
      const token = createHash("sha256")
        .update(JSON.stringify([busy.call.set.setId, "A.md", operation.operationId]))
        .digest("hex");
      if (restarts) host = await restart();
      all.push(await ask(host, busy, token));
    }
    for (const answers of all.slice(1)) expect(answers).toEqual(all[0]);
    expect(all[0][0]).toMatchObject([
      { jobs: 1, pendingJobs: ["late.png"], recovered: [] },
      { changes: [], recovered: [{ path: "C.md", text: "mine" }] },
    ]);
    expect(all[0].slice(1, 7)).toMatchObject([
      1,
      { refused: "conflict", message: "Call ID already used" },
      { refused: "closed" },
      ["Picture.png"],
      { refused: "conflict" },
      { refused: "conflict" },
    ]);
    expect(all[0].slice(-3)).toMatchObject([["last", "bb", "c"], 2, [{ changes: [] }, { recovered: [] }]]);
  }, 20_000);

  it("leaves the old log or the new one wherever it stops, for a reader of the old one too", async () => {
    const { root, spaceId, log, folder, call } = await busySpace();
    addSaves(spaceId, log, "A.md", 1_000);
    const long = readFileSync(log, "utf8");
    const next = path.join(folder, "changes.next.jsonl");
    // One host reads the long log and can't shorten it. Another one does.
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mkdirSync(next);
    const other = await restart();
    const behind = await other.openSandboxBackend({ spaceRoot: root, spaceId });
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
    rmSync(next, { recursive: true });
    const review = behind.review(call.set);
    await openSandboxBackend({ spaceRoot: root, spaceId });
    const short = readFileSync(log, "utf8");
    expect(parse(short)).toHaveLength(1);
    const stops = [
      () => writeFileSync(next, short.slice(0, short.length / 2)),
      () => writeFileSync(next, short),
      () => {
        writeFileSync(next, short);
        renameSync(next, log);
      },
    ];
    writeFileSync(log, long);
    for (const stop of stops) {
      stop();
      const reader = await restart();
      for (const backend of [behind, await reader.openSandboxBackend({ spaceRoot: root, spaceId })]) {
        await backend.refresh();
        const { operations, ...rest } = backend.review(call.set);
        expect(rest).toEqual({ set: review.set, version: review.version, jobs: review.jobs });
        expect(withoutRepeatedSaves(operations)).toEqual(withoutRepeatedSaves(review.operations));
      }
      expect(existsSync(next)).toBe(false);
      expect(parse(readFileSync(log, "utf8"))).toHaveLength(1);
      writeFileSync(log, long);
    }
  });

  it("waits for an unfinished Keep, and until the shorter log is at most half as long", async () => {
    const { root, spaceId, log, store, call } = await busySpace();
    const backend = await openSandboxBackend({ spaceRoot: root, spaceId });
    await backend.settleJob(
      { set: call.set, jobId: "late", step: testStep, inputs: "prompt", path: "late.png" },
      undefined,
      allow,
    );
    addSaves(spaceId, log, "A.md", 1_000);
    const long = readFileSync(log, "utf8");
    const journal = readJournal(spaceId, parse(long));
    const state = journal.tree.pending.get(writer);
    assert(state);
    const steps = [...state.changes.values()].map(({ path, base, after }) => ({
      path,
      before: base?.hash ?? null,
      after: after?.hash ?? null,
    }));
    const intent = journal.record(state.set, state.version, { kind: "intent", decisionId: "stopped", steps });
    appendFileSync(log, format([intent]));
    const stopped = readFileSync(log, "utf8");
    const changes = openJournal(store, spaceId);
    await store.locked(async () => changes.shorten());
    expect(readFileSync(log, "utf8")).toBe(stopped);
    const undone = journal.record(state.set, state.version, { kind: "undone", decisionId: "stopped" });
    appendFileSync(log, format([undone]));
    await store.locked(async () => changes.shorten());
    expect(parse(readFileSync(log, "utf8"))).toHaveLength(1);

    // An assistant's edits are all still in the review, so nothing is saved.
    const { log: full, ...wide } = space({ "A.md": "a" });
    const area = await openSandboxBackend({ spaceRoot: wide.root, spaceId: wide.spaceId });
    await edit(area, area.begin(area.thread(writer)), "first", "A.md", "aa");
    const wideJournal = readJournal(wide.spaceId, parse(readFileSync(full, "utf8")));
    const waiting = wideJournal.tree.pending.get(writer);
    assert(waiting);
    const records: Records = [];
    for (let i = 0; i < 1_000; i++) {
      const before = waiting.changes.get("A.md")?.after;
      assert(before);
      const { version } = waiting;
      const { operation } = savePending(wideJournal.tree, waiting, "A.md", before.revision, "aa");
      const by = { kind: "assistant", turn: "turn", call: `call-${i}`, request: "0".repeat(64) } as const;
      records.push(wideJournal.record(waiting.set, version, { kind: "change", operation: { ...operation, by } }));
    }
    appendFileSync(full, format(records));
    const whole = readFileSync(full, "utf8");
    await area.refresh();
    expect(readFileSync(full, "utf8")).toBe(whole);
  });

  it("joins only saves in a row to one file, under the last one's ID and from the first one's text", () => {
    const entry = (path: string, revision: string) => ({ path, kind: "file", revision }) as const;
    let version = 0;
    const op = (kind: "user" | "assistant", path: string, before: string, after: string): Operation => ({
      operationId: `${after}-id`,
      version: ++version,
      by: kind === "user" ? { kind } : { kind, turn: "turn", call: after, request: after },
      changes: [{ path, base: entry(path, "base"), before: entry(path, before), after: entry(path, after), needs: [] }],
    });
    const joined = withoutRepeatedSaves([
      op("assistant", "A.md", "base", "a1"),
      op("assistant", "B.md", "base", "b1"),
      op("user", "A.md", "a1", "a2"),
      op("user", "B.md", "b1", "b2"),
      op("user", "A.md", "a2", "a3"),
      op("assistant", "A.md", "a3", "a4"),
      op("user", "A.md", "a4", "a5"),
      op("user", "A.md", "a5", "a6"),
    ]);
    const seen = joined.map(({ operationId, version, changes: [{ before, after }] }) => [
      operationId,
      version,
      before?.revision,
      after?.revision,
    ]);
    expect(seen).toEqual([
      ["a1-id", 1, "base", "a1"],
      ["b1-id", 2, "base", "b1"],
      ["b2-id", 4, "b1", "b2"],
      ["a3-id", 5, "a1", "a3"],
      ["a4-id", 6, "a3", "a4"],
      ["a6-id", 8, "a4", "a6"],
    ]);
  });
});

describe("reading a long log", () => {
  it("reads nothing and takes no lock while it is unchanged, then only the record a save adds", async () => {
    const { root, spaceId, log, store } = await busySpace();
    addSaves(spaceId, log, "A.md", 9_990);
    const read = vi.fn(store.readLog);
    const changes = openJournal({ ...store, readLog: read }, spaceId);
    const before = await store.locked(async () => changes.read());
    const total = before.tree.sequence;
    expect(total).toBeGreaterThan(10_000);
    read.mockClear();
    await withHostStateLock(globalSpaceStorageDir(spaceId), async () => {
      expect(changes.unchanged()?.tree.sequence).toBe(total);
    });
    expect(read).not.toHaveBeenCalled();
    addSaves(spaceId, log, "A.md", 1);
    expect(changes.unchanged()).toBeUndefined();
    await store.locked(async () => {
      expect(changes.read().tree.sequence).toBe(total + 1);
    });
    expect(read.mock.results.map(({ value }) => value.records.length)).toEqual([1]);
    expect(changes.unchanged()?.tree.sequence).toBe(total + 1);

    // The editor's requests go through the same way, even behind a long Keep.
    const { createEditorSandbox } = await restart();
    const editor = createEditorSandbox(root);
    assert(editor);
    const text = () => editor.viewing(async () => "read");
    expect(await text()).toBe("read");
    await withHostStateLock(globalSpaceStorageDir(spaceId), async () => {
      expect(await text()).toBe("read");
    });
  }, 20_000);

  it("gives each reader a copy of its own", async () => {
    const { spaceId, store, past } = await pendingSpace();
    const changes = openJournal(store, spaceId);
    const first = await store.locked(async () => changes.read());
    first.tree.pending.get(writer)?.changes.clear();
    first.tree.pending.clear();
    first.closed.clear();
    first.recovery().length = 0;
    const second = changes.unchanged();
    expect(second?.tree.pending.size).toBe(1);
    expect(second?.tree.pending.get(writer)?.changes.has("A.md")).toBe(true);
    expect(second?.closed.has(past.setId)).toBe(true);
    expect(second?.recovery()).toMatchObject([{ set: past, file: { path: "C.md" } }]);
  });
});

describe("a log that isn't what was written", () => {
  function seal(previous: Record<string, unknown>, data: Record<string, unknown>) {
    const checksum = createHash("sha256")
      .update(`${previous.checksum}${JSON.stringify(data)}`)
      .digest("hex");
    return { ...data, checksum };
  }

  // The last record with something else in it, its checksum made to fit.
  function other(records: Records, change: Record<string, unknown>) {
    const { checksum: _checksum, ...last } = records[records.length - 1];
    return records.with(-1, seal(records[records.length - 2], { ...last, ...change }));
  }

  function startingWith(records: Records, change: Record<string, unknown>) {
    const { checksum: _checksum, ...first } = records[0];
    return [seal({ checksum: "" }, { ...first, ...change })];
  }

  it.each<[string, (records: Records, middle: number) => Records]>([
    ["an unknown kind of record", (all) => other(all, { event: { kind: "new" } })],
    ["an unknown field", (all) => other(all, { note: "new" })],
    ["another format", (all) => startingWith(all, { format: 2 })],
    ["another space's log", (all) => startingWith(all, { spaceId: "other" })],
    ["a record missing from the middle", (all, middle) => all.toSpliced(middle, 1)],
    ["a changed record", (all, middle) => all.with(middle, { ...all[middle], time: "2026-01-01T00:00:00.000Z" })],
    ["a missing first record", (all) => all.slice(1)],
  ])("refuses %s and leaves the files as they were", async (_name, change) => {
    const { root, spaceId, log, folder } = await pendingSpace();
    const records = parse(readFileSync(log, "utf8"));
    expect(records.length).toBeGreaterThan(2);
    writeFileSync(log, format(change(records, Math.floor(records.length / 2))));
    const files = readdirSync(folder, { recursive: true }).sort();
    const text = readFileSync(log, "utf8");
    for (const open of [openSandboxBackend, (await restart()).openSandboxBackend]) {
      await expect(open({ spaceRoot: root, spaceId })).rejects.toMatchObject({ code: "storage" });
      expect(readFileSync(log, "utf8")).toBe(text);
      expect(readdirSync(folder, { recursive: true }).sort()).toEqual(files);
    }
  });

  it("notices a rewrite of the same length without a restart", async () => {
    const { backend, log } = await pendingSpace();
    const text = readFileSync(log, "utf8");
    rewriteFile(log, text.replace('"turn":"turn"', '"turn":"tern"'));
    await expect(backend.refresh()).rejects.toMatchObject({ code: "storage" });
    rewriteFile(log, text);
    await backend.refresh();
  });

  it("refuses one that lost its last records, for as long as this process remembers them", async () => {
    const { backend, root, spaceId, log, store } = await pendingSpace();
    await saveTwice(backend);
    const text = readFileSync(log, "utf8");
    const records = parse(text);
    const changes = openJournal(store, spaceId);
    for (const left of [records.length - 1, 1]) {
      writeFileSync(log, format(records.slice(0, left)));
      await expect(backend.refresh()).rejects.toMatchObject({ code: "storage" });
      await expect(store.locked(async () => changes.read())).rejects.toThrow("lost its latest changes");
    }
    writeFileSync(log, text);
    await backend.refresh();
    writeFileSync(log, format(records.slice(0, -1)));
    const reopened = await (await restart()).openSandboxBackend({ spaceRoot: root, spaceId });
    expect(reopened.working().readText("A.md")).toBe("even");
  });
});
