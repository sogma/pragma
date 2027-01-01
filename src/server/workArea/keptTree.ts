import { createHash, randomUUID } from "node:crypto";
import { linkSync, mkdirSync, renameSync, rmdirSync, type Stats, unlinkSync } from "node:fs";
import { basename, relative, resolve, sep } from "node:path";
import { AGENTS_FOLDER, entryNamesIn, isSpaceSkillAddress, SKILLS_FOLDER } from "../../protocol/agentsAddress.ts";
import { entryNameKey, isHiddenName, isNamed, newEntryNameProblem } from "../../protocol/entryName.ts";
import { basenameOf, dirnameOf } from "../../protocol/rootedPath.ts";
import { fileKindForPath, isMarkdownFile } from "../../protocol/types.ts";
import { contentFiles, folderWritableSync, writeExclusiveSync } from "../contentFiles.ts";
import { type ByteSource, byteHash, byteSize, type FileBytes, heldBytes, visitBytes } from "./byteSource.ts";
import { isSettled } from "./fileStamp.ts";
import { DiskError, WorkAreaError } from "./spaceFS.ts";
import { check } from "./spaceSnapshot.ts";

const CHUNK_SIZE = 1024 * 1024;
// Less the umask, as for any file the user adds to the space themselves.
const NEW_FILE = 0o666;
type KeptTree = ReadonlyMap<string, FileBytes | null>;
export interface KeepStep {
  readonly path: string;
  readonly before: string | null;
  readonly after: string | null;
  /** For a page of a site, whose `after` has the dates in it. */
  readonly page?: KeptPage;
}

/** What keeping a page of a site does besides writing the text reviewed. */
export interface KeptPage {
  readonly reviewed: string;
  /** The site's folder, whose queue gets the page. */
  readonly site: string;
  /** The page's own ID, once it has been published. */
  readonly id?: string;
  /** The queue already held the page, so an undone Keep leaves it there. */
  readonly queued?: true;
}

// An entry as the space spells it. What starts with a dot is outside the
// root, or a temporary file in it, so it reads as the root itself.
function spelled(root: string, file: string | undefined) {
  const folder = resolve(root);
  const name = file === undefined ? "" : relative(folder, file).split(sep).join("/");
  return !name || (isHiddenName(name) && !isSpaceSkillAddress(name)) ? `the folder "${basename(folder)}"` : `"${name}"`;
}

function onDisk<T>(root: string, operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (error instanceof WorkAreaError) throw error;
    const { code, path } = error as NodeJS.ErrnoException;
    if (code && ["ENOENT", "ENOTDIR", "EISDIR", "ENOTEMPTY", "EEXIST", "ELOOP"].includes(code)) {
      throw new WorkAreaError("conflict", "The kept tree changed");
    }
    throw new DiskError(error, spelled(root, path));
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

function unchanged(info: Stats, current: Stats | undefined) {
  return (
    !!current?.isFile() &&
    current.dev === info.dev &&
    current.ino === info.ino &&
    current.size === info.size &&
    current.ctimeMs === info.ctimeMs &&
    current.mtimeMs === info.mtimeMs
  );
}

function sameFile(info: Stats, current: Stats | undefined) {
  check(unchanged(info, current), "conflict", "The kept file changed while reading");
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
      onDisk(root, () => {
        verifyPath();
        check(hashFile(file, info, consume) === hash, "conflict", "The kept file changed");
        verifyPath();
      });
    },
  });
}

// A file still being written, or one Pragma can't open, stays listed. Its
// hash stands for the stats seen, so the finished file reads as a change.
function unreadable(info: Stats): ByteSource {
  return Object.freeze<ByteSource>({
    hash: createHash("sha256")
      .update(JSON.stringify([info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs]))
      .digest("hex"),
    size: info.size,
    visit() {
      throw new WorkAreaError("unavailable", "The file is still being written or can't be opened");
    },
  });
}

