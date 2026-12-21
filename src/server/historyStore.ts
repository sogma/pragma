// Where a space's earlier file versions are kept: host state beside its
// layout, never inside the space, so no copy or sync of the space holds them
// (docs/architecture.md, Space identity and state ownership).
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { globalHistoryDir } from "../config/loadConfig.ts";
import type { HistoryFile, HistoryVersion } from "../protocol/api.ts";
import { revisionOf, writeFileAtomic } from "./spaceFiles.ts";

export interface CanvasSnapshot {
  path: string;
  files: { name: string; data: Buffer }[];
}

interface SavedImages {
  path: string;
  files: { name: string; hash: string; size: number }[];
}

// Count shared pixels once, independently of the text limit. Drop whole
// versions so a restore never silently substitutes a newer image.
export const CANVAS_HISTORY_BYTES = 256 * 1024 * 1024;

/** Where versions are kept, by space id and space path, newest first. A host
 * with other storage installs its own before anything is written. */
export interface HistoryStore {
  files(spaceId: string): Promise<HistoryFile[]>;
  versions(spaceId: string, spacePath: string): Promise<HistoryVersion[]>;
  read(spaceId: string, spacePath: string, id: string): Promise<string | undefined>;
  images(spaceId: string, spacePath: string, id: string): Promise<CanvasSnapshot | undefined>;
  add(
    spaceId: string,
    spacePath: string,
    version: HistoryVersion,
    content: string,
    images?: CanvasSnapshot,
  ): Promise<void>;
  remove(spaceId: string, spacePath: string, ids: readonly string[]): Promise<void>;
  /** Re-keys every version at or under `from` to the same place under `to`. */
  move(spaceId: string, from: string, to: string): Promise<void>;
  clear(spaceId: string): Promise<void>;
}

let installed: HistoryStore | undefined;

export function installHistoryStore(store: HistoryStore): void {
  installed = store;
}

export function historyStore(): HistoryStore {
  installed ??= createLocalHistoryStore();
  return installed;
}

interface Entries {
  path: string;
  versions: HistoryVersion[];
  images?: Record<string, SavedImages>;
}

function isEntries(value: unknown): value is Entries {
  if (!value || typeof value !== "object") return false;
  const { path: spacePath, versions } = value as Partial<Entries>;
  return (
    typeof spacePath === "string" &&
    Array.isArray(versions) &&
    versions.every((version) => typeof version?.id === "string" && typeof version.time === "number")
  );
}

/** One folder per file, named by a hash of its space path so any path makes
 * a short, safe name; its entries.json names the path, so the store lists
 * without the space. Each version is a file of its own beside it. */
