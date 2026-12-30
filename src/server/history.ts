// Earlier versions of the space's files: the text a write replaced, kept as
// host state beside config.json, never inside the space, so no copy or sync
// of the space carries them. Ordinary writes keep the original first.
// A Keep has its own durable copy of that text before any file changes.

import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { findSpaceId, keepsHistory, loadGlobalConfig } from "../config/loadConfig.ts";
import { AGENTS_FOLDER, SKILLS_FOLDER } from "../protocol/agentsAddress.ts";
import type { HistoryFile, HistorySource, HistoryVersion } from "../protocol/api.ts";
import { isHiddenPath } from "../protocol/relativeReference.ts";
import {
  isAppletFile,
  isCanvasFile,
  isClassFile,
  isFlowFile,
  isFountainFile,
  isMarkdownFile,
  isTableFile,
  vectorImageMediaTypeForPath,
} from "../protocol/types.ts";
import { canvasCompanion } from "./canvasCompanion.ts";
import { contentFiles } from "./contentFiles.ts";
import { CANVAS_HISTORY_BYTES, type CanvasSnapshot, historyStore } from "./historyStore.ts";
import { revisionOf, withFileLock, writeFileAtomic } from "./spaceFiles.ts";
import { byteSize, copyBytes, type FileBytes } from "./workArea/byteSource.ts";
import { WorkAreaError } from "./workArea/spaceFS.ts";

// A week, and fifty a file: enough to outlast a weekend away, short enough
// to scan.
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const KEEP_PER_FILE = 50;
// Your own saves land every few seconds; one version per five minutes of
// them bounds a loss to what you can still remember writing.
const EDIT_INTERVAL_MS = 5 * 60 * 1000;
const MAX_BYTES = 1024 * 1024;

/** The write a version is kept for: who wrote, and which Flow or model. */
export interface HistoryChange {
  source: HistorySource;
  sourceRef?: string;
}

// Who a save says made its change, for History's label. A Flow is named only
// by a Flow file's path, since History shows that file's name. A model ref is
// checked for its shape, never resolved: a model removed from the config
// since still names the turn that ran on it.
export function savedBy({ source, sourceRef }: { source?: unknown; sourceRef?: unknown }): HistoryChange {
  if (source === "restored") return { source };
  if (source === "assistant") return isModelRef(sourceRef) ? { source, sourceRef } : { source };
  if (source !== "flow") return { source: "edit" };
  return typeof sourceRef === "string" && isFlowFile(sourceRef) ? { source, sourceRef } : { source };
}

const isModelRef = (ref: unknown): ref is string =>
  typeof ref === "string" && ref.length <= 200 && ref.indexOf("/") > 0;

/** Writes `content` over a space document, keeping the text it replaces
 * first. A writer that goes around this leaves nothing to take back. */
export async function writeDocument(
  spaceRoot: string,
  filePath: string,
  content: string,
  change: HistoryChange,
  publishImages?: () => Promise<void>,
  imageChange = !!publishImages,
): Promise<void> {
  await keepVersion(spaceRoot, filePath, content, change, imageChange);
  await publishImages?.();
  await replaceText(spaceRoot, filePath, content);
}

/** A migration needs a separate snapshot even minutes after an edit, and
 * the report must say if History couldn't keep the exact original. */
export async function writeMigratedDocument(spaceRoot: string, filePath: string, content: string) {
  const kept = await keepVersion(spaceRoot, filePath, content, { source: "edit" }, true);
  await replaceText(spaceRoot, filePath, content);
  return kept;
}

async function replaceText(spaceRoot: string, filePath: string, content: string) {
  noteKnown(spaceRoot, filePath, content);
  await writeFileAtomic(filePath, content);
}

const textOf = (data?: FileBytes) =>
  data && byteSize(data) <= MAX_BYTES ? Buffer.from(copyBytes(data)).toString("utf8") : undefined;

/** Notes what a Keep just wrote to a file. Call it for every file before
 * the first await, or a check in between takes the Keep for an outside edit. */
export function noteKept(spaceRoot: string, filePath: string, after: FileBytes | undefined): void {
  const spacePath = spacePathOf(spaceRoot, filePath);
  if (!spacePath || !keepsVersionsAt(spacePath)) return;
  const written = textOf(after);
  if (written === undefined) forget(filePath);
  else noteKnown(spaceRoot, filePath, written);
}

/** An interrupted Keep can resume after the replacement landed. Its
 * original text comes from the recorded base, never a fresh disk read.
 * The same decision and path identify one History entry across retries. */
