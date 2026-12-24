// A space's assistant threads on this install, read and written through the
// installed thread store (threadStore.ts) by the space's id. The host keeps
// each thread, so a turn hands the model what the log says was said, never
// what a client claims was.

import { randomUUID } from "node:crypto";
import { rename, rm } from "node:fs/promises";
import { findSpaceId, loadGlobalConfig, suggestsNextPrompt } from "../config/loadConfig.ts";
import type {
  ChatImage,
  ChatImageSaveRequestBody,
  ChatMessage,
  ChatRequestBody,
  ChatResponse,
  ChatSuggestionRequestBody,
  ThreadAllowance,
  ThreadAllowRequestBody,
  ThreadEntry,
  ThreadLogResponse,
  ThreadRecordRequestBody,
  ThreadSummary,
} from "../protocol/api.ts";
import { fileStemFor } from "../protocol/entryName.ts";
import { referenceMentions } from "../protocol/referenceMentions.ts";
import { isLibraryRoot, parseRootedPath, type RootedPath } from "../protocol/rootedPath.ts";
import { rootedScopeOf, type ScopeFolders } from "../protocol/scopes.ts";
import { setupNeedOf } from "../protocol/setupNeed.ts";
import { usageOf } from "../protocol/tokenUsage.ts";
import { rasterImageMediaTypeForPath } from "../protocol/types.ts";
import { backgroundText, type ThreadOrigin } from "./chatBackground.ts";
import { type SuggestionInput, suggestNextPrompt } from "./chatSuggestion.ts";
import { contentFiles } from "./contentFiles.ts";
import { followMove, isAtOrUnder } from "./contextMemory.ts";
import { type InlinePicture, inlinePicture } from "./imageProcessor.ts";
import { readLibraries } from "./libraries.ts";
import type { WebResult } from "./readPages.ts";
import type { ChatPages } from "./readWebpage.ts";
import { formatWithinRoot, PathAccessError, resolveHeldPath, resolveRootedPath } from "./rootedFiles.ts";
import { uniqueEntryName, writeFileAtomic } from "./spaceFiles.ts";
import {
  ATTACHED_TEXT_CHARS,
  chatAddedPictures,
  chatAgent,
  chatImageNames,
  chatTextAttachmentNames,
  clipTitle,
  hasAnswer,
  modelHistory,
  recentChatMessages,
  spaceWrites,
  summarizeThread,
  type ThreadEvent,
  threadAllowances,
  threadClosedAt,
  threadEntries,
  threadPinned,
  threadSandboxId,
  threadScope,
  writtenIn,
} from "./threadLog.ts";
import { type ChatImageData, isChatImageName, readThreadInView, threadStore } from "./threadStore.ts";
import { scopesOnDisk } from "./tree.ts";
import type { AgentSnapshot } from "./workArea/agentImages.ts";
import { settleWrites } from "./workArea/directWrites.ts";
import type { EditorSandbox } from "./workArea/editorSandbox.ts";
import { readJournal } from "./workArea/sandboxJournal.ts";
import { withSandboxRecords } from "./workArea/sandboxStore.ts";
import { WorkAreaError } from "./workArea/spaceFS.ts";
import { scopeFolder } from "./workArea/threadSandbox.ts";

const spaceIdOf = (spaceRoot: string) => findSpaceId(loadGlobalConfig(), spaceRoot);

/** A served space is always registered, so a thread for an unregistered one
 * means that invariant broke, and it throws rather than keeping the thread
 * where no one would find it. */
export function registeredSpaceId(spaceRoot: string): string {
  const id = spaceIdOf(spaceRoot);
  if (id === undefined) throw new Error(`Cannot keep the thread: ${spaceRoot} is not a registered space.`);
  return id;
}

/** Thrown for a turn sent while the same thread is still answering one. */
export class ThreadBusyError extends Error {
  constructor() {
    super("This thread is still answering.");
    this.name = "ThreadBusyError";
  }
}

/** Thrown for a message the thread already has. */
export class TurnSentError extends Error {
  constructor() {
    super("This message was already sent. Open the thread again to see where it stands.");
    this.name = "TurnSentError";
  }
}

export class ChatUploadError extends Error {}

/** Why a turn the user stopped has no reply. */
export class TurnStoppedError extends Error {
  constructor() {
    super("You stopped the assistant.");
    this.name = "TurnStoppedError";
  }
}

