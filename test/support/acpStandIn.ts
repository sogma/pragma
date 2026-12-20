import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const mode = process.argv[2];
const sessionId = "agent-session";
let promptId: number | undefined;
let server: { url: string; headers: { name: string; value: string }[] };

function send(body: object) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...body })}\n`);
}

function update(text: string, session = sessionId) {
  const update = { sessionUpdate: "agent_message_chunk", content: { type: "text", text } };
  send({ method: "session/update", params: { sessionId: session, update } });
}

async function stage(path: string) {
  const params = { name: "propose_create_document", arguments: { path, content: "draft" } };
  const response = await fetch(server.url, {
    method: "POST",
    headers: {
      ...Object.fromEntries(server.headers.map(({ name, value }) => [name, value])),
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }),
  });
  assert.equal(response.status, 200);
  return !JSON.parse(await response.text()).result.isError;
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  appendFileSync("events", `${method ?? id}\n`);
  if (method === "initialize") {
    assert.equal(params.protocolVersion, 1);
    assert.deepEqual(params.clientCapabilities, {});
    send({
      id,
      result: {
        protocolVersion: mode === "wrongVersion" ? 2 : 1,
        agentCapabilities: { loadSession: mode !== "noLoad", mcpCapabilities: { http: mode !== "noHttp" } },
      },
    });
  } else if (method === "session/new" || method === "session/load") {
    assert.equal(params.cwd, process.argv[3]);
    assert.equal(params.mcpServers.length, 1);
    server = params.mcpServers[0];
    const options = params._meta.claudeCode.options;
    assert.deepEqual(options.tools, []);
    assert.deepEqual(options.settingSources, []);
    assert.equal(options.strictMcpConfig, true);
    const names = ["list_space_files", "read_space_file"];
    if (mode !== "readonly") names.push("propose_create_document", "propose_edit_file");
    assert.deepEqual(
      options.allowedTools,
      names.map((name) => `mcp__pragma__${name}`),
    );
    if (method === "session/new") {
      if (mode === "auth") send({ id, error: { code: -32000, message: "secret" } });
      else send({ id, result: { sessionId } });
    } else {
      assert.equal(params.sessionId, sessionId);
      if (mode === "loadError") {
        send({ id, error: { code: -32603, message: "secret" } });
        continue;
      }
      update("replay");
      assert.equal(await stage("Replay.md"), false);
      send({ id, result: {} });
    }
  } else if (method === "session/prompt") {
    assert.equal(params.sessionId, sessionId);
    const [{ text }] = params.prompt;
    promptId = id;
    update("other", "different-session");
    update(text);
    if (mode === "stall" || mode === "cancel") continue;
    if (mode === "exit") {
      await stage("Draft.md");
      process.exit(1);
    }
    if (mode === "readonly") {
      send({
        id: "permission",
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: { toolCallId: "shell", title: "Run" },
          options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
        },
      });
      continue;
    }
    if (mode === "normal") assert.equal(await stage(`${text}.md`), true);
    send({ id, result: { stopReason: "end_turn" } });
  } else if (id === "permission") {
    assert.deepEqual(result, { outcome: { outcome: "cancelled" } });
    send({ id: promptId, result: { stopReason: "end_turn" } });
  } else if (method === "session/cancel") {
    assert.equal(params.sessionId, sessionId);
    if (mode === "stall") continue;
    update("late");
    send({ id: promptId, result: { stopReason: "cancelled" } });
  } else assert.fail("Unexpected client message");
}
