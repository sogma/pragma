// Reading and writing the host's JSON files — `config.json`, each space's
// approvals, layout and label, the job list and upload ids — under the
// one rule that keeps them from destroying themselves. See
// docs/architecture.md's Space identity and state ownership section.
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { withFileLock } from "./fileLock.ts";

/** A host-state file that exists but does not hold a JSON object. Its own
 * class so a caller can choose to degrade on it — a capability check reading
 * unreadable approvals as "nothing granted" — without also swallowing a
 * permissions error it should surface. */
export class HostStateParseError extends Error {
  readonly filePath: string;

  constructor(filePath: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(
      `${filePath} exists but could not be read as JSON: ${detail}\n\n` +
        "Pragma refuses to continue from a host-state file it cannot parse: writes to these files are " +
        "read-modify-writes, so treating this one as empty would persist that emptiness over everything it " +
        "holds: the space registry, provider keys, publishers and API tokens in config.json, or a space's " +
        "recorded permissions in its grants.json. Fix the syntax error, or move the file aside to start over: a " +
        "new registry mints new space ids, orphaning every permission and API token keyed to the old ones.",
    );
    this.name = "HostStateParseError";
    this.filePath = filePath;
  }
}

/** The file's contents, or undefined when it isn't there yet.
 *
 * Missing and unparseable are deliberately different answers: callers
 * read-modify-write, so an unparseable file reported as empty looks like a
 * first run and the next save makes that emptiness permanent.
 *
 * Hand-editing these files is documented workflow on the targets with no
 * settings UI (docs/deployment.md), so a syntax error here is an expected
 * event, not an unreachable corruption. */
export function readHostStateFile<T>(filePath: string): T | undefined {
  if (!existsSync(filePath)) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new HostStateParseError(filePath, error);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HostStateParseError(filePath, "top level is not a JSON object");
  }
  return parsed as T;
}

/** Never leaves a half-written file behind: a plain write truncates first, so
 * a crash or a full disk partway through leaves a file that parses as nothing.
 * The bytes reach the disk before the rename, so a power cut just after it
 * leaves the old file or the new one, never an empty one.
 *
 * Synchronous rather than reusing spaceFiles.ts's async atomic writer:
 * Electron saves window bounds from a `close` handler during teardown, where
 * a promise is not guaranteed to settle before the process goes away.
 *
 * `mode` is set on the fresh file every write: the rename replaces the file,
 * so permissions someone set on the old one would not survive it. */
export function writeHostStateFile(filePath: string, value: unknown, options: { mode?: number } = {}): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${Date.now().toString(36)}.tmp`,
  );
  try {
    const fd = openSync(tempPath, "w", options.mode);
    try {
      writeSync(fd, `${JSON.stringify(value, null, 2)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    replaceHostStateFile(tempPath, filePath);
  } catch (error) {
    try {
      rmSync(tempPath, { force: true });
    } catch {
      // The same lock can prevent cleanup. Report what stopped the save.
    }
    throw error;
  }
}

// Windows can briefly deny replacement while another process has a file
// open. Keep the waits short because this also runs on Electron's main thread.
const RENAME_RETRIES_MS = [5, 10, 20];

function retryableRename(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return process.platform === "win32" && (code === "EPERM" || code === "EACCES" || code === "EBUSY");
}

function replaceHostStateFile(tempPath: string, filePath: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tempPath, filePath);
      return;
    } catch (error) {
      if (attempt >= RENAME_RETRIES_MS.length || !retryableRename(error)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_RETRIES_MS[attempt]);
    }
  }
}

// A job reader in this process may still have the destination open. Yield
// between attempts so it can close the file, keeping the flushed bytes.
const ASYNC_RENAME_RETRIES_MS = [10, 20, 40, 80, 160, 320];

export async function writeHostStateFileAsync(filePath: string, value: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tempPath = path.join(dir, `.pragma-${randomUUID()}.tmp`);
  const temp = await open(tempPath, "wx");
  try {
    try {
      await temp.writeFile(`${JSON.stringify(value, null, 2)}\n`);
      await temp.sync();
    } finally {
      await temp.close();
    }
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tempPath, filePath);
        return;
      } catch (error) {
        if (attempt >= ASYNC_RENAME_RETRIES_MS.length || !retryableRename(error)) throw error;
        await delay(ASYNC_RENAME_RETRIES_MS[attempt]);
      }
    }
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Check under the host-state lock. After a crash, the next record must
 * start on its own line or the reader will skip it with the partial one. */
export async function endsLine(file: string): Promise<boolean> {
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

/** Runs `run` holding the OS lock beside `filePath`, which other processes
 * wait on, for a read-modify-write two processes must never do at once. The
 * OS frees it the moment its holder exits or dies, so none waits on a crashed
 * one. */
export async function withHostStateLock<T>(filePath: string, run: () => Promise<T>): Promise<T> {
  return withFileLock(path.join(path.dirname(filePath), `.${path.basename(filePath)}.lock`), run);
}
