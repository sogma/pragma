import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";

const READ = "mcp__pragma__read_space_file";
const EDIT = "mcp__pragma__propose_edit_file";
const inspect = 'text("tools=[" + Object.keys(tools).filter(k => k.startsWith("mcp__")).sort().join(",") + "]");';

type Tool = { name: string; namespace?: string };
type Offered = { type: string; name?: string; tools?: Tool[] };
type Call = Tool & { type: "function_call"; call_id: string; arguments: string };
type Search = { type: "tool_search_call"; execution: "client"; call_id: string; arguments: { query: string } };
type Cell = Tool & { type: "custom_tool_call"; call_id: string; input: string };
type Reply = Call | Search | Cell | { type: "compaction"; encrypted_content: string } | string;
type Result = { name: string; call_id: string; output: string };
type Seen = { model: string; input: Prompt["input"]; tools: string[]; reply: Reply };

export function isGeneration({ reply }: Seen) {
  return typeof reply === "string" || reply.type !== "compaction";
}

interface Prompt {
  model: string;
  stream?: boolean;
  tools?: Offered[];
  input: (
    | { type?: "message"; role: string; content: string | { text?: string }[] }
    | { type: "compaction_trigger" }
    | { type: "tool_search_output"; call_id: string; tools: Offered[] }
    | { type: "additional_tools"; tools: Offered[] }
    | { type: "function_call_output" | "custom_tool_call_output"; call_id: string; output: unknown }
  )[];
}

function events(model: string, reply: Reply | undefined, send: (type: string, event: string) => void) {
  let sequence_number = 0;
  function emit(type: string, fields: object) {
    send(type, JSON.stringify({ type, sequence_number: sequence_number++, ...fields }));
  }
  const response = { id: `resp_${randomUUID()}`, object: "response", created_at: Math.floor(Date.now() / 1000), model };
  if (reply === undefined) {
    emit("response.completed", { response: { ...response, status: "completed", output: [] } });
    return response.id;
  }
  emit("response.created", { response: { ...response, status: "in_progress", output: [] } });
  const output_index = 0;
  let item: object;
  if (typeof reply === "string") {
    const id = `msg_${randomUUID()}`;
    const message = { id, type: "message", role: "assistant", phase: "final_answer" };
    const at = { item_id: id, output_index, content_index: 0 };
    const part = { type: "output_text", text: reply, annotations: [] };
    emit("response.output_item.added", { output_index, item: { ...message, status: "in_progress", content: [] } });
    emit("response.content_part.added", { ...at, part: { ...part, text: "" } });
    emit("response.output_text.delta", { ...at, delta: reply });
    emit("response.output_text.done", { ...at, text: reply });
    emit("response.content_part.done", { ...at, part });
    item = { ...message, content: [part], status: "completed" };
  } else if (reply.type === "compaction") {
    item = { id: `cmp_${randomUUID()}`, ...reply };
    emit("response.output_item.added", { output_index, item });
  } else if (reply.type === "tool_search_call") {
    item = { id: `ts_${randomUUID()}`, ...reply, status: "completed" };
    emit("response.output_item.added", { output_index, item: { ...item, status: "in_progress" } });
  } else if (reply.type === "custom_tool_call") {
    item = { id: `ctc_${randomUUID()}`, ...reply, status: "completed" };
    emit("response.output_item.added", { output_index, item: { ...item, status: "in_progress", input: "" } });
  } else {
    const id = `fc_${randomUUID()}`;
    const call = { id, ...reply };
    emit("response.output_item.added", { output_index, item: { ...call, status: "in_progress", arguments: "" } });
    emit("response.function_call_arguments.delta", { item_id: id, output_index, delta: reply.arguments });
    emit("response.function_call_arguments.done", { item_id: id, output_index, arguments: reply.arguments });
    item = { ...call, status: "completed" };
  }
  emit("response.output_item.done", { output_index, item });
  const usage = { input_tokens: 32, output_tokens: 12, total_tokens: 44 };
  emit("response.completed", { response: { ...response, status: "completed", output: [item], usage } });
  return response.id;
}

/** Script only the model. A reloaded thread can replay old tool outputs,
 * so only calls issued by this fixture can advance the exercise. */
