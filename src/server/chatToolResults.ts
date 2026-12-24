import type { ModelMessage, ToolCallPart, ToolResultPart } from "ai";

const MIN_REPEAT_CHARS = 1_024;
const READS = new Set([
  "read_current_document",
  "read_space_file",
  "list_space_files",
  "list_space_file_links",
  "search_space_files",
  "search_space_passages",
  "read_skill",
  "read_pragma_spec",
  "read_generations",
]);

// Every read must run to check access and record the revision for edits.
// Compare the SDK's original results, since the outgoing prompt can already
// contain references. Only shorten the newest results so the earlier text
// stays available to the model and the provider can reuse the prefix.
export function compactToolResults(messages: ModelMessage[], responses: readonly ModelMessage[]): ModelMessage[] {
  const last = messages.at(-1);
  if (last?.role !== "tool") return messages;
  const largeRead = last.content.some(
    (part) =>
      part.type === "tool-result" &&
      READS.has(part.toolName) &&
      part.output.type === "text" &&
      part.output.value.length >= MIN_REPEAT_CHARS,
  );
  if (!largeRead) return messages;

  const calls = new Map<string, ToolCallPart>();
  const latest = new Map<string, string>();

  function record(part: ToolResultPart) {
    const call = calls.get(part.toolCallId);
    if (call?.toolName !== part.toolName) return;
    const key = JSON.stringify([call.toolName, call.input]);
    const previous = latest.get(key);
    if (part.output.type === "text") latest.set(key, part.output.value);
    else latest.delete(key);
    return previous;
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
    const previous = record(part);
    if (part.output.type !== "text" || part.output.value.length < MIN_REPEAT_CHARS || previous !== part.output.value) {
      return part;
    }
    const value = `Same text as the last full response to ${part.toolName} with these arguments.`;
    return { ...part, output: { ...part.output, value } };
  });
  return [...messages.slice(0, -1), { ...last, content }];
}
