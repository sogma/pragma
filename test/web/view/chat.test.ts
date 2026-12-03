// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatLogResponse, ChatMode, ChatResponse, ChatSummary } from "../../../src/protocol/api.ts";
import { parseRootedPath } from "../../../src/protocol/rootedPath.ts";
import { SetupError } from "../../../src/protocol/setupNeed.ts";
import { wikilinkFromRoot } from "../../../src/protocol/wikilink.ts";
import {
  type FileResponse,
  fetchChat,
  fetchChats,
  postChat,
  postChatImage,
  postChatRecord,
  postCreateEntry,
  postDeleteChat,
  postRenameChat,
  postSaveChatImage,
  putFile,
  SaveConflictError,
} from "../../../web/core/apiClient.ts";
import type { ChatScreen } from "../../../web/core/chatContext.ts";
import { CHAT_IMAGE_DRAG_TYPE, DRAGGED_ENTRY_TYPE, noteDragInFlight } from "../../../web/core/paths.ts";
import { refresh as refreshSpaceTree } from "../../../web/core/spaceTree.ts";
import type { ProposalOutcome } from "../../../web/editProposal.ts";
import { installTextMenu } from "../../../web/lib/textMenu.ts";
import type { ImageModelPick } from "../../../web/services/chatImageCards.ts";
import { saveChatImageCopy } from "../../../web/services/chatImageCopies.ts";
import { type ConfirmOptions, createDialogService } from "../../../web/services/dialog.ts";
import { createFormats } from "../../../web/services/formats.ts";
import type { MenuContribution, MenuItem } from "../../../web/services/menus.ts";
import { CHAT_LINK_MENU, CHAT_ROW_MENU, type Chat, type ChatDeps, wireChat } from "../../../web/view/chat.ts";
import { fakeDrag } from "../support/drag.ts";

// jsdom has no scrollIntoView, which an image card's new tile calls.
Element.prototype.scrollIntoView ??= () => {};

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  postChat: vi.fn(async () => ({ reply: "Noted." })),
  postCreateEntry: vi.fn(),
  putFile: vi.fn(),
  fetchChats: vi.fn(async () => []),
  fetchChat: vi.fn(),
  postChatRecord: vi.fn(async () => {}),
  postRenameChat: vi.fn(async () => {}),
  postDeleteChat: vi.fn(async () => {}),
  postChatImage: vi.fn(),
  postSaveChatImage: vi.fn(),
}));

// The menus the chat registers, by id.
let menus: Map<string, MenuContribution>;

// What the writer sees, as a test sets it, and the chat following it.
let screen: ChatScreen;
let chat: Chat;

// An image card's model picker as the composer's hands one over: the pick a
// Generate sends, whether it must wait for one, and the model it names.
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

