// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentModelRef } from "../../../src/protocol/agentSetup.ts";
import type { ChatMode, ChatResponse, ThreadLogResponse, ThreadSummary } from "../../../src/protocol/api.ts";
import { parseRootedPath } from "../../../src/protocol/rootedPath.ts";
import { SetupError } from "../../../src/protocol/setupNeed.ts";
import { withUsage } from "../../../src/protocol/tokenUsage.ts";
import { wikilinkFromRoot } from "../../../src/protocol/wikilink.ts";
import {
  ApiError,
  chatImageSize,
  type FileResponse,
  fetchAgentPicture,
  fetchSkills,
  fetchThread,
  fetchThreadReview,
  fetchThreads,
  postAgentChat,
  postChat,
  postChatFile,
  postChatImage,
  postChatStop,
  postChatSuggestion,
  postCloseThread,
  postCreateEntry,
  postDeleteThread,
  postPinThread,
  postRenameThread,
  postSaveChatImage,
  postThreadAllow,
  postThreadRecord,
  postThreadUndo,
  putFile,
  waitThreadNamed,
} from "../../../web/core/apiClient.ts";
import type { ChatAgent } from "../../../web/core/chatAgents.ts";
import type { ChatScreen } from "../../../web/core/chatContext.ts";
import { setLibraryPermissions } from "../../../web/core/libraries.ts";
import { CHAT_IMAGE_DRAG_TYPE, DRAGGED_ENTRY_TYPE, noteDragInFlight } from "../../../web/core/paths.ts";
import { refresh as refreshSpaceTree } from "../../../web/core/spaceTree.ts";
import type { ProposalOutcome } from "../../../web/editProposal.ts";
import { EMBEDDED_IMAGE_MENU } from "../../../web/lib/embeddedImageMenu.ts";
import { Emitter } from "../../../web/lib/emitter.ts";
import { chipRemoveOf, FILE_CHIP_MENU } from "../../../web/lib/fileChip.ts";
import { installTextMenu } from "../../../web/lib/textMenu.ts";
import type { ImageModelPick } from "../../../web/services/chatImageCards.ts";
import { saveChatImageCopy } from "../../../web/services/chatImageCopies.ts";
import { createChatTurns } from "../../../web/services/chatTurns.ts";
import { type ConfirmOptions, createDialogService } from "../../../web/services/dialog.ts";
import { createFormats } from "../../../web/services/formats.ts";
import type { MenuContribution, MenuItem } from "../../../web/services/menus.ts";
import { rightSidebarHidden, threadCollapsed } from "../../../web/services/settings.ts";
import { createStagePreview } from "../../../web/services/stagePreview.ts";
import { createThreadList, THREAD_ROW_MENU } from "../../../web/services/threadList.ts";
import { createThreadReviews } from "../../../web/services/threadReviews.ts";
import { CHAT_LINK_MENU, type Chat, type ChatDeps, wireChat } from "../../../web/view/chat.ts";
import { wireModelPickers } from "../../../web/view/modelSelect.ts";
import { fakeDrag } from "../support/drag.ts";
import { emptyModelLists } from "../support/emptyModelLists.ts";
import { chatMarkup } from "../support/settingsMarkup.ts";

// jsdom has no scrollIntoView, which an image card's new tile calls.
Element.prototype.scrollIntoView ??= () => {};

vi.mock("../../../web/services/contextPicks.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  contextChatModel: (scope: string) => project(scope),
}));

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  postChat: vi.fn(async () => ({ reply: "Noted." })),
  postAgentChat: vi.fn(),
  postChatStop: vi.fn(),
  postChatSuggestion: vi.fn(),
  postCreateEntry: vi.fn(),
  putFile: vi.fn(),
  fetchThreads: vi.fn(async () => []),
  fetchThread: vi.fn(),
  fetchThreadReview: vi.fn(),
  fetchSkills: vi.fn(async () => ({ version: "1", trusted: true, skills: [] })),
  fetchLibraries: vi.fn(async () => ({ libraries: [] })),
  postThreadRecord: vi.fn(async () => {}),
  postThreadAllow: vi.fn(async () => []),
  postThreadUndo: vi.fn(),
  postRenameThread: vi.fn(async () => {}),
  postDeleteThread: vi.fn(async () => {}),
  postCloseThread: vi.fn(async () => {}),
  postPinThread: vi.fn(async () => {}),
  postChatImage: vi.fn(),
  postChatFile: vi.fn(),
  fetchAgentPicture: vi.fn(),
  postSaveChatImage: vi.fn(),
  chatImageSize: vi.fn(async () => 2_195_937),
  waitThreadNamed: vi.fn(async () => false),
}));

// The menus the thread registers, by id.
let menus: Map<string, MenuContribution>;

// What the user sees, as a test sets it, and the thread following it.
let screen: ChatScreen;
let chat: Chat;

// An image card's model picker as the composer's hands one over: the pick a
// Generate sends, whether it must wait for one, and the model it names.
// Names a made image's model by its ref, as the pickers would with no list.
const nameImageModel = (el: HTMLElement, ref: string) => {
  el.textContent = ref;
};

function imagePicker(
  ref = "",
  needsPick = false,
  takes: ReturnType<ImageModelPick["takes"]> = undefined,
): ImageModelPick & { changed?: () => void; taking(next: ReturnType<ImageModelPick["takes"]>): void } {
  const pick = {
    button: document.createElement("button"),
    ref: () => ref,
    needsPick: () => needsPick,
    takes: () => takes,
    changed: undefined as (() => void) | undefined,
    onChange: (listener: () => void) => {
      pick.changed = listener;
    },
    taking: (next: ReturnType<ImageModelPick["takes"]>) => {
      takes = next;
      pick.changed?.();
    },
  };
  return pick;
}

function projectSettings() {
  return {
    model: new Emitter(""),
    effort: new Emitter(""),
    state: new Emitter<"ready" | "loading" | "failed">("ready"),
  };
}
const scopes = new Map<string, ReturnType<typeof projectSettings>>();
function project(scope: string) {
  const picked = scopes.get(scope) ?? projectSettings();
  scopes.set(scope, picked);
  return picked;
}

function testChatPick(mode: ChatMode = "suggesting"): ChatDeps["chatPick"] {
  return {
    mode: () => mode,
    needsPick: () => false,
    defaultFor: () => "",
    onDefaultChange: () => {},
    request: () => ({ model: "", effort: "high", mode }),
    follow: () => {},
    imageModel: () => imagePicker(),
    nameImageModel,
  };
}

// Agents that offer no models, for a test that isn't about picking one.
const fixed = { models: [], fixed: true as const };
const startedWithFlags = { "claude-code": fixed, "claude-subscription": fixed, codex: fixed };

function setup(mode: ChatMode = "suggesting", overrides: Partial<ChatDeps> & { textDefault?: Emitter<string> } = {}) {
  const { thread: panel } = chatMarkup();
  const host = document.createElement("div");
  host.id = "pane-host";
  document.body.replaceChildren(panel, host);
  screen = { focused: { view: "none" }, tabs: [], scopes: { focused: undefined, shown: [] } };
  const deps: ChatDeps = {
    promptSuggestions: new Emitter(true),
    chatPick: testChatPick(mode),
    screen: () => screen,
    flushPendingSave: async () => undefined,
    proposals: { propose: () => undefined, decideProposal: () => false, showProposalLine: () => false },
    revealCreatedEntry: vi.fn(async () => {}),
    tabs: {
      openSpacePath: vi.fn(async () => {}),
      openEntry: vi.fn(async () => {}),
      openFolder: vi.fn(async () => {}),
      openEntryBeside: vi.fn(async () => {}),
      openProposal: vi.fn(async () => {}),
    },
    loadFile: vi.fn(
      async (path: string): Promise<FileResponse> => ({
        kind: "text",
        path,
        revision: "r1",
        content: "# Note\n\nAda climbs.\n",
        documentType: "note",
        toolkits: [],
        classLinks: [],
        fields: [],
      }),
    ),
    formats: createFormats(),
    contextMenu: { open: vi.fn(), close: vi.fn(), isOpen: () => false },
    dialog: createDialogService(),
    menus: {
      register: (id, contribution) => {
        menus.set(id, contribution);
        return { dispose: () => menus.delete(id) };
      },
    },
    trashEntry: vi.fn(async () => ({})),
    stagePreview: createStagePreview({
      host: document.getElementById("pane-host") as HTMLElement,
      covers: [],
      context: () => "art",
      loadFile: vi.fn(),
      formats: createFormats(),
      contextMenu: { open: vi.fn(), close: vi.fn(), isOpen: () => false },
      dialog: createDialogService(),
      openPath: vi.fn(),
    }),
    spaceTrust: { askForOpenSpace: vi.fn(async () => {}) },
    commands: { run: vi.fn(async () => true) },
    commandContext: () => ({ tab: { kind: "empty" }, pane: undefined }),
    list: createThreadList(),
    agentModels: new Emitter(startedWithFlags),
    ...overrides,
  };
  if (deps.chatAgents) {
    const text = overrides.textDefault ?? new Emitter("local/text");
    deps.chatPick = wireModelPickers({
      spaceChanges: {
        chatAgents: deps.chatAgents,
        agentModels: deps.agentModels ?? new Emitter(undefined),
        agentSpace: new Emitter("one"),
      },
      chatComposer: document.getElementById("chat-form") as HTMLFormElement,
      settings: { chatMode: new Emitter(mode), chatImageModel: new Emitter("") },
      contextMenu: deps.contextMenu,
      openConnections: deps.openConnections ?? vi.fn(),
      modelLists: {
        ...emptyModelLists(),
        get: () => ({
          providers: [{ id: "local", label: "Local" }],
          models: [{ id: "local/text", label: "Text (Local)", provider: "local", model: "Text" }],
          defaultModel: text.get() || null,
          defaultEffort: null,
          failures: [],
        }),
        defaultOf: () => text.get(),
        subscribe: (listener) => text.subscribe(listener),
      },
    });
  }
  chat = wireChat(deps);
  return deps;
}

beforeEach(() => {
  scopes.clear();
  threadCollapsed.set(false);
  menus = new Map();
  vi.mocked(postChat).mockClear();
  vi.mocked(postAgentChat).mockReset().mockResolvedValue({ reply: "Ready for review." });
  vi.mocked(postChatStop).mockReset().mockResolvedValue(undefined);
  vi.mocked(postChatSuggestion).mockReset().mockResolvedValue(undefined);
  vi.mocked(postCreateEntry).mockReset();
  vi.mocked(putFile).mockReset();
  vi.mocked(fetchThreads).mockReset().mockResolvedValue([]);
  vi.mocked(fetchThread).mockReset();
  vi.mocked(postThreadRecord).mockClear();
  vi.mocked(postThreadAllow).mockReset().mockResolvedValue([]);
  vi.mocked(postRenameThread).mockClear();
  vi.mocked(postDeleteThread).mockClear();
  vi.mocked(postCloseThread).mockClear();
  vi.mocked(postPinThread).mockClear();
  vi.mocked(waitThreadNamed).mockReset().mockResolvedValue(false);
  vi.mocked(postChatImage).mockReset();
  vi.mocked(postChatFile).mockReset();
  vi.mocked(fetchAgentPicture).mockReset();
  vi.mocked(postSaveChatImage).mockReset();
  setup();
});

const input = () => document.querySelector("#chat-input") as HTMLTextAreaElement;
const sendButton = () => document.querySelector("#chat-send") as HTMLButtonElement;

function type(text: string): void {
  input().value = text;
  input().dispatchEvent(new Event("input"));
}

function press(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init });
  input().dispatchEvent(event);
  return event;
}

const availableAgents = (...agents: ChatAgent[]) => new Emitter<readonly ChatAgent[]>(agents);
const dots = () => document.querySelector("#chat-typing") as HTMLElement;
const turnProgress = () => document.querySelector(".chat-turn-progress") as HTMLElement;
const sweeping = () => turnProgress().classList.contains("is-live");
const observerStop = () =>
  [
    ...document.querySelectorAll<HTMLButtonElement>('#right-sidebar-chat button[aria-label^="Stop "]:not(#chat-send)'),
  ].find((button) => !button.closest("[hidden]"));
const noActivity = { listed: 0, read: 0, staged: 0, written: 0 };
const working = (thread: string, turn = "first") => ({
  thread,
  turn,
  phase: "working" as const,
  listed: 1,
  read: 2,
  staged: 1,
  written: 0,
});
const modelButton = () => document.querySelector("#chat-model-button") as HTMLButtonElement;

function modelChoices(deps: ChatDeps): MenuItem[] {
  modelButton().click();
  return vi.mocked(deps.contextMenu.open).mock.lastCall?.[0].items ?? [];
}

function modelChoice(rows: MenuItem[], label: string): MenuItem {
  const named = rows.find((row) => row.label === label);
  const item =
    named?.pill === "ACP" ? rows.find((row) => row.group === named.group && row.label === "Managed at startup") : named;
  if (!item?.run) throw new Error(`No model choice for "${label}"`);
  return item;
}

function pickModel(deps: ChatDeps, label = "Claude Code"): void {
  modelChoice(modelChoices(deps), label).run?.({} as never, undefined);
}

function withViews(overrides: Partial<ChatDeps> = {}) {
  const onViewChange = vi.fn<NonNullable<ChatDeps["onViewChange"]>>();
  const list = createThreadList();
  setup("editing", { ...overrides, onViewChange, list });
  return { list, switchView: onViewChange.mock.calls[0][0] };
}

describe("a folded thread", () => {
  const panel = () => document.querySelector("#right-sidebar-chat") as HTMLElement;
  const foldButton = () => document.querySelector(".thread-scope") as HTMLButtonElement;
  const workingMark = () => document.querySelector(".thread-working") as HTMLElement;
  const unreadMark = () => document.querySelector(".chat-header > .unread-dot") as HTMLElement;
  const folded = () => {
    expect(panel().classList.contains("thread-folded")).toBe(threadCollapsed.get());
    expect(foldButton().getAttribute("aria-expanded")).toBe(String(!threadCollapsed.get()));
    return threadCollapsed.get();
  };
  const heldReply = () => {
    const reply = Promise.withResolvers<ChatResponse>();
    vi.mocked(postChat).mockReturnValueOnce(reply.promise);
    return reply;
  };
  const sendAndFold = async (text: string) => {
    type(text);
    press({});
    await vi.waitFor(() => expect(postChat).toHaveBeenCalled());
    foldButton().click();
  };

  it("folds and opens from the button naming its scope, and starts as it was left", () => {
    expect(foldButton().getAttribute("aria-label")).toBe("Space thread");
    expect(folded()).toBe(false);
    foldButton().click();
    expect(folded()).toBe(true);
    setup();
    expect(folded()).toBe(true);
    foldButton().click();
    expect(folded()).toBe(false);
  });

  it("opens from anywhere on the header but its actions, and folds only from the button", async () => {
    const thread = { ...kept("b", "About b"), allowed: [{ folder: "projects/c" }] };
    vi.mocked(fetchThreads).mockResolvedValue([thread]);
    vi.mocked(fetchThread).mockResolvedValue({ thread, entries: [{ kind: "asked", text: "b?" }] });
    setup();
    await chat.open(thread);
    const part = (selector: string) => document.querySelector(`.chat-header ${selector}`) as HTMLElement;
    await vi.waitFor(() => expect(part(".thread-title-text").textContent).toBe("About b"));
    const header = document.querySelector(".chat-header") as HTMLElement;
    for (const spot of [part(".thread-title-text"), header]) {
      spot.click();
      expect(folded()).toBe(false);
      part(".thread-scope-name").click();
      expect(folded()).toBe(true);
      spot.click();
      expect(folded()).toBe(false);
    }

    part(".disclosure").click();
    part(".thread-list-icon").click();
    part(".thread-allowed-name").click();
    expect(folded()).toBe(true);
  });

  it("stays folded while a draft is typed and the tabs change", () => {
    foldButton().click();
    look("projects/a", "projects/a");
    expect(scopeName()).toBe("a");
    type("A draft");
    expect(folded()).toBe(true);
  });

  it("opens when the user sends", async () => {
    foldButton().click();
    type("Hello");
    press({});
    expect(folded()).toBe(false);
    await vi.waitFor(() => expect(transcript()).toEqual(["Hello", "Noted."]));
    expect(unreadMark().hidden).toBe(true);
  });

  it("opens for New thread and for a thread picked from the Threads list or view", async () => {
    const other = kept("b", "About b", "projects/b");
    vi.mocked(fetchThreads).mockResolvedValue([other]);
    vi.mocked(fetchThread).mockResolvedValue({ thread: other, entries: [{ kind: "asked", text: "b?" }] });
    const deps = setup();
    foldButton().click();
    await threadsList(deps, "About b");
    await vi.waitFor(() => expect(folded()).toBe(false));
    expect(transcript()).toEqual(["b?"]);

    foldButton().click();
    newThreadButton().click();
    expect(folded()).toBe(false);

    foldButton().click();
    await chat.open(other);
    expect(folded()).toBe(false);

    foldButton().click();
    chat.start("projects/c");
    expect(folded()).toBe(false);
  });

  it("marks a turn under way, then its reply, without opening", async () => {
    const list = createThreadList();
    setup("suggesting", { list });
    const reply = heldReply();
    await sendAndFold("Hello");
    expect(workingMark().hidden).toBe(false);
    expect(workingMark().getAttribute("aria-label")).toBe("Working");
    expect(unreadMark().hidden).toBe(true);

    reply.resolve({ reply: "Done." });
    await vi.waitFor(() => expect(unreadMark().hidden).toBe(false));
    expect(folded()).toBe(true);
    expect(workingMark().hidden).toBe(true);
    // The Threads view marks it too, though it's the thread showing.
    expect([...list.get().unread]).toEqual([list.get().showing]);

    foldButton().click();
    expect(unreadMark().hidden).toBe(true);
    expect(list.get().unread.size).toBe(0);
    expect(transcript()).toEqual(["Hello", "Done."]);
  });

  it("marks a turn that failed", async () => {
    const reply = heldReply();
    await sendAndFold("Hello");
    reply.reject(new Error("The provider is down."));
    await vi.waitFor(() => expect(unreadMark().hidden).toBe(false));
    expect(folded()).toBe(true);
  });

  it("keeps the mark while the tabs change, and leaves another thread's alone when it opens", async () => {
    const other = kept("b", "About b", "projects/b");
    vi.mocked(fetchThreads).mockImplementation(async () => [other, ...sentThreads()]);
    vi.mocked(fetchThread).mockResolvedValue({ thread: other, entries: [{ kind: "asked", text: "b?" }] });
    const list = createThreadList();
    const deps = setup("suggesting", { list });
    const reply = heldReply();
    await sendAndFold("Hello");
    const sentFrom = list.get().showing;
    reply.resolve({ reply: "Done." });
    await vi.waitFor(() => expect(unreadMark().hidden).toBe(false));
    chat.follow();
    expect(unreadMark().hidden).toBe(false);

    await threadsList(deps, "About b");
    await vi.waitFor(() => expect(list.get().showing).toBe(other.id));
    expect(folded()).toBe(false);
    expect(unreadMark().hidden).toBe(true);
    expect([...list.get().unread]).toEqual([sentFrom]);
  });

  it("opens where the user had scrolled to, or at the end once a reply has landed", async () => {
    const other = kept("b", "About b");
    vi.mocked(fetchThread).mockResolvedValue({ thread: other, entries: [{ kind: "asked", text: "b?" }] });
    await chat.open(other);
    const messages = document.querySelector("#chat-messages") as HTMLElement;
    // jsdom lays nothing out: a 100px view of 500px, nothing at all when folded.
    const laidOut = (height: number) => () => (panel().classList.contains("thread-folded") ? 0 : height);
    Object.defineProperty(messages, "scrollHeight", { get: laidOut(500) });
    Object.defineProperty(messages, "clientHeight", { get: laidOut(100) });
    let top = 120;
    Object.defineProperty(messages, "scrollTop", {
      get: () => (panel().classList.contains("thread-folded") ? 0 : top),
      set: (next: number) => {
        if (!panel().classList.contains("thread-folded")) top = Math.min(next, 400);
      },
    });
    foldButton().click();
    top = 0;
    foldButton().click();
    expect(top).toBe(120);

    const reply = heldReply();
    await sendAndFold("Hello");
    top = 0;
    reply.resolve({ reply: "Done." });
    await vi.waitFor(() => expect(unreadMark().hidden).toBe(false));
    foldButton().click();
    expect(top).toBe(400);
  });
});

describe("changing the workspace view", () => {
  it("starts fresh and preserves plain text without restoring a cached thread or sending it", async () => {
    const thread = kept("c", "Scene");
    vi.mocked(fetchThread).mockResolvedValueOnce({ thread, entries: [{ kind: "asked", text: "Past prompt" }] });
    const { list, switchView } = withViews();
    await chat.open(thread);
    expect(transcript()).toEqual(["Past prompt"]);
    type("  Current draft  ");
    list.markUnread("another");
    switchView();
    expect(transcript()).toEqual([]);
    expect(input().value).toBe("  Current draft  ");
    expect(list.get().showing).not.toBe(thread.id);
    expect(list.get().unread.size).toBe(0);
    expect(postChat).not.toHaveBeenCalled();
    press({});
    await vi.waitFor(() => expect(postChat).toHaveBeenCalledOnce());
    expect(threadSent(0)).toBe(list.get().showing);
  });

  it("ignores a late list and open from the previous view", async () => {
    const previous = kept("a", "Outside");
    const next = kept("b", "Inside");
    const listing = Promise.withResolvers<ThreadSummary[]>();
    const opening = Promise.withResolvers<ThreadLogResponse>();
    vi.mocked(fetchThreads).mockReturnValueOnce(listing.promise).mockResolvedValue([next]);
    vi.mocked(fetchThread).mockReturnValueOnce(opening.promise);
    const { list, switchView } = withViews();
    const old = chat.open(previous);
    switchView();
    await vi.waitFor(() => expect(list.get().threads).toEqual([next]));
    listing.resolve([previous]);
    opening.resolve({ thread: previous, entries: [{ kind: "asked", text: "Outside" }] });
    await old;
    expect(transcript()).toEqual([]);
    expect(recentRows()).toEqual(["Inside"]);
    expect(list.get().threads).toEqual([next]);
    expect(fetchThread).toHaveBeenCalledOnce();
  });

  it("leaves a prompt awaiting save unsent and editable", async () => {
    const save = Promise.withResolvers<undefined>();
    const { switchView, list } = withViews({ flushPendingSave: () => save.promise });
    type("  Still a draft  ");
    press({});
    expect(list.get().started).toHaveLength(1);
    switchView();
    save.resolve(undefined);
    await save.promise;
    await Promise.resolve();
    expect(postChat).not.toHaveBeenCalled();
    expect(input().disabled).toBe(false);
    expect(input().value).toBe("  Still a draft  ");
    expect(list.get().started).toEqual([]);
    expect(list.get().working).toBeUndefined();
  });

  it("never applies stale edits or interrupts the new view's turn", async () => {
    const before = Promise.withResolvers<ChatResponse>();
    const after = Promise.withResolvers<ChatResponse>();
    vi.mocked(postChat).mockReturnValueOnce(before.promise).mockReturnValueOnce(after.promise);
    const { switchView, list } = withViews();
    type("Edit");
    press({});
    await vi.waitFor(() => expect(postChat).toHaveBeenCalledOnce());
    switchView();
    expect(input().value).toBe("");
    type("Next");
    press({});
    await vi.waitFor(() => expect(postChat).toHaveBeenCalledTimes(2));
    before.resolve({
      reply: "Outside",
      changes: [{ kind: "create", parentPath: "", name: "out.md", type: "file", content: "Outside" }],
    });
    await before.promise;
    expect(input().disabled).toBe(true);
    expect(list.get().working?.thread).toBe(threadSent(1));
    after.resolve({ reply: "Inside" });
    await vi.waitFor(() => expect(transcript()).toEqual(["Next", "Inside"]));
    expect(list.get().unread.size).toBe(0);
    expect(postCreateEntry).not.toHaveBeenCalled();
  });
});

