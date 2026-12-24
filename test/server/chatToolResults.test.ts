import type { ModelMessage, ToolCallPart, ToolResultPart } from "ai";
import { expect, it } from "vitest";
import { createSkillReads } from "../../src/server/assistantReading.ts";
import { compactToolResults, createDocumentReads } from "../../src/server/chatToolResults.ts";

const text = "An exact copy.\n".repeat(200);

function call(toolCallId: string, path: string, toolName = "read_space_file"): ToolCallPart {
  return { type: "tool-call", toolCallId, toolName, input: { path } };
}

function result({ toolCallId, toolName }: ToolCallPart): ToolResultPart {
  return { type: "tool-result", toolCallId, toolName, output: { type: "text", value: text } };
}

it("keeps parallel results paired with their calls and only shortens identical reads of the same path", () => {
  const calls = [call("a", "one.md"), call("b", "two.md"), call("c", "one.md")];
  const results = calls.map(result);
  const messages: ModelMessage[] = [
    { role: "assistant", content: calls },
    { role: "tool", content: results },
  ];
  const [request, reply] = compactToolResults(messages, messages);
  expect(request).toEqual(messages[0]);
  expect(reply.content).toEqual([
    results[0],
    results[1],
    { ...results[2], output: { type: "text", value: expect.stringMatching(/same text/i) } },
  ]);
  expect(results[2].output).toEqual({ type: "text", value: text });
});

it("matches listing defaults only for the same folder, entry position and inventory mode", () => {
  const inputs = [
    { folder: "Notes", from: 4, inventory: false },
    { folder: "Notes" },
    { folder: "Notes", from: 4, inventory: true },
    { folder: "lib:notes/", from: 4 },
    { from: 4, folder: "Notes" },
  ];
  const calls: ToolCallPart[] = inputs.map((input, i) => ({
    type: "tool-call",
    toolCallId: String(i),
    toolName: "list_space_files",
    input,
  }));
  const results = calls.map(result);
  const messages: ModelMessage[] = [
    { role: "assistant", content: calls },
    { role: "tool", content: results },
  ];
  const original = structuredClone(messages);
  const [, reply] = compactToolResults(messages, messages);
  expect(reply.content).toEqual([
    ...results.slice(0, -1),
    { ...results.at(-1), output: { type: "text", value: expect.stringMatching(/same text.*for this page/i) } },
  ]);
  expect(messages).toEqual(original);
});

it("shares whole reads and matching ranges of the open file in the order parallel results appear", () => {
  const current: ToolCallPart = { type: "tool-call", toolCallId: "a", toolName: "read_current_document", input: {} };
  const file = call("b", "one.md");
  const range = { ...current, toolCallId: "c", input: { startLine: 1 } };
  const calls = [
    current,
    file,
    range,
    call("d", "two.md"),
    { ...file, toolCallId: "e", input: { path: "one.md", section: "Draft" } },
    { ...file, toolCallId: "f", input: { path: "two.md", startLine: 1 } },
    { ...file, toolCallId: "g", input: { path: "one.md", endLine: 1 } },
    { ...file, toolCallId: "h", input: { path: "one.md", startLine: 2 } },
    { ...file, toolCallId: "i", input: { startLine: 1, path: "one.md" } },
  ];
  const results = [file, current, ...calls.slice(3), range].map(result);
  const messages: ModelMessage[] = [
    { role: "assistant", content: calls },
    { role: "tool", content: results },
  ];
  const [, reply] = compactToolResults(messages, messages, createDocumentReads("one.md"));
  expect(reply.content).toEqual([
    results[0],
    { ...results[1], output: { type: "text", value: expect.stringMatching(/same text.*open document/i) } },
    ...results.slice(2, -1),
    {
      ...results.at(-1),
      output: { type: "text", value: expect.stringMatching(/same text.*line range.*open document/i) },
    },
  ]);
  expect(compactToolResults(messages, messages)).toEqual(messages);
  expect(compactToolResults(messages, messages, createDocumentReads("three.md"))).toEqual(messages);
});

it("shares parallel skill reads only for the listed origin, file and response format", () => {
  const skills = createSkillReads("", [{ folder: "review", user: false }]);
  const documents = createDocumentReads(undefined, [], skills.resolve);
  const main: ToolCallPart = { type: "tool-call", toolCallId: "a", toolName: "read_skill", input: { skill: "review" } };
  const path = ".agents/skills/review/SKILL.md";
  const calls = [
    main,
    call("b", `user:${path}`),
    { ...main, toolCallId: "c", input: { skill: "review", file: "SKILL.md" } },
    { ...call("d", path), input: { path, section: "Draft" } },
    { ...call("e", path), input: { path, startLine: 1 } },
    call("f", ".agents/skills/review/more.md"),
    call("g", path),
  ];
  const results = [...calls.slice(1), main].map(result);
  const messages: ModelMessage[] = [
    { role: "assistant", content: calls },
    { role: "tool", content: results },
  ];
  const [, reply] = compactToolResults(messages, messages, documents);
  expect(reply.content).toEqual([
    ...results.slice(0, -1),
    { ...results.at(-1), output: { type: "text", value: expect.stringMatching(/same text.*for this skill\./i) } },
  ]);
});

