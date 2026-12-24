import { expect, it, vi } from "vitest";
import type { ChatMessage, ReadPage } from "../../src/protocol/api.ts";
import { PASSAGE_CHARS } from "../../src/server/chatAttachments.ts";
import { runChatOn } from "../../src/server/chatHandler.ts";
import { compactHistory, replyPassage } from "../../src/server/chatHistory.ts";
import { pageAnswerText, type WebResult, wholePageText } from "../../src/server/readPages.ts";
import { modelHistory } from "../../src/server/threadLog.ts";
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

const page = { file: "guide.md", title: "Guide", url: "https://site.example/guide", readAt: 1 };

function webHistory(readPages: ReadPage[], markdown: string, question = page.url) {
  const inHistory = new Map<string, WebResult>();
  const history = modelHistory(
    [
      { type: "asked", at: 1, text: question },
      { type: "answered", at: 2, reply: "Done.", readPages },
    ],
    undefined,
    () => markdown,
    undefined,
    inHistory,
  );
  return { inHistory, history: [...history, ...recent] };
}

it("previews only generated web blocks and keeps their numbers, user text and duplicate references intact", () => {
  const header = wholePageText(page, "");
  const body = `${"a".repeat(159 - header.length)}🌐${"b".repeat(1_200)}🌐${"c".repeat(79)}`;
  const question = `Preserve this example.\n\n[Web result 1]\n${header}${body}`;
  const other = { ...page, file: "other.md", url: "https://site.example/other" };
  const { history, inHistory } = webHistory([page, page, other], body, question);
  const first = compactHistory(history, undefined, inHistory);
  const shown = first.messages[0].content;
  expect(shown.isWellFormed()).toBe(true);
  expect(shown.startsWith(question)).toBe(true);
  expect(shown.slice(question.length)).not.toContain("b".repeat(200));
  expect(shown).toMatch(/read_web_result 1.*\[Same as web result 1\].*read_web_result 2/s);
  expect(first.webResults.get(1)).toBe(header + body);
  expect(first.webResults.get(2)).toBe(wholePageText(other, body));
  expect(first.fullPages.size).toBe(0);
  expect(first.lastPreview).toBe(0);
  expect(inHistory.size).toBe(2);
  expect(history[0].content).not.toContain("read_web_result");
  const later = compactHistory([...history, ...exchange("Next.")], undefined, inHistory);
  expect(later.messages[0]).toEqual(first.messages[0]);

  const named = compactHistory(history, undefined, inHistory, "Quote web result 2.");
  expect(named.messages).toEqual(history);
  expect(named.webResults.size).toBe(0);
  expect(named.fullPages).toEqual(inHistory);
});

it("keeps only the requested web results whole and their duplicate references valid for this turn", () => {
  const pages = [page, page, { ...page, readAt: 60_000 }, { ...page, readAt: 120_000 }];
  const markdown = "Long page. ".repeat(300);
  const { history, inHistory } = webHistory(pages, markdown, "Quote web result 3.");
  const compact = (message: string) => compactHistory(history, undefined, inHistory, message);
  const baseline = compact("Continue.");
  const named = compact("Compare [Web result 1] with WEB RESULT #2 and web result 1.");
  expect(named.messages[0].content).toContain(wholePageText(page, markdown));
  expect(named.messages[0].content).toContain(wholePageText(pages[2], markdown));
  expect(named.messages[0].content).not.toContain(wholePageText(pages[3], markdown));
  expect(named.messages[0].content).toContain("[Same as web result 1]");
  expect(named.messages[0].content).toContain("read_web_result 3");
  expect([...named.fullPages.values()].map((p) => p.number)).toEqual([1, 2]);
  expect([...named.webResults.keys()]).toEqual([3]);
  expect(named.lastPreview).toBeUndefined();
  expect(compact("Compare web results 1 and 2.")).toEqual(named);
  expect(compact("Compare web results 1, 2, and 3.")).toEqual(baseline);
  expect(compact("Quote result 1, web result 10, web result 2nd, web result 3.5 or subweb result 1.")).toEqual(
    baseline,
  );
  expect(compact("Continue.")).toEqual(baseline);
});

it("keeps oversized or token-dense results on demand even when named", () => {
  const body = "x".repeat(PASSAGE_CHARS - wholePageText(page, "").length);
  const compact = (text: string) => {
    const { history, inHistory } = webHistory([page], text);
    return compactHistory(history, undefined, inHistory, "Quote web result 1.");
  };
  expect(compact(body).webResults.size).toBe(0);
  const over = `${body}x`;
  expect(compact(over).webResults.get(1)).toBe(wholePageText(page, over));
  const table = "7,8,0,9,2,5,0,6,3\n".repeat(300);
  expect(compact(table).webResults.get(1)).toBe(wholePageText(page, table));
});

function attachments(texts: string[]) {
  return texts.map((text, i) => ({ name: `file${i}.md`, body: text, text }));
}

it("shares one expansion budget across named attachments and web results", () => {
  const { history, inHistory } = webHistory([page], "a".repeat(4_000));
  const compact = (texts: string[]) =>
    compactHistory(history, undefined, inHistory, "Compare web result 1 and draft.md.", attachments(texts));
  const small = ["draft.md", "b".repeat(3_000)];
  const fits = compact(small);
  expect(fits.attachments).toEqual(attachments(small));
  expect(fits.webResults.size).toBe(0);
  for (const extra of ["c".repeat(1_000), "1,2,3,".repeat(500)]) {
    const over = compact([...small, extra]);
    expect(over.attachments).toEqual([]);
    expect(over.webResults.size).toBe(1);
  }
});