describe("the global text default in chat", () => {
  const claude = { agent: "claude-subscription", agentModel: "opus" } as const;
  const available = () => ({
    chatAgents: availableAgents("claude-subscription", "codex"),
    agentModels: new Emitter({
      "claude-subscription": {
        models: [
          { id: "opus", name: "Opus" },
          { id: "sonnet", name: "Sonnet" },
        ],
      },
      codex: { models: [{ id: "astra", name: "Astra" }] },
    }),
  });
  const opus = agentModelRef("claude-subscription", "opus");
  const codex = agentModelRef("codex", "astra");
  const isChecked = (row: MenuItem) => !!row.checked?.({} as never, undefined);

  it("asks once on first send with the global default and keeps the draft when approval is cancelled or fails", async () => {
    const pendingAgents = availableAgents("claude-subscription");
    const approval = Promise.withResolvers<boolean>();
    const ensureAgent = vi
      .fn<NonNullable<ChatDeps["ensureAgent"]>>()
      .mockReturnValueOnce(approval.promise)
      .mockRejectedValueOnce(new Error("Check the account."))
      .mockImplementationOnce(async () => {
        pendingAgents.set([]);
        return true;
      });
    setup("viewing", { ...available(), textDefault: new Emitter(opus), pendingAgents, ensureAgent });
    type("  Review this  ");
    expect(ensureAgent).not.toHaveBeenCalled();
    press({});
    press({});
    expect(ensureAgent).toHaveBeenCalledExactlyOnceWith("claude-subscription");
    expect(sendButton().disabled).toBe(true);
    expect(postAgentChat).not.toHaveBeenCalled();
    approval.resolve(false);
    await vi.waitFor(() => expect(input().disabled).toBe(false));
    expect(input().value).toBe("  Review this  ");
    expect(transcript()).toEqual([]);
    press({});
    await vi.waitFor(() => expect(input().disabled).toBe(false));
    expect(input().value).toBe("  Review this  ");
    expect(document.querySelector(".chat-attached-note")?.textContent).toContain("Check the account.");
    expect(postAgentChat).not.toHaveBeenCalled();
    press({});
    await vi.waitFor(() => expect(postAgentChat).toHaveBeenCalledOnce());
    expect(vi.mocked(postAgentChat).mock.calls[0][0]).toMatchObject({ ...claude, message: "Review this" });
    await sendTurn();
    expect(postAgentChat).toHaveBeenCalledTimes(2);
    expect(ensureAgent).toHaveBeenCalledTimes(3);
    expect(postChat).not.toHaveBeenCalled();
  });

  it("leaves the message unsent if the selected model disappears during approval", async () => {
    const pendingAgents = availableAgents("codex");
    const providers = available();
    setup("viewing", {
      ...providers,
      textDefault: new Emitter(codex),
      pendingAgents,
      ensureAgent: async () => {
        pendingAgents.set([]);
        providers.agentModels.set({ ...providers.agentModels.get(), codex: { models: [] } });
        return true;
      },
    });
    await say("Use Astra");
    expect(input().value).toBe("Use Astra");
    expect(postAgentChat).not.toHaveBeenCalled();
    expect(postChat).not.toHaveBeenCalled();
  });

  it("applies a saved choice to an empty composer and to new threads without redirecting a conversation", async () => {
    const textDefault = new Emitter("local/text");
    setup("viewing", { ...available(), textDefault });
    textDefault.set(opus);
    expect(modelButton().ariaLabel).toBe("Chat model: Opus");
    await sendTurn();
    const first = vi.mocked(postAgentChat).mock.calls[0][0];
    expect(first).toMatchObject(claude);
    textDefault.set(codex);
    await sendTurn();
    expect(vi.mocked(postAgentChat).mock.calls[1][0]).toMatchObject({ ...claude, thread: first.thread });
    newThreadButton().click();
    expect(modelButton().ariaLabel).toBe("Chat model: Astra");
    await sendTurn();
    const next = vi.mocked(postAgentChat).mock.calls[2][0];
    expect(next.agent).toBe("codex");
    expect(next.agentModel).toBe("astra");
    expect(next.thread).not.toBe(first.thread);
    expect(postChat).not.toHaveBeenCalled();
  });

  it("waits for the project choice and leaves a typed draft on its displayed provider", async () => {
    project("").state.set("loading");
    const textDefault = new Emitter(opus);
    setup("viewing", { ...available(), textDefault });
    type("a draft");
    expect(sendButton().disabled).toBe(true);
    press({});
    expect(postChat).not.toHaveBeenCalled();
    expect(postAgentChat).not.toHaveBeenCalled();
    project("").state.set("ready");
    expect(sendButton().disabled).toBe(false);
    textDefault.set(codex);
    expect(input().value).toBe("a draft");
    expect(modelButton().ariaLabel).toBe("Chat model: Opus");
    press({});
    await vi.waitFor(() => expect(postAgentChat).toHaveBeenCalledOnce());
    expect(vi.mocked(postAgentChat).mock.calls[0][0]).toMatchObject(claude);
  });

  it("prioritizes a project pick over the global agent until the user returns to Default", async () => {
    project("").state.set("loading");
    const deps = setup("viewing", { ...available(), textDefault: new Emitter(opus) });
    project("").model.set("local/text");
    project("").state.set("ready");
    expect(modelButton().ariaLabel).toBe("Chat model: Text");
    await sendTurn();
    expect(vi.mocked(postChat).mock.calls[0][2]?.model).toBe("local/text");
    newThreadButton().click();
    expect(modelButton().ariaLabel).toBe("Chat model: Text");
    const [row] = modelChoices(deps);
    expect(row).toMatchObject({ label: "Default (Opus)", detail: "Claude Code" });
    row.run?.({} as never, undefined);
    expect(project("").model.get()).toBe("");
    expect(modelButton().ariaLabel).toBe("Chat model: Opus");
    await sendTurn();
    expect(vi.mocked(postAgentChat).mock.calls[0][0]).toMatchObject(claude);
  });

  it.each(["following Default", "picked explicitly"])(
    "keeps an active direct draft %s on that provider",
    async (when) => {
      const textDefault = new Emitter("local/text");
      const deps = setup("viewing", { ...available(), textDefault });
      if (when === "picked explicitly") pickModel(deps, "Text");
      type("a direct message");
      textDefault.set(opus);
      expect(modelButton().ariaLabel).toBe("Chat model: Text");
      press({});
      await vi.waitFor(() => expect(postChat).toHaveBeenCalledOnce());
      expect(vi.mocked(postChat).mock.calls[0][2]?.model).toBe("local/text");
      expect(postAgentChat).not.toHaveBeenCalled();
    },
  );

  it("cancels a return to Default if a different provider becomes the default during confirmation", async () => {
    project("").model.set("local/text");
    const textDefault = new Emitter(opus);
    const deps = setup("viewing", { ...available(), textDefault });
    await sendTurn();
    const decision = Promise.withResolvers<boolean>();
    vi.spyOn(deps.dialog, "confirm").mockReturnValueOnce(decision.promise);
    type("the draft");
    pickModel(deps, "Default (Opus)");
    expect(deps.dialog.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Start a new thread with Claude Code?" }),
    );
    textDefault.set(codex);
    decision.resolve(true);
    await decision.promise;
    expect(project("").model.get()).toBe("local/text");
    expect(input().value).toBe("the draft");
    expect(modelButton().ariaLabel).toBe("Chat model: Text");
    expect(postAgentChat).not.toHaveBeenCalled();
  });

  it("keeps Default in a new thread's menu, checked only while the thread follows it", () => {
    const deps = setup("viewing", { ...available(), textDefault: new Emitter(opus) });
    const checked = () => modelChoices(deps).filter(isChecked);
    expect(modelButton().dataset.tooltip).toBe("Default model: Claude Code · Claude account · Opus");
    expect(checked()).toMatchObject([{ label: "Default (Opus)", detail: "Claude Code" }]);
    pickModel(deps, "Opus");
    expect(checked()).toMatchObject([{ label: "Opus" }]);
    expect(modelChoices(deps)[0]).toMatchObject({ label: "Default (Opus)" });
    pickModel(deps, "Default (Opus)");
    expect(checked()).toMatchObject([{ label: "Default (Opus)" }]);
    expect(modelButton().ariaLabel).toBe("Chat model: Opus");
  });

  it("leaves Default out of a started thread that already runs its model", async () => {
    const deps = setup("viewing", { ...available(), textDefault: new Emitter(opus) });
    const labels = () => modelChoices(deps).map((row) => row.label);
    const checked = () => modelChoices(deps).filter(isChecked);
    await sendTurn();
    expect(labels()).not.toContain("Default (Opus)");
    expect(checked()).toMatchObject([{ label: "Opus" }]);
    pickModel(deps, "Sonnet");
    expect(labels()).toContain("Default (Opus)");
    expect(checked()).toMatchObject([{ label: "Sonnet" }]);
    pickModel(deps, "Default (Opus)");
    expect(labels()).not.toContain("Default (Opus)");
    expect(checked()).toMatchObject([{ label: "Opus" }]);
    await sendTurn();
    expect(vi.mocked(postAgentChat).mock.calls[1][0]).toMatchObject(claude);
  });

  it("asks for a model in a thread saved without one and keeps the draft", async () => {
    const thread: ThreadSummary = { ...kept("c", "Scene"), agent: "claude-subscription" };
    vi.mocked(fetchThread).mockResolvedValue({ thread, entries: [{ kind: "asked", text: "Past prompt" }] });
    const deps = setup("viewing", available());
    await chat.open(thread);
    expect(modelButton().ariaLabel).toBe("Chat model: Choose model");
    type("Draft");
    press({});
    await Promise.resolve();
    expect(postAgentChat).not.toHaveBeenCalled();
    expect(input().value).toBe("Draft");
    pickModel(deps, "Opus");
    press({});
    await vi.waitFor(() => expect(postAgentChat).toHaveBeenCalledOnce());
    expect(vi.mocked(postAgentChat).mock.calls[0][0]).toMatchObject({ ...claude, thread: thread.id });
  });

  it("requires a manual choice if the project settings fail to load", async () => {
    project("").state.set("failed");
    const deps = setup("viewing", { ...available(), textDefault: new Emitter(opus) });
    expect(modelButton().ariaLabel).toBe("Chat model: Choose model");
    await sendTurn();
    expect(postAgentChat).not.toHaveBeenCalled();
    pickModel(deps, "Text");
    await sendTurn();
    expect(postChat).toHaveBeenCalledOnce();
  });

  it("picks up a changed default when the user clears the draft or starts over", () => {
    const textDefault = new Emitter("local/text");
    setup("viewing", { ...available(), textDefault });
    type("do not redirect");
    textDefault.set(opus);
    expect(modelButton().ariaLabel).toBe("Chat model: Text");
    expect(newThreadButton().disabled).toBe(false);
    type("");
    expect(modelButton().ariaLabel).toBe("Chat model: Opus");
    expect(newThreadButton().disabled).toBe(true);
    type("carry this over");
    textDefault.set(codex);
    newThreadButton().click();
    expect(modelButton().ariaLabel).toBe("Chat model: Astra");
    expect(input().value).toBe("carry this over");
  });

  it("keeps pinned direct models and asks for a compatible model on unpinned direct threads", async () => {
    const textDefault = new Emitter("local/text");
    const deps = setup("viewing", { ...available(), textDefault });
    await sendTurn();
    expect(vi.mocked(postChat).mock.calls[0][1]).not.toHaveProperty("keepModel");
    textDefault.set(opus);
    expect(modelButton().ariaLabel).toBe("Chat model: Choose model");
    await sendTurn();
    expect(postChat).toHaveBeenCalledOnce();
    expect(postAgentChat).not.toHaveBeenCalled();
    const pinned = { ...kept("b", "Pinned"), model: "local/text" };
    vi.mocked(fetchThread).mockResolvedValueOnce({ thread: pinned, entries: [] });
    await chat.open(pinned);
    expect(deps.chatPick.request().model).toBe("local/text");
    await sendTurn();
    expect(vi.mocked(postChat).mock.calls[1][1]).toMatchObject({ keepModel: true });
    expect(postAgentChat).not.toHaveBeenCalled();
  });

  it("offers another model for a disconnected default without sending to a different account", async () => {
    const deps = setup("viewing", {
      chatAgents: availableAgents("claude-code", "codex"),
      textDefault: new Emitter(opus),
    });
    expect(input().form?.hidden).toBe(false);
    expect(document.querySelector(".chat-agent-unavailable")?.textContent).toContain("Connect Claude Code");
    type("hello");
    press({});
    expect(postChat).not.toHaveBeenCalled();
    expect(postAgentChat).not.toHaveBeenCalled();
    expect(input().value).toBe("hello");
    pickModel(deps, "Codex");
    press({});
    await vi.waitFor(() => expect(postAgentChat).toHaveBeenCalledOnce());
    expect(vi.mocked(postAgentChat).mock.calls[0][0].agent).toBe("codex");
  });

  it("lets a project's latest conversation reopen over a global default and keeps agents out of libraries", async () => {
    const old = kept("a", "Existing", "projects/a");
    vi.mocked(fetchThreads).mockResolvedValue([old]);
    vi.mocked(fetchThread).mockResolvedValueOnce({ thread: old, entries: [{ kind: "asked", text: "previous" }] });
    const deps = setup("viewing", { ...available(), textDefault: new Emitter(opus) });
    look("projects/a", "projects/a");
    await vi.waitFor(() => expect(transcript()).toEqual(["previous"]));
    expect(input().ariaLabel).toBe("Message the assistant");
    chat.start("lib:footage");
    expect(modelChoices(deps).map((row) => row.label)).not.toContain("Claude Code");
    expect(input().ariaLabel).toBe("Message the assistant");
    expect(modelButton().ariaLabel).toBe("Chat model: Choose model");
    await sendTurn();
    expect(postAgentChat).not.toHaveBeenCalled();
    expect(postChat).not.toHaveBeenCalled();
    chat.start("projects/a");
    expect(modelButton().ariaLabel).toBe("Chat model: Opus");
  });
});