/** A turn that failed partway through answering. `reply` is what had
 * arrived, which the thread keeps beside the reason. */
export class UnfinishedReplyError extends WorkAreaError {
  readonly reply: string;

  constructor(message: string, reply: string) {
    super("conflict", message);
    this.name = "UnfinishedReplyError";
    this.reply = reply;
  }
}

const threadKey = (spaceId: string, thread: string, sandboxId?: string) => `${spaceId}/${sandboxId ?? ""}/${thread}`;

// Two turns at once would interleave in the log, each answering a
// thread the other is changing.
const answering = new Set<string>();
// The threads the model is naming, so the page can wait for a title.
const naming = new Map<string, Promise<void>>();

// A live reply offers one prediction. Only a composer still showing the reply
// asks for it, so switching away costs no call. Never trust the browser to
// choose a provider or supply the history for a background request.
const predictions = new Map<
  string,
  {
    id: string;
    controller: AbortController;
    turn: SuggestionInput;
  }
>();

function offerPrediction(key: string, turn: SuggestionInput): string {
  const id = randomUUID();
  const controller = new AbortController();
  predictions.set(key, { id, controller, turn });
  const expiry = setTimeout(() => controller.abort(), 30_000).unref();
  controller.signal.addEventListener(
    "abort",
    () => {
      clearTimeout(expiry);
      predictions.delete(key);
    },
    { once: true },
  );
  return id;
}

export function cancelChatSuggestions(): void {
  for (const prediction of predictions.values()) prediction.controller.abort();
}

export async function chatSuggestion(
  spaceRoot: string,
  { id, suggestionId }: ChatSuggestionRequestBody,
  signal: AbortSignal,
  sandboxId?: string,
): Promise<string | undefined> {
  const pending = predictions.get(threadKey(registeredSpaceId(spaceRoot), id, sandboxId));
  if (!pending || pending.id !== suggestionId) return undefined;
  pending.id = "";
  const { turn, controller } = pending;
  try {
    if (!suggestsNextPrompt(loadGlobalConfig())) return undefined;
    const { root } = parseRootedPath(turn.scope);
    if (isLibraryRoot(root)) {
      const library = readLibraries(spaceRoot).find((each) => each.id === root.library);
      if (!library || library.assistant === "none") return undefined;
    }
    const active = AbortSignal.any([signal, controller.signal]);
    const text = await suggestNextPrompt(turn, active);
    return active.aborted ? undefined : text;
  } finally {
    controller.abort();
  }
}

export async function listThreads(spaceRoot: string, sandboxId?: string): Promise<ThreadSummary[]> {
  const id = spaceIdOf(spaceRoot);
  if (id === undefined) return [];
  const scopes = scopesNow(spaceRoot);
  const there = folderThere(spaceRoot);
  return (await threadStore().list(id, { sandboxId })).map((thread) => placed(thread, scopes, there));
}

// Only a later question or a free lease proves that a prompt with no
// terminal event was interrupted. Keep that inference out of model history.
function markInterruptions(entries: ThreadEntry[], busy: boolean) {
  let pending: Extract<ThreadEntry, { kind: "asked" }> | undefined;
  for (const entry of entries) {
    if (entry.kind === "asked") {
      if (pending) pending.interrupted = true;
      pending = entry;
    } else if (entry.kind === "answered" || entry.kind === "failed") pending = undefined;
  }
  if (pending && !busy) pending.interrupted = true;
  return !!pending && busy;
}

export async function openThread(
  spaceRoot: string,
  threadId: string,
  sandbox?: EditorSandbox,
): Promise<ThreadLogResponse | undefined> {
  const id = spaceIdOf(spaceRoot);
  if (id === undefined || (sandbox && sandbox.spaceId !== id)) return;
  const read = () => readThreadInView(id, threadId, sandbox?.sandboxId);
  let events = await read();
  if (!events) return;
  let busy = false;
  if (sandbox) {
    const last = events.findLast(({ type }) => type === "asked" || type === "answered" || type === "failed");
    const cutOff = [...spaceWrites(events).values()].some(({ state }) => state === "open");
    if (last?.type === "asked" || cutOff) {
      const current = await sandbox.inspectAgentTurn(threadId, async (held) => {
        const now = await read();
        if (held || !now) return { held, events: now };
        const settled = await settleWrites(spaceRoot, id, threadId, now);
        return { held, events: settled.length ? await read() : now };
      });
      if (!current.events) return;
      events = current.events;
      busy = current.held;
    }
  }
  const thread = summarizeThread(threadId, events);
  if (!thread) return;
  const entries = threadEntries(events);
  // Without a sandbox a turn holds no lease, so nothing tells one that was
  // cut off from one still running.
  const running = !!sandbox && markInterruptions(entries, busy);
  return {
    thread: placed(thread, scopesNow(spaceRoot), folderThere(spaceRoot)),
    entries,
    ...(running && thread.agent && { agentBusy: running }),
  };
}

