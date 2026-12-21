import { createHash, randomUUID } from "node:crypto";
import { linkSync, mkdirSync, renameSync, rmdirSync, type Stats, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import { entryNameKey, isNamed, newEntryNameProblem } from "../../protocol/entryName.ts";
import { basenameOf, dirnameOf } from "../../protocol/rootedPath.ts";
import { contentFiles, writeExclusiveSync } from "../contentFiles.ts";
import { type ByteSource, byteHash, byteSize, type FileBytes, visitBytes } from "./byteSource.ts";
import { WorkAreaError } from "./spaceFS.ts";
import { check } from "./spaceSnapshot.ts";

const CHUNK_SIZE = 1024 * 1024;
type KeptTree = ReadonlyMap<string, FileBytes | null>;
export interface KeepStep {
  readonly path: string;
  readonly before: string | null;
  readonly after: string | null;
}

function onDisk<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (error instanceof WorkAreaError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code && ["ENOENT", "ENOTDIR", "EISDIR", "ENOTEMPTY", "EEXIST", "ELOOP"].includes(code)) {
      throw new WorkAreaError("conflict", "The kept tree changed");
    }
    throw new WorkAreaError("storage", "Cannot access kept files");
  }
}

function inspect(file: string) {
  const info = contentFiles.lstatSync(file, { throwIfNoEntry: false });
  check(!info || info.isFile() || info.isDirectory(), "denied", "Unsupported entry or symbolic link");
  return info;
}

function rootFolder(root: string): string {
  const folder = resolve(root);
  check(inspect(folder)?.isDirectory(), "conflict", "Missing kept root");
  return folder;
}

function sameFile(info: Stats, current: Stats | undefined) {
  check(
    current?.isFile() &&
      current.dev === info.dev &&
      current.ino === info.ino &&
      current.size === info.size &&
      current.ctimeMs === info.ctimeMs &&
      current.mtimeMs === info.mtimeMs,
    "conflict",
    "The kept file changed while reading",
  );
}

function chunks(file: string, info: Stats, consume: (chunk: Uint8Array) => void) {
  const data = Buffer.alloc(Math.min(info.size, CHUNK_SIZE));
  contentFiles.withReaderSync(
    file,
    (read) => {
      for (let offset = 0; offset < info.size; ) {
        const count = read(data.subarray(0, info.size - offset), offset);
        check(count, "conflict", "Short read of a kept file");
        consume(data.subarray(0, count));
        offset += count;
      }
    },
    (opened) => sameFile(info, opened),
  );
  sameFile(info, contentFiles.lstatSync(file, { throwIfNoEntry: false }));
}

function bytes(file: string, info: Stats): Uint8Array {
  const data = new Uint8Array(info.size);
  let offset = 0;
  chunks(file, info, (chunk) => {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  });
  return data;
}

function hashFile(file: string, info: Stats, consume?: (chunk: Uint8Array) => void): string {
  const hash = createHash("sha256");
  chunks(file, info, (chunk) => {
    hash.update(chunk);
    consume?.(chunk);
  });
  return hash.digest("hex");
}

function keptSource(root: string, path: string, file: string, info: Stats): ByteSource {
  const hash = hashFile(file, info);
  function verifyPath() {
    try {
      sameFile(info, resolveEntry(root, path).info);
    } catch (error) {
      if (error instanceof WorkAreaError && error.code === "denied") {
        throw new WorkAreaError("conflict", "The kept path was redirected");
      }
      throw error;
    }
  }
  return Object.freeze<ByteSource>({
    hash,
    size: info.size,
    visit(consume) {
      onDisk(() => {
        verifyPath();
        check(hashFile(file, info, consume) === hash, "conflict", "The kept file changed");
        verifyPath();
      });
    },
  });
}

export function scanKept(root: string, stream?: false): Map<string, Uint8Array | null>;
export function scanKept(root: string, stream: true): Map<string, FileBytes | null>;
export function scanKept(root: string, stream = false): Map<string, FileBytes | null> {
  return onDisk(() => {
    const folder = rootFolder(root);
    const entries = new Map<string, FileBytes | null>();
    function visit(dir: string, prefix: string) {
      for (const name of contentFiles.namesSync(dir).sort()) {
        // Omit entries the sandbox can't address. Repairing their names
        // would let a staged edit target a different file on disk.
        if (newEntryNameProblem(name)) continue;
        const path = prefix + name;
        const file = contentFiles.path(dir, name);
        const info = inspect(file);
        check(info, "conflict", "The kept entry disappeared");
        if (info.isDirectory()) {
          entries.set(path, null);
          visit(file, `${path}/`);
        } else if (stream && info.size > CHUNK_SIZE) {
          entries.set(path, keptSource(folder, path, file, info));
        } else {
          entries.set(path, bytes(file, info));
        }
      }
    }
    visit(folder, "");
    return entries;
  });
}

function segments(path: string) {
  const parts = path.split("/");
  check(!parts.some(newEntryNameProblem), "invalid", "Invalid kept path");
  return parts;
}

function states(tree: KeptTree) {
  const result = new Map<string, string>();
  const names = new Set<string>();
  for (const [path, content] of tree) {
    const key = segments(path).map(entryNameKey).join("/");
    check(!names.has(key), "conflict", "Kept names collide");
    names.add(key);
    const parent = dirnameOf(path);
    check(!parent || tree.get(parent) === null, "conflict", "Missing kept parent");
    result.set(path, content === null ? "directory" : byteHash(content));
  }
  return result;
}