it("keeps expensive attachment requests on demand even in short threads", () => {
  const compact = (texts: string[]) => compactHistory([], undefined, undefined, "Read both files.", attachments(texts));
  const short = ["Short notes.", "More notes."];
  expect(compact(short).attachments).toEqual(attachments(short));
  expect(compact(["a".repeat(4_000), "b".repeat(4_001)]).attachments).toEqual([]);
  expect(compact(["1,2,3,".repeat(250)]).attachments).toEqual([]);
});

it("leaves room for the reader when supplying only part of an attachment", () => {
  const text = "word ".repeat(1_200);
  const file = { name: "draft.md", body: text, text };
  expect(compactHistory([], undefined, undefined, "Read draft.md.", [file]).attachments).toEqual([file]);
  const section = { ...file, section: "pricing" };
  expect(compactHistory([], undefined, undefined, "Read draft.md#pricing.", [section]).attachments).toEqual([]);
});

it("includes the original answer and headings for a named result without adding the rest of the page", () => {
  const source = "## Price\n\nUnquoted source. ".repeat(500);
  const answer = { ...page, query: "cost", answer: "The price is $9. ".repeat(160) };
  const { history, inHistory } = webHistory([answer], source);
  const named = compactHistory(history, undefined, inHistory, "Quote web result 1.");
  expect(named.messages[0].content).toContain(pageAnswerText(answer, source));
  expect(named.messages[0].content).not.toContain("Unquoted source.");
  expect(named.webResults.size).toBe(0);
});

it("marks the last stable preview before a requested page even when a later reply is shortened", () => {
  const { history, inHistory } = webHistory([page], "a".repeat(3_000));
  const shifted = new Map([...inHistory].map(([key, result]) => [key, { ...result, index: 2 }]));
  const thread = [...exchange("b".repeat(3_000)), ...history, ...exchange("Continue.")];
  const named = compactHistory(thread, undefined, shifted, "Quote web result 1.");
  expect(named.messages[2]).toEqual(history[0]);
  expect(named.messages[5].content).toContain("read_chat_reply 3");
  expect(named.lastPreview).toBe(1);
});

it("keeps small web savings in full and avoids caching past a pending reply preview", () => {
  const small = webHistory([page], "a".repeat(1_500));
  const kept = compactHistory(small.history, undefined, small.inHistory);
  expect(kept.messages).toEqual(small.history);
  expect(kept.fullPages).toEqual(small.inHistory);
  expect(kept.webResults.size).toBe(0);

  const { history, inHistory } = webHistory([page], "a".repeat(3_000));
  const earlier = exchange("b".repeat(1_500));
  const shifted = new Map([...inHistory].map(([key, result]) => [key, { ...result, index: 2 }]));
  const pending = compactHistory([...earlier, ...history], undefined, shifted);
  expect(pending.webResults.size).toBe(1);
  expect(pending.lastPreview).toBeUndefined();
  expect(compactHistory([...earlier, ...history], undefined, inHistory).webResults.size).toBe(0);
});

it("pages through the exact earlier answer and card without exposing the rest of the source", async () => {
  isolateConfig();
  const source = "## Price\n\nUnquoted source. ".repeat(500);
  const answer = { ...page, query: "cost", answer: "The price is $9. ".repeat(500) };
  const { history, inHistory } = webHistory([answer], source);
  const full = pageAnswerText(answer, source);
  const name = "read_web_result";
  const read = { name, input: { result: 1 } };
  const model = scriptedAssistant([
    read,
    { name, input: { result: 1, offset: 0, length: 8_000 } },
    { name, input: { result: 1, offset: 8_000 } },
    { name, input: { result: 1, query: "Unquoted source" } },
  ]);
  const never = vi.fn(async () => {
    throw new Error("No read expected.");
  });
  const activity = { read: vi.fn(), staged: vi.fn(), listed: vi.fn() };
  const response = await runChatOn(model, tempSpace(), { view: "none" }, history, "Review the earlier answer.", {
    mode: "viewing",
    pages: { userTexts: [page.url], read: [answer], readFile: never, keepFile: never, distill: never, inHistory },
    activity,
  });
  const output = (step: number) => model.doStreamCalls[step].prompt.at(-1);
  expect(output(1)).toMatchObject({
    content: [{ output: { value: { result: 1, offset: 0, next: 8_000, text: full.slice(0, 8_000) } } }],
  });
  expect(output(2)).toMatchObject({
    content: [{ output: { value: { result: 1, offset: 0, next: 8_000, text: expect.stringMatching(/same text/i) } } }],
  });
  expect(output(3)).toMatchObject({
    content: [{ output: { value: { result: 1, offset: 8_000, text: full.slice(8_000) } } }],
  });
  expect(output(4)).toMatchObject({ content: [{ output: { type: "error-text" } }] });
  expect(never).not.toHaveBeenCalled();
  expect(activity.read).toHaveBeenCalledTimes(3);
  expect(response.readPages).toBeUndefined();
});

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
  const model = scriptedAssistant([
    { name: query.name, input: { ...query.input, offset: 0, length: 2_000 } },
    query,
    { name: query.name, input: { reply: 1, offset: 2_300 } },
  ]);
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
