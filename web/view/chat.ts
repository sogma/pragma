// The right sidebar's chat panel: the assistant conversation, plus the card
// that gates the files a turn proposes to create or edit, or in Editing mode
// reports each change made with its Undo.
// The host keeps each chat; the panel shows one per scope, and draws a kept
// one again from what the host kept, each card in its last words.
//
// It deliberately does not own the space: the turn's document and what
// happens on accept arrive as dependencies, so an accepted proposal lands
// through the same tree refresh and open a hand-driven action would.
import { agentModelOf, hasAgentModel } from "../../src/protocol/agentSetup.ts";
import type {
  AgentChatImage,
  ChatAllowance,
  ChatAttachment,
  ChatCardRow,
  ChatEntry,
  ChatLogResponse,
  ChatRecordRequestBody,
  ChatResponse,
  ChatSentence,
  ChatSummary,
  ChatTurnProgress,
  CreateEntryResponse,
  LibraryRow,
  ProposedImage,
  TurnChange,
} from "../../src/protocol/api.ts";
import { unansweredReason } from "../../src/protocol/chatUnanswered.ts";
import { isLibraryPath, isLibraryRoot, type PathRoot, parseRootedPath } from "../../src/protocol/rootedPath.ts";
import { setupNeedOf } from "../../src/protocol/setupNeed.ts";
import {
  ApiError,
  type ChatMessage,
  type FileResponse,
  fetchChat,
  fetchChats,
  fetchSkills,
  postAgentChat,
  postChat,
  postChatAllow,
  postChatRecord,
  postChatStop,
  postCloseChat,
  postDeleteChat,
  postRenameChat,
  waitChatNamed,
} from "../core/apiClient.ts";
import { agentName, CHAT_AGENTS } from "../core/chatAgents.ts";
import { agentEditorHint, type ChatScreen, chatScopeFor, outsideChatFolders } from "../core/chatContext.ts";
import { ensureLibraryPermissions, libraryRowOf, onLibraryRows } from "../core/libraries.ts";
import { type ChatImageRef, folderTitle, linkedEntry, pathTitle } from "../core/paths.ts";
import { listedAsNoScope, pathNames, readingResolvers, readingResolversIn } from "../core/spaceTree.ts";
import { timeSince } from "../lib/dateText.ts";
import { addCodeBlockCopyButtons, buildCopyButton, el, iconButton, must, setEntryIcon } from "../lib/dom.ts";
import { embeddedImageLead } from "../lib/embeddedImageMenu.ts";
import { openChipMenu } from "../lib/fileChip.ts";
import { flash } from "../lib/flash.ts";
import { createFrostHeader } from "../lib/frostHeader.ts";
import { createInlineError } from "../lib/inlineError.ts";
import { labeledPaths } from "../lib/labeledPaths.ts";
import { listenForOpens, type OpenPlace } from "../lib/openPlace.ts";
import { createPathLabel } from "../lib/pathLabel.ts";
import { type PickerMenu, togglePickerMenu } from "../lib/picker.ts";
import { randomId } from "../lib/randomId.ts";
import type { RegionEditing } from "../lib/regionLayer.ts";
import { createSinceClock, type SinceTime } from "../lib/sinceClock.ts";
import { attachSkillSuggestions } from "../lib/skillSuggestions.ts";
import { leadTextMenu } from "../lib/textMenu.ts";
import { startJuggle } from "../lib/typingJuggle.ts";
import { renderMarkdownInline } from "../markdownRender.ts";
import { installLinkPreview } from "../notePreview.ts";
import { type ChangeSet, createChangeSet, keptChangeRows, type ProposalSurface } from "../services/changeSet.ts";
import {
  type AttachmentOpen,
  attachedRow,
  libraryPropertiesButton,
  wireComposerAttachments,
} from "../services/chatAttachments.ts";
import { chatImageName, createChatImageCards } from "../services/chatImageCards.ts";
import { CHAT_ROW_MENU, type ChatList, cameFrom, chatList, contextNames, scopeIconAt } from "../services/chatList.ts";
import { createChatReviewPanel } from "../services/chatReviewPanel.ts";
import type { ChatReviews } from "../services/chatReviews.ts";
import { wireChatSuggestion } from "../services/chatSuggestion.ts";
import { turnCounts } from "../services/chatTurns.ts";
import { askedToReadRows, readPagesRow } from "../services/chatWebPages.ts";
import type { CommandContext, CommandRegistry } from "../services/commands.ts";
import type { DialogService } from "../services/dialog.ts";
import type { FormatRegistry } from "../services/formats.ts";
import type { ContextMenuService, MenuItem, MenuRegistry } from "../services/menus.ts";
import { describeUnsaved, type SaveQueueState } from "../services/saveQueue.ts";
import { rightSidebarHidden, type Setting } from "../services/settings.ts";
import type { SpaceChanges } from "../services/spaceChanges.ts";
import type { StagePreview } from "../services/stagePreview.ts";
import type { Tabs } from "../services/tabs.ts";
import type { ChatPick } from "./modelSelect.ts";

/** The menu above the text menu's items on a link in a reply: its ways to
 * open the file, or with `{ folder }`, the folder. */
export const CHAT_LINK_MENU = "chat.link";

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

// How many of the scope's chats an empty chat lists before Show all.
const RECENT_CHATS = 5;

// How many threads, of every context, the header's Threads menu lists.
const RECENT_THREADS = 10;

// The transcript's glide to a message that lands: the Find card's curve
// (--card-slide, find-card.css) over a longer run.
const GLIDE: KeyframeAnimationOptions = { duration: 300, easing: "cubic-bezier(0.22, 1, 0.36, 1)" };

export interface ChatDeps {
  /** The model, effort and mode the composer's chips name for the next turn,
   * the scope whose model they name, and the picker of an image card's model. */
  chatPick: ChatPick;
  onViewChange?: SpaceChanges["onViewChange"];
  chatAgents?: SpaceChanges["chatAgents"];
  agentModels?: SpaceChanges["agentModels"];
  agentSetup?: SpaceChanges["agentSetup"];
  openConnections?(): void;
  turns?: SpaceChanges["turns"];
  promptSuggestions: Setting<boolean>;
  /** What the user sees: what the next turn is about, and which scope's
   * chat shows. */
  screen(): ChatScreen;
  /** Settles unsaved edits so the server reads the document as it looks on
   * screen, not as it was last written. */
  flushPendingSave(): Promise<SaveQueueState | undefined>;
  reviews?: ChatReviews;
  /** Where an edit to a document on screen is drawn, to be decided there. */
  proposals: ProposalSurface;
  /** Refreshes the tree and opens the new entry there, exactly as the tree's
   * own New note flow does, so an assistant-created file arrives the same way a
   * hand-created one does. */
  revealCreatedEntry(created: CreateEntryResponse): Promise<void>;
  /** Where a file the assistant changed opens, beside the tab, a change in a
   * tab of its own, and a link in a reply, in a new tab, so the chat and what
   * it is about both stay. */
  tabs: Pick<Tabs, "openSpacePath" | "openEntry" | "openFolder" | "openEntryBeside" | "openProposal">;
  /** What a link's preview reads its file with, draws it by and opens its
   * menus and dialogs in. */
  loadFile(path: string): Promise<FileResponse>;
  formats: Pick<FormatRegistry, "get">;
  contextMenu: ContextMenuService;
  dialog: DialogService;
  menus: Pick<MenuRegistry, "register">;
  /** Moves an entry the assistant created to the Trash, for its Undo: what a
   * failed unpublish left queued, or undefined when the user kept it. */
  trashEntry(path: string): Promise<{ unpublishNote?: string } | undefined>;
  /** Shows a chat's image over the open tab, at a size the chat has no
   * room for. */
  stagePreview: Pick<StagePreview, "showFiles" | "showChatImages" | "showPictures" | "closeIfShowing">;
  /** Asks whether to trust the open space, from the `/` list's Trust space
   * row. */
  spaceTrust: { askForOpenSpace(): Promise<void> };
  /** Runs a library's Properties, from a chat its assistant may not see,
   * shows the Threads view from the Threads list, and brings the right sidebar
   * up for a chat shown from outside it. */
  commands: Pick<CommandRegistry, "run">;
  commandContext(): CommandContext;
  /** Kept current with the chats this panel knows of, for the Threads view:
   * the app's own, unless a test hands in another. */
  list?: ChatList;
}

