import type { ChatMessage } from "../protocol/api.ts";
import { characterBoundary, type TextPassage, textPassage } from "./chatAttachments.ts";
import type { WebResult } from "./readPages.ts";

const RECENT_REPLIES = 4;
const PREVIEW_START = 160;
const PREVIEW_END = 80;
const MIN_PREVIEW_CHARS = 512;
const MIN_SAVING = 2_000;

function previewOf(text: string, read: string) {
  const start = text.slice(0, characterBoundary(text, PREVIEW_START));
  const tail = text.slice(characterBoundary(text, text.length - PREVIEW_END));
  return `${start}… [${read}, ${text.length} characters] …${tail}`;
}

// Keep user instructions and the notes appended to each reply verbatim.
// Number from the start so a reference stays valid as the thread grows.
export function compactHistory(
  history: readonly ChatMessage[],
  noteStarts?: ReadonlyMap<number, number>,
  pages?: ReadonlyMap<string, WebResult>,
) {
  const messages = history.slice();
  const replies = new Map<number, string>();
  const older = history.filter((entry) => entry.role === "assistant").length - RECENT_REPLIES;
  const pending: { index: number; reply: number; text: string; preview: string }[] = [];
  let lastPreview: number | undefined;
  let saved = 0;
  let reply = 0;
  let lastOldReply = -1;
  for (const [index, entry] of history.entries()) {
    if (entry.role !== "assistant") continue;
    reply++;
    if (reply > older) break;
    lastOldReply = index;
    const end = noteStarts?.get(index) ?? entry.content.length;
    if (end < MIN_PREVIEW_CHARS) continue;
    const text = entry.content.slice(0, end);
    const preview = previewOf(text, `read_chat_reply ${reply}`);
    pending.push({ index, reply, text, preview });
    saved += end - preview.length;

    // Shorten a batch only when the savings should cover the tool schema.
    // Grouping from the start keeps prior previews stable as replies arrive.
    if (saved < MIN_SAVING) continue;
    lastPreview = index;
    for (const each of pending) {
      replies.set(each.reply, each.text);
      const notes = history[each.index].content.slice(each.text.length);
      messages[each.index] = { role: "assistant", content: each.preview + notes };
    }
    pending.length = 0;
    saved = 0;
  }

  const fullPages = new Map(pages);
  const webResults = new Map<number, string>();
  const candidates: { key: string; page: WebResult; preview: string }[] = [];
  let webSaving = 0;
  for (const [key, page] of fullPages) {
    const { index, start, text, number } = page;
    const message = history[index];
    if (message?.role !== "user" || !message.content.startsWith(text, start)) {
      fullPages.delete(key);
      continue;
    }
    if (index >= lastOldReply || text.length < MIN_PREVIEW_CHARS) continue;
    const preview = previewOf(text, `read_web_result ${number}`);
    candidates.push({ key, page, preview });
    webSaving += text.length - preview.length;
  }
  if (webSaving >= MIN_SAVING) {
    // Replace right to left so earlier offsets in the same message stay
    // valid. A live read may refer only to results still shown in full.
    for (const { key, page, preview } of candidates.reverse()) {
      const { index, start, text, number } = page;
      const { content } = messages[index];
      messages[index] = {
        role: "user",
        content: content.slice(0, start) + preview + content.slice(start + text.length),
      };
      webResults.set(number, text);
      fullPages.delete(key);
      // The next reply batch can still change the prefix from here on.
      if (index < (pending[0]?.index ?? Infinity) && index > (lastPreview ?? -1)) lastPreview = index;
    }
  }
  return { messages, replies, lastPreview, webResults, fullPages };
}

export function replyPassage(
  replies: ReadonlyMap<number, string>,
  { reply, ...passage }: TextPassage & { reply?: number },
) {
  if (reply !== undefined) {
    const text = replies.get(reply);
    if (text === undefined) throw new Error("Use the number marked on a preview in this thread.");
    return { reply, ...textPassage(text, passage) };
  }
  if (!passage.query) throw new Error("Give a preview number or an exact query.");
  for (const [number, text] of replies) {
    if (text.includes(passage.query, passage.offset)) return { reply: number, ...textPassage(text, passage) };
  }
  throw new Error("No exact match in the previewed replies.");
}
