import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { assert, describe, expect, it, vi } from "vitest";
import { bundled } from "../../src/config/bundled.ts";
import { contentHashFor, parseAppletFile } from "../../src/protocol/appletFile.ts";
import { buttonGlyphType, flowActions } from "../../src/protocol/flowActions.ts";
import { actionGraph, analyzeFlow, prepareRun, upstreamGraph } from "../../src/protocol/flowCompile.ts";
import { type NodeExecutionContext, rootPathOf, rowsTableOf } from "../../src/protocol/flowExecutors.ts";
import { parseFlowFile } from "../../src/protocol/flowFile.ts";
import { computeFlowCapabilities } from "../../src/protocol/flowNodes.ts";
import { type RunHooks, type RunResult, runPrepared } from "../../src/protocol/flowRuntime.ts";
import { parseTableFile } from "../../src/protocol/tableFile.ts";
import type { FlowGraph, FlowNodeInstance, TableFile, TableRow } from "../../src/protocol/types.ts";

const translationProject = pathToFileURL(path.join(bundled.space, "projects/translation/"));

async function templateTable(name: string): Promise<TableFile> {
  const table = parseTableFile(await readFile(new URL(name, translationProject), "utf8"));
  assert.isDefined(table);
  return table;
}

async function templateFlow(name: string) {
  const flow = parseFlowFile(await readFile(new URL(`tools/${name}`, translationProject), "utf8"));
  assert.isDefined(flow);
  return flow;
}

// The access port's reads, answered by the path each asks for, so a read of
// anything else fails the run.
function answerReads(run: NodeExecutionContext, files: Record<string, string | TableFile>) {
  vi.mocked(run.access.read).mockImplementation(async (_kind, _flowPath, target) => {
    const file = files[target];
    if (file === undefined) throw new Error(`Read ${target}`);
    return typeof file === "string"
      ? { kind: "text", content: file }
      : { kind: "table", columns: file.columns, rows: file.rows };
  });
}

// Lines the template's Flows write for the glossary and translation memory.
const GUEST_LINE = "guest | huésped | invitado | An invitado is someone invited to a party.\n";
const SLOGAN_ENTRY =
  "\nEnglish: Take your time. Winter does.\nTranslation: Tómese su tiempo. El invierno no tiene prisa.\n";

function node(id: string, type: string, x: number, y: number, buttonLabel?: string): FlowNodeInstance {
  return { id, type, position: { x, y }, config: {}, ...(buttonLabel ? { buttonLabel } : {}) };
}

function edge(source: string, target: string, sourcePort = "text", targetPort = "text") {
  return { id: `${source}-${target}`, source, sourcePort, target, targetPort };
}

// Two buttons, each with its own Generate, sharing a style guide read beside
// the document through a plain Current Document.
const graph: FlowGraph = {
  nodes: [
    node("tighten", "button", 0, 0, "Tighten"),
    node("expand", "button", 0, 200, "Expand"),
    node("doc", "currentDocument", 0, 100),
    node("guide", "loadNote", 150, 100),
    node("ask-a", "templateVariables", 300, 0),
    node("ask-b", "templateVariables", 300, 200),
    node("gen-a", "generateText", 450, 0),
    node("gen-b", "generateText", 450, 200),
    node("put-a", "replaceSelection", 600, 0),
    node("put-b", "replaceSelection", 600, 200),
    node("stray", "showText", 900, 400),
  ],
  edges: [
    edge("doc", "guide", "path", "path"),
    edge("tighten", "ask-a", "selection", "var_2"),
    edge("guide", "ask-a", "body", "var_1"),
    edge("expand", "ask-b", "selection", "var_2"),
    edge("guide", "ask-b", "body", "var_1"),
    edge("ask-a", "gen-a", "text", "prompt"),
    edge("ask-b", "gen-b", "text", "prompt"),
    edge("gen-a", "put-a"),
    edge("gen-b", "put-b"),
    edge("doc", "stray", "title", "text"),
  ],
};

const ids = (part: FlowGraph) => part.nodes.map((n) => n.id).sort();

