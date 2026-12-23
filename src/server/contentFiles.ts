// Addresses, grants and index keys use the logical path inside the registered
// root. Only the read itself needs to know where its bytes live. A path built
// from listed names is no substitute for resolving untrusted input.
import {
  accessSync,
  closeSync,
  constants,
  createReadStream,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  type Stats,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { copyFile, lstat, open, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { isHiddenPath } from "../protocol/relativeReference.ts";
import { currentContentView, markContentVersion } from "./workArea/contentView.ts";

type ReadChunk = (buffer: Buffer, position: number) => number;

function failure(code: string, file: string) {
  return Object.assign(new Error(`${code}: cannot read "${file}"`), { code, path: file });
}

function keptEntry(file: string): Stats | undefined {
  try {
    return lstatSync(file, { throwIfNoEntry: false });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return undefined;
    throw error;
  }
}

function selection(file: string, inspectLink = false) {
  const view = currentContentView();
  if (!view) return undefined;
  const inside = path.relative(view.root, file);
  if (inside === ".." || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) return undefined;
  let relative = inside.split(path.sep).join("/");
  let value = view.lookup(relative);
  const folding = process.platform === "win32" || process.platform === "darwin";
  if (inside && (folding || value !== undefined || view.lookup(inside.split(path.sep)[0]) !== undefined)) {
    let at = view.root;
    for (const part of inside.split(path.sep)) {
      at = path.join(at, part);
      const found = keptEntry(at);
      if (!found) break;
      if (found.isSymbolicLink()) {
        // The resolver probes the whole path before inspecting its parents.
        // Leave the link itself visible to that check, never its descendants.
        if (inspectLink) return at === file ? undefined : { view, relative, value: null };
        throw failure("ELOOP", file);
      }
      if (!found.isDirectory()) break;
    }
  }
  // An alternate spelling can still open the kept file on a folding volume.
  // Match its real name before allowing a read past a delete or replacement.
  if (folding && existsSync(file)) {
    const spelled = path.relative(realpathSync.native(view.root), realpathSync.native(file)).split(path.sep).join("/");
    if (value === undefined || isHiddenPath(spelled)) {
      relative = spelled;
      value = view.lookup(relative);
    }
  }
  return { view, relative, value };
}

function versionStats(file: string, backing: string): Stats {
  try {
    const stats = lstatSync(backing);
    if (stats.isFile() && stats.nlink === 1) return markContentVersion(stats, backing);
  } catch {
    // A broken version is a storage failure. Never return the kept file.
  }
  throw failure("EIO", file);
}

function projectedStats(file: string, inspectLink: boolean): Stats | null | undefined {
  const selected = selection(file, inspectLink);
  if (!selected || selected.value === undefined) return undefined;
  if (selected.value === null) return null;
  if (selected.value !== "directory") return versionStats(file, selected.value);
  const kept = keptEntry(file);
  if (kept?.isDirectory()) return kept;
  // A virtual folder has no inode. Borrow only the registered root's folder
  // attributes, never its identity in rename and collision checks.
  const folder = statSync(selected.view.root);
  folder.ino = 0;
  folder.size = 0;
  return folder;
}

function listing(dir: string) {
  const selected = selection(dir);
  if (selected?.value === null) throw failure("ENOENT", dir);
  if (selected?.value !== undefined && selected.value !== "directory") throw failure("ENOTDIR", dir);
  const virtual = selected?.value === "directory" && !keptEntry(dir)?.isDirectory();
  return { selected, virtual };
}

/** Whether files can be added to and removed from a folder on disk. */
export function folderWritableSync(dir: string): boolean {
  try {
    accessSync(dir, constants.W_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Keep one exclusive descriptor through the flush. Reopening by name for
 * each chunk could append to a different file after a rename. */
export function writeExclusiveSync(file: string, mode: number, produce: (write: (chunk: Uint8Array) => void) => void) {
  const fd = openSync(file, "wx", mode);
  try {
    try {
      produce((chunk) => writeFileSync(fd, chunk));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    unlinkSync(file);
    throw error;
  }
}

export function createContentFiles(source: (file: string) => string) {
  function read<T>(file: string, run: (actual: string, pending: boolean) => T): T {
    const mapped = selection(file)?.value;
    if (mapped === undefined) return run(source(file), false);
    if (mapped === null) throw failure("ENOENT", file);
    if (mapped === "directory") throw failure("EISDIR", file);
    const denied = (error: unknown): never => {
      const code = (error as NodeJS.ErrnoException)?.code;
      throw failure(code === "EEXIST" ? code : "EIO", file);
    };
    try {
      versionStats(file, mapped);
      const answer = run(mapped, true);
      return answer instanceof Promise ? (answer.catch(denied) as T) : answer;
    } catch (error) {
      return denied(error);
    }
  }

  function withReaderSync<T>(file: string, consume: (read: ReadChunk) => T, verify?: (opened: Stats) => void): T {
    const fd = read(file, (actual, pending) =>
      openSync(
        actual,
        verify || pending ? constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0) : "r",
      ),
    );
    try {
      if (verify) verify(fstatSync(fd));
      return consume((buffer, position) => readSync(fd, buffer, 0, buffer.length, position));
    } finally {
      closeSync(fd);
    }
  }

  function inspect(check: typeof statSync) {
    function inspectFile(file: string): Stats;
    function inspectFile(file: string, options: { throwIfNoEntry: false }): Stats | undefined;
    function inspectFile(file: string, options?: { throwIfNoEntry: false }): Stats | undefined {
      const pending = projectedStats(file, check === lstatSync);
      if (pending === null) {
        if (options) return undefined;
        throw failure("ENOENT", file);
      }
      if (pending) return pending;
      return options ? check(source(file), options) : check(source(file));
    }
    return inspectFile;
  }

  async function inspectAsync(file: string, check: typeof stat) {
    const pending = projectedStats(file, check === lstat);
    if (pending === null) throw failure("ENOENT", file);
    return pending ?? check(source(file));
  }

  async function list(dir: string) {
    const { selected, virtual } = listing(dir);
    const entries = virtual ? [] : await readdir(source(dir), { withFileTypes: true });
    return selected ? selected.view.merge(selected.relative, dir, entries) : entries;
  }

  function listSync(dir: string) {
    const { selected, virtual } = listing(dir);
    const entries = virtual ? [] : readdirSync(source(dir), { withFileTypes: true });
    return selected ? selected.view.merge(selected.relative, dir, entries) : entries;
  }

  return {
    path: path.join,
    // A disk alias may open a pending replacement. Its review token and
    // execution policy belong to the same logical name as the selected bytes.
    readEntry(file: string) {
      const selected = selection(file, true);
      if (selected?.value === undefined)
        return { path: file, exists: !!lstatSync(source(file), { throwIfNoEntry: false }) };
      return { path: path.join(selected.view.root, selected.relative), exists: selected.value !== null };
    },
    // A system app opens a path itself. It can only use the same file we
    // inspected when that path names the selected bytes directly.
    isDirect: (file: string) => selection(file)?.value === undefined && source(file) === file,
    // Resolve aliases against the root whose names the caller is allowed to
    // use. A backing folder's own name says nothing about a document's kind.
    spelling(file: string) {
      const selected = selection(file);
      if (!selected || selected.value === undefined) return realpathSync.native(file);
      if (selected.value === null) throw failure("ENOENT", file);
      return path.join(realpathSync.native(selected.view.root), selected.relative);
    },
    exists(file: string) {
      const pending = projectedStats(file, false);
      return pending === undefined ? existsSync(source(file)) : pending !== null;
    },
    stat: (file: string) => inspectAsync(file, stat),
    statSync: inspect(statSync),
    lstat: (file: string) => inspectAsync(file, lstat),
    lstatSync: inspect(lstatSync),
    // Collision checks need every name. Walkers apply their own hidden,
    // symbolic link and unreadable-folder rules to the typed entries.
    names: async (dir: string) =>
      currentContentView() ? (await list(dir)).map((entry) => entry.name) : readdir(source(dir)),
    namesSync: (dir: string) =>
      currentContentView() ? listSync(dir).map((entry) => entry.name) : readdirSync(source(dir)),
    list,
    listSync,
    readText: async (file: string) => read(file, (actual) => readFile(actual, "utf8")),
    readTextSync: (file: string) => read(file, (actual) => readFileSync(actual, "utf8")),
    readBytes: async (file: string) => read(file, (actual) => readFile(actual)),
    copyTo: async (file: string, destination: string) =>
      read(file, (actual) => copyFile(actual, destination, constants.COPYFILE_EXCL)),
    stream: (file: string, range?: { start: number; end: number }) =>
      read(file, (actual, pending) => {
        if (!pending) return createReadStream(actual, range);
        const fd = openSync(actual, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        try {
          return createReadStream(file, { ...range, fd });
        } catch (error) {
          closeSync(fd);
          throw error;
        }
      }),
    open: async (file: string) =>
      read(file, (actual, pending) => open(actual, pending ? constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) : "r")),
    withReaderSync,
    readHeadSync(file: string, size: number) {
      return withReaderSync(file, (read) => {
        const bytes = Buffer.alloc(size);
        return bytes.subarray(0, read(bytes, 0));
      });
    },
  };
}

export const contentFiles = createContentFiles((file) => file);