/** The chat, kept on the scope the screen calls for. */
export interface Chat {
  /** Shows the chat of the scope the screen now calls for. */
  follow(): void;
  /** Shows a chat of the space's, which stays whatever the tabs show,
   * bringing the right sidebar up. */
  open(chat: Pick<ChatSummary, "id" | "scope">): Promise<void>;
  /** Shows a new chat ready to type in, in `scope`, held as an opened one is;
   * with none, where New thread starts one. Brings the right sidebar up. */
  start(scope?: string): void;
  /** Reads the space's chats again, for one kept by another window or the
   * phone. Settles once the list has them, or the read failed. */
  refresh(): Promise<void>;
  /** Closes a kept chat, or reopens it with `closed` false. */
  close(chat: Pick<ChatSummary, "id" | "scope">, closed: boolean): Promise<void>;
}

// One chat of a scope. A turn keeps the chat it was sent from: its reply,
// its cards and the notes on what the user decided, in a card or in the
// editor, land there, whichever chat shows by then.
interface Thread {
  // Where the host places the chat, which a turn or a gone folder can change.
  scope: string;
  // A thread can be listed under a parent without gaining access to it.
  readScope?: string;
  readonly chat: string;
  agent?: ChatSummary["agent"];
  agentModel?: string;
  model?: string;
  // A draft keeps the destination the user saw while typing, even if
  // another window picks a different default.
  initial?: string;
  picked?: boolean;
  // The agent of the thread it was started from, taken if the project turns
  // out to have no default once its settings load.
  carried?: { agent: ChatSummary["agent"]; agentModel?: string };
  bound: boolean;
  savedEntries: number;
  catchingUp?: { retry?: HTMLElement };
  // Kept whole while another chat shows, so its cards' buttons still work.
  readonly transcript: HTMLDivElement;
  scrollTop: number;
  // Its writes to the host, one after another, so a card's words are kept
  // before the next turn reads the chat.
  kept: Promise<void>;
  // A scope's first chat this session, which gives way to the scope's latest
  // kept chat unless something lands in it first.
  reopens: boolean | "loading";
  // Whether the user sent from it or picked it, so it stays whatever the
  // tabs show.
  held: boolean;
  // Its turns' change cards, whose open tabs learn when the chat is deleted.
  readonly changeSets: ChangeSet[];
  // The folders the user let it change besides its own, as the host last
  // said.
  allowed: ChatAllowance[];
}

function newThread(scope: string, reopens = false): Thread {
  const transcript = document.createElement("div");
  transcript.className = "chat-thread";
  return {
    scope,
    chat: randomId(),
    bound: false,
    savedEntries: 0,
    transcript,
    scrollTop: 0,
    kept: Promise.resolve(),
    reopens,
    held: false,
    changeSets: [],
    allowed: [],
  };
}