describe("flowActions", () => {
  it("makes each Button a button, top to bottom on the graph", () => {
    expect(flowActions(graph)).toEqual([
      { nodeId: "tighten", label: "Tighten", nodeType: "replaceSelection" },
      { nodeId: "expand", label: "Expand", nodeType: "replaceSelection" },
    ]);
  });

  it("carries the chosen icon alongside the automatic glyph for that Button", () => {
    const decorated = {
      ...graph,
      nodes: graph.nodes.map((each) => (each.id === "tighten" ? { ...each, buttonIcon: "scissors" } : each)),
    };
    expect(buttonGlyphType(decorated, "tighten")).toBe("replaceSelection");
    expect(flowActions(decorated)).toStrictEqual([
      { nodeId: "tighten", label: "Tighten", nodeType: "replaceSelection", buttonIcon: "scissors" },
      { nodeId: "expand", label: "Expand", nodeType: "replaceSelection" },
    ]);
  });

  it("gives no button for a Button a run leaves out, and none for an ending", () => {
    const disabled: FlowGraph = {
      ...graph,
      nodes: graph.nodes.map((each) => (each.id === "tighten" ? { ...each, mode: "disabled" as const } : each)),
    };
    expect(flowActions(disabled).map((action) => action.nodeId)).toEqual(["expand"]);
    const endings: FlowGraph = {
      nodes: [node("r", "replaceSelection", 0, 0), node("s", "showResult", 0, 50)],
      edges: [],
    };
    expect(flowActions(endings)).toEqual([]);
  });

  it("carries a Button's color and description, and none for one without", () => {
    const decorated: FlowGraph = {
      nodes: [
        { ...node("red", "button", 0, 0, "Red"), color: "#f0353b", description: "Cuts what the line doesn't need." },
        node("plain", "button", 0, 50),
      ],
      edges: [],
    };
    expect(flowActions(decorated)).toStrictEqual([
      {
        nodeId: "red",
        label: "Red",
        description: "Cuts what the line doesn't need.",
        nodeType: "button",
        color: "#f0353b",
      },
      { nodeId: "plain", label: "Button", nodeType: "button" },
    ]);
  });

  it("numbers repeated button labels independently of node names, including the default", () => {
    const named: FlowGraph = {
      nodes: [
        { ...node("a", "button", 0, 0), label: "Read selection" },
        { ...node("b", "button", 0, 50, "  "), label: "Read file" },
        node("c", "button", 0, 99),
        { ...node("d", "button", 0, 130, " Translate "), label: "French" },
        { ...node("e", "button", 0, 160, "Translate"), label: "Spanish" },
      ],
      edges: [],
    };
    expect(flowActions(named).map((action) => action.label)).toEqual([
      "Button",
      "Button (2)",
      "Button (3)",
      "Translate",
      "Translate (2)",
    ]);
  });

  // The glyph says what the click does: a proposal over the selection, work
  // elsewhere (a write, even with a receipt after it), a file opened beside
  // the document, then an answer.
  it("wears the glyph of what its click does", () => {
    const glyph = (...after: [string, string][]): string => {
      const nodes = [
        node("go", "button", 0, 0),
        ...after.map(([id, type], index) => node(id, type, 300 * (index + 1), 0)),
      ];
      const edges = after.map(([id], index) =>
        edge(index === 0 ? "go" : after[index - 1][0], id, index === 0 ? "selection" : "text"),
      );
      return flowActions({ nodes, edges })[0].nodeType;
    };
    expect(glyph(["put", "replaceSelection"])).toBe("replaceSelection");
    expect(glyph(["save", "writeNote"], ["say", "showResult"])).toBe("button");
    expect(glyph(["open", "openToSide"])).toBe("openToSide");
    expect(glyph(["say", "showResult"])).toBe("showResult");
    expect(glyph(["show", "showText"])).toBe("button");
  });
});

describe("actionGraph", () => {
  it("keeps the Button, what its wires reach and what those need, and nothing on another button's branch", () => {
    expect(ids(actionGraph(graph, "tighten"))).toEqual(["ask-a", "doc", "gen-a", "guide", "put-a", "tighten"]);
    expect(actionGraph(graph, "tighten").edges.map((e) => e.id)).not.toContain("expand-ask-b");
  });

  it("keeps every ending a click reaches", () => {
    const fanned: FlowGraph = {
      nodes: [
        node("go", "button", 0, 0),
        node("save", "writeNote", 300, 0),
        node("open", "openToSide", 600, 0),
        node("say", "showResult", 600, 100),
      ],
      edges: [edge("go", "save", "raw"), edge("save", "open", "path", "path"), edge("save", "say", "path")],
    };
    expect(ids(actionGraph(fanned, "go"))).toEqual(["go", "open", "save", "say"]);
  });
});