describe("a thread's agent", () => {
  it("sends each turn on the model picked for the thread without changing agents", async () => {
    const models = [
      { id: "opus", name: "Opus" },
      { id: "sonnet", name: "Sonnet" },
    ];
    const agentModels = new Emitter({ "claude-subscription": { models } });
    const deps = setup("viewing", { chatAgents: availableAgents("claude-subscription"), agentModels });
    const confirm = vi.spyOn(deps.dialog, "confirm");
    pickModel(deps, "Opus");
    await sendTurn();
    const first = vi.mocked(postAgentChat).mock.calls[0][0];
    expect(first).toMatchObject({ agent: "claude-subscription", agentModel: "opus" });
    pickModel(deps, "Sonnet");
    await sendTurn();
    expect(vi.mocked(postAgentChat).mock.calls[1][0]).toEqual({
      ...first,
      turn: expect.any(String),
      agentModel: "sonnet",
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(postChat).not.toHaveBeenCalled();
  });

  it("restores a saved ACP choice and preserves the draft when the provider disables it", async () => {
    const models = [{ id: "fast", name: "Fast" }];
    const agentModels = new Emitter({ codex: { models, enabled: ["fast"] } });
    const thread: ThreadSummary = { ...kept("c", "Scene"), agent: "codex", agentModel: "fast" };
    vi.mocked(fetchThread).mockResolvedValue({ thread, entries: [{ kind: "asked", text: "Past prompt" }] });
    const deps = setup("viewing", { chatAgents: availableAgents("codex"), agentModels });
    await chat.open(thread);
    expect(modelButton().ariaLabel).toBe("Chat model: Fast");
    expect(modelChoice(modelChoices(deps), "Fast").checked?.({} as never, undefined)).toBe(true);
    agentModels.set({ codex: { models, enabled: [] } });
    type("Draft");
    press({});
    await Promise.resolve();
    expect(input().value).toBe("Draft");
    expect(postAgentChat).not.toHaveBeenCalled();
    agentModels.set({ codex: { models, enabled: ["fast"] } });
    press({});
    await vi.waitFor(() => expect(postAgentChat).toHaveBeenCalledOnce());
    expect(vi.mocked(postAgentChat).mock.calls[0][0]).toMatchObject({
      thread: thread.id,
      agentModel: "fast",
      message: "Draft",
    });
  });

  it.each(["saving", "sending"])("returns the unsent draft when an ACP model is disabled while %s", async (phase) => {
    const models = [{ id: "fast", name: "Fast" }];
    const agentModels = new Emitter({ codex: { models, enabled: ["fast"] } });
    const save = Promise.withResolvers<undefined>();
    const deps = setup("viewing", {
      chatAgents: availableAgents("codex"),
      agentModels,
      flushPendingSave: () => save.promise,
    });
    pickModel(deps, "Fast");
    type("  Read the scene  ");
    press({});
    if (phase === "saving") agentModels.set({ codex: { models, enabled: [] } });
    else vi.mocked(postAgentChat).mockRejectedValueOnce(new ApiError("Unavailable", 409, { modelUnavailable: true }));
    save.resolve(undefined);
    await vi.waitFor(() => expect(input().disabled).toBe(false));
    expect(input().value).toBe("  Read the scene  ");
    expect(transcript()).toEqual([]);
    expect(postAgentChat).toHaveBeenCalledTimes(phase === "saving" ? 0 : 1);
    expect(postChat).not.toHaveBeenCalled();
  });

  it("opens AI Models and adds a newly connected app to the model menu without reloading", () => {
    const chatAgents = availableAgents();
    const openConnections = vi.fn();
    const deps = setup("viewing", { chatAgents, agentSetup: new Emitter(true), openConnections });
    expect(modelChoices(deps).map((item) => item.label)).toEqual(["Default", "Local", "Text", "Manage AI Models…"]);
    pickModel(deps, "Manage AI Models…");
    expect(openConnections).toHaveBeenCalledOnce();
    chatAgents.set(["claude-subscription"]);
    pickModel(deps);
    expect(modelButton().dataset.tooltip).toContain("Claude account");
    expect(postAgentChat).not.toHaveBeenCalled();
  });

  it("asks to reconnect an agent whose approval expired, and to connect one never set up", () => {
    const expiredAgents = availableAgents();
    const textDefault = new Emitter(agentModelRef("claude-subscription", "opus"));
    setup("viewing", { chatAgents: availableAgents(), expiredAgents, textDefault });
    const notice = () => document.querySelector(".chat-agent-unavailable span")?.textContent;
    expect(notice()).toMatch(/^Connect Claude Code \(Claude account\) in AI Models/);
    expiredAgents.set(["codex"]);
    expect(notice()).toMatch(/^Connect Claude Code/);
    expiredAgents.set(["claude-subscription"]);
    expect(notice()).toMatch(/^Reconnect Claude Code \(Claude account\) in AI Models/);
  });

  it("keeps settings reachable when a bound thread loses its connection", async () => {
    const chatAgents = availableAgents("codex");
    const openConnections = vi.fn();
    const deps = setup("viewing", { chatAgents, agentSetup: new Emitter(true), openConnections });
    pickModel(deps, "Codex");
    await sendTurn();
    pickModel(deps, "Manage AI Models…");
    expect(openConnections).toHaveBeenCalledOnce();
    chatAgents.set([]);
    const manage = document.querySelector<HTMLButtonElement>(".chat-agent-unavailable .chat-agent-settings");
    expect(manage?.hidden).toBe(false);
    expect(manage?.ariaLabel).toBe("Manage AI Models");
    manage?.click();
    expect(openConnections).toHaveBeenCalledTimes(2);
    expect(postAgentChat).toHaveBeenCalledOnce();
  });

  it.each(["Text", "Claude Code", "Codex", "typing"])(
    "ignores a late load of the last Claude thread after %s",
    async (action) => {
      const latest: ThreadSummary = { ...kept("a", "Old scene"), agent: "claude-code" };
      const pending = Promise.withResolvers<ThreadLogResponse>();
      vi.mocked(fetchThreads).mockResolvedValue([latest]);
      vi.mocked(fetchThread).mockReturnValueOnce(pending.promise);
      const deps = setup("suggesting", { chatAgents: availableAgents("claude-code", "codex") });
      await vi.waitFor(() => expect(fetchThread).toHaveBeenCalledWith(latest.id));
      if (action === "typing") type("My unsent draft");
      else pickModel(deps, action);
      pending.resolve({ thread: latest, entries: [{ kind: "asked", text: "Old question" }] });
      await pending.promise;
      await Promise.resolve();
      expect(transcript()).toEqual([]);
      expect(modelButton().disabled).toBe(false);
      expect(modelButton().getAttribute("aria-label")).toBe(`Chat model: ${action === "typing" ? "Text" : action}`);
      expect(input().value).toBe(action === "typing" ? "My unsent draft" : "");
      expect(deps.list?.get().showing).not.toBe(latest.id);
    },
  );

  it("offers the model picker before sending a draft with no model or default", async () => {
    const deps = setup("viewing", { chatAgents: availableAgents("claude-subscription") });
    vi.spyOn(deps.chatPick, "needsPick").mockReturnValueOnce(true);
    type("Read this");
    press({});
    const menu = vi.mocked(deps.contextMenu.open).mock.lastCall?.[0];
    expect(menu?.anchor).toBe(modelButton());
    expect(input().value).toBe("Read this");
    expect(postChat).not.toHaveBeenCalled();
    const confirm = vi.spyOn(deps.dialog, "confirm");
    modelChoice(menu?.items ?? [], "Claude Code").run?.({} as never, undefined);
    expect(confirm).not.toHaveBeenCalled();
    expect(postAgentChat).not.toHaveBeenCalled();
    press({});
    await vi.waitFor(() => expect(postAgentChat).toHaveBeenCalledOnce());
    expect(vi.mocked(postAgentChat).mock.calls[0][0].message).toBe("Read this");
  });

  it("asks before switching a used thread, carrying the unsent draft only on confirmation", async () => {
    const deps = setup("suggesting", { chatAgents: availableAgents("codex") });
    await sendTurn();
    const first = vi.mocked(postChat).mock.calls[0][1].thread;
    const confirm = vi.spyOn(deps.dialog, "confirm").mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    type("my draft");
    pickModel(deps, "Codex");
    await Promise.resolve();
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Start a new thread with Codex?" }));
    expect(modelButton().ariaLabel).toBe("Chat model: Text");
    expect(input().value).toBe("my draft");
    expect(deps.list?.get().showing).toBe(first);
    pickModel(deps, "Codex");
    await vi.waitFor(() => expect(modelButton().ariaLabel).toBe("Chat model: Codex"));
    expect(input().value).toBe("my draft");
    expect(deps.list?.get().showing).not.toBe(first);
    expect(transcript()).toEqual([]);
    expect(postAgentChat).not.toHaveBeenCalled();
    press({});
    await vi.waitFor(() => expect(postAgentChat).toHaveBeenCalledOnce());
    expect(vi.mocked(postAgentChat).mock.calls[0][0]).toMatchObject({ agent: "codex", message: "my draft" });
  });

  it("keeps a used account thread intact when a switch back to a provider is cancelled", async () => {
    const deps = setup("viewing", { chatAgents: availableAgents("codex") });
    pickModel(deps, "Codex");
    await sendTurn();
    const first = deps.list?.get().showing;
    const confirm = vi.spyOn(deps.dialog, "confirm").mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    pickModel(deps, "Text");
    await Promise.resolve();
    expect(confirm).toHaveBeenCalledOnce();
    expect(deps.list?.get().showing).toBe(first);
    expect(deps.chatPick.request().model).toBe("");
    expect(modelButton().ariaLabel).toBe("Chat model: Codex");
    pickModel(deps, "Text");
    await vi.waitFor(() => expect(modelButton().ariaLabel).toBe("Chat model: Text"));
    expect(deps.list?.get().showing).not.toBe(first);
    expect(deps.chatPick.request().model).toBe("local/text");
    expect(postChat).not.toHaveBeenCalled();
    await sendTurn();
    expect(vi.mocked(postChat).mock.calls[0][2]?.model).toBe("local/text");
    pickModel(deps, "Default");
    expect(deps.chatPick.request().model).toBe("");
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("ignores a confirmation for an account that changed while the dialog was open", async () => {
    const chatAgents = availableAgents("claude-subscription");
    const deps = setup("viewing", { chatAgents });
    await sendTurn();
    const first = deps.list?.get().showing;
    const pending = Promise.withResolvers<boolean>();
    vi.spyOn(deps.dialog, "confirm").mockReturnValueOnce(pending.promise);
    pickModel(deps);
    chatAgents.set(["claude-code"]);
    pending.resolve(true);
    await pending.promise;
    expect(modelButton().ariaLabel).toBe("Chat model: Text");
    expect(deps.list?.get().showing).toBe(first);
    expect(postAgentChat).not.toHaveBeenCalled();
  });

  it.each(["viewing", "suggesting", "editing"] as const)(
    "keeps Claude Code on the thread in %s mode without invoking built-in features",
    async (mode) => {
      const deps = setup(mode, { chatAgents: availableAgents("claude-code") });
      const pick = vi.spyOn(deps.chatPick, "request");
      pickModel(deps);
      expect(modelButton().hidden).toBe(false);
      const modeButton = document.querySelector<HTMLButtonElement>("#chat-mode-button");
      const label = mode[0].toUpperCase() + mode.slice(1);
      expect(modeButton?.textContent.trim()).toBe(label);
      expect(modeButton?.ariaLabel).toBe(`Pragma tool access: ${label}`);
      expect(input().ariaLabel).toBe("Message Claude Code");
      expect(modelButton().getAttribute("aria-label")).toBe("Chat model: Claude Code");
      vi.mocked(postAgentChat).mockResolvedValueOnce({ reply: "Done", suggestionId: "ignored" });
      await sendTurn();
      const [turn] = vi.mocked(postAgentChat).mock.calls[0];
      expect(turn).toEqual({
        thread: expect.any(String),
        turn: expect.any(String),
        scope: "",
        message: "go",
        mode,
        agent: "claude-code",
      });
      expect(modelButton().disabled).toBe(false);
      await sendTurn();
      expect(vi.mocked(postAgentChat).mock.calls[1][0].thread).toBe(turn.thread);
      expect(pick).not.toHaveBeenCalled();
      expect(postChat).not.toHaveBeenCalled();
      expect(postChatSuggestion).not.toHaveBeenCalled();
      expect(waitThreadNamed).not.toHaveBeenCalled();
      newThreadButton().click();
      expect(modelButton().hidden).toBe(false);
      expect(modeButton?.ariaLabel).toBe(`Assistant mode: ${label}`);
      expect(modeButton?.dataset.tooltip).toBeUndefined();
      expect(input().ariaLabel).toBe("Message the assistant");
      expect(modelButton().getAttribute("aria-label")).toBe("Chat model: Text");
    },
  );

  it("requires a fresh choice after a billing change and keeps account turns on that agent", async () => {
    const chatAgents = availableAgents("claude-code");
    const deps = setup("suggesting", { chatAgents });
    const stale = modelChoice(modelChoices(deps), "Claude Code");
    expect(stale.detail).toBe("API billing");
    chatAgents.set(["claude-subscription"]);
    stale.run?.({} as never, undefined);
    expect(modelButton().getAttribute("aria-label")).toBe("Chat model: Text");
    const fresh = modelChoice(modelChoices(deps), "Claude Code");
    expect(fresh.detail).toBe("Claude account");
    fresh.run?.({} as never, undefined);
    expect(modelButton().dataset.tooltip).toContain("Claude account");
    await sendTurn();
    await sendTurn();
    const turns = vi.mocked(postAgentChat).mock.calls.map(([turn]) => turn);
    expect(turns[0]).toEqual({
      thread: expect.any(String),
      turn: expect.stringMatching(/^[0-9a-f]{32}$/),
      scope: "",
      message: "go",
      mode: "suggesting",
      agent: "claude-subscription",
    });
    // Two turns that say the same are still two.
    expect(turns[1]).toEqual({ ...turns[0], turn: turns[1].turn });
    expect(turns[1].turn).not.toBe(turns[0].turn);
    expect(postChat).not.toHaveBeenCalled();
  });

  it("offers both agents and keeps Codex bound across changes to Claude billing", async () => {
    const chatAgents = availableAgents("claude-code", "codex");
    const deps = setup("editing", { chatAgents });
    const choices = modelChoices(deps);
    const headings = choices.filter((item) => item.pill === "ACP");
    expect(headings.map((item) => item.label)).toEqual(["Claude Code", "Codex"]);
    expect(headings.every((item) => item.group && !item.run)).toBe(true);
    const claude = modelChoice(choices, "Claude Code");
    const codex = modelChoice(choices, "Codex");
    expect(claude.detail).toBe("API billing");
    expect(codex.detail).toBe("ChatGPT account");
    expect(codex.group).not.toBe(claude.group);
    chatAgents.set(["claude-code"]);
    codex.run?.({} as never, undefined);
    expect(modelButton().getAttribute("aria-label")).toBe("Chat model: Text");
    chatAgents.set(["codex"]);
    pickModel(deps, "Codex");
    expect(modelButton().getAttribute("aria-label")).toBe("Chat model: Codex");
    expect(modelButton().dataset.tooltip).toContain("ChatGPT account");
    expect(modelButton().hidden).toBe(false);
    const pick = vi.spyOn(deps.chatPick, "request");
    await sendTurn();
    chatAgents.set(["claude-subscription", "codex"]);
    expect(modelButton().disabled).toBe(false);
    await sendTurn();
    const [first, second] = vi.mocked(postAgentChat).mock.calls.map(([turn]) => turn);
    expect(first).toEqual({
      thread: expect.any(String),
      turn: expect.any(String),
      scope: "",
      message: "go",
      mode: "editing",
      agent: "codex",
    });
    expect(second).toEqual({ ...first, turn: second.turn });
    expect(pick).not.toHaveBeenCalled();
    expect(postChat).not.toHaveBeenCalled();
    expect(postChatSuggestion).not.toHaveBeenCalled();
    expect(waitThreadNamed).not.toHaveBeenCalled();
  });

  it.each([
    ["Claude Code", "API billing"],
    ["Codex", "ChatGPT account"],
  ])("keeps the unsent draft when %s disappears during a pending save", async (name, billing) => {
    const chatAgents = availableAgents("claude-code", "codex");
    const save = Promise.withResolvers<undefined>();
    const deps = setup("viewing", { chatAgents, flushPendingSave: () => save.promise });
    pickModel(deps, name);
    type("  my draft  ");
    press({});
    expect(input().disabled).toBe(true);
    chatAgents.set(["claude-subscription"]);
    save.resolve(undefined);
    await vi.waitFor(() => expect(input().disabled).toBe(false));
    expect(input().form?.hidden).toBe(true);
    expect(document.querySelector(".chat-agent-unavailable")?.textContent).toContain(billing);
    expect(transcript()).toEqual([]);
    expect(postAgentChat).not.toHaveBeenCalled();
    expect(postChat).not.toHaveBeenCalled();
    newThreadButton().click();
    expect(input().value).toBe("  my draft  ");
    expect(input().form?.hidden).toBe(false);
    expect(modelButton().getAttribute("aria-label")).toBe("Chat model: Text");
  });

  it.each([
    ["claude-code", "claude-subscription", "API billing", "Claude Code"],
    ["claude-subscription", "claude-code", "Claude account", "Claude Code"],
    ["codex", "claude-subscription", "ChatGPT account", "Codex"],
  ] as const)(
    "keeps restored %s threads reviewable but unavailable with different billing",
    async (agent, other, label, name) => {
      const chatAgents = availableAgents(other);
      const reviews = createThreadReviews(vi.fn());
      const restored: ThreadSummary = { ...kept("a", "Scene"), agent };
      vi.mocked(fetchThread).mockResolvedValue({
        thread: restored,
        entries: [{ kind: "asked", text: "Read the scene" }],
      });
      const summary = {
        id: restored.id,
        setId: "set",
        version: 1,
        changes: [{ path: "Scene.md", kind: "edit" as const }],
        jobs: 0,
        recoveries: 0,
      };
      reviews.update([summary]);
      vi.mocked(fetchThreadReview).mockResolvedValueOnce({
        ...summary,
        changes: [{ path: "Scene.md", kind: "edit", actors: ["assistant"] }],
        pendingJobs: [],
        recovered: [],
      });
      setup("viewing", { chatAgents, reviews });
      await chat.open(restored);
      await vi.waitFor(() => expect(document.querySelector(".thread-review")?.textContent).toContain("Scene.md"));
      expect(document.querySelector(".thread-review")?.textContent).toContain(`Edited · ${name}`);
      expect(transcript()).toEqual(["Read the scene"]);
      expect(document.querySelector<HTMLElement>(".chat-agent-unavailable")?.hidden).toBe(false);
      expect(document.querySelector(".chat-agent-unavailable")?.textContent).toContain(
        `${name} (${label}) is unavailable`,
      );
      expect(input().form?.hidden).toBe(true);
      chatAgents.set([]);
      expect(input().form?.hidden).toBe(true);
      type("hello");
      press({});
      expect(postChat).not.toHaveBeenCalled();
      expect(postAgentChat).not.toHaveBeenCalled();
      chatAgents.set([agent]);
      expect(input().form?.hidden).toBe(false);
      expect(modelButton().dataset.tooltip).toContain(label);
      expect(modelButton().disabled).toBe(false);
      expect(modelButton().hidden).toBe(false);
      await sendTurn();
      expect(vi.mocked(postAgentChat).mock.calls[0][0]).toMatchObject({ thread: restored.id, agent });
    },
  );

  it.each(["Claude Code", "Codex"])("stops the active %s turn without losing its binding", async (name) => {
    const turns = createChatTurns();
    const deps = setup("editing", { chatAgents: availableAgents("claude-code", "codex"), turns });
    pickModel(deps, name);
    vi.mocked(postAgentChat).mockImplementationOnce(
      (_, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    type("please edit");
    press({});
    await vi.waitFor(() => expect(postAgentChat).toHaveBeenCalledOnce());
    const progress = { ...working(vi.mocked(postAgentChat).mock.calls[0][0].thread), ...noActivity };
    expect(dots().hidden).toBe(false);
    turns.beginPoll()([progress]);
    expect(dots().hidden).toBe(false);
    expect(turnProgress().hidden).toBe(true);
    expect(sendButton().getAttribute("aria-label")).toBe(`Stop ${name}`);
    expect(observerStop()).toBeUndefined();
    sendButton().click();
    expect(dots().hidden).toBe(true);
    expect(turnProgress().hidden).toBe(true);
    await vi.waitFor(() => expect(input().disabled).toBe(false));
    expect(vi.mocked(postAgentChat).mock.calls[0][1].aborted).toBe(true);
    expect(postChatStop).not.toHaveBeenCalled();
    expect(document.querySelector("#chat-messages")?.textContent).toContain(`${name} stopped.`);
    expect(sendButton().getAttribute("aria-label")).toBe("Send");
    turns.beginPoll()([{ ...progress, phase: "stopping" }]);
    expect(turnProgress().hidden).toBe(true);
    expect(dots().hidden).toBe(true);
    expect(modelButton().disabled).toBe(false);
    expect(postChat).not.toHaveBeenCalled();
  });
});

describe("reopening an agent thread", () => {
  it("marks the interrupted question once, in place, even after a later answer", async () => {
    const turns = createChatTurns();
    const thread: ThreadSummary = { ...kept("c", "Scene"), agent: "codex" };
    vi.mocked(fetchThreads).mockResolvedValue([thread]);
    vi.mocked(fetchThread).mockResolvedValueOnce({
      thread,
      entries: [
        { kind: "asked", text: "Edit the scene", interrupted: true },
        { kind: "asked", text: "What changed?" },
        { kind: "answered", reply: "One line." },
      ],
    });
    setup("viewing", { chatAgents: availableAgents("codex"), turns });
    await vi.waitFor(() =>
      expect(transcript()).toEqual([
        "Edit the scene",
        expect.stringContaining("This turn was interrupted."),
        "What changed?",
        "One line.",
      ]),
    );
    turns.beginPoll()([]);
    expect(fetchThread).toHaveBeenCalledOnce();
    expect(turnProgress().hidden).toBe(true);
    expect(postAgentChat).not.toHaveBeenCalled();
  });

  it.each(["answered", "interrupted"])("protects a draft and review until another host's turn is %s", async (end) => {
    const turns = createChatTurns();
    const reviews = createThreadReviews(vi.fn());
    const thread: ThreadSummary = { ...kept("b", "Scene"), agent: "codex" };
    const question = { kind: "asked" as const, text: "Edit the scene" };
    const summary = {
      id: thread.id,
      setId: "set",
      version: 1,
      changes: [{ path: "Scene.md", kind: "edit" as const }],
      jobs: 0,
      recoveries: 0,
    };
    reviews.update([summary]);
    vi.mocked(fetchThreadReview).mockResolvedValueOnce({
      ...summary,
      changes: [{ path: "Scene.md", kind: "edit", actors: ["assistant"] }],
      pendingJobs: [],
      recovered: [],
    });
    vi.mocked(fetchThread).mockResolvedValueOnce({ thread, entries: [question], agentBusy: true });
    setup("viewing", { chatAgents: availableAgents("codex"), turns, reviews });
    await chat.open(thread);
    const controls = () => [...document.querySelectorAll<HTMLButtonElement>(".thread-review-actions button")];
    await vi.waitFor(() => expect(controls()).toHaveLength(2));
    expect(controls().every((button) => button.disabled)).toBe(true);
    expect(turnProgress().hidden).toBe(false);
    expect(turnProgress().textContent).toBe("This thread is busy in another window.");
    expect(observerStop()).toBeUndefined();
    expect(transcript()).toEqual([question.text]);
    input().focus();
    type("My follow-up");
    expect(sendButton().getAttribute("aria-label")).toBe("Send");
    expect(sendButton().disabled).toBe(true);
    press({});
    const final = Promise.withResolvers<ThreadLogResponse>();
    vi.mocked(fetchThread).mockReturnValueOnce(final.promise);
    turns.beginPoll()([]);
    turns.beginPoll()([]);
    expect(sendButton().disabled).toBe(true);
    expect(controls().every((button) => button.disabled)).toBe(true);
    type("My revised follow-up");
    input().setSelectionRange(2, 7);
    final.resolve({
      thread,
      entries:
        end === "answered" ? [question, { kind: "answered", reply: "Done." }] : [{ ...question, interrupted: true }],
    });
    const result = end === "answered" ? "Done." : expect.stringContaining("This turn was interrupted.");
    await vi.waitFor(() => expect(transcript()).toEqual([question.text, result]));
    turns.beginPoll()([]);
    expect(fetchThread).toHaveBeenCalledTimes(2);
    expect(turnProgress().hidden).toBe(true);
    expect(controls().every((button) => !button.disabled)).toBe(true);
    expect(sendButton().disabled).toBe(false);
    expect(document.activeElement).toBe(input());
    expect([input().value, input().selectionStart, input().selectionEnd]).toEqual(["My revised follow-up", 2, 7]);
    expect(postAgentChat).not.toHaveBeenCalled();
    expect(postChat).not.toHaveBeenCalled();
  });

  it("checks a cached thread on reopen and follows consecutive turns from another host", async () => {
    const turns = createChatTurns();
    const thread: ThreadSummary = { ...kept("a", "Scene"), agent: "codex" };
    const first = { kind: "asked" as const, text: "Read the scene" };
    const next = [first, { kind: "answered" as const, reply: "Read." }, { kind: "asked" as const, text: "Revise it" }];
    vi.mocked(fetchThread)
      .mockResolvedValueOnce({ thread, entries: [] })
      .mockResolvedValueOnce({ thread, entries: [first], agentBusy: true })
      .mockResolvedValueOnce({ thread, entries: next, agentBusy: true })
      .mockResolvedValueOnce({ thread, entries: [...next, { kind: "answered", reply: "Done." }] });
    setup("viewing", { chatAgents: availableAgents("codex"), turns });
    await chat.open(thread);
    chat.start();
    await chat.open(thread);
    await vi.waitFor(() => expect(transcript()).toEqual(["Read the scene"]));
    turns.beginPoll()([]);
    await vi.waitFor(() => expect(transcript()).toEqual(["Read the scene", "Read.", "Revise it"]));
    expect(turns.busy(thread.id)).toBe(true);
    turns.beginPoll()([]);
    await vi.waitFor(() => expect(transcript().at(-1)).toBe("Done."));
    expect(turns.busy(thread.id)).toBe(false);
    expect(postAgentChat).not.toHaveBeenCalled();
  });

  it("keeps watching when the thread lock outlasts local progress", async () => {
    const turns = createChatTurns();
    const thread: ThreadSummary = { ...kept("d", "Scene"), agent: "claude-code" };
    const question = { kind: "asked" as const, text: "Show the outline" };
    const busy = { thread, entries: [question], agentBusy: true as const };
    vi.mocked(fetchThread)
      .mockResolvedValueOnce({ thread, entries: [] })
      .mockResolvedValueOnce(busy)
      .mockResolvedValueOnce({ thread, entries: [question, { kind: "answered", reply: "Here it is." }] });
    setup("viewing", { chatAgents: availableAgents("claude-code"), turns });
    await chat.open(thread);
    turns.beginPoll()([working(thread.id)]);
    expect(dots().hidden).toBe(false);
    expect(turnProgress().textContent).toBe("1 listing · 2 reads · 1 staged change");
    expect(sweeping()).toBe(true);
    expect(fetchThread).toHaveBeenCalledOnce();
    turns.beginPoll()([]);
    await vi.waitFor(() => expect(transcript()).toEqual([question.text]));
    expect(fetchThread).toHaveBeenCalledTimes(2);
    expect(dots().hidden).toBe(true);
    expect(turnProgress().textContent).toBe("This thread is busy in another window.");
    expect(sweeping()).toBe(false);
    turns.beginPoll()([]);
    await vi.waitFor(() => expect(transcript()).toEqual([question.text, "Here it is."]));
    turns.beginPoll()([]);
    expect(fetchThread).toHaveBeenCalledTimes(3);
    expect(postAgentChat).not.toHaveBeenCalled();
  });

  it("retries a missed owner check on the next poll without sending anything", async () => {
    const turns = createChatTurns();
    const thread: ThreadSummary = { ...kept("f", "Scene"), agent: "codex" };
    const question = { kind: "asked" as const, text: "Read the scene" };
    vi.mocked(fetchThread)
      .mockResolvedValueOnce({ thread, entries: [question], agentBusy: true })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ thread, entries: [question, { kind: "answered", reply: "Read." }] });
    setup("viewing", { chatAgents: availableAgents("codex"), turns });
    await chat.open(thread);
    type("follow up");
    turns.beginPoll()([]);
    expect(sendButton().disabled).toBe(true);
    await vi.waitFor(() => {
      turns.beginPoll()([]);
      expect(transcript()).toEqual(["Read the scene", "Read."]);
    });
    expect(sendButton().disabled).toBe(false);
    expect(input().value).toBe("follow up");
    expect(fetchThread).toHaveBeenCalledTimes(3);
    expect(postAgentChat).not.toHaveBeenCalled();
  });

  it.each([true, false])("checks ownership after a rejected send on an open thread (held: %s)", async (held) => {
    const turns = createChatTurns();
    const thread: ThreadSummary = { ...kept("b", "Scene"), agent: "codex" };
    const log: ThreadLogResponse = { thread, entries: [{ kind: "answered", reply: "Ready." }] };
    vi.mocked(fetchThread)
      .mockResolvedValueOnce(log)
      .mockResolvedValueOnce(
        held
          ? { ...log, agentBusy: true, entries: [...log.entries, { kind: "asked", text: "From another host" }] }
          : log,
      );
    setup("viewing", { chatAgents: availableAgents("codex"), turns });
    await chat.open(thread);
    vi.mocked(postAgentChat).mockRejectedValueOnce(new ApiError("Busy login", 409, { threadBusy: true }));
    await say("  my draft  ");
    await vi.waitFor(() => expect(fetchThread).toHaveBeenCalledTimes(2));
    expect(input().value).toBe("  my draft  ");
    expect(sendButton().disabled).toBe(held);
    if (held) expect(transcript()).toEqual(["Ready.", "From another host"]);
    else expect(document.querySelector("#chat-messages [role=alert]")?.textContent).toContain("Busy login");
    expect(postAgentChat).toHaveBeenCalledOnce();
  });
});

describe("stopping an observed turn", () => {
  async function observe(agent: ChatAgent = "codex") {
    const turns = createChatTurns();
    const chatAgents = availableAgents(agent);
    const thread = { ...kept("a", "Scene"), agent };
    const question = { kind: "asked" as const, text: "Edit the scene" };
    vi.mocked(fetchThread).mockResolvedValueOnce({ thread, entries: [question], agentBusy: true });
    setup("viewing", { chatAgents, turns });
    await chat.open(thread);
    const progress = { ...working(thread.id), ...noActivity };
    turns.beginPoll()([progress]);
    return { turns, chatAgents, thread, question, progress };
  }

  it.each([
    ["codex", "Codex"],
    ["claude-subscription", "Claude Code"],
  ] as const)("stops the observed %s turn once and keeps the draft until the final poll", async (agent, label) => {
    const { turns, thread, question, progress } = await observe(agent);
    const pending = Promise.withResolvers<void>();
    vi.mocked(postChatStop).mockReturnValueOnce(pending.promise);
    expect(dots().hidden).toBe(false);
    expect(turnProgress().hidden).toBe(true);
    type("My draft");
    expect(sendButton().getAttribute("aria-label")).toBe("Send");
    expect(sendButton().disabled).toBe(true);
    expect(observerStop()?.type).toBe("button");
    expect(observerStop()?.getAttribute("aria-label")).toBe(`Stop ${label}`);
    observerStop()?.click();
    expect(dots().hidden).toBe(true);
    expect(turnProgress().textContent).toContain(`Stopping ${label}`);
    expect(postChatStop).toHaveBeenCalledWith({ thread: thread.id, turn: progress.turn });
    turns.beginPoll()([{ ...progress, read: 2 }]);
    expect(turnProgress().textContent).toBe(`Stopping ${label} · 2 reads`);
    expect(sweeping()).toBe(false);
    expect(observerStop()?.disabled).toBe(true);
    expect(dots().hidden).toBe(true);
    observerStop()?.click();
    pending.resolve();
    await pending.promise;
    turns.beginPoll()([{ ...progress, phase: "stopping" }]);
    expect(observerStop()?.disabled).toBe(true);
    expect(sendButton().disabled).toBe(true);
    press({});
    expect(input().value).toBe("My draft");
    expect(postChatStop).toHaveBeenCalledOnce();
    expect(fetchThread).toHaveBeenCalledOnce();
    const message = "The agent turn was cancelled.";
    vi.mocked(fetchThread).mockResolvedValueOnce({ thread, entries: [question, { kind: "failed", message }] });
    turns.beginPoll()([]);
    await vi.waitFor(() => expect(document.querySelector("#chat-messages")?.textContent).toContain(message));
    expect(observerStop()).toBeUndefined();
    expect(sendButton().disabled).toBe(false);
    expect(input().value).toBe("My draft");
    expect(postAgentChat).not.toHaveBeenCalled();
    expect(postChat).not.toHaveBeenCalled();
  });

  it("withdraws Stop when the thread's agent becomes unavailable", async () => {
    const { chatAgents } = await observe("claude-code");
    const stop = observerStop();
    expect(stop?.disabled).toBe(false);
    chatAgents.set([]);
    expect(observerStop()).toBeUndefined();
    stop?.click();
    expect(postChatStop).not.toHaveBeenCalled();
  });

  it.each(["success", "failure"])(
    "ignores stale Stop clicks and late %s when a newer turn takes over",
    async (result) => {
      const { turns, thread } = await observe();
      const stale = observerStop();
      expect(stale?.disabled).toBe(false);
      turns.beginPoll()([working(thread.id, "second")]);
      stale?.click();
      expect(postChatStop).not.toHaveBeenCalled();
      const pending = Promise.withResolvers<void>();
      vi.mocked(postChatStop).mockReturnValueOnce(pending.promise);
      observerStop()?.click();
      expect(postChatStop).toHaveBeenCalledWith({ thread: thread.id, turn: "second" });
      turns.beginPoll()([working(thread.id, "third")]);
      if (result === "success") pending.resolve();
      else pending.reject(new ApiError("Turn ended", 409));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(document.querySelector("#right-sidebar-chat")?.textContent).not.toContain("Could not stop");
      expect(observerStop()?.disabled).toBe(false);
      observerStop()?.click();
      expect(postChatStop).toHaveBeenLastCalledWith({ thread: thread.id, turn: "third" });
    },
  );

  it("allows retry after a failed Stop while the observed turn remains active", async () => {
    const { turns, progress } = await observe();
    vi.mocked(postChatStop).mockRejectedValueOnce(new Error("offline"));
    observerStop()?.click();
    await vi.waitFor(() =>
      expect(document.querySelector("#right-sidebar-chat")?.textContent).toContain("Could not stop"),
    );
    turns.beginPoll()([{ ...progress, read: 12 }]);
    expect(turnProgress().textContent).toBe("Could not stop the turn. Try again. · 12 reads");
    expect(dots().hidden).toBe(false);
    expect(sweeping()).toBe(false);
    expect(observerStop()?.disabled).toBe(false);
    observerStop()?.click();
    expect(postChatStop).toHaveBeenCalledTimes(2);
    expect(postAgentChat).not.toHaveBeenCalled();
  });

  it("lets the observer retry a Stop that failed while hidden if the same turn is still active", async () => {
    const { turns, progress } = await observe();
    const stop = Promise.withResolvers<void>();
    vi.mocked(postChatStop).mockReturnValueOnce(stop.promise);
    observerStop()?.click();
    turns.suspend();
    stop.reject(new Error("offline"));
    await stop.promise.catch(() => {});
    expect(observerStop()).toBeUndefined();
    turns.beginPoll()([progress]);
    expect(turnProgress().textContent).toBe("Could not stop the turn. Try again.");
    expect(dots().hidden).toBe(false);
    expect(observerStop()?.disabled).toBe(false);
  });
});

describe("Claude Code turn progress", () => {
  it("keeps the draft and the other window's progress when a send races the first poll", async () => {
    const turns = createChatTurns();
    const thread: ThreadSummary = { ...kept("a", "Scene"), agent: "claude-code" };
    setup("suggesting", { chatAgents: availableAgents("claude-code"), turns });
    vi.mocked(fetchThread).mockResolvedValueOnce({ thread, entries: [] });
    await chat.open(thread);
    vi.mocked(postAgentChat).mockImplementationOnce(async () => {
      turns.beginPoll()([working(thread.id)]);
      throw new ApiError("A turn is already running.", 409, { threadBusy: true });
    });
    await say("  follow up  ");
    expect(input().value).toBe("  follow up  ");
    expect(transcript()).toEqual([]);
    expect(sendButton().disabled).toBe(true);
    expect(sendButton().getAttribute("aria-label")).toBe("Send");
    expect(turnProgress().hidden).toBe(false);
    press({});
    expect(postAgentChat).toHaveBeenCalledOnce();
  });

  it("keeps a failed prompt in the transcript when a conflict can follow model use", async () => {
    const deps = setup("suggesting", { chatAgents: availableAgents("claude-code"), turns: createChatTurns() });
    pickModel(deps);
    vi.mocked(postAgentChat).mockRejectedValueOnce(new ApiError("The agent timed out.", 409));
    await say("edit once");
    expect(input().value).toBe("");
    expect(transcript()).toEqual(["edit once"]);
    expect(postAgentChat).toHaveBeenCalledOnce();
  });

  it("shows what an unfinished turn had said before why it stopped", async () => {
    const deps = setup("suggesting", { chatAgents: availableAgents("claude-code"), turns: createChatTurns() });
    pickModel(deps);
    const message = "The agent stopped responding.";
    vi.mocked(postAgentChat).mockRejectedValueOnce(new ApiError(message, 409, { message, reply: "Half of it" }));
    await say("edit once");
    expect(transcript()).toEqual(["edit once", "Half of it"]);
    const shown = [...document.querySelectorAll("#chat-messages .inline-error")].map((el) => el.textContent);
    expect(shown).toEqual([message]);
  });

  it("keeps juggling through local progress, shows only activity counts and ignores a late poll", async () => {
    const turns = createChatTurns();
    const deps = setup("suggesting", { chatAgents: availableAgents("claude-code"), turns });
    pickModel(deps);
    const reply = Promise.withResolvers<ChatResponse>();
    vi.mocked(postAgentChat).mockReturnValueOnce(reply.promise);
    type("look around");
    press({});
    await vi.waitFor(() => expect(postAgentChat).toHaveBeenCalledOnce());
    const threadId = vi.mocked(postAgentChat).mock.calls[0][0].thread;
    const current = working(threadId);
    turns.suspend();
    turns.beginPoll()([working("another")]);
    expect(turnProgress().hidden).toBe(true);
    turns.beginPoll()([{ ...current, phase: "starting", ...noActivity }]);
    expect(dots().hidden).toBe(false);
    expect(turnProgress().hidden).toBe(true);
    turns.beginPoll()([{ ...current, listed: 0, staged: 0 }]);
    expect(turnProgress().textContent).toBe("2 reads");
    turns.beginPoll()([current]);
    expect(dots().hidden).toBe(false);
    expect(turnProgress().hidden).toBe(false);
    expect(turnProgress().textContent).toBe("1 listing · 2 reads · 1 staged change");
    turns.beginPoll()([{ ...current, phase: "replying" }]);
    expect(dots().hidden).toBe(false);
    expect(turnProgress().textContent).toBe("1 listing · 2 reads · 1 staged change");
    expect(sendButton().getAttribute("aria-label")).toBe("Stop Claude Code");
    const late = turns.beginPoll();
    reply.resolve({ reply: "Finished." });
    await vi.waitFor(() => expect(input().disabled).toBe(false));
    late([current]);
    expect(turnProgress().hidden).toBe(true);
    expect(dots().hidden).toBe(true);
    expect(transcript()).toEqual(["look around", "Finished."]);
    expect(fetchThread).not.toHaveBeenCalled();
  });

  it("picks up a whole turn and its review missed while hidden without sending or replacing the draft", async () => {
    const turns = createChatTurns();
    const reviews = createThreadReviews(vi.fn());
    const thread: ThreadSummary = { ...kept("a", "Scene"), agent: "codex" };
    const first = { kind: "answered" as const, reply: "First reply." };
    const summary = {
      id: thread.id,
      setId: "set",
      version: 1,
      changes: [{ path: "Scene.md", kind: "edit" as const }],
      jobs: 0,
      recoveries: 0,
    };
    vi.mocked(fetchThreadReview).mockResolvedValueOnce({
      ...summary,
      changes: [{ path: "Scene.md", kind: "edit", actors: ["assistant"] }],
      pendingJobs: [],
      recovered: [],
    });
    vi.mocked(fetchThread).mockResolvedValueOnce({ thread, entries: [first] });
    setup("viewing", { chatAgents: availableAgents("codex"), turns, reviews });
    await chat.open(thread);
    turns.beginPoll()([]);
    input().focus();
    type("my draft");
    turns.suspend();
    const latest = Promise.withResolvers<ThreadLogResponse>();
    vi.mocked(fetchThread).mockReturnValueOnce(latest.promise);
    turns.beginPoll()([]);
    reviews.update([summary]);
    type("my revised draft");
    input().setSelectionRange(3, 10);
    latest.resolve({
      thread,
      entries: [first, { kind: "asked", text: "Revise" }, { kind: "answered", reply: "Ready." }],
    });
    await vi.waitFor(() => expect(transcript()).toEqual(["First reply.", "Revise", "Ready."]));
    turns.beginPoll()([]);
    expect(fetchThread).toHaveBeenCalledTimes(2);
    expect(document.querySelectorAll(".thread-review-actions button:enabled")).toHaveLength(2);
    expect(observerStop()).toBeUndefined();
    expect(sendButton().disabled).toBe(false);
    expect(document.activeElement).toBe(input());
    expect([input().value, input().selectionStart, input().selectionEnd]).toEqual(["my revised draft", 3, 10]);
    expect(postAgentChat).not.toHaveBeenCalled();
    expect(postChat).not.toHaveBeenCalled();
  });

  it("refreshes the thread list without opening another window's thread over a new draft", async () => {
    const turns = createChatTurns();
    const late = Promise.withResolvers<ThreadSummary[]>();
    vi.mocked(fetchThreads).mockReturnValueOnce(late.promise);
    const deps = setup("viewing", { chatAgents: availableAgents("claude-code"), turns });
    pickModel(deps);
    type("a new question");
    turns.suspend();
    const other: ThreadSummary = { ...kept("b", "Other"), agent: "claude-code" };
    vi.mocked(fetchThreads).mockResolvedValueOnce([other]);
    turns.beginPoll()([]);
    await vi.waitFor(() => expect(deps.list?.get().threads).toEqual([other]));
    late.resolve([]);
    await late.promise;
    expect(deps.list?.get().threads).toEqual([other]);
    expect(input().value).toBe("a new question");
    expect(fetchThread).not.toHaveBeenCalled();
    expect(postAgentChat).not.toHaveBeenCalled();
  });

  it("keeps a local refusal when returning to an unchanged log, even after repeated failed reads", async () => {
    const turns = createChatTurns();
    const thread: ThreadSummary = { ...kept("a", "Scene"), agent: "codex" };
    const log: ThreadLogResponse = { thread, entries: [{ kind: "answered", reply: "Ready." }] };
    vi.mocked(fetchThread).mockResolvedValue(log);
    setup("viewing", { chatAgents: availableAgents("codex"), turns });
    await chat.open(thread);
    vi.mocked(postAgentChat).mockRejectedValueOnce(new ApiError("Sign in again.", 403));
    await say("Make changes");
    const retries = () => document.querySelectorAll<HTMLButtonElement>("#chat-messages [role=alert] button");
    for (let i = 0; i < 2; i++) {
      turns.suspend();
      vi.mocked(fetchThread).mockRejectedValueOnce(new Error("offline"));
      turns.beginPoll()([]);
      await vi.waitFor(() => expect(retries()).toHaveLength(1));
    }
    retries()[0].click();
    await vi.waitFor(() => expect(fetchThread).toHaveBeenCalledTimes(4));
    expect(retries()).toHaveLength(0);
    expect(transcript()).toEqual(["Ready.", "Make changes"]);
    expect(document.querySelector("#chat-messages [role=alert]")?.textContent).toContain("Sign in again.");
    expect(postAgentChat).toHaveBeenCalledOnce();
  });

  it("withdraws an observed Stop while away and reads the finished turn only once", async () => {
    const turns = createChatTurns();
    const thread: ThreadSummary = { ...kept("a", "Scene"), agent: "claude-subscription" };
    vi.mocked(fetchThread)
      .mockResolvedValueOnce({ thread, entries: [] })
      .mockResolvedValueOnce({ thread, entries: [{ kind: "answered", reply: "Done." }] });
    setup("viewing", { chatAgents: availableAgents("claude-subscription"), turns });
    await chat.open(thread);
    type("next");
    turns.beginPoll()([working(thread.id)]);
    const stale = observerStop();
    expect(stale).toBeDefined();
    turns.suspend();
    expect(observerStop()).toBeUndefined();
    expect(sendButton().disabled).toBe(true);
    stale?.click();
    expect(postChatStop).not.toHaveBeenCalled();
    turns.beginPoll()([]);
    await vi.waitFor(() => expect(transcript()).toEqual(["Done."]));
    expect(fetchThread).toHaveBeenCalledTimes(2);
    expect(sendButton().disabled).toBe(false);
    expect(observerStop()).toBeUndefined();
  });

  it("protects a busy thread in another window, then loads its final log without stealing a draft", async () => {
    const turns = createChatTurns();
    const reviews = createThreadReviews(vi.fn());
    const thread: ThreadSummary = { ...kept("a", "Scene"), agent: "claude-subscription" };
    const question = { kind: "asked" as const, text: "Draft the opening" };
    const summary = {
      id: thread.id,
      setId: "set",
      version: 2,
      changes: [{ path: "Scene.md", kind: "edit" as const }],
      jobs: 0,
      recoveries: 0,
    };
    reviews.update([summary]);
    vi.mocked(fetchThreadReview).mockResolvedValueOnce({
      ...summary,
      changes: [{ path: "Scene.md", kind: "edit", actors: ["assistant"] }],
      pendingJobs: [],
      recovered: [],
    });
    vi.mocked(fetchThread).mockResolvedValueOnce({ thread, entries: [question] });
    turns.beginPoll()([working(thread.id)]);
    setup("viewing", { chatAgents: availableAgents("claude-subscription"), turns, reviews });
    await chat.open(thread);
    const controls = () => [...document.querySelectorAll<HTMLButtonElement>(".thread-review-actions button")];
    await vi.waitFor(() => expect(controls()).toHaveLength(2));
    expect(controls().every((button) => button.disabled)).toBe(true);
    expect(turnProgress().hidden).toBe(false);
    input().focus();
    type("my follow-up");
    input().setSelectionRange(1, 3);
    expect(input().disabled).toBe(false);
    expect(sendButton().disabled).toBe(true);
    expect(sendButton().getAttribute("aria-label")).toBe("Send");
    press({});
    expect(postAgentChat).not.toHaveBeenCalled();
    expect(input().value).toBe("my follow-up");
    turns.beginPoll()([{ ...working(thread.id), phase: "stopping" }]);
    expect(turnProgress().textContent).toContain("Stopping Claude Code");
    expect(dots().hidden).toBe(true);
    const final = Promise.withResolvers<ThreadLogResponse>();
    vi.mocked(fetchThread).mockReturnValueOnce(final.promise);
    turns.beginPoll()([]);
    turns.beginPoll()([]);
    type("my follow-up, revised");
    input().setSelectionRange(2, 7);
    final.resolve({
      thread,
      entries: [question, { kind: "answered", reply: "Opening ready." }],
    });
    await vi.waitFor(() => expect(transcript()).toEqual(["Draft the opening", "Opening ready."]));
    expect(fetchThread).toHaveBeenCalledTimes(2);
    expect(turnProgress().hidden).toBe(true);
    expect(controls().every((button) => !button.disabled)).toBe(true);
    expect(sendButton().disabled).toBe(false);
    expect(document.activeElement).toBe(input());
    expect([input().value, input().selectionStart, input().selectionEnd]).toEqual(["my follow-up, revised", 2, 7]);
    expect(postChat).not.toHaveBeenCalled();
    expect(postAgentChat).not.toHaveBeenCalled();
  });

  it("retries a failed final log read without resending or clearing a draft", async () => {
    const turns = createChatTurns();
    const thread: ThreadSummary = { ...kept("e", "Scene"), agent: "claude-code" };
    setup("viewing", { chatAgents: availableAgents("claude-code"), turns });
    vi.mocked(fetchThread)
      .mockResolvedValueOnce({ thread, entries: [] })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ thread, entries: [{ kind: "answered", reply: "Done." }] });
    await chat.open(thread);
    turns.beginPoll()([working(thread.id)]);
    type("next question");
    turns.beginPoll()([]);
    await vi.waitFor(() =>
      expect(document.querySelector("#chat-messages [role=alert]")?.textContent).toContain("latest reply"),
    );
    document.querySelector<HTMLButtonElement>("#chat-messages [role=alert] button")?.click();
    await vi.waitFor(() => expect(transcript()).toEqual(["Done."]));
    expect(input().value).toBe("next question");
    expect(postAgentChat).not.toHaveBeenCalled();
  });

  it("keeps a late observer refresh from replacing a newer local turn or another thread", async () => {
    const turns = createChatTurns();
    const owner: ThreadSummary = { ...kept("x", "Owner"), agent: "claude-code" };
    setup("viewing", { chatAgents: availableAgents("claude-code"), turns });
    vi.mocked(fetchThread).mockResolvedValueOnce({ thread: owner, entries: [] });
    await chat.open(owner);
    turns.beginPoll()([working(owner.id)]);
    expect(dots().hidden).toBe(false);
    chat.start();
    type("different draft");
    expect(turnProgress().hidden).toBe(true);
    expect(dots().hidden).toBe(true);
    expect(sendButton().disabled).toBe(false);
    const late = Promise.withResolvers<ThreadLogResponse>();
    vi.mocked(fetchThread).mockReturnValueOnce(late.promise);
    turns.beginPoll()([]);
    expect(input().value).toBe("different draft");
    await chat.open(owner);
    await sendTurn();
    late.resolve({ thread: owner, entries: [{ kind: "answered", reply: "Old answer" }] });
    await late.promise;
    await Promise.resolve();
    expect(transcript()).toEqual(["go", "Ready for review."]);
  });
});

describe("the chat composer", () => {
  it("offers Send only while there is text to send", () => {
    expect(sendButton().disabled).toBe(true);
    type("  ");
    expect(sendButton().disabled).toBe(true);
    type("Tighten this");
    expect(sendButton().disabled).toBe(false);
  });

  it("sends on Enter and leaves Shift+Enter and a composing IME's Enter to the text", async () => {
    type("first line");
    expect(press({ shiftKey: true }).defaultPrevented).toBe(false);
    expect(press({ isComposing: true }).defaultPrevented).toBe(false);
    expect(postChat).not.toHaveBeenCalled();

    expect(press({}).defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(input().disabled).toBe(false));
    expect(vi.mocked(postChat).mock.calls[0]?.[1]).toMatchObject({ scope: "", message: "first line" });
    // The turn names the model, effort and mode the chips named when it was sent.
    expect(vi.mocked(postChat).mock.calls[0]?.[2]).toEqual({ model: "", effort: "high", mode: "suggesting" });
    expect(input().value).toBe("");
    expect(sendButton().disabled).toBe(true);
    expect(document.querySelector("#chat-messages .chat-message.assistant")?.textContent).toBe("Noted.");
  });

  it("sends the original model, effort and mode when another thread opens during a save", async () => {
    const save = Promise.withResolvers<undefined>();
    const first = { model: "local/one", effort: "high", mode: "viewing" } as const;
    const other = kept("b", "Other", "B");
    vi.mocked(fetchThread).mockResolvedValueOnce({ thread: other, entries: [] });
    const request = vi.fn<ChatDeps["chatPick"]["request"]>().mockReturnValue(first);
    setup("viewing", { chatPick: { ...testChatPick(), request }, flushPendingSave: () => save.promise });
    screen = { ...screen, focused: { view: "document", path: "A/one.md" } };
    look("A", "A");
    type("Summarize this");
    press({});
    await chat.open(other);
    expect(postChat).not.toHaveBeenCalled();
    request.mockReturnValue({ model: "remote/two", effort: "low", mode: "editing" });
    save.resolve(undefined);
    await vi.waitFor(() => expect(postChat).toHaveBeenCalledOnce());
    expect(vi.mocked(postChat).mock.calls[0]).toEqual([
      { view: "document", path: "A/one.md" },
      expect.objectContaining({ scope: "A", message: "Summarize this" }),
      first,
      undefined,
    ]);
  });

  it.each([false, true])("keeps a message unsent on a save conflict (external %s)", async (external) => {
    const deps = setup("viewing", {
      chatAgents: availableAgents("codex"),
      flushPendingSave: async () => ({ conflictPaths: ["Note.md"], failedPaths: [] }),
    });
    if (external) pickModel(deps, "Codex");
    screen = { ...screen, focused: { view: "document", path: "Note.md" } };
    await say("  Explain this  ");
    expect(postChat).not.toHaveBeenCalled();
    expect(postAgentChat).not.toHaveBeenCalled();
    expect(input().value).toBe("  Explain this  ");
    expect(transcript()).toEqual([]);
    expect(document.querySelector(".chat-attached-note")?.textContent).toContain("Note.md has a save conflict");
    expect(deps.list?.get().working).toBeUndefined();
    expect(deps.list?.get().started).toEqual([]);
    expect(sendButton().disabled).toBe(false);
    expect(modelButton().disabled).toBe(false);
  });

  it("keeps another window's turn active when a save fails before sending", async () => {
    const save = Promise.withResolvers<undefined>();
    const turns = createChatTurns();
    const thread: ThreadSummary = { ...kept("b", "Scene"), agent: "codex" };
    vi.mocked(fetchThread).mockResolvedValueOnce({ thread, entries: [] });
    setup("viewing", { chatAgents: availableAgents("codex"), turns, flushPendingSave: () => save.promise });
    await chat.open(thread);
    type("Read the scene");
    press({});
    turns.beginPoll()([working(thread.id)]);
    save.reject(new Error("Save interrupted"));
    await vi.waitFor(() => expect(input().disabled).toBe(false));
    expect(postAgentChat).not.toHaveBeenCalled();
    expect(input().value).toBe("Read the scene");
    expect(turns.busy(thread.id)).toBe(true);
    expect(sendButton().disabled).toBe(true);
  });

  it("gives Enter to the `/` list while it shows a skill, and sends the name picked as text", async () => {
    const review = { folder: "review", description: "Reviews a draft.", problems: [], private: false };
    vi.mocked(fetchSkills).mockResolvedValueOnce({
      version: "2",
      trusted: true,
      skills: [{ ...review, files: [{ path: "SKILL.md" }] }],
    });
    type("/re");
    await vi.waitFor(() => expect(document.querySelector(".skill-suggestions [role=option]")).not.toBeNull());
    expect(press({}).defaultPrevented).toBe(true);
    expect(input().value).toBe("/review ");
    expect(postChat).not.toHaveBeenCalled();

    press({});
    await vi.waitFor(() => expect(input().disabled).toBe(false));
    expect(vi.mocked(postChat).mock.calls[0]?.[1]).toMatchObject({ message: "/review" });
  });

  it("offers no skill that is only waiting to be kept", async () => {
    const reviews = createThreadReviews(vi.fn());
    setup("suggesting", { reviews });
    const changes = [
      { path: ".agents/skills/replan/SKILL.md", kind: "create" as const },
      { path: ".agents/skills/review/SKILL.md", kind: "edit" as const },
    ];
    reviews.update([{ id: "one", setId: "set", version: 1, changes, jobs: 0, recoveries: 0 }]);
    const skill = (folder: string) => ({ folder, description: "Helps.", problems: [], private: false });
    vi.mocked(fetchSkills).mockResolvedValueOnce({
      version: "2",
      trusted: true,
      skills: ["replan", "review"].map((name) => ({ ...skill(name), files: [{ path: "SKILL.md" }] })),
    });
    type("/re");
    const offered = () =>
      [...document.querySelectorAll(".skill-suggestions [role=option]")].map((option) => option.textContent);
    await vi.waitFor(() => expect(offered()).toHaveLength(1));
    expect(offered()[0]).toContain("review");
  });

  it("shows a refused turn's message with the link to the setting that fixes it", async () => {
    const refusal = new SetupError("No model selected.", { kind: "defaultModel", output: "text" });
    vi.mocked(postChat).mockRejectedValueOnce(refusal);
    type("hello");
    press({});
    await vi.waitFor(() => expect(input().disabled).toBe(false));
    const failure = [...document.querySelectorAll("#chat-messages .inline-error")].at(-1);
    expect(failure?.querySelector(".inline-error-message")?.textContent).toBe("No model selected.");
    expect(failure?.querySelector(".setting-link")?.textContent).toBe("Go to AI Models settings");
  });
});

describe("next prompt suggestions", () => {
  const response = { reply: "The ending feels rushed.", suggestionId: "this-reply" };
  const suggestion = "Which lines would you change?";
  const hint = () => document.querySelector(".chat-suggestion") as HTMLButtonElement;
  const predict = async () => {
    vi.mocked(postChat).mockResolvedValueOnce(response);
    await say("Review the scene");
  };

  it.each(["Tab", "ArrowRight", "click"])("inserts an editable draft with %s and waits for Send", async (key) => {
    vi.mocked(postChatSuggestion).mockResolvedValueOnce(suggestion);
    await predict();
    expect(postChatSuggestion).toHaveBeenCalledExactlyOnceWith(threadSent(0), response.suggestionId, expect.anything());
    expect(transcript()).toEqual(["Review the scene", response.reply]);
    expect(input().placeholder).toBe("");
    expect(hint().textContent).toBe(suggestion);
    expect(hint().hidden).toBe(false);
    expect(input().value).toBe("");
    expect(sendButton().disabled).toBe(true);
    expect(press({ key: "Tab", shiftKey: true }).defaultPrevented).toBe(false);
    expect(press({ key: "ArrowRight", isComposing: true }).defaultPrevented).toBe(false);
    if (key === "click") hint().click();
    else expect(press({ key }).defaultPrevented).toBe(true);
    expect(postChat).toHaveBeenCalledOnce();
    expect(input().value).toBe(suggestion);
    expect(input().selectionStart).toBe(suggestion.length);
    expect(document.activeElement).toBe(input());
    expect(sendButton().disabled).toBe(false);
    expect(hint().hidden).toBe(true);
    expect(input().placeholder).toBe("Ask anything");

    await say(`${suggestion} Show me.`);
    expect(vi.mocked(postChat).mock.calls[1][1].message).toBe(`${suggestion} Show me.`);
  });

  it("dismisses on Escape or typing and leaves Tab alone after dismissal", async () => {
    vi.mocked(postChatSuggestion).mockResolvedValue(suggestion);
    await predict();
    expect(press({ key: "Escape" }).defaultPrevented).toBe(true);
    expect(input().placeholder).toBe("Ask anything");
    expect(press({ key: "Tab" }).defaultPrevented).toBe(false);
    await predict();
    type("try");
    type("");
    expect(input().placeholder).toBe("Ask anything");
    expect(hint().hidden).toBe(true);
  });

  it.each(["typing", "a new thread", "switching off"])("cancels a late prediction on %s", async (reason) => {
    const { promptSuggestions } = setup();
    const pending = Promise.withResolvers<string>();
    vi.mocked(postChatSuggestion).mockReturnValueOnce(pending.promise);
    await predict();
    expect(input().disabled).toBe(false);
    expect(transcript()).toEqual(["Review the scene", response.reply]);
    if (reason === "typing") {
      type("x");
      type("");
    } else if (reason === "a new thread") chat.start();
    else promptSuggestions.set(false);
    expect(vi.mocked(postChatSuggestion).mock.calls[0][2].aborted).toBe(true);
    pending.resolve(suggestion);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(input().placeholder).toBe("Ask anything");
    expect(hint().hidden).toBe(true);
  });

  it("withdraws a visible suggestion when disabled and skips further requests", async () => {
    const { promptSuggestions } = setup();
    vi.mocked(postChatSuggestion).mockResolvedValueOnce(suggestion);
    await predict();
    promptSuggestions.set(false);
    expect(hint().hidden).toBe(true);
    await predict();
    expect(postChatSuggestion).toHaveBeenCalledOnce();
    promptSuggestions.set(true);
    vi.mocked(postChatSuggestion).mockRejectedValueOnce(new Error("offline"));
    await predict();
    expect(postChatSuggestion).toHaveBeenCalledTimes(2);
    expect(input().placeholder).toBe("Ask anything");
    expect(document.querySelector("#chat-messages .inline-error")).toBeNull();
  });
});

describe("what a turn carries", () => {
  const form = () => document.querySelector("#chat-form") as HTMLElement;
  const chips = () =>
    [...document.querySelectorAll("#chat-form .chat-attached-chip")].map((chip) => chip.textContent?.trim());
  const note = () => document.querySelector(".chat-attached-note") as HTMLElement;

  // A drag over the composer and its drop: a tree row's by its path, or
  // files from the desktop. Answers whether the composer took it.
  function dropOnComposer(carried: { path: string; folder?: boolean } | { files: File[] }): boolean {
    const data =
      "path" in carried
        ? { "text/plain": carried.path, [DRAGGED_ENTRY_TYPE]: carried.folder ? "directory" : "file" }
        : undefined;
    const files = "files" in carried ? carried.files : undefined;
    const over = fakeDrag("dragover", { data, files }).event;
    form().dispatchEvent(over);
    form().dispatchEvent(fakeDrag("drop", { data, files }).event);
    return over.defaultPrevented;
  }

  it.each(["Claude Code", "Codex"])(
    "blocks non-image attachments before sending to %s and rejects new text drops and skill suggestions",
    async (name) => {
      const deps = setup("suggesting", { chatAgents: availableAgents("claude-code", "codex") });
      dropOnComposer({ path: "cast/ada.md" });
      pickModel(deps, name);
      expect(form().textContent).not.toContain("Text only");
      await sendTurn();
      expect(note().textContent).toContain("Remove attachments");
      expect(input().value).toBe("go");
      expect(postAgentChat).not.toHaveBeenCalled();
      document.querySelector<HTMLButtonElement>(".chat-attached-remove")?.click();
      dropOnComposer({ path: "cast/mira.md" });
      expect(chips()).toEqual([]);
      expect(note().textContent).toContain(`${name} accepts only images as attachments.`);
      vi.mocked(fetchSkills).mockClear();
      type("/");
      expect(fetchSkills).not.toHaveBeenCalled();
      expect(postChatFile).not.toHaveBeenCalled();
    },
  );

  it("sends attachments and offers skills in the built-in assistant's thread where changes wait for review", async () => {
    const reviews = createThreadReviews(vi.fn());
    setup("suggesting", { reviews });
    reviews.update([]);
    vi.mocked(fetchSkills).mockClear();
    type("/");
    expect(fetchSkills).toHaveBeenCalled();
    type("");
    dropOnComposer({ path: "cast/ada.md" });
    dropOnComposer({ path: "cast", folder: true });
    dropOnComposer({ path: "lib:footage/still.png" });
    expect(note().hidden).toBe(true);
    await sendTurn();
    expect(vi.mocked(postChat).mock.calls[0]?.[1]).toMatchObject({
      message: "go",
      attached: [{ path: "cast/ada.md" }, { path: "cast", folder: true }, { path: "lib:footage/still.png" }],
    });
    expect(chips()).toEqual([]);
  });

  it("withdraws a prompt suggestion when a file is attached", async () => {
    vi.mocked(postChat).mockResolvedValueOnce({ reply: "Done.", suggestionId: "reply" });
    vi.mocked(postChatSuggestion).mockResolvedValueOnce("What about the second scene?");
    await sendTurn();
    expect(document.querySelector(".chat-suggestion")?.textContent).toBe("What about the second scene?");
    dropOnComposer({ path: "cast/ada.md" });
    expect(input().placeholder).toBe("Ask anything");
    expect(press({ key: "Tab" }).defaultPrevented).toBe(false);
    expect(chips()).toEqual(["cast/ada.md"]);
  });

  it("sends a dropped entry with the turn and shows it under the message", async () => {
    expect(dropOnComposer({ path: "cast/ada.md" })).toBe(true);
    dropOnComposer({ path: "cast", folder: true });
    dropOnComposer({ path: "cast/ada.md" });
    expect(chips()).toEqual(["cast/ada.md", "cast"]);

    await sendTurn();
    expect(vi.mocked(postChat).mock.calls[0]?.[1]).toMatchObject({
      message: "go",
      attached: [{ path: "cast/ada.md" }, { path: "cast", folder: true }],
    });
    expect(chips()).toEqual([]);
    const sent = document.querySelector("#chat-messages .chat-message.user .chat-attached.sent");
    expect(sent?.querySelectorAll(".chat-attached-chip")).toHaveLength(2);
  });

  it("keeps the draft and chips after a failed save and sends them once after retry", async () => {
    const flush = vi.fn<ChatDeps["flushPendingSave"]>().mockResolvedValue(undefined);
    flush.mockResolvedValueOnce({ conflictPaths: [], failedPaths: ["cast/ada.md"], message: "Disk full." });
    setup("suggesting", { flushPendingSave: flush });
    dropOnComposer({ path: "cast/ada.md" });
    await say("Read this");
    expect(postChat).not.toHaveBeenCalled();
    expect(input().value).toBe("Read this");
    expect(chips()).toEqual(["cast/ada.md"]);
    expect(note().textContent).toContain("cast/ada.md couldn't be saved (Disk full)");
    expect(newThreadButton().disabled).toBe(true);
    press({});
    await vi.waitFor(() => expect(postChat).toHaveBeenCalledOnce());
    expect(vi.mocked(postChat).mock.calls[0][1]).toMatchObject({
      message: "Read this",
      attached: [{ path: "cast/ada.md" }],
    });
    expect(chips()).toEqual([]);
    expect(note().hidden).toBe(true);
  });

  it("sends a turn with no chips as words alone", async () => {
    await sendTurn();
    expect(vi.mocked(postChat).mock.calls[0]?.[1]).not.toHaveProperty("attached");
  });

  it("refuses a video, saying why, and takes a chip off when asked", () => {
    dropOnComposer({ path: "shots/take.mp4" });
    expect(chips()).toEqual([]);
    expect(note().hidden).toBe(false);
    expect(note().textContent).toContain("can't watch a video");

    dropOnComposer({ path: "cast/ada.md" });
    expect(note().hidden).toBe(true);
    document.querySelector<HTMLButtonElement>('button[aria-label="Remove ada.md"]')?.click();
    expect(chips()).toEqual([]);
  });

  it("names the library the assistant can't see, beside the way to its Properties", () => {
    const run = vi.fn(async () => true);
    setup("suggesting", { commands: { run } });
    const footage = { id: "footage", label: "Footage", access: "read-only", path: "/f", missing: false } as const;
    setLibraryPermissions([{ ...footage, assistant: "none" }]);
    dropOnComposer({ path: "lib:footage/day1/take_ 2 long generated name.png" });
    expect(chips()).toEqual([]);
    expect(note().textContent).toBe(`The assistant can't see the library "Footage".Properties…`);

    note().querySelector<HTMLButtonElement>("button")?.click();
    expect(run).toHaveBeenCalledWith("library.assistant", expect.anything(), {
      kind: "library",
      ...footage,
      assistant: "none",
    });
    setLibraryPermissions([]);
  });

  it("keeps a desktop file with the thread as the turn goes, and refuses a kind it can't keep", async () => {
    const notes = new File(["# Notes"], "notes.md", { type: "text/markdown" });
    const archive = new File(["zip"], "old.zip", { type: "application/zip" });
    expect(dropOnComposer({ files: [notes, archive] })).toBe(true);
    expect(chips()).toEqual(["notes.md"]);
    expect(note().textContent).toContain(`"old.zip" stays out`);
    expect(postChatFile).not.toHaveBeenCalled();

    vi.mocked(postChatFile).mockResolvedValueOnce("notes 2.md");
    await sendTurn();
    expect(postChatFile).toHaveBeenCalledWith(threadSent(0), notes);
    expect(vi.mocked(postChat).mock.calls[0]?.[1]).toMatchObject({ attached: [{ file: "notes 2.md" }] });
  });

  it("does not carry an unfinished upload into a new view", async () => {
    const { switchView } = withViews();
    const upload = Promise.withResolvers<string>();
    vi.mocked(postChatFile).mockReturnValueOnce(upload.promise);
    dropOnComposer({ files: [new File(["a"], "a.txt", { type: "text/plain" })] });
    type("My draft");
    press({});
    expect(postChatFile).toHaveBeenCalledOnce();
    switchView();
    upload.resolve("a.txt");
    await upload.promise;
    await Promise.resolve();
    expect(postChat).not.toHaveBeenCalled();
    expect(input().value).toBe("My draft");
    expect(chips()).toEqual([]);
    press({});
    await vi.waitFor(() => expect(postChat).toHaveBeenCalledOnce());
    expect(vi.mocked(postChat).mock.calls[0][1]).not.toHaveProperty("attached");
  });

  it("leaves the message and its chips when a file doesn't go up, and doesn't send one twice", async () => {
    const first = new File(["a"], "a.txt", { type: "text/plain" });
    const second = new File(["b"], "b.csv", { type: "text/csv" });
    dropOnComposer({ files: [first, second] });
    vi.mocked(postChatFile).mockResolvedValueOnce("a.txt").mockRejectedValueOnce(new Error("The space is full."));

    await sendTurn();
    expect(postChat).not.toHaveBeenCalled();
    expect(input().value).toBe("go");
    expect(note().textContent).toBe("The space is full.");
    expect(chips()).toEqual(["a.txt", "b.csv"]);

    vi.mocked(postChatFile).mockResolvedValueOnce("b.csv");
    press({});
    await vi.waitFor(() => expect(postChat).toHaveBeenCalled());
    expect(postChatFile).toHaveBeenCalledTimes(3);
    expect(vi.mocked(postChatFile).mock.calls[2]?.[1]).toBe(second);
    expect(vi.mocked(postChat).mock.calls[0]?.[1]).toMatchObject({ attached: [{ file: "a.txt" }, { file: "b.csv" }] });
  });

  it("shows a reopened thread's message with what it carried", async () => {
    const latest = kept("a", "Act two");
    vi.mocked(fetchThreads).mockResolvedValue([latest]);
    vi.mocked(fetchThread).mockResolvedValue({
      thread: latest,
      entries: [{ kind: "asked", text: "read these", attached: [{ path: "cast/ada.md" }, { file: "notes.md" }] }],
    });
    setup();
    await vi.waitFor(() => expect(document.querySelector("#chat-messages .chat-attached.sent")).not.toBeNull());
    const sent = [...document.querySelectorAll("#chat-messages .chat-attached.sent .chat-attached-chip")];
    expect(sent.map((chip) => chip.textContent?.trim())).toEqual(["cast/ada.md", "notes.md"]);
    expect((sent[1] as HTMLElement).draggable).toBe(true);
  });

  // A file from outside the space names nothing to open, so its chip has none.
  it("opens the file chip menu on an entry's chip, with Remove while the turn is unsent", async () => {
    const deps = setup();
    const open = vi.mocked(deps.contextMenu.open);
    const rightClick = (chip: Element | undefined) => {
      const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 6 });
      chip?.dispatchEvent(event);
      return event;
    };
    const chipEls = () => [...document.querySelectorAll("#chat-form .chat-attached-chip")];
    dropOnComposer({ path: "cast", folder: true });
    dropOnComposer({ files: [new File(["# Notes"], "notes.md", { type: "text/markdown" })] });

    expect(rightClick(chipEls()[0]).defaultPrevented).toBe(true);
    const options = open.mock.lastCall?.[0];
    expect([options?.menu, options?.at, options?.ariaLabel]).toEqual([FILE_CHIP_MENU, { x: 5, y: 6 }, "Folder"]);
    expect(options?.arg).toEqual({ folder: "cast", remove: expect.any(Function) });
    open.mockClear();
    expect(rightClick(chipEls()[1]).defaultPrevented).toBe(false);
    expect(open).not.toHaveBeenCalled();

    chipRemoveOf(options?.arg)?.();
    expect(chips()).toEqual(["notes.md"]);

    dropOnComposer({ path: "cast/ada.md" });
    vi.mocked(postChatFile).mockResolvedValueOnce("notes.md");
    await sendTurn();
    const sent = document.querySelectorAll("#chat-messages .chat-attached.sent .chat-attached-chip");
    rightClick(sent[1]);
    expect(open.mock.lastCall?.[0]).toMatchObject({ menu: FILE_CHIP_MENU, arg: { file: "cast/ada.md" } });
    expect(open.mock.lastCall?.[0].arg).not.toHaveProperty("remove");
  });

  describe("a picture's chip", () => {
    const shownSrc = () => document.querySelector("#pane-host .file-preview-frame img")?.getAttribute("src");
    // A picture's chip by its path or name, which its tooltip holds; any
    // other by its text.
    const chipNamed = (text: string, within = "#chat-form") =>
      [...document.querySelectorAll<HTMLElement>(`${within} .chat-attached-chip`)].find(
        (chip) => chip.dataset.tooltip === text || chip.textContent?.trim() === text,
      );
    const press = (key: string) =>
      document
        .querySelector("#pane-host .stage-preview")
        ?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    const { createObjectURL, revokeObjectURL } = URL;
    beforeEach(() => {
      URL.createObjectURL = vi.fn((file: Blob) => `blob:${(file as File).name}`);
      URL.revokeObjectURL = vi.fn();
    });
    afterEach(() => {
      URL.createObjectURL = createObjectURL;
      URL.revokeObjectURL = revokeObjectURL;
    });

    function pictureChat(agent: ChatAgent, reviews?: ChatDeps["reviews"]) {
      const models = [{ id: "fast", name: "Fast" }];
      const deps = setup("suggesting", {
        chatAgents: availableAgents(agent),
        agentModels: new Emitter({ [agent]: { models } }),
        reviews,
      });
      pickModel(deps, "Fast");
    }

    it.each(["claude-code", "claude-subscription", "codex", "antigravity"] as const)(
      "sends a pasted screenshot and a dropped picture together to %s and previews their kept copies",
      async (agent) => {
        const reviews = createThreadReviews(vi.fn());
        reviews.update([]);
        pictureChat(agent, reviews);
        const paste = new Event("paste", { cancelable: true });
        Object.defineProperty(paste, "clipboardData", {
          value: { files: [new File(["fox"], "", { type: "image/png" })], types: ["Files"] },
        });
        input().dispatchEvent(paste);
        expect(paste.defaultPrevented).toBe(true);
        dropOnComposer({ files: [new File(["owl"], "owl.jpg", { type: "image/jpeg" })] });
        expect(chips()).toEqual(["@image_1", "@image_2"]);
        type("compare @ima");
        expect(document.querySelectorAll(".mention-suggestions [role=option]")).toHaveLength(2);
        vi.mocked(postAgentChat).mockResolvedValueOnce({
          reply: "Done.",
          attached: [{ file: "Pasted image 2.png" }, { file: "owl.jpg" }],
        });
        await say("compare @image_1 and @image_2.");
        const turn = vi.mocked(postAgentChat).mock.calls[0][0];
        expect(turn).toMatchObject({ agent, agentModel: "fast" });
        expect(turn.agentImages).toEqual([
          { name: "Pasted image.png", data: btoa("fox") },
          { name: "owl.jpg", data: btoa("owl") },
        ]);
        expect(turn).not.toHaveProperty("attached");
        expect(postChatFile).not.toHaveBeenCalled();
        expect(postChat).not.toHaveBeenCalled();
        expect(chips()).toEqual([]);
        expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
        const sent = "#chat-messages .chat-attached.sent";
        expect(chipNamed("Pasted image 2.png", sent)?.dataset.image).toBe("Pasted image 2.png");
        chipNamed("owl.jpg", sent)?.click();
        expect(shownSrc()).toBe(`/api/threads/images?id=${turn.thread}&name=owl.jpg`);
      },
    );

    it("sends only the authorized snapshot of a space picture and a flattened canvas with its regions", async () => {
      const deps = setup("suggesting", { chatAgents: availableAgents("codex") });
      dropOnComposer({ path: "renders/dawn.png" });
      pickModel(deps, "Codex");
      dropOnComposer({ path: "renders/sketch.canvas.html" });
      chipNamed("renders/sketch.canvas.html")?.click();
      press("s");
      const regions = [{ box: [0.35, 0.3, 0.3, 0.4] as [number, number, number, number] }];
      vi.mocked(fetchAgentPicture)
        .mockResolvedValueOnce(new Blob(["dawn"], { type: "image/png" }))
        .mockResolvedValueOnce(new Blob(["layers"], { type: "image/png" }));
      vi.mocked(postAgentChat).mockResolvedValueOnce({
        reply: "Done.",
        attached: [{ file: "dawn.png" }, { file: "sketch.png", regions }],
      });
      await say("Compare @image_1 to @region_1.");
      const [turn, signal] = vi.mocked(postAgentChat).mock.calls[0];
      const target = { thread: turn.thread, scope: turn.scope, agent: "codex" };
      expect(vi.mocked(fetchAgentPicture).mock.calls).toEqual([
        [target, { path: "renders/dawn.png" }, signal],
        [target, { path: "renders/sketch.canvas.html" }, signal],
      ]);
      expect(turn.agentImages).toEqual([
        { name: "dawn.png", data: btoa("dawn") },
        { name: "sketch.png", data: btoa("layers"), regions },
      ]);
      expect(document.querySelector("#chat-messages .chat-attached-regions")?.textContent).toBe("1 region");
    });

    it("keeps a reopened agent image available to the same thread alone", async () => {
      const latest = { ...kept("a", "First"), agent: "codex" as const };
      vi.mocked(fetchThread).mockResolvedValue({
        thread: latest,
        entries: [{ kind: "asked", text: "describe", attached: [{ file: "fox.png" }] }],
      });
      setup("suggesting", { chatAgents: availableAgents("codex") });
      await chat.open(latest);
      const sent = chipNamed("fox.png", "#chat-messages .chat-attached.sent");
      expect(sent?.dataset.image).toBe("fox.png");
      const drop = (thread: string) => {
        const data = { [CHAT_IMAGE_DRAG_TYPE]: JSON.stringify({ thread, name: "fox.png" }) };
        form().dispatchEvent(fakeDrag("drop", { data }).event);
      };
      drop("b".repeat(32));
      expect(chips()).toEqual([]);
      drop(latest.id);
      expect(chips()).toEqual(["@image_1"]);
      vi.mocked(fetchAgentPicture).mockResolvedValueOnce(new Blob(["fox"], { type: "image/png" }));
      await say("look again");
      expect(fetchAgentPicture).toHaveBeenCalledWith(
        { thread: latest.id, scope: "", agent: "codex" },
        { file: "fox.png" },
        expect.any(AbortSignal),
      );
      expect(vi.mocked(postAgentChat).mock.calls[0][0].agentImages).toEqual([{ name: "fox.png", data: btoa("fox") }]);
    });

    it("keeps the message and its chips through a command refusal and a denied picture read", async () => {
      const deps = setup("suggesting", { chatAgents: availableAgents("claude-code") });
      pickModel(deps, "Claude Code");
      dropOnComposer({ path: "lib:footage/library.png" });
      expect(chips()).toEqual([]);
      dropOnComposer({ path: "sketch.canvas.html" });
      await say("/login");
      expect(note().textContent).toContain("agent command");
      expect(fetchAgentPicture).not.toHaveBeenCalled();
      vi.mocked(fetchAgentPicture).mockRejectedValueOnce(new Error("No access to one of the layers."));
      await say("Describe this");
      expect(note().textContent).toContain("No access");
      expect(input().value).toBe("Describe this");
      expect(chips()).toEqual(["@image_1"]);
      expect(postAgentChat).not.toHaveBeenCalled();
    });

    it("keeps the explicitly chosen model and waits for sandbox activation before reading a picture", async () => {
      const onViewChange = vi.fn<NonNullable<ChatDeps["onViewChange"]>>();
      const pendingAgents = availableAgents("codex");
      const approval = Promise.withResolvers<boolean>();
      const ensureAgent = vi.fn(() => approval.promise);
      const deps = setup("suggesting", {
        chatAgents: availableAgents("codex"),
        agentModels: new Emitter({ codex: { models: [{ id: "fast", name: "Fast" }] } }),
        onViewChange,
        pendingAgents,
        ensureAgent,
      });
      pickModel(deps, "Fast");
      dropOnComposer({ path: "renders/dawn.png" });
      vi.mocked(fetchAgentPicture).mockResolvedValueOnce(new Blob(["dawn"], { type: "image/png" }));
      type("Describe this");
      sendButton().click();
      expect(ensureAgent).toHaveBeenCalledExactlyOnceWith("codex");
      onViewChange.mock.calls[0][0]();
      expect(fetchAgentPicture).not.toHaveBeenCalled();
      expect(input().value).toBe("Describe this");
      expect(chips()).toEqual(["@image_1"]);
      pendingAgents.set([]);
      approval.resolve(true);
      await vi.waitFor(() => expect(postAgentChat).toHaveBeenCalledOnce());
      expect(vi.mocked(postAgentChat).mock.calls[0][0]).toMatchObject({
        agent: "codex",
        agentModel: "fast",
        message: "Describe this",
        agentImages: [{ name: "dawn.png", data: btoa("dawn") }],
      });
      expect(postChat).not.toHaveBeenCalled();
    });

    it("doesn't send a picture prepared in a previous workspace view or clear a new draft on completion", async () => {
      const onViewChange = vi.fn<NonNullable<ChatDeps["onViewChange"]>>();
      const deps = setup("suggesting", { chatAgents: availableAgents("codex"), onViewChange });
      pickModel(deps, "Codex");
      const pending = Promise.withResolvers<Blob>();
      vi.mocked(fetchAgentPicture).mockReturnValueOnce(pending.promise);
      dropOnComposer({ path: "old.png" });
      type("Describe this");
      sendButton().click();
      await vi.waitFor(() => expect(fetchAgentPicture).toHaveBeenCalledOnce());
      onViewChange.mock.calls[0][0]();
      expect(vi.mocked(fetchAgentPicture).mock.calls[0][2].aborted).toBe(true);
      type("Different draft");
      dropOnComposer({ path: "new.png" });
      pending.resolve(new Blob(["old"], { type: "image/png" }));
      await pending.promise;
      await Promise.resolve();
      expect(input().value).toBe("Different draft");
      expect(chips()).toEqual(["@image_1"]);
      expect(chipNamed("new.png")).toBeDefined();
      expect(postAgentChat).not.toHaveBeenCalled();
      expect(postChat).not.toHaveBeenCalled();
    });

    it.each([
      ["codex", 32],
      ["antigravity", 30],
    ] as const)(
      "keeps the entire turn unsent if the combined pictures exceed the %s byte limit",
      async (agent, limit) => {
        pictureChat(agent);
        const files = ["a.png", "b.png"].map((name) => {
          const file = new File(["image"], name, { type: "image/png" });
          Object.defineProperty(file, "size", { value: (limit * 1024 * 1024) / 2 + 1 });
          return file;
        });
        dropOnComposer({ files });
        await say("Compare");
        expect(note().textContent).toContain(`${limit} MB`);
        expect(input().value).toBe("Compare");
        expect(chips()).toEqual(["@image_1", "@image_2"]);
        expect(postAgentChat).not.toHaveBeenCalled();
      },
    );

    it.each([
      new ApiError("Busy", 409, { threadBusy: true }),
      new ApiError("Missing", 409, { modelUnavailable: true }),
      new ApiError("Unsupported", 400, { imageRejected: true }),
      new ApiError("Unavailable", 403),
    ])("keeps a rejected image draft ready to resend after %s", async (error) => {
      const deps = setup("suggesting", { chatAgents: availableAgents("codex") });
      pickModel(deps, "Codex");
      dropOnComposer({ files: [new File(["cat"], "cat.png", { type: "image/png" })] });
      vi.mocked(postAgentChat).mockRejectedValueOnce(error);
      await say("  describe  ");
      expect(input().value).toBe("  describe  ");
      expect(chips()).toEqual(["@image_1"]);
      expect(document.querySelector<HTMLElement>("#chat-form .chat-attached")?.hidden).toBe(false);
      expect(URL.revokeObjectURL).not.toHaveBeenCalled();
      expect(document.querySelector(".chat-message.user")).toBeNull();
      await say("describe");
      expect(vi.mocked(postAgentChat).mock.calls[1][0].agentImages).toEqual([{ name: "cat.png", data: btoa("cat") }]);
      expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
      expect(chips()).toEqual([]);
    });

    it("opens a picture still on this computer, or the space's, over the open tab", () => {
      const fox = new File(["fox"], "fox.png", { type: "image/png" });
      const owl = new File(["owl"], "owl.png", { type: "image/png" });
      dropOnComposer({ files: [fox, owl] });
      dropOnComposer({ path: "renders/dawn.png" });
      dropOnComposer({ path: "cast/ada.md" });

      chipNamed("owl.png")?.click();
      expect(shownSrc()).toBe("blob:owl.png");
      expect(document.querySelector("#pane-host .media-hud-more")).toBeNull();
      // The preview keeps the focus the composer would take for its prompt.
      expect(document.activeElement).toBe(document.querySelector("#pane-host .stage-preview"));
      press("ArrowLeft");
      expect(shownSrc()).toBe("blob:fox.png");

      chipNamed("renders/dawn.png")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      expect(shownSrc()).toBe("/api/file/raw?path=renders%2Fdawn.png");
      expect(chipNamed("cast/ada.md")?.classList.contains("opens")).toBe(false);

      document.querySelector<HTMLButtonElement>('button[aria-label="Remove fox.png"]')?.click();
      expect(shownSrc()).toBe("/api/file/raw?path=renders%2Fdawn.png");
    });

    it("names each picture @image_N in the order of the chips, its path or name in the tooltip", () => {
      dropOnComposer({ path: "cast/ada.md" });
      dropOnComposer({ path: "renders/dawn.png" });
      dropOnComposer({ files: [new File(["fox"], "fox.png", { type: "image/png" })] });
      expect(chips()).toEqual(["cast/ada.md", "@image_1", "@image_2"]);
      expect(chipNamed("renders/dawn.png")?.textContent?.trim()).toBe("@image_1");
      expect(chipNamed("fox.png")?.textContent?.trim()).toBe("@image_2");

      type("compare @ima");
      const rows = [...document.querySelectorAll(".mention-suggestions [role=option]")];
      expect(rows.map((row) => row.querySelector(".mention-suggestion-mention")?.textContent)).toEqual([
        "@image_1",
        "@image_2",
      ]);
      input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      expect(input().value).toBe("compare @image_1 ");
    });

    it("renumbers the pictures as one is taken off, the prompt with them", () => {
      dropOnComposer({ path: "renders/dawn.png" });
      dropOnComposer({ path: "renders/dusk.png" });
      type("is @image_1 lighter than @image_2?");
      document.querySelector<HTMLButtonElement>('button[aria-label="Remove dawn.png"]')?.click();
      expect(chips()).toEqual(["@image_1"]);
      expect(chipNamed("renders/dusk.png")?.textContent?.trim()).toBe("@image_1");
      expect(input().value).toBe("is image_1 lighter than @image_1?");
    });

    it("names a sent message's pictures as it named them", async () => {
      const latest = kept("a", "Act two");
      vi.mocked(fetchThreads).mockResolvedValue([latest]);
      vi.mocked(fetchThread).mockResolvedValue({
        thread: latest,
        entries: [
          {
            kind: "asked",
            text: "these",
            attached: [{ path: "cast/ada.md" }, { file: "fox.png" }, { path: "renders/dawn.png" }],
          },
        ],
      });
      setup();
      await vi.waitFor(() => expect(document.querySelector("#chat-messages .chat-attached.sent")).not.toBeNull());
      const sent = [
        ...document.querySelectorAll<HTMLElement>("#chat-messages .chat-attached.sent .chat-attached-chip"),
      ];
      expect(sent.map((chip) => [chip.textContent?.trim(), chip.dataset.tooltip])).toEqual([
        ["cast/ada.md", undefined],
        ["@image_1", "fox.png"],
        ["@image_2", "renders/dawn.png"],
      ]);
    });

    it("steps a sent picture through every image the thread shows", async () => {
      const latest = kept("a", "Act two");
      vi.mocked(fetchThreads).mockResolvedValue([latest]);
      vi.mocked(fetchThread).mockResolvedValue({
        thread: latest,
        entries: [
          { kind: "asked", text: "this one", attached: [{ file: "fox.png" }, { path: "renders/dawn.png" }] },
          { kind: "asked", text: "and these", attached: [{ file: "owl.png" }, { file: "fox.png" }] },
        ],
      });
      setup();
      await vi.waitFor(() => expect(document.querySelector("#chat-messages .chat-attached.sent")).not.toBeNull());
      const sent = "#chat-messages .chat-attached.sent";
      [...document.querySelectorAll<HTMLElement>(`${sent} .chat-attached-chip`)]
        .filter((chip) => chip.dataset.tooltip === "fox.png")[1]
        ?.click();
      const shown = () => new URL(shownSrc() ?? "", "http://x").searchParams.get("name");
      expect(shown()).toBe("fox.png");
      press("ArrowRight");
      expect(shown()).toBe("owl.png");

      chipNamed("renders/dawn.png", sent)?.click();
      expect(shownSrc()).toBe("/api/file/raw?path=renders%2Fdawn.png");
      expect(document.querySelector("#pane-host .media-hud-more")).not.toBeNull();
    });

    // A picture going with the turn takes regions over it, which its chip
    // counts and the prompt names by @.
    describe("its regions", () => {
      const boxes = () => document.querySelectorAll("#pane-host .region-box");
      const label = () => document.querySelector<HTMLInputElement>("#pane-host .region-label input");
      const count = (within = "#chat-form") => document.querySelector(`${within} .chat-attached-regions`)?.textContent;
      const enter = () =>
        input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      function openWithARegion(): void {
        dropOnComposer({ path: "renders/dawn.png" });
        chipNamed("renders/dawn.png")?.click();
        press("s");
      }

      it("draws a first region as Select turns on, counted on the chip and sent with the turn", async () => {
        dropOnComposer({ path: "renders/dawn.png" });
        chipNamed("renders/dawn.png")?.click();
        const select = document.querySelector("#pane-host .media-hud-select");
        expect(select?.getAttribute("aria-pressed")).toBe("false");
        expect(boxes()).toHaveLength(0);

        press("s");
        expect(select?.getAttribute("aria-pressed")).toBe("true");
        expect(boxes()).toHaveLength(1);
        expect(label()?.placeholder).toBe("1");
        expect(count()).toBe("1 region");

        type("is @region_1 a car?");
        enter();
        await vi.waitFor(() => expect(input().disabled).toBe(false));
        expect(vi.mocked(postChat).mock.calls[0]?.[1]).toMatchObject({
          message: "is @region_1 a car?",
          attached: [{ path: "renders/dawn.png", regions: [{ box: [0.35, 0.3, 0.3, 0.4] }] }],
        });
        expect(count("#chat-messages .chat-attached.sent")).toBe("1 region");
      });

      it("rewrites the prompt's mentions as a region is named, and drops the @ of one removed", () => {
        openWithARegion();
        type("is @region_1 a car? Not @region_10");
        const field = label() as HTMLInputElement;
        field.value = "Red car";
        field.dispatchEvent(new Event("input"));
        expect(input().value).toBe("is @red_car a car? Not @region_10");

        press("Delete");
        expect(boxes()).toHaveLength(0);
        expect(count()).toBeUndefined();
        expect(input().value).toBe("is red_car a car? Not @region_10");
      });

      it("lists the regions after an @ in the prompt and writes the one picked", () => {
        openWithARegion();
        type("look at @reg");
        const rows = [...document.querySelectorAll(".mention-suggestions [role=option]")];
        expect(rows.map((row) => row.querySelector(".mention-suggestion-mention")?.textContent)).toEqual(["@region_1"]);
        enter();
        expect(input().value).toBe("look at @region_1 ");
        expect(postChat).not.toHaveBeenCalled();

        type("mail me@reg");
        expect(document.querySelector(".mention-suggestions [role=option]")).toBeNull();
      });
    });

    it("shows a picture in the thread's scope, whatever tab is focused", () => {
      const stagePreview = {
        showFiles: vi.fn(),
        showChatImages: vi.fn(),
        showPictures: vi.fn(),
        closeIfShowing: vi.fn(() => false),
      };
      setup("suggesting", { stagePreview });
      look("cast", "cast");
      dropOnComposer({ files: [new File(["fox"], "fox.png", { type: "image/png" })] });
      dropOnComposer({ path: "renders/dawn.png" });
      look("renders", "cast", "renders");

      chipNamed("fox.png")?.click();
      expect(stagePreview.showPictures).toHaveBeenCalledWith(
        [{ name: "fox.png", url: "blob:fox.png" }],
        0,
        "cast",
        expect.any(Function),
      );
      chipNamed("renders/dawn.png")?.click();
      expect(stagePreview.showFiles).toHaveBeenCalledWith(["renders/dawn.png"], 0, "cast", expect.any(Function));
    });
  });
});

