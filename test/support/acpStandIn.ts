import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const mode = process.argv[2];
const codex = mode.startsWith("codex");
const antigravity = mode.startsWith("antigravity");
const antigravityGeneration = antigravity && process.argv.includes("--agent");
const sessionId = "agent-session";
let promptId: number | undefined;
let loaded = false;
let completion = false;
let verbatim = false;
let settingsFirst = false;
let accountChecks = 0;
let server: { url: string; headers: { name: string; value: string }[] };

function send(body: object) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...body })}\n`);
}

function update(text: string, session = sessionId) {
  const update = { sessionUpdate: "agent_message_chunk", content: { type: "text", text } };
  send({ method: "session/update", params: { sessionId: session, update } });
}

async function tool(name: string, args: Record<string, string>) {
  const params = { name, arguments: args };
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

const stage = (path: string) => tool("propose_create_document", { path, content: "draft" });

function announce(toolCallId: string, session = sessionId) {
  const update = {
    sessionUpdate: "tool_call",
    toolCallId,
    title: "pragma: read_space_file",
    kind: "execute",
    status: "in_progress",
    rawInput: { server: "pragma", tool: "read_space_file", arguments: { path: "Draft.md" } },
    _meta: { is_mcp_tool_call: true },
  };
  send({ method: "session/update", params: { sessionId: session, update } });
}

function permission(id: string, toolCallId: string, session = sessionId) {
  const params = {
    sessionId: session,
    toolCall: { toolCallId, kind: "execute", status: "pending" },
    options: [{ optionId: "allow_once", name: "Allow", kind: "allow_once" }],
    _meta: { is_mcp_tool_approval: true },
  };
  send({ id, method: "session/request_permission", params });
}

const catalog = {
  antigravity: [
    { value: "gemini-flash", name: "Gemini Flash" },
    { value: "gemini-pro", name: "Gemini Pro" },
  ],
  codex: [
    { value: "gpt-6.3-astra", name: "GPT-6.3 Astra", description: "private metadata" },
    { value: "gpt-6-luna", name: "GPT-6 Luna" },
  ],
  claude: [
    { value: "default", name: "Default", description: "Sonnet" },
    { value: "sonnet", name: "Sonnet 5.5" },
    { value: "opus", name: "Opus 4.8", description: "private metadata" },
  ],
}[antigravity ? "antigravity" : codex ? "codex" : "claude"];
const defaultId = catalog[0].value;
const alternate = catalog[catalog.length - 1].value;
function sessionOptions(
  currentValue = loaded ? alternate : defaultId,
  currentModeId = antigravity ? "default" : "read-only",
) {
  const modes = { currentModeId, availableModes: [{ id: currentModeId, name: currentModeId }] };
  const access = { id: "mode", type: "select", name: "Mode", currentValue: currentModeId, options: [] };
  const choices = [...catalog];
  if (mode === "retired") choices.pop();
  if (mode === "duplicate") choices.push(choices[0]);
  if (mode === "invalid") choices.push({ value: "bad\nvalue", name: "Bad" });
  if (mode === "tooMany") for (let i = 0; i < 512; i++) choices.push({ value: String(i), name: "Extra" });
  const options = codex ? [{ group: "group", name: "Models", options: choices }] : choices;
  const model = { id: "model", type: "select", category: "model", name: "Model", currentValue, options };
  return { modes, configOptions: mode === "noModels" ? [access] : [access, model] };
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  appendFileSync("events", `${method ?? id}\n`);
  if (method === "initialize") {
    if (mode === "pinned") assert.equal(readFileSync(3, "utf8"), "original");
    assert.equal(params.protocolVersion, 1);
    assert.deepEqual(params.clientCapabilities, {});
    if (antigravity) {
      send({
        id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: "Antigravity ACP Server", version: "test" },
          authMethods: [{ id: "oauth-personal", name: "Continue with Google" }],
          agentCapabilities: {
            auth: { logout: {} },
            loadSession: true,
            mcpCapabilities: { http: true },
            promptCapabilities: { image: true },
            sessionCapabilities: { close: {} },
          },
        },
      });
      continue;
    }
    send({
      id,
      result: {
        protocolVersion: mode === "wrongVersion" ? 2 : 1,
        agentCapabilities: {
          loadSession: mode !== "noLoad",
          ...(mode !== "noImageCapability" && { promptCapabilities: { image: mode !== "codexNoImages" } }),
          mcpCapabilities: { http: mode !== "noHttp" },
          auth: mode === "noStatus" || mode === "codexNoStatus" ? undefined : { status: {} },
          sessionCapabilities: {
            ...(!["codexNoTitle", "noTitle"].includes(mode) && { title: {} }),
            ...(mode !== "noOptions" && { options: {} }),
          },
        },
      },
    });
  } else if (method === "session/options") {
    assert.deepEqual(params, {
      cwd: process.argv[3],
      ...(!codex && {
        _meta: {
          claudeCode: {
            options: {
              tools: [],
              allowedTools: [],
              settingSources: [],
              strictMcpConfig: true,
              promptSuggestions: false,
            },
          },
        },
      }),
    });
    if (mode === "stall") continue;
    if (mode === "probeError") {
      send({ id, error: { code: -32603, message: "private account details" } });
      continue;
    }
    send({ id, result: sessionOptions(defaultId, mode === "codexUnsafe" ? "workspace-write" : "read-only") });
  } else if (method === "session/new" || method === "session/load") {
    if (antigravityGeneration) assert.equal(realpathSync.native(params.cwd), process.cwd());
    else assert.equal(params.cwd, process.argv[3]);
    if (antigravityGeneration || (antigravity && params.mcpServers.length === 0)) {
      assert.equal(method, "session/new");
      assert.deepEqual(params.mcpServers, []);
      assert.equal(params._meta, undefined);
      completion = antigravityGeneration;
      send({ id, result: { sessionId, ...sessionOptions() } });
      continue;
    }
    if (process.env.PRAGMA_CODEX_GENERATION === "1") {
      assert(codex && method === "session/new" && accountChecks === 1);
      assert.deepEqual(params.mcpServers, []);
      assert.equal(params._meta, undefined);
      completion = true;
      const isolation = mode !== "codexNoIsolation" && { _meta: { pragmaIsolatedText: true } };
      const options = sessionOptions(undefined, mode === "codexUnsafe" ? "workspace-write" : "read-only");
      send({ id, result: { sessionId, ...options, ...isolation } });
      continue;
    }
    completion = params._meta?.claudeCode?.options?.persistSession === false;
    if (completion) {
      assert(!codex && method === "session/new");
      assert.deepEqual(params.mcpServers, []);
      assert.deepEqual(params._meta.claudeCode.options, {
        tools: [],
        allowedTools: [],
        settingSources: [],
        strictMcpConfig: true,
        promptSuggestions: false,
        verbatimPrompts: true,
        settings: { disableAllHooks: true, autoMemoryEnabled: false },
        settingsDelivery: "initialize",
        allowDangerouslySkipPermissions: false,
        persistSession: false,
        maxTurns: 1,
      });
      update("early");
      if (mode === "startupFailed") send({ id, error: { code: -32603, message: "private startup details" } });
      else send({ id, result: { sessionId, ...sessionOptions() } });
      continue;
    }
    assert.equal(params.mcpServers.length, 1);
    server = params.mcpServers[0];
    if (codex || antigravity) {
      if (antigravity) {
        assert.equal(params.mcpServers[0].name, "pragma");
        assert.deepEqual(params._meta.antigravity.eagerMcpServers, ["pragma"]);
        assert.match(params._meta.antigravity.systemPrompt.append, /pragma MCP tools/);
        assert.equal(params._meta.claudeCode, undefined);
      } else assert.equal(params._meta, undefined);
      loaded = method === "session/load";
      if (loaded) {
        assert.equal(params.sessionId, sessionId);
        announce("replayed");
        update("replay");
      }
      const unsafe = mode === "codexUnsafe" || (mode === "codexChanged" && loaded);
      const options = sessionOptions(undefined, unsafe ? "workspace-write" : undefined);
      if (mode === "antigravityUnsafe") options.modes.currentModeId = "auto";
      if (mode === "antigravityUnsafeOption") options.configOptions[0].currentValue = "auto";
      send({ id, result: { ...(!loaded && { sessionId }), ...options } });
      continue;
    }
    const options = params._meta.claudeCode.options;
    verbatim = options.verbatimPrompts === true;
    settingsFirst = options.settingsDelivery === "initialize";
    assert.deepEqual(options.tools, []);
    assert.deepEqual(options.settingSources, []);
    assert.equal(options.strictMcpConfig, true);
    const names = ["list_space_files", "read_space_file", "search_space_passages", "read_pragma_spec"];
    if (mode !== "readonly") names.push("propose_create_document", "propose_edits", "propose_edit_file");
    assert.deepEqual(
      options.allowedTools,
      names.map((name) => `mcp__pragma__${name}`),
    );
    if (method === "session/new") {
      if (mode === "auth") send({ id, error: { code: -32000, message: "secret" } });
      else send({ id, result: { sessionId, ...sessionOptions() } });
    } else {
      loaded = true;
      assert.equal(params.sessionId, sessionId);
      if (mode === "loadError") {
        send({ id, error: { code: -32603, message: "secret" } });
        continue;
      }
      update("replay");
      assert.equal(await stage("Replay.md"), false);
      assert.equal(await tool("read_pragma_spec", { section: "flows" }), false);
      send({ id, result: sessionOptions() });
    }
  } else if (method === "session/set_config_option") {
    assert.deepEqual(params, { sessionId, configId: "model", value: params.value });
    appendFileSync("models", `${params.value}\n`);
    if (mode === "refused") send({ id, error: { code: -32602, message: "private model error" } });
    else {
      const value = mode === "mismatch" || (mode === "loadMismatch" && loaded) ? defaultId : params.value;
      const { configOptions } = sessionOptions(value, mode === "codexEscalated" ? "workspace-write" : undefined);
      send({ id, result: { configOptions } });
    }
  } else if (method === "session/set_title") {
    assert(!antigravity && (completion || (codex && (!loaded || accountChecks === 2))));
    assert.deepEqual(params, { sessionId, title: "Pragma" });
    send({ id, result: { title: params.title } });
  } else if (method === "authentication/status") {
    assert(codex);
    assert.deepEqual(params, {});
    accountChecks++;
    if (mode === "codexNoExtension") {
      send({ id, error: { code: -32601, message: "private account error" } });
      continue;
    }
    const api = mode === "codexApi" || (mode === "codexSwap" && accountChecks > 1);
    const type = api ? "api-key" : mode === "codexGateway" ? "gateway" : "chat-gpt";
    send({ id, result: { type, email: "private@example.invalid" } });
  } else if (method === "auth/status" && codex) {
    assert.deepEqual(params, {});
    const state =
      mode === "codexUnknown" ? "unknown" : loaded && mode === "codexLogout" ? "unauthenticated" : "authenticated";
    const account = {
      label: "ChatGPT Plus",
      email: "private@example.invalid",
      active: mode !== "codexInactive",
      ...(mode === "codexMeta" && { _meta: { source: "private" } }),
    };
    const accounts = mode === "codexMultiple" ? [account, account] : [account];
    send({ id, result: { state, accounts } });
  } else if (method === "auth/status") {
    assert.deepEqual(params, {});
    const state = ["unknown", "unauthenticated"].includes(mode) ? mode : "authenticated";
    const kind = mode === "api" || (loaded && mode === "changed") ? "api_key" : "account";
    const plan = mode === "noPlan" ? undefined : mode === "blank" ? "   " : "max";
    const account = {
      label: "Private account",
      email: "private@example.invalid",
      active: mode !== "inactive",
      _meta: { claudeCode: { kind, plan } },
    };
    const accounts = mode === "multiple" ? [account, account] : [account];
    send({ id, result: { state, accounts } });
  } else if (method === "session/prompt") {
    assert.equal(params.sessionId, sessionId);
    if (process.argv.includes("--record-prompts")) {
      const path = antigravityGeneration ? join(process.argv[3], "prompts") : "prompts";
      appendFileSync(path, `${JSON.stringify({ loaded, prompt: params.prompt })}\n`);
    }
    const count = params.prompt.filter((block: { type: string }) => block.type === "image").length;
    const { text } = params.prompt[count * 2];
    if (!codex && !antigravity && !completion) {
      // A verbatim prompt opens no file it names, but it runs no command either.
      assert.equal(verbatim, !/^\s*\/\w/.test(text));
      if (count) assert(settingsFirst);
    }
    if (count && mode === "codexTextModel") {
      send({
        id,
        error: { code: -32600, message: "private error", data: "The current model does not support image input" },
      });
      continue;
    }
    promptId = id;
    update("other", "different-session");
    if (completion) {
      assert.deepEqual(params.prompt.slice(count * 2), [{ type: "text", text }]);
      assert(!/^\s*\//.test(text));
      if (codex) assert.equal(accountChecks, 2);
      const thought = { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "private thought" } };
      send({ method: "session/update", params: { sessionId, update: thought } });
      if (mode === "empty") update("  ");
      else {
        update(text.slice(0, 2));
        update(text.slice(2));
      }
      if (["permission", "codexPermission", "antigravityPermission"].includes(mode))
        permission("permission", "attempt");
      else if (["tool", "codexTool", "antigravityTool"].includes(mode)) announce("attempt");
      else if (mode === "failure") send({ id, error: { code: -32603, message: "private error" } });
      else if (mode !== "cancel" && mode !== "stall")
        send({ id, result: { stopReason: mode === "partial" ? "max_tokens" : "end_turn" } });
      continue;
    }
    if (mode === "progress") {
      const thought = { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "private thought" } };
      send({ method: "session/update", params: { sessionId, update: thought } });
      const forged = { sessionUpdate: "tool_call", toolCallId: "fake", title: "read_space_file", status: "completed" };
      send({ method: "session/update", params: { sessionId, update: forged } });
      assert.equal(await tool("list_space_files", { path: "" }), true);
      assert.equal(await tool("read_space_file", { path: "Missing.md" }), false);
      assert.equal(await stage("Draft.md"), true);
      assert.equal(await stage("Draft.md"), false);
      assert.equal(await tool("read_space_file", { path: "Draft.md" }), true);
      while (!existsSync("reply")) await delay(10);
    }
    update(text);
    if (codex) {
      if (loaded) permission("denyReplay", "replayed");
      announce("other", "another-session");
      permission("denyOther", "other");
      announce("wrong-session");
      permission("denySession", "wrong-session", "another-session");
      announce("actual");
      permission("allow", "actual");
      continue;
    }
    if (mode === "stall" || mode === "cancel") continue;
    if (mode === "slow") {
      for (let part = 1; part <= 12; part++) {
        await delay(200);
        update(` ${part}`);
      }
    }
    if (mode === "twoWrites") {
      process.stdin.once("end", () => process.exit(0));
      assert(await stage("First.md"));
      assert(await stage("Second.md"));
    }
    if (mode === "exit") {
      await stage("Draft.md");
      process.exit(1);
    }
    if (mode === "readonly" || mode === "antigravityPermission") {
      if (antigravity) assert(await stage("Draft.md"));
      assert.equal(await tool("read_pragma_spec", { section: "generateVideo" }), true);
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
  } else if (codex && id === "allow") {
    assert.deepEqual(result, { outcome: { outcome: "selected", optionId: "allow_once" } });
    send({ id: promptId, result: { stopReason: "end_turn" } });
  } else if (codex && id.startsWith("deny")) {
    assert.deepEqual(result, { outcome: { outcome: "cancelled" } });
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
