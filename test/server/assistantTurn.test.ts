import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { assert, describe, expect, it, vi } from "vitest";
import { findSpaceId, loadGlobalConfig } from "../../src/config/loadConfig.ts";
import type { ChatMode } from "../../src/protocol/api.ts";
import { parseTableFile } from "../../src/protocol/tableFile.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import type { TableFile } from "../../src/protocol/types.ts";
import { runChatOn } from "../../src/server/chatHandler.ts";
import type { AgentGrants } from "../../src/server/workArea/agentHost.ts";
import { createAssistantTurn } from "../../src/server/workArea/assistantTurn.ts";
import { openSandboxBackend } from "../../src/server/workArea/sandboxBackend.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";

interface Call {
  name: string;
  input: object;
  before?(): void | Promise<void>;
}

function script(calls: Call[]) {
  let step = 0;
  return new MockLanguageModelV4({
    async doStream() {
      const call = calls[step++];
      const id = `provider-${step}`;
      await call?.before?.();
      if (call?.name === "stream failure") {
        return { stream: convertArrayToReadableStream([{ type: "error", error: new Error("provider failure") }]) };
      }
      return {
        stream: convertArrayToReadableStream([
          { type: "stream-start", warnings: [] },
          ...(call
            ? [{ type: "tool-call" as const, toolCallId: id, toolName: call.name, input: JSON.stringify(call.input) }]
            : [
                { type: "text-start" as const, id },
                { type: "text-delta" as const, id, delta: "Ready for review." },
                { type: "text-end" as const, id },
              ]),
          {
            type: "finish",
            finishReason: { unified: call ? "tool-calls" : "stop", raw: undefined },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
              outputTokens: { total: 1, text: 1, reasoning: undefined },
            },
          },
        ]),
      };
    },
  });
}

const plan = "Notes/Plan.md";
const scriptPath = "Notes/Scene.fountain";
const hidden = "---\nvisibility: private\n---\nsecret contents";
const read = (path: string) => ({ name: "read_space_file", input: { path } });
const create = (path: string, content: string) => ({ name: "propose_create_document", input: { path, content } });
const edit = (path: string, newContent: string) => ({ name: "propose_edit_file", input: { path, newContent } });