export function codexModel(text?: string) {
  const requests: Seen[] = [];
  const results: Result[] = [];
  const calls = new Map<string, string>();
  let searchId: string | undefined;
  let discovered: Offered[] | undefined;
  let verify = false;
  // WebSocket follow-ups may send only the result of the last call.
  let exec: Tool | undefined;
  let review: { call_id: string; input: string; paths: readonly string[]; viewing: boolean } | undefined;

  function prepareReview(paths: readonly string[], viewing: boolean) {
    exec = undefined;
    const edit = `const newContent = file.content.replaceAll("Mara", "Mira");
      const edit = await tools.${EDIT}({ path, newContent });
      text("edit=" + path + ":" + edit.content[0].text);`;
    const input = `${inspect}
    for (const path of ${JSON.stringify(paths)}) {
      const file = JSON.parse((await tools.${READ}({ path })).content[0].text);
      text("read=" + file.path + ":" + file.content);
      ${viewing ? "" : edit}
    }`;
    review = { call_id: `call_${randomUUID()}`, input, paths, viewing };
  }

  function answer(tools: Map<string, Tool>, search: boolean): Reply {
    if (review) {
      const { call_id, input, paths, viewing } = review;
      const result = results.at(-1);
      if (result?.call_id === call_id) {
        const { output } = result;
        if (!paths.every((path) => output.includes(`read=${path}:`))) return "Missing Pragma read.";
        if (viewing) return "Confirmed.";
        const staged = (path: string) => output.includes(`edit=${path}:Staged `);
        if (paths.every(staged)) return "Ready for review.";
        if (
          paths.length === 2 &&
          staged(paths[0]) &&
          output.match(/Staged /g)?.length === 1 &&
          output.includes(`edit=${paths[1]}:The requested entry is unavailable.`)
        )
          return "Access withdrawn.";
        return "Unexpected Pragma edit result.";
      }
      if (!exec || calls.has(call_id)) return "Missing Code Mode call or result.";
      calls.set(call_id, exec.name);
      return { type: "custom_tool_call", ...exec, call_id, input };
    }
    if (search && !searchId) {
      searchId = `search_${randomUUID()}`;
      return { type: "tool_search_call", execution: "client", call_id: searchId, arguments: { query: "pragma" } };
    }
    if (searchId && !discovered) return "Missing Pragma search result.";
    const read = results.find((r) => r.name === READ);
    if (verify && read) return "Confirmed.";
    if (results.some((r) => r.name === EDIT)) return "Ready for review.";
    const name = read ? EDIT : READ;
    const input: { path: string; newContent?: string } = { path: "Draft.md" };
    if (read) {
      const note = /(?:^|")(Mara(?: [0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})?)(?:\\*"|$)/.exec(read.output);
      if (!note) return "Unexpected draft content.";
      input.newContent = note[1].replace("Mara", "Mira");
    }
    const tool = exec ?? tools.get(name);
    if (!tool) return "Missing Pragma tool.";
    const call_id = `call_${randomUUID()}`;
    calls.set(call_id, name);
    if (exec) {
      const inputCode = `${verify ? inspect : ""}text((await tools.${name}(${JSON.stringify(input)})).content[0].text)`;
      return { type: "custom_tool_call", ...exec, call_id, input: inputCode };
    }
    return { type: "function_call", ...tool, call_id, arguments: JSON.stringify(input) };
  }

  function generate({ model, tools = [], input }: Prompt) {
    // Codex may compact history with the previous model before it sends
    // the user's next message to a different one.
    if (input.at(-1)?.type === "compaction_trigger") {
      const reply: Reply = { type: "compaction", encrypted_content: "fixture-summary" };
      requests.push({ model, input, tools: [], reply });
      return reply;
    }
    for (const item of input) {
      if ("role" in item && item.role === "user" && /\bVERIFY_AGAIN\b/.test(JSON.stringify(item.content))) {
        verify = true;
      }
      if (item.type === "tool_search_output" && searchId && item.call_id === searchId) discovered ??= item.tools;
      if (item.type === "additional_tools") tools = item.tools;
      if (item.type !== "function_call_output" && item.type !== "custom_tool_call_output") continue;
      const { call_id, output } = item;
      const name = calls.get(call_id);
      if (!name) continue;
      calls.delete(call_id);
      results.push({ name, call_id, output: typeof output === "string" ? output : JSON.stringify(output) });
    }
    const offered = new Map<string, Tool>();
    const names: string[] = [];
    for (const tool of [...tools, ...(discovered ?? [])]) {
      if (tool.type === "namespace" && tool.name) {
        for (const { name } of tool.tools ?? []) {
          const qualified = `${tool.name.replace(/__$/, "")}__${name}`;
          offered.set(qualified, { name, namespace: tool.name });
          names.push(qualified);
        }
      } else {
        names.push(tool.name ?? tool.type);
        if (tool.type === "function" && tool.name) offered.set(tool.name, { name: tool.name });
      }
    }
    const search = tools.some((tool) => tool.type === "tool_search");
    exec ??= offered.get("functions__exec");
    const reply = text ?? answer(offered, search);
    requests.push({ model, input, tools: names, reply });
    return reply;
  }

  function respond(raw: string, res: ServerResponse) {
    try {
      const prompt: Prompt = JSON.parse(raw);
      if (!prompt.stream) return res.writeHead(400).end();
      const reply = generate(prompt);
      res.writeHead(200, { "content-type": "text/event-stream" });
      events(prompt.model, reply, (type, event) => res.write(`event: ${type}\ndata: ${event}\n\n`));
      res.end();
    } catch {
      res.writeHead(400).end("Invalid fixture request");
    }
  }

  // A client can send the user message in a warmup, then generate with an
  // empty delta. Only the generation may advance this script.
  let previous: { id: string; input: Prompt["input"]; tools?: Offered[] } | undefined;
  function websocket(payload: unknown, send: (event: string) => void) {
    const frame = payload as Prompt & { type: string; generate?: boolean; previous_response_id?: string };
    if (frame?.type !== "response.create") throw new Error("Expected a response.create frame");
    const prior = previous?.id === frame.previous_response_id ? previous : undefined;
    const input = [...(prior?.input ?? []), ...(frame.input ?? [])];
    const tools = frame.tools ?? prior?.tools;
    const reply = frame.generate === false ? undefined : generate({ model: frame.model, tools, input });
    const id = events(frame.model, reply, (_type, event) => send(event));
    previous = { id, input: reply === undefined ? input : [], tools };
  }
  return { requests, results, respond, websocket, prepareReview };
}

export async function mockCodex(endpoint: string | number) {
  const model = codexModel();
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/responses") return res.writeHead(404).end();
    if (req.headers.authorization !== "Bearer pragma-test") return res.writeHead(401).end();
    try {
      let raw = "";
      req.setEncoding("utf8");
      for await (const chunk of req) raw += chunk;
      model.respond(raw, res);
    } catch {
      res.writeHead(400).end("Invalid fixture request");
    }
  });
  if (typeof endpoint === "number") server.listen(endpoint, "127.0.0.1");
  else server.listen(endpoint);
  await once(server, "listening");
  if (typeof endpoint === "string") chmodSync(endpoint, 0o600);
  return {
    ...model,
    async close() {
      if (!server.listening) return;
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