describe("a library's thread", () => {
  const footage = { id: "footage", label: "Footage", access: "read-only", path: "/f", missing: false } as const;

  it.each([
    ["lib:footage", "claude-code"],
    ["lib:footage/day1", "claude-code"],
    ["lib:footage", "codex"],
    ["lib:footage/day1", "codex"],
  ] as const)("keeps %s unavailable to %s even with a library grant", async (scope, agent) => {
    const deps = setup("suggesting", { chatAgents: availableAgents("claude-code", "codex") });
    setLibraryPermissions([{ ...footage, assistant: "read-only" }]);
    look(scope, scope);
    expect(input().form?.hidden).toBe(false);
    expect(modelChoices(deps).map((item) => item.label)).toEqual(["Default", "Local", "Text", "Manage AI Models…"]);
    const restored: ThreadSummary = { ...kept("a", "Scene", scope), agent };
    vi.mocked(fetchThread).mockResolvedValue({ thread: restored, entries: [] });
    await chat.open(restored);
    expect(document.querySelector(".chat-agent-unavailable")?.textContent).toContain("in a library");
    expect(input().form?.hidden).toBe(true);
    type("keep my draft");
    press({});
    expect(input().value).toBe("keep my draft");
    expect(postAgentChat).not.toHaveBeenCalled();
    expect(postChat).not.toHaveBeenCalled();
    setLibraryPermissions([]);
  });

  it("gives way to a line and the library's Properties while its assistant can't see the library", async () => {
    const run = vi.fn(async () => true);
    setup("suggesting", { commands: { run } });
    setLibraryPermissions([{ ...footage, assistant: "none" }]);
    screen = {
      focused: { view: "none" },
      tabs: [],
      scopes: { focused: "lib:footage/day1", shown: ["lib:footage/day1"] },
    };
    chat.follow();
    const unseen = document.querySelector<HTMLElement>(".chat-unseen");
    expect(unseen?.hidden).toBe(false);
    expect(document.querySelector<HTMLElement>("#chat-form")?.hidden).toBe(true);
    unseen?.querySelector("button")?.click();
    expect(run).toHaveBeenCalledWith(
      "library.assistant",
      expect.anything(),
      expect.objectContaining({ kind: "library", id: "footage" }),
    );

    setLibraryPermissions([{ ...footage, assistant: "read-only" }]);
    expect(unseen?.hidden).toBe(true);
    expect(document.querySelector<HTMLElement>("#chat-form")?.hidden).toBe(false);
  });
});