// A thread whose folder no longer opens a scope, deleted or its AGENTS.md
// changed, belongs to the scope holding that folder now, in its own root.
// A library not located here shows its threads in the space's own. Worked out
// at each read and never written, so a folder back from the Trash, or a
// library located again, gets its threads back.
//
// An allowance whose folder is gone is marked so, the same way.
function placed(thread: ThreadSummary, scopesFor: ScopesByRoot, there: (folder: string) => boolean): ThreadSummary {
  const scope = homeOf(thread.scope, scopesFor);
  const allowed =
    thread.allowed &&
    marked(
      thread.allowed.map(({ folder }) => folder),
      there,
    );
  return {
    ...thread,
    ...(allowed && { allowed }),
    ...(scope !== thread.scope && { scope, formerScope: thread.scope }),
  };
}

const marked = (folders: readonly string[], there: (folder: string) => boolean): ThreadAllowance[] =>
  folders.map((folder) => (there(folder) ? { folder } : { folder, gone: true }));

// Whether a folder an allowance names is there now. One that isn't covers
// nothing: a turn would otherwise make it again by writing inside it.
function folderThere(spaceRoot: string): (folder: string) => boolean {
  return (folder) => {
    try {
      return contentFiles.statSync(resolveRootedPath(spaceRoot, folder, "read").filePath).isDirectory();
    } catch {
      return false;
    }
  };
}

function homeOf(scope: string, scopesFor: ScopesByRoot): string {
  const scopes = scopesFor(scope);
  return scopes ? rootedScopeOf(scopes, scope) : "";
}

/** The scope folders of the root holding a rooted path, undefined for a
 * library not located here. */
type ScopesByRoot = (rooted: string) => ScopeFolders | undefined;

// The scope folders as the disk has them, each folder read once a call.
function scopesNow(spaceRoot: string): ScopesByRoot {
  const located = new Map(readLibraries(spaceRoot).map((library) => [library.id, library.path]));
  const roots = new Map<string, ScopeFolders>();
  return (rooted) => {
    let root: RootedPath["root"];
    try {
      root = parseRootedPath(rooted).root;
    } catch {
      return undefined;
    }
    const dir = isLibraryRoot(root) ? located.get(root.library) : spaceRoot;
    if (dir === undefined) return undefined;
    const kept = roots.get(dir);
    if (kept) return kept;
    const onDisk = scopesOnDisk(dir);
    const known = new Map<string, boolean>();
    const scopes: ScopeFolders = {
      has(folder) {
        const opens = known.get(folder) ?? onDisk.has(folder);
        known.set(folder, opens);
        return opens;
      },
    };
    roots.set(dir, scopes);
    return scopes;
  };
}

/** A name for a thread from its first message and the reply to it, or
 * undefined when none comes. */
export type ThreadTitler = (question: string, reply: string, origin: ThreadOrigin) => Promise<string | undefined>;

/** The images a thread keeps, as a turn of it may look at them: each in a
 * type a model takes. */
export interface ChatImages {
  names: string[];
  read(name: string): Promise<InlinePicture | undefined>;
}

/** What a turn is handed: the conversation as the model reads it, the
 * thread's images and the pictures added to it, the text of each text file
 * added, the folder whose thread it is and the folders it was let change
 * besides, those still there, as its log records them rather than as the
 * turn names them, so a client can't widen what a thread may change. */
export interface ChatTurnLog {
  history: ChatMessage[];
  noteStarts: ReadonlyMap<number, number>;
  images: ChatImages;
  addedPictures: string[];
  attachmentNames: string[];
  fileText(name: string): string | undefined;
  pages: Omit<ChatPages, "distill">;
  scope: string;
  allowed: string[];
}

function checkThreadView(events: readonly ThreadEvent[], sandboxId: string | undefined, matchesAgent: boolean) {
  if (threadSandboxId(events) !== sandboxId)
    throw new WorkAreaError("conflict", "This thread belongs to another workspace view. Start a new thread here.");
  if (!matchesAgent)
    throw new WorkAreaError(
      "conflict",
      "This thread belongs to another agent or account. Use the original one or start a new thread.",
    );
}

