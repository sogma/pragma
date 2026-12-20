import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

const READ = "mcp__pragma__read_space_file";
const EDIT = "mcp__pragma__propose_edit_file";

type Text = { type: "text"; text: string };
type Call = { type: "tool_use"; id: string; name: string; input: { path: string; newContent?: string } };
type Result = { type: "tool_result"; tool_use_id: string; content: string | Text[]; is_error?: boolean };

interface Prompt {
  model: string;
  stream?: boolean;
  messages: { role: string; content: string | (Text | Call | Result)[] }[];
  tools?: { name: string; defer_loading?: boolean }[];
}

interface Seen {
  method: string;
  path: string;
  model: string;
  stream: boolean;
  tools: string[];
  deferred: string[];
  completed: string[];
  reply: Call | Text;
}

function respond(res: ServerResponse, { model, stream }: Prompt, id: string, block: Call | Text) {
  const usage = { input_tokens: 32, output_tokens: 12, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const message = { id, model, type: "message", role: "assistant", stop_sequence: null, usage };
  const tool = block.type === "tool_use";
  const stop_reason = tool ? "tool_use" : "end_turn";
  res.setHeader("request-id", `req_${id}`);
  if (!stream) return res.end(JSON.stringify({ ...message, content: [block], stop_reason }));
  res.writeHead(200, { "content-type": "text/event-stream" });
  function emit(type: string, fields = {}) {
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
  }
  emit("message_start", { message: { ...message, content: [], stop_reason: null } });
  emit("content_block_start", { index: 0, content_block: tool ? { ...block, input: {} } : { type: "text", text: "" } });
  const delta = tool
    ? { type: "input_json_delta", partial_json: JSON.stringify(block.input) }
    : { type: "text_delta", text: block.text };
  emit("content_block_delta", { index: 0, delta });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason, stop_sequence: null }, usage });
  emit("message_stop");
  res.end();
}

/** Only the model is scripted. The agent must return each tool result over
 * the loopback Messages API before the next step is offered. */
export async function mockAnthropic() {
  // A reloaded transcript already contains calls from another simulator
  // process. Reusing their IDs can suppress a fresh tool result.
  const run = randomUUID().replaceAll("-", "");
  const requests: Seen[] = [];
  const calls: Call[] = [];
  const results: (Result & { name: string })[] = [];

  function answer(done: Map<string, Result>, verify: boolean): Call | Text {
    if (done.get(READ)?.is_error || done.get(EDIT)?.is_error) return { type: "text", text: "Pragma tool failed." };
    if (verify && done.has(READ)) return { type: "text", text: "Confirmed." };
    if (!verify && done.has(EDIT)) return { type: "text", text: "Ready for review." };
    const edit = done.has(READ);
    const call: Call = {
      type: "tool_use",
      id: `toolu_${run}_${calls.length + 1}`,
      name: edit ? EDIT : READ,
      input: { path: "Draft.md", ...(edit && { newContent: "Mira" }) },
    };
    calls.push(call);
    return call;
  }

  let serial = 0;
  const server = createServer(async (req, res) => {
    const path = req.url?.split("?")[0] ?? "";
    res.setHeader("content-type", "application/json");
    if (path.endsWith("/messages/count_tokens")) return res.end('{"input_tokens":32}');
    if (!path.endsWith("/messages")) return res.end("{}");
    try {
      let raw = "";
      req.setEncoding("utf8");
      for await (const chunk of req) raw += chunk;
      const prompt: Prompt = JSON.parse(raw);
      const { model, stream = false, tools = [], messages } = prompt;
      const names = tools.map((tool) => tool.name);
      const id = `msg_${run}_${++serial}`;
      if (!names.includes(READ)) return respond(res, prompt, id, { type: "text", text: "Draft revision" });

      // A resumed session replays the first read. Only results after the
      // second prompt can confirm what the agent sees on its return.
      const start = messages.findLastIndex(
        ({ role, content }) =>
          role === "user" &&
          (typeof content === "string"
            ? /\bVERIFY_AGAIN\b/.test(content)
            : content.some((block) => block.type === "text" && /\bVERIFY_AGAIN\b/.test(block.text))),
      );
      const done = new Map<string, Result>();
      for (const { content } of messages.slice(start + 1)) {
        if (typeof content === "string") continue;
        for (const block of content) {
          if (block.type !== "tool_result") continue;
          const call = calls.find(({ id }) => id === block.tool_use_id);
          if (!call) continue;
          done.set(call.name, block);
          if (!results.some((r) => r.tool_use_id === call.id)) results.push({ ...block, name: call.name });
        }
      }
      const reply = answer(done, start >= 0);
      requests.push({
        method: req.method ?? "",
        path,
        model,
        stream,
        tools: names,
        deferred: tools.filter((t) => t.defer_loading).map((t) => t.name),
        completed: [...done.keys()],
        reply,
      });
      respond(res, prompt, id, reply);
    } catch {
      res.statusCode = 400;
      res.end('{"type":"error","error":{"type":"invalid_request_error","message":"Invalid fixture request"}}');
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    calls,
    results,
    async close() {
      if (!server.listening) return;
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
