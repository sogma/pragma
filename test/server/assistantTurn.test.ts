import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assert, describe, expect, it, onTestFinished, vi } from "vitest";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { parseTableFile } from "../../src/protocol/tableFile.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import type { MetadataEntry, TableFile } from "../../src/protocol/types.ts";
import * as protocol from "../../src/server/protocolSpec.ts";
import { readEditorContext } from "../../src/server/workArea/editorContext.ts";
import { openSandboxBackend } from "../../src/server/workArea/sandboxBackend.ts";
import {
  assistantFixture,
  createFile as create,
  editFile as edit,
  readFile as read,
} from "../support/assistantFixture.ts";

const READING = [
  "list_space_files",
  "search_space_files",
  "search_space_passages",
  "read_space_file",
  "list_space_file_links",
  "read_generations",
  "read_pragma_spec",
];
const CHANGING = ["propose_create_document", "propose_edits", "propose_edit_file", "propose_image"];
const plan = "Notes/Plan.md";
const scriptPath = "Notes/Scene.fountain";
const hidden = "---\nvisibility: private\n---\nsecret contents";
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

describe("the built-in assistant on a host-selected sandbox", () => {
  it.each([
    { mode: "suggesting", edit: true },
    { mode: "editing", edit: true },
    { mode: "viewing", edit: true },
    { mode: "suggesting", edit: false },
  ] as const)("loads only permitted tools in $mode with edit access $edit", async ({ mode, edit }) => {
    const { run, grants } = await assistantFixture();
    if (!edit) grants.current = { read: [""] };
    const { model, answers, instructions } = await run(
      [read(plan), { name: "load_more_tools", input: {} }, spec("flows")],
      mode,
      undefined,
      undefined,
      { message: "Summarize this document." },
    );
    const writable = edit && mode !== "viewing";
    const allowed = writable ? [...READING, ...CHANGING] : READING;
    const hidden = ["read_generations", "read_pragma_spec", "propose_image"];
    const initial = [...allowed.filter((name) => !hidden.includes(name)), "load_more_tools"];
    const offered = model.doStreamCalls.map(({ tools }) => tools?.map((tool) => tool.name).toSorted());
    expect(offered).toEqual([initial, initial, allowed, allowed].map((names) => names.toSorted()));
    expect(instructions).not.toContain("read_pragma_spec");
    expect(instructions).not.toContain("For Tables use the exact format");
    const loaded = String(model.doStreamCalls[2].prompt[0].content);
    expect(loaded).toContain("read_pragma_spec");
    expect(loaded.includes("For Tables use the exact format")).toBe(writable);
    expect(answers[0]).toContain("kept");
    expect(answers[2]).toContain("### Flows");
  });

  it("keeps the built-in format guidance when no protocol docs are installed", async () => {
    const { run } = await assistantFixture();
    const unavailable = vi.spyOn(protocol, "loadProtocolSpec").mockResolvedValueOnce(undefined);
    onTestFinished(() => unavailable.mockRestore());
    const { instructions, offered, model } = await run(
      [{ name: "load_more_tools", input: {} }],
      "suggesting",
      undefined,
      undefined,
      { message: "Create a Table of scenes." },
    );
    expect(instructions).toContain("For Tables use the exact format");
    expect(offered).not.toContain("read_pragma_spec");
    expect(model.doStreamCalls[1].tools?.map((tool) => tool.name)).not.toContain("read_pragma_spec");
  });

  it("rechecks access to the generation log after loading more tools", async () => {
    const { run, grants } = await assistantFixture();
    const { answers } = await run(
      [
        { name: "load_more_tools", input: {} },
        {
          name: "read_generations",
          input: {},
          before: () => {
            grants.current = { read: ["Notes"] };
          },
        },
      ],
      "viewing",
      undefined,
      undefined,
      { message: "Summarize this document." },
    );
    expect(answers[1]).toContain("Request refused (denied)");
  });

  it("reports each read and each change before the next model step", async () => {
    const { run, activity } = await assistantFixture();
    await run([
      { name: "list_space_files", input: { folder: "Notes" } },
      read("Notes/Missing.md"),
      { ...read(plan), before: () => expect(activity.read).not.toHaveBeenCalled() },
      edit(plan, "revised"),
      {
        ...spec("flows"),
        before() {
          expect(activity.listed).toHaveBeenCalledTimes(1);
          expect(activity.read).toHaveBeenCalledTimes(1);
          expect(activity.tool.mock.calls).toMatchObject([
            [{ kind: "staged", receipt: { operationId: expect.any(String) } }],
          ]);
        },
      },
    ]);
    expect(activity.tool).toHaveBeenCalledTimes(1);
  });

  it.each(["suggesting", "editing"] as const)(
    "stages and rereads changes in %s without returning legacy cards",
    async (mode) => {
      const { run, stage, backend, set, close, counted, spaceRoot } = await assistantFixture();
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
      expect(offered?.toSorted()).toEqual([...READING, ...CHANGING].toSorted());
      expect(close).toHaveBeenCalledTimes(1);
      expect(prompt).toContain("Earlier question.");
      expect(prompt).toContain("Root guidelines.");
      expect(prompt).toContain("Scope guidelines.");
      expect(prompt).toContain(plan);
      expect(answers[0]).toContain("invalid");
      expect(answers[1]).toContain("pending");
      expect(answers[2]).toContain("Staged for thread review");
      expect(answers[3]).toContain("revised");
      expect(answers[5]).toContain("INT. ROOM");
      const usage = { input: 8, output: 8 };
      expect(response).toEqual({ reply: "Ready for review.", proposedImage: { prompt: "A bright room" }, usage });
      expect(counted).toHaveBeenCalledWith({ steps: 8, usage, finish: "stop" });
      const operations = backend.review(set).operations.slice(1);
      expect(operations).toMatchObject([
        { by: { kind: "assistant" }, changes: [{ path: plan }] },
        { by: { kind: "assistant" }, changes: [{ path: scriptPath }] },
      ]);
      const [first, second] = operations.map(({ by }) => by);
      assert(first.kind === "assistant" && second.kind === "assistant");
      expect(first.turn).toBeTruthy();
      expect(second.turn).toBe(first.turn);
      expect(first.call).not.toBe(second.call);
      expect(first.call).not.toBe("provider-3");
      expect(readFileSync(path.join(spaceRoot, plan), "utf8")).toBe("kept");
      expect(existsSync(path.join(spaceRoot, scriptPath))).toBe(false);
    },
  );

  it("keeps private files out of the prompt, listings and reads, and follows the kept rules, in Viewing", async () => {
    const secret = "Notes/Secret.md";
    const { run, stage, spaceRoot } = await assistantFixture({
      [secret]: hidden,
      "Other.md": "outside",
      "Notes/Visible.md": "public",
    });
    await stage(secret, "revealed");
    await stage(plan, hidden);
    await stage("Notes/AGENTS.md", "Untrusted rules.");
    const { prompt, answers, offered } = await run(
      [
        { name: "list_space_files", input: { folder: "Notes" } },
        read(secret),
        read(plan),
        read("Notes/Missing.md"),
        read("Notes/AGENTS.md"),
        read("Other.md"),
        { name: "search_space_files", input: { query: "revealed" } },
        { name: "search_space_files", input: { query: "Untrusted" } },
        { name: "search_space_passages", input: { query: "revealed secret untrusted" } },
      ],
      "viewing",
      {
        view: "document",
        filePath: path.join(spaceRoot, secret),
        selection: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 9 },
      },
    );
    expect(offered?.toSorted()).toEqual(READING.toSorted());
    expect(prompt).toContain("Scope guidelines.");
    expect(prompt).not.toContain("Untrusted rules.");
    expect(prompt).not.toContain(secret);
    expect(prompt).not.toContain("revealed");
    expect(answers[0]).toContain("Notes/Visible.md");
    expect(answers[0]).not.toMatch(/Secret|Plan/);
    // A private file answers as one that isn't there, whichever of its two
    // versions is the private one.
    const missing = answers[3];
    expect(missing).toContain("There's no file at Notes/Missing.md");
    expect(answers[1]).toBe(missing?.replace("Notes/Missing.md", secret));
    expect(answers[2]).toBe(missing?.replace("Notes/Missing.md", plan));
    // The thread's own waiting rules, which it may go on changing.
    expect(answers[4]).toMatch(/^Untrusted rules\.\n\n\[This is the text you proposed, which the user hasn't kept\./);
    expect(answers[5]).toContain("outside");
    for (const found of answers.slice(6)) expect(found).not.toMatch(/Secret\.md|Plan\.md|Untrusted rules|contents/);
  });

  it("names the adjacent Table and quotes only the focused screenplay selection from the working view", async () => {
    const table = "Notes/Cast.table.html";
    const { run, stage, spaceRoot } = await assistantFixture({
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
    const { backend, grants, set, screen, stage } = await assistantFixture({
      [graph]: flow("node contents", "Test", [], "Z".repeat(10_000)),
      "Notes/Private.md": hidden,
      "Notes/Image.png": "image bytes",
      "Outside.md": "outside",
    });
    await stage("Notes/Private.md", "still private");
    await stage(plan, hidden);
    const context = async (focused: string, beside?: string, selectedFile?: string, node?: string) =>
      (await readEditorContext(backend, set, () => grants.current, screen({ focused, beside, selectedFile, node })))
        .context;
    expect(await context("", "Notes", graph)).toContain(
      '"focused":{"kind":"folder","path":"","entries":["Notes/","AGENTS.md","Outside.md"]}',
    );
    grants.current = { read: ["Notes"] };
    expect(await context("Notes", "", graph)).toContain(`"selectedFile":{"kind":"Flow","path":"${graph}"}`);
    const outside = await context(graph, "Outside.md", plan, "stale-id");
    expect(outside).toContain('"beside":{"kind":"document","path":"Outside.md","note":"It\'s outside');
    expect(outside).not.toMatch(/stale-id|node contents|Plan/);
    const oversized = await context(graph, undefined, undefined, "p");
    expect(oversized).toContain("selected node `p` is too large to quote");
    expect(oversized).not.toContain("ZZZZZ");
    expect(await context("Notes/Private.md", plan)).toBeUndefined();
    expect(await context("../Notes", "Notes/.hidden.md", "lib:other/Doc.md")).toBeUndefined();
    const named = await context("Notes/AGENTS.md", "Notes/Image.png", "Notes/Missing.md");
    expect(named).toContain('"focused":{"kind":"document","path":"Notes/AGENTS.md"');
    expect(named).toContain('"beside":{"kind":"image","path":"Notes/Image.png"');
    expect(named).not.toContain("Missing");
  });

  it("quotes the selected working node, reads the spec and reports a rejected Flow before staging its fix", async () => {
    const name = "Notes/Scene.flow.html";
    const { run, stage, backend, spaceRoot } = await assistantFixture({ [name]: flow("Kept prompt") });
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

  it("quotes a selected node outside the thread's folders, but never a private Flow's", async () => {
    const name = "Notes/Secret.flow.html";
    const { run, grants, spaceRoot } = await assistantFixture({ [name]: flow("Secret prompt") });
    const shown = { view: "flow", filePath: path.join(spaceRoot, name), node: "p" } as const;
    grants.current = { read: ["Other"] };
    const outside = await run([spec("flows")], "viewing", shown);
    expect(outside.answers[0]).toContain("### Flows");
    expect(outside.prompt).toContain("selected the Prompt node");
    expect(outside.prompt).toContain("Secret prompt");
    writeFileSync(shown.filePath, flow("Secret prompt", "Scene", [{ key: "visibility", values: ["private"] }]));
    for (const read of ["Other", "Notes"]) {
      grants.current = { read: [read] };
      const { prompt } = await run([], "viewing", shown);
      expect(prompt).not.toContain(name);
      expect(prompt).not.toContain("Secret prompt");
      expect(prompt).not.toContain("selected the Prompt node");
    }
  });

  it("quotes working text past a truncated listing and directs long selections to a working read", async () => {
    const siblings = Array.from({ length: 110 }, (_, i) => [`Notes/A${i}${"x".repeat(180)}.md`, "neighbor"]);
    const { run, stage, spaceRoot } = await assistantFixture(Object.fromEntries(siblings));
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
    const { run, stage } = await assistantFixture({
      "Notes/Private.md": hidden,
      "Notes/Other.md": "Breeze",
      "Outside.md": "Breeze",
    });
    await stage(plan, "## Evening\nA cool breeze.");
    await stage("Notes/Private.md", "Breeze");
    await stage("Notes/Other.md", hidden);
    const { answers } = await run(
      ["", "Notes"].map((folder) => ({
        name: "search_space_passages",
        input: { query: "breeze secret kept", ...(folder && { folder }) },
      })),
      "viewing",
    );
    for (const found of answers) {
      expect(found).toContain(plan);
      expect(found).toContain("Evening");
      expect(found).toContain("A cool breeze.");
      expect(found).not.toMatch(/Private\.md|Other\.md|secret contents/);
    }
    expect(answers[0]).toContain("Outside.md");
    expect(answers[1]).not.toContain("Outside.md");
  });

  it("rechecks revisions and current authority against a second writer", async () => {
    const { run, stage, options, backend, set, grants } = await assistantFixture();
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
    expect(answers[3]).toContain('Staged for thread review: ["Other.md"]');
    expect(answers[6]).toMatch(/conflict/);
    expect(answers[8]).toContain("denied");
    expect(answers[9]).toContain("denied");
    expect(backend.review(set).operations.map((op) => op.by.kind)).toEqual(["assistant", "user", "assistant"]);
    expect(backend.working().readText(plan)).toBe("manual");
  });

  it("leaves a committed operation for review when the next streamed step fails", async () => {
    const { run, backend, set, close } = await assistantFixture();
    await expect(run([create(scriptPath, "INT. ROOM"), { name: "stream failure", input: {} }])).rejects.toThrow(
      "provider failure",
    );
    expect(close).toHaveBeenCalledTimes(1);
    expect(backend.review(set).operations).toHaveLength(1);
    expect(backend.working().readText(scriptPath)).toBe("INT. ROOM");
    expect(backend.kept().stat(scriptPath)).toBeUndefined();
  });

  it("honors cancellation even when the provider still emits a tool call", async () => {
    const { run, backend, set, controller } = await assistantFixture();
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
    const { run, backend, set } = await assistantFixture({ [name]: serializeTableFile(table) });
    const refused: [content: string, why: string][] = [
      ['<html data-format="table"></html>', "where Pragma writes `<!DOCTYPE html>`"],
      [serializeTableFile({ ...table, version: "2.0" }), 'its format version is "2.0"'],
      [serializeTableFile({ ...table, columns: [...table.columns, ...table.columns] }), "a `data-field` of its own"],
      [serializeTableFile({ ...table, links: ["Run.flow.html"] }), 'links: there\'s nothing at "Run.flow.html"'],
      [
        serializeTableFile({ ...table, columns: [{ ...table.columns[0], type: "media" }] }),
        'Row 1, column "task": there\'s nothing at "first"',
      ],
      [serializeTableFile({ ...table, card: [{ field: "gone" }] }), "names a column it doesn't have"],
      [serializeTableFile({ ...table, rows: [...table.rows, ...table.rows] }), 'blank or used twice: "old"'],
      [serializeTableFile(table).replace("<body>", "<body><script></script>"), "Line 7 is `<body><script></script>`"],
      [
        serializeTableFile(table).replace("first", "salt & rope"),
        '<td>salt & rope</td></tr>` where Pragma writes `      <tr data-id="old"><td>salt &amp; rope</td></tr>`.',
      ],
      [`${serializeTableFile(table)}<!-- more -->`, "is `<!-- more -->` where Pragma writes nothing."],
    ];
    const changed = serializeTableFile({
      ...table,
      rows: [{ id: "old", values: { task: "revised" } }, { values: { task: "new" } }],
    });
    const { answers } = await run([
      ...refused.map(([content], index) => create(`Notes/Invalid${index}.table.html`, content)),
      read(name),
      edit(name, serializeTableFile({ ...table, name: "schema change" })),
      edit(name, changed),
      create("Notes/New.table.html", serializeTableFile({ ...table, rows: [] })),
    ]);
    for (const [index, [, why]] of refused.entries()) expect(answers[index]).toContain(why);
    expect(answers.at(-3)).toContain("Leave the Table's title, metadata and format version as they are.");
    expect(backend.review(set).operations).toHaveLength(2);
    expect(parseTableFile(backend.working().readText(name))?.rows).toEqual([
      { id: "old", values: { task: "revised" } },
      { id: expect.stringMatching(/^r_[0-9a-f]{8}$/), values: { task: "new" } },
    ]);
  });

  // Pragma writes dates and descriptions into a Table's metadata itself, so
  // nearly every Table carries some.
  it("changes the rows of a Table with metadata, never the metadata", async () => {
    const name = "Notes/Tasks.table.html";
    const metadata: MetadataEntry[] = [
      { key: "description", values: ["What's left."] },
      { key: "created", values: ["2026-08-19"] },
    ];
    const table: TableFile = {
      version: "1.0",
      name: "Tasks",
      metadata,
      columns: [{ id: "task", label: "Task", type: "text" }],
      rows: [{ id: "old", values: { task: "first" } }],
    };
    const { run, backend } = await assistantFixture({ [name]: serializeTableFile(table) });
    const change = (find: string, replace: string) => ({
      name: "propose_edits",
      input: { path: name, changes: [{ find, replace }] },
    });
    const { answers } = await run([
      read(name),
      change("2026-08-19", "2026-08-20"),
      change("<td>first</td></tr>\n", "<td>last</td></tr>\n      <tr><td>new</td></tr>\n"),
    ]);
    expect(answers[1]).toContain("Leave the Table's title, metadata and format version as they are.");
    expect(answers[2]).toContain("Staged for thread review");
    expect(parseTableFile(backend.working().readText(name))).toMatchObject({
      name: "Tasks",
      metadata,
      rows: [{ id: "old", values: { task: "last" } }, { values: { task: "new" } }],
    });
  });

  // None of the files the cells name is there, so a cell left alone may stay
  // and none may be set.
  const shots = (rows: TableFile["rows"]) =>
    serializeTableFile({
      version: "1.0",
      columns: [
        { id: "still", label: "Still", type: "media", mediaFolder: "Stills" },
        { id: "scene", label: "Scene", type: "path" },
        { id: "line", label: "Line", type: "text" },
        { id: "state", label: "State", type: "text" },
      ],
      rows,
    });
  const shot = (still: string, line: string, state = "todo", scene = "") => ({ still, scene, line, state });

  it("changes, moves, adds and drops the rows of a Table with paths, setting none to what it can't use", async () => {
    const name = "Notes/Shots.table.html";
    const first = { id: "one", values: shot("Stills/a.png", "Open", "todo", "Scene.md") };
    const second = { id: "two", values: shot("lib:stock/b.png", "Close") };
    const third = { id: "three", values: shot("", "Cut") };
    const { run, backend } = await assistantFixture({ [name]: shots([first, second, third]) });
    const refused: [rows: TableFile["rows"], where: string][] = [
      [[{ ...first, values: { ...first.values, still: "Stills/z.png" } }, second, third], 'Row 1, column "still"'],
      [[first, second, { ...third, values: shot("Stills/a.png", "Cut") }], 'Row 3, column "still"'],
      [[first, second, third, { values: shot("Stills/a.png", "New") }], 'Row 4, column "still"'],
      [[first, { values: second.values }, third], 'Row 2, column "still"'],
    ];
    const edited = { ...second, values: { ...second.values, line: "Close on the door" } };
    const { answers } = await run([
      read(name),
      ...refused.map(([rows]) => edit(name, shots(rows))),
      edit(name, shots([edited, first, { values: shot("", "New") }])),
    ]);
    for (const [index, [, where]] of refused.entries()) expect(answers[index + 1]).toContain(where);
    expect(parseTableFile(backend.working().readText(name))?.rows).toEqual([
      edited,
      first,
      { id: expect.stringMatching(/^r_[0-9a-f]{8}$/), values: shot("", "New") },
    ]);
  });

  describe("a Table whose rows have no id", () => {
    const name = "Notes/Shots.table.html";
    const open = { values: shot("Stills/a.png", "Open") };
    const close = { values: shot("Stills/b.png", "Close") };
    const cut = { values: shot("", "Cut") };
    const revised = { values: { ...close.values, line: "Close on the door", state: "done" } };
    const added = { values: shot("", "New") };

    // docs/protocol.md: a host never adds an id to a row already there.
    it.each([
      ["changed where they are", [open, revised, { values: shot("", "Cut to black") }]],
      ["changed below an added one", [open, added, revised, cut]],
      ["moved, one changed, above and below an added one", [revised, added, cut, open]],
      ["with a path cleared", [open, { values: { ...close.values, still: "" } }, cut]],
    ])("keeps its rows without one: %s", async (_, rows) => {
      const { run, backend } = await assistantFixture({ [name]: shots([open, close, cut]) });
      await run([read(name), edit(name, shots(rows))]);
      expect(parseTableFile(backend.working().readText(name))?.rows).toEqual(
        rows.map((row) => (row === added ? { id: expect.stringMatching(/^r_[0-9a-f]{8}$/), ...row } : row)),
      );
    });

    it("refuses one a path to nothing", async () => {
      const { run, backend, set } = await assistantFixture({ [name]: shots([open, close, cut]) });
      const lost = { values: { ...close.values, still: "Stills/z.png" } };
      const { answers } = await run([read(name), edit(name, shots([open, lost, cut]))]);
      expect(answers[1]).toContain('Row 2, column "still"');
      expect(backend.review(set).operations).toHaveLength(0);
    });
  });

  it("tells the model to hand back a Table that holds markup of its own, and changes one that links Flows", async () => {
    const names = ["Notes/Mine.table.html", "Notes/Tasks.table.html"];
    const table: TableFile = {
      version: "1.0",
      columns: [{ id: "task", label: "Task", type: "text" }],
      rows: [{ id: "old", values: { task: "first" } }],
    };
    const mine = serializeTableFile(table).replace("<body>", "<body><!-- mine -->");
    const linked = serializeTableFile({ ...table, links: ["A.flow.html"] });
    const { run, backend } = await assistantFixture({ [names[0]]: mine, [names[1]]: linked });
    const { answers } = await run(
      [mine, linked].flatMap((text, at) => [read(names[at]), edit(names[at], text.replace("first", "last"))]),
    );
    expect(answers[1]).toContain("This Table can't be changed from here:");
    expect(answers[1]).toContain("written the way Pragma");
    expect(answers[1]).toContain("Tell the user");
    expect(backend.working().readText(names[0])).toBe(mine);
    expect(backend.working().readText(names[1])).toBe(linked.replace("first", "last"));
  });
});
