import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { LockBusyError, withFileLock } from "../../config/fileLock.ts";
import { withHostStateLock, writeHostStateFile } from "../../config/hostStateFile.ts";
import { globalCacheDir, globalConfigDir, globalSpaceStorageDir, globalThreadsDir } from "../../config/loadConfig.ts";
import { SETUP_AGENTS, type SetupAgent } from "../../protocol/agentSetup.ts";
import { entryNamesIn } from "../../protocol/agentsAddress.ts";
import { isThreadId } from "../../protocol/api.ts";
import { entryNameKey, newEntryNameProblem } from "../../protocol/entryName.ts";
import { type ByteSource, byteHash, byteSize, copyBytes, type FileBytes, visitBytes } from "./byteSource.ts";
import { isSettled } from "./fileStamp.ts";
import { DiskError, WorkAreaError } from "./spaceFS.ts";
import { check } from "./spaceSnapshot.ts";

const STORE = "the folder where it keeps pending changes";

/** Holds the log, a folder for each sandbox and the threads' leases. */
const FOLDER = "waiting";
const LOG = "changes.jsonl";
// Where a log that starts over is written before it takes the other's place.
const NEXT_LOG = "changes.next.jsonl";
const LEASES = ".turns";

// Long enough for a page or an agent's tool that opened a stored file just
// before nothing needed it to finish reading.
const UNUSED_FOR = 60_000;

const DEVICE = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i;

export function assertSandboxId(id: string): void {
  check(
    typeof id === "string" && /^[a-z0-9][a-z0-9_-]{0,127}$/.test(id) && !DEVICE.test(id),
    "invalid",
    "Invalid sandbox ID",
  );
}

export function assertSandboxPath(name: string): void {
  check(typeof name === "string" && name.isWellFormed(), "invalid", "Unsafe sandbox path");
  for (const part of entryNamesIn(name)) {
    check(!newEntryNameProblem(part) && !DEVICE.test(part) && !/[. ]$/.test(part), "invalid", "Unsafe sandbox path");
  }
}

const HASH = /^[0-9a-f]{64}$/;

function assertHash(hash: string): void {
  check(typeof hash === "string" && HASH.test(hash), "invalid", "Invalid sandbox version");
}

function storage<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof WorkAreaError) throw error;
    throw new DiskError(error, STORE);
  }
}

function contains(folder: string, candidate: string): boolean {
  if (process.platform === "darwin") {
    folder = entryNameKey(folder);
    candidate = entryNameKey(candidate);
  }
  const relative = path.relative(folder, candidate);
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

// Check every existing ancestor before creating any missing ones. A redirected
// host directory could otherwise put the log or the lock inside the space.
function directory(dir: string, create = false): string {
  const parent = path.dirname(dir);
  if (dir !== parent) directory(parent, create);
  let stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat && create) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    stat = lstatSync(dir);
  }
  check(stat?.isDirectory(), "storage", "Unsafe sandbox folder");
  return dir;
}

function regular(file: string): boolean {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return false;
  check(stat.isFile() && stat.nlink === 1, "storage", "Unsafe sandbox file");
  return true;
}

function withFile<T>(file: string, flags: number, run: (fd: number) => T): T {
  check(regular(file), "storage", "Missing sandbox file");
  const fd = openSync(file, flags | (constants.O_NOFOLLOW ?? 0));
  try {
    const value = run(fd);
    if (flags & constants.O_WRONLY) fsyncSync(fd);
    return value;
  } finally {
    closeSync(fd);
  }
}

function inspectFile(file: string, consume?: (chunk: Uint8Array) => void) {
  return withFile(file, constants.O_RDONLY, (fd) => {
    const digest = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let size = 0;
    for (;;) {
      const count = readSync(fd, buffer);
      if (!count) break;
      size += count;
      const chunk = buffer.subarray(0, count);
      digest.update(chunk);
      consume?.(chunk);
    }
    return { hash: digest.digest("hex"), size };
  });
}

