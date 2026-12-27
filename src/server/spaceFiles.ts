// Reading and locating space files: path resolution that never escapes the
// space, the private-document refusal every model-facing read goes
// through, the trash, and the nearest project README.

import { createHash, randomUUID } from "node:crypto";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TrashEntry } from "../protocol/api.ts";
import { copyName, entryNameKey, isHiddenName, sanitizeEntryName } from "../protocol/entryName.ts";
import { isPrivate, readFrontmatter, withoutPublishState } from "../protocol/frontmatter.ts";
import { isPrivateContent } from "../protocol/privacy.ts";
import { isHiddenPath } from "../protocol/relativeReference.ts";
import {
  audioMediaTypeForPath,
  isCanvasFile,
  isInlineImageMediaType,
  isLutFile,
  isMarkdownFile,
  notARasterImage,
  pdfMediaTypeForPath,
  rasterImageMediaTypeForPath,
  splitDocumentName,
  videoMediaTypeForPath,
} from "../protocol/types.ts";
import { contentFiles } from "./contentFiles.ts";
import { EntryListFileError, type EntryListFileKind, readEntryListFile } from "./entryListFile.ts";
import { aliasedOnWindows, hiddenBelow, pathOnDisk, spelledBelow } from "./entryOnDisk.ts";
import { type InlinePicture, inlinePicture } from "./imageProcessor.ts";
import {
  absent,
  escapesRoot,
  formatWithinRoot,
  namedEntryPath,
  PathAccessError,
  refuseLink,
  resolveContentPath,
  resolveRootedPath,
  trashFolder,
} from "./rootedFiles.ts";
import { walkSpace } from "./spaceWalk.ts";

/** Whether two paths are the same file on disk rather than two files.
 * Identity is dev+ino, not a case-folded path comparison: on a
 * case-sensitive filesystem `Foo.md` and `foo.md` are two real files, and a
 * caller that concluded otherwise would overwrite one of them.
 *
 * Equal numbers aren't enough: Windows file numbers outgrow a JavaScript
 * number, so two files can round to one. The disk must also name both paths
 * the same.
 *
 * A filesystem reporting no inode number answers "different", so a caller
 * that can't tell refuses rather than overwrites. */
function isSameEntry(a: string, b: string): boolean {
  const left = contentFiles.lstatSync(a);
  const right = contentFiles.lstatSync(b);
  const numbered = left.ino !== 0 && left.ino === right.ino && left.dev === right.dev;
  return numbered && pathOnDisk(a) === pathOnDisk(b);
}

/** The entry already in `dir` that stops `name` from being written there, or
 * undefined. Folds case and Unicode normalization on every platform, per
 * docs/protocol.md's entry-name rule — enforcing it only where the
 * filesystem folds would leave portability an accident of where a space was
 * written.
 *
 * `exempt` is the entry being renamed, never its own collision. Compared by
 * identity, so the scan still catches a second spelling already present. */
export function findNameCollision(dir: string, name: string, exempt?: string): string | undefined {
  const folded = entryNameKey(name);
  for (const entry of contentFiles.namesSync(dir)) {
    if (entryNameKey(entry) !== folded) continue;
    if (exempt !== undefined && isSameEntry(contentFiles.path(dir, entry), exempt)) continue;
    return entry;
  }
  return undefined;
}

/** The folders `dir` and those above it need made in `rootDir`, outermost
 * first, or the entry in the way: a file where a folder goes, or an entry
 * holding one of the names in another case, as names fold. A disk that
 * ignores case finds that entry by the name as given, so the names already
 * there are compared with the disk's own. */
export function foldersToMake(rootDir: string, dir: string): { make: string[] } | { blocked: string } {
  const make: string[] = [];
  let at = dir;
  for (let up = path.dirname(at); !contentFiles.exists(at) && up !== at; up = path.dirname(at)) {
    make.unshift(at);
    at = up;
  }
  const given = path.relative(rootDir, at).split(path.sep);
  const spelled = spelledBelow(rootDir, at).split("/");
  const differs = spelled.findIndex((name, index) => name !== given[index]);
  if (differs !== -1) return { blocked: contentFiles.path(rootDir, ...spelled.slice(0, differs + 1)) };
  if (!contentFiles.statSync(at).isDirectory()) return { blocked: at };
  const clash = make.length > 0 ? findNameCollision(at, path.basename(make[0])) : undefined;
  return clash === undefined ? { make } : { blocked: contentFiles.path(at, clash) };
}

