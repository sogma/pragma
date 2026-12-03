import { appendFile, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { findSpaceId, globalChatSessionsDir, loadGlobalConfig } from "../../src/config/loadConfig.ts";
import type { ChatMessage, ChatResponse } from "../../src/protocol/api.ts";
import { SetupError } from "../../src/protocol/setupNeed.ts";
import { parseChatLog } from "../../src/server/chatLog.ts";
import { chatStore } from "../../src/server/chatStore.ts";
import {
  ChatBusyError,
  cleanTitle,
  deleteChat,
  listChats,
  moveChats,
  openChat,
  recordInChat,
  renameChat,
  runChatTurn,
} from "../../src/server/chats.ts";
import { forgetSpaceStorage } from "../../src/server/spaceStorage.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";

// Chats live in the install-global config directory, so each test gets a
// throwaway one rather than the developer's own.
beforeEach(() => {
  isolateConfig();
});

const space = () => tempSpace("pragma-chats-test-");

function idOf(root: string): string {
  const id = findSpaceId(loadGlobalConfig(), root);
  if (id === undefined) throw new Error(`${root} is not registered`);
  return id;
}

const A = "a".repeat(32);
const B = "b".repeat(32);
const untitled = async () => undefined;

// A turn whose model answers `reply`, recording the history it was handed.
function answering(reply: string | ChatResponse, seen: ChatMessage[][] = []) {
  return async (history: ChatMessage[]): Promise<ChatResponse> => {
    seen.push(history);
    return typeof reply === "string" ? { reply } : reply;
  };
}

describe("a chat's turns", () => {
  it("starts a chat with its first turn, kept in a file of its own in the space's host folder", async () => {
    const root = space();
    const response = await runChatTurn(
      root,
      { chat: A, scope: "projects/a", message: "Hi\nthere" },
      answering("Hello."),
      untitled,
    );
    expect(response).toEqual({ reply: "Hello." });

    const dir = globalChatSessionsDir(idOf(root));
    expect(await readdir(dir)).toEqual([`${A}.jsonl`]);
    const events = parseChatLog(await readFile(path.join(dir, `${A}.jsonl`), "utf8"));
    expect(events.map((event) => event.type)).toEqual(["created", "asked", "answered"]);
    expect(await listChats(root)).toEqual([expect.objectContaining({ id: A, scope: "projects/a", title: "Hi" })]);
  });

  it("hands the model what the log says was said, a decision's note joined to the reply before it", async () => {
    const root = space();
    const seen: ChatMessage[][] = [];
    await runChatTurn(root, { chat: A, scope: "", message: "tighten it" }, answering("Tightened.", seen), untitled);
    await recordInChat(root, {
      id: A,
      card: { id: "c1", text: ["Applied the proposed changes to ", { path: "a.md", after: "." }] },
      note: '(The writer accepted every proposed change to "a.md".)',
    });
    await runChatTurn(root, { chat: A, scope: "", message: "thanks" }, answering("Welcome.", seen), untitled);

    expect(seen).toEqual([
      [],
      [
        { role: "user", content: "tighten it" },
        { role: "assistant", content: 'Tightened.\n\n(The writer accepted every proposed change to "a.md".)' },
      ],
    ]);
  });

  it("stands a reply that never came as its reason, and a failed turn's message alone", async () => {
    const root = space();
    const seen: ChatMessage[][] = [];
    const empty = { reply: "", unanswered: { reason: "stepLimit" as const, steps: 20 } };
    await runChatTurn(root, { chat: A, scope: "", message: "one" }, answering(empty, seen), untitled);
    const refusal = new SetupError("No model selected.", { kind: "defaultModel", output: "text" });
    await expect(
      runChatTurn(root, { chat: A, scope: "", message: "two" }, async () => Promise.reject(refusal), untitled),
    ).rejects.toBe(refusal);
    await runChatTurn(root, { chat: A, scope: "", message: "three" }, answering("Three.", seen), untitled);

    expect(seen[1]).toEqual([
      { role: "user", content: "one" },
      { role: "assistant", content: "(The copilot stopped after 20 steps without answering.)" },
      { role: "user", content: "two" },
    ]);
    expect((await openChat(root, A))?.entries).toEqual([
      { kind: "asked", text: "one" },
      { kind: "answered", reply: "", unanswered: { reason: "stepLimit", steps: 20 } },
      { kind: "asked", text: "two" },
      { kind: "failed", message: "No model selected.", need: { kind: "defaultModel", output: "text" } },
      { kind: "asked", text: "three" },
      { kind: "answered", reply: "Three." },
    ]);
  });

  it("refuses a second turn while the chat is still answering one", async () => {
    const root = space();
    let answer: (response: ChatResponse) => void = () => {};
    const first = runChatTurn(
      root,
      { chat: A, scope: "", message: "one" },
      () => new Promise((resolve) => (answer = resolve)),
      untitled,
    );
    await vi.waitFor(async () => expect((await openChat(root, A))?.entries).toHaveLength(1));
    await expect(
      runChatTurn(root, { chat: A, scope: "", message: "two" }, answering("No."), untitled),
    ).rejects.toBeInstanceOf(ChatBusyError);
    await runChatTurn(root, { chat: B, scope: "", message: "elsewhere" }, answering("Yes."), untitled);
    answer({ reply: "One." });
    await first;
  });
});

describe("a chat's title", () => {
  it("is the model's after the first reply, asked once, and the writer's wins over it", async () => {
    const root = space();
    const title = vi.fn(async () => "Tightening the opening");
    await runChatTurn(root, { chat: A, scope: "", message: "tighten it" }, answering("Done."), title);
    await vi.waitFor(async () => expect((await listChats(root))[0]?.title).toBe("Tightening the opening"));
    await runChatTurn(root, { chat: A, scope: "", message: "more" }, answering("Done."), title);
    expect(title).toHaveBeenCalledTimes(1);
    expect(title).toHaveBeenCalledWith("tighten it", "Done.");

    expect(await renameChat(root, A, "Opening")).toBe(true);
    expect((await listChats(root))[0]?.title).toBe("Opening");
    expect(await renameChat(root, B, "None")).toBe(false);
  });

  it("waits for a reply with words in it, and stays the first line when the model gives none", async () => {
    const root = space();
    const title = vi.fn(async () => undefined);
    await runChatTurn(
      root,
      { chat: A, scope: "", message: "\n  first words  \nmore" },
      answering({ reply: "", unanswered: { reason: "empty" } }),
      title,
    );
    expect(title).not.toHaveBeenCalled();
    await runChatTurn(root, { chat: A, scope: "", message: "again" }, answering("Now."), title);
    expect(title).toHaveBeenCalledTimes(1);
    expect((await listChats(root))[0]?.title).toBe("first words");
  });

  it("takes the model's first line, without the quotes and closing period it adds", () => {
    expect(cleanTitle('"Tightening the opening."\n')).toBe("Tightening the opening");
    expect(cleanTitle("**Act two notes**")).toBe("Act two notes");
    expect(cleanTitle("  \n")).toBeUndefined();
    expect(cleanTitle("x".repeat(100))).toHaveLength(80);
  });
});

describe("the Chats list", () => {
  it("lists the chats asked anything, newest first, and reads only those that changed", async () => {
    const root = space();
    await runChatTurn(root, { chat: A, scope: "", message: "older" }, answering("A."), untitled);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await runChatTurn(root, { chat: B, scope: "notes", message: "newer" }, answering("B."), untitled);
    await chatStore().append(idOf(root), "c".repeat(32), [{ type: "created", at: Date.now(), scope: "" }]);
    expect((await listChats(root)).map((chat) => chat.title)).toEqual(["newer", "older"]);

    await runChatTurn(root, { chat: A, scope: "", message: "again" }, answering("A."), untitled);
    expect((await listChats(root)).map((chat) => chat.title)).toEqual(["older", "newer"]);
  });

  it("draws each card where it first stood, in its last words", async () => {
    const root = space();
    await runChatTurn(root, { chat: A, scope: "", message: "make it" }, answering("Proposed."), untitled);
    await recordInChat(root, {
      id: A,
      card: { id: "c1", text: ["Create file ", { path: "a.md", after: "?" }, " Not decided."] },
    });
    await runChatTurn(root, { chat: A, scope: "", message: "ok" }, answering("Fine."), untitled);
    await recordInChat(root, {
      id: A,
      card: { id: "c1", text: ["Created ", { path: "a.md", after: "." }] },
      note: '(The writer created "a.md".)',
    });
    await recordInChat(root, { id: A, card: { id: "c2", text: ["It failed."], failure: true } });

    expect((await openChat(root, A))?.entries).toEqual([
      { kind: "asked", text: "make it" },
      { kind: "answered", reply: "Proposed." },
      { kind: "card", text: ["Created ", { path: "a.md", after: "." }] },
      { kind: "asked", text: "ok" },
      { kind: "answered", reply: "Fine." },
      { kind: "card", text: ["It failed."], failure: true },
    ]);
    expect(await recordInChat(root, { id: B, note: "(nothing)" })).toBe(false);
  });

  it("follows a folder's move, every chat in it included, and forgets a deleted chat", async () => {
    const root = space();
    await runChatTurn(root, { chat: A, scope: "projects/a", message: "a" }, answering("A."), untitled);
    await runChatTurn(root, { chat: B, scope: "projects/ab", message: "ab" }, answering("B."), untitled);
    await moveChats(root, "projects/a", "archive/a");
    await moveChats(root, "projects/ab", "lib:x/ab");
    const scopes = Object.fromEntries((await listChats(root)).map((chat) => [chat.title, chat.scope]));
    expect(scopes).toEqual({ a: "archive/a", ab: "projects/ab" });

    await deleteChat(root, A);
    expect((await listChats(root)).map((chat) => chat.id)).toEqual([B]);
    expect(await openChat(root, A)).toBeUndefined();
  });

  it("skips a line a crash cut short, and starts the next write on a line of its own", async () => {
    const root = space();
    await runChatTurn(root, { chat: A, scope: "", message: "one" }, answering("One."), untitled);
    const file = path.join(globalChatSessionsDir(idOf(root)), `${A}.jsonl`);
    await appendFile(file, '{"type":"asked","at":1,"te');
    await runChatTurn(root, { chat: A, scope: "", message: "two" }, answering("Two."), untitled);
    expect((await openChat(root, A))?.entries.map((entry) => entry.kind === "asked" && entry.text)).toEqual([
      "one",
      false,
      "two",
      false,
    ]);
  });

  it("goes with its space when the space is removed from the list", async () => {
    const root = space();
    await runChatTurn(root, { chat: A, scope: "", message: "one" }, answering("One."), untitled);
    await forgetSpaceStorage(idOf(root));
    expect(await listChats(root)).toEqual([]);
    await expect(readdir(globalChatSessionsDir(idOf(root)))).rejects.toThrow();
  });
});
