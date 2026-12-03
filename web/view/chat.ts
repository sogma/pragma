// The assistant rail's chat panel: the copilot conversation, plus the
// confirm cards that gate every document it proposes to create or edit, or in
// Editing mode the cards that report each applied change with its Undo.
// The host keeps each chat; the panel shows one per scope, and draws a kept
// one again from what the host kept, each card in its last words.
//
// It deliberately does not own the space: the turn's document and what
// happens on accept arrive as dependencies, so an accepted proposal lands
// through the same tree refresh and open a hand-driven action would.
import type {
  ChatEntry,
  ChatLogResponse,
  ChatRecordRequestBody,
  ChatResponse,
  ChatSentence,
  ChatSummary,
  CreateEntryResponse,
  ProposedCreate,
  ProposedFileEdit,
  ProposedImage,
} from "../../src/protocol/api.ts";
import { unansweredReason } from "../../src/protocol/chatUnanswered.ts";
import { setupNeedOf } from "../../src/protocol/setupNeed.ts";
import { isFlowFile, isTableFile } from "../../src/protocol/types.ts";
import {
  type ChatMessage,
  type FileResponse,
  fetchChat,
  fetchChats,
  postChat,
  postChatRecord,
  postCreateEntry,
  postDeleteChat,
  postRenameChat,
  putFile,
  SaveConflictError,
} from "../core/apiClient.ts";
import { type ChatScreen, chatScopeFor, switchScopeFor } from "../core/chatContext.ts";
import { folderTitle, joinSpacePath, linkedEntry } from "../core/paths.ts";
import { entryIconAt, pathNames, readingResolvers, readingResolversIn } from "../core/spaceTree.ts";
import type { ProposalOutcome } from "../editProposal.ts";
import { shortWhen } from "../lib/dateText.ts";
import { addCodeBlockCopyButtons, buildCopyButton, countText, must, setEntryIcon } from "../lib/dom.ts";
import { createFrostHeader } from "../lib/frostHeader.ts";
import { createInlineError } from "../lib/inlineError.ts";
import { labeledPaths } from "../lib/labeledPaths.ts";
import { listenForOpens, type OpenPlace } from "../lib/openPlace.ts";
import { createPathLabel } from "../lib/pathLabel.ts";
import { type PickerMenu, togglePickerMenu } from "../lib/picker.ts";
import { randomId } from "../lib/randomId.ts";
import { leadTextMenu } from "../lib/textMenu.ts";
import { buildUpJuggle } from "../lib/typingJuggle.ts";
import { diffLines, renderLineDiff } from "../lineDiff.ts";
import { renderMarkdownInline } from "../markdownRender.ts";
import { installLinkPreview } from "../notePreview.ts";
import { chatImageName, createChatImageCards } from "../services/chatImageCards.ts";
import { createChatImagePreview } from "../services/chatImagePreview.ts";
import type { DialogService } from "../services/dialog.ts";
import type { FormatRegistry } from "../services/formats.ts";
import type { ContextMenuService, MenuItem, MenuRegistry } from "../services/menus.ts";
import type { Tabs } from "../services/tabs.ts";
import type { ChatPick } from "./modelSelect.ts";

/** The menu above the text menu's items on a link in a reply: its ways to
 * open the file, or with `{ folder }`, the folder. */
export const CHAT_LINK_MENU = "chat.link";

/** The menu a right-click on a row of the Chats list opens. */
export const CHAT_ROW_MENU = "chat.row";

// A change's edit as the editor takes one.
const fileEdit = ({ path, before, newContent, revision }: ProposedFileEdit): ProposedFileEdit => ({
  path,
  before,
  newContent,
  revision,
});

// A path in a card's words, with what follows it at once.
const named = (path: string, after?: string): ChatSentence[number] =>
  after === undefined ? { path } : { path, after };

// A card's words as they show, each path drawn as a path label.
const drawn = (sentence: ChatSentence): (string | Node)[] =>
  sentence.map((part) =>
    typeof part === "string" ? part : createPathLabel(part.path, pathNames, { after: part.after, compact: true }),
  );

// "Looked at 20 images in" and the folder, on one line as one image is. The
// space's own folder has no path to label, so the words name it.
function galleryLookRow({ folder, images }: { folder: string; images: number }): HTMLElement {
  const count = `Looked at ${images} ${images === 1 ? "image" : "images"} in`;
  if (!folder) return labeledPaths(`${count} the space`, []);
  return labeledPaths(count, [createPathLabel(folder, pathNames, { compact: true, type: "directory" })]);
}

// Where a chat falls in the Chats list, by the day it was last used.
function chatAge(time: number, now = new Date()): string {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 24 * 60 * 60 * 1000;
  if (time >= today) return "Today";
  if (time >= today - day) return "Yesterday";
  if (time >= today - 6 * day) return "Last 7 days";
  return "Older";
}

// How many of the scope's chats an empty chat lists before Show all.
const RECENT_CHATS = 5;

// The transcript's glide to a message that lands: the Find card's curve
// (--card-slide, find-card.css) over a longer run.
const GLIDE: KeyframeAnimationOptions = { duration: 300, easing: "cubic-bezier(0.22, 1, 0.36, 1)" };