/** Writes a file without ever leaving a half-written one behind: a plain
 * writeFile truncates first, so a failure partway destroys the old content.
 * A temp file renamed over the target means a reader sees the whole old file
 * or the whole new one. A sibling, not /tmp, because rename is only atomic
 * within a filesystem; dot-prefixed, so a crash leaves nothing the tree shows.
 *
 * Bytes as well as text: passing "utf8" for a dropped image would re-encode
 * the binary into mojibake. Bytes may also stream in, for a download too big
 * to hold. `mode` is set on the new file, since the rename drops the old
 * one's. */
export async function writeFileAtomic(
  filePath: string,
  content: string | Uint8Array | AsyncIterable<Uint8Array>,
  options: { mode?: number } = {},
): Promise<void> {
  const tempPath = atomicTempPath(filePath);
  try {
    await writeFile(tempPath, content, { flag: "wx", mode: options.mode });
    await rename(tempPath, filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

/** `writeFileAtomic` for a read-modify-write kept in one tick, so two
 * requests can't both read the old file and drop one's change. */
export function writeFileAtomicSync(filePath: string, content: string): void {
  const tempPath = atomicTempPath(filePath);
  try {
    writeFileSync(tempPath, content, { flag: "wx" });
    renameSync(tempPath, filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") rmSync(tempPath, { force: true });
    throw error;
  }
}

function atomicTempPath(filePath: string): string {
  return path.join(path.dirname(filePath), `.pragma-${randomUUID()}.tmp`);
}

/** Changes `kind`'s file in `spaceRoot` to what `change` makes of the file as
 * it stands, or leaves it for undefined, and answers with the file as it now
 * is. One left holding only empty lists is removed, and its own folder with
 * it once that is empty. `onWrite` runs just before the file changes. */
export async function changeEntryListFile(
  spaceRoot: string,
  kind: EntryListFileKind,
  change: (file: Record<string, unknown> | undefined) => Record<string, unknown> | undefined,
  onWrite?: () => void,
): Promise<Record<string, unknown> | undefined> {
  // Tag changes can already hold the staging lock. A document save takes
  // its file lock first, so sharing that key here would invert the order.
  return withFileLock(`entry-list\0${entryNameKey(kind.at(spaceRoot))}`, async () => {
    const { file, problem } = readEntryListFile(spaceRoot, kind);
    if (problem !== undefined) throw new EntryListFileError(problem);
    const next = change(file);
    if (next === undefined) return file;
    const filePath = kind.at(spaceRoot);
    refuseLink(spaceRoot, filePath);
    onWrite?.();
    const folder = kind.folder?.(spaceRoot);
    const empty = Object.entries(next).every(
      ([key, value]) => kind.lists.includes(key) && Array.isArray(value) && value.length === 0,
    );
    if (empty) {
      if (contentFiles.exists(filePath)) await unlink(filePath);
      if (folder !== undefined) await rmdir(folder).catch(() => undefined);
    } else {
      if (folder !== undefined) await mkdir(folder, { recursive: true });
      await writeFileAtomic(filePath, kind.serialize(next));
    }
    return next;
  });
}

/** A file's revision: an opaque token for its exact bytes, which a save
 * echoes back to say what it was composed from. Hashed from the bytes, never
 * from a utf8 decode of them — a file holding invalid utf8 decodes lossily,
 * and a revision minted from the decoded text would never match the file
 * again, so every save to it would conflict. */
export function revisionOf(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

// A missing file reads as empty, as it does when first opened.
async function readOrEmpty(filePath: string) {
  try {
    return await contentFiles.readBytes(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return Buffer.alloc(0);
    throw error;
  }
}

export async function readRevision(filePath: string): Promise<string> {
  return revisionOf(await readOrEmpty(filePath));
}

/** The bytes checked under the write lock, or undefined on a conflict. */
export async function readAtRevision(filePath: string, expected: string) {
  const bytes = await readOrEmpty(filePath);
  return revisionOf(bytes) === expected ? bytes : undefined;
}

// The last revision hashed per file, with the stat it was hashed under:
// enough for the files a few windows hold open, oldest dropped first.
const hashedRevisions = new Map<string, { mtimeMs: number; size: number; ino: number; revision: string }>();
const HASHED_REVISIONS_MAX = 512;

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** The revision of the file at `filePath` now, or undefined when no file is
 * there. Hashed again only once its modified time, size or inode moves, so a
 * file a client asks about every few seconds is read once per change. */
export async function currentRevision(filePath: string): Promise<string | undefined> {
  try {
    const info = await contentFiles.stat(filePath);
    if (!info.isFile()) return undefined;
    const known = hashedRevisions.get(filePath);
    if (known && known.mtimeMs === info.mtimeMs && known.size === info.size && known.ino === info.ino) {
      return known.revision;
    }
    const revision = revisionOf(await contentFiles.readBytes(filePath));
    hashedRevisions.delete(filePath);
    hashedRevisions.set(filePath, { mtimeMs: info.mtimeMs, size: info.size, ino: info.ino, revision });
    if (hashedRevisions.size > HASHED_REVISIONS_MAX) {
      const [oldest] = hashedRevisions.keys();
      hashedRevisions.delete(oldest);
    }
    return revision;
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

const fileLocks = new Map<string, Promise<void>>();

/** Reserve every file in one tick before taking the staging lock. A batch
 * waiting for a file while holding that lock can block the very save it
 * needs to finish. Keep the revision check and the write together. */
export async function withFileLock<T>(filePath: string | readonly string[], task: () => Promise<T>): Promise<T> {
  const paths = typeof filePath === "string" ? [filePath] : filePath;
  const before = paths.length === 1 ? fileLocks.get(paths[0]) : Promise.all(paths.map((file) => fileLocks.get(file)));
  const run = (before ?? Promise.resolve()).then(task);
  const settled = run.then(
    () => {},
    () => {},
  );
  for (const file of paths) fileLocks.set(file, settled);
  try {
    return await run;
  } finally {
    for (const file of paths) if (fileLocks.get(file) === settled) fileLocks.delete(file);
  }
}

/** `name` if nothing in `dir` is called that, otherwise the name with " 2",
 * " 3", … before the *whole* extension: `inventory 2.table.html`, never a
 * path.extname() split's `inventory.table 2.html`, which is no longer a table.
 *
 * Steps around rather than overwrites: both callers (a soft delete, a dropped
 * file) have no one to ask, so this is the repair half of docs/protocol.md's
 * entry-name rule — a name that only folds onto a sibling is stepped around
 * too. `dir` must exist. */
export function uniqueEntryName(dir: string, name: string): string {
  const taken = new Set(contentFiles.namesSync(dir).map(entryNameKey));
  if (!taken.has(entryNameKey(name))) return name;
  const { stem, extension } = splitDocumentName(name);
  return copyName(stem, extension, taken);
}

/** Moves an entry into a `.trash/` folder at the root it came from instead
 * of deleting it outright — the default soft delete, toggleable off in
 * Settings > General. Dot-prefixed, so the tree's dotfile rule keeps it out
 * of every listing but the trash's own.
 *
 * `rootDir` is the entry's own root, not always the space: a writable
 * library's deletions stay in that library — a rename across devices would
 * fail, and its own trash is where someone would look for a lost take. */
export async function moveEntryToTrash(rootDir: string, targetPath: string): Promise<void> {
  const trashDir = trashFolder(rootDir);
  await mkdir(trashDir, { recursive: true });
  await rename(targetPath, contentFiles.path(trashDir, uniqueEntryName(trashDir, path.basename(targetPath))));
}

export const CANVAS_TRASH_RECEIPT = "_canvas-trash.json";

// A canvas reaches Trash in a directory that keeps its original filenames
// together. List it as one file so a restore can select only the whole pair.
export function isTrashedCanvas(folder: string) {
  return (
    isCanvasFile(folder) &&
    contentFiles.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() &&
    contentFiles.lstatSync(contentFiles.path(folder, CANVAS_TRASH_RECEIPT), { throwIfNoEntry: false })?.isFile()
  );
}

/** The top level of a root's `.trash/`, folders first then by name, as the
 * tree orders a folder. A dot-prefixed entry stays hidden, as everywhere. */
export async function listTrash(rootDir: string): Promise<TrashEntry[]> {
  const trashDir = trashFolder(rootDir);
  if (!contentFiles.exists(trashDir)) return [];
  const entries = await contentFiles.list(trashDir);
  return entries
    .filter((entry) => !isHiddenName(entry.name))
    .map(
      (entry): TrashEntry => ({
        name: entry.name,
        type: entry.isDirectory() && !isTrashedCanvas(contentFiles.path(trashDir, entry.name)) ? "directory" : "file",
      }),
    )
    .sort((a, b) => (a.type !== b.type ? (a.type === "directory" ? -1 : 1) : a.name.localeCompare(b.name)));
}

/** One entry of `.trash/`, by a bare name, never a path: only an entry the
 * listing shows can be named. */
export function trashEntryPath(rootDir: string, name: unknown): string {
  if (typeof name !== "string" || !name || isHiddenName(name) || name.includes("/") || name.includes("\\")) {
    throw new PathAccessError(400, "name must be one entry of the trash");
  }
  const trashDir = trashFolder(rootDir);
  const target = contentFiles.path(trashDir, name);
  // lstat, not exists: a link in the trash is found as itself, never followed.
  if (!contentFiles.lstatSync(target, { throwIfNoEntry: false }))
    throw new PathAccessError(404, `"${name}" is not in the trash`);
  return target;
}

/** Removes one entry of `.trash/` for good: a link itself, never what it
 * points at. */
export async function deleteFromTrash(rootDir: string, name: unknown): Promise<void> {
  await rm(trashEntryPath(rootDir, name), { recursive: true });
}

/** Moves one entry of `.trash/` into `destinationDir` under the name the
 * listing shows, stepped around one taken there, since a Trash row can't be
 * renamed first. Returns where it landed. Its paths are left as written: the
 * trash keeps no record of where it came from, and a move's link rewrite
 * would read them as written from `.trash/`. */
export async function moveFromTrash(rootDir: string, name: unknown, destinationDir: string): Promise<string> {
  const source = trashEntryPath(rootDir, name);
  // A link would bring whatever it points at into the space.
  refuseLink(path.dirname(source), source);
  if (!contentFiles.statSync(destinationDir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new PathAccessError(404, "No such folder");
  }
  // Sanitized, as a duplicate's name is: a name written outside Pragma may
  // not be legal everywhere, and no one is asked to retype it.
  const landingName = sanitizeEntryName(path.basename(source));
  if (!landingName) throw new PathAccessError(400, "Invalid name");
  await dropPublishState(source);
  const target = contentFiles.path(destinationDir, uniqueEntryName(destinationDir, landingName));
  await rename(source, target);
  return target;
}

/** Drops `id` and `pushed` from every Markdown file at or under `entryPath`,
 * passing over dot entries and links as the tree does. The delete that sent
 * it to the trash took its pages down, or queued that, so an `id` kept would
 * aim the next publish at a page that is gone. Everything is listed first, so
 * a folder that can't be read stops the move before any note is edited. */
async function dropPublishState(entryPath: string): Promise<void> {
  const stats = await contentFiles.lstat(entryPath);
  const files = stats.isDirectory()
    ? (await walkSpace(entryPath, "fail")).files.map((file) => contentFiles.path(entryPath, file))
    : stats.isFile()
      ? [entryPath]
      : [];
  for (const file of files) {
    if (!isMarkdownFile(file)) continue;
    const unpublished = withoutPublishState(await contentFiles.readText(file));
    if (unpublished !== undefined) await writeFileAtomic(file, unpublished);
  }
}

/** Removes everything in `.trash/`, the hidden entries included. */
export async function emptyTrash(rootDir: string): Promise<void> {
  const trashDir = trashFolder(rootDir);
  await rm(trashDir, { recursive: true, force: true });
}

const PRIVATE_REFUSAL = "This document is marked `visibility: private` and can't be read this way.";

// A caller reporting omissions must not open a refused path again to
// distinguish a private file from one it cannot access.
export class PrivateDocumentError extends Error {}

/** Reads any space-relative file as text, whatever its extension — the tree's
 * filter is display, not security — but refuses raster images, video, PDFs
 * and any file with a NUL byte early on, rather than decode their bytes into
 * garbage.
 *
 * The one required doorway for a read whose content is about to reach a
 * model: it refuses a private file (docs/architecture.md's Privacy section),
 * and reads a hidden one as absent, since `.git/config` can hold a remote's
 * credentials. search_space_files checks privacy inline instead, since it
 * must skip a private file and keep going. */
export async function readSpaceFile(spaceRoot: string, relativePath: string): Promise<string> {
  return readContentFile(spaceRoot, relativePath, "Path escapes the space");
}

/** The same doorway for a file in a library, by its path inside the library's
 * folder: a library holds no `visibility` of its own, but a note in one that
 * says private is refused as the space's is. */
export async function readLibraryFile(libraryDir: string, relativePath: string): Promise<string> {
  return readContentFile(libraryDir, relativePath, "Path escapes the library");
}

/** The doorway for a file named by its address, in the space or a library this
 * host has located. Whether a model may read that library is the caller's. */
export async function readRootedFile(spaceRoot: string, address: string): Promise<string> {
  const { filePath, rooted } = resolveRootedPath(spaceRoot, address, "read");
  if (aliasedOnWindows(rooted.path)) throw absent(rooted.path);
  if (isHiddenPath(rooted.path)) throw absent(filePath);
  return readModelText(filePath);
}

async function readContentFile(rootDir: string, relativePath: string, escapeMessage: string): Promise<string> {
  if (aliasedOnWindows(relativePath)) throw absent(relativePath);
  const filePath = resolveContentPath(rootDir, relativePath, escapeMessage);
  const spelled = path.relative(rootDir, filePath).split(path.sep).join("/");
  if (isHiddenPath(spelled) || hiddenBelow(rootDir, filePath)) throw absent(filePath);
  return readModelText(filePath);
}

async function readModelText(filePath: string): Promise<string> {
  // What the file is, and so whether it is private, by the disk's name for it.
  const onDisk = pathOnDisk(filePath);
  if (rasterImageMediaTypeForPath(onDisk) !== undefined) {
    throw new Error("This is a raster image file. Its contents can't be read as text.");
  }
  if (videoMediaTypeForPath(onDisk) !== undefined) {
    throw new Error("This is a video file. Its contents can't be read as text.");
  }
  if (audioMediaTypeForPath(onDisk) !== undefined) {
    throw new Error("This is an audio file. Its contents can't be read as text.");
  }
  if (pdfMediaTypeForPath(onDisk) !== undefined) {
    throw new Error("This is a PDF file. Its text can't be read yet.");
  }
  if (isLutFile(onDisk)) throw new Error("This is a LUT file. Its contents can't be read as text.");
  const bytes = await contentFiles.readBytes(filePath);
  if (bytes.subarray(0, 8000).includes(0)) throw new Error("This file isn't text, so it can't be read.");
  const content = bytes.toString("utf8");
  if (isMarkdownFile(onDisk)) {
    const { data, error } = readFrontmatter(content);
    if (error !== undefined) {
      throw new PrivateDocumentError(
        `This document's frontmatter isn't valid YAML (${error}), so it is treated as private and can't be read this way.`,
      );
    }
    if (isPrivate(data)) throw new PrivateDocumentError(PRIVATE_REFUSAL);
  } else if (isPrivateContent(onDisk, content)) {
    throw new PrivateDocumentError(PRIVATE_REFUSAL);
  }
  return content;
}

function rasterSource(spaceRoot: string, input: string) {
  const { filePath } = resolveRootedPath(spaceRoot, input, "read");
  const mediaType = rasterImageMediaTypeForPath(filePath);
  if (mediaType === undefined) throw new Error(notARasterImage(input));
  return {
    filePath,
    mediaType,
    read: async () => inlinePicture({ mediaType, data: await contentFiles.readBytes(filePath) }),
  };
}

/** The doorway's read of a raster image's bytes, for a model to see, from the
 * space or a library, in a type a model takes: a hidden one reads as absent,
 * and none is private, since neither a raster image nor a library holds a
 * `visibility`. */
export async function readRasterImage(spaceRoot: string, input: string): Promise<InlinePicture> {
  return rasterSource(spaceRoot, input).read();
}

/** Only a picture sent unchanged can be ruled out by its size on disk.
 * Count the bytes actually sent, since conversion changes the size and
 * even an unchanged format can grow between the size check and the read. */
export async function readRasterImageWithin(
  spaceRoot: string,
  input: string,
  maxBytes: number,
  remainingBytes: number,
): Promise<InlinePicture | "oversized" | "full"> {
  const source = rasterSource(spaceRoot, input);
  const excess = (size: number) => (size > maxBytes ? "oversized" : size > remainingBytes ? "full" : undefined);
  if (isInlineImageMediaType(source.mediaType)) {
    const info = await contentFiles.stat(source.filePath);
    if (!info.isFile()) throw absent(source.filePath);
    const over = excess(info.size);
    if (over) return over;
  }
  const image = await source.read();
  return excess(image.data.byteLength) ?? image;
}

/** The doorway read for a file the assistant's prompt folds in on its own:
 * `null` when the model may not see it, private included. Never a raw read,
 * since what this returns reaches the model. */
async function readForPrompt(spaceRoot: string, relativePath: string): Promise<string | null> {
  try {
    return await readSpaceFile(spaceRoot, relativePath);
  } catch {
    return null;
  }
}

// A link reads as absent, as wherever a host looks for a file it names itself.
function isFileAt(absolutePath: string): boolean {
  return contentFiles.lstatSync(absolutePath, { throwIfNoEntry: false })?.isFile() ?? false;
}

/** The entry `name` in the space folder `folder`, written with `/`, its name
 * in any case, read for the prompt: null when it is absent, a link, outside
 * the space, or not for the model. */
export async function readNamedForPrompt(
  spaceRoot: string,
  folder: string,
  name: string,
): Promise<{ path: string; content: string } | null> {
  const dir = contentFiles.path(spaceRoot, folder);
  if (escapesRoot(path.relative(spaceRoot, dir))) return null;
  const filePath = namedEntryPath(dir, name);
  if (!isFileAt(filePath)) return null;
  const relativePath = path.relative(spaceRoot, filePath).split(path.sep).join("/");
  const content = await readForPrompt(spaceRoot, relativePath);
  return content === null ? null : { path: relativePath, content };
}

/** Best-effort read of the space root's `AGENTS.md`, its name in any case:
 * loaded once per thread and folded into the system prompt, silently absent if
 * the space has none, and withheld if private. No other filename is read as
 * the space's rules. */
export async function readSpaceRulesFile(spaceRoot: string): Promise<string | null> {
  const found = namedEntryPath(spaceRoot, "AGENTS.md");
  return isFileAt(found) ? readForPrompt(spaceRoot, path.basename(found)) : null;
}

/** What the `AGENTS.md`, its name in any case, in the scope folder at the
 * rooted path `folder` gives the assistant as that scope's rules: its text past
 * the frontmatter, which holds the scope's settings. Null when it is absent,
 * a link or withheld, or holds headings alone, as a new scope's first does. */
export async function readScopeRulesFile(
  spaceRoot: string,
  folder: string,
): Promise<{ path: string; content: string } | null> {
  try {
    const resolved = resolveRootedPath(spaceRoot, folder, "read");
    const found = namedEntryPath(resolved.filePath, "AGENTS.md");
    if (!isFileAt(found)) return null;
    const address = formatWithinRoot(resolved, found);
    const { body } = readFrontmatter(await readRootedFile(spaceRoot, address));
    return body.split("\n").some(isRuleLine) ? { path: address, content: body.trim() } : null;
  } catch {
    return null;
  }
}

// A line that gives something to follow: neither blank nor a heading.
const isRuleLine = (line: string) => line.trim() !== "" && !/^#{1,6}(\s|$)/.test(line.trim());

export interface NearestReadme {
  path: string;
  content: string;
}

/** Walks up from `startDir` toward (but excluding) the space root, returning
 * the nearest ancestor `README.md`, its name in any case — the project-folder
 * "hub" convention this space's own operating-rules file prescribes
 * (logline, status, `## Draws on`, `## Log`).
 *
 * A private one still ends the walk: protocol.md's Project context makes the
 * first README.md the boundary, so the model gets no project context rather
 * than a README from outside it.
 *
 * The space root's own README.md is deliberately excluded: unlike the rules
 * file, it's not documented as loading every session. */

export async function findNearestReadme(spaceRoot: string, startDir: string): Promise<NearestReadme | null> {
  const resolvedRoot = path.resolve(spaceRoot);
  let dir = path.resolve(startDir);

  while (dir !== resolvedRoot) {
    const relativeDir = path.relative(resolvedRoot, dir);
    if (escapesRoot(relativeDir)) break;

    const readme = namedEntryPath(dir, "README.md");
    if (isFileAt(readme)) {
      const relativePath = path.join(relativeDir, path.basename(readme)).split(path.sep).join("/");
      const content = await readForPrompt(spaceRoot, relativePath);
      return content === null ? null : { path: relativePath, content };
    }

    dir = path.dirname(dir);
  }

  return null;
}
