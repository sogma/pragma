import { randomUUID } from "node:crypto";
import type { PutFileResponse, WrittenChange } from "../../protocol/api.ts";
import { basenameOf, dirnameOf, isWithinAddress } from "../../protocol/rootedPath.ts";
import { contentFiles } from "../contentFiles.ts";
import { type HistoryChange, historyVersion, keepVersion, noteKnown } from "../history.ts";
import { carryingGrants, savedPage } from "../saveDocument.ts";
import { addPendingEntry, forgetPendingPaths } from "../sites.ts";
import { currentRevision, moveEntryToTrash, revisionOf } from "../spaceFiles.ts";
import {
  type DirectWrite,
  isFolderWrite,
  type SpaceWrite,
  spaceWrites,
  type ThreadEvent,
  writtenIn,
} from "../threadLog.ts";
import { threadStore } from "../threadStore.ts";
import type { EditorSandbox } from "./editorSandbox.ts";
import { applyStep } from "./keptTree.ts";
import type { PaneWrites } from "./paneWrites.ts";
import type { SandboxBackend } from "./sandboxBackend.ts";
import type { PendingSet, WorkThread } from "./spaceFS.ts";
import { check } from "./spaceSnapshot.ts";
import { boundThread, openThreadSandbox } from "./threadSandbox.ts";

interface Space {
  readonly root: string;
  readonly spaceId: string;
  readonly thread: string;
}

/** One checked document for the space. `expected` is the revision the agent
 * read, absent for a new file, and `content` is absent for a new folder. */
export interface SpaceDocument {
  readonly set: PendingSet;
  readonly path: string;
  readonly expected?: string;
  readonly content?: string;
}

export type WriteDocument = (document: SpaceDocument, authorize: () => undefined) => Promise<{ undo: boolean }>;

// The innermost goes first. What someone else has put in one keeps it there.
function removeEmpty(root: string, folders: readonly string[]) {
  for (const path of folders.toReversed()) {
    try {
      removeFolder(root, path);
    } catch {
      // Not empty, or gone already.
    }
  }
}

const removeFolder = (root: string, path: string) =>
  applyStep(root, { path, before: "directory", after: null }, () => Buffer.alloc(0));

function makeFolders(root: string, folders: readonly string[]) {
  for (const path of folders) applyStep(root, { path, before: null, after: "directory" }, () => Buffer.alloc(0));
}

const isFolder = (root: string, path: string) =>
  !!contentFiles.statSync(contentFiles.path(root, path), { throwIfNoEntry: false })?.isDirectory();

// The folders to make before `path` can be, outermost first.
function missingAbove(root: string, path: string): string[] {
  const missing: string[] = [];
  for (let at = dirnameOf(path); at && !isFolder(root, at); at = dirnameOf(at)) missing.unshift(at);
  return missing;
}

// How a write ended, by what its file holds now: undefined for a file that
// holds neither of its two texts. A folder is there or it isn't.
async function endOf(root: string, write: DirectWrite): Promise<"wrote" | "unwritten" | undefined> {
  const { path, before, after, undoes } = write;
  if (isFolderWrite(write)) return isFolder(root, path) === !undoes ? "wrote" : "unwritten";
  const now = await currentRevision(contentFiles.path(root, path));
  return now === after ? "wrote" : now === before ? "unwritten" : undefined;
}

async function ending(root: string, write: DirectWrite) {
  const type = await endOf(root, write);
  // Folders made for a file that never came.
  if (type === "unwritten" && !write.undoes) removeEmpty(root, write.folders ?? []);
  return type && ({ type, at: Date.now(), operation: write.operation } as const);
}

