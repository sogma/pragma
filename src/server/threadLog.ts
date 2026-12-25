// A thread as kept: one event a line, appended and never rewritten, so a write
// cut short loses at most its own line. What the Threads list, a reopened
// thread and the model's next turn each see is folded from these events here,
// and nowhere else, so a store keeps events alone.
import { isAgentModelId } from "../protocol/agentSetup.ts";
import type {
  ChatAttachment,
  ChatCardRow,
  ChatImage,
  ChatImageReference,
  ChatMessage,
  ChatMode,
  ChatResponse,
  ChatSentence,
  ChatUnanswered,
  ThreadEntry,
  ThreadSummary,
  WrittenChange,
} from "../protocol/api.ts";
import { CHAT_MODES, isChatCardRows, isChatSentence, isClaudeAgent } from "../protocol/api.ts";
import { CHAT_ATTACHMENTS_MAX, isChatPdf, isChatTextFile } from "../protocol/chatFiles.ts";
import { unansweredReason } from "../protocol/chatUnanswered.ts";
import { IMAGE_REFERENCES_MAX } from "../protocol/flowNodes.ts";
import { attachmentMentions, isPictureRegions, type PictureMentions } from "../protocol/pictureRegions.ts";
import { isSetupNeed, type SetupNeed } from "../protocol/setupNeed.ts";
import { isTokenUsage, type TokenUsage } from "../protocol/tokenUsage.ts";
import { rasterImageMediaTypeForPath } from "../protocol/types.ts";
import { attachmentReference, characterBoundary } from "./chatAttachments.ts";
import { isReadPages, pageHistory, type WebResult } from "./readPages.ts";

/** One line of a thread's log. `at` is when it happened, in milliseconds since
 * the epoch. A card's latest words replace its earlier ones where the card
 * first appeared; a note goes to the model at the end of the reply before it.
 * A title the user gives wins over the model's, whichever came last. An
 * image made from a card, and a copy of one saved, reach the model as notes.
 *
 * `allowed` and `disallowed` give and take back a folder the thread may change
 * besides its own; a move of that folder takes back the old path and allows
 * the new one.
 *
 * `writing` is kept before the assistant touches a file of the space, and
 * `wrote` or `unwritten` once it is known how that ended. One with neither
 * was cut off, and only the file can tell. */
export type ThreadEvent =
  | { type: "created"; at: number; scope: string; sandboxId?: string; agent?: string }
  | { type: "agentSession"; at: number; sessionId: string }
  | { type: "moved"; at: number; scope: string }
  | { type: "allowed" | "disallowed"; at: number; folder: string }
  | { type: "titled"; at: number; title: string; by?: "model" }
  | { type: "closed" | "reopened"; at: number }
  | { type: "pinned" | "unpinned"; at: number }
  | {
      type: "asked";
      at: number;
      text: string;
      turn?: string;
      mode?: ChatMode;
      attached?: ChatAttachment[];
      agentModel?: string;
      model?: string;
    }
  | ({ type: "answered"; at: number; turn?: string } & Pick<
      ChatResponse,
      | "reply"
      | "usage"
      | "unanswered"
      | "stepLimit"
      | "lookedAt"
      | "lookedAtGallery"
      | "lookedAtChatImages"
      | "usedSkills"
      | "readPages"
      | "askedToRead"
    >)
  | {
      type: "failed";
      at: number;
      turn?: string;
      message: string;
      need?: SetupNeed;
      reply?: string;
      usage?: TokenUsage;
      stopped?: true;
    }
  | ({ type: "writing"; at: number } & DirectWrite)
  | { type: "wrote" | "unwritten"; at: number; operation: string }
  | { type: "card"; at: number; card: string; text: ChatSentence; failure?: true; rows?: ChatCardRow[] }
  | { type: "noted"; at: number; note: string }
  | ({ type: "image"; at: number; card: string } & Omit<ChatImage, "saved">)
  | { type: "saved"; at: number; image: string; path: string };

