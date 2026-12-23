import { createHash } from "node:crypto";
import { entryNamesIn } from "../../protocol/agentsAddress.ts";
import { illegalEntryNameReason } from "../../protocol/entryName.ts";
import { createPathIndex, findEntry } from "../../protocol/pathIndex.ts";
import { dirnameOf, formatRootedPath, isWithinAddress, parseRootedPath } from "../../protocol/rootedPath.ts";
import { byteHash, byteSize, copyBytes, type FileBytes } from "./byteSource.ts";
import { type SpaceEntry, type SpaceFS, type SpaceView, WorkAreaError } from "./spaceFS.ts";
import type { Content } from "./stagingBackend.ts";

export type Entries = Map<string, SpaceEntry>;

export function check(condition: unknown, code: WorkAreaError["code"], message: string): asserts condition {
  if (!condition) throw new WorkAreaError(code, message);
}

export function address(input: string, write = false): string {
  let parsed: ReturnType<typeof parseRootedPath>;
  try {
    parsed = parseRootedPath(input);
  } catch {
    throw new WorkAreaError("invalid", "Invalid rooted address");
  }
  if (write) check(parsed.root === "space" && parsed.path, "denied", "Only space entries can be staged");
  if (parsed.path) {
    for (const name of parsed.root === "space" ? entryNamesIn(parsed.path) : parsed.path.split("/")) {
      check(!illegalEntryNameReason(name), "invalid", "Invalid entry name");
    }
  }
  return formatRootedPath(parsed);
}

export function directory(path: string): SpaceEntry {
  return Object.freeze({ kind: "directory", path, revision: "empty" });
}

// A folder move must conflict if another writer changed the children after
// the listing was read. Ordinary sibling edits need only the file revision.
export function stampFolders(entries: Entries): void {
  const folders = new Map<string, string[]>();
  for (const { path, kind } of entries.values()) if (kind === "directory") folders.set(path, []);
  for (const path of entries.keys()) if (isChild(dirnameOf(path), path)) folders.get(dirnameOf(path))?.push(path);
  // A folder's stamp covers those inside it, so the innermost come first.
  for (const [path, names] of [...folders].sort(([a], [b]) => b.length - a.length)) {
    const children = names.sort().map((name) => {
      const child = entries.get(name);
      return [name, child?.kind, child?.revision];
    });
    const revision = createHash("sha256").update(JSON.stringify(children)).digest("hex");
    entries.set(path, Object.freeze({ kind: "directory", path, revision }));
  }
}

function isChild(folder: string, path: string) {
  return path !== folder && dirnameOf(path) === folder && isWithinAddress(folder, path);
}

function childrenOf(entries: Entries, folder: string) {
  return [...entries.values()]
    .filter(({ path }) => isChild(folder, path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function snapshotFiles(bytes: Map<string, FileBytes>) {
  function file(path: string, content: Content, version = 0, sources?: readonly string[]): SpaceEntry {
    const data =
      typeof content === "string"
        ? Buffer.from(content)
        : content instanceof Uint8Array
          ? new Uint8Array(content)
          : content;
    // Two names with identical bytes can have different backing files. A
    // deferred read must verify the right one, even after an outside edit.
    const hash = byteHash(data);
    const revision = createHash("sha256")
      .update(JSON.stringify([path, version, hash]))
      .digest("hex");
    if (!bytes.has(revision)) bytes.set(revision, data);
    return Object.freeze({ path, kind: "file", revision, hash, size: byteSize(data), ...(sources ? { sources } : {}) });
  }

  function readVersion(entry: SpaceEntry, range?: { start: number; end: number }): Uint8Array {
    const data = bytes.get(entry.revision);
    check(entry.kind === "file" && data, "unavailable", "No such file version");
    return copyBytes(data, range);
  }

  function snapshot(view: SpaceView, version: number, entries: Entries): SpaceFS {
    function readBytes(input: string, range?: { start: number; end: number }) {
      const entry = entries.get(address(input));
      check(entry, "unavailable", "No such entry");
      return readVersion(entry, range);
    }

    return {
      view: Object.freeze(view),
      version,
      readBytes,
      readText: (input) => Buffer.from(readBytes(input)).toString("utf8"),
      list(input) {
        const dir = address(input);
        check(entries.get(dir)?.kind === "directory", "unavailable", "No such folder");
        return childrenOf(entries, dir);
      },
      stat(input, lookup = "literal") {
        const exact = address(input);
        const entry = entries.get(exact);
        if (lookup === "literal" || (entry && lookup === "as-spelled")) return entry;
        const { root, path } = parseRootedPath(exact);
        const prefix = formatRootedPath({ root, path: "" });
        const listing = { files: [] as string[], folders: [] as string[] };
        for (const item of entries.values()) {
          if (item.path === prefix || !isWithinAddress(prefix, item.path)) continue;
          const relative = parseRootedPath(item.path).path;
          (item.kind === "directory" ? listing.folders : listing.files).push(relative);
        }
        const found = findEntry(createPathIndex(listing), path, "any");
        return found && entries.get(formatRootedPath({ root, path: found.path }));
      },
    };
  }
  return { file, readVersion, snapshot };
}
