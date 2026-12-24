import type { ChatMessage } from "../protocol/api.ts";
import {
  type AttachmentBlock,
  characterBoundary,
  PASSAGE_CHARS,
  type TextPassage,
  textPassage,
} from "./chatAttachments.ts";
import type { WebResult } from "./readPages.ts";

const RECENT_REPLIES = 4;
const PREVIEW_START = 160;
const PREVIEW_END = 80;
const MIN_PREVIEW_CHARS = 512;
const MIN_SAVING = 2_000;
// A section still needs the reader for the rest of its file. A previewed
// web result has at least four newer replies to replay on a second call.
const MAX_ESTIMATED_SECTION_TOKENS = 1_150;
const MAX_ESTIMATED_ATTACHMENT_TOKENS = 1_350;
const MAX_ESTIMATED_WEB_TOKENS = 2_200;

function previewOf(text: string, read: string) {
  const start = text.slice(0, characterBoundary(text, PREVIEW_START));
  const tail = text.slice(characterBoundary(text, text.length - PREVIEW_END));
  return `${start}… [${read}, ${text.length} characters] …${tail}`;
}

function namedWebResults(message: string) {
  const named = new Set<number>();
  const label = /(?<![\p{L}\p{N}_-])web[ \t]+result(s?)[ \t]+/giu;
  const item = /#?([1-9]\d*)(?![\p{L}\p{N}_-]|\.\d)(,[ \t]*(?:and[ \t]+)?|[ \t]+and[ \t]+)?/iuy;
  for (const match of message.matchAll(label)) {
    const plural = match[1];
    item.lastIndex = match.index + match[0].length;
    for (let part = item.exec(message); part; part = item.exec(message)) {
      const [, number, separator] = part;
      named.add(Number(number));
      if (!plural || !separator) break;
    }
  }
  return named;
}

interface WebPreview {
  key: string;
  page: WebResult;
  preview: string;
}

function selectPreviews(candidates: WebPreview[], request: string, attachments: readonly AttachmentBlock[]) {
  const worthShortening = (rows: WebPreview[]) =>
    rows.reduce((saved, { page, preview }) => saved + page.text.length - preview.length, 0) >= MIN_SAVING;
  const ordinary = worthShortening(candidates) ? candidates : [];
  const usual = { previews: ordinary, stableUntil: Infinity, attachments: [] };
  const named = ordinary.length ? namedWebResults(request) : new Set<number>();
  if (!named.size && !attachments.length) return usual;
  const others = ordinary.filter(({ page }) => !named.has(page.number));
  const previews = worthShortening(others) ? others : [];

  // A single model call can request all the passages together. Count the
  // attachment blocks and every page restored if the remaining previews
  // can't pay for the tool. Dense tables can cost more than a second call.
  const kept = previews.length ? ordinary.filter(({ page }) => named.has(page.number)) : ordinary;
  const limit = kept.length
    ? MAX_ESTIMATED_WEB_TOKENS
    : attachments.some((block) => block.section)
      ? MAX_ESTIMATED_SECTION_TOKENS
      : MAX_ESTIMATED_ATTACHMENT_TOKENS;
  let chars = 0;
  let estimated = 0;
  for (const { text } of [...attachments, ...kept.map(({ page }) => page)]) {
    chars += text.length;
    if (chars > PASSAGE_CHARS) return usual;
    estimated += text.match(/\p{Lu}?\p{Ll}+|\d{1,3}|\S/gu)?.length ?? 0;
    if (estimated > limit) return usual;
  }
  return { previews, stableUntil: kept[0]?.page.index ?? Infinity, attachments };
}

// Keep user instructions and the notes appended to each reply verbatim.
// Number from the start so a reference stays valid as the thread grows.
export function compactHistory(
  history: readonly ChatMessage[],
  noteStarts?: ReadonlyMap<number, number>,
  pages?: ReadonlyMap<string, WebResult>,
  request = "",
  namedAttachments: readonly AttachmentBlock[] = [],
) {
  const messages = history.slice();
  const replies = new Map<number, string>();
  const older = history.filter((entry) => entry.role === "assistant").length - RECENT_REPLIES;
  const pending: { index: number; reply: number; text: string; preview: string }[] = [];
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
  const candidates: WebPreview[] = [];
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
  }
  // Replace right to left so earlier offsets in the same message stay
  // valid. A live read may refer only to results still shown in full.
  const { previews, stableUntil, attachments } = selectPreviews(candidates, request, namedAttachments);
  for (const { key, page, preview } of previews.reverse()) {
    const { index, start, text, number } = page;
    const { content } = messages[index];
    messages[index] = {
      role: "user",
      content: content.slice(0, start) + preview + content.slice(start + text.length),
    };
    webResults.set(number, text);
    fullPages.delete(key);
  }
  // Only shortened entries are copied. The next turn can change both a
  // pending reply batch and any result kept for this request alone.
  const boundary = Math.min(stableUntil, pending[0]?.index ?? Infinity);
  const lastPreview = messages.findLastIndex((entry, index) => index < boundary && entry !== history[index]);
  return {
    messages,
    replies,
    lastPreview: lastPreview < 0 ? undefined : lastPreview,
    webResults,
    fullPages,
    attachments,
  };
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