// The line goes in before the file is touched: after a crash it says which
// two texts the file can hold. Call it with the space's lock held.
//
// A failure can follow the write itself, in what comes after it. The file
// says which, and a change that was made is never reported as one that wasn't.
async function recorded({ root, spaceId, thread }: Space, write: DirectWrite, change: () => Promise<void>) {
  const append = (event: ThreadEvent) => threadStore().append(spaceId, thread, [event]);
  await append({ type: "writing", at: Date.now(), ...write });
  // A lost line is made up for from the file when the thread is next opened.
  const finish = (end: ThreadEvent) => append(end).catch(() => undefined);
  try {
    await change();
  } catch (error) {
    const end = await ending(root, write);
    if (end) await finish(end);
    if (end?.type !== "wrote") throw error;
    return;
  }
  await finish({ type: "wrote", at: Date.now(), operation: write.operation });
}

// A page of a site takes its dates here, so the thread's line names the text
// the file ends with. An Undo puts back a text with dates of its own.
//
// The queue goes first. Left out by a crash, a changed page would never be
// offered for publishing. One queued with no change is only sent again as it is.
async function writeText(
  space: Space,
  write: Omit<DirectWrite, "after" | "history">,
  text: string,
  change: HistoryChange,
): Promise<{ undo: boolean; saved: PutFileResponse }> {
  const { root } = space;
  const { path, before } = write;
  const page = write.undoes ? undefined : savedPage(root, path, text);
  const content = page?.content ?? text;
  const file = contentFiles.path(root, path);
  const after = revisionOf(content);
  const folders = before ? [] : missingAbove(root, path);
  const history = before ? await keepVersion(root, file, content, change) : undefined;
  await recorded(space, { ...write, after, ...(history && { history }), ...(folders.length && { folders }) }, () =>
    carryingGrants(root, file, async () => {
      makeFolders(root, folders);
      if (page) await addPendingEntry(root, page.site, page.entry);
      noteKnown(root, file, content);
      applyStep(root, { path, before: before ?? null, after }, () => Buffer.from(content));
    }),
  );
  return { undo: !before || history !== undefined, saved: { revision: after, dates: page?.dates } };
}

async function writeFolder(space: Space, write: Pick<DirectWrite, "operation" | "turn" | "path">) {
  const folders = [...missingAbove(space.root, write.path), write.path];
  await recorded(space, { ...write, folders }, async () => makeFolders(space.root, folders));
  return { undo: true };
}

export interface DocumentWriterDeps {
  root: string;
  panes: Pick<PaneWrites, "hand">;
  backend: Pick<SandboxBackend, "kept" | "writeKept">;
  thread: WorkThread;
  turn: string;
  signal: AbortSignal;
  /** The window the turn was sent from, which makes a change to a file it has
   * open itself. */
  page?: string;
  /** The "<providerId>/<model>" ref the turn runs on, for History. */
  model?: string;
}

/** Writes an agent's documents to the space for one turn, each under an
 * operation of its own in the thread's log. */
export function documentWriter(deps: DocumentWriterDeps): WriteDocument {
  const { root, panes, backend, turn, signal, page, model } = deps;
  const space = { root, spaceId: deps.thread.spaceId, thread: deps.thread.threadId };
  const change: HistoryChange = { source: "assistant", ...(model && { sourceRef: model }) };
  return async ({ set, path, expected, content }, authorize) => {
    const operation = randomUUID();
    const write = <T>(made: (before: string | undefined) => Promise<T>) =>
      backend.writeKept({ set, path, expected }, authorize, made);
    if (content === undefined) return write(() => writeFolder(space, { operation, turn, path }));
    const save = (text: string) => write((before) => writeText(space, { operation, turn, path, before }, text, change));
    // A new file is open nowhere.
    const file = expected === undefined ? undefined : backend.kept().stat(path, "literal");
    if (!page || !file) return save(content);
    // Asked of the disk: a window that stands elsewhere is then the one that
    // fell behind.
    const now = await currentRevision(contentFiles.path(root, path));
    check(file.revision === expected && file.hash && now === file.hash, "conflict", "The file changed");
    const before = backend.kept().readText(path);
    const handed = { operation, path, revision: file.hash, before, content };
    const allowed = { check: () => write(async () => {}), save };
    return (await panes.hand(page, handed, allowed, signal)) ?? save(content);
  };
}