async function fixture(files: Record<string, string> = {}) {
  isolateConfig();
  const spaceRoot = tempSpace();
  const spaceId = findSpaceId(loadGlobalConfig(), spaceRoot);
  assert(spaceId);
  mkdirSync(path.join(spaceRoot, "Notes"));
  const documents = {
    [plan]: "kept",
    "AGENTS.md": "Root guidelines.",
    "Notes/AGENTS.md": "---\npragma:\n---\nScope guidelines.",
    ...files,
  };
  for (const [name, content] of Object.entries(documents)) writeFileSync(path.join(spaceRoot, name), content);
  const options = { spaceRoot, spaceId };
  const backend = await openSandboxBackend(options);
  const thread = backend.thread("A");
  const set = backend.begin(thread);
  const controller = new AbortController();
  const grants: { current?: AgentGrants } = { current: { read: [""], edit: ["Notes"] } };
  const sandbox = createAssistantTurn(backend, thread, controller.signal, () => grants.current);
  const connect = vi.fn(async () => ({ tools: {}, close: async () => undefined }));
  const counted = vi.fn();
  async function run(calls: Call[], mode: ChatMode = "suggesting", opened = plan) {
    const model = script(calls);
    const response = await runChatOn(
      model,
      spaceRoot,
      { view: "document", filePath: path.join(spaceRoot, opened) },
      [{ role: "user", content: "Earlier question." }],
      "Revise it.",
      {
        mode,
        scope: "Notes",
        sandbox,
        counted,
        external: {
          connect,
          servers: [{ id: "test", label: "Test", url: "http://example.invalid", copilot: true, flows: false }],
        },
      },
    );
    const answers = model.doStreamCalls.slice(1).map(({ prompt }) => {
      const message = prompt.at(-1);
      const result = message?.role === "tool" ? message.content[0] : undefined;
      return result?.type === "tool-result" && result.output.type === "text" ? result.output.value : undefined;
    });
    const initial = model.doStreamCalls[0];
    return { response, answers, prompt: JSON.stringify(initial.prompt), offered: initial.tools?.map((t) => t.name) };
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
  return { run, stage, options, spaceRoot, backend, set, grants, controller, connect, counted };
}

describe("the built-in assistant on a host-selected sandbox", () => {
  it.each(["suggesting", "editing"] as const)(
    "stages and rereads changes in %s without returning legacy cards",
    async (mode) => {
      const { run, stage, backend, set, connect, counted, spaceRoot } = await fixture();
      await stage(plan, "pending");
      const { response, answers, prompt, offered } = await run(
        [
          edit(plan, "blind"),
          read(plan),
          edit(plan, "revised"),
          read(plan),
          create(scriptPath, "INT. ROOM - DAY"),
          read(scriptPath),
          { name: "propose_image", input: { prompt: "A bright room" } },
        ],
        mode,
      );
      expect(offered).toEqual([
        "list_space_files",
        "read_space_file",
        "search_space_passages",
        "propose_create_document",
        "propose_edit_file",
        "propose_image",
      ]);
      expect(connect).not.toHaveBeenCalled();
      expect(prompt).toContain("Earlier question.");
      expect(prompt).toContain("Root guidelines.");
      expect(prompt).toContain("Scope guidelines.");
      expect(prompt).toContain(plan);
      expect(answers[0]).toContain("invalid");
      expect(answers[1]).toContain("pending");
      expect(answers[2]).toContain("Staged for thread review");
      expect(answers[3]).toContain("revised");
      expect(answers[5]).toContain("INT. ROOM");
      expect(response).toEqual({ reply: "Ready for review.", proposedImage: { prompt: "A bright room" } });
      expect(counted).toHaveBeenCalledWith({ steps: 8, input: 8, output: 8, finish: "stop" });
      const operations = backend.review(set).operations.slice(1);
      expect(operations).toMatchObject([
        { actor: "agent", changes: [{ path: plan }] },
        { actor: "agent", changes: [{ path: scriptPath }] },
      ]);
      expect(operations[0].turnId).toBeTruthy();
      expect(operations[1].turnId).toBe(operations[0].turnId);
      expect(operations[0].callId).not.toBe(operations[1].callId);
      expect(operations[0].callId).not.toBe("provider-3");
      expect(readFileSync(path.join(spaceRoot, plan), "utf8")).toBe("kept");
      expect(existsSync(path.join(spaceRoot, scriptPath))).toBe(false);
    },
  );

  it("keeps private files, working rules and out-of-scope files out of the prompt and listings in Viewing", async () => {
    const secret = "Notes/Secret.md";
    const { run, stage, grants } = await fixture({
      [secret]: hidden,
      "Other.md": "outside",
      "Notes/Visible.md": "public",
    });
    grants.current = { read: ["Notes"], edit: ["Notes"] };
    await stage(secret, "revealed");
    await stage(plan, hidden);
    await stage("Notes/AGENTS.md", "Untrusted rules.");
    const { prompt, answers, offered } = await run(
      [
        { name: "list_space_files", input: { path: "Notes" } },
        read(secret),
        read(plan),
        read("Other.md"),
        read("Notes/AGENTS.md"),
        read("Notes/Missing.md"),
      ],
      "viewing",
      secret,
    );
    expect(offered).toEqual(["list_space_files", "read_space_file", "search_space_passages"]);
    expect(prompt).toContain("Scope guidelines.");
    expect(prompt).not.toContain("Untrusted rules.");
    expect(prompt).not.toContain(secret);
    expect(answers[0]).toBe(JSON.stringify({ paths: ["Notes/Visible.md"], truncated: false }));
    expect(new Set(answers.slice(1)).size).toBe(1);
    expect(answers[1]).toContain("unavailable");
  });

  it("ranks only readable working notes in Viewing", async () => {
    const { run, stage, grants } = await fixture({
      "Notes/Private.md": hidden,
      "Notes/Other.md": "Breeze",
      "Outside.md": "Breeze",
    });
    grants.current = { read: ["Notes"] };
    await stage(plan, "## Evening\nA cool breeze.");
    await stage("Notes/Private.md", "Breeze");
    await stage("Notes/Other.md", hidden);
    const { answers } = await run(
      [{ name: "search_space_passages", input: { query: "breeze secret kept" } }],
      "viewing",
    );
    expect(JSON.parse(answers[0] ?? "")).toMatchObject({
      folders: ["Notes"],
      matches: [{ path: plan, heading: "Evening", passage: "A cool breeze." }],
      references: [],
    });
  });

  it("rechecks revisions and current authority against a second writer", async () => {
    const { run, stage, options, backend, set, grants } = await fixture();
    await stage(plan, "pending");
    const editor = await openSandboxBackend(options);
    const { answers } = await run([
      read(plan),
      {
        ...edit(plan, "stale"),
        before: async () => {
          const file = editor.working().stat(plan);
          assert(file);
          await editor.save("default", plan, file.revision, "manual");
        },
      },
      read(plan),
      create("Other.md", "out of scope"),
      create("Notes/New.flow.html", "<html></html>"),
      create("Notes/.hidden.md", "hidden"),
      create("Notes/AGENTS.md", "new rules"),
      create("Notes/New.md", hidden),
      {
        ...edit(plan, "revoked"),
        before: () => {
          grants.current = { read: [""] };
        },
      },
      create("Notes/Blocked.md", "revoked"),
    ]);
    expect(answers[1]).toContain("conflict");
    expect(answers[2]).toContain("manual");
    expect(answers[3]).toContain("approval");
    expect(answers[6]).toContain("approval");
    expect(answers[8]).toContain("denied");
    expect(answers[9]).toContain("denied");
    expect(backend.review(set).operations.map((op) => op.actor)).toEqual(["agent", "user"]);
    expect(backend.working().readText(plan)).toBe("manual");
  });

  it("leaves a committed operation for review when the next streamed step fails", async () => {
    const { run, backend, set, connect } = await fixture();
    await expect(run([create(scriptPath, "INT. ROOM"), { name: "stream failure", input: {} }])).rejects.toThrow(
      "provider failure",
    );
    expect(connect).not.toHaveBeenCalled();
    expect(backend.review(set).operations).toHaveLength(1);
    expect(backend.working().readText(scriptPath)).toBe("INT. ROOM");
    expect(backend.kept().stat(scriptPath)).toBeUndefined();
  });

  it("honors cancellation even when the provider still emits a tool call", async () => {
    const { run, backend, set, controller } = await fixture();
    await expect(run([{ ...create(scriptPath, "cancelled"), before: () => controller.abort() }])).rejects.toThrow();
    expect(backend.review(set).operations).toHaveLength(0);
  });

  it("accepts only round-tripping passive Tables and preserves the existing schema and row ids", async () => {
    const name = "Notes/Tasks.table.html";
    const table: TableFile = {
      version: "1.0",
      columns: [{ id: "task", label: "Task", type: "text" }],
      rows: [{ id: "old", values: { task: "first" } }],
    };
    const { run, backend, set } = await fixture({ [name]: serializeTableFile(table) });
    const invalid = [
      '<html data-format="table"></html>',
      serializeTableFile({ ...table, version: "2.0" }),
      serializeTableFile({ ...table, columns: [...table.columns, ...table.columns] }),
      serializeTableFile({ ...table, links: ["Run.flow.html"] }),
      serializeTableFile({ ...table, columns: [{ ...table.columns[0], type: "media" }] }),
      serializeTableFile({ ...table, rows: [...table.rows, ...table.rows] }),
      serializeTableFile(table).replace("<body>", "<body><script></script>"),
    ];
    const changed = serializeTableFile({
      ...table,
      rows: [{ id: "old", values: { task: "revised" } }, { values: { task: "new" } }],
    });
    const { answers } = await run([
      ...invalid.map((content, index) => create(`Notes/Invalid${index}.table.html`, content)),
      read(name),
      edit(name, serializeTableFile({ ...table, name: "schema change" })),
      edit(name, changed),
      create("Notes/New.table.html", serializeTableFile({ ...table, rows: [] })),
    ]);
    for (const answer of answers.slice(0, invalid.length)) expect(answer).toContain("invalid");
    expect(answers.at(-3)).toContain("invalid");
    expect(backend.review(set).operations).toHaveLength(2);
    expect(parseTableFile(backend.working().readText(name))?.rows).toEqual([
      { id: "old", values: { task: "revised" } },
      { id: expect.stringMatching(/^r_[0-9a-f]{8}$/), values: { task: "new" } },
    ]);
  });
});
