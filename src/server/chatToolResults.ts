import { isDeepStrictEqual } from "node:util";
import type { JSONValue, ModelMessage, ToolCallPart, ToolResultPart, ToolSet } from "ai";
import { isSkillAddress } from "../protocol/agentsAddress.ts";
import { requestedAnchor } from "../protocol/markdownSections.ts";
import type { SkillReads } from "./assistantReading.ts";
import { characterBoundary, passageWithDefaults } from "./chatAttachments.ts";
import { pdfPassageWithDefaults } from "./chatPdfs.ts";
import { hasLineBounds } from "./fileLines.ts";
import { ATTACHED_TEXT_CHARS } from "./threadLog.ts";

// Compact search results can fit many hits below the usual threshold.
// Keep short answers where a reference would cost about as much.
export const minRepeatChars = (name: string) =>
  name === "search_space_files" || name === "search_space_passages" ? 256 : 1_024;
const MCP_PREVIEW_LIMIT = 20_000;
const PASSAGE_READS = new Set([
  "read_chat_attachment",
  "read_chat_reply",
  "read_current_pdf",
  "read_mcp_result",
  "read_web_result",
]);
const SECTION_READS = new Set(["read_space_file", "read_pragma_spec"]);
const READS = new Set([
  ...PASSAGE_READS,
  ...SECTION_READS,
  "read_current_document",
  "list_space_files",
  "list_open_folder",
  "list_space_file_links",
  "search_space_files",
  "search_space_passages",
  "read_skill",
  "read_generations",
  "read_webpage",
]);

const readKey = (name: string, input: unknown) => JSON.stringify([name, input]);
const currentDocument = readKey("read_current_document", {});

function documentRequest(
  name: string,
  { startLine, endLine, ...source }: { startLine?: number; endLine?: number },
  currentFile?: string,
) {
  const file = readKey(name, source);
  const key = file === currentDocument && currentFile ? currentFile : file;
  // A range can cover every line without authorizing edits or matching
  // a whole attachment. Only default its start once a bound is present.
  if (startLine === undefined && endLine === undefined) return { key };
  return { key: JSON.stringify([key, startLine ?? 1, endLine]), target: "line range" };
}

function skillRequest(skill: string, file?: string) {
  return { key: readKey("read_skill", { skill, file }), target: file === undefined ? "skill" : "skill file" };
}

function readRequest({ toolName: name, input }: ToolCallPart, documents: ReturnType<typeof createDocumentReads>) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { key: readKey(name, input) };
  if (name === "list_space_files") {
    return { key: readKey(name, { folder: "", from: 1, inventory: false, ...input }), target: "page" };
  }
  if (name === "read_skill" && "skill" in input && typeof input.skill === "string") {
    const file = "file" in input ? input.file : undefined;
    const fields = Object.keys(input).length;
    if (fields === 1) return skillRequest(input.skill);
    if (fields === 2 && typeof file === "string") return skillRequest(input.skill, file);
  }
  if (
    name === "read_space_file" &&
    "path" in input &&
    typeof input.path === "string" &&
    Object.keys(input).length === 1
  ) {
    const path = input.path.trim();
    const target = isSkillAddress(path) && documents.resolveSkill?.(path);
    if (target) return skillRequest(target.skill.folder, target.file);
  }
  if ((name === "read_current_document" || name === "read_space_file") && !("section" in input)) {
    return documentRequest(name, input, documents.currentFile);
  }
  const passage = PASSAGE_READS.has(name);
  const args =
    name === "read_current_pdf" ? pdfPassageWithDefaults(input) : passage ? passageWithDefaults(input) : input;
  const byHeading = name === "read_chat_attachment" || SECTION_READS.has(name);
  if (byHeading && "section" in args && typeof args.section === "string") {
    const { section, ...source } = args;
    const anchor = requestedAnchor(section);
    // Keep punctuation-only headings separate from empty and omitted
    // section arguments, which can request an entire file.
    if (anchor && !hasLineBounds(source)) {
      return { key: JSON.stringify([name, source, anchor]), target: passage ? "passage" : "section" };
    }
  }
  return { key: readKey(name, args), target: passage ? "passage" : undefined };
}

// Only the local passage readers return JSON we can shorten. The text
// alone determines whether a reference saves enough to be worth sending.
function largeRead({ toolName, output }: ToolResultPart) {
  const minimum = minRepeatChars(toolName);
  if (!PASSAGE_READS.has(toolName)) {
    return output.type === "text" && output.value.length >= minimum ? output : undefined;
  }
  if (output.type !== "json") return;
  const { value } = output;
  if (!value || typeof value !== "object" || !("text" in value)) return;
  if (typeof value.text !== "string" || value.text.length < minimum || typeof value.offset !== "number") return;
  if (value.next !== undefined && typeof value.next !== "number") return;
  if (toolName === "read_chat_reply" && typeof value.reply !== "number") return;
  if ((toolName === "read_mcp_result" || toolName === "read_web_result") && typeof value.result !== "number") return;
  return { ...output, value };
}

export function createDocumentReads(
  current?: string,
  namedSkills: readonly string[] = [],
  resolveSkill?: SkillReads["resolve"],
) {
  const attached = new Map<string, string>();
  return {
    currentFile: current === undefined ? undefined : readKey("read_space_file", { path: current }),
    resolveSkill,
    namedSkills: new Set(namedSkills),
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
  keepFullWebReads?: ReadonlySet<string>,
): ModelMessage[] {
  const last = messages.at(-1);
  if (last?.role !== "tool") return messages;
  if (!last.content.some((part) => part.type === "tool-result" && READS.has(part.toolName) && largeRead(part))) {
    return messages;
  }

  const calls = new Map<string, ToolCallPart>();
  const latest = new Map<string, { value: JSONValue; call: ToolCallPart }>();

  function record(part: ToolResultPart) {
    const call = calls.get(part.toolCallId);
    if (call?.toolName !== part.toolName) return;
    const { key, target } = readRequest(call, documents);
    const output = largeRead(part);
    if (!output || (part.toolName === "read_webpage" && keepFullWebReads?.has(part.toolCallId))) {
      latest.delete(key);
      return;
    }
    if (target === "skill" && output.type === "text" && documents.namedSkills.has(output.value)) {
      latest.delete(key);
      return { key, output, named: true };
    }
    // Equal text can have a different continuation. Keep the tool that
    // supplied the last full result even when another tool repeats it.
    const previous = latest.get(key);
    if (previous && isDeepStrictEqual(previous.value, output.value)) {
      const alias = isDeepStrictEqual(previous.call.input, call.input) ? undefined : target;
      return { key, output, source: previous.call.toolName, alias };
    }
    latest.set(key, { value: output.value, call });
    return { key, output };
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
    if (!read) return part;
    const { key, output, source, alias, named } = read;
    let text: string;
    if (named) {
      text = "Same text as this skill in the system prompt.";
    } else if (documents.attached.get(key) === output.value) {
      text = "Same text as the complete attachment for this file in the user's message.";
    } else if (source === part.toolName) {
      const request = alias ? `for this ${alias}` : "with these arguments";
      text = `Same text as the last full response to ${part.toolName} ${request}.`;
    } else if (alias === "skill" || alias === "skill file") {
      text = `Same text as the last full response for this ${alias}.`;
    } else if (source) {
      text =
        alias === "line range"
          ? "Same text as the last full response for this line range in the open document."
          : "Same text as the last full read of the open document.";
    } else return part;
    return output.type === "text"
      ? { ...part, output: { ...output, value: text } }
      : { ...part, output: { ...output, value: { ...output.value, text } } };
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
