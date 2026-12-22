// Where a space's assistant chats are kept: host state in the space's own host
// folder, never inside the space (docs/architecture.md, Space identity and
// state ownership).
import { appendFile, mkdir, open, readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { withHostStateLock } from "../config/hostStateFile.ts";
import { globalChatSessionsDir } from "../config/loadConfig.ts";
import { type ChatSummary, isChatId } from "../protocol/api.ts";
import { chatFileMediaType } from "../protocol/chatFiles.ts";
import { entryNameKey, illegalEntryNameReason } from "../protocol/entryName.ts";
import { extensionForMediaType, RASTER_IMAGE_EXTENSIONS, rasterImageMediaTypeForPath } from "../protocol/types.ts";
import { type ChatEvent, chatSandboxId, formatChatEvents, parseChatLog, summarizeChat } from "./chatLog.ts";
import { writeFileAtomic } from "./spaceFiles.ts";
import { WorkAreaError } from "./workArea/spaceFS.ts";

/** A file a chat keeps: its bytes, and their media type. */
export interface ChatImageData {
  mediaType: string;
  data: Uint8Array;
}

interface ChatView {
  sandboxId: string | undefined;
}

/** Where chats are kept, by space id and chat id, each as its events in the
 * order they happened, with the images made in it and the files added to it.
 * A host with other storage installs its own before any chat is read. */
export interface ChatStore {
  /** Newest first. Omit the view only for space-wide bookkeeping, such
   * as following a moved folder in every thread's allowances. */
  list(spaceId: string, view?: ChatView): Promise<ChatSummary[]>;
  /** A chat's events, or undefined when there is no such chat. */
  read(spaceId: string, chatId: string): Promise<ChatEvent[] | undefined>;
  /** Adds events at a chat's end, starting the chat when there is none. */
  append(spaceId: string, chatId: string, events: readonly ChatEvent[]): Promise<void>;
  /** Keeps an image with a chat as `<stem> <n>`, `n` the lowest number no
   * image of the chat has with that stem, and resolves with the name it took. */
  addImage(spaceId: string, chatId: string, stem: string, image: ChatImageData): Promise<string>;
  /** Keeps a file with a chat under `name`, or `<stem> <n>` with its
   * extension once that is taken, `n` from 2, and resolves with the name it
   * took. */
  addFile(spaceId: string, chatId: string, name: string, data: Uint8Array, view?: ChatView): Promise<string>;
  /** A file the chat keeps, or undefined when it keeps none of that name. */
  readFile(spaceId: string, chatId: string, name: string, view?: ChatView): Promise<ChatImageData | undefined>;
  /** Removes a chat and the files it keeps. */
  remove(spaceId: string, chatId: string, view: ChatView): Promise<void>;
  clear(spaceId: string): Promise<void>;
}

/** Whether `name` can be one of a chat's files: one file name, legal in a
 * space too since a copy of it may land there, of a kind a chat keeps. */
export function isChatFileName(name: unknown): name is string {
  return (
    typeof name === "string" &&
    name.length <= 255 &&
    !/[\\/]/.test(name) &&
    illegalEntryNameReason(name) === null &&
    chatFileMediaType(name) !== undefined
  );
}

/** Whether `name` can be one of a chat's images, a raster image's. */
export function isChatImageName(name: unknown): name is string {
  return isChatFileName(name) && rasterImageMediaTypeForPath(name) !== undefined;
}

let installed: ChatStore | undefined;

export function installChatStore(store: ChatStore): void {
  installed = store;
}

export function chatStore(): ChatStore {
  installed ??= createFileChatStore();
  return installed;
}

export async function readChatInView(spaceId: string, chatId: string, sandboxId?: string) {
  const events = await chatStore().read(spaceId, chatId);
  return events && chatSandboxId(events) === sandboxId ? events : undefined;
}

const EXTENSION = ".jsonl";

interface Indexed {
  mtimeMs: number;
  size: number;
  sandboxId: string | undefined;
  summary: ChatSummary | undefined;
}

/** One JSONL file per chat, named by its id, and a folder of the same id
 * beside it for its files; only a chat id or a file's name names a file,
 * so neither reaches a path outside the folder. The list is an index kept in
 * memory and checked against each file's time and size, so it reads again
 * only the chats that changed, whoever changed them.
 *
 * Writes take one lock for the whole folder, kept beside it: a lock a chat
 * of its own would outlive the chat, one more file in the folder each. */
export function createFileChatStore(dirOf: (spaceId: string) => string = globalChatSessionsDir): ChatStore {
  // By folder, so a test that moves the config folder never reads another's.
  const indexes = new Map<string, Map<string, Indexed>>();

  function indexOf(dir: string) {
    const index = indexes.get(dir) ?? new Map<string, Indexed>();
    indexes.set(dir, index);
    return index;
  }

  function fileOf(spaceId: string, chatId: string): string {
    return `${filesOf(spaceId, chatId)}${EXTENSION}`;
  }

  function filesOf(spaceId: string, chatId: string): string {
    if (!isChatId(chatId)) throw new Error(`Not a chat id: ${chatId}`);
    return path.join(dirOf(spaceId), chatId);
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

  async function readEvents(file: string): Promise<ChatEvent[] | undefined> {
    try {
      return parseChatLog(await readFile(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  // A transcript can show dozens of pictures. Check the binding in the
  // same index as the thread list instead of parsing the log per picture.
  async function lookup(spaceId: string, chatId: string): Promise<Indexed | undefined> {
    const file = fileOf(spaceId, chatId);
    const index = indexOf(dirOf(spaceId));
    const facts = await stat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!facts) {
      index.delete(chatId);
      return;
    }
    const known = index.get(chatId);
    if (known && known.mtimeMs === facts.mtimeMs && known.size === facts.size) return known;
    const events = await readEvents(file);
    const entry = {
      mtimeMs: facts.mtimeMs,
      size: facts.size,
      sandboxId: events && chatSandboxId(events),
      summary: events && summarizeChat(chatId, events),
    };
    index.set(chatId, entry);
    return entry;
  }

  // A stem and number taken in any type stays taken, so two files never
  // differ by their extension alone. Number 0 is the stem alone.
  function keep(
    spaceId: string,
    chatId: string,
    stem: string,
    extension: string,
    data: Uint8Array,
    from: number,
    view?: ChatView,
  ) {
    const dir = filesOf(spaceId, chatId);
    return withHostStateLock(dirOf(spaceId), async () => {
      if (view && (await lookup(spaceId, chatId))?.sandboxId !== view.sandboxId)
        throw new WorkAreaError("unavailable", "No such chat");
      await mkdir(dir, { recursive: true });
      const taken = new Set((await readdir(dir)).map((name) => entryNameKey(name.replace(/\.[^.]*$/, ""))));
      const numbered = (number: number) => (number === 0 ? stem : `${stem} ${number}`);
      let number = from;
      while (taken.has(entryNameKey(numbered(number)))) number = number === 0 ? 2 : number + 1;
      const name = `${numbered(number)}${extension}`;
      if (!isChatFileName(name)) throw new Error(`Not a name for a chat's file: ${name}`);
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
      const present = new Set(ids.filter(isChatId));
      for (const id of index.keys()) if (!present.has(id)) index.delete(id);
      const entries = await Promise.all([...present].map((id) => lookup(spaceId, id)));
      return entries
        .flatMap((entry) => (entry?.summary && (!view || entry.sandboxId === view.sandboxId) ? [entry.summary] : []))
        .sort((a, b) => b.updated - a.updated || b.created - a.created);
    },
    read: (spaceId, chatId) => readEvents(fileOf(spaceId, chatId)),
    async append(spaceId, chatId, events) {
      const file = fileOf(spaceId, chatId);
      if (events.length === 0) return;
      await withHostStateLock(dirOf(spaceId), async () => {
        // Two hosts can both see a fresh ID. Only the first append may
        // bind it to a view and agent, including for two built-in turns.
        if (events.some((event) => event.type === "created") && (await readEvents(file))?.length)
          throw new WorkAreaError("conflict", "This thread has already started. Reopen it before sending.");
        await mkdir(path.dirname(file), { recursive: true });
        const lines = formatChatEvents(events);
        await appendFile(file, (await endsLine(file)) ? lines : `\n${lines}`, "utf8");
      });
    },
    async addImage(spaceId, chatId, stem, image) {
      const extension = extensionForMediaType(image.mediaType, RASTER_IMAGE_EXTENSIONS) ?? "png";
      return keep(spaceId, chatId, stem, `.${extension}`, image.data, 1);
    },
    async addFile(spaceId, chatId, name, data, view) {
      if (!isChatFileName(name)) throw new Error(`Not a name for a chat's file: ${name}`);
      const dot = name.lastIndexOf(".");
      return keep(spaceId, chatId, name.slice(0, dot), name.slice(dot), data, 0, view);
    },
    async readFile(spaceId, chatId, name, view) {
      const mediaType = chatFileMediaType(name);
      if (!isChatFileName(name) || mediaType === undefined) return undefined;
      if (view && (await lookup(spaceId, chatId))?.sandboxId !== view.sandboxId) return undefined;
      try {
        return { mediaType, data: await readFile(path.join(filesOf(spaceId, chatId), name)) };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
    },
    async remove(spaceId, chatId, view) {
      const file = fileOf(spaceId, chatId);
      const files = filesOf(spaceId, chatId);
      await withHostStateLock(dirOf(spaceId), async () => {
        const events = await readEvents(file);
        if (events && chatSandboxId(events) !== view.sandboxId) throw new WorkAreaError("unavailable", "No such chat");
        if (!events && view.sandboxId) return;
        await rm(file, { force: true });
        await rm(files, { recursive: true, force: true });
      });
      indexes.get(dirOf(spaceId))?.delete(chatId);
    },
    async clear(spaceId) {
      const dir = dirOf(spaceId);
      await withHostStateLock(dir, () => rm(dir, { recursive: true, force: true }));
      indexes.delete(dir);
    },
  };
}