/** One file the assistant wrote straight to the space. `before` is absent for
 * a file it made, `after` for one an Undo took away again, and `history` is
 * the version Undo puts back, absent when History kept none. A folder it made
 * has neither text. */
export interface DirectWrite {
  operation: string;
  turn: string;
  path: string;
  before?: string;
  after?: string;
  history?: string;
  /** The folders made for it, outermost first, a folder of its own last. */
  folders?: string[];
  /** The operation this one takes back. */
  undoes?: string;
}

const TITLE_LENGTH = 80;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const isHash = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const isId = (value: unknown): value is string => typeof value === "string" && value !== "";

function directWrite(value: Record<string, unknown>): DirectWrite | undefined {
  const { operation, turn, path, before, after, history, folders, undoes } = value;
  if (!isId(operation) || !isId(turn) || !isId(path)) return;
  if (before !== undefined && !isHash(before)) return;
  if (after !== undefined && !isHash(after)) return;
  if (history !== undefined && !isId(history)) return;
  if (undoes !== undefined && !isId(undoes)) return;
  if (folders !== undefined && !(isStrings(folders) && folders.length)) return;
  if (before === undefined && after === undefined && folders?.at(-1) !== path) return;
  return {
    operation,
    turn,
    path,
    ...(before && { before }),
    ...(after && { after }),
    ...(history && { history }),
    ...(folders && { folders }),
    ...(undoes && { undoes }),
  };
}

function isUnanswered(value: unknown): value is ChatUnanswered {
  if (!isRecord(value)) return false;
  switch (value.reason) {
    case "outputLimit":
      return typeof value.outputTokens === "number" && typeof value.thinking === "boolean";
    case "stepLimit":
      return typeof value.steps === "number";
    case "contextLimit":
    case "empty":
      return true;
    default:
      return false;
  }
}

/** Whether `value` lists an image's references: each a space path or a
 * thread's image, under a pin a prompt can name, no pin twice. */
export function isChatImageReferences(value: unknown): value is ChatImageReference[] {
  if (!Array.isArray(value) || value.length > IMAGE_REFERENCES_MAX) return false;
  const pins = new Set<number>();
  return value.every((reference: unknown) => {
    if (!isRecord(reference)) return false;
    const { pin, path, image } = reference;
    if (typeof pin !== "number" || !Number.isInteger(pin) || pin < 1 || pin > IMAGE_REFERENCES_MAX) return false;
    if (pins.has(pin)) return false;
    pins.add(pin);
    return (typeof path === "string") !== (typeof image === "string");
  });
}

/** Whether `value` lists what a turn carries: each an entry by its path, a
 * folder said so, or a file the thread keeps by its name. Only a picture
 * carries regions, and only a PDF of the space the text file the thread keeps
 * of it. */
export function isChatAttachments(value: unknown): value is ChatAttachment[] {
  if (!Array.isArray(value) || value.length > CHAT_ATTACHMENTS_MAX) return false;
  return value.every((attached: unknown) => {
    if (!isRecord(attached)) return false;
    const { path, folder, file, regions, text } = attached;
    if (text !== undefined) {
      const pdf = typeof path === "string" && isChatPdf(path) && file === undefined && folder === undefined;
      if (!pdf || typeof text !== "string" || !isChatTextFile(text)) return false;
    }
    const named = typeof file === "string" ? file : path;
    if (regions !== undefined) {
      const picture = folder === undefined && typeof named === "string" && rasterImageMediaTypeForPath(named);
      if (!picture || !isPictureRegions(regions)) return false;
    }
    if (typeof file === "string") return path === undefined && folder === undefined && file !== "";
    return typeof path === "string" && (folder === undefined || folder === true);
  });
}

/** The regions a turn's pictures carry, each `@<mention>` with its box, as
 * the model is told of them in words; `mentions` are the turn's. */
