import type { RequestPermissionRequest, RequestPermissionResponse, SessionUpdate } from "@agentclientprotocol/sdk";
import { z } from "zod";
import type { privateToolInputs } from "./privateMcp.ts";

type Inputs = ReturnType<typeof privateToolInputs>;

const id = z.string().regex(/\S/);
const call = z.strictObject({
  sessionUpdate: z.literal("tool_call"),
  toolCallId: id,
  kind: z.literal("execute"),
  status: z.literal("in_progress"),
  title: z.string(),
  _meta: z.strictObject({ is_mcp_tool_call: z.literal(true) }),
  rawInput: z.strictObject({
    server: z.literal("pragma"),
    tool: z.enum([
      "list_space_files",
      "read_space_file",
      "search_space_passages",
      "look_at_image",
      "look_at_gallery",
      "read_pragma_spec",
      "propose_create_document",
      "propose_edits",
      "propose_edit_file",
    ]),
    arguments: z.unknown(),
  }),
});
const approval = z.strictObject({
  sessionId: id,
  toolCall: z.strictObject({ toolCallId: id, kind: z.literal("execute"), status: z.literal("pending") }),
  _meta: z.strictObject({ is_mcp_tool_approval: z.literal(true) }),
  options: z.array(z.strictObject({ optionId: id, kind: z.string(), name: z.string() })),
});

function offered(update: SessionUpdate, inputs: Inputs) {
  const parsed = call.safeParse(update);
  if (!parsed.success) return false;
  const { title, rawInput } = parsed.data;
  const { tool } = rawInput;
  return title === `pragma: ${tool}` && inputs[tool]?.safeParse(rawInput.arguments).success === true;
}

// The adapter sends the tool identity only on the initial update. Consume
// its ID even on a denial. The private MCP host still checks every action.
export function createCodexPermissions(inputs: Inputs) {
  const calls = new Map<string, boolean>();
  return {
    observe(update: SessionUpdate) {
      if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return;
      const key = update.toolCallId;
      calls.set(key, !calls.has(key) && offered(update, inputs));
    },
    request(params: RequestPermissionRequest): RequestPermissionResponse {
      const key = params.toolCall.toolCallId;
      const pending = calls.get(key);
      calls.set(key, false);
      if (pending && approval.safeParse(params).success) {
        const { options } = params;
        const once = options.filter((o) => o.optionId === "allow_once" || o.kind === "allow_once");
        if (
          new Set(options.map((o) => o.optionId)).size === options.length &&
          once.length === 1 &&
          once[0].optionId === "allow_once" &&
          once[0].kind === "allow_once" &&
          once[0].name === "Allow"
        )
          return { outcome: { outcome: "selected", optionId: "allow_once" } };
      }
      return { outcome: { outcome: "cancelled" } };
    },
  };
}