export async function recordKeptChange(
  spaceRoot: string,
  filePath: string,
  decisionId: string,
  before: FileBytes | undefined,
  after: FileBytes | undefined,
): Promise<void> {
  const spacePath = spacePathOf(spaceRoot, filePath);
  if (!spacePath || !keepsVersionsAt(spacePath)) return;
  try {
    const target = historyTarget(spaceRoot, filePath);
    if (!target) return;
    const content = textOf(before);
    if (content === undefined || content === textOf(after)) return;
    const id = createHash("sha256")
      .update(JSON.stringify([decisionId, spacePath]))
      .digest("hex");
    await keepText(target, content, { source: "assistant" }, id);
  } catch {
    // A History store failure cannot undo a completed file replacement.
  }
}

/** Keeps what `filePath` holds now, before `change` writes `next` over it, and
 * answers the version holding it. Best effort: a version that can't be kept
 * never stops the write it precedes. */
export async function keepVersion(
  spaceRoot: string,
  filePath: string,
  next: string,
  change: HistoryChange,
  imageChange = false,
): Promise<string | undefined> {
  try {
    const target = historyTarget(spaceRoot, filePath);
    if (!target) return undefined;
    const content = await contentFiles.readText(filePath).catch(() => undefined);
    // A write that changes nothing keeps nothing: its version would stand
    // where the next writer's belongs, and hand that writer's change its label.
    if (content !== undefined && (content !== next || imageChange)) {
      return await keepText(target, content, change, undefined, filePath, imageChange);
    }
  } catch {
    // see above
  }
  return undefined;
}

async function snapshotImages(
  filePath: string,
  spacePath: string,
  content: string,
): Promise<CanvasSnapshot | undefined> {
  const pair = await canvasCompanion(filePath, content).catch((error) => {
    // An unverified folder stays independent. Keep the document as text.
    if (error instanceof WorkAreaError && error.code === "conflict") return undefined;
    throw error;
  });
  if (!pair) return undefined;
  const files = [];
  let total = 0;
  for (const name of pair.files) {
    const file = contentFiles.path(pair.dir, name);
    const stat = await contentFiles.lstat(file);
    total += stat.size;
    if (!stat.isFile() || total > CANVAS_HISTORY_BYTES) throw new Error("Can't keep this canvas in History");
    files.push({ name, data: await contentFiles.readBytes(file) });
  }
  return { path: spacePath, files };
}

export async function canvasVersion(spaceRoot: string, spacePath: string, id: string, content: string) {
  const spaceId = spaceIdOf(spaceRoot);
  if (!spaceId) return undefined;
  const store = historyStore();
  return withFileLock(historyLock(spaceId, spacePath), async () => {
    if ((await store.read(spaceId, spacePath, id)) !== content) return undefined;
    return { images: await store.images(spaceId, spacePath, id) };
  });
}

interface Target {
  spaceId: string;
  spacePath: string;
}

const SKILLS_PREFIX = `${AGENTS_FOLDER}/${SKILLS_FOLDER}/`;

// Nothing is kept for a file under a dot folder, or of a kind Pragma doesn't
// write. A space skill's Markdown files are the one exception: a skill tab
// names its file by this same path, so History reads it as any other file.
function keepsVersionsAt(spacePath: string): boolean {
  if (!keepsVersionsOf(spacePath)) return false;
  if (!spacePath.startsWith(SKILLS_PREFIX)) return !isHiddenPath(spacePath);
  const inSkill = spacePath.slice(SKILLS_PREFIX.length);
  return isMarkdownFile(inSkill) && !isHiddenPath(inSkill);
}

// Nor with history off, for a space with no id, or for a file outside it.
function historyTarget(spaceRoot: string, filePath: string): Target | undefined {
  const spacePath = spacePathOf(spaceRoot, filePath);
  if (spacePath === undefined || !keepsVersionsAt(spacePath)) return undefined;
  const config = loadGlobalConfig();
  const spaceId = keepsHistory(config) ? findSpaceId(config, spaceRoot) : undefined;
  return spaceId === undefined ? undefined : { spaceId, spacePath };
}

function spacePathOf(spaceRoot: string, filePath: string): string | undefined {
  const relative = path.relative(spaceRoot, filePath);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return undefined;
  }
  return relative.split(path.sep).join("/");
}

function keepsVersionsOf(spacePath: string): boolean {
  return [
    isMarkdownFile,
    isFountainFile,
    isTableFile,
    isClassFile,
    isFlowFile,
    isAppletFile,
    isCanvasFile,
    vectorImageMediaTypeForPath,
  ].some((is) => is(spacePath));
}