export interface ChatDeps {
  /** The model, effort and mode the composer's chips name for the next turn,
   * and the picker of an image card's model. */
  chatPick: Pick<ChatPick, "request" | "imageModel">;
  /** What the writer sees: what the next turn is about, and which scope's
   * chat shows. */
  screen(): ChatScreen;
  /** Settles unsaved edits so the server reads the document as it looks on
   * screen, not as it was last written. */
  flushPendingSave(): Promise<unknown>;
  /** Draws the copilot's edit over the document it was made for, to be
   * decided change by change, or with `apply` applies all of it at once.
   * Returns how many changes that shows, or undefined when that document is
   * no longer the one on screen. */
  proposeEdit(
    edit: ProposedFileEdit,
    onSettled: (outcome: ProposalOutcome) => void,
    apply?: boolean,
  ): number | undefined;
  /** Refreshes the tree and opens the new entry there, exactly as the tree's
   * own New note flow does, so a copilot-created file arrives the same way a
   * hand-created one does. */
  revealCreatedEntry(created: CreateEntryResponse): Promise<void>;
  /** Where a file the copilot changed opens, in the tab's place, and a link
   * in a reply, in a new tab, so the chat and what it is about both stay. */
  tabs: Pick<Tabs, "openSpacePath" | "openEntry" | "openFolder">;
  /** What a link's preview reads its file with, draws it by and opens its
   * menus and dialogs in. */
  loadFile(path: string): Promise<FileResponse>;
  formats: Pick<FormatRegistry, "get">;
  contextMenu: ContextMenuService;
  dialog: DialogService;
  menus: Pick<MenuRegistry, "register">;
  /** Moves an entry the copilot created to the Trash, for its Undo: what a
   * failed unpublish left queued, or undefined when the writer kept it. */
  trashEntry(path: string): Promise<{ unpublishNote?: string } | undefined>;
  /** Where the open tab's pane shows, and the context its tab is seen in,
   * where a chat's image is shown at a size the chat has no room for. */
  imageStage(): { host: HTMLElement; context: string };
}

/** The chat, kept on the scope the screen calls for. */
export interface Chat {
  /** Shows the chat of the scope the screen now calls for. */
  follow(): void;
}

// One chat of a scope. A turn keeps the chat it was sent from: its reply,
// its cards and the notes on what the writer decided, in a card or in the
// editor, land there, whichever chat shows by then.
interface Thread {
  readonly scope: string;
  readonly chat: string;
  // Kept whole while another chat shows, so its cards' buttons still work.
  readonly transcript: HTMLDivElement;
  scrollTop: number;
  // Its writes to the host, one after another, so a card's words are kept
  // before the next turn reads the chat.
  kept: Promise<void>;
  // A scope's first chat this session, which gives way to the scope's latest
  // kept chat unless something lands in it first.
  reopens: boolean;
}

function newThread(scope: string, reopens = false): Thread {
  const transcript = document.createElement("div");
  transcript.className = "chat-thread";
  return { scope, chat: randomId(), transcript, scrollTop: 0, kept: Promise.resolve(), reopens };
}