/** Settles the writes a crash cut off, by what each file holds now. One that
 * has changed again since stays open. Call it while no turn is running. */
export async function settleWrites(root: string, spaceId: string, thread: string, events: readonly ThreadEvent[]) {
  const settled: ThreadEvent[] = [];
  for (const write of spaceWrites(events).values()) {
    const end = write.state === "open" && (await ending(root, write));
    if (end) settled.push(end);
  }
  if (settled.length) await threadStore().append(spaceId, thread, settled);
  return settled;
}

// The folders the thread made for its files, down to the one `path` is in. The
// file that brought a folder need not be the last one taken out of it.
function foldersFor(events: readonly ThreadEvent[], path: string): string[] {
  const made = [...spaceWrites(events).values()].flatMap((write) =>
    isFolderWrite(write) ? [] : (write.folders ?? []),
  );
  return [...new Set(made)].filter((folder) => isWithinAddress(folder, path)).sort((a, b) => a.length - b.length);
}

const hasChanged = (path: string) => `“${basenameOf(path)}” has changed since, so this can't be undone.`;

async function undoing(
  root: string,
  host: EditorSandbox,
  thread: string,
  { operation, turn, path, after, before, history, folders }: SpaceWrite,
  made: readonly string[],
): Promise<void> {
  const { spaceId } = host;
  const space = { root, spaceId, thread };
  const { backend, thread: bound } = await openThreadSandbox(root, host, thread);
  const set = backend.begin(bound);
  const expected = backend.kept().stat(path, "literal");
  const undo = { operation: randomUUID(), turn, path, before: after, undoes: operation };
  if (isFolderWrite({ before, after })) {
    check(expected?.kind === "directory", "conflict", hasChanged(path));
    check(!backend.kept().list(path).length, "conflict", `“${basenameOf(path)}” isn't empty, so this can't be undone.`);
    return backend.writeKept(
      { set, path, expected: expected.revision },
      () => undefined,
      async () => {
        await recorded(space, { ...undo, folders: [path] }, async () => removeFolder(root, path));
        removeEmpty(root, folders?.slice(0, -1) ?? []);
      },
    );
  }
  check(after && expected?.hash === after, "conflict", hasChanged(path));
  await backend.writeKept(
    { set, path, expected: expected.revision },
    () => undefined,
    async () => {
      if (!before) {
        await recorded(space, undo, () => moveEntryToTrash(root, contentFiles.path(root, path)));
        await forgetPendingPaths(root, path).catch(() => undefined);
        return removeEmpty(root, made);
      }
      const kept = history && (await historyVersion(root, path, history));
      check(
        kept && revisionOf(kept.content) === before,
        "unavailable",
        `History no longer keeps the earlier version of “${basenameOf(path)}”.`,
      );
      await writeText(space, undo, kept.content, { source: "edit" });
    },
  );
}

/** Takes back one change a turn made in the space, and answers where that
 * turn's changes stand. Undoing twice is undoing once. */
export async function undoWrite(
  root: string,
  host: EditorSandbox,
  thread: string,
  operation: string,
): Promise<WrittenChange[]> {
  const read = () => boundThread(host, thread);
  async function undo() {
    let events = await read();
    if ((await settleWrites(root, host.spaceId, thread, events)).length) events = await read();
    const write = spaceWrites(events).get(operation);
    check(write && !write.undoes, "unavailable", "No such change in this thread");
    if (!write.undone) {
      check(write.state === "made", "conflict", hasChanged(write.path));
      await undoing(root, host, thread, write, foldersFor(events, write.path));
      events = await read();
    }
    return writtenIn(events, write.turn);
  }
  return host.withAgentTurn(thread, undo, read);
}