export function regionsInWords(
  attached: readonly ChatAttachment[],
  mentions: readonly (PictureMentions | undefined)[],
): string[] {
  return attached.map((each, at) =>
    (each.regions ?? [])
      .map((region, place) => {
        const box = region.box.map((value) => value.toFixed(3)).join(", ");
        return `@${mentions[at]?.regions[place]} [${box}]`;
      })
      .join(", "),
  );
}

/** What a picture goes by in its message, as the model is told after its
 * path or name; nothing for an attachment that isn't a picture. */
export function inTheMessage(mentions: PictureMentions | undefined): string {
  return mentions ? `, @${mentions.image} in the message` : "";
}

/** How the model is told to read a region's box in words. */
export const REGION_BOXES =
  " Each box is [x, y, width, height] in fractions of the picture's width and height from its top left corner.";

/** The most of an added file's text a turn hands the model. */
export const ATTACHED_TEXT_CHARS = 100_000;

/** A file's text as a turn hands it to the model, under what it is, cut
 * where the limit falls with a word that it was. */
export function attachedText(heading: string, text: string, name?: string): string {
  const cut = text.length > ATTACHED_TEXT_CHARS;
  const shown = cut ? text.slice(0, characterBoundary(text, ATTACHED_TEXT_CHARS)) : text;
  const rest = cut ? `\n(Cut here: the file goes on for ${text.length - shown.length} more characters.)` : "";
  const more =
    cut && name ? ` Use read_chat_attachment with name "${name}" and offset ${shown.length} to continue.` : "";
  return `${heading}\n<attached>\n${shown}\n</attached>${rest}${more}`;
}

/** A PDF of the space as a turn hands it to the model: the text the thread
 * keeps of it, under its path and `link`, a sentence giving its link or "". */
export function attachedPdf(path: string, link: string, name: string, text: string | undefined): string {
  if (text === undefined)
    return `(The user attached the PDF \`${path}\`.${link} This thread no longer keeps its text.)`;
  return attachedText(
    `The user attached the PDF \`${path}\`.${link} Its text, as read when it was attached, with a heading for each page:`,
    text,
    name,
  );
}

/** One line read back as the event it names, or undefined for a line that
 * doesn't parse or names no event: such a line is skipped, never fatal. */
