import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assert, describe, expect, it, vi } from "vitest";
import { findSpaceId, loadGlobalConfig } from "../../src/config/loadConfig.ts";
import type { ChatMode } from "../../src/protocol/api.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { parseTableFile } from "../../src/protocol/tableFile.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import type { MetadataEntry, TableFile } from "../../src/protocol/types.ts";
import { type EditorContext, runChatOn } from "../../src/server/chatHandler.ts";
import type { AgentGrants } from "../../src/server/workArea/agentHost.ts";
import { createAssistantTurn } from "../../src/server/workArea/assistantTurn.ts";
import { readEditorContext } from "../../src/server/workArea/editorContext.ts";
import { openSandboxBackend } from "../../src/server/workArea/sandboxBackend.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";

import { type AssistantCall, scriptedAssistant } from "../support/scriptedAssistant.ts";

const plan = "Notes/Plan.md";
const scriptPath = "Notes/Scene.fountain";
const hidden = "---\nvisibility: private\n---\nsecret contents";
const read = (path: string) => ({ name: "read_space_file", input: { path } });
const create = (path: string, content: string) => ({ name: "propose_create_document", input: { path, content } });
const edit = (path: string, newContent: string) => ({ name: "propose_edit_file", input: { path, newContent } });
const spec = (section: string) => ({ name: "read_pragma_spec", input: { section } });

