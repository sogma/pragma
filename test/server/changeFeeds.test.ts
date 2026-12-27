import { mkdirSync, rmSync } from "node:fs";
import { mkdir, rename, rm, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { type ChangeFeeds, createLocalChangeFeeds, type LocalChangeFeedOptions } from "../../src/server/changeFeeds.ts";
import { tempDir } from "../support/isolation.ts";

// Real folders and real timers: what is under test is whether a change on
// disk reaches the version, by either of the two ways it can.
let root: string;

beforeEach(async () => {
  root = tempDir("pragma-changes-");
  await mkdir(path.join(root, "notes"));
});

// The version once a quarter second passes without it moving: macOS reports
// what changed just before a watch began as if it changed after.
async function settledVersion(feeds: ChangeFeeds): Promise<string> {
  let version = feeds.version(root);
  while (await changesFrom(() => feeds.version(root), version, 250)) version = feeds.version(root);
  return version;
}

async function changesFrom(read: () => string, from: string, within = 3000): Promise<boolean> {
  const deadline = Date.now() + within;
  while (Date.now() < deadline) {
    if (read() !== from) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
}

describe.each([
  ["watched", { poll: false }],
  ["polled", { poll: true, pollMs: 50 }],
])("a %s tree", (_name, options) => {
  it("keeps its version while nothing changes", async () => {
    const feeds = createLocalChangeFeeds(options);
    const first = await settledVersion(feeds);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(feeds.version(root)).toBe(first);
  });

  it("moves its version when an entry is added in a nested folder", async () => {
    const feeds = createLocalChangeFeeds(options);
    const first = await settledVersion(feeds);
    await writeFile(path.join(root, "notes", "new.md"), "", "utf8");
    expect(await changesFrom(() => feeds.version(root), first)).toBe(true);
  });

  it("ignores what changes under a dot folder", async () => {
    await mkdir(path.join(root, ".git"));
    const feeds = createLocalChangeFeeds(options);
    const first = await settledVersion(feeds);
    await writeFile(path.join(root, ".git", "index"), "x", "utf8");
    expect(await changesFrom(() => feeds.version(root), first, 400)).toBe(false);
  });
});

// A save that renames a new file over the old one, as Pragma's own saves do,
// is a change every time, not only the first; so is anything in a folder
// made, moved in or removed after the watch began.
describe("a watched tree", () => {
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  async function watched(options: LocalChangeFeedOptions = {}): Promise<ChangeFeeds> {
    const feeds = createLocalChangeFeeds({ poll: false, ...options });
    await settledVersion(feeds);
    return feeds;
  }

  // Waits out a change's later events too, so the next change starts from a
  // version nothing earlier still moves.
  async function seen(feeds: ChangeFeeds, change: () => Promise<unknown>, within?: number): Promise<boolean> {
    const before = feeds.version(root);
    await change();
    const moved = await changesFrom(() => feeds.version(root), before, within);
    await pause(150);
    return moved;
  }

  async function replace(file: string, text: string): Promise<void> {
    const temp = path.join(path.dirname(file), `.${path.basename(file)}.tmp`);
    await writeFile(temp, text, "utf8");
    await rename(temp, file);
  }

  it("moves its version at every save of a file, whether the save replaces it or writes into it", async () => {
    const file = path.join(root, "notes", "a.md");
    await writeFile(file, "0", "utf8");
    const feeds = await watched();
    for (const text of ["1", "2", "3"]) expect(await seen(feeds, () => replace(file, text))).toBe(true);
    for (const text of ["4", "5"]) expect(await seen(feeds, () => writeFile(file, text, "utf8"))).toBe(true);
  });

  it("follows the folders made after it began", async () => {
    const feeds = await watched();
    const deep = path.join(root, "drafts", "one", "two");
    expect(await seen(feeds, () => mkdir(deep, { recursive: true }))).toBe(true);
    expect(await seen(feeds, () => writeFile(path.join(deep, "a.md"), "", "utf8"))).toBe(true);
  });

  it("follows a folder moved in, and lets go of one moved out", async () => {
    const outside = tempDir("pragma-outside-");
    await mkdir(path.join(outside, "moved", "inner"), { recursive: true });
    await writeFile(path.join(outside, "moved", "inner", "a.md"), "0", "utf8");
    const feeds = await watched();
    expect(await seen(feeds, () => rename(path.join(outside, "moved"), path.join(root, "moved")))).toBe(true);
    expect(await seen(feeds, () => writeFile(path.join(root, "moved", "inner", "a.md"), "1", "utf8"))).toBe(true);
    expect(await seen(feeds, () => rename(path.join(root, "moved"), path.join(outside, "back")))).toBe(true);
    const writeOutside = () => writeFile(path.join(outside, "back", "inner", "a.md"), "2", "utf8");
    expect(await seen(feeds, writeOutside, 400)).toBe(false);
  });

  // Polling hears no write into a file, so the last one here shows the
  // folders are still watched.
  it("keeps watching when folders come and go faster than it can watch them", async () => {
    const file = path.join(root, "notes", "a.md");
    await writeFile(file, "0", "utf8");
    const feeds = await watched();
    await Promise.all(
      Array.from({ length: 20 }, async (_, index) => {
        const folder = path.join(root, `brief-${index}`);
        await mkdir(path.join(folder, "inner"), { recursive: true });
        await rm(folder, { recursive: true });
      }),
    );
    await pause(200);
    expect(await seen(feeds, () => writeFile(file, "1", "utf8"))).toBe(true);
  });

  // Removed and made again in one tick, the new root is back before the
  // watch's event is handled, and can carry the old root's inode.
  it("follows a new root made in the old one's place", async () => {
    const feeds = await watched();
    rmSync(root, { recursive: true });
    mkdirSync(root);
    await pause(300);
    expect(await seen(feeds, () => writeFile(path.join(root, "new.md"), "", "utf8"))).toBe(true);
  });

  it("falls back to polling while its root is gone, and follows it when it is back", async () => {
    const feeds = await watched({ pollMs: 50 });
    await rm(root, { recursive: true });
    await pause(300);
    await mkdir(root);
    await pause(300);
    expect(await seen(feeds, () => writeFile(path.join(root, "new.md"), "", "utf8"))).toBe(true);
  });
});

// An exFAT or FAT drive leaves a folder's time as it was when an entry is
// added, removed or renamed. Setting the time back after each change stands
// in for one, to a whole second so it reads back exactly.
describe("a polled tree whose folders keep their times", () => {
  it("moves its version when an entry is added, renamed or removed", async () => {
    const folder = path.join(root, "notes");
    const keepTime = () => utimes(folder, 1_000_000, 1_000_000);
    await keepTime();
    const feeds = createLocalChangeFeeds({ poll: true, pollMs: 100 });
    feeds.version(root);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const seen = async (change: () => Promise<void>) => {
      const before = feeds.version(root);
      await change();
      await keepTime();
      return changesFrom(() => feeds.version(root), before, 1500);
    };
    expect(await seen(() => writeFile(path.join(folder, "new.md"), "", "utf8"))).toBe(true);
    expect(await seen(() => rename(path.join(folder, "new.md"), path.join(folder, "renamed.md")))).toBe(true);
    expect(await seen(() => rm(path.join(folder, "renamed.md")))).toBe(true);
  });
});

describe("a tree nobody asks about", () => {
  it("is let go, and the next version it is asked for reads as a change", async () => {
    const feeds = createLocalChangeFeeds({ idleMs: 50 });
    const first = feeds.version(root);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(feeds.version(root)).not.toBe(first);
  });
});