export function parseThreadEvent(line: string): ThreadEvent | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || typeof value.at !== "number") return undefined;
  const { at } = value;
  switch (value.type) {
    case "created":
      if (typeof value.scope !== "string") return;
      if (value.agent !== undefined) {
        if (typeof value.agent !== "string" || !value.agent || typeof value.sandboxId !== "string") return;
        return { type: "created", at, scope: value.scope, sandboxId: value.sandboxId, agent: value.agent };
      }
      if (value.sandboxId === undefined) return { type: "created", at, scope: value.scope };
      return typeof value.sandboxId === "string"
        ? { type: "created", at, scope: value.scope, sandboxId: value.sandboxId }
        : undefined;
    case "agentSession":
      if (typeof value.sessionId !== "string" || !value.sessionId) return;
      return { type: "agentSession", at, sessionId: value.sessionId };
    case "moved":
      return typeof value.scope === "string" ? { type: value.type, at, scope: value.scope } : undefined;
    case "allowed":
    case "disallowed":
      return typeof value.folder === "string" ? { type: value.type, at, folder: value.folder } : undefined;
    case "closed":
    case "reopened":
    case "pinned":
    case "unpinned":
      return { type: value.type, at };
    case "titled":
      if (typeof value.title !== "string") return undefined;
      return value.by === "model"
        ? { type: "titled", at, title: value.title, by: "model" }
        : { type: "titled", at, title: value.title };
    case "asked":
      if (typeof value.text !== "string") return undefined;
      return {
        type: "asked",
        at,
        text: value.text,
        ...(isId(value.turn) && { turn: value.turn }),
        ...(CHAT_MODES.some((mode) => mode === value.mode) && { mode: value.mode as ChatMode }),
        ...(typeof value.model === "string" && value.model && { model: value.model }),
        ...(isAgentModelId(value.agentModel) && { agentModel: value.agentModel }),
        ...(isChatAttachments(value.attached) && value.attached.length > 0 && { attached: value.attached }),
      };
    case "answered": {
      if (typeof value.reply !== "string") return undefined;
      const { unanswered, lookedAt, lookedAtGallery: gallery, lookedAtChatImages: made, usedSkills } = value;
      const { readPages, askedToRead } = value;
      return {
        type: "answered",
        at,
        ...(isId(value.turn) && { turn: value.turn }),
        reply: value.reply,
        ...(isTokenUsage(value.usage) && { usage: value.usage }),
        ...(isUnanswered(unanswered) && { unanswered }),
        ...(typeof value.stepLimit === "number" && { stepLimit: value.stepLimit }),
        ...(isStrings(lookedAt) && { lookedAt }),
        ...(isRecord(gallery) &&
          typeof gallery.folder === "string" &&
          typeof gallery.images === "number" && {
            lookedAtGallery: { folder: gallery.folder, images: gallery.images },
          }),
        ...(isStrings(made) && { lookedAtChatImages: made }),
        ...(isStrings(usedSkills) && { usedSkills }),
        ...(isReadPages(readPages) && { readPages }),
        ...(isStrings(askedToRead) && { askedToRead }),
      };
    }
    case "failed": {
      if (typeof value.message !== "string") return undefined;
      const { need, reply } = value;
      return {
        type: "failed",
        at,
        ...(isId(value.turn) && { turn: value.turn }),
        message: value.message,
        ...(isTokenUsage(value.usage) && { usage: value.usage }),
        ...(isSetupNeed(need) && { need }),
        ...(typeof reply === "string" && reply && { reply }),
        ...(value.stopped === true && { stopped: true }),
      };
    }
    case "writing": {
      const write = directWrite(value);
      return write && { type: "writing", at, ...write };
    }
    case "wrote":
    case "unwritten":
      return isId(value.operation) ? { type: value.type, at, operation: value.operation } : undefined;
    case "card":
      if (typeof value.card !== "string" || !isChatSentence(value.text)) return undefined;
      return {
        type: "card",
        at,
        card: value.card,
        text: value.text,
        ...(value.failure === true && { failure: true }),
        ...(isChatCardRows(value.rows) && { rows: value.rows }),
      };
    case "noted":
      return typeof value.note === "string" ? { type: "noted", at, note: value.note } : undefined;
    case "image": {
      const { card, name, model, prompt, references } = value;
      const valid = [card, name, model, prompt].every((field) => typeof field === "string");
      return valid
        ? {
            type: "image",
            at,
            card: card as string,
            name: name as string,
            model: model as string,
            prompt: prompt as string,
            ...(isChatImageReferences(references) && references.length > 0 && { references }),
          }
        : undefined;
    }
    case "saved":
      return typeof value.image === "string" && typeof value.path === "string"
        ? { type: "saved", at, image: value.image, path: value.path }
        : undefined;
    default:
      return undefined;
  }
}

export function parseThreadLog(text: string): ThreadEvent[] {
  return text.split("\n").flatMap((line) => {
    const event = line.trim() ? parseThreadEvent(line) : undefined;
    return event ? [event] : [];
  });
}

export function formatThreadEvents(events: readonly ThreadEvent[]): string {
  return events.map((event) => `${JSON.stringify(event)}\n`).join("");
}

/** A title as long as the list shows one, cut with an ellipsis. */
export function clipTitle(text: string): string {
  return text.length > TITLE_LENGTH ? `${text.slice(0, TITLE_LENGTH - 1).trimEnd()}…` : text;
}

/** What the list calls a thread that has no title: its first message's first
 * line with words on it. */
