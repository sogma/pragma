import type { ChatMessage } from "../protocol/api.ts";
import { characterBoundary, type TextPassage, textPassage } from "./chatAttachments.ts";

const RECENT_REPLIES = 4;
const PREVIEW_START = 160;
const PREVIEW_END = 80;
const MIN_REPLY = 512;
const MIN_SAVING = 2_000;

// Keep user instructions and the notes appended to each reply verbatim.
// Number from the start so a reference stays valid as the thread grows.
export function compactHistory(history: readonly ChatMessage[], noteStarts?: ReadonlyMap<number, number>) {
  const messages = history.slice();
  const replies = new Map<number, string>();
  const older = history.filter((entry) => entry.role === "assistant").length - RECENT_REPLIES;
  const pending: { index: number; reply: number; text: string; preview: string }[] = [];
  let lastPreview: number | undefined;
  let saved = 0;
  let reply = 0;
  for (const [index, entry] of history.entries()) {
    if (entry.role !== "assistant") continue;
    reply++;
    if (reply > older) break;
    const end = noteStarts?.get(index) ?? entry.content.length;
    if (end < MIN_REPLY) continue;
    const text = entry.content.slice(0, end);
    const start = text.slice(0, characterBoundary(text, PREVIEW_START));
    const tail = text.slice(characterBoundary(text, end - PREVIEW_END));
    const preview = `${start}… [read_chat_reply ${reply}, ${end} characters] …${tail}`;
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
  return { messages, replies, lastPreview };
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
