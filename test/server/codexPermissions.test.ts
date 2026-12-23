import type { PermissionOption, RequestPermissionRequest, SessionUpdate } from "@agentclientprotocol/sdk";
import { describe, expect, it } from "vitest";
import { createCodexPermissions } from "../../src/server/workArea/codexPermissions.ts";
import { privateToolInputs } from "../../src/server/workArea/privateMcp.ts";

const once: PermissionOption = { optionId: "allow_once", name: "Allow", kind: "allow_once" };
const always: PermissionOption = { optionId: "allow_always", name: "Always allow", kind: "allow_always" };
const selected = { outcome: { outcome: "selected", optionId: "allow_once" } };
const cancelled = { outcome: { outcome: "cancelled" } };
const input = { server: "pragma", tool: "read_space_file", arguments: { path: "Draft.md" } };
const call = {
  sessionUpdate: "tool_call",
  toolCallId: "call_X",
  title: "pragma: read_space_file",
  kind: "execute",
  status: "in_progress",
  rawInput: input,
  _meta: { is_mcp_tool_call: true },
} satisfies SessionUpdate;
const request: RequestPermissionRequest = {
  sessionId: "session",
  toolCall: { toolCallId: call.toolCallId, kind: "execute", status: "pending" },
  _meta: { is_mcp_tool_approval: true },
  options: [always, once, { optionId: "cancel", name: "Cancel", kind: "reject_once" }],
};

describe("Codex private MCP permission requests", () => {
  it.each([
    ["list_space_files", { path: "" }, false],
    ["read_space_file", { path: "Draft.md" }, false],
    ["search_space_passages", { query: "a draft", folder: "Notes" }, false],
    ["read_pragma_spec", { section: "generateVideo" }, false],
    ["propose_create_document", { path: "New.md", content: "new" }, true],
    ["propose_edits", { path: "Draft.md", changes: [{ find: "a", replace: "b" }] }, true],
    ["propose_edit_file", { path: "Draft.md", newContent: "edit" }, true],
  ] as const)("selects only the one-time option for %s when offered", (tool, args, write) => {
    for (const writable of [false, true]) {
      const gate = createCodexPermissions(privateToolInputs(writable, true));
      gate.observe({ ...call, title: `pragma: ${tool}`, rawInput: { ...input, tool, arguments: args } });
      expect(gate.request(request)).toEqual(write && !writable ? cancelled : selected);
      expect(gate.request(request)).toEqual(cancelled);
      gate.observe(call);
      expect(gate.request(request)).toEqual(cancelled);
    }
  });

  it.each([
    ["look_at_image", { path: "Poster.canvas.html" }],
    ["look_at_gallery", { from: 21 }],
  ] as const)("allows %s only in a turn with something to look at", (tool, args) => {
    for (const shown of [false, true]) {
      const gate = createCodexPermissions(privateToolInputs(false, true, { image: shown, gallery: shown }));
      gate.observe({ ...call, title: `pragma: ${tool}`, rawInput: { ...input, tool, arguments: args } });
      expect(gate.request(request)).toEqual(shown ? selected : cancelled);
    }
  });

  it("denies a spec request if the host did not offer the spec", () => {
    const gate = createCodexPermissions(privateToolInputs(true, false));
    const tool = "read_pragma_spec";
    gate.observe({ ...call, title: `pragma: ${tool}`, rawInput: { ...input, tool, arguments: { section: "flows" } } });
    expect(gate.request(request)).toEqual(cancelled);
  });

  it("correlates independent calls by ID and denies a request arriving before its update", () => {
    const gate = createCodexPermissions(privateToolInputs(true, true));
    const other = (toolCallId: string) => ({ ...request, toolCall: { ...request.toolCall, toolCallId } });
    gate.observe(call);
    gate.observe({ ...call, toolCallId: "parallel" });
    expect(gate.request(other("early"))).toEqual(cancelled);
    gate.observe({ ...call, toolCallId: "early" });
    expect(gate.request(other("early"))).toEqual(cancelled);
    expect(gate.request(other("parallel"))).toEqual(selected);
    expect(gate.request(request)).toEqual(selected);
  });

  it("retires duplicated, updated or completed calls even if the original announcement reappears", () => {
    for (const change of [
      call,
      { ...call, title: "changed" },
      { sessionUpdate: "tool_call_update", toolCallId: call.toolCallId },
      { sessionUpdate: "tool_call_update", toolCallId: call.toolCallId, status: "completed" },
    ] satisfies SessionUpdate[]) {
      const gate = createCodexPermissions(privateToolInputs(true, true));
      gate.observe(call);
      gate.observe(change);
      expect(gate.request(request)).toEqual(cancelled);
      gate.observe(call);
      expect(gate.request(request)).toEqual(cancelled);
    }
  });

  it("denies native tools, forged markers, contradictory titles and invalid inputs", () => {
    for (const change of [
      { title: "Run shell", rawInput: { command: "pwd" } },
      { _meta: {} },
      { _meta: { is_mcp_tool_call: true, terminal_info: {} } },
      { kind: "read" },
      { status: "completed" },
      { title: "pragma: list_space_files" },
      { rawInput: { ...input, server: "other" } },
      { rawInput: { ...input, command: "pwd" } },
      { title: "pragma: shell", rawInput: { ...input, tool: "shell" } },
      { title: "pragma: constructor", rawInput: { ...input, tool: "constructor" } },
      { rawInput: { ...input, arguments: { path: "" } } },
      { rawInput: { ...input, arguments: { path: "Draft.md", scope: "" } } },
      { title: "pragma: propose_edit_file", rawInput: { ...input, tool: "propose_edit_file" } },
      { title: "pragma: read_pragma_spec", rawInput: { ...input, tool: "read_pragma_spec" } },
    ] satisfies Partial<SessionUpdate>[]) {
      const gate = createCodexPermissions(privateToolInputs(true, true));
      gate.observe({ ...call, ...change });
      expect(gate.request(request)).toEqual(cancelled);
    }
  });

  it("consumes an invalid request without granting an alternative or a retry", () => {
    for (const change of [
      { _meta: {} },
      { _meta: { is_mcp_tool_approval: true, persist: "always" } },
      { toolCall: { ...request.toolCall, kind: "edit" } },
      { toolCall: { ...request.toolCall, status: "in_progress" } },
      { toolCall: { ...request.toolCall, title: "Run shell" } },
      { toolCall: { ...request.toolCall, rawInput: { command: "pwd" } } },
      { options: [always] },
      { options: [once, once] },
      { options: [once, { ...always, optionId: once.optionId }] },
      { options: [once, { ...once, optionId: "accept" }] },
      { options: [{ ...once, kind: "allow_always" }] },
      { options: [{ ...once, name: "Always allow" }] },
      { options: [{ ...once, optionId: "allow_session" }] },
    ] satisfies Partial<RequestPermissionRequest>[]) {
      const gate = createCodexPermissions(privateToolInputs(true, true));
      gate.observe(call);
      expect(gate.request({ ...request, ...change })).toEqual(cancelled);
      expect(gate.request(request)).toEqual(cancelled);
    }
  });
});
