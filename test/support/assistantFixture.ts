import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assert, vi } from "vitest";
import { findSpaceId, loadGlobalConfig } from "../../src/config/loadConfig.ts";
import type { ChatMode } from "../../src/protocol/api.ts";
import { type EditorContext, runChatOn } from "../../src/server/chatHandler.ts";
import type { AgentGrants } from "../../src/server/workArea/agentHost.ts";
import { createAssistantTurn } from "../../src/server/workArea/assistantTurn.ts";
import type { SandboxEditor } from "../../src/server/workArea/editorContext.ts";
import { createEditorSandbox } from "../../src/server/workArea/editorSandbox.ts";
import { openSandboxBackend } from "../../src/server/workArea/sandboxBackend.ts";
import { openScreen } from "../../src/server/workArea/screen.ts";
import { isolateConfig, tempSpace } from "./isolation.ts";
import { type AssistantCall, scriptedAssistant } from "./scriptedAssistant.ts";

/** What a turn is asked besides its mode and what is on screen. */
export type AssistantAsked = Partial<Parameters<typeof runChatOn>[5]> & { message?: string };

export const readFile = (path: string) => ({ name: "read_space_file", input: { path } });
export const createFile = (path: string, content: string) => ({
  name: "propose_create_document",
  input: { path, content },
});
export const editFile = (path: string, newContent: string) => ({
  name: "propose_edit_file",
  input: { path, newContent },
});

const plan = "Notes/Plan.md";

/** A space with a thread "A" on its Notes folder, for the built-in assistant to
 * take turns in as the app starts them: it reads the whole space. */
export async function assistantFixture(files: Record<string, string | Uint8Array> = {}) {
  const configDir = isolateConfig();
  const spaceRoot = tempSpace();
  const spaceId = findSpaceId(loadGlobalConfig(), spaceRoot);
  assert(spaceId);
  const documents = {
    [plan]: "kept",
    "AGENTS.md": "Root guidelines.",
    "Notes/AGENTS.md": "---\npragma:\n---\nScope guidelines.",
    ...files,
  };
  const put = (name: string, content: string | Uint8Array) => {
    mkdirSync(path.dirname(path.join(spaceRoot, name)), { recursive: true });
    writeFileSync(path.join(spaceRoot, name), content);
  };
  for (const [name, content] of Object.entries(documents)) put(name, content);
  const options = { spaceRoot, spaceId };
  const backend = await openSandboxBackend(options);
  const thread = backend.thread("A");
  const set = backend.begin(thread);
  const controller = new AbortController();
  const grants: { current?: AgentGrants } = { current: { read: [""], edit: ["Notes"] } };
  const activity = { tool: vi.fn(), listed: vi.fn(), read: vi.fn(), staged: vi.fn() };
  const host = createEditorSandbox(spaceRoot);
  assert(host);
  const screen = (editor: SandboxEditor) => openScreen(spaceRoot, host, editor);
  const sandbox = createAssistantTurn({
    backend,
    thread,
    turn: "a".repeat(32),
    signal: controller.signal,
    grants: () => grants.current,
    viewing: host.assistantViewing,
    open: screen,
    activity,
  });
  const close = vi.fn(async () => undefined);
  const connect = vi.fn(async () => ({ tools: {}, close }));
  const counted = vi.fn();
  async function run(
    calls: AssistantCall[],
    mode: ChatMode = "suggesting",
    shown: EditorContext = { view: "document", filePath: path.join(spaceRoot, plan) },
    beside?: EditorContext,
    { message = "Revise it.", ...more }: AssistantAsked = {},
  ) {
    const model = scriptedAssistant(calls);
    const response = await runChatOn(
      model,
      spaceRoot,
      shown,
      [{ role: "user", content: "Earlier question." }],
      message,
      {
        mode,
        beside,
        scope: "Notes",
        sandbox,
        activity,
        counted,
        external: {
          connect,
          servers: [{ id: "test", label: "Test", url: "http://example.invalid", assistant: true, flows: false }],
        },
        ...more,
      },
    );
    const answers = model.doStreamCalls.slice(1).map(({ prompt }) => {
      const message = prompt.at(-1);
      const result = message?.role === "tool" ? message.content[0] : undefined;
      return result?.type === "tool-result" && result.output.type === "text" ? result.output.value : undefined;
    });
    const initial = model.doStreamCalls[0];
    return {
      response,
      answers,
      model,
      prompt: JSON.stringify(initial.prompt),
      instructions: String(initial.prompt[0].content),
      offered: initial.tools?.map((t) => t.name),
    };
  }
  async function stage(path: string, content: string) {
    const before = backend.working().stat(path);
    assert(before);
    await backend.stage(
      { set, turnId: "previous", callId: path },
      [{ kind: "replace", path, content, expected: before.revision }],
      () => undefined,
    );
  }
  return {
    run,
    stage,
    put,
    options,
    configDir,
    spaceRoot,
    spaceId,
    host,
    backend,
    set,
    grants,
    screen,
    controller,
    close,
    counted,
    activity,
  };
}