describe("upstreamGraph", () => {
  it("keeps a node and what it depends on, and nothing after it", () => {
    expect(ids(upstreamGraph(graph, "gen-a"))).toEqual(["ask-a", "doc", "gen-a", "guide", "tighten"]);
  });

  // A given node's outputs are handed to the run, so what fed it never runs.
  it("keeps a given node but nothing before it", () => {
    expect(ids(upstreamGraph(graph, "gen-a", new Set(["guide"])))).toEqual(["ask-a", "gen-a", "guide", "tighten"]);
  });
});

// A click as a toolkit button runs one: the document analyzed, the click
// prepared, then run.
function click(
  graph: FlowGraph,
  buttonId: string,
  context: NodeExecutionContext,
  hooks?: RunHooks,
): Promise<RunResult> {
  const prepared = prepareRun(analyzeFlow(graph), {
    flowPath: context.flowPath,
    target: { kind: "button", buttonId },
    rowsTable: rowsTableOf(context.document),
  });
  assert.isDefined(prepared);
  return runPrepared(prepared, context, hooks);
}

describe("a Button's click", () => {
  const context = (hasSelection: boolean): NodeExecutionContext => ({
    flowPath: "toolkit.flow.html",
    access: {
      read: vi.fn(),
      write: vi.fn(),
      addRow: vi.fn(),
      updateRow: vi.fn(),
      addToNote: vi.fn(),
      generate: vi.fn(),
      generateOptions: vi.fn(),
      generateObjects: vi.fn(),
      writeTable: vi.fn(),
      saveImage: vi.fn(),
      generateImage: vi.fn(),
      classRows: vi.fn(),
      matchDocuments: vi.fn(),
      generateVideo: vi.fn(),
    },
    decodeImageDimensions: async () => ({ width: 1, height: 1 }),
    pickedImages: new Map(),
    ensureCapability: vi.fn(async () => true),
    beginLlmActivity: vi.fn(),
    endLlmActivity: vi.fn(),
    scopes: async () => new Set<string>(),
    clock: { year: 2026, month: 11, day: 10, hour: 9, minute: 0, second: 0, offset: 0 },
    document: {
      path: "brochure.md",
      hasSelection,
      read: () => ({ content: "Spring at the lake.\n", selection: hasSelection ? "Spring" : "" }),
      replaceSelection: vi.fn(),
      showResult: vi.fn(),
    },
  });
  // A prompt beside the Button's chain, which nothing about the click feeds.
  const prompted: FlowGraph = {
    nodes: [
      { ...node("go", "button", 0, 0), config: { requireSelection: "true" } },
      { ...node("say", "prompt", 0, 100), config: { text: "Translate:" } },
      { ...node("join", "joinText", 300, 0), config: { separator: "" } },
      node("show", "showResult", 600, 0),
    ],
    edges: [edge("say", "join", "text", "text_1"), edge("go", "join", "selection", "text_2"), edge("join", "show")],
  };

  it("tells its hooks of each node it starts, the Button first", async () => {
    const started: string[] = [];
    await click(prompted, "go", context(true), { onNodeStart: (id) => started.push(id) });
    expect(started).toEqual(["go", "say", "join", "show"]);
  });

  it("starts nothing else when the Button fails, and reports only the Button", async () => {
    const run = context(false);
    const result = await click(prompted, "go", run);
    expect([...result.errors.keys()]).toEqual(["go"]);
    expect(result.errors.get("go")).toBe("Select some text first");
    expect(result.outputs.has("say")).toBe(false);
    expect(run.ensureCapability).not.toHaveBeenCalled();
  });

  it.each(["projects/translation", "clients/Another client"])(
    "adds the template's client query beside the document in %s",
    async (folder) => {
      const flowPath = "projects/translation/tools/review.flow.html";
      const file = path.join(bundled.space, flowPath);
      const flow = parseFlowFile(await readFile(file, "utf8"));
      expect(flow).toBeDefined();
      if (!flow) return;
      const button = flowActions(flow.graph).find((action) => action.label === "Query client");
      expect(button).toBeDefined();
      if (!button) return;

      const run = context(true);
      run.flowPath = flowPath;
      const question = "Which months does spring cover here?";
      const tablePath = `${folder}/queries.table.html`;
      const addRow = vi.fn(async () => ({ path: tablePath }));
      const generate = vi.fn(async () => ({ reply: question, model: "test-model" }));
      run.access = { ...run.access, addRow, generate };
      run.document = {
        path: `${folder}/brochure.md`,
        hasSelection: true,
        read: () => ({ content: "Spring at the lake.\n", selection: "Spring" }),
        replaceSelection: vi.fn(),
        showResult: vi.fn(),
      };

      const result = await click(flow.graph, button.nodeId, run);

      expect([...result.errors]).toEqual([]);
      expect(addRow).toHaveBeenCalledExactlyOnceWith("flow", flowPath, `space:${tablePath}`, {
        passage: "Spring",
        question,
        document: `/${folder}/brochure.md`,
      });
      expect(run.ensureCapability).toHaveBeenCalledWith({
        type: "writeDocument",
        path: `space:${tablePath}`,
        wired: true,
      });
      expect(generate).toHaveBeenCalledTimes(1);
      expect(run.access.read).not.toHaveBeenCalled();
      expect(run.document.showResult).toHaveBeenCalledWith([`Added the query to /${tablePath}`]);
    },
  );

  // Run in the example's folder and in a client's copy of it, as the README
  // copies it: the guide, glossary and memory are always the ones beside the
  // document.
  it.each(["projects/translation", "clients/Another client"])(
    "translates with the template's guide, glossary and memory beside the document in %s",
    async (folder) => {
      const flow = await templateFlow("translate.flow.html");
      const button = flowActions(flow.graph).find((action) => action.label === "Translate");
      assert.isDefined(button);
      const run = context(true);
      run.flowPath = "projects/translation/tools/translate.flow.html";
      const brochure = `${folder}/brochure.md`;
      run.document = { ...run.document, path: brochure } as NodeExecutionContext["document"];
      const guide = "Use usted.";
      answerReads(run, {
        [`space:${folder}/style-guide.md`]: guide,
        [`space:${folder}/glossary.table.html`]: await templateTable("glossary.table.html"),
        [`space:${folder}/memory.table.html`]: await templateTable("memory.table.html"),
      });
      vi.mocked(run.access.generate).mockResolvedValueOnce({ reply: "Primavera", model: "test-model" });

      const result = await click(flow.graph, button.nodeId, run);

      expect([...result.errors]).toEqual([]);
      const [[, , request]] = vi.mocked(run.access.generate).mock.calls;
      for (const text of [guide, GUEST_LINE, SLOGAN_ENTRY, "Passage:\nSpring"])
        expect(request.instruction).toContain(text);
      expect(run.document?.replaceSelection).toHaveBeenCalledWith(["Primavera"]);
    },
  );

  // A new client's memory starts with no rows.
  it("translates with the template's memory empty", async () => {
    const flow = await templateFlow("translate.flow.html");
    const button = flowActions(flow.graph).find((action) => action.label === "Translate");
    assert.isDefined(button);
    const run = context(true);
    run.flowPath = "projects/translation/tools/translate.flow.html";
    run.document = { ...run.document, path: "clients/New/brochure.md" } as NodeExecutionContext["document"];
    answerReads(run, {
      "space:clients/New/style-guide.md": "Use usted.",
      "space:clients/New/glossary.table.html": await templateTable("glossary.table.html"),
      "space:clients/New/memory.table.html": { ...(await templateTable("memory.table.html")), rows: [] },
    });
    vi.mocked(run.access.generate).mockResolvedValueOnce({ reply: "Primavera", model: "test-model" });

    const result = await click(flow.graph, button.nodeId, run);

    expect([...result.errors]).toEqual([]);
    const [[, , request]] = vi.mocked(run.access.generate).mock.calls;
    expect(request.instruction).toContain(GUEST_LINE);
    expect(request.instruction).toContain("Translation memory:\n\nPassage:\nSpring");
    expect(run.document?.replaceSelection).toHaveBeenCalledWith(["Primavera"]);
  });

  it("checks terms against the template's glossary beside the document", async () => {
    const flow = await templateFlow("review.flow.html");
    const button = flowActions(flow.graph).find((action) => action.label === "Check terms");
    assert.isDefined(button);
    const run = context(true);
    run.flowPath = "projects/translation/tools/review.flow.html";
    run.document = { ...run.document, path: "clients/Lodge/brochure.md" } as NodeExecutionContext["document"];
    answerReads(run, {
      "space:clients/Lodge/style-guide.md": "Use usted.",
      "space:clients/Lodge/glossary.table.html": await templateTable("glossary.table.html"),
    });
    vi.mocked(run.access.generate).mockResolvedValueOnce({
      reply: "Follows the glossary and style guide.",
      model: "m",
    });

    const result = await click(flow.graph, button.nodeId, run);

    expect([...result.errors]).toEqual([]);
    const [[, , request]] = vi.mocked(run.access.generate).mock.calls;
    expect(request.instruction).toContain(GUEST_LINE);
    expect(request.instruction).not.toContain("Translation memory");
  });

  it.each([{ places: [2] }, { places: [0, 1, 2, 3, 4] }])(
    "finds matches for the ticked passages at $places, keeping even those with no match in order",
    async ({ places }) => {
      const table = await templateTable("passages.table.html");
      table.rows.push({ values: { source: "Bicycle rentals are available at reception." } });
      const toolkit = table.links?.find((link) => link.endsWith("find-matches.flow.html"));
      assert.isDefined(toolkit);
      const file = new URL(toolkit, translationProject);
      const flow = parseFlowFile(await readFile(file, "utf8"));
      assert.isDefined(flow);
      const button = flowActions(flow.graph).find((action) => action.label === "Find matches");
      assert.isDefined(button);
      const appletPath = "format-matches.applet.html";
      const { html, manifest } = parseAppletFile(await readFile(new URL(appletPath, file), "utf8"));
      expect(flow.graph.nodes.find((node) => node.type === "applet")?.config).toMatchObject({
        appletPath,
        appletHash: contentHashFor(html),
        ports: manifest.ports,
      });

      const run = context(false);
      const memory = await templateTable("memory.table.html");
      const shown: string[] = [];
      run.flowPath = `clients/Lodge/${toolkit}`;
      run.document = {
        path: "clients/Lodge/passages.table.html",
        hasSelection: false,
        read: () => ({ content: "", selection: "" }),
        rows: { columns: table.columns, rows: places.map((place) => table.rows[place]), places },
        replaceSelection: vi.fn(),
        showResult: (lines) => shown.push(...lines),
      };
      answerReads(run, { "../memory.table.html": memory });
      // The Applet runs in a browser frame. Echo its inputs so the result
      // shows which matches reached it for each passage, including empty lists.
      run.computeApplet = async ({ inputs }) => ({ report: JSON.stringify(inputs) });
      const result = await click(flow.graph, button.nodeId, run);

      expect([...result.errors]).toEqual([]);
      expect(vi.mocked(run.ensureCapability).mock.calls).toEqual([
        [{ type: "readCurrentDocument" }],
        [{ type: "readFile", path: "../memory.table.html" }],
      ]);
      expect(run.access.read).toHaveBeenCalledExactlyOnceWith("flow", run.flowPath, "../memory.table.html");
      expect(run.access.generate).not.toHaveBeenCalled();
      expect(run.access.updateRow).not.toHaveBeenCalled();
      expect(run.access.addRow).not.toHaveBeenCalled();
      expect(run.document.replaceSelection).not.toHaveBeenCalled();
      const matches = [
        [{ ...memory.rows[7].values, match_score: 100 }],
        [{ ...memory.rows[8].values, match_score: 95 }],
        [{ ...memory.rows[4].values, match_score: 88 }],
        [{ ...memory.rows[6].values, match_score: 79 }],
        [],
      ];
      expect(shown.map((line) => JSON.parse(line))).toEqual(
        places.map((place) => ({
          passage: { type: "text", value: table.rows[place].values.source },
          matches: { type: "object", value: matches[place] },
        })),
      );
    },
  );

  it.each([2, 0])(
    "applies choice %i only to the active passage in a copy of the translation project",
    async (index) => {
      const table = await templateTable("passages.table.html");
      const memory = await templateTable("memory.table.html");
      expect(table.links).toContain("tools/choose-translation.flow.html");
      const { graph } = await templateFlow("choose-translation.flow.html");
      expect(flowActions(graph)).toMatchObject([{ nodeId: "focus", nodeType: "activeRow" }]);
      const run = context(false);
      const path = "clients/Lodge/passages.table.html";
      run.flowPath = "clients/Lodge/tools/choose-translation.flow.html";
      run.document = {
        path,
        hasSelection: false,
        read: () => ({ content: "", selection: "" }),
        rows: { columns: table.columns, rows: [table.rows[0]], places: [0] },
        activeRow: { row: table.rows[2], place: 2 },
        replaceSelection: vi.fn(),
        showResult: vi.fn(),
      };
      answerReads(run, { "../memory.table.html": memory });
      run.selectItem = vi.fn(async () => index);
      vi.mocked(run.access.updateRow).mockResolvedValue({ path });
      const analysis = analyzeFlow(graph);
      const prepared = prepareRun(analysis, {
        flowPath: run.flowPath,
        target: { kind: "activeRow", nodeId: "focus" },
        rowsTable: rowsTableOf(run.document),
      });
      assert.isDefined(prepared);
      const result = await runPrepared(prepared, run);
      expect([...result.errors]).toEqual([]);
      expect(run.selectItem).toHaveBeenCalledWith({
        question: "Choose a draft translation",
        template: "**{{match_score}}% match**\n{{source}}\n---\n{{translation}}",
        values: [
          { match_score: "88", source: expect.stringMatching(/^Winter/), translation: expect.any(String) },
          { match_score: "65", source: expect.stringMatching(/^Spring/), translation: expect.any(String) },
        ],
        compare: { field: "source", text: table.rows[2].values.source },
        allowSkip: true,
      });
      if (index) {
        expect(run.access.updateRow).toHaveBeenCalledExactlyOnceWith("flow", run.flowPath, `space:${path}`, {
          match: table.rows[2].values,
          id: table.rows[2].id,
          place: 2,
          onlyUnchanged: true,
          values: { status: "Drafted", translation: memory.rows[0].values.translation },
        });
      } else {
        expect(run.access.updateRow).not.toHaveBeenCalled();
        expect(result.skipped.get("spanish")).toBe("choose");
        expect(result.skipped.get("draft")).toBe("choose");
      }
    },
  );

  it("writes a draft into each ticked template passage, with the guide, glossary and memory beside their Table", async () => {
    const tableFile = new URL("passages.table.html", translationProject);
    const content = await readFile(tableFile, "utf8");
    const table = parseTableFile(content);
    assert.isDefined(table);
    const toolkit = table.links?.find((link) => link.endsWith("translate-passages.flow.html"));
    assert.isDefined(toolkit);
    const flow = parseFlowFile(await readFile(new URL(toolkit, tableFile), "utf8"));
    assert.isDefined(flow);
    const button = flowActions(flow.graph).find((action) => action.label === "Translate selected passages");
    assert.isDefined(button);

    const picked = [table.rows[0], table.rows[2]];
    // A client's copy of the Table and its Flow, as the README copies them.
    const run = context(false);
    run.flowPath = `clients/Lodge/${toolkit}`;
    run.document = {
      path: "clients/Lodge/passages.table.html",
      hasSelection: false,
      read: () => ({ content, selection: "" }),
      rows: { columns: table.columns, rows: picked, places: [0, 2] },
      replaceSelection: vi.fn(),
      showResult: vi.fn(),
    };
    const guide = "Use usted and translate rates as tarifas.";
    answerReads(run, {
      "../style-guide.md": guide,
      "../glossary.table.html": await templateTable("glossary.table.html"),
      "../memory.table.html": await templateTable("memory.table.html"),
    });
    const drafts = ["La primavera llega temprano.", "Las tarifas empiezan en US$120."];
    const generate = vi.mocked(run.access.generate);
    for (const reply of drafts) generate.mockResolvedValueOnce({ reply, model: "test-model" });
    const updateRow = vi.mocked(run.access.updateRow);
    updateRow.mockResolvedValue({ path: "clients/Lodge/passages.table.html" });

    const result = await click(flow.graph, button.nodeId, run);

    expect([...result.errors]).toEqual([]);
    // Each read once for the whole batch, beside the Table.
    expect(
      vi
        .mocked(run.access.read)
        .mock.calls.map(([, , target]) => target)
        .sort(),
    ).toEqual(["../glossary.table.html", "../memory.table.html", "../style-guide.md"]);
    expect(rootPathOf(run.flowPath, "../memory.table.html")).toBe("/clients/Lodge/memory.table.html");
    const prompts = generate.mock.calls.map(([, , request]) => request.instruction);
    expect(prompts).toHaveLength(picked.length);
    for (const [index, prompt] of prompts.entries()) {
      for (const text of [guide, GUEST_LINE, SLOGAN_ENTRY]) expect(prompt).toContain(text);
      expect(prompt.split("Passage:\n").at(-1)).toBe(picked[index].values.source);
    }
    // Each found at its place in the Table the click was in, as it was read.
    expect(updateRow.mock.calls.map(([, , target, request]) => [target, request])).toEqual(
      picked.map((row, index) => [
        "space:clients/Lodge/passages.table.html",
        {
          match: row.values,
          place: [0, 2][index],
          id: row.id,
          values: { status: "Drafted", translation: drafts[index] },
        },
      ]),
    );
    expect(run.document.showResult).not.toHaveBeenCalled();
  });

  it("adds each ticked template passage and its translation to the memory beside their Table", async () => {
    const table = await templateTable("passages.table.html");
    const toolkit = table.links?.find((link) => link.endsWith("add-to-memory.flow.html"));
    assert.isDefined(toolkit);
    const flow = parseFlowFile(await readFile(new URL(toolkit, translationProject), "utf8"));
    assert.isDefined(flow);
    const button = flowActions(flow.graph).find((action) => action.label === "Add to memory");
    assert.isDefined(button);

    const approved = [table.rows[1], table.rows[3]].map(
      (row, index): TableRow => ({
        ...row,
        values: {
          ...row.values,
          translation: ["Cada una de nuestras habitaciones…", "Tómese su tiempo."][index],
          status: "Approved",
        },
      }),
    );
    const run = context(false);
    run.flowPath = `clients/Lodge/${toolkit}`;
    run.document = {
      path: "clients/Lodge/passages.table.html",
      hasSelection: false,
      read: () => ({ content: "", selection: "" }),
      rows: { columns: table.columns, rows: approved, places: [1, 3] },
      replaceSelection: vi.fn(),
      showResult: vi.fn(),
    };
    vi.mocked(run.access.addRow).mockResolvedValue({ path: "clients/Lodge/memory.table.html" });

    const result = await click(flow.graph, button.nodeId, run);

    expect([...result.errors]).toEqual([]);
    expect(rootPathOf(run.flowPath, "../memory.table.html")).toBe("/clients/Lodge/memory.table.html");
    expect(
      vi.mocked(run.access.addRow).mock.calls.map(([, flowPath, target, cells]) => [flowPath, target, cells]),
    ).toEqual(
      approved.map((row) => [
        run.flowPath,
        "../memory.table.html",
        { source: row.values.source, translation: row.values.translation },
      ]),
    );
    expect(run.access.generate).not.toHaveBeenCalled();
  });
});