// Reject a stale picker before touching the profile. The turn still
// checks the exact private account binding before recording a message.
export function requireChatAgent(
  events: readonly ThreadEvent[],
  sandboxId: string,
  agent: NonNullable<ThreadSummary["agent"]>,
) {
  checkThreadView(events, sandboxId, chatAgent(events) === agent);
}

export function requireThreadView(events: readonly ThreadEvent[], sandboxId?: string, agent?: string) {
  checkThreadView(events, sandboxId, events.find((event) => event.type === "created")?.agent === agent);
}

/** A turn id for a turn whose sender named none. */
export const newTurnId = () => randomUUID().replaceAll("-", "");

/** Runs one turn of a thread, starting the thread with it when there is none:
 * the message is kept before the model sees it, then the reply or why the
 * turn failed. The first reply worth the name has the model title the thread,
 * out of the turn's way. A path in the history is handed with the link
 * `linkTo` writes for it. */
export async function runChatTurn(
  spaceRoot: string,
  {
    thread,
    turn = newTurnId(),
    scope,
    message,
    mode,
    attached,
    agentModel,
    model,
    keepModel,
  }: Pick<
    ChatRequestBody,
    "thread" | "turn" | "scope" | "message" | "mode" | "attached" | "agentModel" | "model" | "keepModel"
  >,
  run: (log: ChatTurnLog) => Promise<ChatResponse>,
  {
    title,
    linkTo,
    suggestionModel,
    sandboxId,
    agent,
    uploads,
  }: {
    sandboxId?: string;
    agent?: string;
    uploads?: readonly AgentSnapshot[];
    title: ThreadTitler;
    linkTo?: (rootedPath: string) => string | undefined;
    suggestionModel?: string;
  },
): Promise<ChatResponse> {
  const spaceId = registeredSpaceId(spaceRoot);
  const key = threadKey(spaceId, thread, sandboxId);
  if (answering.has(key)) throw new ThreadBusyError();
  answering.add(key);
  try {
    const store = threadStore();
    const events = (await store.read(spaceId, thread)) ?? [];
    if (events.length) requireThreadView(events, sandboxId, agent);
    if (events.some((event) => event.type === "asked" && event.turn === turn)) throw new TurnSentError();
    predictions.get(key)?.controller.abort();
    if (!events.length && sandboxId) scope = scopeFolder(spaceRoot, scope);
    let started: ThreadEvent[] =
      events.length === 0
        ? [{ type: "created", at: Date.now(), scope, ...(sandboxId && { sandboxId }), ...(agent && { agent }) }]
        : [];
    // A turn in a thread whose folder no longer opens a scope moves it to the
    // scope it shows in, for good: its assistant may change only what its
    // scope holds, and a gone folder holds nothing.
    const kept = threadScope(events);
    // A missing sandbox scope must not widen a tool grant to its parent.
    const home = events.length === 0 || sandboxId ? kept : homeOf(kept, scopesNow(spaceRoot));
    if (home !== kept) started.push({ type: "moved", at: Date.now(), scope: home });
    // Whoever sends in a closed thread, the page or the phone, wants it back.
    if (threadClosedAt(events) !== undefined) started.push({ type: "reopened", at: Date.now() });
    if (uploads?.length) {
      try {
        // Claim the thread before writing bytes. A competing first turn can
        // otherwise leave its attachments in another account or view.
        if (!events.length) {
          await store.append(spaceId, thread, started);
          started = [];
        }
        attached = [];
        for (const { name, data, regions } of uploads) {
          const file = await store.addFile(spaceId, thread, name, data, { sandboxId });
          attached.push({ file, ...(regions && { regions }) });
        }
      } catch (cause) {
        if (cause instanceof WorkAreaError) throw cause;
        throw new ChatUploadError("Couldn't save the images with this thread. Check available storage and try again.", {
          cause,
        });
      }
    }
    const asked: ThreadEvent = {
      type: "asked",
      at: Date.now(),
      text: message,
      turn,
      mode: mode ?? "suggesting",
      ...(attached?.length && { attached }),
      ...(agent && agentModel && { agentModel }),
      ...(!agent && keepModel === true && typeof model === "string" && model && { model }),
    };
    await store.append(spaceId, thread, [...started, asked]);
    const images: ChatImages = {
      names: chatImageNames([...events, asked]),
      read: (name) => readChatPicture(spaceId, thread, name),
    };
    const readable = new Set(chatTextAttachmentNames(events));
    const added = chatTextAttachmentNames([asked]);
    const read = events.flatMap((event) => (event.type === "answered" ? (event.readPages ?? []) : []));
    const texts = new Map<string, string>();
    for (const name of new Set([...readable, ...added, ...read.map((page) => page.file)])) {
      const kept = await store.readFile(spaceId, thread, name);
      if (kept) texts.set(name, new TextDecoder().decode(kept.data));
    }
    const fileText = (name: string) => texts.get(name);
    // An attachment that fits in this message needs no tool until the next
    // turn. A longer one needs the tool immediately to reach past the cut.
    for (const name of added) {
      if ((fileText(name)?.length ?? 0) > ATTACHED_TEXT_CHARS) readable.add(name);
    }
    const inHistory = new Map<string, WebResult>();
    const pages: Omit<ChatPages, "distill"> = {
      userTexts: [...events, asked].flatMap((event) => (event.type === "asked" ? [event.text] : [])),
      read,
      inHistory,
      readFile: async (name) => {
        const kept = await store.readFile(spaceId, thread, name);
        return kept && new TextDecoder().decode(kept.data);
      },
      keepFile: (name, text) => store.addFile(spaceId, thread, name, new TextEncoder().encode(text)),
    };
    const currentScope = threadScope([...events, ...started]);
    let response: ChatResponse;
    try {
      const noteStarts = new Map<number, number>();
      const history = modelHistory(events, linkTo, fileText, noteStarts, inHistory);
      response = await run({
        history,
        noteStarts,
        images,
        addedPictures: chatAddedPictures([...events, asked]),
        attachmentNames: [...readable].filter((name) => texts.has(name)),
        fileText,
        pages,
        scope: currentScope,
        allowed: threadAllowances(events).filter(folderThere(spaceRoot)),
      });
    } catch (error) {
      const need = setupNeedOf(error);
      const failure = error instanceof Error ? error.message : "Chat request failed.";
      const said = error instanceof UnfinishedReplyError ? error.reply : "";
      const usage = usageOf(error);
      await store.append(spaceId, thread, [
        {
          type: "failed",
          at: Date.now(),
          turn,
          message: failure,
          ...(usage && { usage }),
          ...(need && { need }),
          ...(said && { reply: said }),
          ...(error instanceof TurnStoppedError && { stopped: true }),
        },
      ]);
      throw error;
    }
    const { reply, unanswered, stepLimit } = response;
    const { lookedAt, lookedAtGallery, lookedAtChatImages, usedSkills, readPages, askedToRead } = response;
    const answered: ThreadEvent = {
      type: "answered",
      at: Date.now(),
      turn,
      reply,
      ...(response.usage && { usage: response.usage }),
      ...(unanswered && { unanswered }),
      ...(stepLimit && { stepLimit }),
      ...(lookedAt && { lookedAt }),
      ...(lookedAtGallery && { lookedAtGallery }),
      ...(lookedAtChatImages && { lookedAtChatImages }),
      ...(usedSkills && { usedSkills }),
      ...(readPages && { readPages }),
      ...(askedToRead && { askedToRead }),
    };
    await store.append(spaceId, thread, [answered]);
    if (uploads?.length) response = { ...response, attached };
    const written = writtenIn((await store.read(spaceId, thread)) ?? [], turn);
    if (written.length) response = { ...response, written };
    if (!hasAnswer([answered])) return response;
    if (!hasAnswer(events)) {
      naming.set(
        key,
        nameThread(spaceId, thread, title(message, reply, { spaceId, thread, scope: currentScope })).finally(() =>
          naming.delete(key),
        ),
      );
    }
    if (suggestionModel && suggestsNextPrompt(loadGlobalConfig())) {
      const suggestionId = offerPrediction(key, {
        spaceId,
        thread,
        scope: currentScope,
        model: suggestionModel,
        messages: recentChatMessages([...events, asked, answered]),
      });
      return { ...response, suggestionId };
    }
    return response;
  } finally {
    answering.delete(key);
  }
}