// What was last read of each stored file and working copy, by path. A pending
// video would otherwise be read whole on every request.
const inspected = new Map<string, { stamp: string; hash: string; size: number }>();

/** A file's hash and size, read again only when its stats changed. Nobody but
 * Pragma writes `ours`, so one of those needs no time to settle. */
function inspectOnce(file: string, ours: boolean) {
  const { dev, ino, size, ctimeMs, mtimeMs, ctimeNs, mtimeNs } = lstatSync(file, { bigint: true });
  const stamp = [dev, ino, size, ctimeNs, mtimeNs].join(":");
  const prior = inspected.get(file);
  if (prior?.stamp === stamp) return prior;
  const settled = ours || isSettled({ ctimeMs: Number(ctimeMs), mtimeMs: Number(mtimeMs) }, Date.now());
  const read = { stamp, ...inspectFile(file) };
  if (settled) inspected.set(file, read);
  return read;
}

function writeNew(file: string, data: Uint8Array | string) {
  writeFileSync(file, data, { flag: "wx", mode: 0o600, flush: true });
}

/** How far a log was read, and which file it was. A change time tells a
 * rewrite in place from the same bytes, which its length can't. */
export interface LogMark {
  readonly file: string;
  readonly changed: bigint;
  /** Where its last whole record ends. */
  readonly end: number;
}

function markOf(log: string): LogMark {
  const { dev, ino, ctimeNs, size } = lstatSync(log, { bigint: true });
  return { file: `${dev}:${ino}`, changed: ctimeNs, end: Number(size) };
}

function sameMark(left: LogMark, right: LogMark) {
  return left.file === right.file && left.changed === right.changed && left.end === right.end;
}

function readFrom(log: string, start: number) {
  return withFile(log, constants.O_RDONLY, (fd) => {
    const bytes = Buffer.allocUnsafe(Math.max(0, fstatSync(fd).size - start));
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, start + length);
      if (!count) break;
      length += count;
    }
    return bytes.subarray(0, length);
  });
}