function firstLine(text: string): string {
  return clipTitle(
    text
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean) ?? "",
  );
}

/** The folder whose thread it is, where it began or was last moved to: "" for
 * the space's own. */
/** When the user last closed the thread, undefined while it's open. */
export function threadClosedAt(events: readonly ThreadEvent[]): number | undefined {
  let closed: number | undefined;
  for (const event of events) {
    if (event.type === "closed") closed = event.at;
    else if (event.type === "reopened") closed = undefined;
  }
  return closed;
}

export function threadPinned(events: readonly ThreadEvent[]): boolean {
  return events.findLast((event) => event.type === "pinned" || event.type === "unpinned")?.type === "pinned";
}

export function threadSandboxId(events: readonly ThreadEvent[]): string | undefined {
  return events.find((event) => event.type === "created")?.sandboxId;
}

// Keep the per-thread account digest and session out of the public record.
export function chatAgent(events: readonly ThreadEvent[]): ThreadSummary["agent"] {
  const binding = events.find((event) => event.type === "created")?.agent;
  if (binding && /^codex-account:[0-9a-f]{64}$/.test(binding)) return "codex";
  if (binding && /^antigravity-account:[0-9a-f]{64}$/.test(binding)) return "antigravity";
  if (binding && /^claude-subscription-account:[0-9a-f]{64}$/.test(binding)) return "claude-subscription";
  return isClaudeAgent(binding) ? binding : undefined;
}

export function threadScope(events: readonly ThreadEvent[]): string {
  let scope = "";
  for (const event of events) if (event.type === "created" || event.type === "moved") scope = event.scope;
  return scope;
}

/** The folders the user let the thread change besides its own, oldest
 * first, whether or not each is there now. */
export function threadAllowances(events: readonly ThreadEvent[]): string[] {
  const folders: string[] = [];
  for (const event of events) {
    if (event.type !== "allowed" && event.type !== "disallowed") continue;
    const at = folders.indexOf(event.folder);
    if (event.type === "disallowed" && at !== -1) folders.splice(at, 1);
    if (event.type === "allowed" && at === -1) folders.push(event.folder);
  }
  return folders;
}

/** The thread as the list shows it, or undefined for one never asked anything,
 * which the list leaves out. */
export function summarizeThread(id: string, events: readonly ThreadEvent[]): ThreadSummary | undefined {
  let created: number | undefined;
  let updated = 0;
  let asked: string | undefined;
  let agentModel: string | undefined;
  let model: string | undefined;
  let given: string | undefined;
  let modelTitle: string | undefined;
  for (const event of events) {
    created ??= event.at;
    switch (event.type) {
      // Closing or pinning is no activity: a thread reopened or unpinned goes
      // back where it was.
      case "created":
      case "agentSession":
      case "moved":
      case "allowed":
      case "disallowed":
      case "closed":
      case "reopened":
      case "pinned":
      case "unpinned":
        break;
      case "titled":
        if (event.by === "model") modelTitle = event.title;
        else given = event.title;
        break;
      case "asked":
        asked ??= event.text;
        agentModel = event.agentModel;
        model = event.model;
        updated = Math.max(updated, event.at);
        break;
      default:
        updated = Math.max(updated, event.at);
    }
  }
  if (asked === undefined || created === undefined) return undefined;
  const allowed = threadAllowances(events).map((folder) => ({ folder }));
  const closed = threadClosedAt(events);
  const agent = chatAgent(events);
  return {
    id,
    ...(agent && { agent }),
    ...(agent && agentModel && { agentModel }),
    ...(!agent && model && { model }),
    scope: threadScope(events),
    title: given ?? modelTitle ?? firstLine(asked),
    created,
    updated,
    ...(allowed.length > 0 && { allowed }),
    ...(closed !== undefined && { closed }),
    ...(threadPinned(events) && { pinned: true }),
  };
}