/** Settles once the model has named the thread, true for having waited; at
 * once, false, when it isn't naming it. */
export async function threadNamed(spaceRoot: string, thread: string, sandboxId?: string): Promise<boolean> {
  const pending = naming.get(threadKey(registeredSpaceId(spaceRoot), thread, sandboxId));
  await pending;
  return pending !== undefined;
}

// Best effort: a thread the model can't name keeps its first line as its name.
async function nameThread(spaceId: string, thread: string, named: Promise<string | undefined>): Promise<void> {
  try {
    const title = await named;
    if (title) await threadStore().append(spaceId, thread, [{ type: "titled", at: Date.now(), title, by: "model" }]);
  } catch {
    // see above
  }
}

/** Keeps a card's words and the note the model is told, in one write.
 * False when there is no such thread. */
export async function recordInThread(
  spaceRoot: string,
  { id: thread, card, note }: ThreadRecordRequestBody,
  sandboxId?: string,
): Promise<boolean> {
  const spaceId = registeredSpaceId(spaceRoot);
  if (!(await readThreadInView(spaceId, thread, sandboxId))) return false;
  const at = Date.now();
  const events: ThreadEvent[] = [];
  if (card) {
    const { id, text, failure, rows } = card;
    events.push({ type: "card", at, card: id, text, ...(failure && { failure: true }), ...(rows && { rows }) });
  }
  if (note) events.push({ type: "noted", at, note });
  await threadStore().append(spaceId, thread, events);
  return true;
}