describe("chat token usage", () => {
  const turns = () => [...document.querySelectorAll(".chat-turn-usage")].map((el) => el.textContent);
  const total = () => document.querySelector(".thread-usage:not([hidden])")?.textContent;

  it("keeps counts outside the reply and sums the thread once across switches", async () => {
    vi.mocked(postChat)
      .mockResolvedValueOnce({ reply: "First", usage: { input: 1250, output: 40, cachedInput: 50, reasoning: 10 } })
      .mockResolvedValueOnce({ reply: "Second", usage: { input: 200, output: 5, cachedInput: 100, reasoning: 2 } });
    await sendTurn();
    expect(turns()).toEqual(["1,250 tokens in · 40 out"]);
    expect(document.querySelector<HTMLElement>(".chat-turn-usage")?.dataset.tooltip).toBe(
      "1,250 tokens in (50 cached) · 40 out (10 reasoning)",
    );
    expect(total()).toBeUndefined();
    await sendTurn();
    expect(transcript()).toEqual(["go", "First", "go", "Second"]);
    expect(turns()).toHaveLength(2);
    const summed = "Thread replies · 1,450 tokens in · 45 out";
    expect(total()).toBe(summed);
    expect(document.querySelector<HTMLElement>(".thread-usage")?.dataset.tooltip).toBe(
      "1,450 tokens in (150 cached) · 45 out (12 reasoning)",
    );
    newThreadButton().click();
    expect(turns()).toEqual([]);
    expect(total()).toBeUndefined();
    expect(document.querySelector<HTMLElement>(".thread-usage")?.dataset.tooltip).toBeUndefined();
    await chat.open({ id: threadSent(0), scope: "" });
    expect(total()).toBe(summed);
  });

  it("combines kept and new turns, including unsuccessful turns and absent provider counts", async () => {
    const thread = kept("a", "Notes");
    vi.mocked(fetchThread).mockResolvedValueOnce({
      thread,
      entries: [
        { kind: "asked", text: "Draft" },
        { kind: "answered", reply: "First", usage: { input: 40, output: 2 } },
        { kind: "card", text: ["Saved."] },
        { kind: "asked", text: "Revise" },
        { kind: "failed", message: "Interrupted", usage: { input: 10, output: 0 } },
      ],
    });
    await chat.open(thread);
    expect(turns()).toEqual(["40 tokens in · 2 out", "10 tokens in · 0 out"]);
    expect(total()).toBe("Thread replies · 50 tokens in · 2 out");
    vi.mocked(postChat)
      .mockRejectedValueOnce(withUsage(new ApiError("Interrupted", 500), { input: 9, output: 1 }))
      .mockResolvedValueOnce({ reply: "", unanswered: { reason: "empty" }, usage: { input: 15, output: 0 } });
    await sendTurn();
    await sendTurn();
    expect(turns().slice(2)).toEqual(["9 tokens in · 1 out", "15 tokens in · 0 out"]);
    expect(total()).toBe("Thread replies · 74 tokens in · 3 out");
    await sendTurn();
    expect(turns()).toHaveLength(4);
    expect(total()).toBe("Thread replies · 74 tokens in · 3 out · partial");
    expect(document.querySelector<HTMLElement>(".thread-usage")?.dataset.tooltip).toBeUndefined();
  });

  it("omits both captions when there are no counts", async () => {
    await sendTurn();
    await sendTurn();
    expect(turns()).toEqual([]);
    expect(total()).toBeUndefined();
  });
});

describe("a reply's copy button", () => {
  const writeText = vi.fn(async (_text: string) => {});

  beforeEach(() => {
    writeText.mockClear();
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });

  it("copies the reply's Markdown as the assistant wrote it, its code blocks keeping their own", async () => {
    const reply = "Try **this**:\n\n```\nnpm test\n```\n";
    vi.mocked(postChat).mockResolvedValueOnce({ reply });
    await sendTurn();

    const card = document.querySelector<HTMLElement>("#chat-messages .chat-message.assistant");
    const copy = card?.querySelector<HTMLButtonElement>(":scope > .chat-reply-copy");
    expect(copy?.getAttribute("aria-label")).toBe("Copy to clipboard");
    expect(card?.querySelectorAll(".code-copy")).toHaveLength(1);
    copy?.click();
    await vi.waitFor(() => expect(copy?.classList.contains("copied")).toBe(true));
    expect(writeText).toHaveBeenCalledWith(reply);
  });

  it("is on the assistant's replies only, not the user's turns or a turn without a reply", async () => {
    vi.mocked(postChat).mockResolvedValueOnce({ reply: "", unanswered: { reason: "empty" } });
    await sendTurn();

    expect(document.querySelectorAll("#chat-messages .chat-message.user")).toHaveLength(1);
    expect(document.querySelector("#chat-messages .chat-reply-copy")).toBeNull();
  });
});

// The last card's words, and a button on it by its label.
const lastCard = () => [...document.querySelectorAll<HTMLElement>("#chat-messages .chat-message.confirm")].at(-1);
const cardLabel = () => lastCard()?.firstElementChild?.textContent;
const cardButton = (label: string) =>
  [...(lastCard()?.querySelectorAll("button") ?? [])].find(
    (button) => (button.getAttribute("aria-label") ?? button.textContent) === label,
  );
// The last change card's rows, each as its path and what it says.
const cardRows = () =>
  [...(lastCard()?.querySelectorAll<HTMLElement>(".chat-change") ?? [])].map(
    (row) =>
      `${row.querySelector<HTMLElement>(".path-label")?.dataset.tooltip} ${row.querySelector(".chat-change-meta")?.textContent}`,
  );

async function sendTurn(): Promise<void> {
  type("go");
  press({});
  await vi.waitFor(() => expect(input().disabled).toBe(false));
}

const allApplied = (count: number): ProposalOutcome => ({ accepted: count, rejected: 0, dropped: 0, replaced: false });

// A turn's changes as the thread shows them: what each change does on its card
// is test/web/view/changeSet.test.ts's.
describe("a turn's changes", () => {
  const changes: NonNullable<ChatResponse["changes"]> = [
    { kind: "create", parentPath: "cast", name: "mara.md", type: "file", content: "# Mara\n" },
    { kind: "edit", path: "outline.md", before: "# Outline\n", newContent: "# Outline\n\n[[mara]]\n", revision: "r1" },
  ];

  it("in Suggesting lists them on one card, in the order given, writing nothing until applied", async () => {
    vi.mocked(postChat).mockResolvedValueOnce({ reply: "Here they are.", changes });
    await sendTurn();
    expect(document.querySelectorAll("#chat-messages .chat-changes")).toHaveLength(1);
    expect(cardLabel()).toBe("Accept these 2 changes?");
    expect(cardRows()).toEqual(["cast/mara.md New", "outline.md +2−0"]);
    expect(postCreateEntry).not.toHaveBeenCalled();
    expect(putFile).not.toHaveBeenCalled();

    vi.mocked(putFile).mockResolvedValueOnce({ revision: "r2" });
    lastCard()?.querySelectorAll<HTMLButtonElement>(".chat-change-apply")[1]?.click();
    await vi.waitFor(() => expect(cardLabel()).toBe("1 of 2 changes decided."));
    expect(putFile).toHaveBeenCalledWith("outline.md", "# Outline\n\n[[mara]]\n", "r1", { source: "assistant" });
  });

  it("in Editing writes each in order before the card lands, opening none, each with an Undo", async () => {
    const deps = setup("editing");
    const order: string[] = [];
    vi.mocked(postCreateEntry).mockImplementationOnce(async () => {
      order.push("create");
      return { path: "cast/mara.md", type: "file" };
    });
    vi.mocked(putFile).mockImplementationOnce(async () => {
      order.push("edit");
      return { revision: "r2" };
    });
    vi.mocked(postChat).mockResolvedValueOnce({ reply: "Done.", changes });

    await sendTurn();
    expect(order).toEqual(["create", "edit"]);
    expect(cardLabel()).toBe("Made 2 changes.");
    expect(cardRows()).toEqual(["cast/mara.md Created", "outline.md Edited"]);
    expect(deps.revealCreatedEntry).not.toHaveBeenCalled();

    cardButton("Move to the Trash")?.click();
    await vi.waitFor(() => expect(cardLabel()).toBe("Made 2 changes. Undid 1."));
    expect(deps.trashEntry).toHaveBeenCalledWith("cast/mara.md");
  });

  describe("made in the space by the host", () => {
    const made = { operation: "one", path: "outline.md", state: "made", undo: true } as const;
    // The host reviews waiting changes, so it makes Editing's itself.
    function writing(overrides: Partial<ChatDeps> = {}) {
      const during = vi.fn(async (turn: (page: string) => Promise<unknown>) => turn("page"));
      const refresh = vi.fn();
      const reviews = { ...createThreadReviews(refresh), enabled: () => true };
      const deps = setup("editing", { handed: { during } as ChatDeps["handed"], reviews, ...overrides });
      return { deps, during, refresh };
    }

    it("shows them under the reply, each Undo after the user's own edits are saved", async () => {
      const flushed = vi.fn(async () => undefined);
      const { deps, refresh } = writing({ flushPendingSave: flushed });
      vi.mocked(postChat).mockResolvedValueOnce({ reply: "Done.", written: [made] });
      await sendTurn();
      expect(vi.mocked(postChat).mock.lastCall?.[1].page).toBe("page");
      expect([cardLabel(), cardRows()]).toEqual(["Made 1 change.", ["outline.md Edited"]]);
      lastCard()?.querySelector<HTMLButtonElement>(".chat-change-open")?.click();
      expect(deps.tabs.openEntryBeside).toHaveBeenCalledWith("outline.md");

      flushed.mockClear();
      refresh.mockClear();
      vi.mocked(postThreadUndo).mockImplementationOnce(async () => {
        expect(flushed).toHaveBeenCalledOnce();
        return [{ operation: "one", path: "outline.md", state: "undone" }];
      });
      cardButton("Undo")?.click();
      await vi.waitFor(() => expect(cardLabel()).toBe("Undid the change."));
      expect(postThreadUndo).toHaveBeenCalledWith(vi.mocked(postChat).mock.lastCall?.[1].thread, "one");
      expect(refresh).toHaveBeenCalled();
    });

    it("shows what a failed turn had already changed, once", async () => {
      writing();
      vi.mocked(postChat).mockRejectedValueOnce(new Error("The model stopped."));
      vi.mocked(fetchThread).mockImplementation(async (id) => ({
        thread: { ...kept("a", "Mara's sheet"), id },
        entries: [
          { kind: "asked", text: "hello" },
          { kind: "failed", message: "The model stopped." },
          { kind: "written", changes: [made] },
        ],
      }));
      await sendTurn();
      await vi.waitFor(() => expect(cardLabel()).toBe("Made 1 change."));
      expect(document.querySelectorAll("#chat-messages .chat-changes")).toHaveLength(1);
    });

    it("names no window in Suggesting, which leaves every file as it is", async () => {
      const { during } = writing({ chatPick: testChatPick("suggesting") });
      await sendTurn();
      expect(during).not.toHaveBeenCalled();
      expect(vi.mocked(postChat).mock.lastCall?.[1]).not.toHaveProperty("page");
    });
  });

  it("draws an edit to another document on screen over it, the row saying so", async () => {
    const proposeEdit = vi.fn<ChatDeps["proposals"]["propose"]>(() => 2);
    setup("suggesting", {
      proposals: { propose: proposeEdit, decideProposal: () => false, showProposalLine: () => false },
    });
    const edit = { path: "b.md", before: "old\n", newContent: "new\n", revision: "r1" };
    vi.mocked(postChat).mockResolvedValueOnce({ reply: "Here's a fix.", changes: [{ kind: "edit", ...edit }] });

    await sendTurn();
    expect(proposeEdit).toHaveBeenCalledWith(edit, expect.any(Function), false, expect.any(Function));
    expect(cardRows()).toEqual(["b.md 2 in the editor"]);
  });

  it("opens a change in a tab of its own, named by its thread", async () => {
    const deps = setup();
    vi.mocked(fetchThreads).mockImplementation(async () => [
      { ...kept("a", "Mara's sheet"), id: vi.mocked(postChat).mock.calls[0]?.[1].thread ?? "" },
    ]);
    vi.mocked(postChat).mockResolvedValueOnce({ reply: "Here they are.", changes });
    await sendTurn();
    lastCard()?.querySelector<HTMLButtonElement>(".chat-change-open")?.click();
    const view = vi.mocked(deps.tabs.openProposal).mock.lastCall?.[0];
    expect(view?.path).toBe("cast/mara.md");
    await vi.waitFor(() => expect(view?.look().when).toBe("Mara's sheet"));
  });
});

describe("a turn that ends without a reply", () => {
  const lastError = () =>
    [...document.querySelectorAll("#chat-messages .inline-error")].at(-1)?.querySelector(".inline-error-message")
      ?.textContent;

  it("says why in place of an empty reply", async () => {
    vi.mocked(postChat).mockResolvedValueOnce({
      reply: "",
      unanswered: { reason: "outputLimit", outputTokens: 64000, thinking: true },
    });
    await sendTurn();

    expect(document.querySelector("#chat-messages .chat-message.assistant")).toBeNull();
    expect(lastError()).toBe(
      "The model used its whole 64,000-token limit, thinking included, before it answered. " +
        "Try a lower effort or ask for less at once.",
    );
  });

  it("words each other reason its own way", async () => {
    const reasons: [NonNullable<ChatResponse["unanswered"]>, string][] = [
      [
        { reason: "outputLimit", outputTokens: 16384, thinking: false },
        "The model used its whole 16,384-token limit before it answered. Try asking for less at once.",
      ],
      [
        { reason: "contextLimit" },
        "The thread filled the model's context window before it answered. " +
          "Start a new thread, or give a model you run yourself a longer context length.",
      ],
      [{ reason: "stepLimit", steps: 20 }, "The assistant stopped after 20 steps without answering."],
      [{ reason: "empty" }, "The model ended its turn without a reply."],
    ];
    for (const [unanswered, message] of reasons) {
      vi.mocked(postChat).mockResolvedValueOnce({ reply: "", unanswered });
      await sendTurn();
      expect(lastError()).toBe(message);
    }
  });

  it("still applies what the turn changed in Editing", async () => {
    setup("editing");
    vi.mocked(postChat).mockResolvedValueOnce({
      reply: "",
      unanswered: { reason: "outputLimit", outputTokens: 64000, thinking: true },
      changes: [{ kind: "create", parentPath: "notes", name: "card.md", type: "file", content: "# Card\n" }],
    });
    vi.mocked(postCreateEntry).mockResolvedValueOnce({ path: "notes/card.md", type: "file" });

    await sendTurn();
    expect(postCreateEntry).toHaveBeenCalledWith("notes", "card.md", "file", "# Card\n");
    expect(cardRows()).toEqual(["notes/card.md Created"]);
  });
});

describe("a turn that used every step it may take", () => {
  const cut = { reply: "Two scenes left.", stepLimit: 25 };
  const row = () => [...document.querySelectorAll<HTMLElement>(".chat-continue")].find(({ hidden }) => !hidden);
  const more = () => row()?.querySelector("button");

  it("offers to continue under its reply, and sends that in the picked mode without the draft", async () => {
    setup("editing");
    vi.mocked(postChat).mockResolvedValueOnce(cut);
    await sendTurn();
    expect(row()?.textContent).toBe("Stopped after 25 steps.Continue");
    expect(row()?.nextElementSibling).toBeNull();

    type("My draft");
    const next = Promise.withResolvers<ChatResponse>();
    vi.mocked(postChat).mockReturnValueOnce(next.promise);
    more()?.click();
    expect(more()).toBeUndefined();
    await vi.waitFor(() => expect(postChat).toHaveBeenCalledTimes(2));
    const [first, second] = vi.mocked(postChat).mock.calls;
    expect(second[1]).toMatchObject({ thread: first[1].thread, message: "Continue" });
    expect(second[2]).toMatchObject({ mode: "editing" });
    next.resolve({ reply: "All done." });
    await vi.waitFor(() => expect(transcript()).toEqual(["go", "Two scenes left.", "Continue", "All done."]));
    expect(more()).toBeUndefined();
    expect(input().value).toBe("My draft");
  });

  it("comes back when a save keeps Continue from being sent", async () => {
    const flushPendingSave = vi.fn<ChatDeps["flushPendingSave"]>(async () => undefined);
    setup("suggesting", { flushPendingSave });
    vi.mocked(postChat).mockResolvedValueOnce(cut);
    await sendTurn();
    flushPendingSave.mockRejectedValueOnce(new Error("Disk full"));
    more()?.click();
    expect(more()).toBeUndefined();
    await vi.waitFor(() => expect(more()?.disabled).toBe(false));
    expect(postChat).toHaveBeenCalledOnce();
    expect(transcript()).toEqual(["go", "Two scenes left."]);
  });

  it("offers it again in a reopened thread, only on the last exchange", async () => {
    const answered = { kind: "answered" as const, ...cut };
    const asked = { kind: "asked" as const, text: "Continue" };
    vi.mocked(fetchThread).mockResolvedValueOnce({ thread: kept("a", "Scenes"), entries: [asked, answered] });
    await chat.open(kept("a", "Scenes"));
    expect(more()?.textContent).toBe("Continue");
    const failed = { kind: "failed" as const, message: "Offline" };
    vi.mocked(fetchThread).mockResolvedValueOnce({ thread: kept("b", "Cards"), entries: [answered, asked, failed] });
    await chat.open(kept("b", "Cards"));
    expect(more()).toBeUndefined();
  });

  it("says why once when the last step wrote nothing", async () => {
    vi.mocked(postChat).mockResolvedValueOnce({
      reply: "",
      unanswered: { reason: "stepLimit", steps: 25 },
      stepLimit: 25,
    });
    await sendTurn();
    expect(document.querySelector("#chat-messages .inline-error")?.textContent).toContain("after 25 steps");
    expect(row()?.textContent).toBe("Continue");
  });
});

