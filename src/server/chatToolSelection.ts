import { type ToolSet, type TypedToolResult, tool } from "ai";
import { z } from "zod";
import type { ResolvedMcpServer } from "../config/loadConfig.ts";
import type { ChatAttachment, ChatMessage } from "../protocol/api.ts";
import { fileKindForPath } from "../protocol/types.ts";
import type { EditorContext, SelectedFile } from "./chatHandler.ts";
import type { McpToolSurface } from "./mcpTools.ts";

const subjects = {
  read_pragma_spec:
    "Pragma formats (load before proposing or describing changes to Flows, Tables, Classes, canvases or Applets)",
  read_generations: "model calls, costs and run history",
  propose_image: "image proposals",
};

type Specialist = keyof typeof subjects;

interface TurnContext {
  shown: EditorContext;
  beside?: EditorContext;
  selected?: SelectedFile;
  attached: readonly ChatAttachment[];
}

const continuation = /^(?:what else|anything else|tell me more|go on|continue|more)[.!?\s]*$/i;
const format =
  /\b(?:read_pragma_spec|pragma|spec(?:ification)?s?|protocol|workflows?|flows?(?! of\b)|nodes?|tables?|class(?:es)?|applets?|canvas(?:es)?|luts?|frontmatter)\b/i;
const runs =
  /\b(?:read_generations|generations?|logs?|tokens?|costs?|usage|model (?:calls?|requests?)|runs?|fail(?:ed|ures?)?|errors?)\b/i;
const image = /\b(?:images?|photos?|pictures?|logos?|portraits?|artwork|graphics?)\b/i;
const lookup = /\b(?:find|locate|list|where (?:is|are)|is there|are there)\b/i;
const create = /\b(?:make|create|generate|design)\b/i;
const draw = /\b(?:propose_image|illustrat\w*|draw(?:ing)?|paint(?:ing)?|watercolou?rs?|sketch(?:es)?|renders?)\b/i;
const writing =
  /\b(?:summari[sz]e|summary|rewrite|proofread|translate|shorten|rephrase|review|paragraphs?|sentences?|drafts?|wording|prose|notes?|documents?|attachments?|passages?|chapters?|screenplays?|pdf|md|txt|csv)\b/i;

// Only a direct continuation inherits a topic. A fresh question should not
// pay for an unrelated tool just because it came up earlier in the thread.
function topic(message: string, history: readonly ChatMessage[]): string {
  const current = message.trim();
  if (!continuation.test(current)) return current;
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    if (entry.role !== "user") continue;
    const request = entry.content.trim();
    if (!continuation.test(request)) return request;
  }
  return current;
}

// Narrow only on positive evidence. Unrecognized requests, including
// unfamiliar languages and ambiguous follow-ups, retain all allowed native tools.
function deferredChatTools(
  message: string,
  history: readonly ChatMessage[],
  { shown, beside, selected, attached }: TurnContext,
): Map<string, string> {
  const text = topic(message, history);
  const wanted = new Set<Specialist>();
  if (format.test(text)) wanted.add("read_pragma_spec");
  if (runs.test(text)) wanted.add("read_generations");
  const picture = image.test(text);
  if (draw.test(text) || (picture && (!lookup.test(text) || create.test(text)))) wanted.add("propose_image");
  if (!wanted.size && !picture && !writing.test(text)) return new Map();

  const kinds = new Set<string>();
  const addPath = (path: string) => {
    const kind = fileKindForPath(path);
    if (kind) kinds.add(kind);
  };
  for (const pane of [shown, beside]) {
    if (pane?.view === "document") addPath(pane.filePath);
    else if (pane) kinds.add(pane.view);
  }
  if (selected) addPath(selected.path);
  for (const each of attached) {
    if ("file" in each) addPath(each.file);
    else if (!each.folder) addPath(each.path);
  }
  if (kinds.has("flow")) wanted.add("read_generations");
  if (["flow", "table", "class", "applet", "canvas", "lut"].some((kind) => kinds.has(kind)))
    wanted.add("read_pragma_spec");
  if (kinds.has("image")) wanted.add("propose_image");

  const deferred = new Map<string, string>();
  for (const name of Object.keys(subjects) as Specialist[]) {
    if (!wanted.has(name)) deferred.set(name, subjects[name]);
  }
  return deferred;
}

// For one or two external tools the loader itself can cost as much as the
// definitions, and using one would require another model call.
const DIRECT_MCP_TOOLS = 2;
const NAMED_MCP_TOOLS = 10;

// Match the user's words locally. Server labels need not be sent to the
// model, and a partial match inside another server's ID is not a request.
function mentions(message: string, name: string) {
  const literal = name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return literal.length > 0 && new RegExp(`(?<![\\p{L}\\p{N}_-])${literal}(?![\\p{L}\\p{N}_-])`, "iu").test(message);
}

export function chatToolSelection(
  native: ToolSet,
  mcp: McpToolSurface,
  message: string,
  history: readonly ChatMessage[],
  context: TurnContext & { servers: readonly ResolvedMcpServer[] },
) {
  const tools = { ...native, ...mcp.tools };
  const permitted = Object.keys(tools);
  const deferred = deferredChatTools(message, history, context);
  const missing = Object.keys(native).flatMap((name) => deferred.get(name) ?? []);
  let nativePending = missing.length > 0;
  if (nativePending) {
    tools.load_more_tools = tool({
      description: `Call if you need tools for ${missing.join(", ")}.`,
      inputSchema: z.object({}),
      execute: async () => "The additional tools are available for the rest of this turn.",
    });
  }

  // A small service the user names can cost less to include than to fetch
  // with another model call. Count only tools this mode permits.
  const connected = new Set(Object.keys(mcp.tools));
  const pending = new Set(connected.size > DIRECT_MCP_TOOLS ? connected : []);
  if (pending.size) {
    const named = new Set(
      context.servers.filter(({ id, label }) => mentions(message, id) || mentions(message, label)).map(({ id }) => id),
    );
    const requested = mcp.described.filter(({ server }) => named.has(server));
    if (requested.length <= NAMED_MCP_TOOLS) {
      for (const { name } of requested) pending.delete(name);
    }
  }

  // Validate the entire batch before releasing any tool, including in Viewing.
  if (pending.size) {
    tools.load_mcp_tools = tool({
      description:
        "Before using missing MCP tools, load their exact names from the server list. Runs no external action.",
      inputSchema: z.strictObject({ names: z.array(z.string()).min(1) }),
      execute: async ({ names }) => {
        if (!names.every((name) => connected.has(name)))
          throw new Error("Use only MCP tool names from the server list.");
        return names;
      },
      toModelOutput: () => ({ type: "text", value: "Requested MCP tools loaded for this turn. No action taken." }),
    });
  }

  function active() {
    const names = permitted.filter((name) => !pending.has(name) && !(nativePending && deferred.has(name)));
    if (nativePending) names.push("load_more_tools");
    if (pending.size) names.push("load_mcp_tools");
    return names;
  }

  // Apply successful local loads together on the following step. A parallel
  // action must not execute just because another call requested its schema.
  function expand(results: readonly TypedToolResult<ToolSet>[]) {
    const before = pending.size;
    const hadNativePending = nativePending;
    for (const result of results) {
      if (result.providerExecuted) continue;
      if (result.toolName === "load_more_tools") nativePending = false;
      if (result.toolName === "load_mcp_tools" && Array.isArray(result.output)) {
        for (const name of result.output) pending.delete(name);
      }
    }
    if (hadNativePending !== nativePending || before !== pending.size) return active();
  }

  return { tools, initial: active(), expand };
}