/** A write as its lines leave it: "open" while nothing says how it ended. */
export interface SpaceWrite extends DirectWrite {
  at: number;
  state: "made" | "unwritten" | "open";
  /** An Undo took it back. */
  undone: boolean;
}

/** Whether a write made or took away a folder, which has no text. */
export const isFolderWrite = ({ before, after }: Pick<DirectWrite, "before" | "after">) => !before && !after;

/** Every write of the thread to the space, by operation, an Undo among them. */
export function spaceWrites(events: readonly ThreadEvent[]): Map<string, SpaceWrite> {
  const writes = new Map<string, SpaceWrite>();
  for (const event of events) {
    if (event.type === "writing") {
      const { type: _type, ...write } = event;
      writes.set(write.operation, { ...write, state: "open", undone: false });
    } else if (event.type === "wrote" || event.type === "unwritten") {
      const write = writes.get(event.operation);
      if (!write) continue;
      write.state = event.type === "wrote" ? "made" : "unwritten";
      const target = event.type === "wrote" && write.undoes && writes.get(write.undoes);
      if (target) target.undone = true;
    }
  }
  return writes;
}

/** What one turn changed in the space, for the user: neither an Undo, nor a
 * write that never happened. */
export function writtenIn(events: readonly ThreadEvent[], turn: string): WrittenChange[] {
  return [...spaceWrites(events).values()].flatMap((write) => {
    if (write.turn !== turn || write.undoes || write.state === "unwritten") return [];
    const state = write.undone ? "undone" : write.state === "made" ? "made" : "unsure";
    const { operation, path, before, after, history } = write;
    return {
      operation,
      path,
      ...(!before && { created: true as const }),
      ...(isFolderWrite({ before, after }) && { folder: true as const }),
      state,
      ...(state === "made" && (!before || history) && { undo: true as const }),
    };
  });
}

type CardEntry = Extract<ThreadEntry, { kind: "card" }>;

/** The thread as a reopened one shows it. A card keeps its first place, in the
 * words it last had, with the images made from it, each with the places it
 * was saved to. */
export function threadEntries(events: readonly ThreadEvent[]): ThreadEntry[] {
  const entries: ThreadEntry[] = [];
  const cards = new Map<string, number>();
  const made = new Map<string, ChatImage[]>();
  const named = new Map<string, ChatImage>();
  // A turn's changes follow its reply, or its question when it was cut off.
  let open: string | undefined;
  const written = () => {
    const changes = open === undefined ? [] : writtenIn(events, open);
    open = undefined;
    if (changes.length) entries.push({ kind: "written", changes });
  };
  const place = (id: string, card: CardEntry) => {
    const at = cards.get(id);
    if (at === undefined) {
      cards.set(id, entries.length);
      entries.push(card);
    } else entries[at] = card;
  };
  for (const event of events) {
    switch (event.type) {
      case "asked":
        written();
        open = event.turn;
        entries.push({ kind: "asked", text: event.text, ...(event.attached && { attached: event.attached }) });
        break;
      case "answered": {
        const { type: _type, at: _at, turn: _turn, ...answer } = event;
        entries.push({ kind: "answered", ...answer });
        written();
        break;
      }
      case "failed":
        entries.push({
          kind: "failed",
          message: event.message,
          ...(event.usage && { usage: event.usage }),
          ...(event.need && { need: event.need }),
          ...(event.reply && { reply: event.reply }),
          ...(event.stopped && { stopped: true }),
        });
        written();
        break;
      case "card":
        place(event.card, {
          kind: "card",
          text: event.text,
          ...(event.failure && { failure: true }),
          ...(event.rows && { rows: event.rows }),
        });
        break;
      // An image whose card's words were never kept still shows, on a card
      // of its own.
      case "image": {
        if (!cards.has(event.card)) place(event.card, { kind: "card", text: [] });
        const { type: _type, at: _at, card: _card, ...image } = event;
        const kept: ChatImage = { ...image };
        made.set(event.card, [...(made.get(event.card) ?? []), kept]);
        named.set(event.name, kept);
        break;
      }
      case "saved": {
        const image = named.get(event.image);
        if (image) image.saved = [...(image.saved ?? []), event.path];
        break;
      }
    }
  }
  written();
  for (const [id, at] of cards) {
    const images = made.get(id);
    if (images) entries[at] = { ...(entries[at] as CardEntry), images };
  }
  return entries;
}