export function wireChat(deps: ChatDeps): Chat {
  const messages = must<HTMLDivElement>("#chat-messages");
  const form = must<HTMLFormElement>("#chat-form");
  const input = must<HTMLTextAreaElement>("#chat-input");
  const sendButton = must<HTMLButtonElement>("#chat-send");
  const typing = must<HTMLElement>("#chat-typing");

  const header = createFrostHeader(messages, "chat-header");
  const scopeLabel = document.createElement("span");
  scopeLabel.className = "chat-scope";
  const scopeIcon = document.createElement("span");
  const scopeName = document.createElement("span");
  scopeName.className = "chat-scope-name";
  scopeLabel.append(scopeIcon, scopeName);
  const switchButton = document.createElement("button");
  switchButton.type = "button";
  switchButton.className = "flat-button chat-scope-switch";
  const switchIcon = document.createElement("span");
  switchIcon.className = "chat-scope-switch-icon";
  switchIcon.setAttribute("aria-hidden", "true");
  const switchName = document.createElement("span");
  switchName.className = "chat-scope-switch-name";
  switchButton.append(switchIcon, switchName);
  const chatsButton = document.createElement("button");
  chatsButton.type = "button";
  chatsButton.className = "icon-button chat-list";
  chatsButton.setAttribute("aria-label", "Chats");
  const chatsIcon = document.createElement("span");
  chatsIcon.className = "chat-list-icon";
  chatsIcon.setAttribute("aria-hidden", "true");
  chatsButton.append(chatsIcon);
  const newChatButton = document.createElement("button");
  newChatButton.type = "button";
  newChatButton.className = "icon-button chat-new";
  newChatButton.setAttribute("aria-label", "New chat");
  const newChatIcon = document.createElement("span");
  newChatIcon.className = "chat-new-icon";
  newChatIcon.setAttribute("aria-hidden", "true");
  newChatButton.append(newChatIcon);
  header.append(scopeLabel, switchButton, chatsButton, newChatButton);

  // An empty chat's list of the scope's latest chats, under the transcript.
  const recent = document.createElement("div");
  recent.className = "chat-recent";

  const imagePreview = createChatImagePreview({
    stage: deps.imageStage,
    loadFile: deps.loadFile,
    formats: deps.formats,
    contextMenu: deps.contextMenu,
    dialog: deps.dialog,
    openPath: (path, place) => void deps.tabs.openSpacePath(path, { place }),
  });
  const imageCards = createChatImageCards({
    imageModel: deps.chatPick.imageModel,
    contextMenu: deps.contextMenu,
    drawn,
    // Every image the chat shows, in its order, for the arrows to step through.
    open: (image) => {
      const names = [...messages.querySelectorAll<HTMLElement>(".chat-image")].map((tile) => tile.dataset.image ?? "");
      imagePreview.show(
        names.map((name) => ({ chat: image.chat, name })),
        names.indexOf(image.name),
      );
    },
  });

  // The chat each scope shows, and every chat shown this session by id, so
  // one opened again is the same one, its turn still landing there.
  const threads = new Map<string, Thread>();
  const opened = new Map<string, Thread>();
  // The space's kept chats, newest first, as last read.
  let chats: ChatSummary[] | undefined;
  let listing: Promise<ChatSummary[]> | undefined;
  // Until the screen is first read, the space's own chat.
  let showing = threadOf("");
  // The focused tab's scope while its chat isn't the one showing.
  let elsewhere: string | undefined;
  // The transcript's glide to its end while one runs.
  let glide: { clock: Animation; to: number; frame: number } | undefined;
  // The chat whose reply is on its way, and its dots' build-up. The dots lie
  // outside every transcript, so they show only while that chat does.
  let waiting: { thread: Thread; stop: () => void } | undefined;
  messages.replaceChildren(showing.transcript, recent);
  renderHeader();
  void readChats();
  void reopenLatest(showing);

  function threadOf(scope: string): Thread {
    const thread = threads.get(scope) ?? newThread(scope, true);
    threads.set(scope, thread);
    opened.set(thread.chat, thread);
    return thread;
  }

  function show(thread: Thread): void {
    // A glide cut short by the switch leaves its chat where it was going.
    if (glide) messages.scrollTop = glide.to;
    stopGlide();
    showing.scrollTop = messages.scrollTop;
    showing = thread;
    threads.set(thread.scope, thread);
    opened.set(thread.chat, thread);
    messages.replaceChildren(thread.transcript, recent);
    messages.scrollTop = thread.scrollTop;
    renderHeader();
    renderRecent();
    syncTyping();
    if (thread.reopens) void reopenLatest(thread);
  }

  function readChats(): Promise<ChatSummary[]> {
    listing = fetchChats()
      .then((list) => {
        chats = list;
        renderRecent();
        return list;
      })
      .catch(() => chats ?? []);
    return listing;
  }

  const scopeChats = (scope: string) => (chats ?? []).filter((chat) => chat.scope === scope);

  // The scope's latest kept chat takes the place of its first one, once read,
  // unless the writer has started that one or moved on by then.
  async function reopenLatest(thread: Thread): Promise<void> {
    thread.reopens = false;
    const latest = (chats ?? (await (listing ?? readChats()))).find((chat) => chat.scope === thread.scope);
    const log = latest && (await fetchChat(latest.id).catch(() => undefined));
    if (!log || thread.transcript.childElementCount > 0 || threads.get(thread.scope) !== thread) return;
    const reopened = restored(log);
    if (showing === thread) show(reopened);
    else threads.set(reopened.scope, reopened);
  }

  // A kept chat drawn again: each card in its last words, with no buttons.
  function restored({ chat, entries }: ChatLogResponse): Thread {
    const transcript = document.createElement("div");
    transcript.className = "chat-thread";
    transcript.append(...entries.flatMap((entry) => entryElements(chat, entry)));
    // Past the end, which the browser takes as the end.
    return {
      scope: chat.scope,
      chat: chat.id,
      transcript,
      scrollTop: Number.MAX_SAFE_INTEGER,
      kept: Promise.resolve(),
      reopens: false,
    };
  }

  function entryElements(chat: ChatSummary, entry: ChatEntry): HTMLElement[] {
    switch (entry.kind) {
      case "asked":
        return [messageElement({ role: "user", content: entry.text })];
      case "answered":
        return answerElements(entry);
      case "failed":
        return [createInlineError({ message: entry.message, need: entry.need })];
      case "card":
        if (entry.images) return [imageCards.kept({ chat: chat.id, scope: chat.scope }, entry.text, entry.images)];
        return [entry.failure ? failureCard(entry.text) : noteCard(entry.text)];
    }
  }

  async function openKept(chat: ChatSummary): Promise<void> {
    const open = opened.get(chat.id);
    if (open) return show(open);
    try {
      show(restored(await fetchChat(chat.id)));
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Couldn't open the chat.");
    }
  }

  // An empty chat lists the scope's latest chats, the rest a click away.
  function renderRecent(): void {
    const list = scopeChats(showing.scope);
    recent.hidden = showing.transcript.childElementCount > 0 || list.length === 0;
    if (recent.hidden) {
      recent.replaceChildren();
      return;
    }
    const heading = document.createElement("div");
    heading.className = "section-label chat-recent-heading";
    heading.textContent = "Recent chats";
    const rows = list.slice(0, RECENT_CHATS).map((chat) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "list-item chat-recent-row";
      const title = document.createElement("span");
      title.className = "list-item-title chat-recent-title";
      title.textContent = chat.title;
      const when = document.createElement("span");
      when.className = "caption chat-recent-when";
      when.textContent = shortWhen(chat.updated);
      row.append(title, when);
      row.addEventListener("click", () => void openKept(chat));
      row.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        deps.contextMenu.open({
          menu: CHAT_ROW_MENU,
          arg: chat,
          at: { x: event.clientX, y: event.clientY },
          ariaLabel: chat.title,
        });
      });
      return row;
    });
    recent.replaceChildren(heading, ...rows);
    if (list.length > RECENT_CHATS) {
      const all = document.createElement("button");
      all.type = "button";
      all.className = "flat-button chat-recent-all";
      all.textContent = "Show all";
      all.addEventListener("click", () => void toggleChats());
      recent.append(all);
    }
  }

  // The scope's kept chats by the day each was last used, the one showing
  // checked, each row's right-click its own menu.
  function chatRows(query: string): MenuItem[] {
    const typed = query.trim().toLowerCase();
    const rows: MenuItem[] = [];
    let age: string | undefined;
    for (const chat of scopeChats(showing.scope)) {
      if (typed && !chat.title.toLowerCase().includes(typed)) continue;
      const group = chatAge(chat.updated);
      if (group !== age) rows.push({ label: group, group });
      age = group;
      rows.push({
        label: chat.title,
        group,
        detail: shortWhen(chat.updated),
        checked: () => showing.chat === chat.id,
        run: () => openKept(chat),
        rightClickMenu: { menu: CHAT_ROW_MENU, arg: chat },
      });
    }
    return rows;
  }

  const chatsMenu: PickerMenu = {
    items: chatRows,
    search: "Search chats",
    ariaLabel: "Chats",
    align: "end",
    className: "chat-list-menu",
    empty: "No chats yet",
  };

  async function toggleChats(): Promise<void> {
    if (deps.contextMenu.isOpen(chatsButton)) return deps.contextMenu.close();
    await readChats();
    togglePickerMenu(deps.contextMenu, chatsButton, chatsMenu);
  }

  chatsButton.addEventListener("click", () => void toggleChats());

  async function renameKept(chat: ChatSummary): Promise<void> {
    const title = await deps.dialog.prompt({ title: "Rename chat", value: chat.title, submitLabel: "Rename" });
    if (title === null || !title.trim()) return;
    try {
      await postRenameChat(chat.id, title.trim());
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Couldn't rename the chat.");
    }
    await readChats();
  }

  // A chat showing when deleted gives way to a new one in its scope.
  async function deleteKept(chat: ChatSummary): Promise<void> {
    const confirmed = await deps.dialog.confirm({
      title: "Delete chat",
      message: `“${chat.title}” is deleted from this computer, with everything said in it and the images made in it.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!confirmed) return;
    try {
      await postDeleteChat(chat.id);
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Couldn't delete the chat.");
      return;
    }
    opened.delete(chat.id);
    if (threads.get(chat.scope)?.chat === chat.id) {
      const fresh = newThread(chat.scope);
      if (showing.chat === chat.id) show(fresh);
      else threads.set(chat.scope, fresh);
    }
    await readChats();
  }

  const chatOf = (arg: unknown) => arg as ChatSummary;
  deps.menus.register(CHAT_ROW_MENU, [
    { label: "Rename…", group: "edit", run: (_, arg) => renameKept(chatOf(arg)) },
    { label: "Delete…", group: "remove", danger: true, run: (_, arg) => deleteKept(chatOf(arg)) },
  ]);

  function syncTyping(): void {
    typing.hidden = waiting?.thread !== showing;
  }

  function follow(): void {
    const { scopes } = deps.screen();
    const next = chatScopeFor(showing.scope, scopes);
    elsewhere = switchScopeFor(next, scopes);
    if (next === showing.scope) renderHeader();
    else show(threadOf(next));
  }

  function renderHeader(): void {
    setEntryIcon(scopeIcon, entryIconAt(showing.scope, "directory"));
    scopeName.textContent = folderTitle(showing.scope);
    if (showing.scope) scopeLabel.dataset.tooltip = showing.scope;
    else delete scopeLabel.dataset.tooltip;
    switchButton.hidden = elsewhere === undefined;
    if (elsewhere !== undefined) {
      switchName.textContent = folderTitle(elsewhere);
      switchButton.setAttribute("aria-label", `Switch to ${folderTitle(elsewhere)}`);
      switchButton.dataset.tooltip = `Switch to ${folderTitle(elsewhere)}`;
    }
    syncNewChat();
  }

  // Nothing to start over in an empty chat, nor while a reply is on its way.
  function syncNewChat(): void {
    newChatButton.disabled = input.disabled || showing.transcript.childElementCount === 0;
  }

  switchButton.addEventListener("click", () => {
    if (elsewhere === undefined) return;
    show(threadOf(elsewhere));
    follow();
  });

  // A turn still bound to the old chat lands there, out of sight.
  newChatButton.addEventListener("click", () => {
    show(newThread(showing.scope));
    input.focus();
  });

  function append(thread: Thread, el: HTMLElement): void {
    thread.transcript.appendChild(el);
    arrive(el);
    if (thread === showing) {
      glideToEnd();
      renderRecent();
    }
    syncNewChat();
  }

  // Keeps what a card says now, its earlier words replaced where the card
  // first stood, and what the copilot is told of it. One that isn't kept
  // costs only how a reopened chat reads, never the turn.
  function keep(thread: Thread, record: Omit<ChatRecordRequestBody, "id">): void {
    thread.kept = thread.kept.then(() => postChatRecord({ id: thread.chat, ...record }).catch(() => undefined));
  }

  // A card's keeper: each call keeps the card's words as they now stand.
  function cardKeeper(thread: Thread, failure?: true, id = randomId()): (text: ChatSentence, note?: string) => void {
    return (text, note) => keep(thread, { card: { id, text, ...(failure && { failure }) }, ...(note && { note }) });
  }

  // The glide's clock is an animation with no keyframes, so the browser eases
  // its progress on the same curve CSS would. A wheel or a press on the
  // transcript stops it, so it never fights the writer's own scrolling.
  function glideToEnd(): void {
    stopGlide();
    const from = messages.scrollTop;
    const to = messages.scrollHeight - messages.clientHeight;
    const canGlide =
      typeof messages.animate === "function" && !window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (!canGlide || to - from < 1) {
      messages.scrollTop = messages.scrollHeight;
      return;
    }
    const run = { clock: messages.animate([], GLIDE), to, frame: 0 };
    const step = (): void => {
      const progress = run.clock.effect?.getComputedTiming().progress ?? 1;
      messages.scrollTop = from + (to - from) * progress;
      if (run.clock.playState === "running") run.frame = requestAnimationFrame(step);
      else if (glide === run) glide = undefined;
    };
    glide = run;
    run.frame = requestAnimationFrame(step);
  }

  function stopGlide(): void {
    if (!glide) return;
    cancelAnimationFrame(glide.frame);
    glide.clock.cancel();
    glide = undefined;
  }

  messages.addEventListener("wheel", stopGlide, { passive: true });
  messages.addEventListener("pointerdown", stopGlide);

  // A link in a reply opens in a new tab, or to the side when its click
  // asks, and shows its file while the pointer rests on it, the rest of the
  // chat muted. A path ending in `/` names a folder, as a link writes one.
  const openBeside = (path: string, place: OpenPlace = "tab") =>
    void (path.endsWith("/") ? deps.tabs.openFolder(path.slice(0, -1), place) : deps.tabs.openEntry(path, { place }));
  listenForOpens(
    messages,
    (target) => target.closest<HTMLElement>("a[data-space-path]") ?? undefined,
    (link, place, event) => {
      event.preventDefault();
      openBeside(link.dataset.spacePath ?? "", place);
    },
  );
  // A right-click on a link puts the link's menu above the text menu's
  // items, so it is left uncancelled for the text menu to open.
  messages.addEventListener("contextmenu", (event) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLElement>("a[data-space-path]") : null;
    const path = link?.dataset.spacePath;
    if (path) leadTextMenu(event, { menu: CHAT_LINK_MENU, arg: linkedEntry(path), ariaLabel: "Link actions" });
  });
  installLinkPreview(messages, {
    loadFile: deps.loadFile,
    readingResolvers,
    formats: deps.formats,
    openPath: openBeside,
    openBeside,
    area: must<HTMLElement>("#assistant-chat"),
    runs: "left",
    contextMenu: deps.contextMenu,
    dialog: deps.dialog,
  });

  // A message plays its arrival only as it lands: the mark comes off once its
  // animations end or are cut short, so showing its chat again, which puts the
  // whole transcript back, doesn't replay them.
  function arrive(el: HTMLElement): void {
    el.classList.add("chat-arriving");
    const animations = el.getAnimations?.({ subtree: true }) ?? [];
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      el.classList.remove("chat-arriving");
    });
  }

  // The assistant's replies are model-generated markdown, rendered through
  // the same renderer reading view uses, minus frontmatter handling; the
  // user's own turns stay plain text. A reply's paths are read as from a
  // document at the space root, since that is how the copilot is handed each
  // file's link to copy (chatHandler.ts): change one and the other breaks.
  //
  // A reply's copy button copies the Markdown as written, not the rendered
  // text. The text sits in a box of its own, whose children chat.css takes
  // as the reply's blocks, for their spacing and their staggered fade: the
  // button after it isn't one of them.
  function messageElement(message: ChatMessage): HTMLElement {
    const el = document.createElement("div");
    el.className = message.role === "assistant" ? "card prose chat-message assistant" : `chat-message ${message.role}`;
    if (message.role === "assistant") {
      const text = document.createElement("div");
      text.className = "chat-reply-text";
      text.append(renderMarkdownInline(message.content, readingResolversIn("")));
      addCodeBlockCopyButtons(text);
      const copy = buildCopyButton("chat-reply-copy", () => message.content);
      el.append(text, copy);
    } else {
      el.textContent = message.content;
    }
    return el;
  }

  // The reply, or why there was none, and each image the copilot looked at,
  // since each one went to the model.
  function answerElements(
    answer: Pick<ChatResponse, "reply" | "unanswered" | "lookedAt" | "lookedAtGallery" | "lookedAtChatImages">,
  ): HTMLElement[] {
    const elements: HTMLElement[] = [];
    if (answer.unanswered) {
      const { why, advice } = unansweredReason(answer.unanswered);
      elements.push(createInlineError({ message: `${why}${advice}` }));
    } else {
      elements.push(messageElement({ role: "assistant", content: answer.reply }));
    }
    const label = (path: string) => createPathLabel(path, pathNames, { compact: true });
    if (answer.lookedAt) elements.push(lookCard(labeledPaths("Looked at:", answer.lookedAt.map(label))));
    if (answer.lookedAtGallery) elements.push(lookCard(galleryLookRow(answer.lookedAtGallery)));
    if (answer.lookedAtChatImages) {
      elements.push(lookCard(labeledPaths("Looked at:", answer.lookedAtChatImages.map(chatImageName))));
    }
    return elements;
  }

  // The copilot's image, made only once the writer generates it on the card:
  // a click spends money, so Editing shows the card too.
  function appendImageCard(thread: Thread, image: ProposedImage): void {
    const card = randomId();
    const place = { chat: thread.chat, scope: thread.scope, card, keep: cardKeeper(thread, undefined, card) };
    append(thread, imageCards.proposed(place, image));
  }

  // Shared by the confirm cards below, whose buttons are identical but for
  // their label.
  function confirmButton(label: string): HTMLButtonElement {
    const node = document.createElement("button");
    node.type = "button";
    node.className = "btn";
    node.textContent = label;
    return node;
  }

  // A card's note is how the copilot learns, on its next reply, what the
  // writer made of what it proposed: without it, a back-and-forth would keep
  // re-proposing against stale content. The host joins it to the reply
  // before it (chatLog.ts).

  // Rendered when the copilot calls propose_create_document — nothing is
  // created until the writer clicks Create. When the proposal carries
  // `content` (scaffolding an applet), the card also shows it as an
  // all-add diff so the writer reviews the code before committing.
  function appendCreateConfirmCard(thread: Thread, proposed: ProposedCreate): void {
    const displayPath = joinSpacePath(proposed.parentPath, proposed.name);
    const kind = proposed.type === "directory" ? "folder" : "file";
    const keepCard = cardKeeper(thread);
    const settle = (text: ChatSentence, note: string) => {
      label.replaceChildren(...drawn(text));
      keepCard(text, note);
    };

    const el = document.createElement("div");
    el.className = "card chat-message confirm";

    const asked: ChatSentence = [`Create ${kind} `, named(displayPath, "?")];
    const label = document.createElement("div");
    label.append(...drawn(asked));
    el.appendChild(label);
    keepCard([...asked, " Not decided."]);

    if (proposed.type === "file" && proposed.content) {
      el.appendChild(renderLineDiff(diffLines("", proposed.content)));
    }

    const actions = document.createElement("div");
    actions.className = "chat-confirm-actions";

    const acceptButton = confirmButton("Create");

    const rejectButton = confirmButton("Don't create");

    acceptButton.addEventListener("click", () => {
      void (async () => {
        acceptButton.disabled = true;
        rejectButton.disabled = true;
        try {
          const created = await postCreateEntry(
            proposed.parentPath,
            proposed.name,
            proposed.type,
            proposed.type === "file" ? proposed.content : undefined,
          );
          await deps.revealCreatedEntry(created);
          settle(["Created ", named(created.path, ".")], `(The writer created "${created.path}".)`);
          actions.remove();
        } catch (error) {
          acceptButton.disabled = false;
          rejectButton.disabled = false;
          window.alert(error instanceof Error ? error.message : `Failed to create ${kind}.`);
        }
      })();
    });

    rejectButton.addEventListener("click", () => {
      settle(["Not created: ", named(displayPath, ".")], `(The writer declined creating "${displayPath}".)`);
      actions.remove();
    });

    actions.appendChild(acceptButton);
    actions.appendChild(rejectButton);
    el.appendChild(actions);

    append(thread, el);
  }

  // Rendered for a copilot edit to a file that isn't on screen — the edit
  // counterpart to the create confirm card. Nothing is written until the
  // writer clicks Apply, which then goes through the same /api/file PUT an
  // ordinary save uses, on the revision the copilot read, and opens the file
  // so the result is visible.
  function appendEditConfirmCard(thread: Thread, proposed: ProposedFileEdit): void {
    const keepCard = cardKeeper(thread);
    const settle = (text: ChatSentence, note: string) => {
      label.replaceChildren(...drawn(text));
      keepCard(text, note);
    };
    const el = document.createElement("div");
    el.className = "card chat-message confirm";

    const asked: ChatSentence = ["Apply this edit to ", named(proposed.path, "?")];
    const label = document.createElement("div");
    label.append(...drawn(asked));
    el.appendChild(label);
    keepCard([...asked, " Not decided."]);

    const diff = el.appendChild(renderLineDiff(diffLines(proposed.before, proposed.newContent)));

    const actions = document.createElement("div");
    actions.className = "chat-confirm-actions";

    const acceptButton = confirmButton("Apply");

    const rejectButton = confirmButton("Don't apply");

    acceptButton.addEventListener("click", () => {
      void (async () => {
        acceptButton.disabled = true;
        rejectButton.disabled = true;
        try {
          await putFile(proposed.path, proposed.newContent, proposed.revision, { source: "copilot" });
          settle(
            ["Applied edit to ", named(proposed.path, ".")],
            `(The writer applied this edit — "${proposed.path}" is now saved with the new contents.)`,
          );
          actions.remove();
          await deps.tabs.openSpacePath(proposed.path);
        } catch (error) {
          if (error instanceof SaveConflictError) {
            actions.remove();
            await reviewChanged(proposed, { label, keepCard, diff });
            return;
          }
          acceptButton.disabled = false;
          rejectButton.disabled = false;
          window.alert(error instanceof Error ? error.message : "Failed to apply the edit.");
        }
      })();
    });

    rejectButton.addEventListener("click", () => {
      settle(
        ["Edit not applied: ", named(proposed.path, ".")],
        `(The writer declined the proposed edit to "${proposed.path}".)`,
      );
      actions.remove();
    });

    actions.appendChild(acceptButton);
    actions.appendChild(rejectButton);
    el.appendChild(actions);

    append(thread, el);
  }

  // Apply found the file changed since the copilot read it, so the edit is
  // drawn over the file's new text, where it moves with the writer's own
  // edits, rather than written over them. A Flow or Table isn't opened: its
  // pane would hold the copilot off the file for a second try.
  async function reviewChanged(
    edit: ProposedFileEdit,
    card: { label: HTMLElement; keepCard: (text: ChatSentence, note?: string) => void; diff: HTMLElement },
  ): Promise<void> {
    const settle = (text: ChatSentence, note?: string) => {
      card.label.replaceChildren(...drawn(text));
      card.keepCard(text, note);
    };
    const changed: ChatSentence = [named(edit.path), " changed since the copilot read it"];
    let shown: number | undefined;
    if (!isFlowFile(edit.path) && !isTableFile(edit.path)) {
      await deps.tabs.openSpacePath(edit.path);
      shown = deps.proposeEdit(edit, (outcome) => {
        const { label, note } = describeOutcome(edit.path, outcome);
        settle(label, note);
      });
    }
    if (shown === undefined) {
      settle(
        [...changed, ", so the edit wasn't applied."],
        `(Your edit to "${edit.path}" wasn't applied: it changed after you read it.)`,
      );
      return;
    }
    card.diff.remove();
    if (shown === 0) {
      settle(["Nothing to change in ", named(edit.path, ":"), " the proposed text matches it."]);
      return;
    }
    const count = countText(shown, "proposed change");
    card.label.replaceChildren(...drawn([...changed, `: ${count} shown in the editor.`]));
    card.keepCard([...changed, `: ${count}, not decided.`]);
  }

  // What the writer made of an inline proposal, for the card and for the
  // model's next turn. A replaced one says nothing to the model: the newer
  // proposal's own card speaks for that document now.
  function describeOutcome(path: string, outcome: ProposalOutcome): { label: ChatSentence; note?: string } {
    if (outcome.replaced) return { label: ["Replaced by a newer proposal for ", named(path, ".")] };
    const { accepted, rejected, dropped } = outcome;
    const total = accepted + rejected + dropped;
    const overrun = dropped ? ` ${dropped} ran into the writer's own edits and were dropped.` : "";
    if (accepted === total) {
      return {
        label: ["Applied the proposed changes to ", named(path, ".")],
        note: `(The writer accepted every proposed change to "${path}".)`,
      };
    }
    if (accepted === 0 && dropped === 0) {
      return {
        label: ["Proposed changes to ", named(path), " not applied."],
        note: `(The writer rejected the proposed changes to "${path}".)`,
      };
    }
    return {
      label: [`Applied ${accepted} of ${total} proposed changes to `, named(path, "."), overrun],
      note: `(The writer applied ${accepted} of the ${total} proposed changes to "${path}" and rejected ${rejected}.${overrun})`,
    };
  }

  // The copilot's edit to a document on screen, the focused one or the one
  // beside it, drawn over it in the editor where each change is decided.
  // When that document has left the screen since the turn was sent, it falls
  // back to the confirm card.
  function appendInlineProposal(thread: Thread, edit: ProposedFileEdit): void {
    const keepCard = cardKeeper(thread);
    const el = document.createElement("div");
    el.className = "card chat-message confirm";
    const label = document.createElement("div");
    el.appendChild(label);

    const shown = deps.proposeEdit(edit, (outcome) => {
      const { label: text, note } = describeOutcome(edit.path, outcome);
      label.replaceChildren(...drawn(text));
      keepCard(text, note);
    });
    if (shown === undefined) {
      appendEditConfirmCard(thread, edit);
      return;
    }
    if (shown === 0) {
      const text = ["Nothing to change in ", named(edit.path, ":"), " the proposed text matches it."];
      label.append(...drawn(text));
      keepCard(text);
    } else {
      label.append(...drawn(proposedChanges(shown, edit.path, " shown in the editor.")));
      keepCard(proposedChanges(shown, edit.path, " not decided."));
    }
    append(thread, el);
  }

  function proposedChanges(shown: number, path: string, state: string): ChatSentence {
    return [`${countText(shown, "proposed change")} to `, named(path, ","), state];
  }

  // A card with no decision left in it: what happened, said once. Its words
  // sit in one block, as a card's label does, or the card's column would set
  // a path label on a line of its own.
  function noteCard(sentence: ChatSentence): HTMLElement {
    return lookCard(...drawn(sentence));
  }

  // A note drawn from what it holds, an image the copilot looked at included.
  function lookCard(...parts: (string | Node)[]): HTMLElement {
    const el = document.createElement("div");
    el.className = "card chat-message confirm";
    const text = document.createElement("div");
    text.append(...parts);
    el.appendChild(text);
    return el;
  }

  function appendNote(thread: Thread, sentence: ChatSentence): void {
    append(thread, noteCard(sentence));
    cardKeeper(thread)(sentence);
  }

  // The sentence wrapped whole: the card lays its children out as a column,
  // so a path chip left loose would break the line.
  function failureCard(sentence: ChatSentence): HTMLElement {
    const el = document.createElement("div");
    el.className = "inline-error";
    el.setAttribute("role", "alert");
    const text = document.createElement("div");
    text.className = "inline-error-message";
    text.append(...drawn(sentence));
    el.appendChild(text);
    return el;
  }

  function appendFailure(thread: Thread, sentence: ChatSentence, note: string): void {
    append(thread, failureCard(sentence));
    cardKeeper(thread, true)(sentence, note);
  }

  // A change Editing applied as the reply arrived: what it did, its diff when
  // there is one, and an Undo. An Undo that can't be done says why in place
  // of its button; one that fails outright, or that the writer called off,
  // leaves the button to try again.
  function appendAppliedCard(
    thread: Thread,
    applied: { text: ChatSentence; note?: string },
    diff: HTMLElement | undefined,
    undo: () => Promise<{ text: ChatSentence; note?: string } | undefined>,
  ): void {
    const keepCard = cardKeeper(thread);
    const el = document.createElement("div");
    el.className = "card chat-message confirm";
    const label = document.createElement("div");
    label.append(...drawn(applied.text));
    keepCard(applied.text, applied.note);
    el.appendChild(label);
    if (diff) el.appendChild(diff);
    const actions = document.createElement("div");
    actions.className = "chat-confirm-actions";
    const undoButton = confirmButton("Undo");
    undoButton.addEventListener("click", () => {
      void (async () => {
        undoButton.disabled = true;
        try {
          const outcome = await undo();
          if (outcome === undefined) {
            undoButton.disabled = false;
            return;
          }
          label.replaceChildren(...drawn(outcome.text));
          keepCard(outcome.text, outcome.note);
          actions.remove();
        } catch (error) {
          undoButton.disabled = false;
          window.alert(error instanceof Error ? error.message : "Undo failed.");
        }
      })();
    });
    actions.appendChild(undoButton);
    el.appendChild(actions);
    append(thread, el);
  }

  // Editing: the copilot's edit to a document on screen lands at once, as
  // one edit the editor's own undo reverts too. A document that has left the
  // screen is written as a file instead; a read-only one keeps the edit as a
  // proposal, decided as any other.
  async function applyInlineEdit(thread: Thread, edit: ProposedFileEdit): Promise<void> {
    let applying = true;
    let applied: ProposalOutcome | undefined;
    const keepCard = cardKeeper(thread);
    const el = document.createElement("div");
    el.className = "card chat-message confirm";
    const label = document.createElement("div");
    el.appendChild(label);
    const shown = deps.proposeEdit(
      edit,
      (outcome) => {
        if (applying) {
          applied = outcome;
          return;
        }
        const { label: text, note } = describeOutcome(edit.path, outcome);
        label.replaceChildren(...drawn(text));
        keepCard(text, note);
      },
      true,
    );
    applying = false;
    if (shown === undefined) return applyFileEdit(thread, edit);
    if (shown === 0) {
      return appendNote(thread, ["Nothing to change in ", named(edit.path, ":"), " the copilot's text matches it."]);
    }
    if (!applied) {
      label.append(...drawn(proposedChanges(shown, edit.path, " shown in the editor.")));
      keepCard(proposedChanges(shown, edit.path, " not decided."));
      append(thread, el);
      return;
    }
    const { accepted, dropped } = applied;
    appendAppliedCard(
      thread,
      dropped
        ? {
            text: [
              `Applied ${accepted} of ${accepted + dropped} changes to `,
              named(edit.path, "."),
              " The rest ran into your own edits.",
            ],
            note: `(${dropped} of your changes to "${edit.path}" ran into the writer's own edits and weren't applied.)`,
          }
        : { text: [`Applied ${accepted === 1 ? "1 change" : `${accepted} changes`} to `, named(edit.path, ".")] },
      undefined,
      () => undoInlineEdit(edit),
    );
  }

  // Applies the reverse of the copilot's edit the way the edit was applied,
  // opening the document first if it has left the screen, so a change the
  // writer has since edited over stays theirs.
  async function undoInlineEdit(edit: ProposedFileEdit): Promise<{ text: ChatSentence; note?: string }> {
    const reverse = { ...edit, before: edit.newContent, newContent: edit.before };
    let outcome: ProposalOutcome | undefined;
    const settle = (settled: ProposalOutcome) => {
      outcome ??= settled;
    };
    let shown = deps.proposeEdit(reverse, settle, true);
    if (shown === undefined) {
      await deps.tabs.openSpacePath(edit.path);
      shown = deps.proposeEdit(reverse, settle, true);
    }
    if (shown === undefined) return { text: ["Not undone: ", named(edit.path), " couldn't be opened."] };
    if (shown === 0) return { text: ["Nothing left to undo in ", named(edit.path, ".")] };
    if (!outcome) return { text: ["The undo is shown in ", named(edit.path), " for you to accept."] };
    const note = `(The writer undid your changes to "${edit.path}".)`;
    return outcome.dropped
      ? {
          text: [
            `Undid ${outcome.accepted} of ${outcome.accepted + outcome.dropped} changes. The rest ran into your own edits.`,
          ],
          note,
        }
      : { text: ["Undid the changes to ", named(edit.path, ".")], note };
  }

  // Editing: a file that isn't open is written at once, based on the
  // revision the copilot read, so one changed since is refused rather than
  // overwritten. Undo writes the old text back on the same terms.
  async function applyFileEdit(thread: Thread, edit: ProposedFileEdit): Promise<void> {
    let revision: string;
    try {
      ({ revision } = await putFile(edit.path, edit.newContent, edit.revision, { source: "copilot" }));
    } catch (error) {
      const reason =
        error instanceof SaveConflictError
          ? "it changed after the copilot read it"
          : error instanceof Error
            ? error.message
            : "the write failed";
      return appendFailure(
        thread,
        ["The edit to ", named(edit.path), ` wasn't applied: ${reason}.`],
        `(Your edit to "${edit.path}" wasn't applied: ${reason}.)`,
      );
    }
    appendAppliedCard(
      thread,
      { text: ["Edited ", named(edit.path, ".")] },
      renderLineDiff(diffLines(edit.before, edit.newContent)),
      async () => {
        try {
          await putFile(edit.path, edit.before, revision);
        } catch (error) {
          if (error instanceof SaveConflictError) {
            return { text: ["Not undone: ", named(edit.path), " has changed since this edit."] };
          }
          throw error;
        }
        return {
          text: ["Undid the edit to ", named(edit.path, ".")],
          note: `(The writer undid your edit to "${edit.path}".)`,
        };
      },
    );
  }

  // Editing: a new entry is created at once and, with `reveal`, opened as a
  // hand-made one is. Undo moves it to the Trash, so nothing the writer
  // added to it since is lost for good.
  async function applyCreate(thread: Thread, proposed: ProposedCreate, reveal: boolean): Promise<void> {
    const displayPath = joinSpacePath(proposed.parentPath, proposed.name);
    let created: CreateEntryResponse;
    try {
      created = await postCreateEntry(
        proposed.parentPath,
        proposed.name,
        proposed.type,
        proposed.type === "file" ? proposed.content : undefined,
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : "the create failed";
      return appendFailure(
        thread,
        [named(displayPath), ` wasn't created: ${reason}.`],
        `("${displayPath}" wasn't created: ${reason}.)`,
      );
    }
    const diff =
      proposed.type === "file" && proposed.content ? renderLineDiff(diffLines("", proposed.content)) : undefined;
    appendAppliedCard(thread, { text: ["Created ", named(created.path, ".")] }, diff, async () => {
      const trashed = await deps.trashEntry(created.path);
      if (!trashed) return undefined;
      const unpublished = trashed.unpublishNote ? [` ${trashed.unpublishNote}`] : [];
      return {
        text: ["Moved ", named(created.path), " to the Trash.", ...unpublished],
        note: `(The writer undid creating "${created.path}"; it's in the Trash.)`,
      };
    });
    if (reveal) await deps.revealCreatedEntry(created);
  }

  // A reply takes a few seconds: the dots stand in for it in the meantime,
  // where its text will start, so waiting reads as "the assistant is about
  // to answer" rather than a stalled UI.
  function startWaiting(thread: Thread): void {
    waiting = { thread, stop: buildUpJuggle(typing) };
    syncTyping();
  }

  function stopWaiting(): void {
    waiting?.stop();
    waiting = undefined;
    syncTyping();
  }

  async function send(): Promise<void> {
    const { focused, beside } = deps.screen();
    const text = input.value.trim();
    if (!text) return;

    input.value = "";
    input.disabled = true;
    syncSendButton();

    const thread = showing;
    thread.reopens = false;
    append(thread, messageElement({ role: "user", content: text }));

    // The dots go as soon as either branch below has something real to show
    // in their place, rather than in `finally`, which would leave them
    // juggling beside the real reply until the whole turn had settled.
    startWaiting(thread);

    try {
      await deps.flushPendingSave();
      await thread.kept;
      const pick = deps.chatPick.request();
      const response = await postChat(focused, { chat: thread.chat, scope: thread.scope, message: text }, pick, beside);
      const { changes = [], proposedImage } = response;
      stopWaiting();
      for (const el of answerElements(response)) append(thread, el);
      // The mode the turn was sent in, not the chip's now: the model was told
      // its changes were made, so they're applied even if the chip moved, in
      // the order given. An edit to a file on screen goes over it in the
      // editor. Several new files open none: each card names its own.
      if (pick.mode === "editing") {
        for (const change of changes) {
          if (change.kind === "create") await applyCreate(thread, change, changes.length === 1);
          else await applyInlineEdit(thread, fileEdit(change));
        }
      } else {
        for (const change of changes) {
          if (change.kind === "create") appendCreateConfirmCard(thread, change);
          else appendInlineProposal(thread, fileEdit(change));
        }
      }
      if (proposedImage) appendImageCard(thread, proposedImage);
    } catch (error) {
      stopWaiting();
      const message = error instanceof Error ? error.message : "Chat request failed.";
      append(thread, createInlineError({ message, need: setupNeedOf(error) }));
    } finally {
      input.disabled = false;
      syncSendButton();
      syncNewChat();
      input.focus();
      void readChats();
    }
  }

  function syncSendButton(): void {
    sendButton.disabled = input.disabled || input.value.trim() === "";
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void send();
  });
  input.addEventListener("input", syncSendButton);
  // Enter sends and Shift+Enter breaks the line. A key that confirms an IME
  // composition is the composition's, not a send.
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    form.requestSubmit();
  });
  // The box is the field, so a click on its empty space lands in the text.
  form.addEventListener("click", (event) => {
    if (!(event.target instanceof Element) || !event.target.closest("button")) input.focus();
  });

  return { follow };
}
