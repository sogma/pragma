// Whether a folder tree changed, without walking it on request. Each root a
// client asks about is followed — watched where the filesystem sends events,
// its folders polled where it sends none — until nobody has asked for a
// while. A version names one stretch of following, so a restart
// reads as a change and a client re-reads whatever it may have missed.

import { createHash } from "node:crypto";
import { type FSWatcher, watch } from "node:fs";
import { lstat, readdir, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { isHiddenName } from "../protocol/entryName.ts";
import { isHiddenPath } from "../protocol/relativeReference.ts";

export interface ChangeFeeds {
  /** The version of the tree at `root`, following it from now on if it was
   * not already. Two equal versions mean nothing the tree lists changed in
   * between; a different one means something may have. */
  version(root: string): string;
}

export interface LocalChangeFeedOptions {
  /** How long a root is followed after it was last asked about. */
  idleMs?: number;
  /** How often a root that sends no events has its folders read. */
  pollMs?: number;
  /** Polls even where events would arrive. */
  poll?: boolean;
}

// A Windows drive under WSL: 9p delivers no change events at all, from
// either side.
const V9FS_MAGIC = 0x01021997;

// One recursive watch hears everything on macOS and Windows. Node's on Linux
// watches each file, and a save that renames a new file over one leaves that
// watch on the old file, deaf to every later change: anywhere but those two,
// each folder is watched on its own.
const WATCHES_RECURSIVELY = process.platform === "darwin" || process.platform === "win32";

// The tree never lists a dot entry, so nothing under one is a change to it:
// a `.git` busy with a commit, or the space's own `.pragma` state.
function isHidden(relativePath: string): boolean {
  return isHiddenPath(relativePath.replace(/\\/g, "/"));
}

async function sendsNoEvents(root: string): Promise<boolean> {
  try {
    return (await statfs(root)).type === V9FS_MAGIC;
  } catch {
    return false;
  }
}

/** Every visible folder under `root`, as its modified time and the visible
 * names it lists, folded into one digest.
 *
 * The names are not redundant with the time: on an exFAT or FAT drive,
 * adding, removing or renaming an entry leaves its folder's time as it was. */
async function folderStates(root: string): Promise<string> {
  const lines: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    const [info, entries] = await Promise.all([stat(dir), readdir(dir, { withFileTypes: true })]);
    const visible = entries.filter((entry) => !isHiddenName(entry.name));
    const names = visible.map((entry) => `${entry.isDirectory() ? "d" : "f"}:${entry.name}`).sort();
    lines.push(`${dir}\t${info.mtimeMs}\t${names.join("\0")}`);
    await Promise.all(visible.filter((entry) => entry.isDirectory()).map((entry) => walk(path.join(dir, entry.name))));
  };
  await walk(root);
  return createHash("sha256").update(lines.sort().join("\n")).digest("hex");
}

const isGone = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
};

/** Watches every visible folder under `root` on its own, calling `onChange`
 * for each change to what one holds. `failed` settles once a watch can't be
 * kept, the root gone or the system out of watches, and nothing is watched
 * from then on. */
