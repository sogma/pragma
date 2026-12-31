import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { connect, type Server } from "node:net";
import { join } from "node:path";
import { acpCertificates } from "./acpCertificates.ts";

const READ = "mcp__pragma__read_space_file";
const EDIT = "mcp__pragma__propose_edit_file";

type Text = { type: "text"; text: string };
type Call = { type: "tool_use"; id: string; name: string; input: { path: string; newContent?: string } };
type Result = { type: "tool_result"; tool_use_id: string; content: string | Text[]; is_error?: boolean };

function resultText({ content }: Result) {
  return typeof content === "string" ? content : content.map((block) => block.text).join("");
}

interface Prompt {
  model: string;
  stream?: boolean;
  messages: { role: string; content: string | (Text | Call | Result)[] }[];
  tools?: { name: string; defer_loading?: boolean }[];
}

interface Seen {
  messages: Prompt["messages"];
  body: string;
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
function anthropicModel() {
  // A reloaded transcript already contains calls from another simulator
  // process. Reusing their IDs can suppress a fresh tool result.
  const run = randomUUID().replaceAll("-", "");
  const requests: Seen[] = [];
  const plain: { tools: string[]; body: string; path: string }[] = [];
  const calls: Call[] = [];
  const results: (Result & { name: string; path: string })[] = [];
  let paths: readonly string[] = ["Draft.md"];
  let firstCall = 0;

  function prepare(files: readonly string[]) {
    assert.equal(calls.length, results.length);
    paths = files;
    firstCall = calls.length;
  }

  function answer(done: typeof results, viewing: boolean): Call | Text {
    const failed = done.find((result) => result.is_error);
    if (failed) {
      const edits = done.filter((result) => result.name === EDIT);
      const withdrawn =
        edits.length === 2 &&
        edits[1] === failed &&
        resultText(edits[0]).includes("Staged ") &&
        resultText(failed).includes("The requested entry is unavailable.");
      return { type: "text", text: withdrawn ? "Access withdrawn." : "Pragma tool failed." };
    }
    const path = paths[viewing ? done.length : Math.floor(done.length / 2)];
    if (!path) return { type: "text", text: viewing ? "Confirmed." : "Ready for review." };
    const read = !viewing && done.length % 2 ? done.at(-1) : undefined;
    const input: Call["input"] = { path };
    if (read) {
      const note = JSON.parse(resultText(read));
      if (note.path !== input.path || typeof note.content !== "string")
        return { type: "text", text: "Unexpected note." };
      input.newContent = note.content.replaceAll("Mara", "Mira");
    }
    const call: Call = {
      type: "tool_use",
      id: `toolu_${run}_${calls.length + 1}`,
      name: read ? EDIT : READ,
      input,
    };
    calls.push(call);
    return call;
  }

  let serial = 0;
  async function serve(req: IncomingMessage, res: ServerResponse) {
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
      if (!names.includes(READ)) {
        plain.push({ tools: names, body: raw, path });
        return respond(res, prompt, id, { type: "text", text: "Draft revision" });
      }

      // A resumed transcript replays old calls, including repeated reads
      // of the same path. Accept each new call ID just once.
      const active = calls.slice(firstCall);
      for (const { content } of messages) {
        if (typeof content === "string") continue;
        for (const block of content) {
          if (block.type !== "tool_result") continue;
          const call = active.find(({ id }) => id === block.tool_use_id);
          if (!call || results.some((r) => r.tool_use_id === call.id)) continue;
          results.push({ ...block, name: call.name, path: call.input.path });
        }
      }
      const done = results.slice(firstCall);
      const reply = answer(done, !names.includes(EDIT));
      requests.push({
        messages,
        body: raw,
        method: req.method ?? "",
        path,
        model,
        stream,
        tools: names,
        deferred: tools.filter((t) => t.defer_loading).map((t) => t.name),
        completed: done.map((r) => r.name),
        reply,
      });
      respond(res, prompt, id, reply);
    } catch {
      res.statusCode = 400;
      res.end('{"type":"error","error":{"type":"invalid_request_error","message":"Invalid fixture request"}}');
    }
  }
  return { requests, plain, calls, results, prepare, serve };
}

async function listen(server: Server & { closeAllConnections(): void }) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  return {
    port: address.port,
    async close() {
      if (!server.listening) return;
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

export async function mockAnthropic() {
  const { serve, ...model } = anthropicModel();
  const { port, close } = await listen(createServer(serve));
  return { ...model, url: `http://127.0.0.1:${port}`, close };
}

export async function mockClaudeSubscription(dir: string, accessToken: string) {
  const hosts = ["api.anthropic.com", "platform.claude.com"] as const;
  acpCertificates(dir, [...hosts, "localhost"]);
  const { serve, ...model } = anthropicModel();
  const tls = { key: readFileSync(join(dir, "test.key")), cert: readFileSync(join(dir, "test.crt")) };
  let denied = false;
  const server = createTlsServer(tls, (req, res) => {
    const messages = req.url?.split("?")[0] === "/v1/messages";
    const authorized = req.headers.authorization === `Bearer ${accessToken}`;
    if (req.headers["x-api-key"] !== undefined || (messages && !authorized)) {
      denied = true;
      return res.writeHead(401).end();
    }
    return serve(req, res);
  });
  const { port, close } = await listen(server);
  return {
    ...model,
    close,
    url: `https://localhost:${port}`,
    ca: join(dir, "root.crt"),
    transport: {
      certificates: [readFileSync(join(dir, "root.crt"), "utf8")],
      dial(host: string, targetPort: number) {
        assert(targetPort === 443 && hosts.some((name) => name === host), "Unexpected test destination");
        return connect(port, "127.0.0.1");
      },
    },
    verify() {
      assert(!denied, "Unexpected Claude subscription authentication");
      const requests = [...model.requests, ...model.plain];
      assert(requests.length > 0 && requests.every((req) => req.path === "/v1/messages"));
    },
  };
}