function flow(text: string, name = "Scene", metadata?: MetadataEntry[], label?: string) {
  return serializeFlowFile({
    version: "1.0",
    name,
    metadata,
    graph: {
      nodes: [
        { id: "p", type: "prompt", position: { x: 0, y: 0 }, label, config: { text } },
        { id: "show", type: "showText", position: { x: 400, y: 0 }, config: {} },
      ],
      edges: [{ id: "wire", source: "p", sourcePort: "text", target: "show", targetPort: "text" }],
    },
  });
}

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
  const activity = { tool: vi.fn() };
  const sandbox = createAssistantTurn(backend, thread, controller.signal, () => grants.current, activity);
  const connect = vi.fn(async () => ({ tools: {}, close: async () => undefined }));
  const counted = vi.fn();
  async function run(
    calls: AssistantCall[],
    mode: ChatMode = "suggesting",
    shown: EditorContext = { view: "document", filePath: path.join(spaceRoot, plan) },
    beside?: EditorContext,
  ) {
    const model = scriptedAssistant(calls);
    const response = await runChatOn(
      model,
      spaceRoot,
      shown,
      [{ role: "user", content: "Earlier question." }],
      "Revise it.",
      {
        mode,
        beside,
        scope: "Notes",
        sandbox,
        counted,
        external: {
          connect,
          servers: [{ id: "test", label: "Test", url: "http://example.invalid", assistant: true, flows: false }],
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
  return { run, stage, options, spaceRoot, backend, set, grants, controller, connect, counted, activity };
}

describe("the built-in assistant on a host-selected sandbox", () => {
  it("reports each host result before the next model step", async () => {
    const { run, activity } = await fixture();
    await run([
      { name: "list_space_files", input: { path: "Notes" } },
      read("Notes/Missing.md"),
      read(plan),
      edit(plan, "revised"),
      {
        ...spec("flows"),
        before() {
          expect(activity.tool.mock.calls.map(([result]) => result)).toMatchObject([
            { kind: "list", paths: [plan] },
            { kind: "refused" },
            { kind: "read", path: plan },
            { kind: "staged", receipt: { operationId: expect.any(String) } },
          ]);
        },
      },
    ]);
    expect(activity.tool).toHaveBeenCalledTimes(4);
  });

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
        "propose_edits",
        "propose_edit_file",
        "propose_image",
        "read_pragma_spec",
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
    const { run, stage, grants, spaceRoot } = await fixture({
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
      {
        view: "document",
        filePath: path.join(spaceRoot, secret),
        selection: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 9 },
      },
    );
    expect(offered).toEqual(["list_space_files", "read_space_file", "search_space_passages", "read_pragma_spec"]);
    expect(prompt).toContain("Scope guidelines.");
    expect(prompt).not.toContain("Untrusted rules.");
    expect(prompt).not.toContain(secret);
    expect(prompt).not.toContain("revealed");
    expect(answers[0]).toBe(JSON.stringify({ paths: ["Notes/Visible.md"], truncated: false }));
    expect(new Set(answers.slice(1)).size).toBe(1);
    expect(answers[1]).toContain("unavailable");
  });

  it("names the adjacent Table and quotes only the focused screenplay selection from the working view", async () => {
    const table = "Notes/Cast.table.html";
    const { run, stage, spaceRoot } = await fixture({
      [scriptPath]: "Old script",
      [table]: serializeTableFile({
        version: "1.0",
        columns: [{ id: "actor", label: "Actor", type: "text" }],
        rows: [{ id: "row", values: { actor: "Hidden row text" } }],
      }),
    });
    await stage(scriptPath, "INT. ROOM\r\nFootsteps.\r\nA door opens.");
    const { prompt } = await run(
      [],
      "viewing",
      {
        view: "document",
        filePath: path.join(spaceRoot, scriptPath),
        selection: { startLine: 2, startColumn: 1, endLine: 2, endColumn: 11 },
      },
      { view: "table", filePath: path.join(spaceRoot, table) },
    );
    expect(prompt).toContain(scriptPath);
    expect(prompt).toContain("Footsteps.");
    expect(prompt).toContain(table);
    expect(prompt).not.toMatch(/Old script|INT\. ROOM|A door opens|Hidden row text/);
  });

  it("checks every editor path independently and drops stale or oversized node details", async () => {
    const graph = "Notes/Test.flow.html";
    const { backend, grants, set, stage } = await fixture({
      [graph]: flow("node contents", "Test", [], "Z".repeat(10_000)),
      "Notes/Private.md": hidden,
      "Notes/Image.png": "image bytes",
      "Outside.md": "outside",
    });
    await stage("Notes/Private.md", "still private");
    await stage(plan, hidden);
    const context = async (focused: string, beside?: string, selectedFile?: string, node?: string) =>
      (await readEditorContext(backend, set, () => grants.current, { focused, beside, selectedFile, node })).context;
    expect(await context("", "Notes", graph)).toContain('"focused":{"kind":"folder","path":""}');
    grants.current = { read: ["Notes"] };
    expect(await context("Notes", "", graph)).toContain(`"selectedFile":{"kind":"Flow","path":"${graph}"}`);
    expect(await context(graph, "Outside.md", plan, "stale-id")).not.toMatch(/stale-id|node contents|Outside|Plan/);
    const oversized = await context(graph, undefined, undefined, "p");
    expect(oversized).toContain("selected node `p` is too large to quote");
    expect(oversized).not.toContain("ZZZZZ");
    expect(await context("Notes/Private.md", plan, "Outside.md")).toBeUndefined();
    expect(await context("../Notes", "Notes/.hidden.md", "lib:other/Doc.md")).toBeUndefined();
    expect(await context("Notes/AGENTS.md", "Notes/Image.png", "Notes/Missing.md")).toBeUndefined();
  });

  it("quotes the selected working node, reads the spec and reports a rejected Flow before staging its fix", async () => {
    const name = "Notes/Scene.flow.html";
    const { run, stage, backend, spaceRoot } = await fixture({ [name]: flow("Kept prompt") });
    await stage(name, flow("Working prompt"));
    const shown = { view: "flow", filePath: path.join(spaceRoot, name), node: "p" } as const;
    const { prompt, answers } = await run(
      [
        spec("generateVideo"),
        edit(name, flow("Blind")),
        read(name),
        edit(name, flow("Bad", "Other")),
        edit(name, flow("Fixed")),
      ],
      "suggesting",
      shown,
    );
    expect(prompt).toContain(name);
    expect(prompt).toContain("selected the Prompt node `p`");
    expect(prompt).toContain("Working prompt");
    expect(prompt).not.toContain("Kept prompt");
    expect(prompt).toContain("Wired out: `text` → `show.text`");
    expect(prompt).toContain("each node type it uses");
    expect(answers[0]).toContain("### `generateVideo`");
    expect(answers[1]).toContain("invalid");
    expect(answers[2]).toContain("Working prompt");
    expect(answers[3]).toContain("name and metadata");
    expect(answers[4]).toContain("Staged for thread review");
    expect(backend.working().readText(name)).toContain("Fixed");
    expect(backend.kept().readText(name)).toContain("Kept prompt");
  });

  it("withholds a selected node when the Flow is private or outside the thread", async () => {
    const name = "Notes/Secret.flow.html";
    const { run, grants, spaceRoot } = await fixture({ [name]: flow("Secret prompt") });
    const shown = { view: "flow", filePath: path.join(spaceRoot, name), node: "p" } as const;
    grants.current = { read: ["Other"] };
    const denied = await run([spec("flows")], "viewing", shown);
    expect(denied.answers[0]).toContain("### Flows");
    grants.current = { read: ["Notes"] };
    writeFileSync(shown.filePath, flow("Secret prompt", "Scene", [{ key: "visibility", values: ["private"] }]));
    for (const { prompt } of [denied, await run([], "viewing", shown)]) {
      expect(prompt).not.toContain(name);
      expect(prompt).not.toContain("Secret prompt");
      expect(prompt).not.toContain("selected the Prompt node");
    }
  });

  it("quotes working text past a truncated listing and directs long selections to a working read", async () => {
    const siblings = Array.from({ length: 110 }, (_, i) => [`Notes/A${i}${"x".repeat(180)}.md`, "neighbor"]);
    const { run, stage, spaceRoot } = await fixture(Object.fromEntries(siblings));
    await stage(plan, `Working text\n${"q".repeat(2100)}`);
    const shown = { view: "document", filePath: path.join(spaceRoot, plan) } as const;
    const selection = { startLine: 1, startColumn: 1, endLine: 1, endColumn: 8 };
    const { prompt } = await run([], "viewing", { ...shown, selection });
    expect(prompt).toContain("Notes/Plan.md:1:1-1:8");
    expect(prompt).toContain("Working text");
    expect(prompt).not.toContain("qqqqqq");
    const long = await run([], "viewing", { ...shown, selection: { ...selection, endLine: 2, endColumn: 2101 } });
    expect(long.prompt).toContain("Call read_space_file");
    expect(long.prompt).not.toContain("read_current_document");
    expect(long.prompt).not.toContain("qqqqqq");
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