// The composer as web/index.html has it, trimmed to what the module reads,
// wired for a turn sent in `mode`.
function setup(mode: ChatMode = "suggesting", overrides: Partial<ChatDeps> = {}) {
  document.body.innerHTML = `
    <section id="assistant-chat">
      <div id="chat-messages"></div>
      <div id="chat-typing" hidden></div>
      <form id="chat-form">
        <textarea id="chat-input"></textarea>
        <div class="chat-composer-toolbar">
          <button id="chat-model-button" type="button"></button>
          <button id="chat-send" type="submit" disabled></button>
        </div>
      </form>
    </section>
    <div id="pane-host"></div>`;
  screen = { focused: { view: "none" }, scopes: { focused: undefined, shown: [] } };
  const deps: ChatDeps = {
    chatPick: { request: () => ({ model: "", effort: "high", mode }), imageModel: () => imagePicker() },
    screen: () => screen,
    flushPendingSave: async () => {},
    proposeEdit: () => undefined,
    revealCreatedEntry: vi.fn(async () => {}),
    tabs: {
      openSpacePath: vi.fn(async () => {}),
      openEntry: vi.fn(async () => {}),
      openFolder: vi.fn(async () => {}),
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
    imageStage: () => ({ host: document.getElementById("pane-host") as HTMLElement, context: "art" }),
    ...overrides,
  };
  chat = wireChat(deps);
  return deps;
}

beforeEach(() => {
  menus = new Map();
  vi.mocked(postChat).mockClear();
  vi.mocked(postCreateEntry).mockReset();
  vi.mocked(putFile).mockReset();
  vi.mocked(fetchChats).mockReset().mockResolvedValue([]);
  vi.mocked(fetchChat).mockReset();
  vi.mocked(postChatRecord).mockClear();
  vi.mocked(postRenameChat).mockClear();
  vi.mocked(postDeleteChat).mockClear();
  vi.mocked(postChatImage).mockReset();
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

describe("a reply's copy button", () => {
  const writeText = vi.fn(async (_text: string) => {});

  beforeEach(() => {
    writeText.mockClear();
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });

  it("copies the reply's Markdown as the copilot wrote it, its code blocks keeping their own", async () => {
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

  it("is on the copilot's replies only, not the writer's turns or a turn without a reply", async () => {
    vi.mocked(postChat).mockResolvedValueOnce({ reply: "", unanswered: { reason: "empty" } });
    await sendTurn();

    expect(document.querySelectorAll("#chat-messages .chat-message.user")).toHaveLength(1);
    expect(document.querySelector("#chat-messages .chat-reply-copy")).toBeNull();
  });
});

// The last card's text, and its one button, if it still has one.
const lastCard = () => [...document.querySelectorAll<HTMLElement>("#chat-messages .chat-message.confirm")].at(-1);
const cardLabel = () => lastCard()?.firstElementChild?.textContent;
const cardButton = (label: string) =>
  [...(lastCard()?.querySelectorAll("button") ?? [])].find((button) => button.textContent === label);

async function sendTurn(): Promise<void> {
  type("go");
  press({});
  await vi.waitFor(() => expect(input().disabled).toBe(false));
}

const allApplied = (count: number): ProposalOutcome => ({ accepted: count, rejected: 0, dropped: 0, replaced: false });

describe("a turn in Editing", () => {
  it("creates the copilot's new file at once, and Undo moves it to the Trash", async () => {
    const deps = setup("editing");
    vi.mocked(postChat).mockResolvedValueOnce({
      reply: "Made it.",
      changes: [{ kind: "create", parentPath: "notes", name: "aria.md", type: "file", content: "# Aria\n" }],
    });
    vi.mocked(postCreateEntry).mockResolvedValueOnce({ path: "notes/aria.md", type: "file" });

    await sendTurn();
    expect(postCreateEntry).toHaveBeenCalledWith("notes", "aria.md", "file", "# Aria\n");
    expect(deps.revealCreatedEntry).toHaveBeenCalledWith({ path: "notes/aria.md", type: "file" });
    expect(cardLabel()).toBe("Created notes/aria.md.");

    cardButton("Undo")?.click();
    await vi.waitFor(() => expect(cardLabel()).toBe("Moved notes/aria.md to the Trash."));
    expect(deps.trashEntry).toHaveBeenCalledWith("notes/aria.md");
    expect(cardButton("Undo")).toBeUndefined();
  });

  it("keeps Undo when the writer won't let the move to the Trash unpublish the page", async () => {
    const deps = setup("editing", { trashEntry: vi.fn(async () => undefined) });
    vi.mocked(postChat).mockResolvedValueOnce({
      reply: "Made it.",
      changes: [{ kind: "create", parentPath: "site", name: "aria.md", type: "file", content: "# Aria\n" }],
    });
    vi.mocked(postCreateEntry).mockResolvedValueOnce({ path: "site/aria.md", type: "file" });

    await sendTurn();
    cardButton("Undo")?.click();
    await vi.waitFor(() => expect(deps.trashEntry).toHaveBeenCalledWith("site/aria.md"));
    await vi.waitFor(() => expect(cardButton("Undo")?.disabled).toBe(false));
    expect(cardLabel()).toBe("Created site/aria.md.");
  });

  it("says when an unpublish the move set off is still queued", async () => {
    const note = "1 published document couldn't be unpublished yet. It remains queued for later.";
    setup("editing", { trashEntry: vi.fn(async () => ({ unpublishNote: note })) });
    vi.mocked(postChat).mockResolvedValueOnce({
      reply: "Made it.",
      changes: [{ kind: "create", parentPath: "site", name: "aria.md", type: "file", content: "# Aria\n" }],
    });
    vi.mocked(postCreateEntry).mockResolvedValueOnce({ path: "site/aria.md", type: "file" });

    await sendTurn();
    cardButton("Undo")?.click();
    await vi.waitFor(() => expect(cardLabel()).toBe(`Moved site/aria.md to the Trash. ${note}`));
  });

  it("writes an edit to a file that isn't open on the revision it was read at, and Undo writes it back", async () => {
    setup("editing");
    vi.mocked(postChat).mockResolvedValueOnce({
      reply: "Fixed.",
      changes: [{ kind: "edit", path: "b.md", before: "old\n", newContent: "new\n", revision: "r1" }],
    });
    vi.mocked(putFile).mockResolvedValueOnce({ revision: "r2" }).mockResolvedValueOnce({ revision: "r3" });

    await sendTurn();
    expect(putFile).toHaveBeenCalledWith("b.md", "new\n", "r1", { source: "copilot" });
    expect(cardLabel()).toBe("Edited b.md.");

    // The writer's own undo, so History names it theirs.
    cardButton("Undo")?.click();
    await vi.waitFor(() => expect(cardLabel()).toBe("Undid the edit to b.md."));
    expect(putFile).toHaveBeenLastCalledWith("b.md", "old\n", "r2");
  });

  it("leaves a file changed since alone, both when applying and when undoing", async () => {
    setup("editing");
    const conflict = () => new SaveConflictError("Changed on disk", 409);
    vi.mocked(postChat).mockResolvedValueOnce({
      reply: "Fixed.",
      changes: [{ kind: "edit", path: "b.md", before: "old\n", newContent: "new\n", revision: "r1" }],
    });
    vi.mocked(putFile).mockRejectedValueOnce(conflict());
    await sendTurn();
    const failure = [...document.querySelectorAll("#chat-messages .inline-error")].at(-1);
    expect(failure?.textContent).toBe("The edit to b.md wasn't applied: it changed after the copilot read it.");

    vi.mocked(postChat).mockResolvedValueOnce({
      reply: "Fixed.",
      changes: [{ kind: "edit", path: "b.md", before: "old\n", newContent: "new\n", revision: "r1" }],
    });
    vi.mocked(putFile).mockResolvedValueOnce({ revision: "r2" }).mockRejectedValueOnce(conflict());
    await sendTurn();
    cardButton("Undo")?.click();
    await vi.waitFor(() => expect(cardLabel()).toBe("Not undone: b.md has changed since this edit."));
  });

  it("applies an edit to the open document at once, and Undo applies its reverse", async () => {
    const proposeEdit = vi.fn<ChatDeps["proposeEdit"]>((_edit, onSettled, apply) => {
      if (apply) onSettled(allApplied(2));
      return 2;
    });
    setup("editing", { proposeEdit });
    const edit = { path: "a.md", before: "one\n", newContent: "two\n", revision: "r" };
    vi.mocked(postChat).mockResolvedValueOnce({ reply: "Done.", changes: [{ kind: "edit", ...edit }] });

    await sendTurn();
    expect(proposeEdit).toHaveBeenCalledWith(edit, expect.any(Function), true);
    expect(cardLabel()).toBe("Applied 2 changes to a.md.");

    cardButton("Undo")?.click();
    await vi.waitFor(() => expect(cardLabel()).toBe("Undid the changes to a.md."));
    expect(proposeEdit).toHaveBeenLastCalledWith(
      { path: "a.md", before: "two\n", newContent: "one\n", revision: "r" },
      expect.any(Function),
      true,
    );
  });
});

describe("a turn that changes several files", () => {
  const changes: NonNullable<ChatResponse["changes"]> = [
    { kind: "create", parentPath: "cast", name: "mara.md", type: "file", content: "# Mara\n" },
    { kind: "edit", path: "outline.md", before: "# Outline\n", newContent: "# Outline\n\n[[mara]]\n", revision: "r1" },
  ];
  const cardLabels = () =>
    [...document.querySelectorAll("#chat-messages .chat-message.confirm")].map(
      (card) => card.firstElementChild?.textContent,
    );

  it("shows a card for each change, in the order given", async () => {
    vi.mocked(postChat).mockResolvedValueOnce({ reply: "Here they are.", changes });
    await sendTurn();
    expect(cardLabels()).toEqual(["Create file cast/mara.md?", "Apply this edit to outline.md?"]);
    expect(postCreateEntry).not.toHaveBeenCalled();
    expect(putFile).not.toHaveBeenCalled();
  });

  it("in Editing applies each in the order given, opening none of them", async () => {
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
    expect(putFile).toHaveBeenCalledWith("outline.md", "# Outline\n\n[[mara]]\n", "r1", { source: "copilot" });
    expect(cardLabels()).toEqual(["Created cast/mara.md.", "Edited outline.md."]);
    expect(deps.revealCreatedEntry).not.toHaveBeenCalled();
    expect(deps.tabs.openSpacePath).not.toHaveBeenCalled();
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
      [{ reason: "stepLimit", steps: 20 }, "The copilot stopped after 20 steps without answering."],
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
    expect(cardLabel()).toBe("Created notes/card.md.");
  });
});

describe("a turn in Suggesting", () => {
  it("writes nothing until the writer applies it", async () => {
    vi.mocked(postChat).mockResolvedValueOnce({
      reply: "Here's a fix.",
      changes: [{ kind: "edit", path: "b.md", before: "old\n", newContent: "new\n", revision: "r1" }],
    });

    await sendTurn();
    expect(putFile).not.toHaveBeenCalled();
    expect(cardLabel()).toBe("Apply this edit to b.md?");

    vi.mocked(putFile).mockResolvedValueOnce({ revision: "r2" });
    cardButton("Apply")?.click();
    await vi.waitFor(() => expect(cardLabel()).toBe("Applied edit to b.md."));
    expect(putFile).toHaveBeenCalledWith("b.md", "new\n", "r1", { source: "copilot" });
  });

  it("draws the edit over a file changed since the copilot read it, rather than writing over the change", async () => {
    // Off screen when the reply lands, on screen once Apply opens it.
    let open = false;
    let settled: ((outcome: ProposalOutcome) => void) | undefined;
    const proposeEdit = vi.fn<ChatDeps["proposeEdit"]>((_edit, onSettled) => {
      if (!open) return undefined;
      settled = onSettled;
      return 2;
    });
    const deps = setup("suggesting", { proposeEdit });
    vi.mocked(deps.tabs.openSpacePath).mockImplementation(async () => {
      open = true;
    });
    const edit = { path: "b.md", before: "old\n", newContent: "new\n", revision: "r1" };
    vi.mocked(postChat).mockResolvedValueOnce({ reply: "Here's a fix.", changes: [{ kind: "edit", ...edit }] });
    await sendTurn();

    vi.mocked(putFile).mockRejectedValueOnce(new SaveConflictError("Changed on disk", 409));
    cardButton("Apply")?.click();
    await vi.waitFor(() =>
      expect(cardLabel()).toBe("b.md changed since the copilot read it: 2 proposed changes shown in the editor."),
    );
    expect(deps.tabs.openSpacePath).toHaveBeenCalledWith("b.md");
    expect(proposeEdit).toHaveBeenLastCalledWith(edit, expect.any(Function));
    expect(lastCard()?.querySelector(".diff")).toBeNull();
    expect(cardButton("Apply")).toBeUndefined();

    settled?.(allApplied(2));
    expect(cardLabel()).toBe("Applied the proposed changes to b.md.");
  });

  it("leaves a Flow changed since unopened and unwritten, for the copilot to redo", async () => {
    const deps = setup();
    vi.mocked(postChat).mockResolvedValueOnce({
      reply: "Here's a fix.",
      changes: [{ kind: "edit", path: "story.flow.html", before: "old\n", newContent: "new\n", revision: "r1" }],
    });
    await sendTurn();

    vi.mocked(putFile).mockRejectedValueOnce(new SaveConflictError("Changed on disk", 409));
    cardButton("Apply")?.click();
    await vi.waitFor(() =>
      expect(cardLabel()).toBe("story.flow.html changed since the copilot read it, so the edit wasn't applied."),
    );
    expect(deps.tabs.openSpacePath).not.toHaveBeenCalled();
    expect(postChatRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({
        note: `(Your edit to "story.flow.html" wasn't applied: it changed after you read it.)`,
      }),
    );
  });
});

describe("a turn about the screen", () => {
  it("sends the tab the other group shows along with the focused one", async () => {
    screen = { ...screen, focused: { view: "document", path: "a.md" }, beside: { view: "flow", path: "b.flow.html" } };
    await sendTurn();
    expect(vi.mocked(postChat).mock.calls[0]?.[0]).toEqual({ view: "document", path: "a.md" });
    expect(vi.mocked(postChat).mock.calls[0]?.[3]).toEqual({ view: "flow", path: "b.flow.html" });
  });

  it("draws an edit to another document on screen in its editor, not in a card", async () => {
    const proposeEdit = vi.fn<ChatDeps["proposeEdit"]>(() => 2);
    setup("suggesting", { proposeEdit });
    const edit = { path: "b.md", before: "old\n", newContent: "new\n", revision: "r1" };
    vi.mocked(postChat).mockResolvedValueOnce({ reply: "Here's a fix.", changes: [{ kind: "edit", ...edit }] });

    await sendTurn();
    expect(proposeEdit).toHaveBeenCalledWith(edit, expect.any(Function));
    expect(cardLabel()).toBe("2 proposed changes to b.md, shown in the editor.");
    expect(cardButton("Apply")).toBeUndefined();
  });

  it("says under the reply which images the copilot looked at", async () => {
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

  it("says how many of a gallery's images the copilot looked at, and in which folder", async () => {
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
const scopeName = () => document.querySelector(".chat-scope-name")?.textContent;
const switchButton = () => document.querySelector(".chat-scope-switch") as HTMLButtonElement;
const newChatButton = () => document.querySelector(".chat-new") as HTMLButtonElement;
const chatSent = (call: number) => vi.mocked(postChat).mock.calls[call]?.[1].chat;

describe("a chat per scope", () => {
  it("keeps a scope's chat while it is on screen, and follows the focused tab once it leaves", async () => {
    expect(scopeName()).toBe("Space");
    look("projects/a", "projects/a");
    expect(scopeName()).toBe("a");
    await say("about a");

    look("projects/b", "projects/a", "projects/b");
    expect(scopeName()).toBe("a");
    expect(transcript()).toEqual(["about a", "Noted."]);
    expect(switchButton().hidden).toBe(false);
    expect(switchButton().textContent).toBe("b");
    expect(switchButton().getAttribute("aria-label")).toBe("Switch to b");

    look("projects/b", "projects/b");
    expect(scopeName()).toBe("b");
    expect(transcript()).toEqual([]);
    expect(switchButton().hidden).toBe(true);

    look("projects/a", "projects/a");
    expect(transcript()).toEqual(["about a", "Noted."]);
  });

  it("keeps the chat showing while the focused tab is in no scope", () => {
    look("projects/a", "projects/a");
    look(undefined);
    expect(scopeName()).toBe("a");
    expect(switchButton().hidden).toBe(true);
  });

  it("sends each turn by its own chat and scope, never the conversation", async () => {
    look("projects/a", "projects/a");
    await say("about a");
    look("projects/b", "projects/b");
    await say("about b");
    look("projects/a", "projects/a");
    await say("more on a");

    const sent = vi.mocked(postChat).mock.calls.map(([, turn]) => turn);
    expect(sent.map(({ scope, message }) => [scope, message])).toEqual([
      ["projects/a", "about a"],
      ["projects/b", "about b"],
      ["projects/a", "more on a"],
    ]);
    expect(sent[0].chat).toMatch(/^[0-9a-f]{32}$/);
    expect(sent[2].chat).toBe(sent[0].chat);
    expect(sent[1].chat).not.toBe(sent[0].chat);
  });

  it("offers the other group's scope while the focus is on the chat's own side", () => {
    look("projects/a", "projects/a", "projects/b");
    expect(scopeName()).toBe("a");
    expect(switchButton().hidden).toBe(false);
    expect(switchButton().getAttribute("aria-label")).toBe("Switch to b");

    switchButton().click();
    expect(scopeName()).toBe("b");
    expect(switchButton().getAttribute("aria-label")).toBe("Switch to a");
  });

  it("switches to the focused tab's chat on request, and keeps it while its scope is on screen", () => {
    look("projects/a", "projects/a");
    look("projects/b", "projects/a", "projects/b");
    switchButton().click();
    expect(scopeName()).toBe("b");
    expect(switchButton().hidden).toBe(false);
    expect(switchButton().textContent).toBe("a");

    look("projects/a", "projects/a", "projects/b");
    expect(scopeName()).toBe("b");
    expect(switchButton().textContent).toBe("a");
    expect(switchButton().getAttribute("aria-label")).toBe("Switch to a");
  });

  it("starts the scope's chat over with New chat, offered once there is something to clear", async () => {
    look("projects/a", "projects/a");
    expect(newChatButton().disabled).toBe(true);
    await say("about a");
    expect(newChatButton().disabled).toBe(false);

    newChatButton().click();
    expect(transcript()).toEqual([]);
    expect(newChatButton().disabled).toBe(true);
    await say("again");
    expect(chatSent(1)).not.toBe(chatSent(0));
  });

  it("shows the typing dots while a reply is on its way, over the chat it will land in only", async () => {
    let reply: (response: ChatResponse) => void = () => {};
    vi.mocked(postChat).mockImplementationOnce(() => new Promise((resolve) => (reply = resolve)));
    const dots = () => document.querySelector("#chat-typing") as HTMLElement;

    look("projects/a", "projects/a");
    expect(dots().hidden).toBe(true);
    type("about a");
    press({});
    expect(dots().hidden).toBe(false);
    expect(transcript()).toEqual(["about a"]);

    look("projects/b", "projects/b");
    expect(dots().hidden).toBe(true);
    look("projects/a", "projects/a");
    expect(dots().hidden).toBe(false);

    await vi.waitFor(() => expect(postChat).toHaveBeenCalledTimes(1));
    reply({ reply: "Noted." });
    await vi.waitFor(() => expect(input().disabled).toBe(false));
    expect(dots().hidden).toBe(true);
    expect(transcript()).toEqual(["about a", "Noted."]);
  });

  it("lands a reply, and what the writer decides in the editor, in the chat the turn was sent from", async () => {
    let settle: (outcome: ProposalOutcome) => void = () => {};
    setup("suggesting", {
      proposeEdit: (_edit, onSettled) => {
        settle = onSettled;
        return 1;
      },
    });
    let reply: (response: ChatResponse) => void = () => {};
    vi.mocked(postChat).mockImplementationOnce(() => new Promise((resolve) => (reply = resolve)));
    const edit = { path: "projects/a/x.md", before: "a\n", newContent: "b\n", revision: "r" };

    look("projects/a", "projects/a");
    type("tighten it");
    press({});
    await vi.waitFor(() => expect(postChat).toHaveBeenCalledTimes(1));
    look("projects/b", "projects/b");
    reply({ reply: "Tightened.", changes: [{ kind: "edit", ...edit }] });
    await vi.waitFor(() => expect(input().disabled).toBe(false));
    expect(transcript()).toEqual([]);

    settle(allApplied(1));
    look("projects/a", "projects/a");
    expect(transcript()).toEqual(["tighten it", "Tightened.", "Applied the proposed changes to projects/a/x.md."]);
    await say("thanks");
    // Kept in the chat the turn was sent from, before its next turn.
    const [shown, decided] = vi.mocked(postChatRecord).mock.calls.map(([record]) => record);
    expect(decided).toEqual({
      id: chatSent(0),
      card: { id: shown.card?.id, text: ["Applied the proposed changes to ", { path: "projects/a/x.md", after: "." }] },
      note: '(The writer accepted every proposed change to "projects/a/x.md".)',
    });
    expect(chatSent(1)).toBe(chatSent(0));
    expect(vi.mocked(postChatRecord).mock.invocationCallOrder[1]).toBeLessThan(
      vi.mocked(postChat).mock.invocationCallOrder[1],
    );
  });
});

// A kept chat as the list has it, last used `daysAgo` days back.
function kept(id: string, title: string, scope = "", daysAgo = 0): ChatSummary {
  const updated = Date.now() - daysAgo * 24 * 60 * 60 * 1000;
  return { id: id.repeat(32).slice(0, 32), scope, title, created: updated, updated };
}

const recentRows = () => [...document.querySelectorAll<HTMLElement>(".chat-recent-title")].map((el) => el.textContent);
const cardButtons = () => document.querySelectorAll("#chat-messages .chat-message.confirm button");

describe("a kept chat", () => {
  it("keeps a pending card's words as not decided, then its outcome in their place", async () => {
    vi.mocked(postChat).mockResolvedValueOnce({
      reply: "Here's a fix.",
      changes: [{ kind: "edit", path: "b.md", before: "old\n", newContent: "new\n", revision: "r1" }],
    });
    await sendTurn();
    vi.mocked(putFile).mockResolvedValueOnce({ revision: "r2" });
    cardButton("Apply")?.click();
    await vi.waitFor(() => expect(postChatRecord).toHaveBeenCalledTimes(2));

    const [asked, applied] = vi.mocked(postChatRecord).mock.calls.map(([record]) => record);
    expect(asked).toEqual({
      id: chatSent(0),
      card: { id: expect.any(String), text: ["Apply this edit to ", { path: "b.md", after: "?" }, " Not decided."] },
    });
    expect(applied.card).toEqual({ id: asked.card?.id, text: ["Applied edit to ", { path: "b.md", after: "." }] });
    expect(applied.note).toContain('"b.md" is now saved with the new contents');
  });

  it("reopens the scope's latest chat as it was left, each card in its last words with no buttons", async () => {
    const latest = kept("a", "Act two");
    vi.mocked(fetchChats).mockResolvedValue([latest, kept("b", "Older", "", 3), kept("c", "Elsewhere", "notes")]);
    const log: ChatLogResponse = {
      chat: latest,
      entries: [
        { kind: "asked", text: "make it" },
        { kind: "answered", reply: "Proposed.", lookedAt: ["logo.png"] },
        { kind: "card", text: ["Create file ", { path: "a.md", after: "?" }, " Not decided."] },
        { kind: "failed", message: "No model selected.", need: { kind: "defaultModel", output: "text" } },
        { kind: "card", text: ["It failed."], failure: true },
      ],
    };
    vi.mocked(fetchChat).mockResolvedValue(log);
    setup();

    await vi.waitFor(() =>
      expect(transcript()).toEqual(["make it", "Proposed.", "Looked at:logo.png", "Create file a.md? Not decided."]),
    );
    expect(fetchChat).toHaveBeenCalledWith(latest.id);
    expect(cardButtons()).toHaveLength(0);
    const failures = [...document.querySelectorAll("#chat-messages .inline-error")].map((el) => el.textContent);
    expect(failures).toEqual(["No model selected.Go to AI Models settings", "It failed."]);

    await say("more");
    expect(chatSent(0)).toBe(latest.id);
  });

  it("leaves a scope's first chat alone once the writer has sent from it", async () => {
    let list: (chats: ChatSummary[]) => void = () => {};
    vi.mocked(fetchChats).mockImplementation(() => new Promise((resolve) => (list = resolve)));
    setup();
    await say("first");
    list([kept("a", "Act two")]);
    await vi.waitFor(() => expect(fetchChats).toHaveBeenCalled());
    expect(fetchChat).not.toHaveBeenCalled();
    expect(transcript()).toEqual(["first", "Noted."]);
  });

  it("lists the scope's latest chats in an empty chat, the rest behind Show all", async () => {
    const chats = ["1", "2", "3", "4", "5", "6"].map((id) => kept(id, `Chat ${id}`));
    vi.mocked(fetchChats).mockResolvedValue([...chats, kept("7", "Elsewhere", "notes")]);
    vi.mocked(fetchChat).mockImplementation(async (id) => ({
      chat: chats.find((chat) => chat.id === id) ?? chats[0],
      entries: [{ kind: "asked", text: `said in ${id.slice(0, 1)}` }],
    }));
    setup();
    await vi.waitFor(() => expect(transcript()).toEqual(["said in 1"]));
    expect(recentRows()).toEqual([]);

    newChatButton().click();
    expect(recentRows()).toEqual(["Chat 1", "Chat 2", "Chat 3", "Chat 4", "Chat 5"]);
    expect(document.querySelector(".chat-recent-all")?.textContent).toBe("Show all");

    document.querySelectorAll<HTMLElement>(".chat-recent-row")[2]?.click();
    await vi.waitFor(() => expect(transcript()).toEqual(["said in 3"]));
    expect(recentRows()).toEqual([]);
  });

  it("lists the scope's chats by day under the Chats button, the open one checked", async () => {
    const today = kept("a", "Act two");
    vi.mocked(fetchChats).mockResolvedValue([
      today,
      kept("b", "Act one", "", 1),
      kept("c", "Notes", "notes"),
      kept("d", "Pitch", "", 40),
    ]);
    vi.mocked(fetchChat).mockResolvedValue({ chat: today, entries: [{ kind: "asked", text: "hi" }] });
    const deps = setup();
    await vi.waitFor(() => expect(transcript()).toEqual(["hi"]));

    document.querySelector<HTMLButtonElement>(".chat-list")?.click();
    await vi.waitFor(() => expect(deps.contextMenu.open).toHaveBeenCalled());
    const items = (vi.mocked(deps.contextMenu.open).mock.lastCall?.[0].items ?? []) as MenuItem[];
    expect(items.map((item) => item.label)).toEqual(["Today", "Act two", "Yesterday", "Act one", "Older", "Pitch"]);
    const checked = items.filter((item) => item.checked?.({} as never, undefined)).map((item) => item.label);
    expect(checked).toEqual(["Act two"]);
    expect(items[1]?.rightClickMenu).toEqual({ menu: CHAT_ROW_MENU, arg: today });
  });

  it("renames a chat, and deletes the one showing, a new chat in its place", async () => {
    const today = kept("a", "Act two");
    vi.mocked(fetchChats).mockResolvedValue([today]);
    vi.mocked(fetchChat).mockResolvedValue({ chat: today, entries: [{ kind: "asked", text: "hi" }] });
    const dialog = createDialogService();
    const confirm = vi.fn(async (_options: ConfirmOptions) => true);
    setup("suggesting", { dialog: { ...dialog, prompt: vi.fn(async () => " Act three "), confirm } });
    await vi.waitFor(() => expect(transcript()).toEqual(["hi"]));
    const row = (label: string) => (menus.get(CHAT_ROW_MENU) as MenuItem[]).find((item) => item.label === label);

    await row("Rename…")?.run?.({} as never, today);
    expect(postRenameChat).toHaveBeenCalledWith(today.id, "Act three");
    await row("Delete…")?.run?.({} as never, today);
    expect(postDeleteChat).toHaveBeenCalledWith(today.id);
    expect(confirm.mock.lastCall?.[0].message).toContain("everything said in it and the images made in it.");
    expect(transcript()).toEqual([]);
    await say("fresh");
    expect(chatSent(0)).not.toBe(today.id);
  });
});

describe("an image card", () => {
  const proposal: ChatResponse = {
    reply: "Here's one to try.",
    proposedImage: { prompt: "a red fox in snow", aspectRatio: "16:9" },
  };
  const promptField = () => lastCard()?.querySelector<HTMLTextAreaElement>(".chat-image-prompt");
  const tiles = () => [...(lastCard()?.querySelectorAll<HTMLElement>(".chat-image") ?? [])];
  const records = () => vi.mocked(postChatRecord).mock.calls.map(([record]) => record);
  const made = (name: string) => ({ image: { name, model: "gemini/nano", prompt: "a fox at dusk" }, warnings: [] });

  it("offers the copilot's prompt to change, and generates on the pick at the ratio proposed", async () => {
    setup("suggesting", {
      chatPick: {
        request: () => ({ model: "", effort: "high", mode: "suggesting" }),
        imageModel: () => imagePicker("gemini/nano"),
      },
    });
    vi.mocked(postChat).mockResolvedValueOnce(proposal);
    await sendTurn();
    expect(cardLabel()).toBe("Generate an image?");
    expect(promptField()?.value).toBe("a red fox in snow");
    expect(lastCard()?.querySelector(".chat-image-options")?.textContent).toContain("16:9");
    // Kept as not generated until the writer clicks.
    await vi.waitFor(() => expect(records()).toHaveLength(1));
    const card = records()[0].card;
    expect(card?.text).toEqual(["No image generated."]);

    (promptField() as HTMLTextAreaElement).value = "a fox at dusk";
    vi.mocked(postChatImage).mockResolvedValueOnce(made("a fox at dusk 1.png"));
    cardButton("Generate")?.click();
    await vi.waitFor(() => expect(cardLabel()).toBe("Generated 1 image."));
    expect(postChatImage).toHaveBeenCalledWith({
      id: chatSent(0),
      card: card?.id,
      prompt: "a fox at dusk",
      model: "gemini/nano",
      aspectRatio: "16:9",
    });
    const picture = tiles()[0]?.querySelector("img");
    expect(picture?.getAttribute("src")).toBe(
      `/api/chats/images?id=${chatSent(0)}&name=${encodeURIComponent("a fox at dusk 1.png")}`,
    );
    expect(picture?.alt).toBe("a fox at dusk");
    expect(lastCard()?.querySelector(".inline-error")).toBeNull();
    expect(cardButton("Don't generate")).toBeUndefined();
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
      chatPick: {
        request: () => ({ model: "", effort: "high", mode: "suggesting" }),
        imageModel: () => imagePicker("", true),
      },
    });
    vi.mocked(postChat).mockResolvedValueOnce(proposal);
    await sendTurn();
    cardButton("Generate")?.click();
    expect(lastCard()?.querySelector(".inline-error")?.textContent).toBe("Pick an image model first.");
    expect(postChatImage).toHaveBeenCalledTimes(1);
  });

  it("juggles where the image will land, in the shape asked for, until it does", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(proposal);
    await sendTurn();
    let land: (made: Awaited<ReturnType<typeof postChatImage>>) => void = () => {};
    vi.mocked(postChatImage).mockReturnValueOnce(new Promise((resolve) => (land = resolve)));
    cardButton("Generate")?.click();
    const pending = lastCard()?.querySelector<HTMLElement>(".chat-image-pending");
    expect(pending?.querySelectorAll(".typing-juggle span")).toHaveLength(3);
    expect(pending?.style.getPropertyValue("--chat-image-ratio")).toBe(String(16 / 9));
    expect(cardButton("Generating…")?.disabled).toBe(true);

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
    expect(cardLabel()).toBe("Generate an image?");
    expect(cardButton("Don't generate")).toBeDefined();
  });

  it("records Don't generate with a note for the copilot, leaving the card's prompt to read", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(proposal);
    await sendTurn();
    cardButton("Don't generate")?.click();
    expect(cardLabel()).toBe("No image generated.");
    expect(cardButtons()).toHaveLength(0);
    expect(promptField()?.readOnly).toBe(true);
    await vi.waitFor(() => expect(records()).toHaveLength(2));
    expect(records()[1]).toMatchObject({
      card: { text: ["No image generated."] },
      note: "(The writer decided not to generate the image.)",
    });
  });

  it("drags an image as a copy of the chat's own, named as kept for a drop outside", async () => {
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
      chat: chatSent(0),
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
    await saveChatImageCopy({ chat: chatSent(0) as string, name: "a fox at dusk 1.png" }, "art");
    const saved = () => tiles()[0].querySelectorAll(".chat-image-copies .chat-paths-list > .path-label");
    expect(tiles()[0].querySelector(".chat-image-copies .chat-paths-words")?.textContent).toBe("Saved as:");
    expect([...saved()].map((label) => label.textContent)).toEqual(["art/a fox at dusk 1.png"]);
    // Another chat's image of the same name is not this one.
    vi.mocked(postSaveChatImage).mockResolvedValueOnce({ path: "a fox at dusk 1.png" });
    await saveChatImageCopy({ chat: "e".repeat(32), name: "a fox at dusk 1.png" }, "");
    expect(saved()).toHaveLength(1);
    vi.mocked(postSaveChatImage).mockResolvedValueOnce({ path: "art/b/a fox at dusk 1.png" });
    await saveChatImageCopy({ chat: chatSent(0) as string, name: "a fox at dusk 1.png" }, "art/b");
    expect(saved()).toHaveLength(2);
    expect(tiles()[0].querySelector(".chat-image-copies .chat-paths")?.classList.contains("is-list")).toBe(true);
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
  const pins = () => [...(lastCard()?.querySelectorAll(".chat-image-ref-pin") ?? [])].map((pin) => pin.textContent);
  const removeButton = (pin: number) =>
    lastCard()?.querySelector<HTMLButtonElement>(`button[aria-label="Remove @image_${pin}"]`);
  // An image's drag over the card and its drop: a tree row's by its path, or
  // a chat's image by its chat and name.
  function dropOnCard(carried: { path: string } | { chat: string; name: string }): { taken: boolean } {
    const card = lastCard() as HTMLElement;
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

  it("shows the copilot's references by the mentions its prompt uses, and sends those left on the card", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(withReferences);
    await sendTurn();
    expect(pins()).toEqual(["@image_1", "@image_2"]);
    const pictures = [...(lastCard()?.querySelectorAll<HTMLImageElement>(".chat-image-ref-picture") ?? [])];
    expect(pictures.map((picture) => picture.getAttribute("src"))).toEqual([
      `/api/file/raw?path=${encodeURIComponent("art/fox.png")}`,
      `/api/chats/images?id=${chatSent(0)}&name=${encodeURIComponent("a fox 1.png")}`,
    ]);

    removeButton(1)?.click();
    expect(pins()).toEqual(["@image_2"]);
    vi.mocked(postChatImage).mockResolvedValueOnce(made("by night 1.png"));
    cardButton("Generate")?.click();
    await vi.waitFor(() => expect(postChatImage).toHaveBeenCalled());
    expect(vi.mocked(postChatImage).mock.calls[0][0].references).toEqual([{ pin: 2, image: "a fox 1.png" }]);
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
    dropOnCard({ chat: chatSent(0) as string, name: "by night 1.png" });
    expect(pins()).toEqual(["@image_1", "@image_3", "@image_4"]);
    dropOnCard({ chat: "e".repeat(32), name: "elsewhere 1.png" });
    expect(pins()).toHaveLength(3);
    expect(lastCard()?.querySelector(".inline-error")?.textContent).toBe(
      "An image from another chat goes in once it's saved to a folder.",
    );
  });

  it("says when the model picked takes fewer references than the card has", async () => {
    const picker = imagePicker("gemini/nano", false, { model: "Nano Banana", images: 1 });
    setup("suggesting", {
      chatPick: { request: () => ({ model: "", effort: "high", mode: "suggesting" }), imageModel: () => picker },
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

  it("keeps the references once the writer doesn't generate", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(withReferences);
    await sendTurn();
    cardButton("Don't generate")?.click();
    expect(pins()).toEqual(["@image_1", "@image_2"]);
    expect(removeButton(1)).toBeNull();
    expect(dropOnCard({ path: "art/owl.png" }).taken).toBe(false);
    expect(pins()).toHaveLength(2);
  });

  it("names what an image was made from on its tile", async () => {
    vi.mocked(postChat).mockResolvedValueOnce(withReferences);
    await sendTurn();
    vi.mocked(postChatImage).mockResolvedValueOnce({
      image: { ...made("by night 1.png").image, references: withReferences.proposedImage?.references },
      warnings: [],
    });
    cardButton("Generate")?.click();
    await vi.waitFor(() => expect(tiles()).toHaveLength(1));
    const row = tiles()[0].querySelector(".chat-image-made-from");
    expect(row?.querySelector(".chat-paths-words")?.textContent).toBe("Made from:");
    expect([...(row?.querySelectorAll(".chat-paths-list > *") ?? [])].map((name) => name.textContent)).toEqual([
      "art/fox.png",
      "a fox 1.png",
    ]);
  });

  it("shows a clicked image over the open tab, the arrows stepping through every image the chat shows", async () => {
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
    const box = host.querySelector<HTMLElement>(":scope > .chat-image-preview");
    const shownSrc = () => box?.querySelector(".file-preview-frame img")?.getAttribute("src");
    expect(shownSrc()).toBe(`/api/chats/images?id=${chatSent(0)}&name=${encodeURIComponent("by night 2.png")}`);
    expect(document.activeElement).toBe(box);
    // Named by its name, with no ⋮: the image is no file of a root.
    expect(box?.querySelector(".media-hud-name")?.textContent).toBe("by night 2.png");
    expect(box?.querySelector(".media-hud-more")).toBeNull();

    const press = (key: string) =>
      box?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    press("ArrowLeft");
    expect(shownSrc()).toBe(`/api/chats/images?id=${chatSent(0)}&name=${encodeURIComponent("by night 1.png")}`);
    // Dragged out of the preview, it is the chat's own image.
    const { event, written } = fakeDrag("dragstart");
    box?.querySelector(".file-preview-frame img")?.dispatchEvent(event);
    expect(JSON.parse(written.get(CHAT_IMAGE_DRAG_TYPE) ?? "")).toEqual({ chat: chatSent(0), name: "by night 1.png" });

    press("Escape");
    expect(box?.querySelector<HTMLElement>(".file-preview")?.hidden).toBe(true);
    expect(document.activeElement).not.toBe(box);
  });

  it("reopens a card with its images and their copies, and nothing to generate", async () => {
    const latest = kept("a", "Fox");
    vi.mocked(fetchChats).mockResolvedValue([latest]);
    const image = { name: "fox 1.png", model: "gemini/nano", prompt: "a fox", saved: ["art/fox 1.png"] };
    vi.mocked(fetchChat).mockResolvedValue({
      chat: latest,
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
      `/api/chats/images?id=${latest.id}&name=${encodeURIComponent("fox 1.png")}`,
    );
    expect(reopened.querySelector(".chat-image-copies")?.textContent).toBe("Saved as:art/fox 1.png");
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
  // Each written as the copilot is handed it to copy.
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

  it("links each file the copilot copies a link for, read as from the space root, a scope's and a folder's too", async () => {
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
    expect(document.querySelector("#assistant-chat > .link-preview-veil")?.classList.contains("is-shown")).toBe(true);
    document.querySelector<HTMLButtonElement>(".link-preview .preview-open")?.click();
    expect(deps.tabs.openEntry).toHaveBeenLastCalledWith("note.md", { place: "tab" });
  });
});