describe("stopping the assistant's own turn", () => {
  const refused = (body: Record<string, unknown>) =>
    new ApiError("You stopped the assistant.", 409, { message: "You stopped the assistant.", ...body });

  it("turns Send into Stop once the turn is sent, and says it stopped without an error", async () => {
    const answer = Promise.withResolvers<ChatResponse>();
    vi.mocked(postChat).mockReturnValueOnce(answer.promise);
    type("go");
    press({});
    expect(sendButton().getAttribute("aria-label")).toBe("Send");
    await vi.waitFor(() => expect(sendButton().getAttribute("aria-label")).toBe("Stop the assistant"));
    expect(sendButton().disabled).toBe(false);
    sendButton().click();
    const { thread, turn } = vi.mocked(postChat).mock.calls[0][1];
    expect(postChatStop).toHaveBeenCalledWith({ thread, turn });
    expect(sendButton().disabled).toBe(true);
    expect(turnProgress().textContent).toBe("Stopping the assistant");
    expect(dots().hidden).toBe(true);
    answer.reject(refused({ stopped: true }));
    await vi.waitFor(() => expect(input().disabled).toBe(false));
    expect(transcript()).toEqual(["go", "You stopped the assistant."]);
    expect(document.querySelector("#chat-messages .inline-error")).toBeNull();
    expect(turnProgress().hidden).toBe(true);
    expect(sendButton().getAttribute("aria-label")).toBe("Send");
  });

  it("lets Stop be tried again when it didn't reach the turn, and keeps a reply that came first", async () => {
    const answer = Promise.withResolvers<ChatResponse>();
    vi.mocked(postChat).mockReturnValueOnce(answer.promise);
    vi.mocked(postChatStop).mockRejectedValueOnce(new Error("Offline"));
    type("go");
    press({});
    await vi.waitFor(() => expect(sendButton().getAttribute("aria-label")).toBe("Stop the assistant"));
    sendButton().click();
    await vi.waitFor(() => expect(turnProgress().textContent).toBe("Could not stop the turn. Try again."));
    expect(sendButton().disabled).toBe(false);
    sendButton().click();
    expect(postChatStop).toHaveBeenCalledTimes(2);
    answer.resolve({ reply: "Done already." });
    await vi.waitFor(() => expect(transcript()).toEqual(["go", "Done already."]));
    expect(turnProgress().hidden).toBe(true);
  });
});

describe("a turn about the screen", () => {
  it("sends the tab the other group shows along with the focused one", async () => {
    screen = { ...screen, focused: { view: "document", path: "a.md" }, beside: { view: "flow", path: "b.flow.html" } };
    await sendTurn();
    expect(vi.mocked(postChat).mock.calls[0]?.[0]).toEqual({ view: "document", path: "a.md" });
    expect(vi.mocked(postChat).mock.calls[0]?.[3]).toEqual({ view: "flow", path: "b.flow.html" });
    expect(vi.mocked(postChat).mock.calls[0]?.[1]).not.toHaveProperty("tabs");
  });

  it("names the tabs open behind those", async () => {
    screen = { ...screen, focused: { view: "document", path: "a.md" }, tabs: ["b.canvas.html", "lib:footage/c.png"] };
    await sendTurn();
    expect(vi.mocked(postChat).mock.calls[0]?.[1]).toMatchObject({ tabs: ["b.canvas.html", "lib:footage/c.png"] });
  });

  it.each([
    ["claude-code", "Claude Code"],
    ["claude-subscription", "Claude Code"],
    ["codex", "Codex"],
  ] as const)("snapshots the focused range and other tab for %s before a pending save", async (agent, name) => {
    const save = Promise.withResolvers<undefined>();
    const deps = setup("suggesting", { chatAgents: availableAgents(agent), flushPendingSave: () => save.promise });
    pickModel(deps, name);
    const selection = { startLine: 3, startColumn: 7, endLine: 4, endColumn: 2 };
    screen = {
      focused: { view: "document", path: "space:notes/one.md", selection },
      beside: {
        view: "flow",
        path: "make.flow.html",
        node: "not-focused",
        file: { path: "other.md", previewing: true },
      },
      tabs: ["space:notes/two.md", "art/poster.canvas.html", "../outside.md"],
      scopes: { focused: "notes", shown: ["notes", ""] },
    };
    type("Read the selection");
    press({});
    expect(postAgentChat).not.toHaveBeenCalled();
    selection.endLine = 9;
    screen = { ...screen, focused: { view: "flow", path: "new.flow.html", node: "new" }, beside: undefined };
    save.resolve(undefined);
    await vi.waitFor(() => expect(postAgentChat).toHaveBeenCalledOnce());
    expect(vi.mocked(postAgentChat).mock.calls[0][0]).toStrictEqual({
      thread: expect.any(String),
      turn: expect.any(String),
      scope: "",
      message: "Read the selection",
      agent,
      mode: "suggesting",
      editor: {
        focused: "notes/one.md",
        selection: "3:7-4:2",
        beside: "make.flow.html",
        tabs: ["notes/two.md", "art/poster.canvas.html"],
      },
    });
    expect(deps.loadFile).not.toHaveBeenCalled();
    expect(postChat).not.toHaveBeenCalled();
  });

  it("takes the focused Flow node, table, folder or selected file afresh on each agent turn", async () => {
    const deps = setup("editing", { chatAgents: availableAgents("codex") });
    pickModel(deps, "Codex");
    const { tabs, scopes } = screen;
    screen = {
      tabs,
      scopes,
      focused: { view: "flow", path: "make.flow.html", node: "gen text&1" },
      beside: { view: "table", path: "rows.table.html" },
    };
    await sendTurn();
    screen = { tabs, scopes, focused: { view: "folder", path: "", file: { path: "draft.md", previewing: true } } };
    await sendTurn();
    screen = { tabs, scopes, focused: { view: "none", file: { path: "notes/selected.md", previewing: false } } };
    await sendTurn();
    screen = { tabs, scopes, focused: { view: "none" } };
    await sendTurn();
    const requests = vi.mocked(postAgentChat).mock.calls.map(([body]) => body);
    expect(requests.map((body) => body.editor)).toStrictEqual([
      { focused: "make.flow.html", node: "gen text&1", beside: "rows.table.html" },
      { focused: "", selectedFile: "draft.md" },
      { selectedFile: "notes/selected.md" },
      undefined,
    ]);
    expect(requests[3]).not.toHaveProperty("editor");
  });

  // The host drops a library's file the assistant may not see.
  it("names every kind of tab to an agent, and drops a path that names nothing with its selection", async () => {
    const deps = setup("viewing", { chatAgents: availableAgents("claude-subscription") });
    pickModel(deps);
    const { tabs, scopes } = screen;
    const selection = { startLine: 1, startColumn: 1, endLine: 1, endColumn: 8 };
    screen = {
      tabs,
      scopes,
      focused: {
        view: "document",
        path: "lib:private/note.md",
        selection,
        file: { path: "lib:private/a.md", previewing: true },
      },
      beside: { view: "flow", path: "beside.flow.html", node: "ignore" },
    };
    await sendTurn();
    screen = {
      tabs,
      scopes,
      focused: {
        view: "flow",
        path: "../outside.flow.html",
        node: "ignore",
        file: { path: "/outside.md", previewing: true },
      },
      beside: { view: "document", path: ".agents/skills/example/SKILL.md" },
    };
    await sendTurn();
    screen = { tabs, scopes, focused: { view: "image", path: "image.png" }, beside: { view: "pdf", path: "book.pdf" } };
    await sendTurn();
    screen = {
      tabs,
      scopes,
      focused: { view: "table", path: "rows.table.html" },
      beside: { view: "folder", path: "lib:private" },
    };
    await sendTurn();
    const requests = vi.mocked(postAgentChat).mock.calls.map(([body]) => body);
    expect(requests[0].editor).toStrictEqual({
      focused: "lib:private/note.md",
      selection: "1:1-1:8",
      beside: "beside.flow.html",
      selectedFile: "lib:private/a.md",
    });
    expect(requests[1]).not.toHaveProperty("editor");
    expect(requests[2].editor).toStrictEqual({ focused: "image.png", beside: "book.pdf" });
    expect(requests[3].editor).toStrictEqual({ focused: "rows.table.html", beside: "lib:private" });
  });

  it("says under the reply which images the assistant looked at", async () => {
    vi.mocked(postChat).mockResolvedValueOnce({ reply: "Two red dots.", lookedAt: ["shots/frame.png", "logo.png"] });

    await sendTurn();
    const reply = document.querySelector("#chat-messages .chat-message.assistant");
    expect(reply?.textContent).toBe("Two red dots.");
    const note = reply?.nextElementSibling;
    expect(note?.querySelector(".chat-paths-words")?.textContent).toBe("Looked at:");
    expect(note?.querySelector(".chat-paths")?.classList.contains("is-list")).toBe(true);
    const labels = [...(note?.querySelectorAll<HTMLElement>(".chat-paths-list > .path-label") ?? [])];
    expect(labels.map((label) => label.dataset.tooltip)).toEqual(["shots/frame.png", "logo.png"]);
    expect(labels.map((label) => label.textContent)).toEqual(["shots/frame.png", "logo.png"]);
  });

  it("keeps one image on the line beside Looked at:", async () => {
    vi.mocked(postChat).mockResolvedValueOnce({ reply: "A red dot.", lookedAt: ["logo.png"] });

    await sendTurn();
    const note = document.querySelector("#chat-messages .chat-message.assistant")?.nextElementSibling;
    expect(note?.querySelector(".chat-paths")?.classList.contains("is-list")).toBe(false);
    expect(note?.querySelectorAll(".chat-paths-list > .path-label")).toHaveLength(1);
  });

  it("says how many of a gallery's images the assistant looked at, and in which folder", async () => {
    vi.mocked(postChat).mockResolvedValueOnce({
      reply: "Mostly night.",
      lookedAtGallery: { folder: "shots", images: 20 },
    });

    await sendTurn();
    const note = document.querySelector("#chat-messages .chat-message.assistant")?.nextElementSibling;
    expect(note?.querySelector(".chat-paths-words")?.textContent).toBe("Looked at 20 images in");
    const labels = [...(note?.querySelectorAll<HTMLElement>(".chat-paths-list > .path-label") ?? [])];
    expect(labels.map((label) => label.dataset.tooltip)).toEqual(["shots"]);
  });

  it("names the space when its own folder was the gallery", async () => {
    vi.mocked(postChat).mockResolvedValueOnce({ reply: "A cat.", lookedAtGallery: { folder: "", images: 1 } });

    await sendTurn();
    const note = document.querySelector("#chat-messages .chat-message.assistant")?.nextElementSibling;
    expect(note?.querySelector(".chat-paths-words")?.textContent).toBe("Looked at 1 image in the space");
    expect(note?.querySelector(".chat-paths-list")).toBeNull();
  });

  it("says under the reply which of the space's skills the assistant read", async () => {
    vi.mocked(postChat).mockResolvedValueOnce({ reply: "Reviewed.", usedSkills: ["review"] });

    await sendTurn();
    const note = document.querySelector("#chat-messages .chat-message.assistant")?.nextElementSibling;
    expect(note?.querySelector(".chat-paths-words")?.textContent).toBe("Used skill:");
    expect(note?.querySelector(".chat-paths-list .chat-skill-name")?.textContent).toBe("review");
  });
});

// The scopes on screen: the focused tab's, then every group's.
function look(focused: string | undefined, ...shown: string[]): void {
  screen = { ...screen, scopes: { focused, shown } };
  chat.follow();
}

async function say(text: string): Promise<void> {
  type(text);
  press({});
  await vi.waitFor(() => expect(input().disabled).toBe(false));
}

const transcript = () => [...document.querySelectorAll("#chat-messages .chat-message")].map((el) => el.textContent);
const scopeName = () => document.querySelector(".thread-scope-name")?.textContent;
const scopeNotice = () => document.querySelector<HTMLElement>(".thread-scope-notice");
const newThreadButton = () => document.querySelector(".thread-new") as HTMLButtonElement;
const threadSent = (call: number) => vi.mocked(postChat).mock.calls[call]?.[1].thread;

// Every thread a turn was sent from, listed as the host lists kept threads.
const sentThreads = (): ThreadSummary[] =>
  vi.mocked(postChat).mock.calls.map(([, turn]) => ({ ...kept("x", turn.message, turn.scope), id: turn.thread }));

// Opens the Threads list and picks the thread titled `title`, or reads the list
// without picking.
async function threadsList(deps: ChatDeps, title?: string): Promise<MenuItem[]> {
  vi.mocked(deps.contextMenu.open).mockClear();
  document.querySelector<HTMLButtonElement>(".thread-list")?.click();
  await vi.waitFor(() => expect(deps.contextMenu.open).toHaveBeenCalled());
  const items = (vi.mocked(deps.contextMenu.open).mock.lastCall?.[0].items ?? []) as MenuItem[];
  if (title !== undefined) await items.find((item) => item.label === title)?.run?.({} as never, undefined);
  return items;
}

describe("a thread per scope", () => {
  it("follows the focused tab with an empty thread even when the previous project is still visible", () => {
    expect(scopeName()).toBe("Space");
    look("projects/a", "projects/a");
    expect(scopeName()).toBe("a");

    look("projects/b", "projects/a", "projects/b");
    expect(scopeName()).toBe("b");

    look("", "", "projects/b");
    expect(scopeName()).toBe("Space");
  });

  it("keeps a thread the user sent from wherever the tabs go, New thread starting one in the focused tab's scope", async () => {
    look("projects/a", "projects/a");
    await say("about a");

    look("projects/b", "projects/b");
    expect(scopeName()).toBe("a");
    expect(transcript()).toEqual(["about a", "Noted."]);
    expect(newThreadButton().getAttribute("aria-label")).toBe("New thread in b");

    newThreadButton().click();
    expect(scopeName()).toBe("b");
    expect(transcript()).toEqual([]);
    expect(newThreadButton().getAttribute("aria-label")).toBe("New thread");
    expect(newThreadButton().disabled).toBe(true);

    // The empty thread follows the tabs back to the one held.
    look("projects/a", "projects/a");
    expect(scopeName()).toBe("a");
    expect(transcript()).toEqual(["about a", "Noted."]);
  });

  it("keeps a thread picked from the Threads list wherever the tabs go, and lets one reopened on its own follow", async () => {
    const latest = kept("a", "Act two", "projects/a");
    vi.mocked(fetchThreads).mockResolvedValue([latest]);
    vi.mocked(fetchThread).mockResolvedValue({ thread: latest, entries: [{ kind: "asked", text: "hi" }] });
    const deps = setup();
    look("projects/a", "projects/a");
    await vi.waitFor(() => expect(transcript()).toEqual(["hi"]));
    look("projects/b", "projects/b");
    expect(scopeName()).toBe("b");

    look("projects/a", "projects/a");
    document.querySelector<HTMLButtonElement>(".thread-list")?.click();
    await vi.waitFor(() => expect(deps.contextMenu.open).toHaveBeenCalled());
    const items = (vi.mocked(deps.contextMenu.open).mock.lastCall?.[0].items ?? []) as MenuItem[];
    await items.find((item) => item.label === "Act two")?.run?.({} as never, undefined);
    look("projects/b", "projects/b");
    expect(scopeName()).toBe("a");
    expect(transcript()).toEqual(["hi"]);
  });

  it("has the chips name the model of the scope whose thread shows", () => {
    const follow = vi.fn();
    setup("suggesting", {
      chatPick: { ...testChatPick(), follow },
    });
    look("projects/a", "projects/a");
    look("projects/b", "projects/a", "projects/b");
    look("projects/b", "projects/b");
    expect([...new Set(follow.mock.calls.map(([scope]) => scope))]).toEqual(["", "projects/a", "projects/b"]);
  });

  it("keeps the thread showing while the focused tab is in no scope, New thread starting in the thread's own", async () => {
    look("projects/a", "projects/a");
    await say("about a");
    look(undefined);
    expect(scopeName()).toBe("a");
    expect(newThreadButton().getAttribute("aria-label")).toBe("New thread");

    newThreadButton().click();
    expect(scopeName()).toBe("a");
    expect(transcript()).toEqual([]);
  });

  it("sends each turn by its own thread and scope, never the conversation", async () => {
    vi.mocked(fetchThreads).mockImplementation(async () => sentThreads());
    const deps = setup();
    look("projects/a", "projects/a");
    await say("about a");
    look("projects/b", "projects/b");
    newThreadButton().click();
    await say("about b");
    look("projects/a", "projects/a");
    // Each names its own context.
    const items = await threadsList(deps, "about a");
    expect(items.map((item) => [item.label, item.detail?.split(" · ")[0]])).toEqual([
      ["about a", "a"],
      ["about b", "b"],
      ["All threads", undefined],
    ]);
    await say("more on a");

    const sent = vi.mocked(postChat).mock.calls.map(([, turn]) => turn);
    expect(sent.map(({ scope, message }) => [scope, message])).toEqual([
      ["projects/a", "about a"],
      ["projects/b", "about b"],
      ["projects/a", "more on a"],
    ]);
    expect(sent[0].thread).toMatch(/^[0-9a-f]{32}$/);
    expect(sent[2].thread).toBe(sent[0].thread);
    expect(sent[1].thread).not.toBe(sent[0].thread);
  });

  function focusFlow() {
    screen = {
      ...screen,
      focused: { view: "flow", path: "projects/a/Intro.flow.html", node: "start" },
      beside: { view: "table", path: "projects/b/Rows.table.html" },
    };
    look("projects/a", "projects/a", "projects/b");
  }

  it("keeps the selected agent when an empty thread follows focus from a side Table to the main Flow", async () => {
    const deps = setup("suggesting", { chatAgents: availableAgents("claude-subscription") });
    look("projects/b", "projects/a", "projects/b");
    pickModel(deps);
    focusFlow();
    expect(scopeName()).toBe("a");
    expect(scopeNotice()?.hidden).toBe(true);
    await say("Which Flow is open?");
    expect(vi.mocked(postAgentChat).mock.calls[0][0]).toMatchObject({
      scope: "projects/a",
      agent: "claude-subscription",
      editor: { focused: "projects/a/Intro.flow.html", node: "start", beside: "projects/b/Rows.table.html" },
    });
  });

  it("starts a confirmed provider switch in the focused Flow's project", async () => {
    const deps = setup("viewing", { chatAgents: availableAgents("claude-subscription", "codex") });
    look("projects/b", "projects/b");
    pickModel(deps, "Codex");
    await say("Read the Table");
    focusFlow();
    vi.spyOn(deps.dialog, "confirm").mockResolvedValueOnce(true);
    pickModel(deps);
    await vi.waitFor(() => expect(scopeName()).toBe("a"));
    expect(scopeNotice()?.hidden).toBe(true);
    await say("Read the Flow");
    expect(vi.mocked(postAgentChat).mock.calls[1][0]).toMatchObject({
      scope: "projects/a",
      agent: "claude-subscription",
    });
  });

  it.each(["global", "project"])(
    "starts a separate thread in the focused project with the draft and %s pick",
    async (target) => {
      if (target === "project") project("projects/a").model.set("local/text");
      const deps = setup("suggesting", {
        chatAgents: availableAgents("codex", "claude-subscription"),
        textDefault: new Emitter(agentModelRef("claude-subscription", "opus")),
        agentModels: new Emitter({ codex: fixed, "claude-subscription": { models: [{ id: "opus", name: "Opus" }] } }),
      });
      look("projects/b", "projects/a", "projects/b");
      pickModel(deps, "Codex");
      await say("My table");
      const first = vi.mocked(postAgentChat).mock.calls[0][0];
      focusFlow();
      expect(scopeName()).toBe("b");
      expect(scopeNotice()?.hidden).toBe(false);
      expect(scopeNotice()?.textContent).toContain("outside this thread’s context");
      expect(input().disabled).toBe(false);
      expect(postThreadAllow).not.toHaveBeenCalled();
      expect(newThreadButton().getAttribute("aria-label")).toBe("New thread in a");
      type("Now the Flow");
      scopeNotice()?.querySelector("button")?.click();
      expect(scopeName()).toBe("a");
      expect(scopeNotice()?.hidden).toBe(true);
      expect(transcript()).toEqual([]);
      expect(document.activeElement).toBe(input());
      expect(input().value).toBe("Now the Flow");
      press({});
      if (target === "project") {
        await vi.waitFor(() => expect(postChat).toHaveBeenCalledOnce());
        const [, second, pick] = vi.mocked(postChat).mock.calls[0];
        expect(second).toMatchObject({ scope: "projects/a", message: "Now the Flow" });
        expect(pick?.model).toBe("local/text");
        expect(second.thread).not.toBe(first.thread);
        expect(postAgentChat).toHaveBeenCalledOnce();
      } else {
        await vi.waitFor(() => expect(postAgentChat).toHaveBeenCalledTimes(2));
        const second = vi.mocked(postAgentChat).mock.calls[1][0];
        expect(second).toMatchObject({ scope: "projects/a", agent: "claude-subscription", message: "Now the Flow" });
        expect(second.thread).not.toBe(first.thread);
      }
      expect(first.scope).toBe("projects/b");
    },
  );

  it("keeps the thread's agent in the focused project when no default is set, once its settings load", async () => {
    project("projects/a").state.set("loading");
    const textDefault = new Emitter("");
    const deps = setup("suggesting", { chatAgents: availableAgents("codex", "claude-subscription"), textDefault });
    look("projects/b", "projects/a", "projects/b");
    pickModel(deps, "Codex");
    await say("My table");
    focusFlow();
    type("Now the Flow");
    scopeNotice()?.querySelector("button")?.click();
    expect(scopeName()).toBe("a");
    expect(sendButton().disabled).toBe(true);
    project("projects/a").state.set("ready");
    expect(modelButton().ariaLabel).toBe("Chat model: Codex");
    press({});
    await vi.waitFor(() => expect(postAgentChat).toHaveBeenCalledTimes(2));
    expect(vi.mocked(postAgentChat).mock.calls[1][0]).toMatchObject({
      scope: "projects/a",
      agent: "codex",
      message: "Now the Flow",
    });
  });

  it("protects a draft from automatic scope changes and only shows a folder warning in the sandbox", () => {
    const reviews = createThreadReviews(vi.fn());
    setup("suggesting", { reviews });
    look("projects/b", "projects/b");
    type("Unsent draft");
    focusFlow();
    expect(scopeName()).toBe("b");
    expect(scopeNotice()?.hidden).toBe(true);
    reviews.update([]);
    expect(scopeNotice()?.hidden).toBe(false);
    expect(input().value).toBe("Unsent draft");
    screen = { ...screen, focused: { view: "table", path: "projects/b/Rows.table.html" } };
    look("projects/b", "projects/a", "projects/b");
    expect(scopeNotice()?.hidden).toBe(true);
  });

  it("uses a restored thread’s original folder and live allowances even when listed under the space", async () => {
    const reviews = createThreadReviews(vi.fn());
    reviews.update([]);
    const threadInfo = { ...kept("b", "Table"), formerScope: "projects/b", allowed: [{ folder: "projects/a" }] };
    vi.mocked(fetchThreads).mockResolvedValue([threadInfo]);
    vi.mocked(fetchThread).mockResolvedValue({ thread: threadInfo, entries: [] });
    setup("viewing", { reviews });
    await chat.open(threadInfo);
    focusFlow();
    expect(scopeNotice()?.hidden).toBe(true);
    vi.mocked(postThreadAllow).mockResolvedValueOnce([]);
    document.querySelector<HTMLButtonElement>(".thread-allowed-remove")?.click();
    await vi.waitFor(() => expect(scopeNotice()?.hidden).toBe(false));
    expect(scopeName()).toBe("Space");
  });

  it("starts the scope's thread over with New thread, offered once there is something to clear", async () => {
    look("projects/a", "projects/a");
    expect(newThreadButton().disabled).toBe(true);
    await say("about a");
    expect(newThreadButton().disabled).toBe(false);

    newThreadButton().click();
    expect(transcript()).toEqual([]);
    expect(newThreadButton().disabled).toBe(true);
    await say("again");
    expect(threadSent(1)).not.toBe(threadSent(0));
  });

  it("keeps built-in activity beside the dots only in the thread awaiting the reply", async () => {
    const other = kept("b", "About b", "projects/b");
    vi.mocked(fetchThreads).mockImplementation(async () => [other, ...sentThreads()]);
    vi.mocked(fetchThread).mockResolvedValue({ thread: other, entries: [{ kind: "asked", text: "b?" }] });
    const turns = createChatTurns();
    const deps = setup("suggesting", { turns });
    let reply: (response: ChatResponse) => void = () => {};
    vi.mocked(postChat).mockImplementationOnce(() => new Promise((resolve) => (reply = resolve)));

    look("projects/a", "projects/a");
    expect(dots().hidden).toBe(true);
    type("about a");
    press({});
    expect(dots().hidden).toBe(false);
    expect(transcript()).toEqual(["about a"]);
    await vi.waitFor(() => expect(postChat).toHaveBeenCalledOnce());
    const progress = working(threadSent(0));
    turns.beginPoll()([{ ...progress, ...noActivity }]);
    expect(turnProgress().hidden).toBe(true);
    turns.beginPoll()([progress]);
    expect(dots().nextElementSibling).toBe(turnProgress());
    expect(turnProgress().hidden).toBe(false);
    expect(turnProgress().textContent).toBe("1 listing · 2 reads · 1 staged change");
    expect(observerStop()).toBeUndefined();
    expect(sendButton().getAttribute("aria-label")).toBe("Stop the assistant");

    await threadsList(deps, "About b");
    await vi.waitFor(() => expect(transcript()).toEqual(["b?"]));
    expect(sendButton().getAttribute("aria-label")).toBe("Send");
    expect(dots().hidden).toBe(true);
    expect(turnProgress().hidden).toBe(true);
    await threadsList(deps, "about a");
    expect(dots().hidden).toBe(false);
    expect(turnProgress().hidden).toBe(false);

    const late = turns.beginPoll();
    reply({ reply: "Noted." });
    await vi.waitFor(() => expect(input().disabled).toBe(false));
    late([progress]);
    expect(turns.busy(progress.thread)).toBe(false);
    expect(turnProgress().hidden).toBe(true);
    expect(dots().hidden).toBe(true);
    expect(transcript()).toEqual(["about a", "Noted."]);
  });

  it("tells the Threads view which thread shows, which works, and which a reply reached out of sight", async () => {
    const other = kept("b", "About b", "projects/b");
    vi.mocked(fetchThreads).mockImplementation(async () => [other, ...sentThreads()]);
    vi.mocked(fetchThread).mockResolvedValue({ thread: other, entries: [{ kind: "asked", text: "b?" }] });
    const list = createThreadList();
    const deps = setup("suggesting", { list });
    let reply: (response: ChatResponse) => void = () => {};
    vi.mocked(postChat).mockImplementationOnce(() => new Promise((resolve) => (reply = resolve)));
    await vi.waitFor(() => expect(list.get().threads).toEqual([other]));

    look("projects/a", "projects/a");
    const sentFrom = list.get().showing;
    type("about a");
    press({});
    expect(list.get().working).toEqual({ thread: sentFrom, scope: "projects/a" });
    // Not kept yet, so listed as started until a read lists it.
    expect(list.get().started.map(({ thread }) => thread)).toEqual([sentFrom]);

    await threadsList(deps, "About b");
    await vi.waitFor(() => expect(list.get().showing).toBe(other.id));
    await vi.waitFor(() => expect(postChat).toHaveBeenCalledTimes(1));
    reply({ reply: "Noted.", suggestionId: "unseen-reply" });
    await vi.waitFor(() => expect(input().disabled).toBe(false));
    expect(list.get().working).toBeUndefined();
    expect([...list.get().unread]).toEqual([sentFrom]);
    await vi.waitFor(() => expect(list.get().started).toEqual([]));
    expect(list.get().threads.map(({ id }) => id)).toEqual([other.id, sentFrom]);

    document.querySelector(".chat-header")?.classList.remove("flash");
    await chat.open({ id: sentFrom, scope: "projects/a" });
    expect(transcript()).toEqual(["about a", "Noted."]);
    expect(postChatSuggestion).not.toHaveBeenCalled();
    expect(list.get().unread.size).toBe(0);
    // Shown from outside the right sidebar, so its header flashes.
    expect(document.querySelector(".chat-header")?.classList.contains("flash")).toBe(true);
  });

  it("starts a thread in the context the Threads view names, held there as the tabs move", async () => {
    const list = createThreadList();
    setup("suggesting", { list });
    look("projects/a", "projects/a");
    await say("about a");

    chat.start("projects/b");
    expect(scopeName()).toBe("b");
    expect(transcript()).toEqual([]);
    expect(document.activeElement).toBe(input());
    const started = list.get().showing;
    look("projects/a", "projects/a");
    expect(scopeName()).toBe("b");

    // An empty thread already showing there is the new one.
    chat.start("projects/b");
    expect(list.get().showing).toBe(started);
    // With no scope, where New thread starts one.
    chat.start();
    expect(scopeName()).toBe("a");
  });

  it("brings the right sidebar up for a thread the Threads view shows", async () => {
    const list = createThreadList();
    const deps = setup("suggesting", { list });
    const toggles = () => vi.mocked(deps.commands.run).mock.calls.filter(([id]) => id === "rightSidebar.toggle");
    chat.start("projects/b");
    expect(toggles()).toHaveLength(0);

    rightSidebarHidden.set(true);
    try {
      chat.start("projects/c");
      await chat.open({ id: list.get().showing, scope: "projects/c" });
      expect(toggles()).toHaveLength(2);
    } finally {
      rightSidebarHidden.set(false);
    }
  });

  it("lands a reply, and what the user decides in the editor, in the thread the turn was sent from", async () => {
    let settle: (outcome: ProposalOutcome) => void = () => {};
    const other = kept("b", "About b", "projects/b");
    vi.mocked(fetchThreads).mockImplementation(async () => [other, ...sentThreads()]);
    vi.mocked(fetchThread).mockResolvedValue({ thread: other, entries: [{ kind: "asked", text: "b?" }] });
    const deps = setup("suggesting", {
      proposals: {
        propose: (_edit, onSettled) => {
          settle = onSettled;
          return 1;
        },
        decideProposal: () => false,
        showProposalLine: () => false,
      },
    });
    let reply: (response: ChatResponse) => void = () => {};
    vi.mocked(postChat).mockImplementationOnce(() => new Promise((resolve) => (reply = resolve)));
    const edit = { path: "projects/a/x.md", before: "a\n", newContent: "b\n", revision: "r" };

    look("projects/a", "projects/a");
    type("tighten it");
    press({});
    await vi.waitFor(() => expect(postChat).toHaveBeenCalledTimes(1));
    await threadsList(deps, "About b");
    await vi.waitFor(() => expect(transcript()).toEqual(["b?"]));
    reply({ reply: "Tightened.", changes: [{ kind: "edit", ...edit }] });
    await vi.waitFor(() => expect(input().disabled).toBe(false));
    expect(transcript()).toEqual(["b?"]);

    settle(allApplied(1));
    await threadsList(deps, "tighten it");
    expect(transcript()).toEqual(["tighten it", "Tightened.", "Applied the change.projects/a/x.mdApplied"]);
    await say("thanks");
    // Kept in the thread the turn was sent from, before its next turn.
    const [shown, decided] = vi.mocked(postThreadRecord).mock.calls.map(([record]) => record);
    expect(decided).toEqual({
      id: threadSent(0),
      card: {
        id: shown.card?.id,
        text: ["Applied the change."],
        rows: [{ path: "projects/a/x.md", said: "Applied", state: "applied" }],
      },
      note: '(The user accepted every proposed change to "projects/a/x.md".)',
    });
    expect(threadSent(1)).toBe(threadSent(0));
    expect(vi.mocked(postThreadRecord).mock.invocationCallOrder[1]).toBeLessThan(
      vi.mocked(postChat).mock.invocationCallOrder[1],
    );
  });
});

