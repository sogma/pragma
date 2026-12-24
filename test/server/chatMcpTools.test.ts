import { tool } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { expect, it } from "vitest";
import { z } from "zod";
import { runChatOn } from "../../src/server/chatHandler.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";

it("combines parallel MCP loads for the next step and rejects an invalid group in full", async () => {
  isolateConfig();
  const executed: string[] = [];
  const action = tool({
    inputSchema: z.object({}),
    execute: async (_, { toolCallId }) => {
      executed.push(toolCallId);
      return "Done.";
    },
  });
  const external = {
    servers: [{ id: "web", label: "Web", url: "http://example.invalid", assistant: true, flows: false }],
    connect: async () => ({ tools: { search: action, post: action, read: action }, close: async () => {} }),
  };

  const loader = "load_mcp_tools";
  const search = "mcp_web_search";
  const post = "mcp_web_post";
  const read = "mcp_web_read";
  const call = (toolCallId: string, toolName: string, input = {}) => ({
    type: "tool-call" as const,
    toolCallId,
    toolName,
    input: JSON.stringify(input),
  });
  const steps = [
    [
      call("load-search", loader, { names: [search] }),
      call("load-post", loader, { names: [post] }),
      call("invalid", loader, { names: [read, "mcp_web_missing"] }),
      call("too-early", post),
    ],
    [call("search", search), call("post", post), call("still-hidden", read)],
  ];
  const model = new MockLanguageModelV4({
    async doStream() {
      const calls = steps.shift() ?? [];
      return {
        stream: convertArrayToReadableStream([
          { type: "stream-start", warnings: [] },
          ...calls,
          {
            type: "finish",
            finishReason: { unified: calls.length ? "tool-calls" : "stop", raw: undefined },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
              outputTokens: { total: 1, text: 1, reasoning: undefined },
            },
          },
        ]),
      };
    },
  });

  await runChatOn(model, tempDir(), { view: "none" }, [], "Check the news.", { external });
  const offered = model.doStreamCalls.map(({ tools }) =>
    tools
      ?.map(({ name }) => name)
      .filter((name) => name === loader || name.startsWith("mcp_"))
      .toSorted(),
  );
  expect(offered).toEqual([[loader], [loader, post, search], [loader, post, search]]);
  expect(executed.toSorted()).toEqual(["post", "search"]);
});
