// Earlier versions of the space's files: the text a write replaced, kept as
// host state beside config.json, never inside the space, so no copy or sync
// of the space carries them. Every writer of an existing document goes
// through the one write below, which keeps that text first.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { findSpaceId, keepsHistory, loadGlobalConfig } from "../config/loadConfig.ts";
import { AGENTS_FOLDER, formatSkillAddress, SKILLS_FOLDER } from "../protocol/agentsAddress.ts";
import type { HistoryFile, HistorySource, HistoryVersion } from "../protocol/api.ts";
import { isHiddenPath } from "../protocol/relativeReference.ts";
import {
  isAppletFile,
  isClassFile,
  isFlowFile,
  isFountainFile,
  isMarkdownFile,
  isTableFile,
} from "../protocol/types.ts";
import { type HistoryStore, historyStore, skillHistoryStore } from "./historyStore.ts";
import { revisionOf, withFileLock, writeFileAtomic } from "./spaceFiles.ts";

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

/** Writes `content` over a space document, keeping the text it replaces
 * first. A writer that goes around this leaves nothing to take back. */
export async function writeDocument(
  spaceRoot: string,
  filePath: string,
  content: string,
  change: HistoryChange,
): Promise<void> {
  await keepVersion(spaceRoot, filePath, content, change);
  noteKnown(spaceRoot, filePath, content);
  await writeFileAtomic(filePath, content);
}

/** Keeps what `filePath` holds now, before `change` writes `next` over it.
 * Best effort: a version that can't be kept never stops the write it precedes. */
async function keepVersion(spaceRoot: string, filePath: string, next: string, change: HistoryChange): Promise<void> {
  try {
    const target = historyTarget(spaceRoot, filePath);
    if (!target) return;
    const content = await readFile(filePath, "utf8").catch(() => undefined);
    // A write that changes nothing keeps nothing: its version would stand
    // where the next writer's belongs, and hand that writer's change its label.
    if (content !== undefined && content !== next) await keepText(target, content, change);
  } catch {
    // see above
  }
}

// `spacePath` is the file's key in `store`: a skill file's is its address.
interface Target {
  store: HistoryStore;
  spaceId: string;
  spacePath: string;
}

const SKILLS_PREFIX = `${AGENTS_FOLDER}/${SKILLS_FOLDER}/`;

// Nothing is kept with history off, for a space with no id, or for a file
// outside the space, under a dot folder, or of a kind Pragma doesn't write.
// A skill's Markdown files are the one exception, kept in their own store.
function historyTarget(spaceRoot: string, filePath: string): Target | undefined {
  const spacePath = spacePathOf(spaceRoot, filePath);
  if (spacePath === undefined || !keepsVersionsOf(spacePath)) return undefined;
  const inSkill = spacePath.startsWith(SKILLS_PREFIX) ? spacePath.slice(SKILLS_PREFIX.length) : undefined;
  if (inSkill === undefined ? isHiddenPath(spacePath) : !isMarkdownFile(inSkill) || isHiddenPath(inSkill)) {
    return undefined;
  }
  const config = loadGlobalConfig();
  const spaceId = keepsHistory(config) ? findSpaceId(config, spaceRoot) : undefined;
  if (spaceId === undefined) return undefined;
  if (inSkill === undefined) return { store: historyStore(), spaceId, spacePath };
  const [skill, ...rest] = inSkill.split("/");
  return { store: skillHistoryStore(), spaceId, spacePath: formatSkillAddress(skill, rest.join("/")) };
}

function spacePathOf(spaceRoot: string, filePath: string): string | undefined {
  const relative = path.relative(spaceRoot, filePath);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return undefined;
  }
  return relative.split(path.sep).join("/");
}

function keepsVersionsOf(spacePath: string): boolean {
  return [isMarkdownFile, isFountainFile, isTableFile, isClassFile, isFlowFile, isAppletFile].some((is) =>
    is(spacePath),
  );
}

// A key no file has, so a writer already holding the file's own lock can
// keep a version without waiting on itself.
function historyLock(spaceId: string, spacePath: string, store: HistoryStore = historyStore()): string {
  return `${store === historyStore() ? "history" : "skills"}\0${spaceId}\0${spacePath}`;
}

// Your own saves keep one version per five minutes of them, unless another
// writer came between, whose text is then what your next save replaces.
//
// A version starts its writer's change, which runs to the next version. A
// text the same as the newest version's is never kept twice by one writer;
// from another, it takes the newest's place, whose change came to nothing.
async function keepText({ store, spaceId, spacePath }: Target, content: string, change: HistoryChange): Promise<void> {
  if (Buffer.byteLength(content) > MAX_BYTES) return;
  await withFileLock(historyLock(spaceId, spacePath, store), async () => {
    const versions = await store.versions(spaceId, spacePath);
    const latest = versions[0];
    const now = Date.now();
    if (change.source === "edit" && latest?.source === "edit" && now - latest.time < EDIT_INTERVAL_MS) return;
    const repeated = latest !== undefined && (await store.read(spaceId, spacePath, latest.id)) === content;
    if (repeated && latest.source === change.source && latest.sourceRef === change.sourceRef) return;
    const version: HistoryVersion = { id: randomUUID(), time: now, source: change.source };
    if (change.sourceRef !== undefined) version.sourceRef = change.sourceRef;
    await store.add(spaceId, spacePath, version, content);
    const dropped = versions.filter(
      (old, index) => (repeated && index === 0) || index >= KEEP_PER_FILE - 1 || now - old.time > KEEP_MS,
    );
    if (dropped.length > 0)
      await store.remove(
        spaceId,
        spacePath,
        dropped.map((old) => old.id),
      );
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

/** Carries the versions of a skill's files to where a rename put the
 * skill, both named by `agents:` address. Best effort, as a move's is. */
export async function moveSkillHistory(spaceRoot: string, from: string, to: string): Promise<void> {
  try {
    const spaceId = spaceIdOf(spaceRoot);
    if (spaceId !== undefined) await skillHistoryStore().move(spaceId, from, to);
  } catch {
    // see moveHistory
  }
}

/** Carries the versions of everything in the space folder `fromPath` into
 * the skills' store, under the skill `address` it became, the space's copies
 * dropped. Best effort, as a move's is. */
export async function carryHistoryIntoSkill(spaceRoot: string, fromPath: string, address: string): Promise<void> {
  const from = spacePathOf(spaceRoot, fromPath);
  try {
    const spaceId = spaceIdOf(spaceRoot);
    if (spaceId === undefined || from === undefined) return;
    const [space, skills] = [historyStore(), skillHistoryStore()];
    for (const file of await space.files(spaceId)) {
      if (file.path !== from && !file.path.startsWith(`${from}/`)) continue;
      const to = address + file.path.slice(from.length);
      const versions = await space.versions(spaceId, file.path);
      // Oldest first: each one added goes before those already kept.
      for (const version of [...versions].reverse()) {
        const content = await space.read(spaceId, file.path, version.id);
        if (content !== undefined) await skills.add(spaceId, to, version, content);
      }
      await space.remove(
        spaceId,
        file.path,
        versions.map(({ id }) => id),
      );
    }
  } catch {
    // see moveHistory
  }
}

export async function clearHistory(spaceRoot: string): Promise<void> {
  const spaceId = spaceIdOf(spaceRoot);
  if (spaceId !== undefined) await Promise.all([historyStore().clear(spaceId), skillHistoryStore().clear(spaceId)]);
}
