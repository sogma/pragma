import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createAnthropic } from "@ai-sdk/anthropic";
import { expect, it } from "vitest";
import { runChatOn } from "../../src/server/chatHandler.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";

it("keeps Anthropic's space prefix stable across selections and fits all four cache marks on the wire", async () => {
  isolateConfig();
  const space = tempDir();
  const project = path.join(space, "garden");
  const filePath = path.join(project, "plants.md");
  await mkdir(project);
  await writeFile(path.join(space, "AGENTS.md"), "Use botanical names.");
  await writeFile(path.join(project, "README.md"), "Plan a winter garden.");
  const plants = ["Rosemary", "Junipers"];
  await writeFile(filePath, plants.join("\n"));

  const requests: { system: { text: string }[]; messages: unknown[]; tools: unknown }[] = [];
  const model = createAnthropic({
    apiKey: "test",
    fetch: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)));
      const events = [
        { type: "message_start", message: { id: "msg_test", usage: { input_tokens: 1 } } },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 0 } },
        { type: "message_stop" },
      ];
      return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
        headers: { "content-type": "text/event-stream" },
      });
    },
  })("claude-sonnet-4-5");

  const history = Array.from({ length: 6 }, (_, i) => [
    { role: "user" as const, content: `Plant ${i + 1}?` },
    { role: "assistant" as const, content: i < 2 ? "A long reply. ".repeat(250) : "OK." },
  ]).flat();
  const question = "Review the selection.";
  for (const [i, plant] of plants.entries()) {
    const selection = { startLine: i + 1, endLine: i + 1, startColumn: 1, endColumn: plant.length + 1 };
    await runChatOn(model, space, { view: "document", filePath, selection }, history, question);
  }

  expect(requests).toHaveLength(2);
  expect(requests[1].tools).toEqual(requests[0].tools);
  expect(requests[1].system[0]).toEqual(requests[0].system[0]);
  const mark = { cache_control: { type: "ephemeral" } };
  for (const [i, request] of requests.entries()) {
    expect(request).not.toHaveProperty("cache_control");
    expect(request.system).toMatchObject([mark, mark]);
    expect(request.system[0].text).toContain("Use botanical names.");
    expect(request.system[0].text).toContain("Plan a winter garden.");
    expect(request.system[1].text).toContain(plants[i]);
    expect(request.system[1].text).not.toContain(plants[1 - i]);
    expect(request.messages[3]).toMatchObject({
      role: "assistant",
      content: [{ ...mark, text: expect.stringContaining("read_chat_reply 2") }],
    });
    expect(request.messages.at(-1)).toMatchObject({ role: "user", content: [{ ...mark, text: question }] });
    expect(JSON.stringify(request).match(/"cache_control":/g)).toHaveLength(4);
  }
});
