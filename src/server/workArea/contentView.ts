import { AsyncLocalStorage } from "node:async_hooks";
import type { Dirent, Stats } from "node:fs";
import path from "node:path";
import { isSpaceSkillAddress } from "../../protocol/agentsAddress.ts";
import { isHiddenPath } from "../../protocol/relativeReference.ts";
import { basenameOf, dirnameOf, parseRootedPath } from "../../protocol/rootedPath.ts";

type Changes = Map<string, string | null>;

/** An editor request sees one immutable projection. Ordinary reads, including
 * those on another request in this process, still use the registered root. */
export interface ContentView {
  readonly root: string;
  lookup(relative: string): string | null | undefined;
  merge(relative: string, dir: string, entries: Dirent[]): Dirent[];
}

const requests = new AsyncLocalStorage<ContentView>();
const versions = new WeakMap<object, string>();

export function currentContentView(): ContentView | undefined {
  return requests.getStore();
}

export function withContentView<T>(view: ContentView, read: () => T): T {
  return requests.run(view, read);
}

export function withoutContentView<T>(read: () => T): T {
  return requests.exit(read);
}

export function markContentVersion(stats: Stats, source: string): Stats {
  versions.set(stats, path.basename(source));
  return stats;
}

export function contentViewVersion(stats: Pick<Stats, "mtimeMs" | "size">): string | undefined {
  return versions.get(stats);
}

const no = () => false;

function listed(dir: string, name: string, directory: boolean): Dirent {
  return {
    parentPath: dir,
    name,
    isDirectory: () => directory,
    isFile: () => !directory,
    isBlockDevice: no,
    isCharacterDevice: no,
    isSymbolicLink: no,
    isFIFO: no,
    isSocket: no,
  };
}

export function createContentView(spaceRoot: string, entries: ReadonlyMap<string, string | null>): ContentView {
  const folders = new Map<string, Changes>();
  function add(relative: string, value: string | null) {
    const folder = dirnameOf(relative);
    const changes = folders.get(folder) ?? new Map<string, string | null>();
    changes.set(basenameOf(relative), value);
    folders.set(folder, changes);
  }
  for (const [relative, value] of entries) {
    const parsed = parseRootedPath(relative);
    if (!relative || parsed.root !== "space" || parsed.path !== relative) throw new Error("Invalid editor path");
    if (isHiddenPath(relative) && !isSpaceSkillAddress(relative)) continue;
    if (value !== null && value !== "directory" && !path.isAbsolute(value)) throw new Error("Invalid editor source");
    add(relative, value);
    // A pending child keeps its parent visible if another application removed
    // the kept folder. A deletion alone must never create a parent.
    if (value !== null) {
      for (let at = dirnameOf(relative); at && !entries.has(at); at = dirnameOf(at)) add(at, "directory");
    }
  }
  return {
    root: path.resolve(spaceRoot),
    lookup(relative) {
      const value = folders.get(dirnameOf(relative))?.get(basenameOf(relative));
      for (let at = dirnameOf(relative); at; at = dirnameOf(at)) {
        const parent = folders.get(dirnameOf(at))?.get(basenameOf(at));
        if (parent !== undefined && parent !== "directory") return null;
      }
      return value;
    },
    merge(relative, dir, entries) {
      const changes = folders.get(relative);
      if (!changes) return entries;
      const merged = new Map(entries.map((entry) => [entry.name, entry]));
      for (const [name, value] of changes) {
        if (merged.get(name)?.isSymbolicLink()) continue;
        if (value === null) merged.delete(name);
        else merged.set(name, listed(dir, name, value === "directory"));
      }
      return [...merged.values()];
    },
  };
}
