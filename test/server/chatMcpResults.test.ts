import { createMCPTools } from "@ai-sdk/mcp";
import type { ModelMessage, ToolResultPart } from "ai";
import { beforeEach, expect, it, vi } from "vitest";
import { runChatOn } from "../../src/server/chatHandler.ts";
import { previewMcpResults } from "../../src/server/chatToolResults.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";
import { scriptedAssistant } from "../support/scriptedAssistant.ts";

const reader = "read_mcp_result";
const text = (text: string) => ({ type: "text", text });

beforeEach(() => {
  isolateConfig();
});

async function ask(output: unknown, reads: object[] = [], root = tempDir()) {
  const { search } = createMCPTools([{ name: "search", inputSchema: { type: "object", properties: {} } }]);
  const execute = vi.fn(async () => output);
  const model = scriptedAssistant([
    { name: "mcp_web_search", input: {} },
    ...reads.map((input) => ({ name: reader, input })),
  ]);
  await runChatOn(model, root, { view: "none" }, [], "Find the dates.", {
    external: {
      servers: [{ id: "web", label: "Web", url: "http://example.invalid", assistant: true, flows: false }],
      connect: async () => ({ tools: { search: { ...search, execute } }, close: async () => {} }),
    },
  });
  expect(execute).toHaveBeenCalledTimes(1);
  const calls = model.doStreamCalls;
  const results = calls.slice(1).map(({ prompt }) => {
    const message = prompt.at(-1);
    const part = message?.role === "tool" ? message.content[0] : undefined;
    return part?.type === "tool-result" ? part.output : undefined;
  });
  return { results, offered: calls.map(({ tools }) => tools?.some(({ name }) => name === reader)) };
}

it("previews the MCP text and searches across parts without repeating the action or exposing metadata", async () => {
  const lead = "a".repeat(12_000);
  const query = "May\nJune";
  const next = lead.length + query.length;
  const { results, offered } = await ask(
    {
      content: [text(`${lead}May`), text(`June 2026${"b".repeat(12_000)}`)],
      _meta: { secret: "private-token" },
      structuredContent: { extra: "private-details" },
    },
    [
      { result: 1, query, length: query.length },
      { result: 1, offset: next, length: 5 },
      { result: 1, query: "private-" },
    ],
  );
  expect(offered).toEqual([false, true, true, true, true]);
  expect(results[0]).toMatchObject({ type: "text", value: expect.stringContaining("read_mcp_result with result 1") });
  expect(JSON.stringify(results[0])).not.toContain("June");
  expect(results[1]).toMatchObject({ type: "json", value: { result: 1, offset: lead.length, text: query, next } });
  expect(results[2]).toMatchObject({ type: "json", value: { result: 1, offset: next, text: " 2026", next: next + 5 } });
  expect(results[3]).toMatchObject({ type: "error-text" });
  expect(JSON.stringify(results)).not.toMatch(/private-token|private-details/);
});

it("shortens only repeated local passages and keeps the result number and next offset", async () => {
  const body = "Dates and places. ".repeat(1_500);
  const read = { result: 1, offset: 2_000 };
  const tail = { result: 1, offset: body.length - 1_023 };
  const { results } = await ask({ content: [text(body)] }, [
    read,
    { ...read, length: 8_000 },
    read,
    { result: 1, offset: 10_000 },
    tail,
    tail,
  ]);
  expect(results[1]).toEqual({ type: "json", value: { ...read, text: body.slice(2_000, 10_000), next: 10_000 } });
  for (const result of results.slice(2, 4)) {
    expect(result).toEqual({
      type: "json",
      value: { ...read, text: expect.stringMatching(/same text/i), next: 10_000 },
    });
  }
  expect(results[4]).toEqual({
    type: "json",
    value: { result: 1, offset: 10_000, text: body.slice(10_000, 18_000), next: 18_000 },
  });
  expect(results[5]).toEqual({ type: "json", value: { ...tail, text: body.slice(tail.offset) } });
  expect(results[6]).toEqual(results[5]);
});

it("leaves text at the limit, MCP errors and mixed media in the SDK's original format", async () => {
  const content = [text("a".repeat(20_000))];
  const full = await ask({ content });
  expect(full.offered).toEqual([false, false]);
  expect(full.results).toMatchObject([{ type: "content", value: content }]);

  const long = "a".repeat(20_001);
  const error = await ask({ content: [text(long)], isError: true });
  expect(error.offered).toEqual([false, false]);
  expect(error.results).toEqual([{ type: "error-text", value: long }]);
  const mixed = await ask({ content: [text(long), { type: "image", mimeType: "image/png", data: "AA==" }] });
  expect(mixed.offered).toEqual([false, false]);
  expect(mixed.results).toMatchObject([
    { type: "content", value: [text(long), { type: "file", mediaType: "image/png" }] },
  ]);
});

it("numbers parallel responses in order and keeps exact text and JSON without shortening native results", () => {
  const { search } = createMCPTools([{ name: "search", inputSchema: { type: "object", properties: {} } }]);
  const body = `${"a".repeat(1_499)}🌲${"b".repeat(22_000)}🌳${"c".repeat(499)}`;
  const data = { title: "Report", body };
  const part = (toolCallId: string, output: ToolResultPart["output"], toolName = "mcp_web_search"): ToolResultPart => ({
    type: "tool-result",
    toolCallId,
    toolName,
    output,
  });
  const full = part("one", { type: "text", value: body });
  const native = part("two", { type: "text", value: body }, "read_space_file");
  const json = part("three", { type: "json", value: data });
  const messages: ModelMessage[] = [{ role: "tool", content: [full, native, json] }];
  const kept = new Map<number, string>();
  const [preview] = previewMcpResults(messages, { mcp_web_search: search }, kept);
  expect(preview.content).toMatchObject([
    { toolCallId: "one", output: { type: "text", value: expect.stringContaining("result 1") } },
    native,
    { toolCallId: "three", output: { type: "text", value: expect.stringContaining("result 2") } },
  ]);
  if (preview.role !== "tool") throw new Error("Expected tool results");
  for (const part of preview.content) {
    if (part.type === "tool-result" && part.output.type === "text") expect(part.output.value.isWellFormed()).toBe(true);
  }
  expect([...kept.values()]).toEqual([body, JSON.stringify(data)]);
  expect(json.output).toEqual({ type: "json", value: data });
});

it("cannot recover a previous turn's result with a stale number", async () => {
  const root = tempDir();
  const secret = "old report";
  const first = await ask({ content: [text(secret.repeat(2_100))] }, [], root);
  expect(first.offered).toEqual([false, true]);
  const fresh = await ask(
    { content: [text("fresh report".repeat(2_000))] },
    [{ result: 1, query: secret }, { result: 2 }],
    root,
  );
  expect(fresh.results.slice(1)).toMatchObject([{ type: "error-text" }, { type: "error-text" }]);
  expect(JSON.stringify(fresh.results)).not.toContain(secret);
});
