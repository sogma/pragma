// A space's Copilot chats on this install, read and written through the
// installed chat store (chatStore.ts) by the space's id. The host keeps each
// conversation, so a turn hands the model what the log says was said, never
// what a client claims was.
import { findSpaceId, loadGlobalConfig } from "../config/loadConfig.ts";
import type {
  ChatLogResponse,
  ChatMessage,
  ChatRecordRequestBody,
  ChatRequestBody,
  ChatResponse,
  ChatSummary,
} from "../protocol/api.ts";
import { openModel, resolveModel } from "../protocol/modelProvider.ts";
import { hasPathScheme } from "../protocol/rootedPath.ts";
import { setupNeedOf } from "../protocol/setupNeed.ts";
import { type ChatEvent, chatEntries, clipTitle, hasAnswer, modelHistory, summarizeChat } from "./chatLog.ts";
import { chatStore } from "./chatStore.ts";
import { followMove, isAtOrUnder } from "./contextMemory.ts";

const spaceIdOf = (spaceRoot: string) => findSpaceId(loadGlobalConfig(), spaceRoot);

/** A served space is always registered, so a chat for an unregistered one
 * means that invariant broke, and it throws rather than keeping the chat
 * where no one would find it. */
function registered(spaceRoot: string): string {
  const id = spaceIdOf(spaceRoot);
  if (id === undefined) throw new Error(`Cannot keep the chat: ${spaceRoot} is not a registered space.`);
  return id;
}

/** Thrown for a turn sent while the same chat is still answering one. */
export class ChatBusyError extends Error {
  constructor() {
    super("This chat is still answering.");
    this.name = "ChatBusyError";
  }
}

// Two turns at once would interleave in the log, each answering a
// conversation the other is changing.
const answering = new Set<string>();

export async function listChats(spaceRoot: string): Promise<ChatSummary[]> {
  const id = spaceIdOf(spaceRoot);
  return id === undefined ? [] : chatStore().list(id);
}

export async function openChat(spaceRoot: string, chatId: string): Promise<ChatLogResponse | undefined> {
  const id = spaceIdOf(spaceRoot);
  const events = id === undefined ? undefined : await chatStore().read(id, chatId);
  const chat = events && summarizeChat(chatId, events);
  return chat && { chat, entries: chatEntries(events) };
}

/** A name for a chat from its first message and the reply to it, or
 * undefined when none comes. */
export type ChatTitler = (question: string, reply: string) => Promise<string | undefined>;

/** Runs one turn of a chat, starting the chat with it when there is none:
 * the message is kept before the model sees it, then the reply or why the
 * turn failed. The first reply worth the name has the model title the chat,
 * out of the turn's way. */
export async function runChatTurn(
  spaceRoot: string,
  { chat, scope, message }: Pick<ChatRequestBody, "chat" | "scope" | "message">,
  run: (history: ChatMessage[]) => Promise<ChatResponse>,
  title: ChatTitler,
): Promise<ChatResponse> {
  const spaceId = registered(spaceRoot);
  const key = `${spaceId}/${chat}`;
  if (answering.has(key)) throw new ChatBusyError();
  answering.add(key);
  try {
    const store = chatStore();
    const events = (await store.read(spaceId, chat)) ?? [];
    const started: ChatEvent[] = events.length === 0 ? [{ type: "created", at: Date.now(), scope }] : [];
    await store.append(spaceId, chat, [...started, { type: "asked", at: Date.now(), text: message }]);
    let response: ChatResponse;
    try {
      response = await run(modelHistory(events));
    } catch (error) {
      const need = setupNeedOf(error);
      const failure = error instanceof Error ? error.message : "Chat request failed.";
      await store.append(spaceId, chat, [{ type: "failed", at: Date.now(), message: failure, ...(need && { need }) }]);
      throw error;
    }
    const { reply, unanswered, lookedAt, lookedAtGallery } = response;
    const answered: ChatEvent = {
      type: "answered",
      at: Date.now(),
      reply,
      ...(unanswered && { unanswered }),
      ...(lookedAt && { lookedAt }),
      ...(lookedAtGallery && { lookedAtGallery }),
    };
    await store.append(spaceId, chat, [answered]);
    if (!hasAnswer(events) && hasAnswer([answered])) void nameChat(spaceId, chat, title(message, reply));
    return response;
  } finally {
    answering.delete(key);
  }
}

// Best effort: a chat the model can't name keeps its first line as its name.
async function nameChat(spaceId: string, chat: string, named: Promise<string | undefined>): Promise<void> {
  try {
    const title = await named;
    if (title) await chatStore().append(spaceId, chat, [{ type: "titled", at: Date.now(), title, by: "model" }]);
  } catch {
    // see above
  }
}

/** Keeps a card's words and the note the model is told, in one write.
 * False when there is no such chat. */
export async function recordInChat(
  spaceRoot: string,
  { id: chat, card, note }: ChatRecordRequestBody,
): Promise<boolean> {
  const spaceId = registered(spaceRoot);
  const store = chatStore();
  if ((await store.read(spaceId, chat)) === undefined) return false;
  const at = Date.now();
  const events: ChatEvent[] = [];
  if (card) events.push({ type: "card", at, card: card.id, text: card.text, ...(card.failure && { failure: true }) });
  if (note) events.push({ type: "noted", at, note });
  await store.append(spaceId, chat, events);
  return true;
}

/** False when there is no such chat. */
export async function renameChat(spaceRoot: string, chat: string, title: string): Promise<boolean> {
  const spaceId = registered(spaceRoot);
  const store = chatStore();
  if ((await store.read(spaceId, chat)) === undefined) return false;
  await store.append(spaceId, chat, [{ type: "titled", at: Date.now(), title }]);
  return true;
}

export async function deleteChat(spaceRoot: string, chat: string): Promise<void> {
  const spaceId = spaceIdOf(spaceRoot);
  if (spaceId !== undefined) await chatStore().remove(spaceId, chat);
}

/** Carries a folder's chats, and those of every folder in it, to where a
 * move put it, by space path. Best effort, as the move's other bookkeeping
 * is. */
export async function moveChats(spaceRoot: string, from: string, to: string): Promise<void> {
  if (hasPathScheme(from) || hasPathScheme(to)) return;
  try {
    const spaceId = spaceIdOf(spaceRoot);
    if (spaceId === undefined) return;
    const store = chatStore();
    for (const chat of await store.list(spaceId)) {
      if (!isAtOrUnder(chat.scope, from)) continue;
      await store.append(spaceId, chat.id, [
        { type: "moved", at: Date.now(), scope: followMove(chat.scope, from, to) },
      ]);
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

/** Titles a chat on the model the turn ran on, at its lowest effort: a name
 * isn't worth a long think. */
export function titleWith(modelRef: string | undefined): ChatTitler {
  return async (question, reply) => {
    if (!modelRef) return undefined;
    const model = await openModel(resolveModel(modelRef));
    const { text } = await model.provider.complete({
      model: model.wireModel,
      system: TITLE_SYSTEM,
      content: `The writer asked:\n${quoted(question)}\n\nThe copilot answered:\n${quoted(reply)}`,
      maxTokens: 256,
      effort: model.effortLevels[0],
      signal: AbortSignal.timeout(30_000),
    });
    return cleanTitle(text);
  };
}