// The files the user added to the thread, by name, in the order added.
const addedFiles = (events: readonly ThreadEvent[]): string[] =>
  events.flatMap((event) =>
    event.type === "asked" ? (event.attached ?? []).flatMap((each) => ("file" in each ? [each.file] : [])) : [],
  );

/** The names of the images the thread keeps, made in it or added to it, in
 * the order they came. */
export function chatImageNames(events: readonly ThreadEvent[]): string[] {
  return events.flatMap((event) => {
    if (event.type === "image") return [event.name];
    return addedFiles([event]).filter((name) => !isChatTextFile(name));
  });
}

// Web pages share the thread's file store. Only attachments on a user's
// message grant the model access through the attachment reader.
export function chatTextAttachmentNames(events: readonly ThreadEvent[]): string[] {
  return events.flatMap((event) => {
    if (event.type !== "asked") return [];
    return (event.attached ?? []).flatMap((each) => {
      const name = "file" in each ? each.file : each.text;
      return name && isChatTextFile(name) ? [name] : [];
    });
  });
}

/** The pictures added to the thread from the space or a library, by rooted
 * path, each once, in the order they came. */
export function chatAddedPictures(events: readonly ThreadEvent[]): string[] {
  const paths = events.flatMap((event) =>
    event.type === "asked"
      ? (event.attached ?? []).flatMap((each) =>
          "path" in each && !each.folder && rasterImageMediaTypeForPath(each.path) ? [each.path] : [],
        )
      : [],
  );
  return [...new Set(paths)];
}

// The references an image was made from, as the note on it names them: by
// the pin its prompt names, each with its path and link, or its name in the
// thread.
function madeFrom(
  references: readonly ChatImageReference[] | undefined,
  linkTo: (rootedPath: string) => string | undefined,
): string {
  if (!references?.length) return "";
  const named = references.map((reference) => {
    if ("image" in reference) return `@image_${reference.pin}, "${reference.image}" from this thread`;
    const link = linkTo(reference.path);
    return `@image_${reference.pin}, \`${reference.path}\`${link ? ` (${link})` : ""}`;
  });
  return ` and the reference images ${named.join("; ")}`;
}

// An entry's path still points at its live contents. A PDF's text belongs
// to the thread and stays as it was when the user attached it.
function attachedLater(
  attached: readonly ChatAttachment[],
  linkTo: (rootedPath: string) => string | undefined,
  fileText: (name: string) => string | undefined,
): string[] {
  const mentions = attachmentMentions(attached);
  const regions = regionsInWords(attached, mentions);
  return attached.map((each, at) => {
    const selected = regions[at] ? ` The user selected regions on it: ${regions[at]}.${REGION_BOXES}` : "";
    const named = inTheMessage(mentions[at]);
    if ("path" in each && each.text !== undefined) {
      const link = linkTo(each.path);
      const text = fileText(each.text);
      const source = `The user attached the PDF \`${each.path}\`.${link ? ` Its link is ${link}.` : ""}`;
      return text === undefined
        ? `(${source} This thread no longer keeps its text.)`
        : `(${source} ${attachmentReference(each.text, text)})`;
    }
    if ("path" in each) {
      const link = linkTo(each.path);
      const what = each.folder ? "the folder" : "";
      return `(The user attached ${what}${what && " "}\`${each.path}\`${named}.${link ? ` Its link is ${link}.` : ""}${selected})`;
    }
    if (!isChatTextFile(each.file)) {
      return `(The user added the image "${each.file}" to this thread${named}. It's kept with this thread, not in the space.${selected})`;
    }
    const text = fileText(each.file);
    return text === undefined
      ? `(The user added "${each.file}" to this thread, which no longer keeps it.)`
      : `(${attachmentReference(each.file, text)})`;
  });
}