describe("the template query sheet's glossary button", () => {
  const context = (): NodeExecutionContext => ({
    flowPath: "",
    access: {
      read: vi.fn(),
      write: vi.fn(),
      addRow: vi.fn(),
      updateRow: vi.fn(),
      addToNote: vi.fn(),
      generate: vi.fn(),
      generateOptions: vi.fn(),
      generateObjects: vi.fn(),
      writeTable: vi.fn(),
      saveImage: vi.fn(),
      generateImage: vi.fn(),
      classRows: vi.fn(),
      matchDocuments: vi.fn(),
      generateVideo: vi.fn(),
    },
    decodeImageDimensions: async () => ({ width: 1, height: 1 }),
    pickedImages: new Map(),
    ensureCapability: vi.fn(async () => true),
    beginLlmActivity: vi.fn(),
    endLlmActivity: vi.fn(),
    scopes: async () => new Set<string>(),
    clock: { year: 2026, month: 11, day: 10, hour: 9, minute: 0, second: 0, offset: 0 },
  });

  // Run from the example's own query sheet and from a client's copy, its
  // Flow copied beside it as the README says: the guide, the glossary and
  // the row are always the ones beside the click.
  it.each(["projects/translation", "clients/Lodge"])(
    "adds an answered query's term to the glossary beside the sheet in %s, and marks the query",
    async (folder) => {
      const tableFile = new URL("queries.table.html", translationProject);
      const content = await readFile(tableFile, "utf8");
      const table = parseTableFile(content);
      assert.isDefined(table);
      const toolkit = table.links?.[0];
      assert.isDefined(toolkit);
      const flow = parseFlowFile(await readFile(new URL(toolkit, tableFile), "utf8"));
      assert.isDefined(flow);
      const button = flowActions(flow.graph).find((action) => action.label === "Add answers to the glossary");
      assert.isDefined(button);

      const answered = table.rows.filter((row) => row.values.status === "Answered");
      expect(answered).toHaveLength(1);
      const run = context();
      run.flowPath = `${folder}/${toolkit}`;
      run.document = {
        path: `${folder}/queries.table.html`,
        hasSelection: false,
        read: () => ({ content, selection: "" }),
        rows: { columns: table.columns, rows: answered, places: [1] },
        replaceSelection: vi.fn(),
        showResult: vi.fn(),
      };
      const guide = "From US English into Latin American Spanish (es-419).";
      answerReads(run, { "../style-guide.md": guide });
      const generate = vi.mocked(run.access.generate);
      generate.mockResolvedValueOnce({ reply: "terrace", model: "test-model" });
      generate.mockResolvedValueOnce({ reply: "terraza", model: "test-model" });
      vi.mocked(run.access.addRow).mockResolvedValue({ path: `${folder}/glossary.table.html` });
      const updateRow = vi.mocked(run.access.updateRow);
      updateRow.mockResolvedValue({ path: `${folder}/queries.table.html` });

      const result = await click(flow.graph, button.nodeId, run);

      expect([...result.errors]).toEqual([]);
      // The term first, from the query alone; then its translation, from
      // the guide and the term.
      const [termAsk, translationAsk] = generate.mock.calls.map(([, , request]) => request.instruction);
      const { question, answer } = answered[0].values;
      for (const text of [question, answer]) expect(termAsk).toContain(text);
      expect(termAsk).not.toContain(guide);
      for (const text of [guide, "Term:\nterrace", question, answer]) expect(translationAsk).toContain(text);
      expect(run.access.addRow).toHaveBeenCalledExactlyOnceWith("flow", run.flowPath, "../glossary.table.html", {
        source: "terrace",
        translation: "terraza",
        note: answer,
      });
      expect(rootPathOf(run.flowPath, "../glossary.table.html")).toBe(`/${folder}/glossary.table.html`);
      expect(run.access.addToNote).not.toHaveBeenCalled();
      // Found at its place as it was read, and handed the glossary's path,
      // which also makes it wait for the glossary write.
      expect(updateRow).toHaveBeenCalledExactlyOnceWith("flow", run.flowPath, `space:${folder}/queries.table.html`, {
        match: { ...answered[0].values, document: `/${folder}/brochure.md` },
        place: 1,
        id: answered[0].id,
        values: { status: "In glossary", added_to: `/${folder}/glossary.table.html` },
      });
    },
  );
});

