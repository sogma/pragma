// Where a space's Copilot chats are kept: host state in the space's own host
// folder, never inside the space (docs/architecture.md, Space identity and
// state ownership).
import { appendFile, mkdir, open, readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { withHostStateLock } from "../config/hostStateFile.ts";
import { globalChatSessionsDir } from "../config/loadConfig.ts";
import { type ChatSummary, isChatId } from "../protocol/api.ts";
import { entryNameKey, illegalEntryNameReason } from "../protocol/entryName.ts";
import { extensionForMediaType, RASTER_IMAGE_EXTENSIONS, rasterImageMediaTypeForPath } from "../protocol/types.ts";
import { type ChatEvent, formatChatEvents, parseChatLog, summarizeChat } from "./chatLog.ts";
import { writeFileAtomic } from "./spaceFiles.ts";

/** An image a chat keeps: its bytes, and their media type. */
export interface ChatImageData {
  mediaType: string;
  data: Uint8Array;
}

/** Where chats are kept, by space id and chat id, each as its events in the
 * order they happened, with the images made in it. A host with other storage
 * installs its own before any chat is read. */
export interface ChatStore {
  /** Every chat of the space that was asked anything, newest first. */
  list(spaceId: string): Promise<ChatSummary[]>;
  /** A chat's events, or undefined when there is no such chat. */
  read(spaceId: string, chatId: string): Promise<ChatEvent[] | undefined>;
  /** Adds events at a chat's end, starting the chat when there is none. */
  append(spaceId: string, chatId: string, events: readonly ChatEvent[]): Promise<void>;
  /** Keeps an image with a chat as `<stem> <n>`, `n` the lowest number no
   * image of the chat has with that stem, and resolves with the name it took. */
  addImage(spaceId: string, chatId: string, stem: string, image: ChatImageData): Promise<string>;
  /** An image the chat keeps, or undefined when it keeps none of that name. */
  readImage(spaceId: string, chatId: string, name: string): Promise<ChatImageData | undefined>;
  /** Removes a chat and the images made in it. */
  remove(spaceId: string, chatId: string): Promise<void>;
  clear(spaceId: string): Promise<void>;
}

/** Whether `name` can be one of a chat's images: one file name, legal in a
 * space too since a copy of it may land there, and a raster image's. */
export function isChatImageName(name: unknown): name is string {
  return (
    typeof name === "string" &&
    name.length <= 255 &&
    !/[\\/]/.test(name) &&
    illegalEntryNameReason(name) === null &&
    rasterImageMediaTypeForPath(name) !== undefined
  );
}

let installed: ChatStore | undefined;

export function installChatStore(store: ChatStore): void {
  installed = store;
}

export function chatStore(): ChatStore {
  installed ??= createFileChatStore();
  return installed;
}

const EXTENSION = ".jsonl";

interface Indexed {
  mtimeMs: number;
  size: number;
  summary: ChatSummary | undefined;
}

/** One JSONL file per chat, named by its id, and a folder of the same id
 * beside it for its images; only a chat id or an image's name names a file,
 * so neither reaches a path outside the folder. The list is an index kept in
 * memory and checked against each file's time and size, so it reads again
 * only the chats that changed, whoever changed them.
 *
 * Writes take one lock for the whole folder, kept beside it: a lock a chat
 * of its own would outlive the chat, one more file in the folder each. */
export function createFileChatStore(dirOf: (spaceId: string) => string = globalChatSessionsDir): ChatStore {
  // By folder, so a test that moves the config folder never reads another's.
  const indexes = new Map<string, Map<string, Indexed>>();

  function fileOf(spaceId: string, chatId: string): string {
    return `${imagesOf(spaceId, chatId)}${EXTENSION}`;
  }

  function imagesOf(spaceId: string, chatId: string): string {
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

  return {
    async list(spaceId) {
      const dir = dirOf(spaceId);
      const index = indexes.get(dir) ?? new Map<string, Indexed>();
      indexes.set(dir, index);
      const names = await readdir(dir).catch((): string[] => []);
      const ids = names.filter((name) => name.endsWith(EXTENSION)).map((name) => name.slice(0, -EXTENSION.length));
      const present = new Set(ids.filter(isChatId));
      for (const id of index.keys()) if (!present.has(id)) index.delete(id);
      await Promise.all(
        [...present].map(async (id) => {
          const file = path.join(dir, `${id}${EXTENSION}`);
          const facts = await stat(file).catch(() => undefined);
          if (!facts) return index.delete(id);
          const known = index.get(id);
          if (known && known.mtimeMs === facts.mtimeMs && known.size === facts.size) return;
          const events = await readEvents(file);
          index.set(id, { mtimeMs: facts.mtimeMs, size: facts.size, summary: events && summarizeChat(id, events) });
        }),
      );
      return [...index.values()]
        .flatMap(({ summary }) => (summary ? [summary] : []))
        .sort((a, b) => b.updated - a.updated || b.created - a.created);
    },
    read: (spaceId, chatId) => readEvents(fileOf(spaceId, chatId)),
    async append(spaceId, chatId, events) {
      const file = fileOf(spaceId, chatId);
      if (events.length === 0) return;
      await withHostStateLock(dirOf(spaceId), async () => {
        await mkdir(path.dirname(file), { recursive: true });
        const lines = formatChatEvents(events);
        await appendFile(file, (await endsLine(file)) ? lines : `\n${lines}`, "utf8");
      });
    },
    async addImage(spaceId, chatId, stem, image) {
      const dir = imagesOf(spaceId, chatId);
      const extension = extensionForMediaType(image.mediaType, RASTER_IMAGE_EXTENSIONS) ?? "png";
      return withHostStateLock(dirOf(spaceId), async () => {
        await mkdir(dir, { recursive: true });
        // A stem and number taken in any type stays taken, so two images
        // never differ by their extension alone.
        const taken = new Set((await readdir(dir)).map((name) => entryNameKey(name.replace(/\.[^.]*$/, ""))));
        let number = 1;
        while (taken.has(entryNameKey(`${stem} ${number}`))) number++;
        const name = `${stem} ${number}.${extension}`;
        if (!isChatImageName(name)) throw new Error(`Not a name for a chat's image: ${name}`);
        await writeFileAtomic(path.join(dir, name), image.data);
        return name;
      });
    },
    async readImage(spaceId, chatId, name) {
      const mediaType = rasterImageMediaTypeForPath(name);
      if (!isChatImageName(name) || mediaType === undefined) return undefined;
      try {
        return { mediaType, data: await readFile(path.join(imagesOf(spaceId, chatId), name)) };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
    },
    async remove(spaceId, chatId) {
      const file = fileOf(spaceId, chatId);
      const images = imagesOf(spaceId, chatId);
      await withHostStateLock(dirOf(spaceId), async () => {
        await rm(file, { force: true });
        await rm(images, { recursive: true, force: true });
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
