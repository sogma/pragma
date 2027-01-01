import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs, {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { assert, describe, expect, it, onTestFinished, vi } from "vitest";
import { withHostStateLock } from "../../src/config/hostStateFile.ts";
import {
  findSpaceId,
  globalHistoryDir,
  globalSpaceStorageDir,
  loadGlobalConfig,
  saveGlobalConfig,
} from "../../src/config/loadConfig.ts";
import { contentFiles } from "../../src/server/contentFiles.ts";
import { historyVersion, historyVersions, noteKnown, noticeRevision } from "../../src/server/history.ts";
import { revisionOf } from "../../src/server/spaceFiles.ts";
import { createContentView, withContentView } from "../../src/server/workArea/contentView.ts";
import { openSandboxBackend } from "../../src/server/workArea/sandboxBackend.ts";
import { readJournal } from "../../src/server/workArea/sandboxJournal.ts";
import { type PendingSet, type SpaceFS, WorkAreaError } from "../../src/server/workArea/spaceFS.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";
import { canLockFolders } from "../support/lockedFolder.ts";
import { rewriteFile } from "../support/rewriteFile.ts";
import type { SandboxTask } from "../support/sandboxWorker.ts";
import { testStep } from "../support/workAreaFixtures.ts";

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

function worker(options: Parameters<typeof openSandboxBackend>[0], task: SandboxTask) {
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

// An outside edit is recorded unawaited, behind the lock that reading a
// version's text waits for. Listed without that wait, one is never seen.
async function settledVersions(spaceRoot: string, spacePath: string) {
  const [latest] = await historyVersions(spaceRoot, spacePath);
  await historyVersion(spaceRoot, spacePath, latest.id);
  return historyVersions(spaceRoot, spacePath);
}

describe("registered space decisions", () => {
  function registered() {
    isolateConfig();
    const spaceRoot = tempSpace();
    const spaceId = findSpaceId(loadGlobalConfig(), spaceRoot);
    assert(spaceId);
    writeFileSync(path.join(spaceRoot, "A.md"), "original");
    return { spaceRoot, spaceId };
  }

  it.each(["applied", "history"])("keeps one original after a writer exits at %s", async (boundary) => {
    const options = registered();
    const { spaceRoot } = options;
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    expect(area.pendingReview("A")).toBeUndefined();
    await area.stage(call(set), [replace(area.working(), "A.md", "draft")], allow);
    await area.save(set.sandboxId, "A.md", revision(area.working(), "A.md"), "manual");
    const review = area.pendingReview("A");
    assert(review);
    expect(await historyVersions(spaceRoot, "A.md")).toEqual([]);
    const child = worker(options, { action: "keep", review, boundary, step: 1 });
    expect(await child.exited).toBe(0);
    expect(readFileSync(path.join(spaceRoot, "A.md"), "utf8")).toBe("manual");
    const saved = await historyVersions(spaceRoot, "A.md");
    expect(saved).toHaveLength(boundary === "history" ? 1 : 0);
    const resumed = await openSandboxBackend(options);
    expect(resumed.pendingReview("A")).toBeUndefined();
    const versions = await historyVersions(spaceRoot, "A.md");
    expect(versions).toMatchObject([{ source: "assistant" }]);
    if (saved.length) expect(versions).toEqual(saved);
    expect(await historyVersion(spaceRoot, "A.md", versions[0].id)).toEqual({ content: "original" });
  });

  it("respects History settings, size limits and the editor's known kept revision", async () => {
    const options = registered();
    const { spaceRoot } = options;
    const file = path.join(spaceRoot, "A.md");
    noteKnown(spaceRoot, file, "original");
    writeFileSync(path.join(spaceRoot, "Large.md"), "x".repeat(1024 * 1024 + 1));
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    await area.stage(
      call(set),
      [
        replace(area.working(), "A.md", "kept"),
        replace(area.working(), "Large.md", "small"),
        { kind: "create", path: "New.md", content: "new" },
      ],
      allow,
    );
    await area.decide(area.review(set), "keep", allow);
    noticeRevision(spaceRoot, file, revisionOf("kept"));
    expect(await historyVersions(spaceRoot, "Large.md")).toEqual([]);
    expect(await historyVersions(spaceRoot, "New.md")).toEqual([]);
    expect(await settledVersions(spaceRoot, "A.md")).toMatchObject([{ source: "assistant" }]);
    const again = area.begin(area.thread("A"));
    await area.stage(call(again), [replace(area.working(), "A.md", "last")], allow);
    saveGlobalConfig({ ...loadGlobalConfig(), keepHistory: false });
    await area.decide(area.review(again), "keep", allow);
    expect(area.kept().readText("A.md")).toBe("last");
    expect(await historyVersions(spaceRoot, "A.md")).toHaveLength(1);
  });

  it("completes the decision when the History store is unavailable", async () => {
    const options = registered();
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    await area.stage(call(set), [replace(area.working(), "A.md", "kept")], allow);
    writeFileSync(globalHistoryDir(options.spaceId), "not a directory");
    await area.decide(area.review(set), "keep", allow);
    const reopened = await openSandboxBackend(options);
    expect(reopened.pendingReview("A")).toBeUndefined();
    expect(reopened.kept().readText("A.md")).toBe("kept");
    expect(await historyVersions(options.spaceRoot, "A.md")).toEqual([]);
  });

  it("keeps authorization and History independent of the calling editor's pending view", async () => {
    const options = registered();
    const { spaceRoot } = options;
    const file = path.join(spaceRoot, "A.md");
    const version = path.join(tempDir(), "version");
    writeFileSync(version, "other pending");
    const view = createContentView(spaceRoot, new Map([["A.md", version]]));
    await withContentView(view, async () => {
      const area = await openSandboxBackend({
        ...options,
        async checkAccess() {
          expect(await contentFiles.readText(file)).toBe("original");
        },
      });
      expect(area.kept().readText("A.md")).toBe("original");
      const set = area.begin(area.thread("A"));
      await area.stage(call(set), [replace(area.working(), "A.md", "kept")], allow);
      await area.decide(area.review(set), "keep", allow);
      expect(await contentFiles.readText(file)).toBe("other pending");
      const [version] = await historyVersions(spaceRoot, "A.md");
      expect(await historyVersion(spaceRoot, "A.md", version.id)).toEqual({ content: "original" });
    });
  });

  it("rechecks protected library roots without opening them to the agent", async () => {
    const options = registered();
    let library = tempDir();
    const area = await openSandboxBackend({ ...options, protectedRoots: () => [library] });
    writeFileSync(path.join(library, "Private.md"), "private");
    await area.refresh();
    expect(
      area
        .kept()
        .list("")
        .map((file) => file.path),
    ).toEqual(["A.md"]);
    library = globalSpaceStorageDir(options.spaceId);
    await expect(area.refresh()).rejects.toMatchObject({ code: "storage" });
  });

  describe("a Keep of a site's pages", () => {
    const published = "---\nid: doc_1\ncreated: 2026-01-01\nupdated: 2026-01-02\n---\n\nLong\n";
    const short = published.replace("Long", "Short");
    const other = { op: "publish", id: "doc_2" };
    const queued = [other, { op: "publish", path: "Site/New.md" }, { op: "publish", id: "doc_1" }];

    // The site is added once its pages are waiting, unless a test needs one.
    async function pages(before: object[] = [other]) {
      const options = registered();
      const { spaceRoot } = options;
      const site = path.join(spaceRoot, "Site");
      mkdirSync(site);
      writeFileSync(path.join(site, "Page.md"), published);
      const area = await openSandboxBackend(options);
      const set = area.begin(area.thread("A"));
      const edits = [
        replace(area.working(), "Site/Page.md", short),
        { kind: "create", path: "Site/New.md", content: "new" },
      ] as const;
      await area.stage(call(set), edits, allow);
      writeFileSync(path.join(site, "_site.json"), JSON.stringify({ id: "site", name: "Site", slug: "site" }));
      writeFileSync(path.join(site, "_queue.json"), JSON.stringify(before));
      const disk = (name: string) => readFileSync(path.join(site, name), "utf8");
      const queue = () => JSON.parse(disk("_queue.json"));
      return { options, area, set, review: area.review(set), site, disk, queue };
    }
    const updatedIn = (content: string) => /^updated: (.+)$/m.exec(content)?.[1] ?? "";

    it("dates and queues each page once, and shows no change from outside", async () => {
      const { options, area, review, disk, queue } = await pages();
      await area.decide(review, "keep", allow);
      const updated = updatedIn(disk("Page.md"));
      expect(Date.now() - Date.parse(updated)).toBeLessThan(60_000);
      expect(disk("Page.md")).toBe(short.replace("2026-01-02", updated));
      expect(disk("New.md")).toBe(`---\ncreated: ${updated}\nupdated: ${updated}\n---\n\nnew`);
      expect(queue()).toEqual(queued);
      const { spaceRoot } = options;
      noticeRevision(spaceRoot, path.join(spaceRoot, "Site/Page.md"), revisionOf(disk("Page.md")));
      expect(await settledVersions(spaceRoot, "Site/Page.md")).toMatchObject([{ source: "assistant" }]);
      expect((await openSandboxBackend(options)).pendingReview("A")).toBeUndefined();
    });

    it("leaves a private page and one outside a site as reviewed", async () => {
      const { options, area, site, disk, queue } = await pages();
      const set = area.begin(area.thread("B"));
      const hidden = "---\nvisibility: private\n---\n\nMine\n";
      const edits = [
        replace(area.working(), "A.md", "draft"),
        { kind: "create", path: "Site/Hidden.md", content: hidden },
      ] as const;
      await area.stage(call(set), edits, allow);
      await area.decide(area.review(set), "keep", allow);
      expect(readFileSync(path.join(options.spaceRoot, "A.md"), "utf8")).toBe("draft");
      expect([disk("Hidden.md"), queue()]).toEqual([hidden, [other]]);
      expect(existsSync(path.join(site, "New.md"))).toBe(false);
    });

    it.each(
      (["intent", "queued", "applied", "progress"] as const).flatMap((boundary) =>
        (boundary === "intent" ? [1] : [1, 2]).map((step) => [boundary, step] as const),
      ),
    )("ends with one date and one entry a page after a crash at %s, page %i", async (boundary, step) => {
      const { options, review, disk, queue } = await pages();
      expect(await worker(options, { action: "keep", boundary, step, review }).exited).toBe(0);
      const crashed = Date.now();
      const reopened = await openSandboxBackend(options);
      expect(reopened.pendingReview("A")).toBeUndefined();
      const updated = updatedIn(disk("Page.md"));
      // Fixed by the Keep that crashed, not by the one that finished it.
      expect(Date.parse(updated)).toBeLessThanOrEqual(crashed);
      expect(updatedIn(disk("New.md"))).toBe(updated);
      expect(queue()).toEqual(queued);
      expect(disk("Page.md")).toBe(short.replace("2026-01-02", updated));
    });

    it.each(
      (["queued", "applied", "progress"] as const).flatMap((boundary) =>
        [1, 2].map((step) => [boundary, step] as const),
      ),
    )("puts the pages and the queue back when undone after %s, page %i", async (boundary, step) => {
      // The published page was already waiting to go out again.
      const before = [other, { op: "publish", id: "doc_1" }];
      const { options, review, site, disk, queue } = await pages(before);
      expect(await worker(options, { action: "keep", boundary, step, review }).exited).toBe(0);
      const deciding = await openSandboxBackend({ ...options, redeciding: "A" });
      expect(deciding.pendingReview("A")).toEqual(review);
      expect([disk("Page.md"), queue()]).toEqual([published, before]);
      expect(existsSync(path.join(site, "New.md"))).toBe(false);
      await deciding.decide(review, "keep", allow);
      expect(queue()).toEqual([...before, { op: "publish", path: "Site/New.md" }]);
    });

    it("keeps nothing while the queue can't be read, and never moves or deletes a page", async () => {
      const { options, area, set, review, site, disk } = await pages();
      const queueFile = path.join(site, "_queue.json");
      const held = readFileSync(queueFile, "utf8");
      rmSync(queueFile);
      mkdirSync(queueFile);
      await expect(area.decide(review, "keep", allow)).rejects.toThrow();
      expect(disk("Page.md")).toBe(published);
      rmSync(queueFile, { recursive: true });
      writeFileSync(queueFile, held);
      await area.decide(area.review(set), "discard", allow);
      const next = area.begin(area.thread("A"));
      const gone = [
        { kind: "delete", path: "Site/Page.md", expected: revision(area.working(), "Site/Page.md") },
      ] as const;
      await area.stage(call(next), gone, allow);
      await expect(area.decide(area.review(next), "keep", allow)).rejects.toMatchObject({ code: "denied" });
      expect(disk("Page.md")).toBe(published);
      expect((await openSandboxBackend(options)).pendingReview("A")).toBeDefined();
    });
  });

  it("awaits fresh access on opening, refreshing and mutating", async () => {
    const options = registered();
    let allowed = false;
    const checkAccess = async () => {
      await Promise.resolve();
      if (!allowed) throw new WorkAreaError("denied", "Revoked");
    };
    await expect(openSandboxBackend({ ...options, checkAccess })).rejects.toMatchObject({ code: "denied" });
    allowed = true;
    const area = await openSandboxBackend({ ...options, checkAccess });
    const set = area.begin(area.thread("A"));
    const edits = [replace(area.working(), "A.md", "draft")];
    allowed = false;
    await expect(area.refresh()).rejects.toMatchObject({ code: "denied" });
    await expect(area.stage(call(set), edits, allow)).rejects.toMatchObject({ code: "denied" });
    expect((await openSandboxBackend(options)).pendingReview("A")).toBeUndefined();
  });
});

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

  // One review with two runs of the user's saves around an agent's edit.
  async function twoRuns() {
    const options = fixture();
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    const stage = (callId: string, text: string) =>
      area.stage(call(set, callId), [replace(area.working(), "A.md", text)], allow);
    const save = (text: string) => area.save("default", "A.md", revision(area.working(), "A.md"), text);
    await stage("one", "draft");
    for (const text of ["first", "first run"]) await save(text);
    await stage("two", "revised");
    for (const text of ["second", "second run"]) await save(text);
    const texts = (from = area) => from.recoveries().map((entry) => Buffer.from(from.readVersion(entry)).toString());
    return { options, area, set, texts };
  }

  it("recovers the last text of each run of saves, and stores only what is still needed a minute on", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => void vi.useRealTimers());
    const { options, area, set, texts } = await twoRuns();
    const base = path.join(options.hostDir, "waiting", "default");
    const stored = () =>
      readdirSync(path.join(base, "versions"))
        .map((name) => readFileSync(path.join(base, "versions", name), "utf8"))
        .sort();
    const all = ["draft", "first", "first run", "original", "revised", "second", "second run"];
    expect(stored()).toEqual(all);
    vi.advanceTimersByTime(59_000);
    await area.refresh();
    expect(stored()).toEqual(all);
    vi.advanceTimersByTime(2_000);
    await area.refresh();
    expect(stored()).toEqual(["first run", "original", "second run"]);
    await area.decide(area.review(set), "discard", allow);
    expect(texts()).toEqual(["first run", "second run"]);
    vi.advanceTimersByTime(61_000);
    const reopened = await openSandboxBackend(options);
    expect(texts(reopened)).toEqual(["first run", "second run"]);
    expect(stored()).toEqual(["first run", "second run"]);
    expect(existsSync(path.join(base, "recovery"))).toBe(false);
  });

  it("keeps or undoes a Keep that was interrupted long before its files were needed again", async () => {
    const { options, area, set } = await twoRuns();
    const review = area.review(set);
    expect(await worker(options, { action: "keep", boundary: "applied", review, step: 1 }).exited).toBe(0);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 86_400_000 });
    onTestFinished(() => void vi.useRealTimers());
    const reopened = await openSandboxBackend(options);
    expect(reopened.kept().readText("A.md")).toBe("second run");
    expect(reopened.recoveries()).toEqual([]);
  });

  it("reads a Discard that listed every save, and refuses one that lists an edit nobody saved", async () => {
    const { options, area, set, texts } = await twoRuns();
    const { operations, version } = area.review(set);
    const saves = operations.filter((op) => op.by.kind === "user").flatMap((op) => op.changes[0].after ?? []);
    expect(saves).toHaveLength(4);
    const log = path.join(options.hostDir, "waiting", "changes.jsonl");
    const before = readFileSync(log, "utf8");
    const records = before.trimEnd().split("\n");
    const discard = (recovery: typeof saves) => {
      const journal = readJournal(
        options.spaceId,
        records.map((line) => JSON.parse(line)),
      );
      const record = journal.record(set, version, { kind: "discarded", decisionId: "old", recovery });
      rewriteFile(log, `${before}${JSON.stringify(record)}\n`);
      return openSandboxBackend(options);
    };
    expect(texts(await discard(saves))).toEqual(["first", "first run", "second", "second run"]);
    for (const wrong of [saves.toReversed(), [...saves, saves[3]], [{ ...saves[0], path: "B.md" }]]) {
      await expect(discard(wrong)).rejects.toMatchObject({ code: "storage" });
    }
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

  it("rechecks a replacement under the lock and picks up outside edits made during the commit", async () => {
    const options = fixture({ "A.md": "first", "Other/B.md": "before" });
    const area = await openSandboxBackend({
      ...options,
      onBoundary(name) {
        if (name === "committed") rewriteFile(path.join(options.spaceRoot, "Other/B.md"), "during");
      },
    });
    const set = area.begin(area.thread("A"));
    const pinned = area.kept();
    const stage = () => area.stage(call(set), [replace(area.working(), "A.md", "draft")], allow, ["A.md"]);
    let waiting: ReturnType<typeof stage> | undefined;
    await withHostStateLock(options.hostDir, async () => {
      waiting = stage();
      rewriteFile(path.join(options.spaceRoot, "A.md"), "other");
    });
    await expect(waiting).rejects.toMatchObject({ code: "conflict" });
    expect(area.review(set).operations).toEqual([]);
    expect(area.kept().readText("A.md")).toBe("other");
    await stage();
    expect(area.working().readText("A.md")).toBe("draft");
    expect(area.kept().readText("Other/B.md")).toBe("during");
    expect(pinned.readText("Other/B.md")).toBe("before");
  });

  it("notices a removed parent even when the file exists only in the review", async () => {
    const options = fixture({ "Notes/Old.md": "old" });
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    await area.stage(call(set), [{ kind: "create", path: "Notes/New.md", content: "draft" }], allow);
    const pinned = area.kept();
    rmSync(path.join(options.spaceRoot, "Notes"), { recursive: true });
    await area.refresh(["Notes/New.md"]);
    expect(pinned.stat("Notes")?.kind).toBe("directory");
    expect(area.kept().stat("Notes")).toBeUndefined();
    expect(area.working().readText("Notes/New.md")).toBe("draft");
  });

  it("checks the kept source of a pending rename during a single-file refresh", async () => {
    const options = fixture();
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    await area.stage(
      call(set),
      [{ kind: "move", path: "A.md", to: "B.md", expected: revision(area.working(), "A.md") }],
      allow,
    );
    const secret = "---\nvisibility: private\n---\nprivate";
    rewriteFile(path.join(options.spaceRoot, "A.md"), secret);
    await area.refresh(["B.md"]);
    expect(area.working().stat("B.md")?.sources).toEqual(["A.md"]);
    expect(area.kept().readText("A.md")).toBe(secret);
  });

  it("replays an outstanding job, then its settlement and binary result together", async () => {
    const options = fixture();
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    const job = { set, jobId: "job", step: testStep, path: "image.png", inputs: "request" };
    await area.reserveJob(job, allow);
    const waiting = area.review(set);
    const resumed = await openSandboxBackend(options);
    expect(resumed.review(set).jobs).toEqual([job]);
    await expect(resumed.decide(waiting, "keep", allow)).rejects.toMatchObject({ code: "busy" });
    const bytes = new Uint8Array([0, 255, 128, 1]);
    await resumed.settleJob(job, bytes, allow);
    const ready = await openSandboxBackend(options);
    expect(ready.review(set)).toMatchObject({ jobs: [], operations: [{ by: { kind: "test", job: "job" } }] });
    await expect(ready.decide(waiting, "keep", allow)).rejects.toMatchObject({ code: "conflict" });
    expect(ready.working().readBytes(job.path)).toEqual(bytes);
    await ready.decide(ready.review(set), "keep", allow);
    const finished = await openSandboxBackend(options);
    expect(finished.kept().readBytes(job.path)).toEqual(bytes);
    await expect(finished.settleJob(job, bytes, allow)).rejects.toMatchObject({ code: "closed" });
  });

  it("repairs an incomplete tail before the next append and rejects a complete invalid record", async () => {
    const options = fixture();
    const log = path.join(options.hostDir, "waiting", "changes.jsonl");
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
    const log = path.join(options.hostDir, "waiting", "changes.jsonl");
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
    expect(reopened.review(set).operations.map(({ by }) => by)).toMatchObject([{ call: "edit" }, { call: winner }]);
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
      expect(reopened.review(set).operations.map(({ by }) => by)).toMatchObject([{ call: "edit" }, { call: writer }]);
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

  // Four folders and files: `.agents`, `skills`, `plan`, its SKILL.md.
  it.each([
    ["intent", 1],
    ["applied", 1],
    ["progress", 3],
    ["applied", 4],
  ] as const)(
    "finishes or takes back a new skill with its folders after exit at %s, step %i",
    async (boundary, step) => {
      for (const redeciding of [undefined, "A"]) {
        const options = { ...fixture(), redeciding };
        const area = await openSandboxBackend(options);
        const set = area.begin(area.thread("A"));
        const skill = ".agents/skills/plan/SKILL.md";
        await area.stage(call(set), [{ kind: "create", path: skill, content: "Steps" }], allow);
        const review = area.review(set);
        expect(await worker(options, { action: "keep", boundary, step, review }).exited).toBe(0);
        const reopened = await openSandboxBackend(options);
        if (redeciding) {
          expect(existsSync(path.join(options.spaceRoot, ".agents"))).toBe(false);
          expect(reopened.pendingReview("A")).toEqual(review);
          await reopened.decide(review, "keep", allow);
        }
        expect(reopened.pendingReview("A")).toBeUndefined();
        expect(readFileSync(path.join(options.spaceRoot, skill), "utf8")).toBe("Steps");
        expect((await openSandboxBackend(options)).kept().readText(skill)).toBe("Steps");
      }
    },
  );

  it("keeps a skill beside the scripts and the empty folders it was found with", async () => {
    const options = fixture();
    const at = (...names: string[]) => path.join(options.spaceRoot, ".agents", ...names);
    mkdirSync(at("skills", "review", "scripts"), { recursive: true });
    mkdirSync(at("skills", "empty"));
    writeFileSync(at("notes.txt"), "not a skill");
    writeFileSync(at("skills", "review", "SKILL.md"), "Steps");
    writeFileSync(at("skills", "review", "scripts", "run.sh"), "echo hi");
    const area = await openSandboxBackend(options);
    const [head, more] = ["SKILL.md", "more.md"].map((name) => `.agents/skills/review/${name}`);
    expect(area.kept().stat(".agents/skills/review/scripts/run.sh")).toBeUndefined();
    // The skills are all there is of the hidden folder.
    expect(() => area.kept().stat(".agents/notes.txt")).toThrow("Invalid entry name");
    expect(area.kept().list(".agents")).toHaveLength(1);
    const set = area.begin(area.thread("A"));
    await area.stage(
      call(set),
      [replace(area.working(), head, "Better"), { kind: "create", path: more, content: "x" }],
      allow,
    );
    await area.decide(area.review(set), "keep", allow);
    const names = (...folder: string[]) => readdirSync(at(...folder)).sort();
    expect(names()).toEqual(["notes.txt", "skills"]);
    expect(names("skills")).toEqual(["empty", "review"]);
    expect(names("skills", "review")).toEqual(["SKILL.md", "more.md", "scripts"]);
    expect(readFileSync(at("skills", "review", "scripts", "run.sh"), "utf8")).toBe("echo hi");
    expect(readFileSync(at("skills", "review", "SKILL.md"), "utf8")).toBe("Better");
  });

  it("makes no skill of a file whose skill was deleted while it waited", async () => {
    const options = fixture({ ".agents/skills/review/SKILL.md": "Steps" });
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    const more = { kind: "create", path: ".agents/skills/review/more.md", content: "x" } as const;
    await area.stage(call(set), [more], allow);
    const skill = path.join(options.spaceRoot, ".agents", "skills", "review");
    fs.rmSync(skill, { recursive: true });
    await area.refresh();
    await expect(area.decide(area.review(set), "keep", allow)).rejects.toMatchObject({ code: "conflict" });
    expect(existsSync(skill)).toBe(false);
    await area.decide(area.review(set), "discard", allow);
    expect(area.pendingReview("A")).toBeUndefined();
  });

  it("holds none of a library's skills", async () => {
    const options = fixture();
    const library = tempDir();
    const skill = path.join(library, ".agents", "skills", "review");
    mkdirSync(skill, { recursive: true });
    writeFileSync(path.join(skill, "SKILL.md"), "Steps");
    writeFileSync(path.join(library, "Guide.md"), "guide");
    const area = await openSandboxBackend({ ...options, libraries: { guides: library } });
    expect(
      area
        .kept()
        .list("lib:guides")
        .map((entry) => entry.path),
    ).toEqual(["lib:guides/Guide.md"]);
  });

  it("logs no plan to keep that its next reader would refuse", async () => {
    const options = fixture();
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    await area.stage(call(set), [replace(area.working(), "A.md", "pending")], allow);
    const review = area.review(set);
    const records = readFileSync(path.join(options.hostDir, "waiting", "changes.jsonl"), "utf8")
      .trimEnd()
      .split("\n");
    const journal = readJournal(
      options.spaceId,
      records.map((line) => JSON.parse(line)),
    );
    const steps = [{ path: "B.md", before: null, after: "directory" }];
    expect(() => journal.record(set, review.version, { kind: "intent", decisionId: "keep", steps })).toThrow(
      WorkAreaError,
    );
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
    const reopened = await openSandboxBackend(options);
    expect(readFileSync(file, "utf8")).toBe(intervening);
    expect(reopened.pendingReview("A")).toEqual(review);
    expect(reopened.working().readText("A.md")).toBe("pending");
    // Only a save that put the original text back still fits the review.
    const again = reopened.decide(review, "keep", allow);
    if (boundary === "applied") await expect(again).rejects.toMatchObject({ code: "conflict" });
    else await again;
    expect(readFileSync(file, "utf8")).toBe(boundary === "applied" ? "external" : "pending");
  });

  it.each([
    ["intent", 1],
    ["applied", 1],
    ["progress", 1],
    ["applied", 2],
    ["progress", 2],
  ] as const)("discards for real after a Keep exits at %s, step %i", async (boundary, step) => {
    const options = fixture({ "A.md": "original" });
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    const edits = [replace(area.working(), "A.md", "one"), { kind: "create", path: "New.md", content: "two" }] as const;
    await area.stage(call(set), edits, allow);
    const review = area.review(set);
    expect(await worker(options, { action: "keep", boundary, step, review }).exited).toBe(0);
    const deciding = await openSandboxBackend({ ...options, redeciding: "A" });
    expect(deciding.pendingReview("A")).toEqual(review);
    await deciding.decide(review, "discard", allow);
    expect(readdirSync(options.spaceRoot)).toEqual(["A.md"]);
    expect(readFileSync(path.join(options.spaceRoot, "A.md"), "utf8")).toBe("original");
    expect((await openSandboxBackend(options)).pendingReview("A")).toBeUndefined();
  });
});

describe("a Keep that can't finish", () => {
  async function pending(files: Record<string, string>, onBoundary?: (name: string) => void) {
    const options = fixture(files);
    const area = await openSandboxBackend({ ...options, onBoundary });
    const set = area.begin(area.thread("A"));
    const edits = Object.keys(files).map((name) => replace(area.working(), name, `new ${name}`));
    await area.stage(call(set), [...edits, { kind: "create", path: "Added.md", content: "added" }], allow);
    const disk = (name: string) => readFileSync(path.join(options.spaceRoot, name), "utf8");
    return { options, area, set, review: area.review(set), disk };
  }

  it("puts back what it wrote, leaves an outside edit alone and keeps the same review", async () => {
    let steps = 0;
    const { options, area, review, disk } = await pending({ "B.md": "b", "C.md": "c", "D.md": "d" }, (name) => {
      // Added.md and B.md have landed. C.md changes before its turn.
      if (name === "applied" && ++steps === 2) writeFileSync(path.join(options.spaceRoot, "C.md"), "outside");
    });
    await expect(area.decide(review, "keep", allow)).rejects.toThrow('Couldn\'t write "C.md", so nothing was kept');
    expect(readdirSync(options.spaceRoot).sort()).toEqual(["B.md", "C.md", "D.md"]);
    expect([disk("B.md"), disk("C.md"), disk("D.md")]).toEqual(["b", "outside", "d"]);
    const reopened = await openSandboxBackend(options);
    expect(reopened.pendingReview("A")).toEqual(review);
    expect(reopened.working().readText("C.md")).toBe("new C.md");
    writeFileSync(path.join(options.spaceRoot, "C.md"), "c");
    await area.decide(review, "keep", allow);
    expect(["B.md", "C.md", "D.md", "Added.md"].map(disk)).toEqual(["new B.md", "new C.md", "new D.md", "added"]);
    expect((await openSandboxBackend(options)).pendingReview("A")).toBeUndefined();
  });

  it.each(["applied", "progress", "decided"])("answers for what the log holds after an error at %s", async (at) => {
    const { options, area, review, disk } = await pending({ "B.md": "b" }, (name) => {
      if (name === at) throw new Error("no space left");
    });
    const kept = at === "decided";
    if (kept) await area.decide(review, "keep", allow);
    else await expect(area.decide(review, "keep", allow)).rejects.toMatchObject({ code: "conflict" });
    expect(disk("B.md")).toBe(kept ? "new B.md" : "b");
    const reopened = await openSandboxBackend(options);
    expect(reopened.pendingReview("A")).toEqual(kept ? undefined : review);
  });

  it.skipIf(!canLockFolders)("undoes an interrupted Keep it can't finish, so other threads go on", async () => {
    const { options, review, disk } = await pending({ "B.md": "b", "Locked/C.md": "c" });
    expect(await worker(options, { action: "keep", boundary: "applied", step: 2, review }).exited).toBe(0);
    expect(disk("B.md")).toBe("new B.md");
    const folder = path.join(options.spaceRoot, "Locked");
    chmodSync(folder, 0o555);
    onTestFinished(() => chmodSync(folder, 0o755));
    const area = await openSandboxBackend(options);
    expect(area.pendingReview("A")).toEqual(review);
    expect(disk("B.md")).toBe("b");
    expect(existsSync(path.join(options.spaceRoot, "Added.md"))).toBe(false);
    const other = area.begin(area.thread("B"));
    await area.stage(call(other), [{ kind: "create", path: "Other.md", content: "other" }], allow);
    await area.decide(area.review(other), "keep", allow);
    expect(disk("Other.md")).toBe("other");
  });

  it("opens a copied space with its reviews and refuses only an edit whose file differs there", async () => {
    const { options, review } = await pending({ "B.md": "b" });
    const spaceRoot = tempDir();
    writeFileSync(path.join(spaceRoot, "B.md"), "older");
    const copy = await openSandboxBackend({ ...options, spaceRoot });
    expect(copy.pendingReview("A")).toEqual(review);
    await expect(copy.decide(review, "keep", allow)).rejects.toMatchObject({ code: "conflict" });
    writeFileSync(path.join(spaceRoot, "B.md"), "b");
    await copy.decide(review, "keep", allow);
    expect(readFileSync(path.join(spaceRoot, "B.md"), "utf8")).toBe("new B.md");
    expect(readFileSync(path.join(options.spaceRoot, "B.md"), "utf8")).toBe("b");
  });
});

describe("files nobody touched", () => {
  /** The files opened from here on, by their paths. */
  function openedFiles() {
    const { openSync } = fs;
    const opened: string[] = [];
    fs.openSync = (file, ...rest) => {
      opened.push(String(file));
      return openSync(file, ...rest);
    };
    syncBuiltinESMExports();
    onTestFinished(() => {
      fs.openSync = openSync;
      syncBuiltinESMExports();
    });
    return opened;
  }

  it("opens no media, kept or waiting, for a read or an edit of a note", async () => {
    const options = fixture({ "A.md": "original", "B.md": "other" });
    const media = Buffer.alloc(2 * 1024 * 1024, 7);
    writeFileSync(path.join(options.spaceRoot, "Kept.mp4"), media);
    writeFileSync(path.join(options.spaceRoot, "Kept.jpg"), media.subarray(0, 4096));
    const area = await openSandboxBackend(options);
    const other = area.begin(area.thread("B"));
    const job = { set: other, jobId: "render", step: testStep, inputs: "scene", path: "Waiting.mp4" };
    await area.reserveJob(job, allow);
    await area.settleJob(job, media.fill(9), allow);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3_000 });
    onTestFinished(() => void vi.useRealTimers());
    await area.refresh();
    const window = await openSandboxBackend(options);

    const opened = openedFiles();
    for (const backend of [area, window]) {
      await backend.refresh();
      expect(backend.working().readText("A.md")).toMatch(/original|edit/);
      const set = backend.begin(backend.thread("A"));
      const edit = replace(backend.working(), "A.md", "edit");
      await backend.stage(call(set, backend === area ? "one" : "two"), [edit], allow);
    }
    const waiting = createHash("sha256").update(media).digest("hex");
    const unrelated = opened.filter((file) => /\.(mp4|jpg)$|B\.md$/.test(file) || file.endsWith(waiting));
    expect(opened.length).toBeGreaterThan(0);
    expect(unrelated).toEqual([]);

    const before = revision(area.kept(), "Kept.mp4");
    rewriteFile(path.join(options.spaceRoot, "Kept.mp4"), media.fill(5));
    await area.refresh();
    expect(revision(area.kept(), "Kept.mp4")).not.toBe(before);
    expect(area.kept().readBytes("Kept.mp4", { start: 0, end: 0 })).toEqual(new Uint8Array([5]));
    expect(area.working().readBytes("Waiting.mp4", { start: 0, end: 0 })).toEqual(new Uint8Array([9]));
  });

  it("saves a working copy changed from outside, one just as long too", async () => {
    const options = fixture();
    const area = await openSandboxBackend(options);
    const set = area.begin(area.thread("A"));
    await area.stage(call(set), [replace(area.working(), "A.md", "pending")], allow);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3_000 });
    onTestFinished(() => void vi.useRealTimers());
    await area.refresh();
    const base = path.join(options.hostDir, "waiting", "default");
    rewriteFile(path.join(base, "files", "A.md"), "outside");
    await area.refresh();
    expect(readFileSync(path.join(base, "files", "A.md"), "utf8")).toBe("pending");
    const [saved] = readdirSync(path.join(base, "recovery"));
    expect(readFileSync(path.join(base, "recovery", saved, "A.md"), "utf8")).toBe("outside");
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
    const tmp = path.join(options.hostDir, "waiting", "default", "tmp");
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
    const job = { set, jobId: "render", step: testStep, inputs: "scene", path: "Clip.mp4" };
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
    writeFileSync(path.join(options.hostDir, "waiting", "default", "versions", hash), "corrupt");
    expect(() => view.readText("A.md")).toThrow(expect.objectContaining({ code: "storage" }));
    await expect(area.decide(review, "keep", allow)).rejects.toMatchObject({ code: "storage" });
    await expect(openSandboxBackend(options)).rejects.toMatchObject({ code: "storage" });
    expect(readFileSync(path.join(options.spaceRoot, "A.md"), "utf8")).toBe("original");
  });

  const omitted = ["Notes/.secrets"];
  if (process.platform !== "win32") omitted.push("Notes/A.md:Zone.Identifier", "Notes/Who?/B.md", "Notes/X\\Y.md");
  it.each(omitted)("protects %s and its visible siblings from parent deletion", async (child) => {
    const options = fixture({ "Notes/A.md": "original", [child]: "hidden" });
    const area = await openSandboxBackend(options);
    expect(area.working().list("Notes")).toMatchObject([{ path: "Notes/A.md" }]);
    const set = area.begin(area.thread("A"));
    await area.stage(
      call(set),
      [{ kind: "delete", path: "Notes", expected: revision(area.working(), "Notes") }],
      allow,
    );
    await expect(area.decide(area.review(set), "keep", allow)).rejects.toMatchObject({ code: "conflict" });
    const reopened = await openSandboxBackend(options);
    expect(reopened.kept().readText("Notes/A.md")).toBe("original");
    expect(readFileSync(path.join(options.spaceRoot, child), "utf8")).toBe("hidden");
    await reopened.decide(reopened.review(set), "discard", allow);
  });
});