// A kept thread as the list has it, last used `daysAgo` days back.
function kept(id: string, title: string, scope = "", daysAgo = 0): ThreadSummary {
  const updated = Date.now() - daysAgo * 24 * 60 * 60 * 1000;
  return { id: id.repeat(32).slice(0, 32), scope, title, created: updated, updated };
}

const recentRows = () =>
  [...document.querySelectorAll<HTMLElement>(".thread-recent-title")].map((el) => el.textContent);
const cardButtons = () => document.querySelectorAll("#chat-messages .chat-message.confirm button");

describe("a kept thread", () => {
  it("keeps a pending card's words as not decided, then its outcome in their place", async () => {
    vi.mocked(postChat).mockResolvedValueOnce({
      reply: "Here's a fix.",
      changes: [{ kind: "edit", path: "b.md", before: "old\n", newContent: "new\n", revision: "r1" }],
    });
    await sendTurn();
    vi.mocked(putFile).mockResolvedValueOnce({ revision: "r2" });
    cardButton("Accept")?.click();
    await vi.waitFor(() => expect(postThreadRecord).toHaveBeenCalledTimes(2));

    const [asked, applied] = vi.mocked(postThreadRecord).mock.calls.map(([record]) => record);
    expect(asked).toEqual({
      id: threadSent(0),
      card: {
        id: expect.any(String),
        text: ["Proposed a change, not decided."],
        rows: [{ path: "b.md", said: "Not decided", state: "pending" }],
      },
    });
    expect(applied.card).toEqual({
      id: asked.card?.id,
      text: ["Applied the change."],
      rows: [{ path: "b.md", said: "Applied", state: "applied" }],
    });
    expect(applied.note).toBe(`(The user applied your edit to "b.md"; it's saved with the new text.)`);
  });

  it("reopens the scope's latest thread as it was left, each card in its last words with no buttons", async () => {
    const latest = kept("a", "Act two");
    vi.mocked(fetchThreads).mockResolvedValue([latest, kept("b", "Older", "", 3), kept("c", "Elsewhere", "notes")]);
    const log: ThreadLogResponse = {
      thread: latest,
      entries: [
        { kind: "asked", text: "make it" },
        { kind: "answered", reply: "Proposed.", lookedAt: ["logo.png"] },
        { kind: "card", text: ["Create file ", { path: "a.md", after: "?" }, " Not decided."] },
        {
          kind: "card",
          text: ["Applied 1 of the 2 changes."],
          rows: [
            { path: "cast", folder: true, said: "Created", state: "applied" },
            { path: "outline.md", said: "Not applied", state: "declined" },
          ],
        },
        { kind: "failed", message: "No model selected.", need: { kind: "defaultModel", output: "text" } },
        { kind: "card", text: ["It failed."], failure: true },
        { kind: "failed", message: "It stopped responding.", reply: "Half of it" },
      ],
    };
    vi.mocked(fetchThread).mockResolvedValue(log);
    setup();

    await vi.waitFor(() =>
      expect(transcript()).toEqual([
        "make it",
        "Proposed.",
        "Looked at:logo.png",
        "Create file a.md? Not decided.",
        "Applied 1 of the 2 changes.castCreatedoutline.mdNot applied",
        "Half of it",
      ]),
    );
    expect(fetchThread).toHaveBeenCalledWith(latest.id);
    expect(cardButtons()).toHaveLength(0);
    const failures = [...document.querySelectorAll("#chat-messages .inline-error")].map((el) => el.textContent);
    expect(failures).toEqual(["No model selected.Go to AI Models settings", "It failed.", "It stopped responding."]);

    await say("more");
    expect(threadSent(0)).toBe(latest.id);
  });

  it("leaves a scope's first thread alone once the user has sent from it", async () => {
    let list: (threads: ThreadSummary[]) => void = () => {};
    vi.mocked(fetchThreads).mockImplementation(() => new Promise((resolve) => (list = resolve)));
    setup();
    await say("first");
    list([kept("a", "Act two")]);
    await vi.waitFor(() => expect(fetchThreads).toHaveBeenCalled());
    expect(fetchThread).not.toHaveBeenCalled();
    expect(transcript()).toEqual(["first", "Noted."]);
  });

  it("lists the scope's latest threads in an empty thread by how long ago, the rest behind Show all", async () => {
    const threads = ["1", "2", "3", "4", "5", "6"].map((id) => kept(id, `Thread ${id}`, "", Number(id)));
    vi.mocked(fetchThreads).mockResolvedValue([...threads, kept("7", "Elsewhere", "notes")]);
    vi.mocked(fetchThread).mockImplementation(async (id) => ({
      thread: threads.find((thread) => thread.id === id) ?? threads[0],
      entries: [{ kind: "asked", text: `said in ${id.slice(0, 1)}` }],
    }));
    const deps = setup();
    await vi.waitFor(() => expect(transcript()).toEqual(["said in 1"]));
    expect(recentRows()).toEqual([]);

    newThreadButton().click();
    expect(recentRows()).toEqual(["Thread 1", "Thread 2", "Thread 3", "Thread 4", "Thread 5"]);
    const times = [...document.querySelectorAll(".thread-recent-when")].map((when) => when.textContent);
    expect(times).toEqual(["1d", "2d", "3d", "4d", "5d"]);
    expect(document.querySelector(".thread-recent-all")?.textContent).toBe("Show all");
    // The rest are in the Threads view, on this context.
    document.querySelector<HTMLElement>(".thread-recent-all")?.click();
    expect(deps.commands.run).toHaveBeenCalledWith("threads.show", expect.anything(), { scope: "" });

    document.querySelectorAll<HTMLElement>(".thread-recent-row")[2]?.click();
    await vi.waitFor(() => expect(transcript()).toEqual(["said in 3"]));
    expect(recentRows()).toEqual([]);
  });

  it("lists the threads that moved last, whatever their context, each naming its own, All threads at the foot", async () => {
    const today = kept("a", "Act two");
    const older = Array.from({ length: 9 }, (_, at) => kept(String(at + 1), `Older ${at + 1}`, "notes", at + 2));
    vi.mocked(fetchThreads).mockResolvedValue([
      today,
      kept("s", "Shot list", "projects/shoot", 1),
      { ...kept("c", "Closed", "", 1), closed: Date.now() },
      ...older,
    ]);
    vi.mocked(fetchThread).mockResolvedValue({ thread: today, entries: [{ kind: "asked", text: "hi" }] });
    const deps = setup();
    await vi.waitFor(() => expect(transcript()).toEqual(["hi"]));

    document.querySelector<HTMLButtonElement>(".thread-list")?.click();
    await vi.waitFor(() => expect(deps.contextMenu.open).toHaveBeenCalled());
    const options = vi.mocked(deps.contextMenu.open).mock.lastCall?.[0];
    expect(options?.search).toBeUndefined();
    const items = (options?.items ?? []) as MenuItem[];
    // Ten, newest first, a closed one left out.
    expect(items.map((item) => item.label)).toEqual([
      "Act two",
      "Shot list",
      ...older.slice(0, 8).map((chat) => chat.title),
      "All threads",
    ]);
    expect(items.slice(0, 3).map((item) => [item.entryIcon?.glyph, item.detail])).toEqual([
      ["space-color", expect.stringMatching(/^Space · /)],
      ["folder", "shoot · 1d"],
      ["folder", "notes · 2d"],
    ]);
    const checked = items.filter((item) => item.checked?.({} as never, undefined)).map((item) => item.label);
    expect(checked).toEqual(["Act two"]);
    expect(items[0]?.rightClickMenu).toEqual({ menu: THREAD_ROW_MENU, arg: today });

    // All threads is the Threads view, on the showing thread's context.
    const all = items.at(-1);
    expect([all?.group === items[0]?.group, all?.glyph]).toEqual([false, "var(--icon-threads)"]);
    await all?.run?.({} as never, undefined);
    expect(deps.commands.run).toHaveBeenCalledWith("threads.show", expect.anything(), { scope: "" });
  });

  it("marks a thread with an unread reply, and one at work with a spinner in its time's place", async () => {
    const today = kept("a", "Act two");
    vi.mocked(fetchThreads).mockResolvedValue([today, kept("n", "Notes", "notes", 1), kept("m", "Mara", "mara", 2)]);
    vi.mocked(fetchThread).mockResolvedValue({ thread: today, entries: [{ kind: "asked", text: "hi" }] });
    const list = createThreadList();
    const deps = setup("suggesting", { list });
    await vi.waitFor(() => expect(transcript()).toEqual(["hi"]));
    list.markUnread(kept("n", "").id);
    list.setWorking({ thread: kept("m", "").id, scope: "mara" });

    const items = await threadsList(deps);
    expect(items.slice(0, 3).map((item) => [item.label, item.mark, item.busy, item.detail])).toEqual([
      ["Act two", undefined, undefined, expect.stringMatching(/^Space · /)],
      ["Notes", "Unread reply", undefined, "notes · 1d"],
      ["Mara", undefined, "Working", "mara"],
    ]);
  });

  it("says there is no thread yet, All threads still offered", async () => {
    const deps = setup();
    const items = await threadsList(deps);
    expect(items.map((item) => [item.label, item.run === undefined])).toEqual([
      ["No threads yet", true],
      ["All threads", false],
    ]);
  });

  it("gives the space's root and a library's top their own icons in the Threads list", async () => {
    const today = kept("a", "Act two");
    vi.mocked(fetchThreads).mockResolvedValue([
      today,
      kept("f", "Takes", "lib:footage", 1),
      kept("d", "Day one", "lib:footage/day1", 2),
      kept("n", "Notes", "notes", 3),
    ]);
    vi.mocked(fetchThread).mockResolvedValue({ thread: today, entries: [{ kind: "asked", text: "hi" }] });
    const deps = setup("suggesting");
    await vi.waitFor(() => expect(transcript()).toEqual(["hi"]));

    document.querySelector<HTMLButtonElement>(".thread-list")?.click();
    await vi.waitFor(() => expect(deps.contextMenu.open).toHaveBeenCalled());
    const items = (vi.mocked(deps.contextMenu.open).mock.lastCall?.[0]?.items ?? []) as MenuItem[];
    expect(items.map((item) => item.entryIcon?.glyph)).toEqual([
      "space-color",
      "library",
      "folder",
      "folder",
      undefined,
    ]);
  });

  it("shows the thread's title after its scope's name once it has one, and the model's once it names the thread", async () => {
    let title = "go";
    vi.mocked(fetchThreads).mockImplementation(async () => {
      const sent = vi.mocked(postChat).mock.lastCall?.[1];
      return sent?.thread ? [{ ...kept("a", title), id: sent.thread }] : [];
    });
    let named = (_waited: boolean) => {};
    vi.mocked(waitThreadNamed).mockReturnValueOnce(
      new Promise((resolve) => {
        named = resolve;
      }),
    );
    setup("suggesting");
    const threadTitle = () => document.querySelector<HTMLElement>(".thread-title");
    await vi.waitFor(() => expect(fetchThreads).toHaveBeenCalled());
    expect(threadTitle()?.hidden).toBe(true);

    await sendTurn();
    await vi.waitFor(() => expect(threadTitle()?.hidden).toBe(false));
    expect(scopeName()).toBe("Space");
    expect(document.querySelector(".thread-title-text")?.textContent).toBe("go");
    expect(threadTitle()?.dataset.tooltip).toBe("go");
    expect(waitThreadNamed).toHaveBeenCalledWith(vi.mocked(postChat).mock.lastCall?.[1].thread);

    title = "Getting going";
    named(true);
    await vi.waitFor(() => expect(document.querySelector(".thread-title-text")?.textContent).toBe("Getting going"));

    // A turn the model names nothing after reads the list only once.
    const reads = vi.mocked(fetchThreads).mock.calls.length;
    await sendTurn();
    await vi.waitFor(() => expect(waitThreadNamed).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(vi.mocked(fetchThreads).mock.calls.length).toBe(reads + 1);

    newThreadButton().click();
    expect(threadTitle()?.hidden).toBe(true);
  });

  it("opens another context's thread there, New thread offering the focused tab's scope", async () => {
    const other = kept("n", "Notes", "notes");
    vi.mocked(fetchThreads).mockResolvedValue([other]);
    vi.mocked(fetchThread).mockResolvedValue({ thread: other, entries: [{ kind: "asked", text: "about notes" }] });
    const deps = setup();
    look("projects/a", "projects/a");

    document.querySelector<HTMLButtonElement>(".thread-list")?.click();
    await vi.waitFor(() => expect(deps.contextMenu.open).toHaveBeenCalled());
    const items = (vi.mocked(deps.contextMenu.open).mock.lastCall?.[0].items ?? []) as MenuItem[];
    await items.find((item) => item.label === "Notes")?.run?.({} as never, undefined);
    await vi.waitFor(() => expect(transcript()).toEqual(["about notes"]));
    expect(scopeName()).toBe("notes");
    expect(newThreadButton().getAttribute("aria-label")).toBe("New thread in a");

    look("projects/b", "projects/b");
    expect(scopeName()).toBe("notes");
  });

  it("lists a thread from a folder gone since with the scope's own, saying where it began, and never reopens it", async () => {
    const orphan = { ...kept("o", "Old a"), formerScope: "projects/a" };
    const own = kept("b", "Root chat", "", 1);
    vi.mocked(fetchThreads).mockResolvedValue([orphan, own]);
    vi.mocked(fetchThread).mockResolvedValue({ thread: own, entries: [{ kind: "asked", text: "hi" }] });
    const deps = setup();
    await vi.waitFor(() => expect(transcript()).toEqual(["hi"]));
    expect(fetchThread).toHaveBeenCalledTimes(1);
    expect(fetchThread).toHaveBeenCalledWith(own.id);

    newThreadButton().click();
    expect(recentRows()).toEqual(["Old a", "Root chat"]);
    const from = [...document.querySelectorAll(".thread-recent-row")].map((row) =>
      row.querySelector(".thread-recent-from"),
    );
    expect(from.map((el) => el?.textContent)).toEqual(["from a", undefined]);

    document.querySelector<HTMLButtonElement>(".thread-list")?.click();
    await vi.waitFor(() => expect(deps.contextMenu.open).toHaveBeenCalled());
    const items = (vi.mocked(deps.contextMenu.open).mock.lastCall?.[0].items ?? []) as MenuItem[];
    expect(items.find((item) => item.label === "Old a")?.detail).toMatch(/^Space · from a · /);
    expect(items.find((item) => item.label === "Root chat")?.detail).toBe("Space · 1d");
  });

  it("shows a thread opened before its folder went in the scope it is listed in now", async () => {
    setup();
    look("projects/a", "projects/a");
    await say("about a");
    const id = threadSent(0) ?? "";
    vi.mocked(fetchThreads).mockResolvedValue([{ ...kept("a", "about a"), id, formerScope: "projects/a" }]);
    // The listing says the folder opens no scope now.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        Response.json(String(url).startsWith("/api/space/paths") ? { files: [], folders: [], scopes: [] } : []),
      ),
    );
    await refreshSpaceTree();
    vi.unstubAllGlobals();

    // The folder's tab closed with it; the space's thread reads the list again.
    look("", "");
    expect(scopeName()).toBe("Space");
    await vi.waitFor(() => expect(recentRows()).toEqual(["about a"]));
    document.querySelector<HTMLElement>(".thread-recent-row")?.click();
    await vi.waitFor(() => expect(transcript()).toEqual(["about a", "Noted."]));
    expect(scopeName()).toBe("Space");
    look("", "");
    expect(transcript()).toEqual(["about a", "Noted."]);
  });

  it("renames a thread, and deletes the one showing, a new thread in its place", async () => {
    const today = kept("a", "Act two");
    vi.mocked(fetchThreads).mockResolvedValue([today]);
    vi.mocked(fetchThread).mockResolvedValue({ thread: today, entries: [{ kind: "asked", text: "hi" }] });
    const dialog = createDialogService();
    const confirm = vi.fn(async (_options: ConfirmOptions) => true);
    setup("suggesting", { dialog: { ...dialog, prompt: vi.fn(async () => " Act three "), confirm } });
    await vi.waitFor(() => expect(transcript()).toEqual(["hi"]));
    const row = (label: string) => (menus.get(THREAD_ROW_MENU) as MenuItem[]).find((item) => item.label === label);
    expect((menus.get(THREAD_ROW_MENU) as MenuItem[]).filter((item) => item.glyph === undefined)).toEqual([]);

    await row("Rename…")?.run?.({} as never, today);
    expect(postRenameThread).toHaveBeenCalledWith(today.id, "Act three");
    await row("Delete…")?.run?.({} as never, today);
    expect(postDeleteThread).toHaveBeenCalledWith(today.id);
    expect(confirm.mock.lastCall?.[0].message).toContain("everything said in it and the images made in it.");
    expect(transcript()).toEqual([]);
    await say("fresh");
    expect(threadSent(0)).not.toBe(today.id);
  });

  it("closes the thread showing, a new one in its place, and lists no closed one but in the Threads view", async () => {
    const today = kept("a", "Act two");
    const earlier = { ...kept("b", "Act one", "", 1), closed: Date.now() };
    vi.mocked(fetchThreads).mockResolvedValue([today, earlier]);
    vi.mocked(fetchThread).mockResolvedValue({ thread: today, entries: [{ kind: "asked", text: "hi" }] });
    const deps = setup("suggesting");
    await vi.waitFor(() => expect(transcript()).toEqual(["hi"]));
    const row = (label: string) => (menus.get(THREAD_ROW_MENU) as MenuItem[]).find((item) => item.label === label);
    expect([row("Close")?.when?.({} as never, today), row("Reopen")?.when?.({} as never, today)]).toEqual([
      true,
      false,
    ]);
    expect([row("Close")?.when?.({} as never, earlier), row("Reopen")?.when?.({} as never, earlier)]).toEqual([
      false,
      true,
    ]);

    vi.mocked(fetchThreads).mockResolvedValue([{ ...today, closed: Date.now() }, earlier]);
    await row("Close")?.run?.({} as never, today);
    expect(postCloseThread).toHaveBeenCalledWith(today.id, true);
    expect(transcript()).toEqual([]);
    expect(recentRows()).toEqual([]);
    document.querySelector<HTMLButtonElement>(".thread-list")?.click();
    await vi.waitFor(() => expect(deps.contextMenu.open).toHaveBeenCalled());
    const items = (vi.mocked(deps.contextMenu.open).mock.lastCall?.[0]?.items ?? []) as MenuItem[];
    expect(items.map((item) => item.label)).not.toContain("Act two");
    expect(items.map((item) => item.label)).not.toContain("Act one");

    await row("Reopen")?.run?.({} as never, earlier);
    expect(postCloseThread).toHaveBeenLastCalledWith(earlier.id, false);
  });

  it("pins a thread and unpins a pinned one from the row menu, and offers neither on a closed one", async () => {
    const today = kept("a", "Act two");
    const pinned: ThreadSummary = { ...kept("b", "Act one", "", 1), pinned: true };
    vi.mocked(fetchThreads).mockResolvedValue([today, pinned]);
    vi.mocked(fetchThread).mockResolvedValue({ thread: today, entries: [{ kind: "asked", text: "hi" }] });
    setup("suggesting");
    await vi.waitFor(() => expect(transcript()).toEqual(["hi"]));
    const row = (label: string) => (menus.get(THREAD_ROW_MENU) as MenuItem[]).find((item) => item.label === label);
    const offered = (thread: ThreadSummary) =>
      ["Pin", "Unpin"].filter((label) => row(label)?.when?.({} as never, thread));
    expect(offered(today)).toEqual(["Pin"]);
    expect(offered(pinned)).toEqual(["Unpin"]);
    expect(offered({ ...pinned, closed: Date.now() })).toEqual([]);

    const reads = vi.mocked(fetchThreads).mock.calls.length;
    await row("Pin")?.run?.({} as never, today);
    expect(postPinThread).toHaveBeenLastCalledWith(today.id, true);
    expect(vi.mocked(fetchThreads).mock.calls.length).toBe(reads + 1);
    await row("Unpin")?.run?.({} as never, pinned);
    expect(postPinThread).toHaveBeenLastCalledWith(pinned.id, false);
  });

  it("never reopens a closed thread as its scope's latest", async () => {
    vi.mocked(fetchThreads).mockResolvedValue([{ ...kept("a", "Act two"), closed: Date.now() }]);
    setup("suggesting");
    await vi.waitFor(() => expect(fetchThreads).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchThread).not.toHaveBeenCalled();
    expect(transcript()).toEqual([]);
  });
});

describe("the folders a thread may change besides its own", () => {
  const allowedNames = () =>
    [...document.querySelectorAll<HTMLElement>(".thread-allowed-name")].map((el) => [
      el.textContent,
      el.classList.contains("is-gone"),
    ]);
  const allowedLine = () => document.querySelector<HTMLElement>(".thread-allowed");

  it("lists one under the header once the user lets the thread change it from a card, and takes it back", async () => {
    look("projects/a", "projects/a");
    expect(allowedLine()?.hidden).toBe(true);
    vi.mocked(postChat).mockResolvedValueOnce({
      reply: "Proposed.",
      changes: [
        {
          kind: "create",
          parentPath: "projects/kai",
          name: "x.md",
          type: "file",
          content: "# X\n",
          outside: "projects/kai",
        },
      ],
    });
    vi.mocked(postCreateEntry).mockResolvedValue({ path: "projects/kai/x.md", type: "file" });
    vi.mocked(postThreadAllow).mockResolvedValueOnce([{ folder: "projects/kai" }]);
    await say("go");

    document.querySelector<HTMLButtonElement>(".chat-change-allow")?.click();
    await vi.waitFor(() => expect(allowedLine()?.hidden).toBe(false));
    expect(postThreadAllow).toHaveBeenCalledWith(threadSent(0), "projects/kai", true);
    expect(allowedLine()?.querySelector(".thread-allowed-label")?.textContent).toBe("Can also change");
    expect(allowedNames()).toEqual([["kai", false]]);
    expect(postCreateEntry).toHaveBeenCalledWith("projects/kai", "x.md", "file", "# X\n");

    const remove = document.querySelector<HTMLButtonElement>(".thread-allowed-remove");
    expect(remove?.dataset.tooltip).toBe("Take back: changes in kai wait for you again");
    remove?.click();
    await vi.waitFor(() => expect(allowedLine()?.hidden).toBe(true));
    expect(postThreadAllow).toHaveBeenLastCalledWith(threadSent(0), "projects/kai", false);
  });

  it("lists one let in from the thread's waiting changes, which are read again with each answer", async () => {
    const thread: ThreadSummary = kept("b", "Scene");
    const reviews = createThreadReviews(vi.fn());
    const change = { path: "projects/kai/x.md", kind: "create" as const };
    const summary = { id: thread.id, setId: "set", version: 1, changes: [change], jobs: 0, recoveries: 0 };
    reviews.update([summary]);
    const read = (outside?: string) =>
      vi.mocked(fetchThreadReview).mockResolvedValueOnce({
        ...summary,
        changes: [{ ...change, after: "X", actors: ["assistant"], ...(outside !== undefined && { outside }) }],
        pendingJobs: [],
        recovered: [],
      });
    read("projects/kai");
    vi.mocked(fetchThread).mockResolvedValueOnce({ thread, entries: [] });
    setup("suggesting", { reviews });
    await chat.open(thread);
    const allow = () => document.querySelector<HTMLButtonElement>(".thread-review .chat-change-allow");
    await vi.waitFor(() => expect(allow()?.textContent).toBe("Let this thread change kai"));

    read();
    vi.mocked(postThreadAllow).mockResolvedValueOnce([{ folder: "projects/kai" }]);
    allow()?.click();
    await vi.waitFor(() => expect(allow()).toBeNull());
    expect(postThreadAllow).toHaveBeenLastCalledWith(thread.id, "projects/kai", true);
    expect(allowedNames()).toEqual([["kai", false]]);

    read("projects/kai");
    document.querySelector<HTMLButtonElement>(".thread-allowed-remove")?.click();
    await vi.waitFor(() => expect(allow()).not.toBeNull());
    expect(allowedLine()?.hidden).toBe(true);
  });

  it("shows a kept thread's, one whose folder is gone struck through", async () => {
    const latest = {
      ...kept("a", "Act two", "projects/a"),
      allowed: [{ folder: "projects/kai" }, { folder: "", gone: true as const }, { folder: "lib:footage/day1" }],
    };
    vi.mocked(fetchThreads).mockResolvedValue([latest]);
    vi.mocked(fetchThread).mockResolvedValue({ thread: latest, entries: [{ kind: "asked", text: "hi" }] });
    setLibraryPermissions([
      { id: "footage", label: "Footage", access: "read-write", path: "/f", missing: false, assistant: "read-write" },
    ]);
    setup();
    look("projects/a", "projects/a");

    await vi.waitFor(() =>
      expect(allowedNames()).toEqual([
        ["kai", false],
        ["the whole space", true],
        ["day1", false],
      ]),
    );
    const names = [...document.querySelectorAll<HTMLElement>(".thread-allowed-name")];
    expect(names.map((name) => name.dataset.tooltip)).toEqual([
      "projects/kai",
      "Space is gone, so this covers nothing until it's back",
      "Footage: day1",
    ]);
  });
});

describe("a deleted thread", () => {
  it("tells its change's open tab that it is gone", async () => {
    const deps = setup("suggesting", { dialog: { ...createDialogService(), confirm: vi.fn(async () => true) } });
    vi.mocked(postChat).mockResolvedValueOnce({
      reply: "Here.",
      changes: [{ kind: "create", parentPath: "", name: "a.md", type: "file", content: "# A\n" }],
    });
    await sendTurn();
    lastCard()?.querySelector<HTMLButtonElement>(".chat-change-open")?.click();
    const view = vi.mocked(deps.tabs.openProposal).mock.lastCall?.[0];
    const id = threadSent(0) ?? "";
    const row = (menus.get(THREAD_ROW_MENU) as MenuItem[]).find((item) => item.label === "Delete…");
    await row?.run?.({} as never, { ...kept("a", "A"), id });
    expect(view?.look().gone).toBe(true);
  });
});

