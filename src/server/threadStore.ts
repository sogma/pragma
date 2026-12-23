// Where a space's assistant threads are kept: host state in the space's own
// host folder, never inside the space (docs/architecture.md, Space identity
// and state ownership).
import { appendFile, mkdir, open, readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { withHostStateLock } from "../config/hostStateFile.ts";
import { globalThreadsDir } from "../config/loadConfig.ts";
import { isThreadId, type ThreadSummary } from "../protocol/api.ts";
import { chatFileMediaType } from "../protocol/chatFiles.ts";
import { entryNameKey, illegalEntryNameReason } from "../protocol/entryName.ts";
import { extensionForMediaType, RASTER_IMAGE_EXTENSIONS, rasterImageMediaTypeForPath } from "../protocol/types.ts";
import { writeFileAtomic } from "./spaceFiles.ts";
import { formatThreadEvents, parseThreadLog, summarizeThread, type ThreadEvent, threadSandboxId } from "./threadLog.ts";
import { WorkAreaError } from "./workArea/spaceFS.ts";

/** A file a thread keeps: its bytes, and their media type. */
export interface ChatImageData {
  mediaType: string;
  data: Uint8Array;
}

interface ThreadView {
  sandboxId: string | undefined;
}

/** Where threads are kept, by space id and thread id, each as its events in the
 * order they happened, with the images made in it and the files added to it.
 * A host with other storage installs its own before any thread is read. */
export interface ThreadStore {
  /** Newest first. Omit the view only for space-wide bookkeeping, such
   * as following a moved folder in every thread's allowances. */
  list(spaceId: string, view?: ThreadView): Promise<ThreadSummary[]>;
  /** A thread's events, or undefined when there is no such thread. */
  read(spaceId: string, threadId: string): Promise<ThreadEvent[] | undefined>;
  /** Adds events at a thread's end, starting the thread when there is none. */
  append(spaceId: string, threadId: string, events: readonly ThreadEvent[]): Promise<void>;
  /** Keeps an image with a thread as `<stem> <n>`, `n` the lowest number no
   * image of the thread has with that stem, and resolves with the name it
   * took. */
  addImage(spaceId: string, threadId: string, stem: string, image: ChatImageData): Promise<string>;
  /** Keeps a file with a thread under `name`, or `<stem> <n>` with its
   * extension once that is taken, `n` from 2, and resolves with the name it
   * took. */
  addFile(spaceId: string, threadId: string, name: string, data: Uint8Array, view?: ThreadView): Promise<string>;
  /** A file the thread keeps, or undefined when it keeps none of that name. */
  readFile(spaceId: string, threadId: string, name: string, view?: ThreadView): Promise<ChatImageData | undefined>;
  /** Removes a thread and the files it keeps. */
  remove(spaceId: string, threadId: string, view: ThreadView): Promise<void>;
  clear(spaceId: string): Promise<void>;
}

/** Whether `name` can be one of a thread's files: one file name, legal in a
 * space too since a copy of it may land there, of a kind a thread keeps. */
export function isChatFileName(name: unknown): name is string {
  return (
    typeof name === "string" &&
    name.length <= 255 &&
    !/[\\/]/.test(name) &&
    illegalEntryNameReason(name) === null &&
    chatFileMediaType(name) !== undefined
  );
}

/** Whether `name` can be one of a thread's images, a raster image's. */
export function isChatImageName(name: unknown): name is string {
  return isChatFileName(name) && rasterImageMediaTypeForPath(name) !== undefined;
}

let installed: ThreadStore | undefined;

export function installThreadStore(store: ThreadStore): void {
  installed = store;
}

export function threadStore(): ThreadStore {
  installed ??= createFileThreadStore();
  return installed;
}

export async function readThreadInView(spaceId: string, threadId: string, sandboxId?: string) {
  const events = await threadStore().read(spaceId, threadId);
  return events && threadSandboxId(events) === sandboxId ? events : undefined;
}

const EXTENSION = ".jsonl";

interface Indexed {
  mtimeMs: number;
  size: number;
  sandboxId: string | undefined;
  summary: ThreadSummary | undefined;
}

/** One JSONL file per thread, named by its id, and a folder of the same id
 * beside it for its files; only a thread id or a file's name names a file,
 * so neither reaches a path outside the folder. The list is an index kept in
 * memory and checked against each file's time and size, so it reads again
 * only the threads that changed, whoever changed them.
 *
 * Writes take one lock for the whole folder, kept beside it: a lock a thread
 * of its own would outlive the thread, one more file in the folder each. */
export function createFileThreadStore(dirOf: (spaceId: string) => string = globalThreadsDir): ThreadStore {
  // By folder, so a test that moves the config folder never reads another's.
  const indexes = new Map<string, Map<string, Indexed>>();

  function indexOf(dir: string) {
    const index = indexes.get(dir) ?? new Map<string, Indexed>();
    indexes.set(dir, index);
    return index;
  }

  function fileOf(spaceId: string, threadId: string): string {
    return `${filesOf(spaceId, threadId)}${EXTENSION}`;
  }

  function filesOf(spaceId: string, threadId: string): string {
    if (!isThreadId(threadId)) throw new Error(`Not a thread id: ${threadId}`);
    return path.join(dirOf(spaceId), threadId);
  }

  // A line a crash cut short would swallow the next one written after it.
  async function endsLine(file: string): Promise<boolean> {
    const handle = await open(file, "r").catch(() => undefined);
    if (!handle) return true;
    try {
      const { size } = await handle.stat();
      if (size === 0) return true;
      const last = Buffer.alloc(1);
      await handle.read(last, 0, 1, size - 1);
      return last[0] === 0x0a;
    } finally {
      await handle.close();
    }
  }

  async function readEvents(file: string): Promise<ThreadEvent[] | undefined> {
    try {
      return parseThreadLog(await readFile(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  // A transcript can show dozens of pictures. Check the binding in the
  // same index as the thread list instead of parsing the log per picture.
  async function lookup(spaceId: string, threadId: string): Promise<Indexed | undefined> {
    const file = fileOf(spaceId, threadId);
    const index = indexOf(dirOf(spaceId));
    const facts = await stat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!facts) {
      index.delete(threadId);
      return;
    }
    const known = index.get(threadId);
    if (known && known.mtimeMs === facts.mtimeMs && known.size === facts.size) return known;
    const events = await readEvents(file);
    const entry = {
      mtimeMs: facts.mtimeMs,
      size: facts.size,
      sandboxId: events && threadSandboxId(events),
      summary: events && summarizeThread(threadId, events),
    };
    index.set(threadId, entry);
    return entry;
  }

  // A file comes ahead of the turn that starts its thread, whose first events
  // say which view it belongs to.
  async function outOfView(spaceId: string, threadId: string, view: ThreadView | undefined): Promise<boolean> {
    if (!view) return false;
    const thread = await lookup(spaceId, threadId);
    return thread !== undefined && thread.sandboxId !== view.sandboxId;
  }

  // A stem and number taken in any type stays taken, so two files never
  // differ by their extension alone. Number 0 is the stem alone.
  function keep(
    spaceId: string,
    threadId: string,
    stem: string,
    extension: string,
    data: Uint8Array,
    from: number,
    view?: ThreadView,
  ) {
    const dir = filesOf(spaceId, threadId);
    return withHostStateLock(dirOf(spaceId), async () => {
      if (await outOfView(spaceId, threadId, view)) throw new WorkAreaError("unavailable", "No such thread");
      await mkdir(dir, { recursive: true });
      const taken = new Set((await readdir(dir)).map((name) => entryNameKey(name.replace(/\.[^.]*$/, ""))));
      const numbered = (number: number) => (number === 0 ? stem : `${stem} ${number}`);
      let number = from;
      while (taken.has(entryNameKey(numbered(number)))) number = number === 0 ? 2 : number + 1;
      const name = `${numbered(number)}${extension}`;
      if (!isChatFileName(name)) throw new Error(`Not a name for a thread's file: ${name}`);
      await writeFileAtomic(path.join(dir, name), data);
      return name;
    });
  }

  return {
    async list(spaceId, view) {
      const dir = dirOf(spaceId);
      const index = indexOf(dir);
      const names = await readdir(dir).catch((): string[] => []);
      const ids = names.filter((name) => name.endsWith(EXTENSION)).map((name) => name.slice(0, -EXTENSION.length));
      const present = new Set(ids.filter(isThreadId));
      for (const id of index.keys()) if (!present.has(id)) index.delete(id);
      const entries = await Promise.all([...present].map((id) => lookup(spaceId, id)));
      return entries
        .flatMap((entry) => (entry?.summary && (!view || entry.sandboxId === view.sandboxId) ? [entry.summary] : []))
        .sort((a, b) => b.updated - a.updated || b.created - a.created);
    },
    read: (spaceId, threadId) => readEvents(fileOf(spaceId, threadId)),
    async append(spaceId, threadId, events) {
      const file = fileOf(spaceId, threadId);
      if (events.length === 0) return;
      await withHostStateLock(dirOf(spaceId), async () => {
        // Two hosts can both see a fresh ID. Only the first append may
        // bind it to a view and agent, including for two built-in turns.
        if (events.some((event) => event.type === "created") && (await readEvents(file))?.length)
          throw new WorkAreaError("conflict", "This thread has already started. Reopen it before sending.");
        await mkdir(path.dirname(file), { recursive: true });
        const lines = formatThreadEvents(events);
        await appendFile(file, (await endsLine(file)) ? lines : `\n${lines}`, "utf8");
      });
    },
    async addImage(spaceId, threadId, stem, image) {
      const extension = extensionForMediaType(image.mediaType, RASTER_IMAGE_EXTENSIONS) ?? "png";
      return keep(spaceId, threadId, stem, `.${extension}`, image.data, 1);
    },
    async addFile(spaceId, threadId, name, data, view) {
      if (!isChatFileName(name)) throw new Error(`Not a name for a thread's file: ${name}`);
      const dot = name.lastIndexOf(".");
      return keep(spaceId, threadId, name.slice(0, dot), name.slice(dot), data, 0, view);
    },
    async readFile(spaceId, threadId, name, view) {
      const mediaType = chatFileMediaType(name);
      if (!isChatFileName(name) || mediaType === undefined) return undefined;
      if (await outOfView(spaceId, threadId, view)) return undefined;
      try {
        return { mediaType, data: await readFile(path.join(filesOf(spaceId, threadId), name)) };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
    },
    async remove(spaceId, threadId, view) {
      const file = fileOf(spaceId, threadId);
      const files = filesOf(spaceId, threadId);
      await withHostStateLock(dirOf(spaceId), async () => {
        const events = await readEvents(file);
        if (events && threadSandboxId(events) !== view.sandboxId)
          throw new WorkAreaError("unavailable", "No such thread");
        if (!events && view.sandboxId) return;
        await rm(file, { force: true });
        await rm(files, { recursive: true, force: true });
      });
      indexes.get(dirOf(spaceId))?.delete(threadId);
    },
    async clear(spaceId) {
      const dir = dirOf(spaceId);
      await withHostStateLock(dir, () => rm(dir, { recursive: true, force: true }));
      indexes.delete(dir);
    },
  };
}