export function wireChat(deps: ChatDeps): Chat {
  const messages = must<HTMLDivElement>("#chat-messages");
  const form = must<HTMLFormElement>("#chat-form");
  const input = must<HTMLTextAreaElement>("#chat-input");
  const sendButton = must<HTMLButtonElement>("#chat-send");
  const typing = must<HTMLElement>("#chat-typing");
  const attachedChips = el("div", "chat-attached");
  const attachedNote = el("div", "caption chat-attached-note");
  attachedChips.hidden = true;
  attachedNote.hidden = true;
  input.before(attachedChips, attachedNote);
  // Every image the chat shows, made or attached, each once in the order it
  // first shows, for the arrows to step through. Each picture is seen in the
  // chat's scope, whatever tab is focused. The one going with the turn, when
  // opened from its chip, takes its regions there.
  //
  // The preview leaves the chat in view, so a click on what it already shows
  // closes it, as Space does there; a click on anything else shows that.
  const preview = deps.stagePreview;
  const openChatImage = (image: ChatImageRef, regions?: RegionEditing) => {
    if (preview.closeIfShowing(image)) return;
    const shown = messages.querySelectorAll<HTMLElement>(".chat-image, .chat-attached.sent [data-image]");
    const names = [...new Set([...shown].map((each) => each.dataset.image ?? ""))];
    if (!names.includes(image.name)) names.splice(0, names.length, image.name);
    preview.showChatImages(
      names.map((name) => ({ chat: image.chat, name })),
      names.indexOf(image.name),
      showing.scope,
      (index) => (names[index] === image.name ? regions : undefined),
    );
  };
  const openAttached: AttachmentOpen = {
    chatImage: openChatImage,
    entry: (path, regions) => {
      if (!preview.closeIfShowing({ path })) preview.showFiles([path], 0, showing.scope, () => regions);
    },
    pictures: (pictures, index, regions) => {
      if (!preview.closeIfShowing({ url: pictures[index]?.url ?? "" })) {
        preview.showPictures(pictures, index, showing.scope, regions);
      }
    },
    library: openLibraryProperties,
    menu: (at, target) => openChipMenu(deps.contextMenu, at, target),
  };
  const sandboxChat = () => !!showing.agent || !!deps.reviews?.enabled();
  const attachments = wireComposerAttachments(
    form,
    input,
    attachedChips,
    attachedNote,
    () => showing.chat,
    openAttached,
    () => form.getBoundingClientRect(),
    () => ({ agent: showing.agent && agentName(showing.agent), sandbox: !!deps.reviews?.enabled() }),
  );
  const atEnd = (height = messages.clientHeight) => messages.scrollHeight - height - messages.scrollTop <= 1;
  function keepEnd(following: boolean) {
    if (glide) glide.to = messages.scrollHeight - messages.clientHeight;
    else if (following) messages.scrollTop = messages.scrollHeight;
  }
  const suggestion = wireChatSuggestion(form, input, deps.promptSuggestions, attachments.empty, (showHint) => {
    const following = atEnd();
    showHint();
    keepEnd(following);
  });

  // A library's chat whose assistant may not see that library: the composer
  // gives way to a line saying so, beside the way to change it. The server
  // refuses such a turn anyway.
  const unseen = el("div", "chat-unseen");
  const propertiesButton = libraryPropertiesButton(() => {
    const row = unseenLibrary();
    if (row) openLibraryProperties(row);
  });
  unseen.append(el("span", "", "The assistant can't see this library."), propertiesButton);
  form.before(unseen);
  const model = must<HTMLButtonElement>("#chat-model-button", form);
  const unavailable = el("div", "chat-unseen chat-agent-unavailable");
  const reason = el("span");
  const manage = iconButton("chat-agent-settings", "Manage AI Models");
  manage.addEventListener("click", () => deps.openConnections?.());
  unavailable.append(reason, manage);
  form.before(unavailable);

  function offeredAgents(thread: Thread) {
    const offered = deps.chatAgents?.get();
    if (isLibraryPath(thread.scope)) return;
    if ((thread.bound || thread.picked) && thread.agent && !offered?.includes(thread.agent)) return;
    return offered;
  }

  function followsDefault(thread: Thread) {
    return !thread.bound && !thread.picked && !isLibraryPath(thread.scope);
  }

  function applyDefault(thread: Thread) {
    if (!followsDefault(thread)) return;
    const next = deps.chatPick.defaultFor(thread.scope);
    if (next === undefined || thread.initial === next) return;
    if (thread.initial !== undefined && (input.value || input.disabled || !attachments.empty())) return;
    thread.initial = next;
    const agent = next ? agentModelOf(next) : thread.carried;
    thread.agent = agent?.agent;
    thread.agentModel = agent?.agentModel;
    if (!next && agent) thread.picked = true;
  }

  function awaitingDefault() {
    return followsDefault(showing) && showing.initial === undefined;
  }

  function followModels(draft: Thread): void {
    const offered = offeredAgents(draft);
    const selected = draft.agent;
    const agentModels = deps.agentModels?.get();
    const agentModel = draft.agentModel;
    const stored = draft.model;
    const current = () =>
      showing === draft &&
      !input.disabled &&
      draft.agent === selected &&
      draft.model === stored &&
      offeredAgents(draft) === offered &&
      draft.agentModel === agentModel &&
      deps.agentModels?.get() === agentModels;
    deps.chatPick.follow(draft.scope, {
      available: offered ?? [],
      agent: selected,
      model: stored,
      initial: followsDefault(draft) ? draft.initial : undefined,
      agentModels,
      agentModel,
      sandbox: deps.reviews?.enabled,
      async choose(value, commit, model, followDefault) {
        if (!current() || (value && !offered?.includes(value)) || followDefault?.() === false) return;
        // An existing thread keeps its transcript and billing route. A
        // provider choice must wait for the new thread too.
        if (draft.bound && value !== selected) {
          const target = value ? agentName(value) : "built-in chat";
          const confirmed = await deps.dialog.confirm({
            title: `Start a new thread with ${target}?`,
            message: "Your current thread stays separate. Any unsent message moves to the new thread.",
            confirmLabel: "Start new thread",
          });
          if (!confirmed || !current() || followDefault?.() === false) return;
          start(value && isLibraryPath(newChatScope()) ? draft.scope : undefined);
        }
        showing.reopens = false;
        showing.picked = !followDefault;
        showing.initial = undefined;
        showing.model = undefined;
        showing.agent = value;
        showing.agentModel = model;
        suggestion.dismiss();
        attachments.say("");
        commit?.();
        renderHeader();
        syncSendButton();
        input.focus();
      },
    });
  }
  function unseenLibrary(): LibraryRow | undefined {
    let root: PathRoot;
    try {
      root = parseRootedPath(showing.scope).root;
    } catch {
      return undefined;
    }
    const row = isLibraryRoot(root) ? libraryRowOf(root.library) : undefined;
    return row?.assistant === "none" ? row : undefined;
  }
  function syncComposer(): void {
    applyDefault(showing);
    const row = unseenLibrary();
    const selected = showing.agent && CHAT_AGENTS[showing.agent];
    model.disabled = input.disabled;
    followModels(showing);
    input.setAttribute("aria-label", selected ? `Message ${selected.name}` : "Message the assistant");
    const disconnected = showing.agent && !deps.chatAgents?.get().includes(showing.agent);
    const blocked = !offeredAgents(showing);
    unavailable.hidden = !selected || (!blocked && !disconnected) || waiting?.thread === showing;
    if (selected && !unavailable.hidden) {
      const where = isLibraryPath(showing.scope) ? "in a library" : "on this host";
      reason.textContent = blocked
        ? `${selected.name} (${selected.billing}) is unavailable ${where}. Start a new thread to choose another model.`
        : `Connect ${selected.name} (${selected.billing}) in AI Models or choose another model.`;
    }
    manage.hidden = !deps.agentSetup?.get() || !deps.openConnections;
    unseen.hidden = row === undefined;
    form.hidden = row !== undefined || (blocked && !unavailable.hidden);
    if (form.hidden) suggestion.dismiss();
    syncScopeNotice();
  }
  function openLibraryProperties(row: LibraryRow): void {
    void deps.commands.run("library.assistant", deps.commandContext(), { kind: "library", ...row });
  }

  const header = createFrostHeader(messages, "chat-header");
  const scopeLabel = document.createElement("span");
  scopeLabel.className = "chat-scope";
  const scopeIcon = document.createElement("span");
  const scopeName = document.createElement("span");
  scopeName.className = "chat-scope-name";
  scopeLabel.append(scopeIcon, scopeName);
  // The chat's title after its scope's name, once it has one.
  const chatTitle = el("span", "chat-title");
  const titleSeparator = el("span", "chat-title-separator");
  titleSeparator.textContent = "/";
  titleSeparator.setAttribute("aria-hidden", "true");
  const titleText = el("span", "chat-title-text");
  chatTitle.append(titleSeparator, titleText);
  const chatsButton = document.createElement("button");
  chatsButton.type = "button";
  chatsButton.className = "icon-button chat-list";
  chatsButton.setAttribute("aria-label", "Threads");
  const chatsIcon = document.createElement("span");
  chatsIcon.className = "chat-list-icon";
  chatsIcon.setAttribute("aria-hidden", "true");
  chatsButton.append(chatsIcon);
  const newChatButton = document.createElement("button");
  newChatButton.type = "button";
  newChatButton.className = "icon-button chat-new";
  newChatButton.setAttribute("aria-label", "New thread");
  const newChatIcon = document.createElement("span");
  newChatIcon.className = "chat-new-icon";
  newChatIcon.setAttribute("aria-hidden", "true");
  newChatButton.append(newChatIcon);
  // A line under the rest, while the chat may change folders besides its own.
  const allowedLine = el("div", "chat-allowed");
  header.append(scopeLabel, chatTitle, chatsButton, newChatButton, allowedLine);

  // An empty chat's list of the scope's latest chats, under the transcript.
  const recent = document.createElement("div");
  recent.className = "chat-recent";
  // Each recent thread by how long ago it last moved, counting up while shown.
  const recentClock = createSinceClock(() => recent.isConnected && !recent.hidden);

  const imageCards = createChatImageCards({
    reviews: deps.reviews,
    imageModel: deps.chatPick.imageModel,
    nameModel: deps.chatPick.nameImageModel,
    contextMenu: deps.contextMenu,
    drawn,
    open: openChatImage,
    openFiles: (paths, index) => {
      if (!preview.closeIfShowing({ path: paths[index] ?? "" })) preview.showFiles(paths, index, showing.scope);
    },
  });

  // The chat each scope shows, and every chat shown this session by id, so
  // one opened again is the same one, its turn still landing there.
  const threads = new Map<string, Thread>();
  const opened = new Map<string, Thread>();
  let view = 0;
  let preparingImages: AbortController | undefined;
  // The space's kept chats, newest first, as last read.
  let chats: ChatSummary[] | undefined;
  let listing: Promise<ChatSummary[]> | undefined;
  const knownChats = deps.list ?? chatList;
  // Until the screen is first read, the space's own chat.
  let showing = threadOf("");
  // The transcript's glide to its end while one runs.
  let glide: { clock: Animation; to: number; frame: number } | undefined;
  let waiting: { thread: Thread; controller?: AbortController; draft?: string } | undefined;
  // The dots belong to the visible thread, which may be running in another
  // window. Keep one animation across polls and changes of phase.
  let stopJuggle: (() => void) | undefined;
  messages.replaceChildren(showing.transcript, recent);
  knownChats.setShowing(showing.chat);
  if (deps.reviews) {
    // Review rows can arrive after the reply and shrink its viewport.
    // Follow the last message only if the reader was already there.
    if (typeof ResizeObserver === "function") {
      let height = messages.clientHeight;
      new ResizeObserver(() => {
        keepEnd(atEnd(height));
        height = messages.clientHeight;
      }).observe(messages);
    }
    form.before(
      createChatReviewPanel({
        reviews: deps.reviews,
        turns: deps.turns,
        agentName: () => agentName(showing.agent),
        list: knownChats,
        dialog: deps.dialog,
        flushPendingSave: deps.flushPendingSave,
        async openThread(id) {
          bringUp();
          const scope = opened.get(id)?.scope ?? chats?.find((chat) => chat.id === id)?.scope ?? "";
          await openKept({ id, scope });
        },
      }),
    );
  }
  const status = must<HTMLElement>("#chat-messages-end");
  const progress = el("div", "caption chat-turn-progress");
  progress.setAttribute("role", "status");
  status.append(progress);
  progress.hidden = true;
  const scopeNotice = el("div", "chat-scope-notice");
  const scopeText = el("span", "caption", "This thread can’t access the active tab.");
  scopeText.setAttribute("role", "status");
  const newHere = el("button", "btn", "New thread");
  newHere.type = "button";
  newHere.addEventListener("click", () => start());
  scopeNotice.append(scopeText, newHere);
  form.before(scopeNotice);
  deps.reviews?.subscribe(syncScopeNotice);
  const stops = new Map<string, "pending" | "failed">();
  let observerStop: { turn: string; button: HTMLButtonElement } | undefined;
  let previousTurns: ReadonlyMap<string, ChatTurnProgress> = new Map();
  deps.turns?.subscribe((turns) => {
    for (const [id, previous] of previousTurns) {
      if (turns.get(id)?.turn !== previous.turn) stops.delete(previous.turn);
      if (turns.has(id) || waiting?.thread.chat === id) continue;
      const thread = opened.get(id);
      if (thread?.agent) void catchUp(thread);
    }
    previousTurns = turns;
    syncTyping();
  });
  deps.turns?.onResume((previous) => {
    // A whole turn can fall between two idle polls. Observed turns and
    // owners already have their own final read.
    if (previous.has(showing.chat) || threadBusy() || waiting?.thread === showing) return;
    if (showing.agent && showing.bound) void catchUp(showing, "resume");
    else if (deps.chatAgents?.get().length) void readChats();
  });
  renderHeader();
  deps.agentSetup?.subscribe(syncComposer);
  deps.onViewChange?.(() => {
    view++;
    preparingImages?.abort();
    deps.contextMenu.close();
    if (waiting?.draft) input.value = waiting.draft;
    waiting?.controller?.abort();
    waiting = undefined;
    input.disabled = false;
    attachments.clear();
    for (const thread of opened.values()) {
      deps.turns?.observe(thread.chat);
      for (const set of thread.changeSets) set.close();
    }
    threads.clear();
    opened.clear();
    chats = undefined;
    knownChats.reset();
    show(newThread(showing.scope));
    void readChats();
  });
  function refreshAgentChoices() {
    if (deps.contextMenu.isOpen(model)) deps.contextMenu.close();
    syncComposer();
    syncNewChat();
    syncTyping();
  }
  deps.chatAgents?.subscribe(refreshAgentChoices);
  deps.agentModels?.subscribe(refreshAgentChoices);
  deps.chatPick.onDefaultChange(refreshAgentChoices);
  onLibraryRows(syncComposer);
  void ensureLibraryPermissions();
  void readChats();
  void reopenLatest(showing);

  function threadOf(scope: string): Thread {
    const thread = threads.get(scope) ?? newThread(scope, true);
    threads.set(scope, thread);
    opened.set(thread.chat, thread);
    return thread;
  }

  function observeOwner(thread: Thread, log: ChatLogResponse) {
    if (!thread.agent) return;
    const recheck = () => {
      if (!thread.catchingUp && opened.get(thread.chat) === thread && waiting?.thread !== thread)
        void catchUp(thread, "owner");
    };
    deps.turns?.observe(thread.chat, log.agentBusy ? recheck : undefined);
  }

  // The other window owns the request. Refresh only the persisted messages,
  // leaving this window's draft, focus and thread selection in place.
  async function catchUp(thread: Thread, reason?: "owner" | "conflict" | "resume") {
    const ticket: NonNullable<Thread["catchingUp"]> = {};
    thread.catchingUp?.retry?.remove();
    thread.catchingUp = ticket;
    const end = thread === showing && atEnd() ? messages.scrollTop : undefined;
    const current = () =>
      thread.catchingUp === ticket && !deps.turns?.get(thread.chat) && opened.get(thread.chat) === thread;
    let log: ChatLogResponse | undefined;
    try {
      log = await fetchChat(thread.chat);
    } catch (error) {
      // A missed poll must not strand a busy thread behind a Retry button.
      if (!current()) return;
      if (reason === "resume" && error instanceof ApiError && error.status === 404) {
        thread.catchingUp = undefined;
        void readChats();
        return;
      }
      if (deps.turns?.busy(thread.chat) && (!(error instanceof ApiError) || error.status >= 500)) {
        thread.catchingUp = undefined;
        return;
      }
    }
    if (!current()) return;
    // A different thread can be using the same login. Keep that error
    // visible unless the host confirms this thread has an owner.
    if (reason === "conflict" && !log?.agentBusy) {
      thread.catchingUp = undefined;
      return;
    }
    if (!log || log.chat.id !== thread.chat || log.chat.agent !== thread.agent) {
      const error = createInlineError({ message: `Couldn’t load the latest reply from ${agentName(thread.agent)}.` });
      const retry = el("button", "btn", "Retry");
      retry.type = "button";
      retry.addEventListener("click", () => {
        error.remove();
        if (current()) void catchUp(thread, reason);
      });
      error.append(retry);
      ticket.retry = error;
      append(thread, error);
      return;
    }
    thread.catchingUp = undefined;
    if (reason === "owner" && log.agentBusy && log.entries.length === thread.savedEntries) return;
    observeOwner(thread, log);
    void readChats();
    // A refusal before the turn was saved exists only in this window.
    // An idle check with no new entries must leave that feedback intact.
    if (reason === "resume" && log.entries.length === thread.savedEntries) return;
    if (log.entries.length > thread.savedEntries && thread.agentModel !== log.chat.agentModel) {
      thread.agentModel = log.chat.agentModel;
      if (thread === showing) refreshAgentChoices();
    }
    thread.savedEntries = log.entries.length;
    const following = thread === showing && (atEnd() || messages.scrollTop === end);
    thread.transcript.replaceChildren(...log.entries.flatMap((entry) => entryElements(log.chat, entry)));
    if (thread !== showing) knownChats.markUnread(thread.chat);
    else if (following) glideToEnd();
  }

  function show(thread: Thread): void {
    if (thread !== showing) {
      suggestion.dismiss();
      if (deps.contextMenu.isOpen(model)) deps.contextMenu.close();
    }
    // A glide cut short by the switch leaves its chat where it was going.
    if (glide) messages.scrollTop = glide.to;
    stopGlide();
    showing.scrollTop = messages.scrollTop;
    // Another scope's list is read again: a folder deleted or moved since
    // has taken its chats elsewhere.
    if (thread.scope !== showing.scope) void readChats();
    showing = thread;
    threads.set(thread.scope, thread);
    opened.set(thread.chat, thread);
    knownChats.setShowing(thread.chat);
    messages.replaceChildren(thread.transcript, recent);
    messages.scrollTop = thread.scrollTop;
    renderHeader();
    renderRecent();
    syncTyping();
    if (thread.reopens === true) void reopenLatest(thread);
  }

  function readChats(): Promise<ChatSummary[]> {
    const request = fetchChats()
      .then((list) => {
        if (listing !== request) return [];
        chats = list;
        knownChats.setChats(list);
        // A move or a deleted folder changes what an allowance covers.
        for (const chat of list) {
          const thread = opened.get(chat.id);
          if (thread) {
            thread.allowed = chat.allowed ?? [];
            thread.readScope = chat.formerScope ?? chat.scope;
          }
        }
        renderHeader();
        renderRecent();
        return list;
      })
      .catch(() => chats ?? []);
    listing = request;
    return request;
  }

  // A closed chat is listed only in the Threads view's Closed section.
  const scopeChats = (scope: string) =>
    (chats ?? []).filter((chat) => chat.scope === scope && chat.closed === undefined);

  // The scope's latest kept chat takes the place of its first one, once read,
  // unless the user has started that one or moved on by then. A chat placed
  // here from a folder gone since is listed, never reopened.
  async function reopenLatest(thread: Thread): Promise<void> {
    thread.reopens = "loading";
    const latest = (chats ?? (await (listing ?? readChats()))).find(
      (chat) => chat.scope === thread.scope && chat.formerScope === undefined && chat.closed === undefined,
    );
    const log = thread.reopens && latest && (await fetchChat(latest.id).catch(() => undefined));
    if (!thread.reopens) return;
    thread.reopens = false;
    if (!log || thread.transcript.childElementCount > 0 || threads.get(thread.scope) !== thread) return;
    if (showing === thread && !attachments.empty()) return;
    const reopened = restored(log);
    if (showing === thread) show(reopened);
    else threads.set(reopened.scope, reopened);
  }

  // A kept chat drawn again: each card in its last words, with no buttons.
  function restored(log: ChatLogResponse): Thread {
    const { chat, entries } = log;
    const transcript = document.createElement("div");
    transcript.className = "chat-thread";
    transcript.append(...entries.flatMap((entry) => entryElements(chat, entry)));
    // Past the end, which the browser takes as the end.
    const thread: Thread = {
      scope: chat.scope,
      readScope: chat.formerScope ?? chat.scope,
      chat: chat.id,
      agent: chat.agent,
      agentModel: chat.agentModel,
      model: chat.model,
      bound: true,
      savedEntries: entries.length,
      transcript,
      scrollTop: Number.MAX_SAFE_INTEGER,
      kept: Promise.resolve(),
      reopens: false,
      held: false,
      changeSets: [],
      allowed: chat.allowed ?? [],
    };
    observeOwner(thread, log);
    return thread;
  }

  function entryElements(chat: ChatSummary, entry: ChatEntry): HTMLElement[] {
    switch (entry.kind) {
      case "asked": {
        const question = userMessage(chat.id, entry.text, entry.attached ?? []);
        return entry.interrupted
          ? [
              question,
              noteCard(["This turn was interrupted. Review any pending changes before sending another prompt."]),
            ]
          : [question];
      }
      case "answered":
        return answerElements(entry);
      case "failed":
        return [createInlineError({ message: entry.message, need: entry.need })];
      case "card":
        if (entry.images) return [imageCards.kept({ chat: chat.id, scope: chat.scope }, entry.text, entry.images)];
        if (entry.rows) return [keptChangeCard(entry.text, entry.rows)];
        return [entry.failure ? failureCard(entry.text) : noteCard(entry.text)];
    }
  }

  async function openKept(chat: Pick<ChatSummary, "id" | "scope">): Promise<void> {
    const open = opened.get(chat.id);
    if (open) {
      if (threads.get(open.scope) === open) threads.delete(open.scope);
      open.scope = chat.scope;
      open.held = true;
      show(open);
      if (open.agent && !open.catchingUp && !threadBusy() && waiting?.thread !== open) void catchUp(open);
      return follow();
    }
    const ticket = view;
    try {
      const log = await fetchChat(chat.id);
      if (ticket !== view) return;
      const picked = restored(log);
      picked.held = true;
      show(picked);
      follow();
    } catch (error) {
      if (ticket === view) window.alert(error instanceof Error ? error.message : "Couldn't open the thread.");
    }
  }

  // An empty chat lists the scope's latest chats, the rest a click away.
  function renderRecent(): void {
    const list = scopeChats(showing.scope);
    recent.hidden = showing.transcript.childElementCount > 0 || list.length === 0;
    if (recent.hidden) {
      recent.replaceChildren();
      recentClock.show([]);
      return;
    }
    const times: SinceTime[] = [];
    const heading = document.createElement("div");
    heading.className = "section-label chat-recent-heading";
    heading.textContent = "Recent threads";
    const rows = list.slice(0, RECENT_CHATS).map((chat) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "list-item chat-recent-row";
      const title = document.createElement("span");
      title.className = "list-item-title chat-recent-title";
      title.textContent = chat.title;
      const when = document.createElement("span");
      when.className = "caption chat-recent-when";
      times.push({ span: when, at: chat.updated });
      row.append(title);
      if (chat.formerScope !== undefined)
        row.append(el("span", "caption chat-recent-from", cameFrom(chat.formerScope)));
      row.append(when);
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
    recentClock.show(times);
    if (list.length > RECENT_CHATS) {
      const all = document.createElement("button");
      all.type = "button";
      all.className = "flat-button chat-recent-all";
      all.textContent = "Show all";
      all.addEventListener("click", showAllThreads);
      recent.append(all);
    }
  }

  // The Threads view, on the showing thread's context.
  function showAllThreads(): void {
    void deps.commands.run("threads.show", deps.commandContext(), { scope: showing.scope });
  }

  // The threads that moved last, whatever their context, each led by its
  // context's icon and naming it, the one showing checked, each row's
  // right-click its own menu. The Threads view lists them all by context.
  function recentThreadRows(): MenuItem[] {
    const listed = (chats ?? []).filter((chat) => chat.closed === undefined).slice(0, RECENT_THREADS);
    const names = contextNames([...new Set(listed.map((chat) => chat.scope))]);
    const { working, unread } = knownChats.get();
    const rows = listed.map((chat): MenuItem => {
      const busy = working?.chat === chat.id;
      const from = chat.formerScope === undefined ? undefined : cameFrom(chat.formerScope);
      return {
        label: chat.title,
        group: "recent",
        entryIcon: scopeIconAt(chat.scope),
        detail: [names.get(chat.scope), from, busy ? undefined : timeSince(chat.updated).text]
          .filter(Boolean)
          .join(" · "),
        mark: unread.has(chat.id) ? "Unread reply" : undefined,
        busy: busy ? "Working" : undefined,
        checked: () => showing.chat === chat.id,
        run: () => openKept(chat),
        rightClickMenu: { menu: CHAT_ROW_MENU, arg: chat },
      };
    });
    if (rows.length === 0) rows.push({ label: "No threads yet", group: "recent" });
    rows.push({ label: "All threads", group: "all", glyph: "var(--icon-threads)", run: showAllThreads });
    return rows;
  }

  const chatsMenu: PickerMenu = {
    items: recentThreadRows,
    ariaLabel: "Recent threads",
    align: "end",
    className: "chat-list-menu",
  };

  async function toggleChats(): Promise<void> {
    if (deps.contextMenu.isOpen(chatsButton)) return deps.contextMenu.close();
    await readChats();
    togglePickerMenu(deps.contextMenu, chatsButton, chatsMenu);
  }

  chatsButton.addEventListener("click", () => void toggleChats());

  async function renameKept(chat: ChatSummary): Promise<void> {
    const title = await deps.dialog.prompt({ title: "Rename thread", value: chat.title, submitLabel: "Rename" });
    if (title === null || !title.trim()) return;
    try {
      await postRenameChat(chat.id, title.trim());
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Couldn't rename the thread.");
    }
    await readChats();
  }

  // A chat showing when deleted gives way to a new one in its scope.
  async function deleteKept(chat: ChatSummary): Promise<void> {
    const confirmed = await deps.dialog.confirm({
      title: "Delete thread",
      message: `“${chat.title}” is deleted from this computer, with everything said in it and the images made in it.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!confirmed) return;
    try {
      await postDeleteChat(chat.id);
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Couldn't delete the thread.");
      return;
    }
    for (const set of opened.get(chat.id)?.changeSets ?? []) set.close();
    opened.delete(chat.id);
    deps.turns?.observe(chat.id);
    if (threads.get(chat.scope)?.chat === chat.id) {
      const fresh = newThread(chat.scope);
      if (showing.chat === chat.id) show(fresh);
      else threads.set(chat.scope, fresh);
    }
    await readChats();
  }

  // A chat closed while it is its scope's gives way to a new one there, as a
  // deleted one does, so the tabs never bring it back.
  async function closeKept(chat: Pick<ChatSummary, "id" | "scope">, closed: boolean): Promise<void> {
    try {
      await postCloseChat(chat.id, closed);
    } catch (error) {
      const fallback = closed ? "Couldn't close the thread." : "Couldn't reopen the thread.";
      window.alert(error instanceof Error ? error.message : fallback);
      return;
    }
    if (closed && threads.get(chat.scope)?.chat === chat.id) {
      const fresh = newThread(chat.scope);
      if (showing.chat === chat.id) show(fresh);
      else threads.set(chat.scope, fresh);
    }
    await readChats();
  }

  const chatOf = (arg: unknown) => arg as ChatSummary;
  deps.menus.register(CHAT_ROW_MENU, [
    { label: "Rename…", group: "edit", glyph: "var(--icon-text-cursor)", run: (_, arg) => renameKept(chatOf(arg)) },
    {
      label: "Close",
      group: "close",
      glyph: "var(--icon-archive)",
      when: (_, arg) => chatOf(arg).closed === undefined,
      run: (_, arg) => closeKept(chatOf(arg), true),
    },
    {
      label: "Reopen",
      group: "close",
      glyph: "var(--icon-archive-restore)",
      when: (_, arg) => chatOf(arg).closed !== undefined,
      run: (_, arg) => closeKept(chatOf(arg), false),
    },
    {
      label: "Delete…",
      group: "remove",
      danger: true,
      glyph: "var(--icon-trash)",
      run: (_, arg) => deleteKept(chatOf(arg)),
    },
  ]);

  function threadBusy() {
    return showing.agent && deps.turns?.busy(showing.chat);
  }

  function syncObserverStop(target: ChatTurnProgress | undefined, stopping: boolean) {
    if (observerStop && observerStop.turn !== target?.turn) {
      observerStop.button.remove();
      observerStop = undefined;
    }
    if (!target) return;
    const { chat, turn } = target;
    if (!observerStop) {
      // Bind the click to the rendered turn. A poll can replace it
      // between a pointer press and the click reaching the panel.
      const button = el("button", "btn chat-turn-stop", "Stop");
      button.type = "button";
      button.setAttribute("aria-label", `Stop ${agentName(showing.agent)}`);
      button.addEventListener("click", async () => {
        if (observerStop?.button !== button || button.disabled) return;
        stops.set(turn, "pending");
        syncTyping();
        try {
          await postChatStop({ chat, turn });
        } catch {
          if (!stops.has(turn)) return;
          stops.set(turn, "failed");
          syncTyping();
        }
        deps.reviews?.refresh();
      });
      status.append(button);
      observerStop = { turn, button };
    }
    observerStop.button.disabled = stopping;
  }

  function syncTyping(): void {
    const local = waiting?.thread === showing ? waiting : undefined;
    const stopped = local?.controller?.signal.aborted;
    // Only ACP threads can follow a turn started in another window.
    const turn = !stopped && (local || showing.agent) ? deps.turns?.get(showing.chat) : undefined;
    const observed = turn && !local && offeredAgents(showing) ? turn : undefined;
    const stop = observed && stops.get(observed.turn);
    const stopping = stop === "pending" || turn?.phase === "stopping";
    syncObserverStop(observed, stopping);
    const text = [
      stopping && `Stopping ${agentName(showing.agent)}`,
      stop === "failed" && !stopping && "Could not stop the turn. Try again.",
      turn && turnCounts(turn),
      !turn && !local && threadBusy() && "This thread is busy in another window.",
    ]
      .filter(Boolean)
      .join(" · ");
    if (progress.textContent !== text) progress.textContent = text;
    progress.hidden = !text;
    typing.hidden = (!local && !turn) || !!stopped || stopping;
    if (typing.hidden) {
      stopJuggle?.();
      stopJuggle = undefined;
    } else stopJuggle ??= startJuggle(typing);
    syncSendButton();
  }

  function follow(): void {
    const { scopes } = deps.screen();
    // Never move an unsent message into a different conversation on focus.
    const drafting = !!input.value || !attachments.empty();
    const next = chatScopeFor(showing.scope, scopes, {
      held: drafting || (showing.held && !listedAsNoScope(showing.scope)),
      bound: showing.bound,
    });
    if (next === showing.scope) {
      renderHeader();
      return;
    }
    let target = threadOf(next);
    if (!showing.bound && showing.picked && showing.agent && !isLibraryPath(next)) {
      if (target.bound || target.held) target = newThread(next);
      target.agent = showing.agent;
      target.agentModel = showing.agentModel;
      target.picked = true;
      target.model = undefined;
      target.reopens = false;
    }
    show(target);
  }

  function outsideProject(): string | undefined {
    if (form.hidden || !sandboxChat()) return;
    const { focused, scopes } = deps.screen();
    if (outsideChatFolders(focused, showing.readScope ?? showing.scope, showing.allowed)) return scopes.focused;
  }

  function syncScopeNotice(): void {
    const project = outsideProject();
    scopeNotice.hidden = project === undefined;
    if (project === undefined) return;
    newHere.dataset.tooltip = `New thread in ${folderTitle(project)}`;
    newHere.setAttribute("aria-label", newHere.dataset.tooltip);
    newHere.disabled = input.disabled;
  }

  function renderHeader(): void {
    syncComposer();
    setEntryIcon(scopeIcon, scopeIconAt(showing.scope));
    scopeName.textContent = folderTitle(showing.scope);
    if (showing.scope) scopeLabel.dataset.tooltip = showing.scope;
    else delete scopeLabel.dataset.tooltip;
    const title = chats?.find((chat) => chat.id === showing.chat)?.title ?? "";
    chatTitle.hidden = title === "";
    titleText.textContent = title;
    if (title) chatTitle.dataset.tooltip = title;
    else delete chatTitle.dataset.tooltip;
    renderAllowed();
    syncNewChat();
  }

  // "Can also change", then each folder with its take-back. One whose folder
  // is gone stays listed, covering nothing, until taken back.
  function renderAllowed(): void {
    const thread = showing;
    allowedLine.hidden = thread.allowed.length === 0;
    if (allowedLine.hidden) {
      allowedLine.replaceChildren();
      return;
    }
    const parts = thread.allowed.map(({ folder, gone }) => {
      const words = folder === "" ? "the whole space" : folderTitle(folder);
      const name = el("span", "chat-allowed-name", words);
      if (gone) {
        name.classList.add("is-gone");
        name.dataset.tooltip = `${pathTitle(folder)} is gone, so this covers nothing until it's back`;
      } else if (folder) name.dataset.tooltip = pathTitle(folder);
      const remove = iconButton(
        "chat-allowed-remove",
        `Take back ${words}`,
        `Take back: changes in ${words} wait for you again`,
      );
      remove.addEventListener("click", () => void takeBack(thread, folder));
      const part = el("span", "chat-allowed-folder");
      part.append(name, remove);
      return part;
    });
    allowedLine.replaceChildren(el("span", "chat-allowed-label", "Can also change"), ...parts);
  }

  async function allowIn(thread: Thread, folder: string): Promise<void> {
    thread.allowed = await postChatAllow(thread.chat, folder, true);
    if (thread === showing) renderHeader();
  }

  async function takeBack(thread: Thread, folder: string): Promise<void> {
    try {
      thread.allowed = await postChatAllow(thread.chat, folder, false);
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Couldn't take it back.");
      return;
    }
    if (thread === showing) renderHeader();
  }

  // Where New thread starts one: the focused tab's scope, else the chat's own.
  function newChatScope(): string {
    return deps.screen().scopes.focused ?? showing.scope;
  }

  // Offered while it would change something, a chat to clear or another
  // scope to start in, and never while a reply is on its way. Its name says
  // which scope when that is another.
  function syncNewChat(): void {
    const scope = newChatScope();
    newChatButton.disabled = input.disabled || !canStart(scope);
    newChatButton.setAttribute(
      "aria-label",
      scope === showing.scope ? "New thread" : `New thread in ${folderTitle(scope)}`,
    );
  }

  function canStart(scope: string) {
    if (scope !== showing.scope || showing.bound) return true;
    if (showing.picked) return !!showing.agent;
    return followsDefault(showing) && showing.initial !== deps.chatPick.defaultFor(scope);
  }

  // A turn still bound to the old chat lands there, out of sight. An empty
  // chat already showing in the scope is the new one. A scope named is the
  // user's pick, so its chat stays as the tabs change.
  function start(scope?: string): void {
    const where = scope ?? newChatScope();
    if (canStart(where)) {
      const thread = newThread(where);
      if (scope === undefined && showing.agent && outsideProject() === where) {
        thread.carried = { agent: showing.agent, agentModel: showing.agentModel };
      }
      show(thread);
    }
    if (scope !== undefined) showing.held = true;
    input.focus();
  }
  newChatButton.addEventListener("click", () => start());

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
  // first stood, and what the assistant is told of it. One that isn't kept
  // costs only how a reopened chat reads, never the turn.
  function keep(thread: Thread, record: Omit<ChatRecordRequestBody, "id">): void {
    thread.kept = thread.kept.then(() => postChatRecord({ id: thread.chat, ...record }).catch(() => undefined));
  }

  // A card's keeper: each call keeps the card's words as they now stand.
  function cardKeeper(thread: Thread, id: string): (text: ChatSentence, note?: string) => void {
    return (text, note) => keep(thread, { card: { id, text }, ...(note && { note }) });
  }

  // The glide's clock is an animation with no keyframes, so the browser eases
  // its progress on the same curve CSS would. A wheel or a press on the
  // transcript stops it, so it never fights the user's own scrolling.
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
      messages.scrollTop = from + (run.to - from) * progress;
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
  // items, and on an image a reply embeds, the image's, so it is left
  // uncancelled for the text menu to open.
  messages.addEventListener("contextmenu", (event) => {
    const image = embeddedImageLead(event.target);
    if (image) return leadTextMenu(event, image);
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
    area: must<HTMLElement>("#right-sidebar-chat"),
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

  // The user's message, with what it carried under its words.
  function userMessage(chat: string, text: string, attached: readonly ChatAttachment[]): HTMLElement {
    const message = messageElement({ role: "user", content: text });
    if (attached.length > 0) message.append(attachedRow(chat, attached, openAttached));
    return message;
  }

  // The assistant's replies are model-generated markdown, rendered through
  // the same renderer reading view uses, minus frontmatter handling; the
  // user's own turns stay plain text. A reply's paths are read as from a
  // document at the space root, since that is how the assistant is handed each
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

  // The reply, or why there was none, each image the assistant looked at,
  // since each one went to the model, each skill it read, each web page it
  // read and each link it asked the user for.
  function answerElements(
    answer: Pick<
      ChatResponse,
      | "reply"
      | "unanswered"
      | "lookedAt"
      | "lookedAtGallery"
      | "lookedAtChatImages"
      | "usedSkills"
      | "readPages"
      | "askedToRead"
    >,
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
    if (answer.usedSkills) {
      const words = answer.usedSkills.length === 1 ? "Used skill:" : "Used skills:";
      const names = answer.usedSkills.map((name) => el("span", "chat-skill-name", name));
      elements.push(lookCard(labeledPaths(words, names)));
    }
    if (answer.readPages) elements.push(lookCard(readPagesRow(answer.readPages)));
    if (answer.askedToRead) elements.push(lookCard(askedToReadRows(answer.askedToRead, attachLink)));
    return elements;
  }

  // An asked-for link goes into the message as text, so once sent it is the
  // user's own words, which is what lets the assistant read it.
  function attachLink(link: string): void {
    suggestion.dismiss();
    const gap = input.value === "" || /\s$/.test(input.value) ? "" : " ";
    input.value += `${gap}${link}`;
    syncSendButton();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  // The assistant's image, made only once the user generates it on the card:
  // a click spends money, so Editing shows the card too.
  function appendImageCard(thread: Thread, image: ProposedImage): void {
    const card = randomId();
    const place = { chat: thread.chat, scope: thread.scope, card, keep: cardKeeper(thread, card) };
    append(thread, imageCards.proposed(place, image));
  }

  // A turn's changes on one card. Editing writes each before the card shows,
  // so it lands saying what was made.
  async function appendChangeSet(thread: Thread, changes: TurnChange[], mode: "suggesting" | "editing"): Promise<void> {
    const card = randomId();
    const set = createChangeSet(
      {
        proposals: deps.proposals,
        revealCreatedEntry: deps.revealCreatedEntry,
        trashEntry: deps.trashEntry,
        tabs: deps.tabs,
        chatTitle: () => chats?.find((chat) => chat.id === thread.chat)?.title,
        keep: (text, rows, note) => keep(thread, { card: { id: card, text, rows }, ...(note && { note }) }),
        allow: (folder) => allowIn(thread, folder),
      },
      changes,
      mode,
    );
    thread.changeSets.push(set);
    await set.start();
    append(thread, set.element);
  }

  // A card with no decision left in it: what happened, said once. Its words
  // sit in one block, as a card's label does, or the card's column would set
  // a path label on a line of its own.
  function noteCard(sentence: ChatSentence): HTMLElement {
    return lookCard(...drawn(sentence));
  }

  function keptChangeCard(sentence: ChatSentence, rows: ChatCardRow[]): HTMLElement {
    const el = document.createElement("div");
    el.className = "card chat-message confirm chat-changes";
    const head = document.createElement("div");
    head.className = "chat-changes-head";
    head.append(...drawn(sentence));
    el.append(head, keptChangeRows(rows));
    return el;
  }

  // A note drawn from what it holds, an image the assistant looked at included.
  function lookCard(...parts: (string | Node)[]): HTMLElement {
    const el = document.createElement("div");
    el.className = "card chat-message confirm";
    const text = document.createElement("div");
    text.append(...parts);
    el.appendChild(text);
    return el;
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

  // A reply takes a few seconds: the dots stand in for it in the meantime,
  // where its text will start, so waiting reads as "the assistant is about
  // to answer" rather than a stalled UI.
  function startWaiting(thread: Thread, draft: string, controller?: AbortController): void {
    thread.catchingUp?.retry?.remove();
    thread.catchingUp = undefined;
    waiting = { thread, controller, draft };
    knownChats.setWorking({ chat: thread.chat, scope: thread.scope });
    syncTyping();
  }

  function stopWaiting({ busyElsewhere = false } = {}): void {
    if (waiting && waiting.draft === undefined && !busyElsewhere) deps.turns?.finish(waiting.thread.chat);
    waiting = undefined;
    knownChats.setWorking(undefined);
    syncTyping();
  }

  async function send(): Promise<void> {
    const draft = input.value;
    const text = draft.trim();
    if (!text || input.disabled || form.hidden || threadBusy() || awaitingDefault()) return;
    if (deps.chatPick.needsPick()) {
      model.click();
      return;
    }

    suggestion.dismiss();
    const thread = showing;
    const ticket = view;
    const wasBound = thread.bound;
    if (thread.agent && !offeredAgents(thread)?.includes(thread.agent)) return;
    // A different scope can take over the picker while a save or upload is pending.
    const turn = thread.agent
      ? {
          agent: thread.agent,
          agentModel: thread.agentModel,
          controller: new AbortController(),
          mode: deps.chatPick.mode(),
          editor: agentEditorHint(deps.screen()),
        }
      : { screen: deps.screen(), pick: deps.chatPick.request(), keepModel: thread.model !== undefined };
    if (!attachments.canSend(text)) return;
    input.disabled = true;
    model.disabled = true;
    newHere.disabled = true;
    syncSendButton();
    function showQuestion(attached: ChatAttachment[]) {
      input.value = "";
      if (agentImages) attachedChips.hidden = true;
      else attachments.clear();
      thread.reopens = false;
      thread.held = true;
      const question = userMessage(thread.chat, text, attached);
      append(thread, question);
      startWaiting(thread, draft, turn.controller);
      return question;
    }
    // Plain text can appear immediately. Keep chips in the composer until
    // both the upload and the save succeed so a retry can reuse them.
    let attached: ChatAttachment[] = [];
    let agentImages: AgentChatImage[] | undefined;
    let question: HTMLElement | undefined;
    try {
      if (attachments.empty()) question = showQuestion(attached);
      else if (!turn.controller) {
        attached = await attachments.sendWith(thread.chat);
        if (ticket !== view) return;
      }
      const dirty = await deps.flushPendingSave();
      if (dirty) throw new Error(describeUnsaved(dirty, "sending this message"));
      await thread.kept;
      if (ticket !== view) return;
      if (turn.controller && turn.agentModel && !hasAgentModel(deps.agentModels?.get()?.[turn.agent], turn.agentModel))
        throw new Error("This model is unavailable. Choose another model before sending.");
      if (turn.controller && !attachments.empty()) {
        preparingImages = turn.controller;
        agentImages = await attachments.agentImages(
          { chat: thread.chat, scope: thread.scope, agent: turn.agent },
          turn.controller.signal,
        );
        if (ticket !== view) return;
      }
    } catch (error) {
      if (ticket !== view) return;
      if (question) {
        stopWaiting();
        question.remove();
        input.value = draft;
        void readChats();
      }
      attachments.say(error instanceof Error ? error.message : "Couldn't send the message.");
      input.disabled = false;
      syncComposer();
      syncSendButton();
      syncNewChat();
      input.focus();
      return;
    } finally {
      if (preparingImages === turn.controller) preparingImages = undefined;
    }
    question ??= showQuestion(attached);
    thread.bound = true;
    if (waiting) waiting.draft = undefined;

    function restoreDraft() {
      if (showing !== thread || input.value) return false;
      question?.remove();
      input.value = draft;
      thread.bound = wasBound;
      if (agentImages) attachedChips.hidden = false;
      return true;
    }

    // The dots go as soon as either branch below has something real to show
    // in their place, rather than in `finally`, which would leave them
    // juggling beside the real reply until the whole turn had settled.
    let suggestionId: string | undefined;

    try {
      if (turn.controller) {
        turn.controller.signal.throwIfAborted();
        if (!offeredAgents(thread)?.includes(turn.agent)) {
          stopWaiting();
          if (!restoreDraft())
            append(thread, noteCard([`${agentName(turn.agent)} became unavailable before sending.`]));
          return;
        }
        const response = await postAgentChat(
          {
            chat: thread.chat,
            scope: thread.scope,
            message: text,
            mode: turn.mode,
            agent: turn.agent,
            ...(agentImages && { agentImages }),
            ...(turn.agentModel && { agentModel: turn.agentModel }),
            ...(turn.editor && { editor: turn.editor }),
          },
          turn.controller.signal,
        );
        if (ticket !== view) return;
        if (response.attached?.length) question.append(attachedRow(thread.chat, response.attached, openAttached));
        thread.savedEntries += 2;
        stopWaiting();
        for (const el of answerElements(response)) append(thread, el);
        return;
      }
      const { pick } = turn;
      const response = await postChat(
        turn.screen.focused,
        {
          chat: thread.chat,
          scope: thread.scope,
          message: text,
          ...(attached.length > 0 && { attached }),
          ...(turn.keepModel && { keepModel: true }),
        },
        pick,
        turn.screen.beside,
      );
      if (ticket !== view) return;
      const { changes = [], proposedImage } = response;
      stopWaiting();
      for (const el of answerElements(response)) append(thread, el);
      // The mode the turn was sent in, not the chip's now: the model was told
      // its changes were made, so they're applied even if the chip moved.
      if (changes.length > 0)
        await appendChangeSet(thread, changes, pick.mode === "editing" ? "editing" : "suggesting");
      if (proposedImage) appendImageCard(thread, proposedImage);
      suggestionId = response.suggestionId;
    } catch (error) {
      if (ticket !== view) return;
      // A send can race the first poll that sees another window's turn.
      // Leave that turn active and return the unsent text to this draft.
      const conflict = turn.controller && error instanceof ApiError && error.status === 409 ? error.body : undefined;
      const busyElsewhere = conflict?.threadBusy === true;
      stopWaiting({ busyElsewhere });
      const rejected =
        agentImages && error instanceof ApiError && (error.status === 403 || error.body?.imageRejected === true);
      if ((busyElsewhere || conflict?.modelUnavailable === true || rejected) && restoreDraft()) {
        if (busyElsewhere && wasBound && !threadBusy()) void catchUp(thread, "conflict");
      }
      if (turn.controller?.signal.aborted) {
        append(thread, noteCard([`${agentName(turn.agent)} stopped.`]));
        return;
      }
      const message = error instanceof Error ? error.message : "Chat request failed.";
      append(thread, createInlineError({ message, need: setupNeedOf(error) }));
    } finally {
      if (ticket === view) {
        if (agentImages && attachedChips.hidden) attachments.clear();
        if (thread !== showing) knownChats.markUnread(thread.chat);
        if (deps.reviews?.enabled()) deps.reviews.refresh();
        input.disabled = false;
        syncComposer();
        syncSendButton();
        syncNewChat();
        input.focus();
        if (thread === showing && suggestionId) void suggestion.request(thread.chat, suggestionId);
        void readChats();
        // The model names a chat after its first reply, out of the turn's way.
        if (!turn.controller)
          void waitChatNamed(thread.chat).then(
            (waited) => waited && void readChats(),
            () => undefined,
          );
      }
    }
  }

  function syncSendButton(): void {
    const stop = waiting?.thread === showing ? waiting.controller : undefined;
    sendButton.classList.toggle("chat-stop", !!stop);
    sendButton.setAttribute("aria-label", stop ? `Stop ${agentName(showing.agent)}` : "Send");
    sendButton.disabled = stop
      ? stop.signal.aborted
      : input.disabled || awaitingDefault() || !!threadBusy() || input.value.trim() === "";
  }

  sendButton.addEventListener("click", (event) => {
    if (waiting?.thread !== showing || !waiting.controller) return;
    event.preventDefault();
    waiting.controller.abort();
    syncTyping();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void send();
  });
  input.addEventListener("input", () => {
    showing.reopens = false;
    if (!input.value && followsDefault(showing) && showing.initial !== deps.chatPick.defaultFor(showing.scope))
      refreshAgentChoices();
    else syncSendButton();
  });
  attachSkillSuggestions(
    input,
    {
      enabled: () => !sandboxChat(),
      read: fetchSkills,
      trust: () =>
        deps.spaceTrust.askForOpenSpace().catch((error: unknown) => {
          const message = error instanceof Error ? error.message : "Couldn't trust the space.";
          append(showing, createInlineError({ message }));
        }),
    },
    () => form.getBoundingClientRect(),
  );
  // Enter sends and Shift+Enter breaks the line. A key that confirms an IME
  // composition is the composition's, not a send, and so is one the `/`
  // list, attached first, took.
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.defaultPrevented) return;
    event.preventDefault();
    form.requestSubmit();
  });
  // The box is the field, so a click on its empty space lands in the text.
  form.addEventListener("click", (event) => {
    if (!(event.target instanceof Element) || !event.target.closest('button, [role="button"]')) input.focus();
  });

  // A chat shown from outside the right sidebar, as the Threads view shows one,
  // must be seen: brought up, and its header flashed once it shows there.
  function bringUp(): void {
    if (rightSidebarHidden.get()) void deps.commands.run("rightSidebar.toggle", deps.commandContext());
  }

  return {
    follow,
    open: async (chat) => {
      bringUp();
      await openKept(chat);
      if (showing.chat === chat.id) flash(header);
    },
    start: (scope) => {
      bringUp();
      start(scope);
    },
    refresh: async () => {
      await readChats();
    },
    close: closeKept,
  };
}
