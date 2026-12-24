import { expect, it } from "vitest";
import type { ChatMessage } from "../../src/protocol/api.ts";
import { runChatOn } from "../../src/server/chatHandler.ts";
import { compactHistory, replyPassage } from "../../src/server/chatHistory.ts";
import { openThread, recordInThread, runChatTurn } from "../../src/server/threads.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";
import { scriptedAssistant } from "../support/scriptedAssistant.ts";

function exchange(content: string): ChatMessage[] {
  return [
    { role: "user", content: "Review the draft." },
    { role: "assistant", content },
  ];
}

const recent = Array.from({ length: 4 }, (_, i) => exchange(`New draft ${i}.${"x".repeat(3_000)}`)).flat();

it("keeps recent answers and small savings intact, including short replies with long notes", () => {
  const reply = "Done.";
  const history = [
    ...exchange(`${reply}\n\n${"Outcome. ".repeat(500)}`),
    ...exchange("small savings ".repeat(80)),
    ...recent,
  ];
  const { messages, replies } = compactHistory(history, new Map([[1, reply.length]]));
  expect(messages).toEqual(history);
  expect(replies.size).toBe(0);
});

it("keeps previews stable across failed turns and new replies without splitting Unicode characters", () => {
  const body = `${"a".repeat(159)}🌐${"b".repeat(3_000)}🌐${"c".repeat(79)}`;
  const history = [
    ...exchange("Done."),
    { role: "user" as const, content: "A failed turn." },
    ...exchange(body),
    ...recent,
  ];
  const first = compactHistory(history);
  const later = compactHistory([...history, ...exchange("Continue.")]);
  expect(first.messages[4].content.isWellFormed()).toBe(true);
  expect(first.messages[4].content).toContain("read_chat_reply 2");
  expect(later.messages.slice(0, 5)).toEqual(first.messages.slice(0, 5));
  expect(later.replies.get(2)).toBe(body);
  expect(history[4].content).toBe(body);
});

it("finds a literal in omitted text and continues through the same reply in bounded passages", () => {
  const body = `${"a".repeat(7_999)}🌐[Part 2]${"b".repeat(3_000)}`;
  const { replies } = compactHistory([...exchange("first ".repeat(500)), ...exchange(body), ...recent]);
  const first = replyPassage(replies, { reply: 2 });
  expect(first.next).toBe(7_999);
  const rest = replyPassage(replies, { reply: 2, offset: first.next });
  expect(first.text + rest.text).toBe(body);
  expect(replyPassage(replies, { query: "[Part 2]", length: 8 })).toEqual({
    reply: 2,
    text: "[Part 2]",
    offset: 8_001,
    next: 8_009,
  });
  expect(() => replyPassage(replies, { query: "[part 2]" })).toThrow("No exact match");
  expect(() => replyPassage(replies, {})).toThrow("preview number");
  expect(() => replyPassage(replies, { reply: 3 })).toThrow("number marked on a preview");
  expect(() => replyPassage(replies, { query: "New draft" })).toThrow("No exact match");
  expect(() => replyPassage(replies, { query: "Review the draft." })).toThrow("No exact match");
});

it("allows reading previews in Viewing before and after loading other permitted tools", async () => {
  isolateConfig();
  const root = tempSpace();
  const message = "Review the draft.";
  const model = scriptedAssistant([
    { name: "read_chat_reply", input: { query: "Only here", length: 9 } },
    { name: "load_more_tools", input: {} },
    { name: "read_chat_reply", input: { reply: 1, offset: 1_509, length: 3 } },
  ]);
  const history = [...exchange(`${"a".repeat(1_500)}Only here${"b".repeat(1_500)}`), ...recent];
  const result = await runChatOn(model, root, { view: "none" }, history, message, { mode: "viewing" });
  for (const { tools } of model.doStreamCalls) {
    expect(tools?.map((each) => each.name)).toContain("read_chat_reply");
    expect(tools?.map((each) => each.name)).not.toContain("propose_edits");
  }
  expect(model.doStreamCalls[1].prompt.at(-1)).toMatchObject({
    content: [{ output: { value: { reply: 1, text: "Only here", next: 1_509 } } }],
  });
  expect(model.doStreamCalls[3].prompt.at(-1)).toMatchObject({
    content: [{ output: { value: { reply: 1, text: "bbb" } } }],
  });
  expect(result.usage).toEqual({ input: 4, output: 4 });
});