/** The conversation as the model reads it on the next turn. A reply that
 * never came stands as its reason, in parentheses. A note on what the user
 * decided joins the reply before it, never a turn of its own, which would
 * put two of the user's turns in a row; with no reply before it, it is
 * dropped. A failed turn leaves its message standing alone.
 *
 * A saved copy's note and a reference carry the link for their path.
 * An attachment's passages stay out of history, even after a tool read. */
export function modelHistory(
  events: readonly ThreadEvent[],
  linkTo: (rootedPath: string) => string | undefined = () => undefined,
  fileText: (name: string) => string | undefined = () => undefined,
  noteStarts?: Map<number, number>,
  webResults?: Map<string, WebResult>,
): ChatMessage[] {
  const history: ChatMessage[] = [];
  const writes = spaceWrites(events);
  const pagesFor = pageHistory(fileText, webResults);
  const note = (text: string) => {
    const index = history.length - 1;
    const last = history[index];
    if (last?.role !== "assistant") return;
    // Keep every outcome visible even if the reply gets a preview. The
    // model can write parenthesized text too, so record the first boundary.
    if (noteStarts && !noteStarts.has(index)) noteStarts.set(index, last.content.length);
    history[index] = { ...last, content: `${last.content}\n\n${text}` };
  };
  for (const event of events) {
    switch (event.type) {
      case "asked": {
        const added = attachedLater(event.attached ?? [], linkTo, fileText);
        history.push({ role: "user", content: [event.text, ...added].join("\n\n") });
        break;
      }
      case "answered": {
        // The pages a turn read go with the message they were read for, as
        // what it carried does: a reply follows the words it answered.
        const asked = history[history.length - 1];
        if (event.readPages?.length && asked?.role === "user") {
          const index = history.length - 1;
          history[index] = { ...asked, content: pagesFor(asked.content, index, event.readPages) };
        }
        history.push({
          role: "assistant",
          content: event.unanswered ? `(${unansweredReason(event.unanswered).why})` : event.reply,
        });
        break;
      }
      case "noted":
        note(event.note);
        break;
      case "writing":
        if (event.undoes && writes.get(event.operation)?.state === "made")
          note(`(The user undid your change to "${event.path}".)`);
        break;
      case "image":
        note(
          `(The user generated an image on ${event.model} from the prompt "${event.prompt}"` +
            `${madeFrom(event.references, linkTo)}. It's kept with this thread as "${event.name}", not in the space.)`,
        );
        break;
      case "saved": {
        const link = linkTo(event.path);
        note(`(The user saved a copy of "${event.image}" at \`${event.path}\`.${link ? ` Its link is ${link}.` : ""})`);
        break;
      }
    }
  }
  return history;
}

/** Whether the thread has had a reply worth naming it by, which the model's
 * title waits for. */
export function hasAnswer(events: readonly ThreadEvent[]): boolean {
  return events.some((event) => event.type === "answered" && !event.unanswered && event.reply.trim() !== "");
}

// Predictions need conversational text alone. The full history also includes
// attached documents, tool results and notes about the user's decisions.
export function recentChatMessages(events: readonly ThreadEvent[]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  let reply: string | undefined;
  for (let i = events.length - 1; i >= 0 && messages.length < 4; i--) {
    const event = events[i];
    if (event.type === "answered" && !event.unanswered) reply = event.reply;
    if (event.type === "asked" && reply) {
      messages.unshift({ role: "user", content: event.text }, { role: "assistant", content: reply });
      reply = undefined;
    }
  }
  return messages;
}