export function createLocalHistoryStore(canvasByteLimit = CANVAS_HISTORY_BYTES): HistoryStore {
  const fileDir = (spaceId: string, spacePath: string) =>
    path.join(globalHistoryDir(spaceId), createHash("sha256").update(spacePath).digest("hex"));
  const versionFile = (dir: string, id: string) => path.join(dir, `${id}.txt`);
  const entriesFile = (dir: string) => path.join(dir, "entries.json");
  const imageFile = (dir: string, hash: string) => {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Invalid History image key");
    return path.join(dir, `${hash}.image`);
  };

  function hashes(entries: Entries) {
    return new Set(Object.values(entries.images ?? {}).flatMap(({ files }) => files.map((file) => file.hash)));
  }

  async function keep(dir: string, entries: Entries, gone = new Set<string>()) {
    const remaining = new Set<string>();
    let bytes = 0;
    const versions = entries.versions.filter(({ id }) => {
      if (gone.has(id)) return false;
      const added = new Map<string, number>();
      for (const { hash, size } of entries.images?.[id]?.files ?? []) {
        if (!remaining.has(hash)) added.set(hash, size);
      }
      const size = [...added.values()].reduce((n, s) => n + s, 0);
      if (bytes + size > canvasByteLimit) {
        gone.add(id);
        return false;
      }
      bytes += size;
      for (const hash of added.keys()) remaining.add(hash);
      return true;
    });
    if (!versions.length) {
      await rm(dir, { recursive: true, force: true });
      return;
    }
    const images = { ...entries.images };
    for (const id of gone) delete images[id];
    await writeFileAtomic(
      entriesFile(dir),
      JSON.stringify({ path: entries.path, versions, ...(Object.keys(images).length ? { images } : {}) }),
    );
    for (const hash of hashes(entries)) {
      if (!remaining.has(hash)) await rm(imageFile(dir, hash), { force: true });
    }
    for (const id of gone) await rm(versionFile(dir, id), { force: true });
  }

  async function readEntries(dir: string): Promise<Entries | undefined> {
    try {
      const parsed: unknown = JSON.parse(await readFile(entriesFile(dir), "utf8"));
      return isEntries(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }

  async function everyFile(spaceId: string): Promise<{ dir: string; entries: Entries }[]> {
    const root = globalHistoryDir(spaceId);
    const names = await readdir(root).catch((): string[] => []);
    const read = await Promise.all(
      names.map(async (name) => ({ dir: path.join(root, name), entries: await readEntries(path.join(root, name)) })),
    );
    return read.filter((file): file is { dir: string; entries: Entries } => file.entries !== undefined);
  }

  return {
    async files(spaceId) {
      return (await everyFile(spaceId))
        .filter(({ entries }) => entries.versions.length > 0)
        .map(({ entries }) => ({ path: entries.path, latest: entries.versions[0].time }))
        .sort((a, b) => b.latest - a.latest);
    },
    async versions(spaceId, spacePath) {
      return (await readEntries(fileDir(spaceId, spacePath)))?.versions ?? [];
    },
    // Only an id the entries name is read, so no id reaches a path outside
    // the file's folder.
    async read(spaceId, spacePath, id) {
      const dir = fileDir(spaceId, spacePath);
      if (!(await readEntries(dir))?.versions.some((version) => version.id === id)) return undefined;
      return readFile(versionFile(dir, id), "utf8").catch(() => undefined);
    },
    async images(spaceId, spacePath, id) {
      const dir = fileDir(spaceId, spacePath);
      const entries = await readEntries(dir);
      if (!entries?.versions.some((version) => version.id === id)) return undefined;
      const snapshot = entries.images?.[id];
      if (!snapshot) return undefined;
      const files = await Promise.all(
        snapshot.files.map(async ({ name, hash }) => {
          const data = await readFile(imageFile(dir, hash));
          if (revisionOf(data) !== hash) throw new Error("Damaged canvas image in History");
          return { name, data };
        }),
      );
      return { path: snapshot.path, files };
    },
    async add(spaceId, spacePath, version, content, snapshot) {
      const dir = fileDir(spaceId, spacePath);
      await mkdir(dir, { recursive: true });
      const entries = (await readEntries(dir)) ?? { path: spacePath, versions: [] };
      if (snapshot) {
        const existing = hashes(entries);
        const files = [];
        for (const { name, data } of snapshot.files) {
          const hash = revisionOf(data);
          if (!existing.has(hash)) await writeFileAtomic(imageFile(dir, hash), data);
          existing.add(hash);
          files.push({ name, hash, size: data.byteLength });
        }
        entries.images ??= {};
        entries.images[version.id] = { path: snapshot.path, files };
      }
      await writeFileAtomic(versionFile(dir, version.id), content);
      entries.versions.unshift(version);
      await keep(dir, entries);
    },
    async remove(spaceId, spacePath, ids) {
      const dir = fileDir(spaceId, spacePath);
      const entries = await readEntries(dir);
      if (!entries) return;
      await keep(dir, entries, new Set(ids));
    },
    async move(spaceId, from, to) {
      for (const { dir, entries } of await everyFile(spaceId)) {
        if (entries.path !== from && !entries.path.startsWith(`${from}/`)) continue;
        const moved = to + entries.path.slice(from.length);
        const target = fileDir(spaceId, moved);
        if (target === dir) continue;
        // Joined to any versions already kept there, newest first.
        const there = await readEntries(target);
        await mkdir(target, { recursive: true });
        for (const hash of hashes(entries)) {
          await rename(imageFile(dir, hash), imageFile(target, hash));
        }
        for (const { id } of entries.versions) {
          await rename(versionFile(dir, id), versionFile(target, id)).catch(() => undefined);
        }
        const versions = [...entries.versions, ...(there?.versions ?? [])].sort((a, b) => b.time - a.time);
        await keep(target, { path: moved, versions, images: { ...there?.images, ...entries.images } });
        await rm(dir, { recursive: true, force: true });
      }
    },
    async clear(spaceId) {
      await rm(globalHistoryDir(spaceId), { recursive: true, force: true });
    },
  };
}
