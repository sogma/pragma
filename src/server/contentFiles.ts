// Addresses, grants and index keys use the logical path inside the registered
// root. Only the read itself needs to know where its bytes live. A path built
// from listed names is no substitute for resolving untrusted input.
import {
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

type ReadChunk = (buffer: Buffer, position: number) => number;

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
  function withReaderSync<T>(file: string, consume: (read: ReadChunk) => T, verify?: (opened: Stats) => void): T {
    const flags = verify ? constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0) : "r";
    const fd = openSync(source(file), flags);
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
      return options ? check(source(file), options) : check(source(file));
    }
    return inspectFile;
  }

  return {
    path: path.join,
    // A system app opens a path itself. It can only use the same file we
    // inspected when that path names the selected bytes directly.
    isDirect: (file: string) => source(file) === file,
    // Resolve aliases against the root whose names the caller is allowed to
    // use. A backing folder's own name says nothing about a document's kind.
    spelling: (file: string) => realpathSync.native(file),
    exists: (file: string) => existsSync(source(file)),
    stat: (file: string) => stat(source(file)),
    statSync: inspect(statSync),
    lstat: (file: string) => lstat(source(file)),
    lstatSync: inspect(lstatSync),
    // Collision checks need every name. Walkers apply their own hidden,
    // symbolic link and unreadable-folder rules to the typed entries.
    names: (dir: string) => readdir(source(dir)),
    namesSync: (dir: string) => readdirSync(source(dir)),
    list: (dir: string) => readdir(source(dir), { withFileTypes: true }),
    listSync: (dir: string) => readdirSync(source(dir), { withFileTypes: true }),
    readText: (file: string) => readFile(source(file), "utf8"),
    readTextSync: (file: string) => readFileSync(source(file), "utf8"),
    readBytes: (file: string) => readFile(source(file)),
    copyTo: (file: string, destination: string) => copyFile(source(file), destination, constants.COPYFILE_EXCL),
    stream: (file: string, range?: { start: number; end: number }) => createReadStream(source(file), range),
    open: (file: string) => open(source(file), "r"),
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