it("keeps the reply number and continuation when the same query finds a long passage again", async () => {
  isolateConfig();
  const body = `${"a".repeat(600)}Only here${"b".repeat(2_400)}`;
  const query = { name: "read_chat_reply", input: { query: "Only here" } };
  const model = scriptedAssistant([query, query, { name: "read_chat_reply", input: { reply: 1, offset: 2_300 } }]);
  await runChatOn(model, tempSpace(), { view: "none" }, [...exchange(body), ...recent], "Find the rest.");
  const passage = { reply: 1, offset: 300, next: 2_300 };
  expect(model.doStreamCalls[1].prompt.at(-1)).toMatchObject({
    content: [{ output: { type: "json", value: { ...passage, text: body.slice(300, 2_300) } } }],
  });
  expect(model.doStreamCalls[2].prompt.at(-1)).toMatchObject({
    content: [{ output: { type: "json", value: { ...passage, text: expect.stringMatching(/same text/i) } } }],
  });
  expect(model.doStreamCalls[3].prompt.at(-1)).toMatchObject({
    content: [{ output: { value: { reply: 1, offset: 2_300, text: body.slice(2_300) } } }],
  });
});

it("previews older replies, keeps the user's decisions visible and reads the exact original on demand", async () => {
  isolateConfig();
  const root = tempSpace();
  const thread = "a".repeat(32);
  const title = async () => undefined;
  const notes = ['(The user accepted every proposed change to "a.md".)', '(The user declined the change to "b.md".)'];
  const turns = Array.from({ length: 10 }, (_, i) => ({
    message: i ? `Write draft ${i + 1}.` : `Revise this draft. ${"Keep the footnotes. ".repeat(140)}`,
    reply: `Draft ${i + 1}. ${"A".repeat(1250)}Middle passage.${"B".repeat(1250)}\n\n(End of draft ${i + 1}.)`,
  }));
  for (const [i, { message, reply }] of turns.entries()) {
    await runChatTurn(root, { thread, scope: "", message }, async () => ({ reply }), { title });
    if (i === 0) {
      for (const note of notes) await recordInThread(root, { id: thread, note });
    }
  }

  const model = scriptedAssistant([{ name: "read_chat_reply", input: { reply: 1 } }]);
  const message = "Quote the middle of your first draft.";
  await runChatTurn(
    root,
    { thread, scope: "", message },
    ({ history, noteStarts, scope, allowed }) =>
      runChatOn(model, root, { view: "none" }, history, message, { noteStarts, scope, allowed }),
    { title },
  );

  const [first, second] = model.doStreamCalls;
  const texts = (role: "user" | "assistant") =>
    first.prompt.flatMap((entry) =>
      entry.role === role ? entry.content.flatMap((part) => (part.type === "text" ? [part.text] : [])) : [],
    );
  expect(texts("user")).toEqual([...turns.map((turn) => turn.message), message]);
  const replies = texts("assistant");
  expect(replies[0]).toContain("Draft 1.");
  expect(replies[0]).toContain("read_chat_reply 1");
  expect(replies[0]).not.toContain("Middle passage.");
  expect(replies[0]).toContain(`(End of draft 1.)\n\n${notes.join("\n\n")}`);
  expect(replies.slice(-4)).toEqual(turns.slice(-4).map((turn) => turn.reply));
  expect(first.tools?.map((tool) => tool.name)).toContain("read_chat_reply");
  expect(second.prompt.at(-1)).toMatchObject({
    role: "tool",
    content: [{ toolName: "read_chat_reply", output: { type: "json", value: { offset: 0, text: turns[0].reply } } }],
  });
  expect((await openThread(root, thread))?.entries.slice(0, -2)).toEqual(
    turns.flatMap(({ message, reply }) => [
      { kind: "asked", text: message },
      { kind: "answered", reply },
    ]),
  );
});