const STEM_WORDS = 5;
const STEM_LENGTH = 48;
const IMAGE_EXTENSION = /\.(png|jpe?g|webp|gif|avif)$/i;

/** An image a thread keeps, as a model is sent it: in a type a model takes.
 * Undefined when the thread keeps none of that name. */
export async function readChatPicture(
  spaceId: string,
  thread: string,
  name: string,
): Promise<InlinePicture | undefined> {
  const mediaType = rasterImageMediaTypeForPath(name);
  if (!mediaType || !isChatImageName(name)) return undefined;
  const kept = await threadStore().readFile(spaceId, thread, name);
  return kept && inlinePicture({ mediaType, data: kept.data });
}

/** The start of the names of the images a prompt makes: its first few words,
 * up to the first clause's end and without its references' mentions, as a
 * file name; "image" when none are left. */
export function chatImageStem(prompt: string): string {
  let words = "";
  let from = 0;
  for (const { start, end } of referenceMentions(prompt, "image")) {
    words += prompt.slice(from, start);
    from = end;
  }
  const clause = (words + prompt.slice(from)).trim().split(/[,.;:!?\n]/)[0] ?? "";
  const first = clause.split(/\s+/).filter(Boolean).slice(0, STEM_WORDS).join(" ");
  const stem = fileStemFor(first, IMAGE_EXTENSION)
    .slice(0, STEM_LENGTH)
    .replace(/[\s.-]+$/, "");
  return stem || "image";
}

/** What an image a thread keeps was made from: the card that asked for it,
 * the model it was made on, the prompt as the user gave it, and the
 * references sent with it. */
export type ChatImageMade = Pick<Extract<ThreadEvent, { type: "image" }>, "card" | "model" | "prompt" | "references">;

/** Keeps an image with a thread and records what it was made from, in that
 * order, so a log never names an image the thread doesn't keep. Undefined
 * when there is no such thread. */
export async function keepChatImage(
  spaceId: string,
  thread: string,
  made: ChatImageMade,
  image: ChatImageData,
): Promise<ChatImage | undefined> {
  const store = threadStore();
  if ((await store.read(spaceId, thread)) === undefined) return undefined;
  const name = await store.addImage(spaceId, thread, chatImageStem(made.prompt), image);
  const { card: _card, references, ...rest } = made;
  const kept: ChatImage = { name, ...rest, ...(references?.length && { references }) };
  await store.append(spaceId, thread, [{ type: "image", at: Date.now(), card: made.card, ...kept }]);
  return kept;
}

/** An image the thread keeps, or undefined when it keeps none of that name. */
export async function readChatImage(
  spaceRoot: string,
  thread: string,
  name: string,
  sandboxId?: string,
): Promise<ChatImageData | undefined> {
  const spaceId = spaceIdOf(spaceRoot);
  if (spaceId === undefined || !isChatImageName(name)) return undefined;
  return threadStore().readFile(spaceId, thread, name, { sandboxId });
}

/** Keeps a file the user added with a thread, before the turn that carries
 * it, answering with the name it took. */
