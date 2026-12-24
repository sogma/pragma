import type { ModelMessage, ToolCallPart, ToolResultPart } from "ai";
import { expect, it } from "vitest";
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

it("shares only whole reads of the open file in the order parallel results appear", () => {
  const current: ToolCallPart = { type: "tool-call", toolCallId: "a", toolName: "read_current_document", input: {} };
  const file = call("b", "one.md");
  const calls = [
    current,
    file,
    call("c", "two.md"),
    { ...current, toolCallId: "d", input: { startLine: 1 } },
    { ...file, toolCallId: "e", input: { path: "one.md", section: "Draft" } },
  ];
  const results = [file, current, ...calls.slice(2)].map(result);
  const messages: ModelMessage[] = [
    { role: "assistant", content: calls },
    { role: "tool", content: results },
  ];
  const [, reply] = compactToolResults(messages, messages, createDocumentReads("one.md"));
  expect(reply.content).toEqual([
    results[0],
    { ...results[1], output: { type: "text", value: expect.stringMatching(/same text.*open document/i) } },
    ...results.slice(2),
  ]);
  expect(compactToolResults(messages, messages, createDocumentReads("three.md"))).toEqual(messages);
});

it("keeps tool errors, structured outputs, external tools and write receipts intact", () => {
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
