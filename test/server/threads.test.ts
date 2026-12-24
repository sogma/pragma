import { appendFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { findSpaceId, globalThreadsDir, loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import type { ChatMessage, ChatResponse } from "../../src/protocol/api.ts";
import { SetupError } from "../../src/protocol/setupNeed.ts";
import { withUsage } from "../../src/protocol/tokenUsage.ts";
import { forgetSpaceStorage } from "../../src/server/spaceStorage.ts";
import {
  ATTACHED_TEXT_CHARS,
  attachedText,
  formatThreadEvents,
  isChatAttachments,
  isChatImageReferences,
  parseThreadLog,
  type ThreadEvent,
} from "../../src/server/threadLog.ts";
import { type ChatImageData, threadStore } from "../../src/server/threadStore.ts";
import {
  allowInThread,
  ChatImageSaveError,
  type ChatTurnLog,
  chatImageStem,
  cleanTitle,
  closeThread,
  deleteThread,
  keepChatFile,
  keepChatImage,
  listThreads,
  moveThreads,
  openThread,
  pinThread,
  readChatImage,
  recordInThread,
  renameThread,
  runChatTurn,
  saveChatImage,
  ThreadBusyError,
  TurnSentError,
  TurnStoppedError,
  threadNamed,
} from "../../src/server/threads.ts";
import { avif, decoded } from "../support/avif.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";

// Threads live in the install-global config directory, so each test gets a
// throwaway one rather than the developer's own.
beforeEach(() => {
  isolateConfig();
});

const space = () => tempSpace("pragma-threads-test-");

// Makes each folder a scope, as a `pragma` key in its AGENTS.md does.
async function scoped(root: string, ...folders: string[]): Promise<void> {
  for (const folder of folders) {
    await mkdir(path.join(root, folder), { recursive: true });
    await writeFile(path.join(root, folder, "AGENTS.md"), "---\npragma:\n---\n");
  }
}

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
  return async ({ history }: ChatTurnLog): Promise<ChatResponse> => {
    seen.push(history);
    return typeof reply === "string" ? { reply } : reply;
  };
}

describe("a thread's turns", () => {
  it("keeps usage with each reply and failure without sending it back to the model", async () => {
    const root = space();
    const first = { input: 201, cachedInput: 50, output: 22, reasoning: 6 };
    const partial = { input: 106, output: 0, partial: true as const };
    const turn = { thread: A, scope: "", message: "Write" };
    await runChatTurn(root, turn, answering({ reply: "Done.", usage: first }), { title: untitled });
    const seen: ChatMessage[][] = [];
    await expect(
      runChatTurn(
        root,
        { ...turn, message: "Again" },
        async ({ history }) => {
          seen.push(history);
          throw withUsage(new Error("Stopped"), partial);
        },
        { title: untitled },
      ),
    ).rejects.toThrow("Stopped");
    expect(seen[0]).toEqual([
      { role: "user", content: "Write" },
      { role: "assistant", content: "Done." },
    ]);
    expect((await openThread(root, A))?.entries).toEqual([
      { kind: "asked", text: "Write" },
      { kind: "answered", reply: "Done.", usage: first },
      { kind: "asked", text: "Again" },
      { kind: "failed", message: "Stopped", usage: partial },
    ]);
  });

  it("remembers a chat-specific built-in pick until the thread resumes using its scope's model", async () => {
    const root = space();
    const pick = { thread: A, scope: "", model: "provider/model", message: "one" };
    await runChatTurn(root, { ...pick, keepModel: true }, answering("First"), { title: untitled });
    expect((await openThread(root, A))?.thread.model).toBe(pick.model);
    expect((await listThreads(root))[0].model).toBe(pick.model);
    await runChatTurn(root, { ...pick, model: "another/model", message: "two" }, answering("Second"), {
      title: untitled,
    });
    expect((await openThread(root, A))?.thread).not.toHaveProperty("model");
  });

  it("starts a thread with its first turn, kept in a file of its own in the space's host folder", async () => {
    const root = space();
    await scoped(root, "projects/a");
    const response = await runChatTurn(
      root,
      { thread: A, scope: "projects/a", message: "Hi\nthere" },
      answering("Hello."),
      { title: untitled },
    );
    expect(response).toEqual({ reply: "Hello." });

    const dir = globalThreadsDir(idOf(root));
    expect(await readdir(dir)).toEqual([`${A}.jsonl`]);
    const events = parseThreadLog(await readFile(path.join(dir, `${A}.jsonl`), "utf8"));
    expect(events.map((event) => event.type)).toEqual(["created", "asked", "answered"]);
    expect(await listThreads(root)).toEqual([expect.objectContaining({ id: A, scope: "projects/a", title: "Hi" })]);
  });

  it("names each turn and its mode in the log, and answers a message sent twice only once", async () => {
    const root = space();
    const seen: ChatMessage[][] = [];
    const turn = "1".repeat(32);
    const sent = { thread: A, turn, scope: "", message: "Hi", mode: "editing" as const };
    await runChatTurn(root, sent, answering("Hello.", seen), { title: untitled });
    await expect(runChatTurn(root, sent, answering("Again.", seen), { title: untitled })).rejects.toThrow(
      TurnSentError,
    );
    const failing = { ...sent, turn: "2".repeat(32), message: "Break" };
    const fail = async () => {
      throw new Error("No answer");
    };
    await expect(runChatTurn(root, failing, fail, { title: untitled })).rejects.toThrow("No answer");
    await expect(runChatTurn(root, failing, answering("Again.", seen), { title: untitled })).rejects.toThrow(
      TurnSentError,
    );
    expect(seen).toHaveLength(1);
    const events = await threadStore().read(idOf(root), A);
    expect(events?.slice(1)).toMatchObject([
      { type: "asked", turn, mode: "editing" },
      { type: "answered", turn },
      { type: "asked", turn: failing.turn, mode: "editing" },
      { type: "failed", turn: failing.turn },
    ]);
    // The host's own name for it, for a turn sent without one.
    await runChatTurn(root, { thread: B, scope: "", message: "Hi" }, answering("Hello."), { title: untitled });
    const [, asked, answered] = (await threadStore().read(idOf(root), B)) ?? [];
    expect(asked).toMatchObject({ type: "asked", turn: expect.stringMatching(/^[0-9a-f]{32}$/), mode: "suggesting" });
    expect(answered).toMatchObject({ turn: (asked as { turn: string }).turn });
  });

  it("reads back the two lines around a write to the space, and skips one that names no file or text", () => {
    const [before, after] = ["a".repeat(64), "b".repeat(64)];
    const write = { type: "writing", at: 1, operation: "o", turn: "t", path: "a.md" } as const;
    const events: ThreadEvent[] = [
      { ...write, before, after, history: "v" },
      { type: "wrote", at: 2, operation: "o" },
      { ...write, operation: "undo", before: after, after: before, undoes: "o" },
      { ...write, operation: "made", after },
      { ...write, operation: "unmade", before: after, undoes: "made" },
      { ...write, operation: "folder", path: "New/Empty", folders: ["New", "New/Empty"] },
    ];
    expect(parseThreadLog(formatThreadEvents(events))).toEqual(events);
    const bad = [
      {},
      { before: "short", after },
      { after: "short" },
      { after, path: "" },
      { after, operation: 1 },
      { path: "New/a.md", folders: ["New"] },
      { after, folders: [] },
    ];
    for (const fields of bad) expect(parseThreadLog(JSON.stringify({ ...write, ...fields }))).toEqual([]);
  });

  it("keeps the pages a turn read with the thread, for the next turn to read again", async () => {
    const root = space();
    const logs: ChatTurnLog[] = [];
    let readAt = 0;
    await runChatTurn(
      root,
      { thread: A, scope: "", message: "Read https://site.example/pricing" },
      async (log) => {
        logs.push(log);
        const file = await log.pages.keepFile("Plans.md", "Pro is $9.");
        readAt = Date.now();
        return {
          reply: "Pro is $9.",
          readPages: [{ file, url: "https://site.example/pricing", title: "Plans", readAt }],
        };
      },
      { title: untitled },
    );
    await runChatTurn(
      root,
      { thread: A, scope: "", message: "And Basic?" },
      async (log) => {
        logs.push(log);
        return { reply: "Not on the page.", askedToRead: ["https://site.example/basic"] };
      },
      { title: untitled },
    );
    const [, second] = logs;
    expect(second.attachmentNames).toEqual([]);
    expect(second.pages.userTexts).toEqual(["Read https://site.example/pricing", "And Basic?"]);
    expect(second.pages.read).toEqual([
      { file: "Plans.md", url: "https://site.example/pricing", title: "Plans", readAt },
    ]);
    expect(await second.pages.readFile("Plans.md")).toBe("Pro is $9.");
    expect(second.history[0].content).toContain("as Markdown:\n\nPro is $9.");
    const thread = await openThread(root, A);
    expect(thread?.entries.filter((entry) => entry.kind === "answered")).toEqual([
      expect.objectContaining({ readPages: second.pages.read }),
      expect.objectContaining({ askedToRead: ["https://site.example/basic"] }),
    ]);
  });

  it("hands the model what the log says was said, a decision's note joined to the reply before it", async () => {
    const root = space();
    const seen: ChatMessage[][] = [];
    await runChatTurn(root, { thread: A, scope: "", message: "tighten it" }, answering("Tightened.", seen), {
      title: untitled,
    });
    await recordInThread(root, {
      id: A,
      card: { id: "c1", text: ["Applied the proposed changes to ", { path: "a.md", after: "." }] },
      note: '(The user accepted every proposed change to "a.md".)',
    });
    await runChatTurn(root, { thread: A, scope: "", message: "thanks" }, answering("Welcome.", seen), {
      title: untitled,
    });

    expect(seen).toEqual([
      [],
      [
        { role: "user", content: "tighten it" },
        { role: "assistant", content: 'Tightened.\n\n(The user accepted every proposed change to "a.md".)' },
      ],
    ]);
  });

  it("stands a reply that never came as its reason, and a failed turn's message alone", async () => {
    const root = space();
    const seen: ChatMessage[][] = [];
    const empty = { reply: "", unanswered: { reason: "stepLimit" as const, steps: 20 } };
    await runChatTurn(root, { thread: A, scope: "", message: "one" }, answering(empty, seen), { title: untitled });
    const refusal = new SetupError("No model selected.", { kind: "defaultModel", output: "text" });
    await expect(
      runChatTurn(root, { thread: A, scope: "", message: "two" }, async () => Promise.reject(refusal), {
        title: untitled,
      }),
    ).rejects.toBe(refusal);
    await runChatTurn(root, { thread: A, scope: "", message: "three" }, answering("Three.", seen), { title: untitled });

    expect(seen[1]).toEqual([
      { role: "user", content: "one" },
      { role: "assistant", content: "(The assistant stopped after 20 steps without answering.)" },
      { role: "user", content: "two" },
    ]);
    expect((await openThread(root, A))?.entries).toEqual([
      { kind: "asked", text: "one" },
      { kind: "answered", reply: "", unanswered: { reason: "stepLimit", steps: 20 } },
      { kind: "asked", text: "two" },
      { kind: "failed", message: "No model selected.", need: { kind: "defaultModel", output: "text" } },
      { kind: "asked", text: "three" },
      { kind: "answered", reply: "Three." },
    ]);
  });

  it("keeps that a reply used every step, and that a turn was stopped, apart from a failure", async () => {
    const root = space();
    const cut = { reply: "Two left.", stepLimit: 25 };
    await runChatTurn(root, { thread: A, scope: "", message: "one" }, answering(cut), { title: untitled });
    const stopped = async () => Promise.reject(new TurnStoppedError());
    await expect(
      runChatTurn(root, { thread: A, scope: "", message: "two" }, stopped, { title: untitled }),
    ).rejects.toBeInstanceOf(TurnStoppedError);

    expect((await openThread(root, A))?.entries).toEqual([
      { kind: "asked", text: "one" },
      { kind: "answered", reply: "Two left.", stepLimit: 25 },
      { kind: "asked", text: "two" },
      { kind: "failed", message: "You stopped the assistant.", stopped: true },
    ]);
  });

  it("keeps a turn the context window cut short, by its reason", async () => {
    const root = space();
    const full = { reply: "", unanswered: { reason: "contextLimit" as const } };
    await runChatTurn(root, { thread: A, scope: "", message: "one" }, answering(full), { title: untitled });

    expect((await openThread(root, A))?.entries).toEqual([
      { kind: "asked", text: "one" },
      { kind: "answered", reply: "", unanswered: { reason: "contextLimit" } },
    ]);
  });

  it("hands each turn the folder its log records, not the one the turn names", async () => {
    const root = space();
    await scoped(root, "projects/a", "archive/a");
    const scopes: string[] = [];
    const run = async ({ scope }: ChatTurnLog): Promise<ChatResponse> => {
      scopes.push(scope);
      return { reply: "ok" };
    };
    await runChatTurn(root, { thread: A, scope: "projects/a", message: "one" }, run, { title: untitled });
    await runChatTurn(root, { thread: A, scope: "", message: "two" }, run, { title: untitled });
    await moveThreads(root, "projects/a", "archive/a");
    await runChatTurn(root, { thread: A, scope: "", message: "three" }, run, { title: untitled });

    expect(scopes).toEqual(["projects/a", "projects/a", "archive/a"]);
  });

  it("refuses a second turn while the thread is still answering one", async () => {
    const root = space();
    let answer: (response: ChatResponse) => void = () => {};
    const first = runChatTurn(
      root,
      { thread: A, scope: "", message: "one" },
      () => new Promise((resolve) => (answer = resolve)),
      { title: untitled },
    );
    await vi.waitFor(async () => expect((await openThread(root, A))?.entries).toHaveLength(1));
    await expect(
      runChatTurn(root, { thread: A, scope: "", message: "two" }, answering("No."), { title: untitled }),
    ).rejects.toBeInstanceOf(ThreadBusyError);
    await runChatTurn(root, { thread: B, scope: "", message: "elsewhere" }, answering("Yes."), { title: untitled });
    answer({ reply: "One." });
    await first;
  });
});

describe("a thread's title", () => {
  it("is the model's after the first reply, asked once, and the user's wins over it", async () => {
    const root = space();
    const title = vi.fn(async () => "Tightening the opening");
    await runChatTurn(root, { thread: A, scope: "", message: "tighten it" }, answering("Done."), { title });
    await vi.waitFor(async () => expect((await listThreads(root))[0]?.title).toBe("Tightening the opening"));
    await runChatTurn(root, { thread: A, scope: "", message: "more" }, answering("Done."), { title });
    expect(title).toHaveBeenCalledTimes(1);
    expect(title).toHaveBeenCalledWith("tighten it", "Done.", { spaceId: idOf(root), thread: A, scope: "" });

    expect(await renameThread(root, A, "Opening")).toBe(true);
    expect((await listThreads(root))[0]?.title).toBe("Opening");
    expect(await renameThread(root, B, "None")).toBe(false);
  });

  it("lets the page wait for the model's name, and answers at once while the model isn't naming the thread", async () => {
    const root = space();
    let name = (_title: string) => {};
    const title = vi.fn(
      () =>
        new Promise<string | undefined>((resolve) => {
          name = resolve;
        }),
    );
    expect(await threadNamed(root, A)).toBe(false);
    await runChatTurn(root, { thread: A, scope: "", message: "tighten it" }, answering("Done."), { title });
    let settled = false;
    const waited = threadNamed(root, A).finally(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);

    name("Tightening the opening");
    expect(await waited).toBe(true);
    expect((await listThreads(root))[0]?.title).toBe("Tightening the opening");
    expect(await threadNamed(root, A)).toBe(false);
  });

  it("waits for a reply with words in it, and stays the first line when the model gives none", async () => {
    const root = space();
    const title = vi.fn(async () => undefined);
    await runChatTurn(
      root,
      { thread: A, scope: "", message: "\n  first words  \nmore" },
      answering({ reply: "", unanswered: { reason: "empty" } }),
      { title },
    );
    expect(title).not.toHaveBeenCalled();
    await runChatTurn(root, { thread: A, scope: "", message: "again" }, answering("Now."), { title });
    expect(title).toHaveBeenCalledTimes(1);
    expect((await listThreads(root))[0]?.title).toBe("first words");
  });

  it("takes the model's first line, without the quotes and closing period it adds", () => {
    expect(cleanTitle('"Tightening the opening."\n')).toBe("Tightening the opening");
    expect(cleanTitle("**Act two notes**")).toBe("Act two notes");
    expect(cleanTitle("  \n")).toBeUndefined();
    expect(cleanTitle("x".repeat(100))).toHaveLength(80);
  });
});

describe("a closed thread", () => {
  it("keeps when it was closed, writes only a change, and keeps its place in the list", async () => {
    const root = space();
    await runChatTurn(root, { thread: A, scope: "", message: "first" }, answering("A."), { title: untitled });
    const updated = (await listThreads(root))[0]?.updated;
    expect(await closeThread(root, A, true)).toBe(true);
    const [closed] = await listThreads(root);
    expect(closed?.closed).toBeGreaterThan(0);
    // Closing is no activity, so a reopened thread goes back where it was.
    expect(closed?.updated).toBe(updated);

    expect(await closeThread(root, A, true)).toBe(true);
    const events = (await threadStore().read(idOf(root), A)) ?? [];
    expect(events.filter((event) => event.type === "closed")).toHaveLength(1);
    expect(await closeThread(root, A, false)).toBe(true);
    expect((await listThreads(root))[0]?.closed).toBeUndefined();
    expect(await closeThread(root, B, true)).toBe(false);
  });

  it("reopens once a turn is sent in it", async () => {
    const root = space();
    await runChatTurn(root, { thread: A, scope: "", message: "first" }, answering("A."), { title: untitled });
    await closeThread(root, A, true);
    await runChatTurn(root, { thread: A, scope: "", message: "again" }, answering("B."), { title: untitled });
    expect((await listThreads(root))[0]?.closed).toBeUndefined();
  });
});

describe("a pinned thread", () => {
  it("keeps its pin through a close and its place in the list, and writes only a change", async () => {
    const root = space();
    await runChatTurn(root, { thread: A, scope: "", message: "first" }, answering("A."), { title: untitled });
    const updated = (await listThreads(root))[0]?.updated;
    expect(await pinThread(root, A, true)).toBe(true);
    expect(await pinThread(root, A, true)).toBe(true);
    const events = (await threadStore().read(idOf(root), A)) ?? [];
    expect(events.filter((event) => event.type === "pinned")).toHaveLength(1);
    expect((await listThreads(root))[0]).toMatchObject({ pinned: true, updated });

    await closeThread(root, A, true);
    await closeThread(root, A, false);
    expect((await listThreads(root))[0]?.pinned).toBe(true);

    expect(await pinThread(root, A, false)).toBe(true);
    expect((await listThreads(root))[0]?.pinned).toBeUndefined();
    expect(await pinThread(root, B, true)).toBe(false);
  });
});

describe("the Threads list", () => {
  it("lists the threads asked anything, newest first, and reads only those that changed", async () => {
    const root = space();
    await runChatTurn(root, { thread: A, scope: "", message: "older" }, answering("A."), { title: untitled });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await runChatTurn(root, { thread: B, scope: "notes", message: "newer" }, answering("B."), { title: untitled });
    await threadStore().append(idOf(root), "c".repeat(32), [{ type: "created", at: Date.now(), scope: "" }]);
    expect((await listThreads(root)).map((thread) => thread.title)).toEqual(["newer", "older"]);

    await runChatTurn(root, { thread: A, scope: "", message: "again" }, answering("A."), { title: untitled });
    expect((await listThreads(root)).map((thread) => thread.title)).toEqual(["older", "newer"]);
  });

  it("draws each card where it first stood, in its last words", async () => {
    const root = space();
    await runChatTurn(root, { thread: A, scope: "", message: "make it" }, answering("Proposed."), { title: untitled });
    await recordInThread(root, {
      id: A,
      card: { id: "c1", text: ["Create file ", { path: "a.md", after: "?" }, " Not decided."] },
    });
    await runChatTurn(root, { thread: A, scope: "", message: "ok" }, answering("Fine."), { title: untitled });
    await recordInThread(root, {
      id: A,
      card: { id: "c1", text: ["Created ", { path: "a.md", after: "." }] },
      note: '(The user created "a.md".)',
    });
    await recordInThread(root, { id: A, card: { id: "c2", text: ["It failed."], failure: true } });

    expect((await openThread(root, A))?.entries).toEqual([
      { kind: "asked", text: "make it" },
      { kind: "answered", reply: "Proposed." },
      { kind: "card", text: ["Created ", { path: "a.md", after: "." }] },
      { kind: "asked", text: "ok" },
      { kind: "answered", reply: "Fine." },
      { kind: "card", text: ["It failed."], failure: true },
    ]);
    expect(await recordInThread(root, { id: B, note: "(nothing)" })).toBe(false);
  });

  it("keeps a change card's rows with its words, and reads back a row it can't make out as none", async () => {
    const root = space();
    await runChatTurn(root, { thread: A, scope: "", message: "make them" }, answering("Proposed."), {
      title: untitled,
    });
    const rows = [
      { path: "cast", folder: true as const, said: "Created", state: "applied" as const },
      { path: "outline.md", said: "Not applied", state: "declined" as const },
      {
        path: "story.flow.html",
        said: "Accepted",
        state: "applied" as const,
        lines: [{ name: "Prompt", said: "added", kind: "added" as const }],
      },
    ];
    await recordInThread(root, { id: A, card: { id: "c1", text: ["Applied 2 of the 3 changes."], rows } });
    const file = path.join(globalThreadsDir(idOf(root)), `${A}.jsonl`);
    await appendFile(
      file,
      `${JSON.stringify({ type: "card", at: 1, card: "c2", text: ["x"], rows: [{ path: 3 }] })}\n`,
    );
    const badLine = { path: "a.flow.html", said: "Accepted", state: "applied", lines: [{ name: "A", kind: "moved" }] };
    await appendFile(file, `${JSON.stringify({ type: "card", at: 2, card: "c3", text: ["y"], rows: [badLine] })}\n`);

    expect((await openThread(root, A))?.entries.slice(2)).toEqual([
      { kind: "card", text: ["Applied 2 of the 3 changes."], rows },
      { kind: "card", text: ["x"] },
      { kind: "card", text: ["y"] },
    ]);
  });

  it("follows a folder's move, every thread in it included, and forgets a deleted thread", async () => {
    const root = space();
    await scoped(root, "projects/a", "projects/ab", "archive/a");
    await runChatTurn(root, { thread: A, scope: "projects/a", message: "a" }, answering("A."), { title: untitled });
    await runChatTurn(root, { thread: B, scope: "projects/ab", message: "ab" }, answering("B."), { title: untitled });
    await moveThreads(root, "projects/a", "archive/a");
    const scopes = Object.fromEntries((await listThreads(root)).map((thread) => [thread.title, thread.scope]));
    expect(scopes).toEqual({ a: "archive/a", ab: "projects/ab" });

    await deleteThread(root, A);
    expect((await listThreads(root)).map((thread) => thread.id)).toEqual([B]);
    expect(await openThread(root, A)).toBeUndefined();
  });

  it("skips a line a crash cut short, and starts the next write on a line of its own", async () => {
    const root = space();
    await runChatTurn(root, { thread: A, scope: "", message: "one" }, answering("One."), { title: untitled });
    const file = path.join(globalThreadsDir(idOf(root)), `${A}.jsonl`);
    await appendFile(file, '{"type":"asked","at":1,"te');
    await runChatTurn(root, { thread: A, scope: "", message: "two" }, answering("Two."), { title: untitled });
    expect((await openThread(root, A))?.entries.map((entry) => entry.kind === "asked" && entry.text)).toEqual([
      "one",
      false,
      "two",
      false,
    ]);
  });

  it("goes with its space when the space is removed from the list", async () => {
    const root = space();
    await runChatTurn(root, { thread: A, scope: "", message: "one" }, answering("One."), { title: untitled });
    await forgetSpaceStorage(idOf(root));
    expect(await listThreads(root)).toEqual([]);
    await expect(readdir(globalThreadsDir(idOf(root)))).rejects.toThrow();
  });
});

describe("a thread whose folder no longer opens a scope", () => {
  it("shows in the scope holding that folder now, the space's own when none does, until the folder is back", async () => {
    const root = space();
    await scoped(root, "projects", "projects/a", "notes");
    await runChatTurn(root, { thread: A, scope: "projects/a", message: "a" }, answering("A."), { title: untitled });
    await runChatTurn(root, { thread: B, scope: "notes", message: "notes" }, answering("B."), { title: untitled });
    await rm(path.join(root, "projects/a"), { recursive: true });
    await rm(path.join(root, "notes/AGENTS.md"));

    const placed = async () =>
      Object.fromEntries(
        (await listThreads(root)).map(({ title, scope, formerScope }) => [title, { scope, formerScope }]),
      );
    expect(await placed()).toEqual({
      a: { scope: "projects", formerScope: "projects/a" },
      notes: { scope: "", formerScope: "notes" },
    });
    expect((await openThread(root, A))?.thread).toMatchObject({ scope: "projects", formerScope: "projects/a" });

    await scoped(root, "projects/a");
    expect(await placed()).toEqual({
      a: { scope: "projects/a", formerScope: undefined },
      notes: { scope: "", formerScope: "notes" },
    });
  });

  it("in a library, shows in the library's scope holding it, or the space's own while the library isn't located here", async () => {
    const root = space();
    await runChatTurn(root, { thread: A, scope: "lib:footage/day1", message: "a" }, answering("A."), {
      title: untitled,
    });
    const placed = async () => (await listThreads(root)).map(({ scope, formerScope }) => ({ scope, formerScope }));
    expect(await placed()).toEqual([{ scope: "", formerScope: "lib:footage/day1" }]);

    const folder = tempDir("pragma-threads-footage-");
    await writeFile(
      path.join(root, "_libraries.json"),
      JSON.stringify({ libraries: [{ id: "footage", label: "Footage" }] }),
    );
    const config = loadGlobalConfig();
    const id = idOf(root);
    const entry = config.spaces?.[id];
    if (!entry) throw new Error("not registered");
    const libraries = { footage: { path: folder, access: "read-write" as const } };
    saveGlobalConfig({ ...config, spaces: { ...config.spaces, [id]: { ...entry, libraries } } });
    expect(await placed()).toEqual([{ scope: "lib:footage", formerScope: "lib:footage/day1" }]);

    await scoped(folder, "day1");
    expect(await placed()).toEqual([{ scope: "lib:footage/day1", formerScope: undefined }]);
    await scoped(folder, "day2");
    await moveThreads(root, "lib:footage/day1", "lib:footage/day2");
    expect(await placed()).toEqual([{ scope: "lib:footage/day2", formerScope: undefined }]);
  });

  it("moves for good with its next turn, which runs in the scope it shows in", async () => {
    const root = space();
    await scoped(root, "projects/a");
    const scopes: string[] = [];
    const run = async ({ scope }: ChatTurnLog): Promise<ChatResponse> => {
      scopes.push(scope);
      return { reply: "ok" };
    };
    await runChatTurn(root, { thread: A, scope: "projects/a", message: "one" }, run, { title: untitled });
    await rm(path.join(root, "projects/a"), { recursive: true });
    await runChatTurn(root, { thread: A, scope: "projects/a", message: "two" }, run, { title: untitled });
    expect(scopes).toEqual(["projects/a", ""]);

    await scoped(root, "projects/a");
    expect(await listThreads(root)).toEqual([expect.objectContaining({ id: A, scope: "" })]);
    expect((await listThreads(root))[0].formerScope).toBeUndefined();
  });
});

describe("a thread's allowances", () => {
  // Each turn's allowances, as the run is handed them.
  function recording(seen: string[][]) {
    return async ({ allowed }: ChatTurnLog): Promise<ChatResponse> => {
      seen.push(allowed);
      return { reply: "ok" };
    };
  }

  it("hands each turn the folders the user allowed, as the disk spells them, until taken back", async () => {
    const root = space();
    await scoped(root, "projects/a", "projects/b");
    const seen: string[][] = [];
    const turn = (message: string) =>
      runChatTurn(root, { thread: A, scope: "projects/a", message }, recording(seen), { title: untitled });
    await turn("one");
    expect(await allowInThread(root, { id: A, folder: "Projects/B", allow: true })).toEqual([{ folder: "projects/b" }]);
    expect(await allowInThread(root, { id: A, folder: "projects/b", allow: true })).toEqual([{ folder: "projects/b" }]);
    await turn("two");
    expect((await listThreads(root))[0].allowed).toEqual([{ folder: "projects/b" }]);
    expect((await openThread(root, A))?.thread.allowed).toEqual([{ folder: "projects/b" }]);

    expect(await allowInThread(root, { id: A, folder: "projects/b", allow: false })).toEqual([]);
    await turn("three");
    expect(seen).toEqual([[], ["projects/b"], []]);
    expect((await listThreads(root))[0].allowed).toBeUndefined();
  });

  it("allows a folder there is, and only for a thread there is", async () => {
    const root = space();
    await scoped(root, "projects/a");
    await runChatTurn(root, { thread: A, scope: "projects/a", message: "one" }, answering("ok"), { title: untitled });
    await expect(allowInThread(root, { id: A, folder: "gone", allow: true })).rejects.toMatchObject({ status: 404 });
    await expect(allowInThread(root, { id: A, folder: "lib:footage/x", allow: true })).rejects.toMatchObject({
      status: 404,
    });
    await expect(allowInThread(root, { id: A, folder: "../outside", allow: true })).rejects.toThrow();
    expect(await allowInThread(root, { id: B, folder: "projects", allow: true })).toBeUndefined();
    expect(await allowInThread(root, { id: A, folder: "", allow: true })).toEqual([{ folder: "" }]);
  });

  it("allows a library's folder only while the library's Assistant setting is Read & write", async () => {
    const root = space();
    const folder = tempDir("pragma-threads-footage-");
    await mkdir(path.join(folder, "Day1"));
    await writeFile(
      path.join(root, "_libraries.json"),
      JSON.stringify({ libraries: [{ id: "footage", label: "Footage" }] }),
    );
    const locate = (location: { access: "read-write" | "read-only"; assistant?: "read-write" | "read-only" }) => {
      const config = loadGlobalConfig();
      const id = idOf(root);
      const entry = config.spaces?.[id];
      if (!entry) throw new Error("not registered");
      const libraries = { footage: { path: folder, ...location } };
      saveGlobalConfig({ ...config, spaces: { ...config.spaces, [id]: { ...entry, libraries } } });
    };
    await runChatTurn(root, { thread: A, scope: "", message: "one" }, answering("ok"), { title: untitled });
    const allow = (at: string) => allowInThread(root, { id: A, folder: at, allow: true });

    locate({ access: "read-write" });
    await expect(allow("lib:footage/day1")).rejects.toMatchObject({ status: 403 });
    locate({ access: "read-write", assistant: "read-only" });
    await expect(allow("lib:footage/day1")).rejects.toMatchObject({ status: 403 });
    locate({ access: "read-only", assistant: "read-write" });
    await expect(allow("lib:footage/day1")).rejects.toMatchObject({ status: 403 });

    locate({ access: "read-write", assistant: "read-write" });
    expect(await allow("lib:footage/day1")).toEqual([{ folder: "lib:footage/Day1" }]);
    expect(await allow("lib:footage")).toEqual([{ folder: "lib:footage/Day1" }, { folder: "lib:footage" }]);
  });

  it("follows its folder's move, and covers nothing while the folder is gone", async () => {
    const root = space();
    await scoped(root, "projects/a", "projects/b");
    const seen: string[][] = [];
    const turn = (message: string) =>
      runChatTurn(root, { thread: A, scope: "projects/a", message }, recording(seen), { title: untitled });
    await turn("one");
    await allowInThread(root, { id: A, folder: "projects/b", allow: true });
    await rename(path.join(root, "projects"), path.join(root, "archive"));
    await moveThreads(root, "projects", "archive");
    expect((await listThreads(root))[0]).toMatchObject({ scope: "archive/a", allowed: [{ folder: "archive/b" }] });

    await rename(path.join(root, "archive/b"), path.join(root, "b-later"));
    expect((await listThreads(root))[0].allowed).toEqual([{ folder: "archive/b", gone: true }]);
    await turn("two");
    await rename(path.join(root, "b-later"), path.join(root, "archive/b"));
    await turn("three");
    expect(seen).toEqual([[], [], ["archive/b"]]);
  });

  it("reads a log without allowances as none, and skips a line that names no folder", async () => {
    const root = space();
    await runChatTurn(root, { thread: A, scope: "", message: "one" }, answering("One."), { title: untitled });
    const file = path.join(globalThreadsDir(idOf(root)), `${A}.jsonl`);
    await appendFile(file, '{"type":"allowed","at":1}\n');
    expect((await listThreads(root))[0].allowed).toBeUndefined();
    const seen: string[][] = [];
    await runChatTurn(root, { thread: A, scope: "", message: "two" }, recording(seen), { title: untitled });
    expect(seen).toEqual([[]]);
  });
});

describe("a thread's images", () => {
  const png = { mediaType: "image/png", data: new Uint8Array([137, 80, 78, 71, 1, 2, 3]) };
  // Read back as a Buffer, which compares unequal to the bytes it holds.
  const plain = (image: { mediaType: string; data: Uint8Array } | undefined) =>
    image && { mediaType: image.mediaType, data: [...image.data] };
  const fox = { card: "c1", model: "gemini/nano", prompt: "A red fox, in snow at dusk" };

  async function threadWithImage(root: string) {
    await runChatTurn(root, { thread: A, scope: "", message: "a fox?" }, answering("Here's a card."), {
      title: untitled,
    });
    const image = await keepChatImage(idOf(root), A, fox, png);
    if (!image) throw new Error("no thread to keep it");
    return image;
  }

  it("keeps an image with its thread, not in the space, named by its prompt and numbered past the others", async () => {
    const root = space();
    const first = await threadWithImage(root);
    expect(first).toEqual({ name: "A red fox 1.png", model: "gemini/nano", prompt: fox.prompt });
    const second = await keepChatImage(idOf(root), A, fox, { mediaType: "image/jpeg", data: png.data });
    expect(second?.name).toBe("A red fox 2.jpg");

    const dir = path.join(globalThreadsDir(idOf(root)), A);
    expect((await readdir(dir)).sort()).toEqual(["A red fox 1.png", "A red fox 2.jpg"]);
    expect(await readdir(root)).not.toContain("A red fox 1.png");
    expect(plain(await readChatImage(root, A, "A red fox 1.png"))).toEqual(plain(png));
    expect(await readChatImage(root, A, "A red fox 3.png")).toBeUndefined();
    expect(await keepChatImage(idOf(root), B, fox, png)).toBeUndefined();
  });

  it("shows each image on the card that asked for it, and tells the model it was made", async () => {
    const root = space();
    await threadWithImage(root);
    await recordInThread(root, { id: A, card: { id: "c1", text: ["Generated 1 image."] } });
    expect((await openThread(root, A))?.entries).toEqual([
      { kind: "asked", text: "a fox?" },
      { kind: "answered", reply: "Here's a card." },
      {
        kind: "card",
        text: ["Generated 1 image."],
        images: [{ name: "A red fox 1.png", model: "gemini/nano", prompt: fox.prompt }],
      },
    ]);

    const seen: ChatMessage[][] = [];
    await runChatTurn(root, { thread: A, scope: "", message: "nice" }, answering("Glad.", seen), { title: untitled });
    expect(seen[0]?.[1]?.content).toBe(
      "Here's a card.\n\n(The user generated an image on gemini/nano from the prompt " +
        '"A red fox, in snow at dusk". It\'s kept with this thread as "A red fox 1.png", not in the space.)',
    );
  });

  it("hands a turn the images the thread keeps, by name, to read", async () => {
    const root = space();
    await threadWithImage(root);
    let names: string[] = [];
    let read: ChatImageData | undefined;
    await runChatTurn(
      root,
      { thread: A, scope: "", message: "look at it" },
      async ({ images }) => {
        names = images.names;
        read = await images.read("A red fox 1.png");
        return { reply: "Seen.", lookedAtChatImages: ["A red fox 1.png"] };
      },
      { title: untitled },
    );
    expect(names).toEqual(["A red fox 1.png"]);
    expect(plain(read)).toEqual(plain(png));
    expect((await openThread(root, A))?.entries.at(-1)).toEqual({
      kind: "answered",
      reply: "Seen.",
      lookedAtChatImages: ["A red fox 1.png"],
    });
  });

  it("hands a turn an AVIF the thread keeps as a WebP, a type a model takes", async () => {
    const root = space();
    await threadWithImage(root);
    const name = await keepChatFile(root, A, "frame.avif", await avif());
    let read: ChatImageData | undefined;
    await runChatTurn(
      root,
      { thread: A, scope: "", message: "look at it" },
      async ({ images }) => {
        read = await images.read(name);
        return { reply: "Seen." };
      },
      { title: untitled },
    );
    expect(read?.mediaType).toBe("image/webp");
    expect(read && (await decoded(read.data))).toEqual({ format: "webp", width: 40, height: 30 });
  });

  it("keeps the skills an answer read with it", async () => {
    const root = space();
    await runChatTurn(
      root,
      { thread: A, scope: "", message: "review it" },
      answering({ reply: "Reviewed.", usedSkills: ["review"] }),
      { title: untitled },
    );
    expect((await openThread(root, A))?.entries.at(-1)).toEqual({
      kind: "answered",
      reply: "Reviewed.",
      usedSkills: ["review"],
    });
  });

  it("saves a copy into a folder, stepping around a taken name, and lists it on the image", async () => {
    const root = space();
    const { name } = await threadWithImage(root);
    expect(await saveChatImage(root, { id: A, image: name, folder: "" })).toBe("A red fox 1.png");
    expect(await saveChatImage(root, { id: A, image: name, folder: "" })).toBe("A red fox 1 2.png");
    expect(new Uint8Array(await readFile(path.join(root, "A red fox 1.png")))).toEqual(png.data);
    expect((await readdir(root)).filter((entry) => entry.endsWith(".tmp"))).toEqual([]);

    const card = (await openThread(root, A))?.entries.find((entry) => entry.kind === "card");
    expect(card?.kind === "card" && card.images?.[0]?.saved).toEqual(["A red fox 1.png", "A red fox 1 2.png"]);
  });

  it("steps around a name that only folds onto one taken, and saves nothing for a folder or image that's gone", async () => {
    const root = space();
    const { name } = await threadWithImage(root);
    await mkdir(path.join(root, "art"));
    await writeFile(path.join(root, "art", "a RED fox 1.png"), "taken");
    expect(await saveChatImage(root, { id: A, image: name, folder: "art" })).toBe("art/A red fox 1 2.png");

    const missing = await saveChatImage(root, { id: A, image: name, folder: "missing" }).catch(
      (error: unknown) => error,
    );
    expect(missing).toBeInstanceOf(ChatImageSaveError);
    expect([(missing as ChatImageSaveError).status, (missing as ChatImageSaveError).message]).toEqual([
      404,
      "No such folder",
    ]);
    expect(await saveChatImage(root, { id: A, image: "other 1.png", folder: "art" })).toBeUndefined();
    expect((await readdir(path.join(root, "art"))).sort()).toEqual(["A red fox 1 2.png", "a RED fox 1.png"]);
  });

  it("names a saved copy to the model with its link", async () => {
    const root = space();
    const { name } = await threadWithImage(root);
    await saveChatImage(root, { id: A, image: name, folder: "" });
    const seen: ChatMessage[][] = [];
    await runChatTurn(root, { thread: A, scope: "", message: "where?" }, answering("There.", seen), {
      title: untitled,
      linkTo: (rootedPath) => `[[${rootedPath}]]`,
    });
    expect(seen[0]?.[1]?.content).toMatch(
      /\(The user saved a copy of "A red fox 1\.png" at `A red fox 1\.png`\. Its link is \[\[A red fox 1\.png\]\]\.\)$/,
    );
  });

  it("names to the model the references an image was made from, a path with its link", async () => {
    const root = space();
    const { name } = await threadWithImage(root);
    const references = [
      { pin: 1, path: "art/fox.png" },
      { pin: 2, image: name },
    ];
    const made = await keepChatImage(idOf(root), A, { ...fox, prompt: "@image_1 at night", references }, png);
    expect(made).toEqual({ name: "at night 1.png", model: fox.model, prompt: "@image_1 at night", references });
    const card = (await openThread(root, A))?.entries.find((entry) => entry.kind === "card");
    expect(card?.kind === "card" && card.images?.[1]).toEqual(made);

    const seen: ChatMessage[][] = [];
    await runChatTurn(root, { thread: A, scope: "", message: "and?" }, answering("There.", seen), {
      title: untitled,
      linkTo: (rootedPath) => `[[${rootedPath}]]`,
    });
    expect(seen[0]?.[1]?.content).toContain(
      'from the prompt "@image_1 at night" and the reference images @image_1, `art/fox.png` ([[art/fox.png]]); ' +
        '@image_2, "A red fox 1.png" from this thread. It\'s kept with this thread as "at night 1.png"',
    );
  });

  it("reads references as a path or a thread's image under a pin a prompt can name, no pin twice", () => {
    expect(
      isChatImageReferences([
        { pin: 1, path: "a.png" },
        { pin: 30, image: "b 1.png" },
      ]),
    ).toBe(true);
    expect(isChatImageReferences([])).toBe(true);
    for (const bad of [
      [{ pin: 0, path: "a.png" }],
      [{ pin: 31, path: "a.png" }],
      [{ pin: 1.5, path: "a.png" }],
      [{ pin: 1, path: "a.png", image: "b 1.png" }],
      [{ pin: 1 }],
      [
        { pin: 2, path: "a.png" },
        { pin: 2, path: "b.png" },
      ],
      { pin: 1, path: "a.png" },
    ]) {
      expect(isChatImageReferences(bad)).toBe(false);
    }
    // An image line keeps its other fields when its references can't be read.
    const line = { type: "image", at: 1, card: "c1", name: "fox 1.png", model: "m", prompt: "a fox" };
    const [event] = parseThreadLog(JSON.stringify({ ...line, references: [{ pin: 0, path: "a.png" }] }));
    expect(event).toEqual(line);
  });

  it("deletes a thread's images with it", async () => {
    const root = space();
    await threadWithImage(root);
    await deleteThread(root, A);
    expect(await readChatImage(root, A, "A red fox 1.png")).toBeUndefined();
    expect(await readdir(globalThreadsDir(idOf(root)))).toEqual([]);
  });

  it("skips a line naming an image or a copy that leaves out what it was", () => {
    const lines = [
      { type: "image", at: 1, card: "c1", name: "fox 1.png", model: "m" },
      { type: "image", at: 2, card: "c1", name: "fox 1.png", model: "m", prompt: "a fox" },
      { type: "saved", at: 3, image: "fox 1.png" },
      { type: "saved", at: 4, image: "fox 1.png", path: "art/fox 1.png" },
    ];
    expect(parseThreadLog(lines.map((line) => JSON.stringify(line)).join("\n")).map((event) => event.at)).toEqual([
      2, 4,
    ]);
  });

  it("names an image by its prompt's first words, up to the first clause's end", () => {
    expect(chatImageStem("a red fox in snow at dusk, low sun")).toBe("a red fox in snow");
    expect(chatImageStem("Portrait: a woman in a hat")).toBe("Portrait");
    expect(chatImageStem("  logo.png for the site")).toBe("logo");
    expect(chatImageStem("cats/dogs")).toBe("cats-dogs");
    expect(chatImageStem("x".repeat(100))).toHaveLength(48);
    expect(chatImageStem("...")).toBe("image");
    expect(chatImageStem("@image_1 at night, stars")).toBe("at night");
    expect(chatImageStem("@image_2")).toBe("image");
  });
});

// A file the user drops or pastes is kept with the thread, never in the
// space, and a turn carries it, or an entry of the space, by name.
describe("a thread's added files", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);

  it("keeps a file under its own name, stepping around a taken one, and none of another kind", async () => {
    const root = space();
    expect(await keepChatFile(root, A, "notes.md", bytes("# Notes\n"))).toBe("notes.md");
    expect(await keepChatFile(root, A, "notes.md", bytes("# More\n"))).toBe("notes 2.md");
    expect(await keepChatFile(root, A, "NOTES.png", bytes("png"))).toBe("NOTES 3.png");
    await expect(keepChatFile(root, A, "run.exe", bytes("MZ"))).rejects.toThrow("Not a name for a thread's file");
    await expect(keepChatFile(root, A, "logo.svg", bytes("<svg/>"))).rejects.toThrow();
    const dir = path.join(globalThreadsDir(idOf(root)), A);
    expect((await readdir(dir)).sort()).toEqual(["NOTES 3.png", "notes 2.md", "notes.md"]);
    expect(await readdir(root)).not.toContain("notes.md");
    // Served as a picture only when it is one.
    expect(await readChatImage(root, A, "notes.md")).toBeUndefined();
    expect(await readChatImage(root, A, "NOTES 3.png")).toBeDefined();
  });

  it("keeps attachments on the message and uses a reference for uploaded text on later turns", async () => {
    const root = space();
    await keepChatFile(root, A, "photo.png", bytes("png"));
    await keepChatFile(root, A, "scene.md", bytes("INT. KITCHEN"));
    const regions = [{ label: "Red car", box: [0.5, 0.5, 0.25, 0.25] as const }];
    const attached = [{ path: "cast", folder: true as const }, { file: "photo.png", regions }, { file: "scene.md" }];
    let first: ChatTurnLog | undefined;
    await runChatTurn(
      root,
      { thread: A, scope: "", message: "use these", attached },
      async (log) => {
        first = log;
        return { reply: "Done." };
      },
      { title: untitled, linkTo: (rooted) => `[[${rooted}]]` },
    );
    expect(first?.images.names).toEqual(["photo.png"]);
    expect(first?.fileText("scene.md")).toBe("INT. KITCHEN");
    expect(first?.attachmentNames).toEqual([]);
    expect((await openThread(root, A))?.entries[0]).toEqual({ kind: "asked", text: "use these", attached });

    const seen: ChatMessage[][] = [];
    await runChatTurn(root, { thread: A, scope: "", message: "again" }, answering("Ok.", seen), {
      title: untitled,
      linkTo: (rooted) => `[[${rooted}]]`,
    });
    expect(seen[0]?.[0]?.content).toBe(
      [
        "use these",
        "(The user attached the folder `cast`. Its link is [[cast]].)",
        '(The user added the image "photo.png" to this thread, @image_1 in the message. It\'s kept with this ' +
          "thread, not in the space. " +
          "The user selected regions on it: @red_car [0.500, 0.500, 0.250, 0.250]. Each box is [x, y, width, " +
          "height] in fractions of the picture's width and height from its top left corner.)",
        '(Thread attachment "scene.md" (12 characters).)',
      ].join("\n\n"),
    );
  });

  it("keeps a space PDF's link and names its text snapshot for later reads", async () => {
    const root = space();
    await keepChatFile(root, A, "terms.pdf.md", bytes("## Page 1\n\nClause one"));
    const attached = [{ path: "docs/terms.pdf", text: "terms.pdf.md" }];
    let first: ChatTurnLog | undefined;
    await runChatTurn(
      root,
      { thread: A, scope: "", message: "read this", attached },
      async (log) => {
        first = log;
        return { reply: "Done." };
      },
      { title: untitled },
    );
    expect(first?.fileText("terms.pdf.md")).toBe("## Page 1\n\nClause one");
    await runChatTurn(
      root,
      { thread: A, scope: "", message: "again" },
      async ({ history, attachmentNames, fileText }) => {
        expect(attachmentNames).toEqual(["terms.pdf.md"]);
        expect(fileText("terms.pdf.md")).toBe("## Page 1\n\nClause one");
        expect(history[0].content).toBe(
          "read this\n\n(The user attached the PDF `docs/terms.pdf`. Its link is [[docs/terms.pdf]]. " +
            'Thread attachment "terms.pdf.md" (21 characters). Sections include page-1.)',
        );
        return { reply: "Ok." };
      },
      { title: untitled, linkTo: (rooted) => `[[${rooted}]]` },
    );
  });

  it("offers only the truncated file for immediate retrieval and skips missing copies", async () => {
    const root = space();
    const body = "a".repeat(ATTACHED_TEXT_CHARS);
    await keepChatFile(root, A, "fits.txt", bytes(body));
    await keepChatFile(root, A, "long.csv", bytes(`${body}extra`));
    const attached = [
      { file: "fits.txt" },
      { file: "long.csv" },
      { file: "gone.md" },
      { path: "gone.pdf", text: "gone.pdf.md" },
    ];
    await runChatTurn(
      root,
      { thread: A, scope: "", message: "read", attached },
      async (log) => {
        expect(log.attachmentNames).toEqual(["long.csv"]);
        return { reply: "Ok." };
      },
      { title: untitled },
    );
    await runChatTurn(
      root,
      { thread: A, scope: "", message: "again" },
      async (log) => {
        expect(log.attachmentNames).toEqual(["fits.txt", "long.csv"]);
        expect(log.history[0].content).toContain('added "gone.md" to this thread, which no longer keeps it');
        expect(log.history[0].content).toContain("attached the PDF `gone.pdf`. This thread no longer keeps its text.");
        expect(log.history[0].content.length).toBeLessThan(400);
        return { reply: "Ok." };
      },
      { title: untitled },
    );
  });

  it("hands a turn the pictures added to the thread from the space or a library, on any turn, each once", async () => {
    const root = space();
    await keepChatFile(root, A, "photo.png", bytes("png"));
    const first = [{ path: "cast/lina.png" }, { path: "cast", folder: true as const }, { path: "notes.md" }];
    await runChatTurn(
      root,
      { thread: A, scope: "", message: "these", attached: first },
      async () => ({ reply: "Ok." }),
      {
        title: untitled,
      },
    );
    let added: string[] = [];
    const second = [{ path: "lib:stills/coat.png" }, { path: "cast/lina.png" }, { file: "photo.png" }];
    await runChatTurn(
      root,
      { thread: A, scope: "", message: "and these", attached: second },
      async (log) => {
        added = log.addedPictures;
        return { reply: "Ok." };
      },
      { title: untitled },
    );
    expect(added).toEqual(["cast/lina.png", "lib:stills/coat.png"]);
  });

  it("cuts a long file's text where the limit falls, and says so", () => {
    const text = "x".repeat(ATTACHED_TEXT_CHARS + 5);
    expect(attachedText("A file:", text)).toBe(
      `A file:\n<attached>\n${"x".repeat(ATTACHED_TEXT_CHARS)}\n</attached>\n` +
        "(Cut here: the file goes on for 5 more characters.)",
    );
  });

  it("reads what a turn carries as paths and files a thread keeps, and skips a line that holds anything else", () => {
    expect(isChatAttachments([{ path: "a.md" }, { path: "cast", folder: true }, { file: "x.png" }])).toBe(true);
    for (const wrong of [[{ path: "a", file: "b" }], [{ file: "" }], [{ path: "a", folder: false }], [{}], "a.md"]) {
      expect(isChatAttachments(wrong)).toBe(false);
    }
    expect(isChatAttachments(Array.from({ length: 21 }, () => ({ path: "a.md" })))).toBe(false);
    const regions = [{ label: "Car", box: [0.1, 0.2, 0.3, 0.4] }];
    expect(
      isChatAttachments([
        { path: "frame.png", regions },
        { file: "photo.jpg", regions },
      ]),
    ).toBe(true);
    for (const wrong of [
      [{ path: "scene.md", regions }],
      [{ path: "stills", folder: true, regions }],
      [{ file: "notes.txt", regions }],
      [{ path: "frame.png", regions: [{ box: [0.5, 0, 0.6, 1] }] }],
    ]) {
      expect(isChatAttachments(wrong)).toBe(false);
    }
    // Only a PDF of the space names the file keeping its text.
    expect(isChatAttachments([{ path: "docs/terms.pdf", text: "terms.pdf.md" }])).toBe(true);
    for (const wrong of [
      [{ path: "notes.md", text: "notes.md.md" }],
      [{ path: "docs", folder: true, text: "docs.md" }],
      [{ file: "terms.pdf.md", text: "terms.pdf.md" }],
      [{ path: "docs/terms.pdf", text: "terms.png" }],
      [{ path: "docs/terms.pdf", text: 3 }],
    ]) {
      expect(isChatAttachments(wrong)).toBe(false);
    }
    const line = JSON.stringify({ type: "asked", at: 1, text: "hi", attached: [{ nope: 1 }] });
    expect(parseThreadLog(line)).toEqual([{ type: "asked", at: 1, text: "hi" }]);
  });
});