export async function keepChatFile(
  spaceRoot: string,
  thread: string,
  name: string,
  data: Uint8Array,
  sandboxId?: string,
): Promise<string> {
  return threadStore().addFile(registeredSpaceId(spaceRoot), thread, name, data, { sandboxId });
}

/** A folder that isn't there to take a copy. */
export class ChatImageSaveError extends Error {
  readonly status = 404;

  constructor(message: string) {
    super(message);
    this.name = "ChatImageSaveError";
  }
}

/** Copies an image or a file the thread keeps into a folder of the space or
 * of a library, its own name stepped around a taken one as a dropped file's
 * is, and records where, answering with the copy's path. Undefined when the
 * thread keeps no such file. */
export async function saveChatImage(
  spaceRoot: string,
  { id: thread, image, folder }: ChatImageSaveRequestBody,
): Promise<string | undefined> {
  const spaceId = registeredSpaceId(spaceRoot);
  const store = threadStore();
  const kept = await store.readFile(spaceId, thread, image);
  if (!kept) return undefined;
  requireThreadView((await store.read(spaceId, thread)) ?? []);
  const parent = resolveRootedPath(spaceRoot, folder, "write");
  if (!(await contentFiles.stat(parent.filePath).catch(() => undefined))?.isDirectory()) {
    throw new ChatImageSaveError("No such folder");
  }
  // Written under a hidden name, then named, as an upload is: a name taken
  // while the bytes were written is still seen.
  const temp = contentFiles.path(parent.filePath, `.${image}.${process.pid}.${Date.now().toString(36)}.tmp`);
  try {
    await writeFileAtomic(temp, kept.data);
    const target = contentFiles.path(parent.filePath, uniqueEntryName(parent.filePath, image));
    await rename(temp, target);
    const saved = formatWithinRoot(parent, target);
    await store.append(spaceId, thread, [{ type: "saved", at: Date.now(), image, path: saved }]);
    return saved;
  } finally {
    await rm(temp, { force: true }).catch(() => undefined);
  }
}

/** False when there is no such thread. */
export async function renameThread(
  spaceRoot: string,
  thread: string,
  title: string,
  sandboxId?: string,
): Promise<boolean> {
  const spaceId = registeredSpaceId(spaceRoot);
  if (!(await readThreadInView(spaceId, thread, sandboxId))) return false;
  await threadStore().append(spaceId, thread, [{ type: "titled", at: Date.now(), title }]);
  return true;
}

/** Closes the thread or reopens it, writing only a change. False when there is
 * no such thread. */
export async function closeThread(
  spaceRoot: string,
  thread: string,
  closed: boolean,
  sandboxId?: string,
): Promise<boolean> {
  const spaceId = registeredSpaceId(spaceRoot);
  const events = await readThreadInView(spaceId, thread, sandboxId);
  if (events === undefined) return false;
  if (closed) predictions.get(threadKey(spaceId, thread, sandboxId))?.controller.abort();
  if ((threadClosedAt(events) !== undefined) !== closed) {
    await threadStore().append(spaceId, thread, [{ type: closed ? "closed" : "reopened", at: Date.now() }]);
  }
  return true;
}

/** Pins the thread or unpins it, writing only a change. False when there is no
 * such thread. */
export async function pinThread(
  spaceRoot: string,
  thread: string,
  pinned: boolean,
  sandboxId?: string,
): Promise<boolean> {
  const spaceId = registeredSpaceId(spaceRoot);
  const events = await readThreadInView(spaceId, thread, sandboxId);
  if (events === undefined) return false;
  if (threadPinned(events) !== pinned) {
    await threadStore().append(spaceId, thread, [{ type: pinned ? "pinned" : "unpinned", at: Date.now() }]);
  }
  return true;
}

export async function deleteThread(spaceRoot: string, thread: string, sandboxId?: string): Promise<void> {
  const spaceId = spaceIdOf(spaceRoot);
  if (spaceId === undefined) return;
  await withSandboxRecords(
    spaceId,
    async (records) => {
      if (spaceIdOf(spaceRoot) !== spaceId) return;
      const key = threadKey(spaceId, thread, sandboxId);
      const { tree, recovery } = readJournal(spaceId, records);
      if (sandboxId && answering.has(key)) throw new WorkAreaError("busy", "This thread is still answering.");
      if (tree.pending.has(thread)) throw new WorkAreaError("conflict", "Cannot delete a thread with pending work.");
      if (recovery().some(({ set }) => set.threadId === thread)) {
        throw new WorkAreaError("conflict", "Delete this thread's recovered edits first.");
      }
      predictions.get(key)?.controller.abort();
      await threadStore().remove(spaceId, thread, { sandboxId });
    },
    { thread },
  );
}

