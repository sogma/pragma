import type { ModelMessage, ToolCallPart, ToolResultPart, ToolSet } from "ai";
import { characterBoundary } from "./chatAttachments.ts";
import { ATTACHED_TEXT_CHARS } from "./threadLog.ts";

// Compact search results can fit many hits below the usual threshold.
// Keep short answers where a reference would cost about as much.
const minRepeatChars = (name: string) =>
  name === "search_space_files" || name === "search_space_passages" ? 256 : 1_024;
const MCP_PREVIEW_LIMIT = 20_000;
const READS = new Set([
  "read_current_document",
  "read_space_file",
  "list_space_files",
  "list_open_folder",
  "list_space_file_links",
  "search_space_files",
  "search_space_passages",
  "read_skill",
  "read_pragma_spec",
  "read_generations",
]);

const readKey = (name: string, input: unknown) => JSON.stringify([name, input]);
const currentDocument = readKey("read_current_document", {});

export function createDocumentReads(current?: string) {
  const attached = new Map<string, string>();
  return {
    currentFile: current === undefined ? undefined : readKey("read_space_file", { path: current }),
    attached,
    rememberAttachment(path: string, text: string, whole: string | undefined) {
      if (text !== whole || text.length > ATTACHED_TEXT_CHARS) return;
      attached.set(readKey("read_space_file", { path }), text);
    },
  };
}

// Every read must run to check access and record the revision for edits.
// Compare the SDK's original results, since the outgoing prompt can already
// contain references. Only shorten the newest results so the earlier text
// stays available to the model and the provider can reuse the prefix.
export function compactToolResults(
  messages: ModelMessage[],
  responses: readonly ModelMessage[],
  documents = createDocumentReads(),
): ModelMessage[] {
  const last = messages.at(-1);
  if (last?.role !== "tool") return messages;
  const largeRead = last.content.some(
    (part) =>
      part.type === "tool-result" &&
      READS.has(part.toolName) &&
      part.output.type === "text" &&
      part.output.value.length >= minRepeatChars(part.toolName),
  );
  if (!largeRead) return messages;

  const calls = new Map<string, ToolCallPart>();
  const latest = new Map<string, { text: string; tool: string }>();

  function record(part: ToolResultPart) {
    const call = calls.get(part.toolCallId);
    if (call?.toolName !== part.toolName) return;
    // Only exact whole reads share a key. A section or range can happen
    // to contain the entire file without counting as a whole read.
    const request = readKey(call.toolName, call.input);
    const key = request === currentDocument && documents.currentFile ? documents.currentFile : request;
    const previous = latest.get(key);
    // A repeat through the other tool must not become the source of the text.
    if (part.output.type !== "text") latest.delete(key);
    else if (previous?.text !== part.output.value) {
      latest.set(key, { text: part.output.value, tool: part.toolName });
    }
    return { key, previous };
  }

  for (const message of responses.slice(0, -1)) {
    if (message.role === "assistant" && Array.isArray(message.content)) {
      calls.clear();
      for (const part of message.content) {
        if (part.type === "tool-call" && !part.providerExecuted && READS.has(part.toolName)) {
          calls.set(part.toolCallId, part);
        }
      }
    } else if (message.role === "tool") {
      for (const part of message.content) if (part.type === "tool-result") record(part);
    }
  }

  const content = last.content.map((part) => {
    if (part.type !== "tool-result") return part;
    const read = record(part);
    if (!read || part.output.type !== "text" || part.output.value.length < minRepeatChars(part.toolName)) return part;
    let value: string;
    if (documents.attached.get(read.key) === part.output.value) {
      value = "Same text as the complete attachment for this file in the user's message.";
    } else if (read.previous?.text === part.output.value) {
      value =
        read.previous.tool === part.toolName
          ? `Same text as the last full response to ${part.toolName} with these arguments.`
          : "Same text as the last full read of the open document.";
    } else return part;
    return { ...part, output: { ...part.output, value } };
  });
  return [...messages.slice(0, -1), { ...last, content }];
}

// Only the SDK's model-facing output is eligible. Raw MCP responses can
// carry private metadata. Keep errors and mixed media in their original form.
function mcpText(output: ToolResultPart["output"]): string | undefined {
  if (output.type === "text") return output.value;
  if (output.type === "json") return JSON.stringify(output.value);
  if (output.type !== "content") return undefined;
  const parts: string[] = [];
  for (const part of output.value) {
    if (part.type !== "text" || part.providerOptions) return undefined;
    parts.push(part.text);
  }
  return parts.join("\n");
}

// References belong to this reply. Number in prompt order so parallel
// results and repeated calls to the same action stay distinct.
export function previewMcpResults(messages: ModelMessage[], tools: ToolSet, kept: Map<number, string>): ModelMessage[] {
  const last = messages.at(-1);
  if (last?.role !== "tool") return messages;
  const before = kept.size;
  const content = last.content.map((part) => {
    if (part.type !== "tool-result" || !Object.hasOwn(tools, part.toolName)) return part;
    const text = mcpText(part.output);
    if (text === undefined || text.length <= MCP_PREVIEW_LIMIT) return part;
    const result = kept.size + 1;
    kept.set(result, text);
    const head = text.slice(0, characterBoundary(text, 1_500));
    const tail = text.slice(characterBoundary(text, text.length - 500));
    const value =
      `Preview of MCP result ${result} (${text.length} characters). The action already ran. ` +
      `For missing details use read_mcp_result with result ${result} instead of repeating the action.\n\n` +
      `${head}\n\n[Middle omitted]\n\n${tail}`;
    return { ...part, output: { ...part.output, type: "text" as const, value } };
  });
  if (kept.size === before) return messages;
  return [...messages.slice(0, -1), { ...last, content }];
}