// A key no file has, so a writer already holding the file's own lock can
// keep a version without waiting on itself.
function historyLock(spaceId: string, spacePath: string): string {
  return `history\0${spaceId}\0${spacePath}`;
}

// Your own saves keep one version per five minutes of them, unless another
// writer came between, whose text is then what your next save replaces.
//
// A version starts its writer's change, which runs to the next version. A
// text the same as the newest version's is never kept twice by one writer;
// from another, it takes the newest's place, whose change came to nothing.
// The answer is the version holding `content`, if one does.
async function keepText(
  { spaceId, spacePath }: Target,
  content: string,
  change: HistoryChange,
  id?: string,
  filePath?: string,
  imageChange = false,
): Promise<string | undefined> {
  if (Buffer.byteLength(content) > MAX_BYTES) return undefined;
  const store = historyStore();
  return withFileLock(historyLock(spaceId, spacePath), async () => {
    const versions = await store.versions(spaceId, spacePath);
    if (id && versions.some((version) => version.id === id)) return id;
    const latest = versions[0];
    const now = Date.now();
    if (!imageChange && change.source === "edit" && latest?.source === "edit" && now - latest.time < EDIT_INTERVAL_MS)
      return undefined;
    const images = filePath && isCanvasFile(filePath) ? await snapshotImages(filePath, spacePath, content) : undefined;
    const repeated = !images && latest !== undefined && (await store.read(spaceId, spacePath, latest.id)) === content;
    if (repeated && latest.source === change.source && latest.sourceRef === change.sourceRef) return latest.id;
    const version: HistoryVersion = { id: id ?? randomUUID(), time: now, source: change.source };
    if (change.sourceRef !== undefined) version.sourceRef = change.sourceRef;
    await store.add(spaceId, spacePath, version, content, images);
    const dropped = versions.filter(
      (old, index) => (repeated && index === 0) || index >= KEEP_PER_FILE - 1 || now - old.time > KEEP_MS,
    );
    if (dropped.length > 0)
      await store.remove(
        spaceId,
        spacePath,
        dropped.map((old) => old.id),
      );
    return version.id;
  });
}

// The texts this server last served a window or wrote, per space file, so a
// change made outside Pragma keeps what it replaced. A few each, and a write
// noted before it lands: a check racing the write finds either side known,
// and never takes Pragma's own write for someone else's. Bounded, the least
// recently noted file going first.
const KNOWN_PER_FILE = 3;
const KNOWN_BYTES = 32 * 1024 * 1024;
const known = new Map<string, { revision: string; content: string; bytes: number }[]>();
let knownBytes = 0;

/** Notes a text a window now holds for `filePath`: one just served or written. */
export function noteKnown(spaceRoot: string, filePath: string, content: string): void {
  const spacePath = spacePathOf(spaceRoot, filePath);
  if (spacePath === undefined || !keepsVersionsOf(spacePath)) return;
  const bytes = Buffer.byteLength(content);
  if (bytes > MAX_BYTES) return;
  const revision = revisionOf(content);
  const texts = [
    ...(known.get(filePath) ?? []).filter((text) => text.revision !== revision),
    { revision, content, bytes },
  ];
  forget(filePath);
  const kept = texts.slice(-KNOWN_PER_FILE);
  known.set(filePath, kept);
  knownBytes += kept.reduce((sum, text) => sum + text.bytes, 0);
  for (const [oldest] of known) {
    if (knownBytes <= KNOWN_BYTES || oldest === filePath) break;
    forget(oldest);
  }
}

function forget(filePath: string): void {
  for (const text of known.get(filePath) ?? []) knownBytes -= text.bytes;
  known.delete(filePath);
}

/** Told a space file's revision as a window asks after it, null when the file
 * is gone. One past every text Pragma knows for it changed outside Pragma,
 * and the last known text is kept as the version that change replaced. */
export function noticeRevision(spaceRoot: string, filePath: string, revision: string | null): void {
  const texts = known.get(filePath);
  if (!texts || texts.some((text) => text.revision === revision)) return;
  const replaced = texts[texts.length - 1];
  forget(filePath);
  try {
    const target = historyTarget(spaceRoot, filePath);
    if (target) void keepText(target, replaced.content, { source: "outside" }).catch(() => undefined);
  } catch {
    // An unreadable config keeps nothing.
  }
}

function spaceIdOf(spaceRoot: string): string | undefined {
  return findSpaceId(loadGlobalConfig(), spaceRoot);
}

/** Every file with a version, most recently kept first. A file whose every
 * version has run out is dropped from the store as it is found. */
