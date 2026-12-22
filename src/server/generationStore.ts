// Where a space's generation log is kept: host state in the space's own host
// folder, never inside the space (docs/architecture.md, Space identity and
// state ownership), one file of lines per local day, readable only by the
// user's own account.
import { appendFile, mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { withHostStateLock } from "../config/hostStateFile.ts";
import { globalGenerationsDir } from "../config/loadConfig.ts";
import { localDay } from "../protocol/localDay.ts";
import { writeFileAtomic } from "./spaceFiles.ts";

/** One line of the log, as a row: its id, its space, when, what kind of
 * line it is, and that kind's own fields. */
export interface GenerationLine {
  id: string;
  spaceId: string;
  at: number;
  kind: string;
  [field: string]: unknown;
}

/** Where generation lines are kept, by space. A host with other storage
 * installs its own before any line is written. */
export interface GenerationStore {
  /** Adds a line after every line already kept. */
  append(line: GenerationLine): Promise<void>;
  /** The space's lines from `since` on, oldest first, lines of the same
   * moment in the order they were added. */
  read(spaceId: string, since: number): Promise<GenerationLine[]>;
  /** Puts `change`'s line in place of each line it returns another for. A
   * line it hands back, or one that can't be read, stays byte for byte. */
  rewrite(spaceId: string, change: (line: GenerationLine) => GenerationLine): Promise<void>;
  /** Removes every line kept on a day before `before`'s. */
  prune(spaceId: string, before: number): Promise<void>;
  /** Removes every line the space has. */
  clear(spaceId: string): Promise<void>;
}

let installed: GenerationStore | undefined;

export function installGenerationStore(store: GenerationStore): void {
  installed = store;
}

export function generationStore(): GenerationStore {
  installed ??= createFileGenerationStore();
  return installed;
}

const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

function isLine(value: unknown): value is GenerationLine {
  const line = value as Partial<GenerationLine> | null;
  return (
    typeof line?.id === "string" &&
    typeof line.spaceId === "string" &&
    typeof line.at === "number" &&
    typeof line.kind === "string"
  );
}

// A line cut short by a crash parses as nothing and is skipped, so the next
// append starts on a line of its own.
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

export function createFileGenerationStore(dirOf: (spaceId: string) => string = globalGenerationsDir): GenerationStore {
  const days = async (dir: string): Promise<string[]> =>
    (await readdir(dir).catch((): string[] => [])).flatMap((name) => DAY_FILE.exec(name)?.[1] ?? []).sort();
  return {
    // Locked across processes: the app and a one-off run may both write a
    // day's file, and two appends must never interleave.
    async append(line) {
      const dir = dirOf(line.spaceId);
      const file = path.join(dir, `${localDay(new Date(line.at))}.jsonl`);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await withHostStateLock(dir, async () => {
        const text = `${JSON.stringify(line)}\n`;
        await appendFile(file, (await endsLine(file)) ? text : `\n${text}`, { encoding: "utf8", mode: 0o600 });
      });
    },
    async read(spaceId, since) {
      const dir = dirOf(spaceId);
      const from = localDay(new Date(since));
      const lines: GenerationLine[] = [];
      for (const day of (await days(dir)).filter((each) => each >= from)) {
        const text = await readFile(path.join(dir, `${day}.jsonl`), "utf8").catch(() => "");
        for (const raw of text.split("\n")) {
          if (!raw.trim()) continue;
          try {
            const parsed: unknown = JSON.parse(raw);
            if (isLine(parsed) && parsed.at >= since) lines.push(parsed);
          } catch {
            // A torn line: the rest of the day still reads.
          }
        }
      }
      return lines.sort((a, b) => a.at - b.at);
    },
    async rewrite(spaceId, change) {
      const dir = dirOf(spaceId);
      if ((await days(dir)).length === 0) return;
      const changed = (raw: string): string => {
        try {
          const parsed: unknown = JSON.parse(raw);
          if (!isLine(parsed)) return raw;
          const next = change(parsed);
          return next === parsed ? raw : JSON.stringify(next);
        } catch {
          return raw;
        }
      };
      await withHostStateLock(dir, async () => {
        for (const day of await days(dir)) {
          const file = path.join(dir, `${day}.jsonl`);
          const text = await readFile(file, "utf8");
          const next = text.split("\n").map(changed).join("\n");
          if (next !== text) await writeFileAtomic(file, next, { mode: 0o600 });
        }
      });
    },
    async prune(spaceId, before) {
      const dir = dirOf(spaceId);
      const cutoff = localDay(new Date(before));
      const old = (await days(dir)).filter((day) => day < cutoff);
      if (old.length === 0) return;
      await withHostStateLock(dir, async () => {
        for (const day of old) await rm(path.join(dir, `${day}.jsonl`), { force: true });
      });
    },
    async clear(spaceId) {
      const dir = dirOf(spaceId);
      await withHostStateLock(dir, async () => {
        for (const day of await days(dir)) await rm(path.join(dir, `${day}.jsonl`), { force: true });
      });
    },
  };
}