describe("a click on an old toolkit", () => {
  // A Button from before buttons came first took a text wire. Its run fails
  // at that Button, naming the pin, rather than waiting on what feeds it.
  it("fails an old Button at its missing pin, not as a cycle", async () => {
    const old: FlowGraph = {
      nodes: [{ ...node("say", "prompt", 0, 0), config: { text: "Saved." } }, node("go", "button", 300, 0)],
      edges: [edge("say", "go")],
    };
    const result = await click(old, "go", {
      flowPath: "toolkit.flow.html",
      access: {} as NodeExecutionContext["access"],
      decodeImageDimensions: async () => ({ width: 1, height: 1 }),
      pickedImages: new Map(),
      ensureCapability: async () => true,
      beginLlmActivity: () => {},
      endLlmActivity: () => {},
      scopes: async () => new Set<string>(),
      clock: { year: 2026, month: 11, day: 10, hour: 9, minute: 0, second: 0, offset: 0 },
    });
    expect([...result.errors.keys()]).toEqual(["go"]);
    expect(result.errors.get("go")).toMatch(/text/);
    expect(result.errors.get("go")).not.toMatch(/cyclic/);
  });
});

describe("the document nodes' capabilities", () => {
  it("Current Document declares readCurrentDocument; Replace Selection and Open to the Side declare nothing", () => {
    expect(computeFlowCapabilities(graph, "toolkit.flow.html")).toContainEqual({ type: "readCurrentDocument" });
    expect(
      computeFlowCapabilities(
        { nodes: [node("r", "replaceSelection", 0, 0), node("o", "openToSide", 0, 50)], edges: [] },
        "toolkit.flow.html",
      ),
    ).toEqual([]);
  });

  it("a Button declares readCurrentDocument only while its selection or raw is wired", () => {
    const wiredFrom = (port: string): FlowGraph => ({
      nodes: [node("go", "button", 0, 0), node("where", "resolvePath", 300, 0)],
      edges: [edge("go", "where", port, "base")],
    });
    expect(computeFlowCapabilities(wiredFrom("path"), "toolkit.flow.html")).toEqual([]);
    expect(computeFlowCapabilities(wiredFrom("raw"), "toolkit.flow.html")).toEqual([{ type: "readCurrentDocument" }]);
    expect(computeFlowCapabilities(wiredFrom("selection"), "toolkit.flow.html")).toEqual([
      { type: "readCurrentDocument" },
    ]);
  });
});