// A renamed file isn't sure to stay renamed after a power cut until its
// folder is flushed too. Windows can't open one, and orders its own.
function flushFolder(folder: string) {
  if (process.platform === "win32") return;
  const fd = openSync(folder, constants.O_RDONLY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** The whole records of a log past `begin`, none when there is no log. */
function loadLog(log: string, repair = true, begin = 0): unknown[] {
  const folder = directory(path.dirname(log), repair);
  if (!regular(log)) {
    const others = readdirSync(folder).filter((name) => name !== LEASES && name !== NEXT_LOG);
    check(!others.length, "storage", "Missing sandbox log in a nonempty store");
    return [];
  }
  const bytes = readFrom(log, begin);
  const records: unknown[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let start = 0;
  for (let end = bytes.indexOf(10); end !== -1; end = bytes.indexOf(10, start)) {
    try {
      const record = JSON.parse(decoder.decode(bytes.subarray(start, end)));
      if (!record || typeof record !== "object" || Array.isArray(record)) throw new Error();
      records.push(record);
    } catch {
      throw new WorkAreaError("storage", `Damaged sandbox log at line ${records.length + 1}`);
    }
    start = end + 1;
  }
  // A torn write can end inside a UTF-8 character. Preserve the exact bytes
  // before truncating, and never discard a malformed newline-terminated line.
  if (start < bytes.length) {
    check(repair, "conflict", "The sandbox log has an incomplete record");
    writeNew(path.join(folder, `changes.${randomUUID()}.fragment`), bytes.subarray(start));
    withFile(log, constants.O_WRONLY, (fd) => ftruncateSync(fd, begin + start));
  }
  return records;
}

function normalizedHost(hostDir: string) {
  // macOS uses system links for the temporary roots that host disposable stores.
  const absolute = path.resolve(hostDir);
  return process.platform === "darwin"
    ? absolute.replace(/^\/(?:tmp|var)(?=\/)/, (dir) => realpathSync.native(dir))
    : absolute;
}

// A disconnected drive still reserves its location. Re-resolve aliases on
// every check so a remount cannot expose host storage.
function reservedLocation(folder: string) {
  return lstatSync(folder, { throwIfNoEntry: false }) ? realpathSync.native(folder) : normalizedHost(folder);
}

function checkAgentLocations(sources: readonly string[], roots: readonly string[]) {
  for (const folder of roots) {
    const kept = reservedLocation(folder);
    check(
      sources.every((src) => !contains(kept, src) && !contains(src, kept)),
      "denied",
      "Install the agent runtime outside the space, its libraries and Pragma storage.",
    );
  }
}

const sandboxMarker = (space: string) => path.join(globalSpaceStorageDir(space), "agentSandbox.json");

export function usesAgentSandbox(space: string): boolean {
  return storage(() => regular(sandboxMarker(space)));
}

export function enableAgentSandbox(space: string): void {
  storage(() => writeHostStateFile(sandboxMarker(space), { sandbox: "default" }, { mode: 0o600 }));
}

function agentLock(space: string, agent: SetupAgent) {
  return path.join(normalizedHost(globalSpaceStorageDir(space)), `.${agent}.lock`);
}

export function agentFiles(space: string, agent: SetupAgent, roots: readonly string[], prepare = false) {
  return storage(() => {
    const host = normalizedHost(globalSpaceStorageDir(space));
    const config = directory(normalizedHost(globalConfigDir()));
    checkAgentLocations([config], roots);
    const provider = path.join(config, `${agent}-provider.json`);
    const providerLock = path.join(config, `.${agent}-provider.lock`);
    regular(provider);
    regular(providerLock);
    const lock = agentLock(space, agent);
    const trust = path.join(host, `${agent}-approval.json`);
    const cwd = agent === "antigravity" ? path.join(config, "antigravity-work") : path.join(host, `${agent}-sessions`);
    if (prepare || lstatSync(host, { throwIfNoEntry: false })) {
      directory(host, prepare);
      regular(lock);
      regular(trust);
    }
    if (prepare || lstatSync(cwd, { throwIfNoEntry: false })) directory(cwd, prepare);
    return { lock, trust, cwd, provider, providerLock };
  });
}

// The native login belongs to the CLI. The space owns the approval and
// must stay registered until setup or a running turn releases it.
async function checkAgents(space: string) {
  for (const agent of SETUP_AGENTS) {
    const lock = agentLock(space, agent);
    if (storage(() => regular(lock))) await lockTurn(lock, async () => {});
  }
}

export function assertAgentLocation(folder: string, roots: readonly string[]) {
  storage(() => {
    const parent = path.dirname(folder);
    check(
      folder === path.resolve(folder) &&
        realpathSync.native(parent) === parent &&
        !lstatSync(folder, { throwIfNoEntry: false }),
      "denied",
      "Choose a new private agent folder.",
    );
    checkAgentLocations([folder], [globalConfigDir(), globalCacheDir(), ...roots]);
  });
}

export function assertAgentRuntime(sources: readonly string[], roots: readonly string[]) {
  storage(() => {
    check(
      sources.every((src) => realpathSync.native(src) === src),
      "denied",
      "The agent runtime moved.",
    );
    checkAgentLocations(sources, [globalConfigDir(), globalCacheDir(), ...roots]);
  });
}

// A command on PATH is usually a link. One kept in a space could be
// repointed by that space's files, whatever it leads to when checked.
export function assertAgentCommand(command: string, roots: readonly string[]) {
  storage(() => checkAgentLocations([command], [globalConfigDir(), globalCacheDir(), ...roots]));
}

function lockHost<T>(host: string, run: () => Promise<T>) {
  storage(() => {
    const parent = directory(path.dirname(host), true);
    regular(path.join(parent, `.${path.basename(host)}.lock`));
  });
  return withHostStateLock(host, run);
}

export class AgentTurnBusyError extends WorkAreaError {
  constructor(message = "This thread is still answering.") {
    super("busy", message);
  }
}

// A turn can need the space lock for its next tool. Never wait for a
// running turn while inspecting its lease under that same space lock.
async function lockTurn(file: string, hold: () => Promise<void>) {
  try {
    await withFileLock(file, hold, { waitMs: 0 });
  } catch (error) {
    if (error instanceof LockBusyError) throw new AgentTurnBusyError();
    throw new DiskError(error, STORE);
  }
}

async function checkTurns(root: string, purpose: "inspect" | "remove", thread?: string) {
  const folder = path.join(root, LEASES);
  if (!storage(() => lstatSync(folder, { throwIfNoEntry: false }))) return;
  const names = storage(() => {
    directory(folder);
    return thread === undefined ? readdirSync(folder) : [thread];
  });
  for (const name of names) {
    check(isThreadId(name), "storage", "Invalid agent thread lock");
    const file = path.join(folder, name);
    if (!storage(() => regular(file))) continue;
    await lockTurn(file, async () => {});
    if (purpose === "remove" && thread !== undefined) storage(() => unlinkSync(file));
  }
}

// Removing a space can happen while its content drive is offline. Inspect
// host records without mounting the space or replaying an unfinished Keep.
export function withSandboxRecords<T>(
  spaceId: string,
  consume: (records: unknown[]) => Promise<T>,
  removing: boolean | { thread: string } = false,
) {
  const host = normalizedHost(globalSpaceStorageDir(spaceId));
  return lockHost(host, async () => {
    const records = storage(() => {
      if (!lstatSync(host, { throwIfNoEntry: false })) return [];
      directory(host);
      const root = path.join(host, FOLDER);
      if (!lstatSync(root, { throwIfNoEntry: false })) return [];
      directory(root);
      const log = loadLog(path.join(root, LOG), false);
      if (removing === true) {
        for (const entry of readdirSync(root, { withFileTypes: true })) {
          if (entry.name === LOG || entry.name === NEXT_LOG) continue;
          check(entry.isDirectory(), "conflict", "Sandbox data needs recovery before removing this space");
          const backups = path.join(root, entry.name, "recovery");
          check(
            !lstatSync(backups, { throwIfNoEntry: false }) || readdirSync(directory(backups)).length === 0,
            "conflict",
            "This space has recovered sandbox files",
          );
        }
      }
      return log;
    });
    if (removing === true) await checkAgents(spaceId);
    if (removing) await checkTurns(path.join(host, FOLDER), "remove", removing === true ? undefined : removing.thread);
    return consume(records);
  });
}

function pendingTree(files: ReadonlyMap<string, string | null>) {
  const tree = new Map<string, string | null>();
  const spellings = new Map<string, string>();
  for (const [name, hash] of files) {
    assertSandboxPath(name);
    if (hash !== null) assertHash(hash);
    let logical = "";
    for (const part of name.split("/")) {
      logical = logical ? `${logical}/${part}` : part;
      const key = entryNameKey(logical);
      check(!spellings.has(key) || spellings.get(key) === logical, "invalid", "Ambiguous sandbox path");
      spellings.set(key, logical);
      const expected = logical === name ? hash : null;
      check(!tree.has(logical) || tree.get(logical) === expected, "invalid", "Sandbox path crosses a file");
      tree.set(logical, expected);
    }
  }
  return tree;
}

export function validateSandboxFiles(files: ReadonlyMap<string, string | null>): void {
  pendingTree(files);
}

export function createSandboxStore(
  spaceId: string,
  spaceRoot: string,
  hostDir = globalSpaceStorageDir(spaceId),
  libraryRoots: readonly string[] | (() => readonly string[]) = [],
  verifyRegistration?: () => void,
) {
  const host = normalizedHost(hostDir);
  const root = path.join(host, FOLDER);
  const log = path.join(root, LOG);
  // Whether the lock is held, and the log read since it was taken: a writer
  // that skipped the read could append after a torn record.
  let held: { read: boolean } | undefined;

  function assertLocation(protectedRoot = root) {
    const libraries = typeof libraryRoots === "function" ? libraryRoots() : libraryRoots;
    for (const kept of [spaceRoot, ...libraries]) {
      const folder = kept === spaceRoot ? realpathSync.native(kept) : reservedLocation(kept);
      check(
        !contains(folder, host) && !contains(protectedRoot, folder) && !contains(folder, protectedRoot),
        "storage",
        "Sandbox storage must be outside kept roots",
      );
    }
  }

  function underLock() {
    check(held, "storage", "Sandbox changes require the space lock");
    return held;
  }

  async function withSpaceLock<T>(run: () => Promise<T>): Promise<T> {
    let entered = false;
    try {
      assertLocation();
      return await lockHost(host, async () => {
        // A queued operation must not recreate a space forgotten under this lock.
        verifyRegistration?.();
        entered = true;
        return run();
      });
    } catch (error) {
      if (entered || error instanceof WorkAreaError) throw error;
      if (error instanceof LockBusyError) throw new WorkAreaError("busy", "The space lock is busy");
      throw new DiskError(error, STORE);
    }
  }

  function locked<T>(run: () => Promise<T>): Promise<T> {
    return withSpaceLock(async () => {
      held = { read: false };
      try {
        return await run();
      } finally {
        held = undefined;
      }
    });
  }

  /** The log's records, or only those past `from` when it is that log grown
   * longer. None at all means there is no log to read. */
  function readLog(from?: LogMark) {
    const lock = underLock();
    return storage(() => {
      const now = from && regular(log) ? markOf(log) : undefined;
      const grown = !!from && now?.file === from.file && (now.end > from.end || sameMark(now, from));
      const records = grown && now.end === from.end ? [] : loadLog(log, true, grown ? from.end : 0);
      lock.read = grown || records.length > 0;
      return { records, whole: !grown, mark: regular(log) ? markOf(log) : { file: "", changed: 0n, end: 0 } };
    });
  }

  /** Whether the log is as `mark` left it. Takes no lock, so anything that
   * stands in the way counts as a change, for the lock's holder to report. */
  function isAt(mark: LogMark): boolean {
    try {
      verifyRegistration?.();
      assertLocation();
      return sameMark(markOf(log), mark);
    } catch {
      return false;
    }
  }

  /** Puts a log that begins with `record` in the place of the one there is,
   * once `verify` accepts what was written. A crash leaves one or the other. */
  function replaceLog(record: unknown, verify: (records: unknown[]) => void) {
    const lock = underLock();
    storage(() => {
      const next = path.join(directory(root, true), NEXT_LOG);
      if (regular(next)) unlinkSync(next);
      writeNew(next, `${JSON.stringify(record)}\n`);
      try {
        verify(loadLog(next, false));
        renameSync(next, log);
      } catch (error) {
        unlinkSync(next);
        throw error;
      }
      flushFolder(root);
    });
    lock.read = false;
  }

  // A previous owner can finish between the first log read and the
  // probe. Reread while the space lock excludes new owners and removal.
  function inspectAgentTurn<T>(thread: string, read: (busy: boolean) => Promise<T>) {
    check(isThreadId(thread), "invalid", "Invalid thread ID");
    return withSpaceLock(async () => {
      try {
        await checkTurns(root, "inspect", thread);
      } catch (error) {
        if (error instanceof AgentTurnBusyError) return read(true);
        throw error;
      }
      return read(false);
    });
  }

  // Take the lease before the first log read. Removal checks it under
  // the same space lock, which we release before running a prompt so
  // unrelated threads, tools and permission changes can still proceed.
  async function withAgentTurn<T>(thread: string, run: () => Promise<T>, verify?: () => Promise<unknown>): Promise<T> {
    check(isThreadId(thread), "invalid", "Invalid thread ID");
    const release = Promise.withResolvers<void>();
    const lease = await locked(async () => {
      // A review must check its binding under the removal lock so it
      // cannot recreate a lease for a thread that was just deleted.
      await verify?.();
      const file = storage(() => {
        const file = path.join(directory(path.join(root, LEASES), true), thread);
        regular(file);
        return file;
      });
      const started = Promise.withResolvers<void>();
      const done = lockTurn(file, () => {
        started.resolve();
        return release.promise;
      });
      await Promise.race([started.promise, done]);
      return { done };
    });
    try {
      return await run();
    } finally {
      release.resolve();
      await lease.done;
    }
  }

  function append(record: unknown) {
    storage(() => {
      check(underLock().read, "storage", "Read the sandbox log before adding to it");
      directory(root);
      const json = JSON.stringify(record);
      check(json?.startsWith("{"), "invalid", "Expected a sandbox log record");
      withFile(log, constants.O_WRONLY | constants.O_APPEND, (fd) => writeFileSync(fd, `${json}\n`));
    });
  }

  function sandbox(id: string) {
    assertSandboxId(id);
    return path.join(root, id);
  }

  // Editor streams need a seekable file. Only hand out the immutable
  // version after checking its identity, never a writable working copy.
  // It needs no lock: a version the log names stays for a while after.
  function versionPath(id: string, hash: string): string {
    return storage(() => {
      assertHash(hash);
      const file = path.join(directory(path.join(sandbox(id), "versions")), hash);
      check(regular(file), "storage", "Missing sandbox version");
      check(inspectOnce(file, true).hash === hash, "storage", "Damaged sandbox version");
      return file;
    });
  }

  function source(id: string, hash: string): ByteSource {
    assertHash(hash);
    const folder = path.join(sandbox(id), "versions");
    function verify(consume?: (chunk: Uint8Array) => void) {
      return storage(() => {
        if (!held) assertLocation();
        const file = path.join(directory(folder), hash);
        const data = consume ? inspectFile(file, consume) : inspectOnce(file, true);
        check(data.hash === hash, "storage", "Damaged sandbox version");
        return data.size;
      });
    }
    const size = verify();
    return Object.freeze({
      hash,
      size,
      visit(consume: (chunk: Uint8Array) => void) {
        check(verify(consume) === size, "storage", "Unexpected version length");
      },
    });
  }

  function read(id: string, hash: string): Uint8Array {
    return copyBytes(source(id, hash));
  }

  function writeTemporary(base: string, data: FileBytes, hash: string) {
    const temp = path.join(directory(path.join(base, "tmp"), true), randomUUID());
    const fd = openSync(temp, "wx", 0o600);
    try {
      try {
        const digest = createHash("sha256");
        let remaining = byteSize(data);
        visitBytes(data, (chunk) => {
          remaining -= chunk.byteLength;
          check(remaining >= 0, "storage", "Unexpected version length");
          digest.update(chunk);
          writeFileSync(fd, chunk);
        });
        check(remaining === 0 && digest.digest("hex") === hash, "storage", "Damaged sandbox input");
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      return temp;
    } catch (error) {
      unlinkSync(temp);
      throw error;
    }
  }

  function publish(base: string, destination: string, data: FileBytes, hash: string) {
    const temp = writeTemporary(base, data, hash);
    try {
      directory(path.dirname(destination));
      check(!regular(destination), "storage", "Sandbox destination changed");
      renameSync(temp, destination);
    } catch (error) {
      unlinkSync(temp);
      throw error;
    }
  }

  // The producer can be slow. Consume it before taking the shared lock, then
  // recheck the private copy before installing it or writing a kept file.
  function prepare(id: string, data: ByteSource) {
    return storage(() => {
      assertLocation();
      const base = sandbox(id);
      const { hash, size } = data;
      assertHash(hash);
      directory(base);
      const temp = writeTemporary(base, data, hash);
      const file: ByteSource = {
        hash,
        size,
        visit(consume) {
          directory(path.dirname(temp));
          const bytes = inspectFile(temp, consume);
          check(bytes.hash === hash && bytes.size === size, "storage", "Staged input changed");
        },
      };
      return {
        file,
        release() {
          storage(() => {
            directory(path.dirname(temp));
            if (regular(temp)) unlinkSync(temp);
          });
        },
      };
    });
  }

  function install(id: string, data: FileBytes): string {
    return storage(() => {
      underLock();
      const base = sandbox(id);
      const hash = byteHash(data);
      assertHash(hash);
      const file = path.join(directory(path.join(base, "versions"), true), hash);
      if (regular(file)) check(source(id, hash).size === byteSize(data), "storage", "Unexpected version length");
      else publish(base, file, data, hash);
      return hash;
    });
  }

  function materialize(id: string, files: ReadonlyMap<string, string | null>): void {
    storage(() => {
      underLock();
      const base = sandbox(id);
      const tree = pendingTree(files);
      const copies = directory(path.join(base, "files"), true);
      const versions = directory(path.join(base, "versions"), true);
      const recovery = path.join(base, "recovery", randomUUID());

      function reconcile(folder: string, prefix: string) {
        for (const name of readdirSync(folder)) {
          const file = path.join(folder, name);
          const logical = prefix + name;
          if (lstatSync(file).isDirectory()) {
            reconcile(file, `${logical}/`);
            if (tree.get(logical) !== null) rmdirSync(file);
            continue;
          }
          const { hash } = inspectOnce(file, false);
          if (tree.get(logical) === hash) {
            tree.delete(logical);
          } else if (regular(path.join(versions, hash))) {
            // A verified immutable copy survives removing an obsolete projection.
            source(id, hash);
            unlinkSync(file);
          } else {
            const saved = path.join(recovery, logical);
            directory(path.dirname(saved), true);
            renameSync(file, saved);
          }
        }
      }

      reconcile(copies, "");
      for (const [logical, hash] of tree) {
        const file = path.join(copies, logical);
        if (hash === null) directory(file, true);
        else publish(base, file, source(id, hash), hash);
      }
    });
  }

  /** Removes the stored files a sandbox no longer needs. Run it only after
   * `materialize`, which rescues a working copy whose stored file is missing. */
  function prune(
    id: string,
    { held, released, began }: { held: ReadonlySet<string>; released(hash: string): number | undefined; began: number },
  ): void {
    underLock();
    const folder = storage(() => directory(path.join(sandbox(id), "versions")));
    for (const hash of storage(() => readdirSync(folder))) {
      if (held.has(hash) || !HASH.test(hash)) continue;
      const file = path.join(folder, hash);
      try {
        // The log doesn't know a file whose own record never landed, nor when
        // one was let go before the log began.
        const since = released(hash) ?? Math.max(lstatSync(file).mtimeMs, began);
        if (Date.now() - since <= UNUSED_FOR || !regular(file)) continue;
        unlinkSync(file);
        inspected.delete(file);
      } catch {
        // The change that ran this is already made. The next one tries again.
      }
    }
  }

  return {
    locked,
    inspectAgentTurn,
    withAgentTurn,
    agentHome(thread: string, cli: SetupAgent) {
      underLock();
      check(isThreadId(thread), "invalid", "Invalid thread ID");
      return storage(() => {
        const folder = path.join(normalizedHost(globalThreadsDir(spaceId)), thread, `.${cli}-home`);
        check(contains(host, folder), "storage", "The thread storage moved");
        assertLocation(folder);
        return directory(folder, true);
      });
    },
    log,
    readLog,
    isAt,
    replaceLog,
    append,
    prepare,
    install,
    source,
    read,
    materialize,
    prune,
    versionPath,
  };
}