describe("an image card", () => {
  const proposal: ChatResponse = {
    reply: "Here's one to try.",
    proposedImage: { prompt: "a red fox in snow", aspectRatio: "16:9" },
  };
  const promptField = () => lastCard()?.querySelector<HTMLTextAreaElement>(".chat-image-prompt");
  const tiles = () => [...(lastCard()?.querySelectorAll<HTMLElement>(".chat-image") ?? [])];
  const records = () => vi.mocked(postThreadRecord).mock.calls.map(([record]) => record);
  const made = (name: string) => ({ image: { name, model: "gemini/nano", prompt: "a fox at dusk" }, warnings: [] });

  it("offers the assistant's prompt to change, and generates on the pick at the ratio proposed", async () => {
    setup("suggesting", {
      chatPick: { ...testChatPick(), imageModel: () => imagePicker("gemini/nano") },
    });
    vi.mocked(postChat).mockResolvedValueOnce(proposal);
    await sendTurn();
    expect(cardLabel()).toBe("Generate image");
    expect(promptField()?.value).toBe("a red fox in snow");
    expect(lastCard()?.querySelector(".chat-image-options")?.textContent).toContain("16:9");
    // Kept as not generated until the user clicks.
    await vi.waitFor(() => expect(records()).toHaveLength(1));
    const card = records()[0].card;
    expect(card?.text).toEqual(["No image generated."]);

    (promptField() as HTMLTextAreaElement).value = "a fox at dusk";
    vi.mocked(postChatImage).mockResolvedValueOnce(made("a fox at dusk 1.png"));
    cardButton("Generate")?.click();
    await vi.waitFor(() => expect(cardLabel()).toBe("Generated 1 image."));
    expect(postChatImage).toHaveBeenCalledWith({
      id: threadSent(0),
      card: card?.id,
      prompt: "a fox at dusk",
      model: "gemini/nano",
      aspectRatio: "16:9",
    });
    const picture = tiles()[0]?.querySelector("img");
    expect(picture?.getAttribute("src")).toBe(
      `/api/threads/images?id=${threadSent(0)}&name=${encodeURIComponent("a fox at dusk 1.png")}`,
    );
    expect(picture?.alt).toBe("a fox at dusk");
    expect(lastCard()?.querySelector(".inline-error")).toBeNull();
    expect(cardButton("Skip")).toBeUndefined();
    await vi.waitFor(() => expect(cardButton("Generate again")?.disabled).toBe(false));
    await vi.waitFor(() => expect(records()).toHaveLength(2));
    expect(records()[1].card).toEqual({ id: card?.id, text: ["Generated 1 image."] });

    vi.mocked(postChatImage).mockResolvedValueOnce(made("a fox at dusk 2.png"));
    cardButton("Generate again")?.click();
    await vi.waitFor(() => expect(cardLabel()).toBe("Generated 2 images."));
    expect(tiles()).toHaveLength(2);
  });

  it("sends no model when the card follows the default, and waits for a pick when there is none", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(proposal);
    await sendTurn();
    vi.mocked(postChatImage).mockResolvedValueOnce(made("a red fox in snow 1.png"));
    cardButton("Generate")?.click();
    await vi.waitFor(() => expect(postChatImage).toHaveBeenCalled());
    expect(vi.mocked(postChatImage).mock.calls[0][0]).not.toHaveProperty("model");

    setup("suggesting", {
      chatPick: { ...testChatPick(), imageModel: () => imagePicker("", true) },
    });
    vi.mocked(postChat).mockResolvedValueOnce(proposal);
    await sendTurn();
    cardButton("Generate")?.click();
    expect(lastCard()?.querySelector(".inline-error")?.textContent).toBe("Pick an image model first.");
    expect(postChatImage).toHaveBeenCalledTimes(1);
  });

  it("juggles red, green and blue dots where the image will land, in the shape asked for, until it does", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(proposal);
    await sendTurn();
    let land: (made: Awaited<ReturnType<typeof postChatImage>>) => void = () => {};
    vi.mocked(postChatImage).mockReturnValueOnce(new Promise((resolve) => (land = resolve)));
    cardButton("Generate")?.click();
    const pending = lastCard()?.querySelector<HTMLElement>(".chat-image-pending");
    expect(pending?.querySelectorAll(".typing-juggle.making-image span")).toHaveLength(3);
    expect(pending?.style.getPropertyValue("--chat-image-ratio")).toBe(String(16 / 9));
    expect(cardButton("Generating…")?.disabled).toBe(true);
    expect(dots().hidden).toBe(true);

    land(made("a fox at dusk 1.png"));
    await vi.waitFor(() => expect(tiles()).toHaveLength(1));
    expect(lastCard()?.querySelector(".chat-image-pending")).toBeNull();
  });

  it("keeps Generate off while the prompt is empty", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(proposal);
    await sendTurn();
    const field = promptField() as HTMLTextAreaElement;
    field.value = "  ";
    field.dispatchEvent(new Event("input"));
    expect(cardButton("Generate")?.disabled).toBe(true);
  });

  it("says why an image wasn't made, with the setting to fix, and offers Generate again", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(proposal);
    await sendTurn();
    vi.mocked(postChatImage).mockRejectedValueOnce(
      new SetupError("No image model selected.", { kind: "defaultModel", output: "image" }),
    );
    cardButton("Generate")?.click();
    await vi.waitFor(() => expect(cardButton("Generate")?.disabled).toBe(false));
    const failure = lastCard()?.querySelector(".inline-error");
    expect(failure?.querySelector(".inline-error-message")?.textContent).toBe("No image model selected.");
    expect(failure?.querySelector(".setting-link")).not.toBeNull();
    expect(cardLabel()).toBe("Generate image");
    expect(cardButton("Skip")).toBeDefined();
  });

  it("records Skip with a note for the assistant, leaving the card's prompt to read", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(proposal);
    await sendTurn();
    cardButton("Skip")?.click();
    expect(cardLabel()).toBe("No image generated.");
    expect(cardButtons()).toHaveLength(0);
    expect(promptField()?.readOnly).toBe(true);
    await vi.waitFor(() => expect(records()).toHaveLength(2));
    expect(records()[1]).toMatchObject({
      card: { text: ["No image generated."] },
      note: "(The user decided not to generate the image.)",
    });
  });

  it("drags an image as a copy of the thread's own, named as kept for a drop outside", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(proposal);
    await sendTurn();
    vi.mocked(postChatImage).mockResolvedValueOnce(made("a fox at dusk 1.png"));
    cardButton("Generate")?.click();
    await vi.waitFor(() => expect(tiles()).toHaveLength(1));
    const picture = tiles()[0].querySelector("img") as HTMLImageElement;
    expect(picture.draggable).toBe(true);
    const { event, written } = fakeDrag("dragstart");
    picture.dispatchEvent(event);
    expect(JSON.parse(written.get(CHAT_IMAGE_DRAG_TYPE) ?? "")).toEqual({
      thread: threadSent(0),
      name: "a fox at dusk 1.png",
    });
    expect(written.get("DownloadURL")).toBe(`image/png:a fox at dusk 1.png:${picture.src}`);
    expect(event.dataTransfer?.effectAllowed).toBe("copy");
  });

  it("lists each copy saved on the image's tile, whichever tree took it", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(proposal);
    await sendTurn();
    vi.mocked(postChatImage).mockResolvedValueOnce(made("a fox at dusk 1.png"));
    cardButton("Generate")?.click();
    await vi.waitFor(() => expect(tiles()).toHaveLength(1));

    vi.mocked(postSaveChatImage).mockResolvedValueOnce({ path: "art/a fox at dusk 1.png" });
    await saveChatImageCopy({ thread: threadSent(0) as string, name: "a fox at dusk 1.png" }, "art");
    const saved = () => tiles()[0].querySelectorAll(".chat-image-copies .chat-paths-list > .path-label");
    expect(tiles()[0].querySelector(".chat-image-copies .chat-paths-words")?.textContent).toBe("Saved as:");
    expect([...saved()].map((label) => label.textContent)).toEqual(["art/a fox at dusk 1.png"]);
    // Another thread's image of the same name is not this one.
    vi.mocked(postSaveChatImage).mockResolvedValueOnce({ path: "a fox at dusk 1.png" });
    await saveChatImageCopy({ thread: "e".repeat(32), name: "a fox at dusk 1.png" }, "");
    expect(saved()).toHaveLength(1);
    vi.mocked(postSaveChatImage).mockResolvedValueOnce({ path: "art/b/a fox at dusk 1.png" });
    await saveChatImageCopy({ thread: threadSent(0) as string, name: "a fox at dusk 1.png" }, "art/b");
    expect(saved()).toHaveLength(2);
    expect(tiles()[0].querySelector(".chat-image-copies .chat-paths")?.classList.contains("is-list")).toBe(true);
  });

  it("labels a dropped image as pending only until its review closes", async () => {
    const reviews = createThreadReviews(vi.fn());
    setup("editing", { reviews });
    vi.mocked(postChat).mockResolvedValueOnce(proposal);
    await sendTurn();
    vi.mocked(postChatImage).mockResolvedValueOnce(made("a fox.png"));
    cardButton("Generate")?.click();
    await vi.waitFor(() => expect(tiles()).toHaveLength(1));
    const id = threadSent(0) as string;
    const path = "art/a fox.png";
    vi.mocked(postSaveChatImage).mockResolvedValueOnce({ path, pending: true });
    await saveChatImageCopy({ thread: id, name: "a fox.png" }, "art");
    const copies = tiles()[0].querySelector(".chat-image-copies");
    expect(copies?.textContent).toBe("Pending reviewart/a fox.png");
    const summary = {
      id,
      setId: "set",
      version: 1,
      changes: [{ path, kind: "create" as const }],
      jobs: 0,
      recoveries: 0,
    };
    vi.mocked(fetchThreadReview).mockResolvedValueOnce({
      ...summary,
      changes: [{ path, kind: "create", actors: ["picture"] }],
      pendingJobs: [],
      recovered: [],
    });
    reviews.update([summary]);
    await vi.waitFor(() => expect(document.querySelector(".thread-review")?.textContent).toContain(path));
    reviews.update([]);
    expect(copies?.textContent).toBe("");
  });

  const withReferences: ChatResponse = {
    reply: "A night one.",
    proposedImage: {
      prompt: "@image_1 by night",
      references: [
        { pin: 1, path: "art/fox.png" },
        { pin: 2, image: "a fox 1.png" },
      ],
    },
  };
  const pins = () =>
    [...(lastCard()?.querySelectorAll(".chat-image-ref:not(.chat-image-ref-slot) .chat-image-ref-pin") ?? [])].map(
      (pin) => pin.textContent,
    );
  const slots = () => [...(lastCard()?.querySelectorAll<HTMLElement>(".chat-image-ref-slot") ?? [])];
  const slotPins = () => slots().map((slot) => slot.querySelector(".chat-image-ref-pin")?.textContent);
  const removeButton = (pin: number) =>
    lastCard()?.querySelector<HTMLButtonElement>(`button[aria-label="Remove @image_${pin}"]`);
  // An image's drag over the card and its drop: a tree row's by its path, or
  // a thread's image by its thread and name.
  function dropOnCard(
    carried: { path: string } | { thread: string; name: string },
    on: HTMLElement = lastCard() as HTMLElement,
  ): { taken: boolean } {
    const card = on;
    const data: Record<string, string> =
      "path" in carried
        ? { "text/plain": carried.path, [DRAGGED_ENTRY_TYPE]: "file" }
        : { [CHAT_IMAGE_DRAG_TYPE]: JSON.stringify(carried) };
    noteDragInFlight("path" in carried ? carried.path : undefined);
    const over = fakeDrag("dragover", { data }).event;
    card.dispatchEvent(over);
    card.dispatchEvent(fakeDrag("drop", { data }).event);
    noteDragInFlight(undefined);
    return { taken: over.defaultPrevented };
  }

  it("shows the assistant's references by the mentions its prompt uses, and sends those left on the card", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(withReferences);
    await sendTurn();
    expect(pins()).toEqual(["@image_1", "@image_2"]);
    const pictures = [...(lastCard()?.querySelectorAll<HTMLImageElement>(".chat-image-ref-picture") ?? [])];
    expect(pictures.map((picture) => picture.getAttribute("src"))).toEqual([
      `/api/file/raw?path=${encodeURIComponent("art/fox.png")}`,
      `/api/threads/images?id=${threadSent(0)}&name=${encodeURIComponent("a fox 1.png")}`,
    ]);

    removeButton(1)?.click();
    expect(pins()).toEqual(["@image_2"]);
    vi.mocked(postChatImage).mockResolvedValueOnce(made("by night 1.png"));
    cardButton("Generate")?.click();
    await vi.waitFor(() => expect(postChatImage).toHaveBeenCalled());
    expect(vi.mocked(postChatImage).mock.calls[0][0].references).toEqual([{ pin: 2, image: "a fox 1.png" }]);
  });

  it("opens a reference's picture in the preview, a space's with the card's others, a thread's with the thread's", async () => {
    const stagePreview = {
      showFiles: vi.fn(),
      showChatImages: vi.fn(),
      showPictures: vi.fn(),
      closeIfShowing: vi.fn(() => false),
    };
    setup("suggesting", { stagePreview });
    vi.mocked(postChat).mockResolvedValueOnce(withReferences);
    await sendTurn();
    dropOnCard({ path: "art/owl.png" });
    const picture = (pin: number) =>
      [...(lastCard()?.querySelectorAll<HTMLElement>(".chat-image-ref") ?? [])]
        .find((box) => box.querySelector(".chat-image-ref-pin")?.textContent === `@image_${pin}`)
        ?.querySelector<HTMLImageElement>(".chat-image-ref-picture");

    picture(3)?.click();
    expect(stagePreview.showFiles).toHaveBeenCalledWith(["art/fox.png", "art/owl.png"], 1, "");
    picture(2)?.click();
    expect(stagePreview.showChatImages).toHaveBeenCalledWith(
      [{ thread: threadSent(0), name: "a fox 1.png" }],
      0,
      "",
      expect.any(Function),
    );
  });

  it("adds an image dropped from a tree or from the card itself, under a pin not used on it before", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(withReferences);
    await sendTurn();
    removeButton(2)?.click();
    expect(dropOnCard({ path: "art/owl.png" }).taken).toBe(true);
    expect(pins()).toEqual(["@image_1", "@image_3"]);
    // Only an image joins, and one already there doesn't join twice.
    expect(dropOnCard({ path: "notes/owl.md" }).taken).toBe(false);
    dropOnCard({ path: "art/owl.png" });
    expect(pins()).toEqual(["@image_1", "@image_3"]);

    vi.mocked(postChatImage).mockResolvedValueOnce(made("by night 1.png"));
    cardButton("Generate")?.click();
    await vi.waitFor(() => expect(tiles()).toHaveLength(1));
    dropOnCard({ thread: threadSent(0) as string, name: "by night 1.png" });
    expect(pins()).toEqual(["@image_1", "@image_3", "@image_4"]);
    dropOnCard({ thread: "e".repeat(32), name: "elsewhere 1.png" });
    expect(pins()).toHaveLength(3);
    expect(lastCard()?.querySelector(".inline-error")?.textContent).toBe(
      "An image from another thread goes in once it's saved to a folder.",
    );
  });

  it("says when the model picked takes fewer references than the card has", async () => {
    const picker = imagePicker("gemini/nano", false, { model: "Nano Banana", images: 1 });
    setup("suggesting", {
      chatPick: { ...testChatPick(), imageModel: () => picker },
    });
    vi.mocked(postChat).mockResolvedValueOnce(withReferences);
    await sendTurn();
    const note = () => lastCard()?.querySelector(".chat-image-note")?.textContent;
    expect(note()).toBe("Nano Banana takes 1 reference image, so @image_2 won't be sent.");
    picker.taking({ model: "Logo Maker", images: 0 });
    expect(note()).toBe("Logo Maker takes no reference images, so none will be sent.");
    picker.taking({ model: "Unknown", images: undefined });
    expect(note()).toBe("");
    picker.taking({ model: "Nano Banana", images: 1 });
    removeButton(2)?.click();
    expect(note()).toBe("");
  });

  it("offers the sizes the model picked lists, its own first, and sends the one picked", async () => {
    const picker = imagePicker("higgsfield/flux_2", false, { model: "FLUX.2", images: 1, resolutions: ["1k", "2k"] });
    const deps = setup("suggesting", {
      chatPick: { ...testChatPick(), imageModel: () => picker },
    });
    vi.mocked(postChat).mockResolvedValueOnce(withReferences);
    await sendTurn();
    const chip = () =>
      [...(lastCard()?.querySelectorAll<HTMLButtonElement>(".chat-image-chip") ?? [])].find((each) =>
        each.getAttribute("aria-label")?.startsWith("Resolution"),
      );
    expect(chip()?.getAttribute("aria-label")).toBe("Resolution: Default size");
    chip()?.click();
    const items = (vi.mocked(deps.contextMenu.open).mock.lastCall?.[0].items ?? []) as MenuItem[];
    expect(items.map((item) => item.label)).toEqual(["Default size", "1k", "2k"]);
    items[2].run?.({} as never, undefined);
    expect(chip()?.getAttribute("aria-label")).toBe("Resolution: 2k");

    // A model without that size takes the chip back to its own; one listing
    // none has no chip.
    picker.taking({ model: "Nano Banana 2 Lite", images: 1, resolutions: ["1k"] });
    expect(chip()?.getAttribute("aria-label")).toBe("Resolution: Default size");
    picker.taking({ model: "Soul 2", images: 1, resolutions: [] });
    expect(chip()?.hidden).toBe(true);

    picker.taking({ model: "FLUX.2", images: 1, resolutions: ["1k", "2k"] });
    chip()?.click();
    const again = (vi.mocked(deps.contextMenu.open).mock.lastCall?.[0].items ?? []) as MenuItem[];
    again[1].run?.({} as never, undefined);
    vi.mocked(postChatImage).mockResolvedValueOnce({
      image: { name: "fox 1.png", model: "higgsfield/flux_2", prompt: "p" },
      warnings: [],
    });
    cardButton("Generate")?.click();
    await vi.waitFor(() => expect(postChatImage).toHaveBeenCalled());
    expect(vi.mocked(postChatImage).mock.lastCall?.[0]).toMatchObject({ resolution: "1k" });
  });

  it("holds an empty slot for each image the prompt names that the card doesn't have, filled by a drop on it", async () => {
    vi.mocked(postChat).mockResolvedValueOnce({
      reply: "Add them on the card.",
      proposedImage: { prompt: "@image_2 worn by @image_1" },
    });
    await sendTurn();
    expect(slotPins()).toEqual(["@image_1", "@image_2"]);
    expect(slots()[0].textContent).toContain("Drop an image");

    dropOnCard({ path: "art/coat.png" }, slots()[1]);
    expect(pins()).toEqual(["@image_2"]);
    expect(slotPins()).toEqual(["@image_1"]);
    // In pin order, the slot before the image.
    const order = [...(lastCard()?.querySelectorAll(".chat-image-ref-pin") ?? [])].map((pin) => pin.textContent);
    expect(order).toEqual(["@image_1", "@image_2"]);

    dropOnCard({ path: "art/lina.png" });
    expect(pins()).toEqual(["@image_2", "@image_3"]);
    expect(slotPins()).toEqual(["@image_1"]);

    const field = promptField();
    if (!field) throw new Error("no prompt");
    field.value = "@image_2 at dusk";
    field.dispatchEvent(new Event("input"));
    expect(slots()).toEqual([]);

    vi.mocked(postChatImage).mockResolvedValueOnce(made("by night 1.png"));
    cardButton("Generate")?.click();
    await vi.waitFor(() => expect(postChatImage).toHaveBeenCalled());
    expect(vi.mocked(postChatImage).mock.calls[0][0].references).toEqual([
      { path: "art/coat.png", pin: 2 },
      { path: "art/lina.png", pin: 3 },
    ]);
  });

  it("drops the slots once the user skips", async () => {
    vi.mocked(postChat).mockResolvedValueOnce({ reply: "Here.", proposedImage: { prompt: "@image_1 at dusk" } });
    await sendTurn();
    expect(slotPins()).toEqual(["@image_1"]);
    cardButton("Skip")?.click();
    expect(slots()).toEqual([]);
  });

  it("keeps the references once the user doesn't generate", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(withReferences);
    await sendTurn();
    cardButton("Skip")?.click();
    expect(pins()).toEqual(["@image_1", "@image_2"]);
    expect(removeButton(1)).toBeNull();
    expect(dropOnCard({ path: "art/owl.png" }).taken).toBe(false);
    expect(pins()).toHaveLength(2);
  });

  it("develops a fresh image from white once its pixels load", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(proposal);
    await sendTurn();
    vi.mocked(postChatImage).mockResolvedValueOnce(made("a fox at dusk 1.png"));
    cardButton("Generate")?.click();
    await vi.waitFor(() => expect(tiles()).toHaveLength(1));
    const picture = tiles()[0].querySelector(".chat-image-picture") as HTMLImageElement;
    expect([...picture.classList]).toEqual(["chat-image-picture", "developing"]);
    picture.dispatchEvent(new Event("load"));
    expect(picture.classList.contains("loaded")).toBe(true);
    picture.dispatchEvent(new Event("animationend"));
    expect([...picture.classList]).toEqual(["chat-image-picture"]);
  });

  it("lays a Table thumbnail's hover bars over an image once it loads, asking its size at the first hover", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(proposal);
    await sendTurn();
    vi.mocked(postChatImage).mockResolvedValueOnce(made("a fox at dusk 1.png"));
    cardButton("Generate")?.click();
    await vi.waitFor(() => expect(tiles()).toHaveLength(1));
    const frame = tiles()[0].querySelector(".chat-image-frame") as HTMLElement;
    const picture = frame.querySelector(".chat-image-picture") as HTMLImageElement;
    expect(frame.querySelector(".thumbnail-hud")).toBeNull();

    Object.defineProperty(picture, "naturalWidth", { value: 1536 });
    Object.defineProperty(picture, "naturalHeight", { value: 2752 });
    picture.dispatchEvent(new Event("load"));
    expect(frame.classList.contains("is-sized")).toBe(true);
    expect(frame.style.getPropertyValue("--chat-image-width")).toBe("1536px");
    expect(frame.querySelector(".thumbnail-hud-dimensions")?.textContent).toBe("1536 × 2752 (9:16)");
    expect(frame.querySelector(".thumbnail-hud-bar.is-bottom")?.textContent).toBe("");

    frame.dispatchEvent(new Event("pointerenter"));
    frame.dispatchEvent(new Event("pointerenter"));
    await vi.waitFor(() => expect(frame.querySelector(".thumbnail-hud-bar.is-bottom")?.textContent).toBe("2.1 MB"));
    expect(chatImageSize).toHaveBeenCalledTimes(1);
    expect(chatImageSize).toHaveBeenCalledWith(threadSent(0), "a fox at dusk 1.png");
  });

  it("names the model under a fresh image, and leaves what it was made from to the card", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(withReferences);
    await sendTurn();
    vi.mocked(postChatImage).mockResolvedValueOnce({
      image: { ...made("by night 1.png").image, references: withReferences.proposedImage?.references },
      warnings: [],
    });
    expect(cardButton("Generate")?.matches(".btn.generate")).toBe(true);
    cardButton("Generate")?.click();
    await vi.waitFor(() => expect(tiles()).toHaveLength(1));
    expect(tiles()[0].querySelector(".chat-image-model")?.textContent).toBe("gemini/nano");
    expect(tiles()[0].textContent).not.toContain("Made from");
  });

  it("shows a clicked image over the open tab, the arrows stepping through every image the thread shows", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(withReferences);
    await sendTurn();
    vi.mocked(postChatImage).mockResolvedValueOnce(made("by night 1.png"));
    cardButton("Generate")?.click();
    await vi.waitFor(() => expect(tiles()).toHaveLength(1));
    vi.mocked(postChatImage).mockResolvedValueOnce(made("by night 2.png"));
    cardButton("Generate again")?.click();
    await vi.waitFor(() => expect(tiles()).toHaveLength(2));

    (tiles()[1].querySelector("img") as HTMLImageElement).click();
    const host = document.getElementById("pane-host") as HTMLElement;
    const box = host.querySelector<HTMLElement>(":scope > .stage-preview");
    const shownSrc = () => box?.querySelector(".file-preview-frame img")?.getAttribute("src");
    expect(shownSrc()).toBe(`/api/threads/images?id=${threadSent(0)}&name=${encodeURIComponent("by night 2.png")}`);
    expect(document.activeElement).toBe(box);
    // Named by its name, with no ⋮: the image is no file of a root.
    expect(box?.querySelector(".media-hud-name")?.textContent).toBe("by night 2.png");
    expect(box?.querySelector(".media-hud-more")).toBeNull();

    const press = (key: string) =>
      box?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    press("ArrowLeft");
    expect(shownSrc()).toBe(`/api/threads/images?id=${threadSent(0)}&name=${encodeURIComponent("by night 1.png")}`);
    // Dragged out of the preview, it is the thread's own image.
    const { event, written } = fakeDrag("dragstart");
    box?.querySelector(".file-preview-frame img")?.dispatchEvent(event);
    expect(JSON.parse(written.get(CHAT_IMAGE_DRAG_TYPE) ?? "")).toEqual({
      thread: threadSent(0),
      name: "by night 1.png",
    });

    press("Escape");
    expect(box?.querySelector<HTMLElement>(".file-preview")?.hidden).toBe(true);
    expect(document.activeElement).not.toBe(box);
  });

  it("closes the preview at a click on the image it shows, and shows another image clicked instead", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(withReferences);
    await sendTurn();
    vi.mocked(postChatImage).mockResolvedValueOnce(made("by night 1.png"));
    cardButton("Generate")?.click();
    await vi.waitFor(() => expect(tiles()).toHaveLength(1));
    vi.mocked(postChatImage).mockResolvedValueOnce(made("by night 2.png"));
    cardButton("Generate again")?.click();
    await vi.waitFor(() => expect(tiles()).toHaveLength(2));
    const box = document.querySelector<HTMLElement>("#pane-host > .stage-preview");
    // One view to each kind of file, a thread's images and a space's entries.
    const shownView = () => box?.querySelector<HTMLElement>(".file-preview:not([hidden])");
    const open = () => shownView() != null;
    const shownName = () => shownView()?.querySelector(".media-hud-name")?.textContent;
    const click = (at: number) => (tiles()[at].querySelector("img") as HTMLImageElement).click();

    click(0);
    expect([open(), shownName()]).toEqual([true, "by night 1.png"]);
    click(1);
    expect([open(), shownName()]).toEqual([true, "by night 2.png"]);
    click(1);
    expect(open()).toBe(false);
    click(1);
    expect([open(), shownName()]).toEqual([true, "by night 2.png"]);
    // Stepped to another image, the preview closes at a click on that one.
    box?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    click(0);
    expect(open()).toBe(false);

    // A card's reference from the space closes the same way.
    const reference = () => lastCard()?.querySelector<HTMLImageElement>(".chat-image-ref-picture");
    reference()?.click();
    expect([open(), shownName()]).toEqual([true, "fox.png"]);
    reference()?.click();
    expect(open()).toBe(false);
  });

  it("reopens a card with its images and their copies, and nothing to generate", async () => {
    const latest = kept("a", "Fox");
    vi.mocked(fetchThreads).mockResolvedValue([latest]);
    const image = { name: "fox 1.png", model: "gemini/nano", prompt: "a fox", saved: ["art/fox 1.png"] };
    vi.mocked(fetchThread).mockResolvedValue({
      thread: latest,
      entries: [
        { kind: "asked", text: "a fox?" },
        { kind: "answered", reply: "Here." },
        { kind: "card", text: ["Generated 1 image."], images: [image] },
        { kind: "card", text: ["No image generated."] },
      ],
    });
    setup();
    await vi.waitFor(() => expect(document.querySelector(".chat-image")).not.toBeNull());
    const reopened = document.querySelector(".chat-image-card") as HTMLElement;
    expect(reopened.firstElementChild?.textContent).toBe("Generated 1 image.");
    expect(reopened.querySelector("img")?.getAttribute("src")).toBe(
      `/api/threads/images?id=${latest.id}&name=${encodeURIComponent("fox 1.png")}`,
    );
    expect(reopened.querySelector(".chat-image-copies")?.textContent).toBe("Saved as:art/fox 1.png");
    expect(reopened.querySelector(".chat-image-picture")?.classList.contains("developing")).toBe(false);
    expect(reopened.querySelectorAll("button")).toHaveLength(0);
    expect(lastCard()?.textContent).toBe("No image generated.");
  });
});

describe("links in a reply", () => {
  // The space as its listing has it, a scope opening over `story`.
  const listing = {
    files: ["note.md", "story/act.fountain", "projects/a.md"],
    folders: ["story", "projects"],
    scopes: ["story"],
  };
  const scopes = { has: (folder: string) => folder === "story" };
  // Each written as the assistant is handed it to copy.
  const link = (path: string, folder = false) => wikilinkFromRoot(parseRootedPath(path), scopes, folder);
  const replyLinks = () => [...document.querySelectorAll<HTMLElement>("#chat-messages .chat-message.assistant a")];

  beforeEach(async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => Response.json(String(url).startsWith("/api/space/paths") ? listing : [])),
    );
    await refreshSpaceTree();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("links each file the assistant copies a link for, read as from the space root, a scope's and a folder's too", async () => {
    const links = [link("note.md"), link("story/act.fountain"), link("projects/a.md"), link("projects", true)];
    vi.mocked(postChat).mockResolvedValueOnce({ reply: `See ${links.join(", ")} and [[elsewhere]].` });
    await sendTurn();

    expect(replyLinks().map((anchor) => [anchor.textContent, anchor.dataset.spacePath])).toEqual([
      ["note", "note.md"],
      ["act", "story/act.fountain"],
      ["a", "projects/a.md"],
      ["projects", "projects/"],
    ]);
    expect(document.querySelector(".chat-message.assistant .wikilink-unresolved")?.textContent).toBe("elsewhere");
  });

  it("puts a link's menu above the text menu's on a right-click, a folder link's as the folder's", async () => {
    const deps = setup();
    const textMenu = installTextMenu(deps.contextMenu);
    vi.mocked(postChat).mockResolvedValueOnce({ reply: `See ${link("note.md")} and ${link("projects", true)}.` });
    await sendTurn();
    const [file, folder] = replyLinks();

    const rightClick = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 3, clientY: 4 });
    file.dispatchEvent(rightClick);
    expect(rightClick.defaultPrevented).toBe(true);
    expect(deps.contextMenu.open).toHaveBeenLastCalledWith(
      expect.objectContaining({ menu: CHAT_LINK_MENU, arg: { file: "note.md" }, at: { x: 3, y: 4 } }),
    );
    folder.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(deps.contextMenu.open).toHaveBeenLastCalledWith(
      expect.objectContaining({ menu: CHAT_LINK_MENU, arg: { folder: "projects" } }),
    );
    textMenu.dispose();
  });

  it("puts an embedded image's menu above the text menu's on a right-click", async () => {
    const deps = setup();
    const textMenu = installTextMenu(deps.contextMenu);
    vi.mocked(postChat).mockResolvedValueOnce({ reply: "Here: ![Cover](projects/cover.png)" });
    await sendTurn();

    const image = document.querySelector(".chat-message.assistant img") as HTMLImageElement;
    image.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(deps.contextMenu.open).toHaveBeenLastCalledWith(
      expect.objectContaining({ menu: EMBEDDED_IMAGE_MENU, arg: { file: "projects/cover.png" } }),
    );
    textMenu.dispose();
  });

  it("opens a link in a new tab on a click, and shows its file while the pointer rests on it", async () => {
    const deps = setup();
    vi.mocked(postChat).mockResolvedValueOnce({ reply: `See ${link("note.md")}.` });
    await sendTurn();
    const [anchor] = replyLinks();

    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    anchor.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(deps.tabs.openEntry).toHaveBeenCalledWith("note.md", { place: "tab" });
    anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true, altKey: true }));
    expect(deps.tabs.openEntry).toHaveBeenLastCalledWith("note.md", { place: "side" });

    for (const type of ["pointerover", "pointermove"]) {
      anchor.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse" }));
    }
    await vi.waitFor(() => expect(document.querySelector(".link-preview .editor-reading-content")).not.toBeNull());
    expect(deps.loadFile).toHaveBeenCalledWith("note.md");
    expect(document.querySelector("#right-sidebar-chat > .link-preview-veil")?.classList.contains("is-shown")).toBe(
      true,
    );
    document.querySelector<HTMLButtonElement>(".link-preview .preview-open")?.click();
    expect(deps.tabs.openEntry).toHaveBeenLastCalledWith("note.md", { place: "tab" });
  });
});