// Children leave before their parent. All removals precede additions so a
// folded spelling can change even on a case-insensitive filesystem.
export function planSteps(before: KeptTree, after: KeptTree): KeepStep[] {
  const old = states(before);
  const next = states(after);
  const remove: KeepStep[] = [];
  const write: KeepStep[] = [];
  for (const path of [...new Set([...old.keys(), ...next.keys()])].sort()) {
    const from = old.get(path) ?? null;
    const to = next.get(path) ?? null;
    if (from === to) continue;
    const clear = from !== null && (from === "directory" || to === "directory" || to === null);
    if (clear) remove.push({ path, before: from, after: null });
    if (to !== null) write.push({ path, before: clear ? null : from, after: to });
  }
  return [...remove.reverse(), ...write];
}

function resolveEntry(root: string, path: string) {
  let file = rootFolder(root);
  let info: Stats | undefined;
  const parts = segments(path);
  for (const [index, name] of parts.entries()) {
    const names = contentFiles.namesSync(file);
    check(!names.some((other) => name !== other && isNamed(name, other)), "conflict", "Kept names collide");
    file = contentFiles.path(file, name);
    info = inspect(file);
    check(names.includes(name) === !!info, "conflict", "Kept name changed");
    if (index < parts.length - 1) check(info?.isDirectory(), "conflict", "Missing kept parent");
  }
  return { file, info };
}

function locate(root: string, path: string) {
  const { file, info } = resolveEntry(root, path);
  const state = !info ? null : info.isDirectory() ? "directory" : hashFile(file, info);
  return { file, state, mode: info && info.mode & 0o777 };
}

function validState(state: string | null) {
  return state === null || state === "directory" || (typeof state === "string" && /^[a-f0-9]{64}$/.test(state));
}

function validateStep({ before, after }: KeepStep) {
  check(validState(before) && validState(after) && before !== after, "invalid", "Invalid Keep step");
  check(
    before === null || after === null || (before !== "directory" && after !== "directory"),
    "invalid",
    "Kind change needs a removal",
  );
}

// A late child or one omitted from the snapshot must block a folder
// removal before the first visible child has been deleted.
export function preflightSteps(root: string, steps: readonly KeepStep[]): void {
  onDisk(() => {
    const removed = new Set<string>();
    const createdFolders = new Set<string>();
    for (const step of steps) {
      validateStep(step);
      const { path, before, after } = step;
      if (before === null) {
        segments(path);
        const parent = dirnameOf(path);
        if (!createdFolders.has(parent)) {
          const folder = parent ? locate(root, parent).file : rootFolder(root);
          for (const name of contentFiles.namesSync(folder)) {
            if (!isNamed(name, basenameOf(path))) continue;
            const other = parent ? `${parent}/${name}` : name;
            check(removed.has(other), "conflict", "Keep destination is occupied");
          }
        }
        if (after === "directory") createdFolders.add(path);
        continue;
      }
      const { state, file } = locate(root, path);
      check(state === before, "conflict", "Kept entry changed");
      if (before === "directory") {
        for (const name of contentFiles.namesSync(file)) {
          check(removed.has(`${path}/${name}`), "conflict", "Unexpected child in a kept folder");
        }
      }
      if (after === null) removed.add(path);
    }
  });
}

function prepare(temp: string, mode: number, data: FileBytes, expected: string) {
  const size = byteSize(data);
  check(data instanceof Uint8Array || data.hash === expected, "storage", "Wrong stored version");
  writeExclusiveSync(temp, mode, (write) => {
    const hash = createHash("sha256");
    let total = 0;
    visitBytes(data, (chunk) => {
      total += chunk.byteLength;
      check(total <= size, "storage", "Unexpected version length");
      hash.update(chunk);
      for (let offset = 0; offset < chunk.byteLength; offset += CHUNK_SIZE) {
        write(chunk.subarray(offset, offset + CHUNK_SIZE));
      }
    });
    check(total === size && hash.digest("hex") === expected, "storage", "Incorrect stored version");
  });
}

export function applyStep(root: string, step: KeepStep, read: (hash: string) => FileBytes): void {
  const { path, before, after } = step;
  validateStep(step);
  onDisk(() => {
    const { file, state, mode } = locate(root, path);
    if (state === after) return;
    check(state === before, "conflict", "Kept entry changed");
    if (after === null) {
      if (before === "directory") rmdirSync(file);
      else unlinkSync(file);
    } else if (after === "directory") {
      mkdirSync(file);
    } else {
      const data = read(after);
      const temp = contentFiles.path(rootFolder(root), `.pragma-keep-${randomUUID()}.tmp`);
      prepare(temp, mode ?? 0o600, data, after);
      let renamed = false;
      try {
        check(locate(root, path).state === before, "conflict", "Kept entry changed before writing");
        // An exclusive link publishes complete bytes or leaves a new arrival
        // alone. Only the temporary copy ever shares the destination's inode.
        if (before === null) linkSync(temp, file);
        else {
          renameSync(temp, file);
          renamed = true;
        }
      } finally {
        if (!renamed) unlinkSync(temp);
      }
    }
    check(locate(root, path).state === after, "conflict", "Keep result changed");
  });
}