export async function historyFiles(spaceRoot: string): Promise<HistoryFile[]> {
  const spaceId = spaceIdOf(spaceRoot);
  if (spaceId === undefined) return [];
  const store = historyStore();
  const cutoff = Date.now() - KEEP_MS;
  const files: HistoryFile[] = [];
  for (const file of await store.files(spaceId)) {
    if (file.latest >= cutoff) files.push(file);
    else
      await store.remove(
        spaceId,
        file.path,
        (await store.versions(spaceId, file.path)).map(({ id }) => id),
      );
  }
  return files;
}

/** Lets every registered space's versions past the week go, so a file
 * nobody writes or opens in History again doesn't keep them. */
export async function pruneHistory(): Promise<void> {
  const store = historyStore();
  const cutoff = Date.now() - KEEP_MS;
  for (const spaceId of Object.keys(loadGlobalConfig().spaces ?? {})) {
    try {
      for (const file of await store.files(spaceId)) {
        await withFileLock(historyLock(spaceId, file.path), async () => {
          const versions = await store.versions(spaceId, file.path);
          const expired = versions.filter((version) => version.time < cutoff).map(({ id }) => id);
          if (expired.length > 0) await store.remove(spaceId, file.path, expired);
        });
      }
    } catch (error) {
      console.error("Couldn't clear old document versions:", error);
    }
  }
}

/** A file's versions, newest first, without the ones run out. */
export async function historyVersions(spaceRoot: string, spacePath: string): Promise<HistoryVersion[]> {
  const spaceId = spaceIdOf(spaceRoot);
  if (spaceId === undefined) return [];
  const store = historyStore();
  const cutoff = Date.now() - KEEP_MS;
  const versions = await store.versions(spaceId, spacePath);
  const expired = versions.filter((version) => version.time < cutoff).map(({ id }) => id);
  if (expired.length > 0) await store.remove(spaceId, spacePath, expired);
  return versions.filter((version) => version.time >= cutoff);
}

/** A version's text, and the next version's when one was kept after it: the
 * text this version's change left. Read under the lock that keeps versions,
 * so the next one can't be replaced between the reads. */
export async function historyVersion(
  spaceRoot: string,
  spacePath: string,
  id: string,
): Promise<{ content: string; next?: string } | undefined> {
  const spaceId = spaceIdOf(spaceRoot);
  if (spaceId === undefined) return undefined;
  const store = historyStore();
  return withFileLock(historyLock(spaceId, spacePath), async () => {
    const content = await store.read(spaceId, spacePath, id);
    if (content === undefined) return undefined;
    const versions = await store.versions(spaceId, spacePath);
    const index = versions.findIndex((version) => version.id === id);
    const next = index > 0 ? await store.read(spaceId, spacePath, versions[index - 1].id) : undefined;
    return next === undefined ? { content } : { content, next };
  });
}

/** Carries the versions of an entry, a file or everything in a folder, to
 * where a move put it. Best effort, as the move's other bookkeeping is. */
export async function moveHistory(spaceRoot: string, fromPath: string, toPath: string): Promise<void> {
  const from = spacePathOf(spaceRoot, fromPath);
  const to = spacePathOf(spaceRoot, toPath);
  try {
    const spaceId = spaceIdOf(spaceRoot);
    if (spaceId !== undefined && from !== undefined && to !== undefined) await historyStore().move(spaceId, from, to);
  } catch {
    // see above
  }
}

/** Carries the versions of the space folder `fromPath` to the skill folder
 * `toPath` it became, dropping those of files a skill keeps none for. Best
 * effort, as a move's is. */
export async function carryHistoryIntoSkill(spaceRoot: string, fromPath: string, toPath: string): Promise<void> {
  const from = spacePathOf(spaceRoot, fromPath);
  const to = spacePathOf(spaceRoot, toPath);
  try {
    const spaceId = spaceIdOf(spaceRoot);
    if (spaceId === undefined || from === undefined || to === undefined) return;
    const store = historyStore();
    for (const file of await store.files(spaceId)) {
      if (file.path !== from && !file.path.startsWith(`${from}/`)) continue;
      if (keepsVersionsAt(to + file.path.slice(from.length))) continue;
      await store.remove(
        spaceId,
        file.path,
        (await store.versions(spaceId, file.path)).map(({ id }) => id),
      );
    }
    await store.move(spaceId, from, to);
  } catch {
    // see moveHistory
  }
}

export async function clearHistory(spaceRoot: string): Promise<void> {
  const spaceId = spaceIdOf(spaceRoot);
  if (spaceId !== undefined) await historyStore().clear(spaceId);
}