function scanned(file: string): Stats | undefined {
  try {
    return contentFiles.lstatSync(file, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

function folderNames(dir: string): string[] {
  try {
    return contentFiles.namesSync(dir);
  } catch {
    return [];
  }
}

// What the last scan of each root read. The next one reads only files whose
// stats differ, so a view can miss a change that leaves them all alike. A
// Keep reads each file it is about to write over, whatever a scan says.
type Scan = Map<string, { info: Stats; data: FileBytes }>;
const scans = new Map<string, Scan>();

function isMedia(path: string) {
  return ["image", "video", "audio", "pdf"].includes(fileKindForPath(path) ?? "");
}

export function scanKept(root: string, stream?: false): Map<string, Uint8Array | null>;
export function scanKept(root: string, stream: true, paths?: readonly string[]): Map<string, FileBytes | null>;
export function scanKept(root: string, stream = false, paths?: readonly string[]): Map<string, FileBytes | null> {
  return onDisk(root, () => {
    const folder = rootFolder(root);
    const entries = new Map<string, FileBytes | null>();
    const last = scans.get(folder);
    const seen: Scan = new Map();
    // Follow only names in the actual listing, even for a single file. A
    // direct lookup can follow a linked parent or accept a different spelling.
    const wanted = new Set<string>();
    for (const path of paths ?? []) {
      for (let at = path; at && !wanted.has(at); at = dirnameOf(at)) wanted.add(at);
    }

    function scanFile(path: string, file: string, info: Stats, retry = true): FileBytes | undefined {
      const prior = stream ? last?.get(path) : undefined;
      if (prior && unchanged(prior.info, info)) {
        seen.set(path, prior);
        return prior.data;
      }
      const large = stream && info.size > CHUNK_SIZE;
      const started = Date.now();
      try {
        // Text stays in memory, so a view still reads as it was after a save
        // from outside. Media would take far too much of it.
        let data: FileBytes;
        if (!stream) data = bytes(file, info);
        else if (large || isMedia(path)) data = keptSource(folder, path, file, info);
        else data = heldBytes(bytes(file, info));
        if (isSettled(info, started)) seen.set(path, { info, data });
        return data;
      } catch (error) {
        const current = scanned(file);
        if (!current?.isFile()) return;
        if (retry && !large) return scanFile(path, file, current, false);
        if (!stream) throw error;
        return unreadable(current);
      }
    }

    // One entry must never stop the scan, or it would take every review and
    // the assistant down with it. A write checks the entries it touches.
    function visit(names: readonly string[], dir: string, prefix: string, holds = (_name: string) => true) {
      const children = paths ? names.filter((name) => wanted.has(prefix + name)) : [...names];
      for (const name of children.sort()) {
        // Omit entries the sandbox can't address. Repairing their names
        // would let a staged edit target a different file on disk.
        if (newEntryNameProblem(name)) continue;
        const path = prefix + name;
        const file = contentFiles.path(dir, name);
        const info = scanned(file);
        if (info?.isDirectory()) {
          entries.set(path, null);
          visit(folderNames(file), file, `${path}/`, holds);
        } else if (info?.isFile() && holds(name)) {
          const data = scanFile(path, file, info);
          if (data) entries.set(path, data);
        }
      }
    }
    // The one hidden folder a thread may change something in. A skill's
    // scripts and media stay out, since no thread changes them, and so does a
    // linked folder, which nothing under the root follows.
    function visitSkills() {
      let [dir, at] = [folder, ""];
      for (const name of [AGENTS_FOLDER, SKILLS_FOLDER]) {
        dir = contentFiles.path(dir, name);
        if (!scanned(dir)?.isDirectory()) return;
        at = at ? `${at}/${name}` : name;
        entries.set(at, null);
      }
      visit(folderNames(dir), dir, `${at}/`, isMarkdownFile);
    }
    visit(contentFiles.namesSync(folder), folder, "");
    if (!paths || wanted.has(AGENTS_FOLDER)) visitSkills();
    if (stream && !paths) scans.set(folder, seen);
    return entries;
  });
}

function segments(path: string) {
  check(!entryNamesIn(path).some(newEntryNameProblem), "invalid", "Invalid kept path");
  return path.split("/");
}

function pathKey(path: string) {
  return segments(path).map(entryNameKey).join("/");
}

function states(tree: KeptTree) {
  const result = new Map<string, string>();
  for (const [path, content] of tree) {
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
  const spelled = new Map<string, string>();
  for (const { path } of write) {
    const key = pathKey(path);
    check(!spelled.has(key), "conflict", "Kept names collide");
    spelled.set(key, path);
  }
  for (const path of next.keys()) {
    const written = spelled.get(pathKey(path));
    check(written === undefined || written === path, "conflict", "Kept names collide");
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

function checkWritable(folder: string, name: string) {
  check(folderWritableSync(folder), "conflict", `Can't write in ${name ? `"${name}"` : "the space's folder"}`);
}

// A late child or one omitted from the snapshot must block a folder
// removal before the first visible child has been deleted. A locked folder
// must block the Keep before its first file is written.
export function preflightSteps(root: string, steps: readonly KeepStep[]): void {
  onDisk(root, () => {
    const removed = new Set<string>();
    const createdFolders = new Set<string>();
    const writable = new Set<string>();
    // Every new version passes through the root on its way to its folder.
    if (steps.length) checkWritable(rootFolder(root), "");
    for (const step of steps) {
      validateStep(step);
      const { path, before, after } = step;
      const holder = dirnameOf(path);
      if (holder && !createdFolders.has(holder) && !writable.has(holder)) {
        const { state, file } = locate(root, holder);
        check(state === "directory", "conflict", "Missing kept parent");
        checkWritable(file, holder);
        writable.add(holder);
      }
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

// A link publishes complete bytes or leaves a new arrival alone. A drive
// without hard links gets an empty file first, since renaming over a free
// name would replace a file that arrives in between.
function publishNew(temp: string, file: string): boolean {
  try {
    linkSync(temp, file);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw error;
  }
  writeExclusiveSync(file, NEW_FILE, () => {});
  try {
    renameSync(temp, file);
  } catch (error) {
    unlinkSync(file);
    throw error;
  }
  return true;
}

export function applyStep(root: string, step: KeepStep, read: (hash: string) => FileBytes): void {
  const { path, before, after } = step;
  validateStep(step);
  onDisk(root, () => {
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
      prepare(temp, mode ?? NEW_FILE, data, after);
      let renamed = false;
      try {
        check(locate(root, path).state === before, "conflict", "Kept entry changed before writing");
        if (before === null) renamed = publishNew(temp, file);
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