/** Lets a thread change a folder besides its own, in the space or a library
 * the assistant may change, or takes that back. Answers its allowances after,
 * undefined when there is no such thread. */
export async function allowInThread(
  spaceRoot: string,
  { id: thread, folder, allow }: ThreadAllowRequestBody,
  sandboxId?: string,
): Promise<ThreadAllowance[] | undefined> {
  const spaceId = registeredSpaceId(spaceRoot);
  const events = await readThreadInView(spaceId, thread, sandboxId);
  if (events === undefined) return undefined;
  const there = folderThere(spaceRoot);
  // Kept as the disk spells it, so a take-back and a move find it again.
  let named = folder;
  if (allow) {
    const resolved = resolveHeldPath(spaceRoot, folder, "write");
    const { root } = resolved.rooted;
    // A library's Assistant setting caps every thread, so a folder in one the
    // assistant may only read, or may not see, is never allowed.
    if (
      isLibraryRoot(root) &&
      readLibraries(spaceRoot).find((each) => each.id === root.library)?.assistant !== "read-write"
    ) {
      throw new PathAccessError(403, "This library's Assistant setting, in its Properties, isn't Read & write.");
    }
    named = formatWithinRoot(resolved, resolved.filePath);
    if (!there(named)) throw new PathAccessError(404, "No such folder");
  }
  const event: ThreadEvent = { type: allow ? "allowed" : "disallowed", at: Date.now(), folder: named };
  const append = () => threadStore().append(spaceId, thread, [event]);
  if (sandboxId) {
    await withSandboxRecords(spaceId, async () => {
      if (!(await readThreadInView(spaceId, thread, sandboxId))) throw new WorkAreaError("closed", "Thread removed");
      await append();
    });
  } else await append();
  return marked(threadAllowances([...events, event]), there);
}

/** Carries a folder's threads, and those of every folder in it, to where a
 * move put it, by rooted path, and each thread's allowances there with them.
 * Best effort, as the move's other bookkeeping is. */
export async function moveThreads(spaceRoot: string, from: string, to: string): Promise<void> {
  try {
    const spaceId = spaceIdOf(spaceRoot);
    if (spaceId === undefined) return;
    const store = threadStore();
    for (const thread of await store.list(spaceId)) {
      const at = Date.now();
      const events: ThreadEvent[] = [];
      if (isAtOrUnder(thread.scope, from))
        events.push({ type: "moved", at, scope: followMove(thread.scope, from, to) });
      for (const { folder } of thread.allowed ?? []) {
        if (!isAtOrUnder(folder, from)) continue;
        events.push({ type: "disallowed", at, folder }, { type: "allowed", at, folder: followMove(folder, from, to) });
      }
      if (events.length > 0) await store.append(spaceId, thread.id, events);
    }
  } catch {
    // see above
  }
}

const TITLE_SYSTEM =
  "Name the conversation below in a few words, at most six, as its title. Reply with the title alone, with no quotes and no period at the end.";
const TITLE_QUOTE = 2000;

const quoted = (text: string) => (text.length > TITLE_QUOTE ? `${text.slice(0, TITLE_QUOTE)}…` : text);

/** The title a model reply names, on one line, without the quotes or the
 * closing period a model adds anyway. */
export function cleanTitle(text: string): string | undefined {
  const line = text
    .split("\n")
    .map((each) => each.trim())
    .find(Boolean);
  const bare = line?.replace(/^[\s"'“”‘’*#]+|[\s"'“”‘’*.]+$/g, "");
  return bare ? clipTitle(bare) : undefined;
}

/** Titles a thread on the model the turn ran on, at its lowest effort: a name
 * isn't worth a long think. */
export function titleWith(modelRef: string | undefined): ThreadTitler {
  return async (question, reply, origin) => {
    if (!modelRef) return undefined;
    const text = await backgroundText(origin, modelRef, {
      task: "Thread title",
      system: TITLE_SYSTEM,
      content: `The user asked:\n${quoted(question)}\n\nThe assistant answered:\n${quoted(reply)}`,
      timeoutMs: 30_000,
    });
    return text === undefined ? undefined : cleanTitle(text);
  };
}