function watchFolders(root: string, onChange: () => void): { close: () => void; failed: Promise<void> } {
  const watchers = new Map<string, FSWatcher>();
  let rootIno: number | undefined;
  let closed = false;
  let markFailed = () => {};
  const failed = new Promise<void>((resolve) => {
    markFailed = resolve;
  });
  const close = () => {
    closed = true;
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
  };
  const fail = () => {
    if (closed) return;
    close();
    markFailed();
  };

  // A folder that goes before its watch or listing is in place is left to
  // its parent's event; only the root's going is a failure.
  async function add(dir: string): Promise<void> {
    if (closed || watchers.has(dir)) return;
    try {
      const watcher = watch(dir, { persistent: false }, (event, name) => {
        if (!name || isHiddenName(name)) return;
        onChange();
        if (event === "rename") void settle(dir, name);
      });
      watcher.on("error", fail);
      watchers.set(dir, watcher);
      const entries = await readdir(dir, { withFileTypes: true });
      const folders = entries.filter((entry) => entry.isDirectory() && !isHiddenName(entry.name));
      await Promise.all(folders.map((entry) => add(path.join(dir, entry.name))));
    } catch (error) {
      if (dir === root || !isGone(error)) fail();
    }
  }

  function drop(dir: string): void {
    for (const [folder, watcher] of watchers) {
      if (folder !== dir && !folder.startsWith(`${dir}${path.sep}`)) continue;
      watcher.close();
      watchers.delete(folder);
    }
  }

  // An entry came, went or was renamed. A folder there is watched afresh with
  // everything in it, and the version moves again once it is: a file written
  // into it before then went unheard.
  //
  // A watch reports its own folder moved or removed under that folder's name,
  // as it would a child of that name: the root counts as gone unless it is
  // still the folder watched, which a new one made in its place is not.
  async function settle(dir: string, name: string): Promise<void> {
    const entry = path.join(dir, name);
    const isFolder = await lstat(entry).then(
      (info) => info.isDirectory(),
      () => false,
    );
    if (closed) return;
    drop(entry);
    if (isFolder) {
      await add(entry);
      if (!closed) onChange();
    } else if (dir === root && name === path.basename(root)) {
      const ino = await lstat(root).then(
        (info) => info.ino,
        () => undefined,
      );
      if (ino !== rootIno) fail();
    }
  }

  void lstat(root).then((info) => {
    rootIno = info.ino;
    return add(root);
  }, fail);
  return { close, failed };
}

interface Feed {
  id: string;
  count: number;
  stop: () => void;
  idle?: ReturnType<typeof setTimeout>;
}

let feedsStarted = 0;

export function createLocalChangeFeeds(options: LocalChangeFeedOptions = {}): ChangeFeeds {
  const idleMs = options.idleMs ?? 60_000;
  const pollMs = options.pollMs ?? 3_000;
  const feeds = new Map<string, Feed>();

  function follow(root: string): Feed {
    feedsStarted += 1;
    const feed: Feed = { id: feedsStarted.toString(36), count: 0, stop: () => undefined };
    let stopped = false;
    let teardown = () => {};
    feed.stop = () => {
      stopped = true;
      teardown();
    };

    // A missing root reads as unchanged until it is back.
    const poll = () => {
      let last: string | undefined;
      let reading = false;
      const read = async () => {
        if (reading) return;
        reading = true;
        try {
          const state = await folderStates(root);
          if (last !== undefined && state !== last) feed.count += 1;
          last = state;
        } catch {
          // see above
        } finally {
          reading = false;
        }
      };
      void read();
      const timer = setInterval(read, pollMs);
      timer.unref();
      teardown = () => clearInterval(timer);
    };

    void (async () => {
      const polled = options.poll || (await sendsNoEvents(root));
      if (stopped) return;
      if (polled) return poll();
      // A watch that fails later (the root removed, the watch limit hit)
      // falls back to polling rather than going quiet.
      const fallBack = () => {
        if (!stopped) poll();
      };
      if (!WATCHES_RECURSIVELY) {
        const folders = watchFolders(root, () => {
          feed.count += 1;
        });
        teardown = folders.close;
        void folders.failed.then(fallBack);
        return;
      }
      let watcher: FSWatcher;
      try {
        watcher = watch(root, { recursive: true, persistent: false }, (_event, filename) => {
          if (filename && isHidden(filename.toString())) return;
          feed.count += 1;
        });
      } catch {
        return poll();
      }
      watcher.on("error", () => {
        watcher.close();
        fallBack();
      });
      teardown = () => watcher.close();
    })();
    return feed;
  }

  return {
    version(root) {
      const key = path.resolve(root);
      let feed = feeds.get(key);
      if (!feed) {
        feed = follow(key);
        feeds.set(key, feed);
      }
      const followed = feed;
      clearTimeout(followed.idle);
      followed.idle = setTimeout(() => {
        followed.stop();
        if (feeds.get(key) === followed) feeds.delete(key);
      }, idleMs);
      followed.idle.unref();
      return `${followed.id}.${followed.count}`;
    },
  };
}