it("matches parallel space-file reads only for the same path and line range or heading", () => {
  const path = "one.md";
  const inputs = [
    { path, section: "Draft" },
    { path: "two.md", section: "#draft" },
    { path, section: "draft-1" },
    { path, section: "" },
    { path, section: "!!!" },
    { path },
    { path, startLine: 1 },
    { path, endLine: 4 },
    { path: "two.md", startLine: 1, endLine: 4 },
    { path, startLine: 2, endLine: 4 },
    { path, endLine: 3 },
    { path, section: "Draft", endLine: 4 },
    { endLine: 4, startLine: 1, path },
    { section: "one.md#draft", path },
  ];
  const calls = inputs.map((input, index) => ({ ...call(String(index), input.path), input }));
  const results = calls.map(result);
  const messages: ModelMessage[] = [
    { role: "assistant", content: calls },
    { role: "tool", content: results },
  ];
  const original = structuredClone(messages);
  const [, reply] = compactToolResults(messages, messages);
  expect(reply.content).toEqual([
    ...results.slice(0, -2),
    { ...results.at(-2), output: { type: "text", value: expect.stringMatching(/same text.*for this line range/i) } },
    { ...results.at(-1), output: { type: "text", value: expect.stringMatching(/same text.*for this section/i) } },
  ]);
  expect(messages).toEqual(original);
});

it("keeps identically worded spec sections distinct by numbered heading in parallel reads", () => {
  const calls: ToolCallPart[] = ["Storage", "storage-1", "protocol.md#storage", "#storage-1"].map((section, i) => ({
    type: "tool-call",
    toolCallId: String(i),
    toolName: "read_pragma_spec",
    input: { section },
  }));
  const results = calls.map(result);
  const messages: ModelMessage[] = [
    { role: "assistant", content: calls },
    { role: "tool", content: results },
  ];
  const [, reply] = compactToolResults(messages, messages);
  const reference = { type: "text", value: expect.stringMatching(/same text.*for this section/i) };
  expect(reply.content).toEqual([
    results[0],
    results[1],
    { ...results[2], output: reference },
    { ...results[3], output: reference },
  ]);
});

it("matches only the default range for the same source and literal query", () => {
  const file = { name: "notes.md", section: "Prices" };
  const search = { ...file, query: "An exact" };
  const inputs = [
    search,
    { ...search, section: "#prices", length: 2_000, offset: 0 },
    { ...search, length: 8_000 },
    { ...search, query: "An" },
    { ...search, section: "Fees" },
    { ...file, length: 2_000 },
    file,
    { ...file, offset: 0, length: 8_000 },
    { ...file, query: "" },
    { name: file.name },
    { ...file, section: "prices-1" },
    { ...file, section: "" },
    { ...file, section: "!!!" },
  ];
  const calls: ToolCallPart[] = inputs.map((input, index) => ({
    type: "tool-call",
    toolCallId: String(index),
    toolName: "read_chat_attachment",
    input,
  }));
  const value = { text: text.slice(0, 1_500), offset: 0 };
  const results: ToolResultPart[] = calls.map((call) => ({ ...result(call), output: { type: "json", value } }));
  const messages: ModelMessage[] = [
    { role: "assistant", content: calls },
    { role: "tool", content: results },
  ];
  const original = structuredClone(messages);
  const [, reply] = compactToolResults(messages, messages);
  const expected = results.slice();
  for (const index of [1, 7]) {
    const reference = { ...value, text: expect.stringMatching(/same text.*for this passage/i) };
    expected[index] = { ...results[index], output: { type: "json", value: reference } };
  }
  expect(reply.content).toEqual(expected);
  expect(messages).toEqual(original);
});

it.each([
  { reason: "an error", output: { type: "error-text", value: "File unavailable." } },
  { reason: "a change in text", output: { type: "json", value: { text: `${text}New`, offset: 0 } } },
  { reason: "a new continuation", output: { type: "json", value: { text, offset: 0, next: text.length } } },
] as const)("keeps files distinct and clears all section aliases after $reason", ({ output }) => {
  const read = (toolCallId: string, name: string): ToolCallPart => ({
    type: "tool-call",
    toolCallId,
    toolName: "read_chat_attachment",
    input: { name, section: "Draft" },
  });
  const calls = [
    read("a", "one.md"),
    read("b", "two.md"),
    read("c", "one.md"),
    { ...read("d", "one.md"), input: { name: "one.md", section: "one.md#draft", offset: 0, length: 8_000 } },
    read("e", "one.md"),
  ];
  const results: ToolResultPart[] = calls.map((call) => ({
    ...result(call),
    output: { type: "json", value: { text, offset: 0 } },
  }));
  results[3].output = output;
  const messages: ModelMessage[] = [
    { role: "assistant", content: calls },
    { role: "tool", content: results },
  ];
  const [, reply] = compactToolResults(messages, messages);
  expect(reply.content).toEqual([
    results[0],
    results[1],
    { ...results[2], output: { type: "json", value: { offset: 0, text: expect.stringMatching(/same text/i) } } },
    results[3],
    results[4],
  ]);
  expect(results[2].output).toEqual({ type: "json", value: { offset: 0, text } });
});

it("keeps tool errors, other structured outputs, external tools and write receipts intact", () => {
  const calls = [
    call("a", "one.md"),
    call("b", "one.md"),
    call("c", "one.md"),
    call("d", "one.md"),
    call("e", "one.md", "mcp_docs_read"),
    call("f", "one.md", "mcp_docs_read"),
    call("g", "one.md", "propose_edit_file"),
    call("h", "one.md", "propose_edit_file"),
  ];
  const results = calls.map(result);
  results[1].output = { type: "error-text", value: text };
  results[3].output = { type: "json", value: { text } };
  const messages: ModelMessage[] = [
    { role: "assistant", content: calls },
    { role: "tool", content: results },
  ];
  expect(compactToolResults(messages, messages)).toEqual(messages);
});
