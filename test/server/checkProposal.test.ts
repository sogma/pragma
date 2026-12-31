import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { contentHashFor } from "../../src/protocol/appletFile.ts";
import { newCanvasHtml } from "../../src/protocol/canvasFile.ts";
import { parseFlowFile } from "../../src/protocol/flowFile.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";
import { checkProposal, type ProposedEntries } from "../../src/server/checkProposal.ts";
import { tempDir } from "../support/isolation.ts";

// What the assistant proposes, checked against a real space on disk: problems
// come back instead of a proposal, and a Flow comes back with what the host
// derives from the space filled in, as its editor would record it.

let space: string;
const at = { x: 0, y: 0 };

function node(id: string, type: string, config: Record<string, unknown> = {}): FlowNodeInstance {
  return { id, type, position: at, config };
}

function wire(source: string, sourcePort: string, target: string, targetPort: string): FlowEdgeInstance {
  return { id: `${source}:${sourcePort}>${target}:${targetPort}`, source, sourcePort, target, targetPort };
}

function flow(graph: FlowGraph): string {
  return serializeFlowFile({ version: "1.0", name: "Story", graph });
}

async function problemsOf(name: string, content: string): Promise<string[]> {
  return (await checkProposal(space, name, content)).problems;
}

const APPLET = `<!DOCTYPE html>
<html>
<head><script type="application/json" data-role="manifest">{"id":"applet_dials","meta":{"name":"Story Dials"},"imports":{"helper":"helper.js"},"ports":{"outputs":[{"id":"direction","type":"text"}]}}</script></head>
<body><script type="module">import "helper";</script></body>
</html>
`;
const HELPER = "export const tone = 2;\n";
const TYPES = "text, list, select, checkbox, date, datetime, number, integer, score, media, color, path";
const COLUMN_TYPES = "text, select, checkbox, date, datetime, number, integer, score, media, color, path";

beforeEach(() => {
  space = tempDir("pragma-proposal-");
  for (const dir of ["notes", "renders", ".pragma"]) mkdirSync(path.join(space, dir));
  writeFileSync(path.join(space, "notes", "idea.md"), "# Idea\n");
  writeFileSync(path.join(space, "notes", "secret.md"), "---\nvisibility: private\n---\nhidden\n");
  writeFileSync(path.join(space, ".pragma", "grants.json"), "{}");
  writeFileSync(path.join(space, "dials.applet.html"), APPLET);
  writeFileSync(path.join(space, "helper.js"), HELPER);
  writeFileSync(
    path.join(space, "cast.table.html"),
    serializeTableFile({
      version: "1.0",
      columns: [
        { id: "name", type: "text", label: "Name" },
        { id: "lead", type: "checkbox", label: "Lead" },
      ],
      rows: [],
    }),
  );
});

describe("checkProposal", () => {
  it("passes a file of another kind, and a blank one, as written", async () => {
    expect(await checkProposal(space, "notes/new.md", "# New\n")).toEqual({
      content: "# New\n",
      problems: [],
      needs: [],
    });
    expect(await checkProposal(space, "new.flow.html", "")).toEqual({ content: "", problems: [], needs: [] });
  });

  // Its locked layers would go with it.
  it("refuses a blank text over a canvas", async () => {
    const canvas = newCanvasHtml({ width: 10, height: 10, layers: [] }, "a.canvas.html");
    expect((await checkProposal(space, "a.canvas.html", "", canvas)).problems).toHaveLength(1);
    expect((await checkProposal(space, "a.canvas.html", "", "")).problems).toEqual([]);
  });

  it("refuses a Flow it can't read", async () => {
    expect(await problemsOf("story.flow.html", "<html><body>not a flow</body></html>")).toEqual([
      'It isn\'t a Flow Pragma can read: it needs <html data-format="flow">, and a graph block of JSON.',
    ]);
  });

  it("fills in what a Flow's editor would record, and writes the Flow as the editor does", async () => {
    const proposal = flow({
      nodes: [
        node("dials", "applet", { appletPath: "dials.applet.html" }),
        node("add", "makeObject", { tablePath: "cast.table.html" }),
        node("get", "getField", { field3Key: "name" }),
        node("row", "addRow", { tablePath: "cast.table.html" }),
        node("vars", "templateVariables", { var1Name: "a", var3Name: "c" }),
        node("p", "prompt", { text: "x" }),
        node("join", "joinText", { text_1: "a", text_3: "", text_4: "d", separator: "" }),
      ],
      edges: [
        wire("dials", "direction", "vars", "var_2"),
        wire("p", "text", "add", "name"),
        wire("add", "object", "get", "object"),
        wire("get", "field_3", "join", "text_5"),
      ],
    });

    const { content, problems } = await checkProposal(space, "story.flow.html", proposal);

    expect(problems).toEqual([]);
    const file = parseFlowFile(content);
    if (!file) throw new Error("The checked Flow doesn't read back");
    const filled = (id: string) => file.graph.nodes.find((candidate) => candidate.id === id);
    expect(filled("dials")?.config).toMatchObject({
      appletHash: contentHashFor(APPLET, [HELPER]),
      ports: { inputs: [], outputs: [{ id: "direction", type: "text", label: "direction" }] },
    });
    expect(filled("dials")?.label).toBe("Story Dials");
    expect(filled("row")?.config.columns).toEqual(filled("add")?.config.columns);
    expect(filled("add")?.config.columns).toEqual([
      { id: "name", type: "text", label: "Name" },
      { id: "lead", type: "checkbox", label: "Lead" },
    ]);
    expect(filled("get")?.config.fieldSlots).toEqual([3]);
    expect(filled("vars")?.config.varSlots).toEqual([2, 3]);
    expect(filled("join")?.config.textSlots).toEqual([4, 5]);
    const { version, name, metadata, graph } = file;
    expect(serializeFlowFile({ version, name, metadata, graph })).toBe(content);
  });

  it("keeps listed empty rows and reveals exposed and whitespace-only texts without filling gaps", async () => {
    const join = node("join", "joinText", { textSlots: [9], text_3: "", text_5: " " });
    const proposal = flow({ nodes: [{ ...join, exposed: ["text_7"] }], edges: [] });
    const { content, problems } = await checkProposal(space, "story.flow.html", proposal);
    expect(problems).toEqual([]);
    expect(parseFlowFile(content)?.graph.nodes[0].config.textSlots).toEqual([5, 7, 9]);
  });

  it("reveals a For Each End row from its output wire, collection mode or exposed output alone", async () => {
    const end = node("end", "forEachEnd", { forEach: "each", value4Collect: "sum" });
    const proposal = flow({
      nodes: [node("each", "forEach"), { ...end, exposed: ["list_6"] }, node("show", "showObject")],
      edges: [wire("end", "list_2", "show", "object")],
    });
    const { content, problems } = await checkProposal(space, "story.flow.html", proposal);
    expect(problems).toEqual([]);
    expect(parseFlowFile(content)?.graph.nodes.find((item) => item.id === "end")?.config.valueSlots).toEqual([2, 4, 6]);
  });

  it("fills Generate Video's image and video slots independently", async () => {
    const proposal = flow({
      nodes: [
        node("image", "loadImage"),
        node("clip", "loadVideo"),
        node("generate", "generateVideo", { outputFolderPath: "renders", imageSlots: [2] }),
      ],
      edges: [wire("image", "image", "generate", "image_4"), wire("clip", "video", "generate", "video_3")],
    });
    const { content, problems } = await checkProposal(space, "story.flow.html", proposal);
    expect(problems).toEqual([]);
    expect(parseFlowFile(content)?.graph.nodes.find((item) => item.id === "generate")?.config).toMatchObject({
      imageSlots: [2, 4],
      videoSlots: [3],
    });
  });

  it("returns problems with the proposal as written", async () => {
    const proposal = flow({
      nodes: [node("n", "loadNote", { notePath: "notes/idea.md" }), node("s", "showText")],
      edges: [wire("n", "properties", "s", "text")],
    });
    expect(await checkProposal(space, "story.flow.html", proposal)).toEqual({
      content: proposal,
      problems: ['Show Text "s": Load Note\'s properties is wired into text, a pin of another type.'],
      needs: [],
    });
  });

  it("writes a Flow it fills nothing into as its editor would, whatever layout the model chose", async () => {
    const graph = { nodes: [node("p", "prompt", { text: "x" })], edges: [] };
    const proposal = flow({ nodes: [], edges: [] }).replace(
      /<script type="application\/json" data-role="graph">[\s\S]*?<\/script>/,
      `<script type="application/json" data-role="graph">${JSON.stringify(graph)}</script>`,
    );
    expect(proposal).toContain('"nodes":[{"id":"p"');
    expect(await checkProposal(space, "story.flow.html", proposal)).toEqual({
      content: flow(graph),
      problems: [],
      needs: [],
    });
  });

  // The user asked for one change; a stale wire already in the file is no
  // reason to refuse it.
  it("answers an edit only for the problems it adds", async () => {
    const stale = wire("p", "text", "s", "txt");
    const before = flow({ nodes: [node("p", "prompt", { text: "x" }), node("s", "showText")], edges: [stale] });
    const keeps = flow({ nodes: [node("p", "prompt", { text: "y" }), node("s", "showText")], edges: [stale] });
    const adds = flow({
      nodes: [node("p", "prompt", { text: "y" }), node("s", "showText", { colour: "red" })],
      edges: [stale],
    });
    expect((await checkProposal(space, "story.flow.html", keeps, before)).problems).toEqual([]);
    expect((await checkProposal(space, "story.flow.html", adds, before)).problems).toEqual([
      'Show Text "s": its config has "colour", which a Show Text node doesn\'t.',
    ]);
  });

  // The Flow's own stay in it, used or not. One a model makes up would stay
  // too, so it hears of it while it can still write what it meant.
  it("keeps the fields Pragma doesn't read that the Flow had, and names one an edit adds", async () => {
    const [onNode, onGraph] = [{ later: "Ours" }, { groups: ["a"] }];
    const graph = (text: string, extra: object = {}) =>
      flow({ nodes: [{ ...node("p", "prompt", { text }), ...onNode, ...extra }], edges: [], ...onGraph });
    const [before, after] = [graph("x"), graph("y")];
    expect(after).toContain('"later": "Ours"');
    expect(await checkProposal(space, "story.flow.html", after, before)).toEqual({
      content: after,
      problems: [],
      needs: [],
    });
    expect((await checkProposal(space, "story.flow.html", graph("y", { note: "Mine" }), before)).problems).toEqual([
      'Prompt "p": it has "note", a field this version of Pragma doesn\'t read.',
    ]);
  });

  // A problem is what it is, not how it reads: a rename changes the words,
  // and a second bad wire is a new problem worded like the first.
  it("knows a problem the file had by what it is, whatever an edit renamed", async () => {
    const graph = (label: string | undefined, edges: FlowEdgeInstance[]) =>
      flow({
        nodes: [
          { ...node("n", "loadNote", { notePath: "notes/idea.md" }), label },
          node("s", "showText"),
          node("t", "showText"),
        ],
        edges,
      });
    const bad = wire("n", "properties", "s", "text");
    const before = graph(undefined, [bad]);
    expect((await checkProposal(space, "story.flow.html", graph("Idea", [bad]), before)).problems).toEqual([]);
    expect(
      (
        await checkProposal(
          space,
          "story.flow.html",
          graph("Idea", [bad, wire("n", "properties", "t", "text")]),
          before,
        )
      ).problems,
    ).toEqual(['Show Text "t": Idea\'s properties is wired into text, a pin of another type.']);
  });

  // A pin already missing is no reason to refuse an unrelated edit, but a new
  // wire from it is a new problem, worded like the old one.
  it("flags a new wire from an output the file already lacks", async () => {
    const graph = (text: string, edges: FlowEdgeInstance[]) =>
      flow({ nodes: [node("a", "prompt", { text }), node("b", "showText"), node("c", "showText")], edges });
    const stale = wire("a", "old_output", "b", "text");
    const before = graph("x", [stale]);
    expect((await checkProposal(space, "story.flow.html", graph("y", [stale]), before)).problems).toEqual([]);
    expect(
      (await checkProposal(space, "story.flow.html", graph("x", [stale, wire("a", "old_output", "c", "text")]), before))
        .problems,
    ).toEqual(['Prompt "a": a wire comes out of "old_output", a pin it doesn\'t have.']);
  });

  // Every assistant listing leaves out private and hidden entries, so a check
  // must not tell the model either is there: a private file reads as absent,
  // and a hidden path is one no path names, there or not.
  it("names a path that leads nowhere, reads a private file as absent, and refuses a hidden path", async () => {
    const proposal = flow({
      nodes: [
        node("a", "loadNote", { notePath: "notes/gone.md" }),
        node("b", "loadNote", { notePath: "notes/secret.md" }),
        node("c", "loadNote", { notePath: ".pragma/grants.json" }),
        node("d", "loadNote", { notePath: "notes/idea.md" }),
      ],
      edges: [],
    });
    expect(await problemsOf("story.flow.html", proposal)).toEqual([
      'Load Note "a": "notes/gone.md" isn\'t there.',
      'Load Note "b": "notes/secret.md" isn\'t there.',
      'Load Note "c": ".pragma/grants.json" can\'t be used: ".pragma/grants.json" names a hidden entry, which no path reaches',
    ]);
  });

  it("lets a node write a new note, but not into a folder that isn't there", async () => {
    const proposal = flow({
      nodes: [
        node("p", "prompt", { text: "x" }),
        node("w", "writeNote", { notePath: "notes/summary.md" }),
        node("v", "writeNote", { notePath: "drafts/summary.md" }),
      ],
      edges: [wire("p", "text", "w", "text"), wire("p", "text", "v", "text")],
    });
    expect(await problemsOf("story.flow.html", proposal)).toEqual([
      'Write Note "v": "drafts/summary.md" is in a folder that isn\'t there.',
    ]);
  });

  it("needs a folder for Generate Image's results", async () => {
    const proposal = flow({
      nodes: [
        node("g", "generateImage", { outputFolderPath: "notes/idea.md" }),
        node("h", "generateImage", { outputFolderPath: "renders" }),
      ],
      edges: [],
    });
    expect(await problemsOf("story.flow.html", proposal)).toEqual([
      'Generate Image (AI) "g": "notes/idea.md" isn\'t a folder.',
    ]);
  });

  it("names an Applet node whose Applet isn't there, and a node whose Table isn't one", async () => {
    const proposal = flow({
      nodes: [
        node("a", "applet", { appletPath: "gone.applet.html" }),
        node("m", "makeObject", { tablePath: "notes/idea.md" }),
        node("r", "addRow", { tablePath: "notes/idea.md" }),
      ],
      edges: [],
    });
    expect(await problemsOf("story.flow.html", proposal)).toEqual([
      'Applet "a": "gone.applet.html" isn\'t there.',
      'Make Object "m": "notes/idea.md" isn\'t a Table Pragma can read.',
      'Add Row "r": "notes/idea.md" isn\'t a Table Pragma can read.',
    ]);
  });

  // As an Add Row's.
  it("fills an Update Row's columns, and asks one with no Table for it", async () => {
    const proposal = flow({
      nodes: [node("u", "updateRow", { tablePath: "cast.table.html" }), node("bare", "updateRow")],
      edges: [],
    });
    const { content, problems } = await checkProposal(space, "story.flow.html", proposal);
    expect(problems).toEqual([
      'Update Row "bare": it names no Table; "tablePath" is the Table it updates, unless a wire brings one.',
    ]);
    const filled = parseFlowFile(content)?.graph.nodes.find((candidate) => candidate.id === "u");
    expect(filled?.config.columns).toEqual([
      { id: "name", type: "text", label: "Name" },
      { id: "lead", type: "checkbox", label: "Lead" },
    ]);
  });

  it("takes only text into a filter, whatever type the file stores for its pin", async () => {
    writeFileSync(
      path.join(space, "cast.class.html"),
      '<!DOCTYPE html>\n<html data-format="class" data-format-version="1.0" data-id="col_cast">\n' +
        "<head><title>Cast</title></head>\n<body></body>\n</html>\n",
    );
    const graph = (source: FlowNodeInstance, port: string) =>
      flow({
        nodes: [
          source,
          node("q", "loadClass", {
            classPath: "cast.class.html",
            filters: [{ id: 1, property: "scene", test: "at-most", values: ["160"], pin: "number" }],
          }),
        ],
        edges: [wire(source.id, port, "q", "filter_1")],
      });
    expect(await problemsOf("story.flow.html", graph(node("t", "text", { text: "160" }), "text"))).toEqual([]);
    expect(await problemsOf("story.flow.html", graph(node("i", "int", { value: "160" }), "int"))).toEqual([
      'Load Class "q": Int\'s int is wired into scene, a pin of another type. Wire the number into a Number to Text, and its text here.',
    ]);
  });

  // Nothing here has a control on its card, so a model can't set it either.
  describe("what a node records for itself", () => {
    const canvas = (...names: string[]) =>
      `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="4" data-height="4">${names
        .map(
          (name) =>
            `<li data-id="l_${name}" data-name="${name}" data-type="text" data-x="0" data-y="0" data-size="12" data-color="#000000">${name}</li>`,
        )
        .join("")}</ol></body></html>`;
    const last = node("t", "text", { text: "160" });

    beforeEach(() => {
      writeFileSync(path.join(space, "poster.canvas.html"), canvas("title", "credit"));
    });

    async function configOf(id: string, content: string, before?: string): Promise<Record<string, unknown>> {
      const checked = await checkProposal(space, "story.flow.html", content, before);
      expect(checked.problems).toEqual([]);
      return parseFlowFile(checked.content)?.graph.nodes.find((each) => each.id === id)?.config ?? {};
    }

    it("gives Load Canvas the layers its canvas has, and no pin for one it doesn't", async () => {
      const made = [{ id: "l_made", name: "Made up", kind: "text" }];
      const load = (config: object) => node("c", "loadCanvas", { canvasPath: "poster.canvas.html", ...config });
      const graph = (port: string) =>
        flow({ nodes: [last, load({ layers: made })], edges: [wire("t", "text", "c", port)] });
      expect((await configOf("c", graph("l_title.text"))).layers).toEqual([
        { id: "l_title", name: "title", kind: "text" },
        { id: "l_credit", name: "credit", kind: "text" },
      ]);
      expect(await problemsOf("story.flow.html", graph("l_made.text"))).toEqual([
        'Load Canvas "c": a wire goes into "l_made.text", a pin it doesn\'t have.',
      ]);

      // A layer the user deleted keeps its name on the wire it left.
      const before = flow({
        nodes: [last, load({ layers: [{ id: "l_old", name: "Old", kind: "text" }] })],
        edges: [wire("t", "text", "c", "l_old.text")],
      });
      expect((await configOf("c", before, before)).layers).toContainEqual({
        id: "l_old",
        name: "Old",
        kind: "text",
        gone: true,
      });
    });

    it("gives Write Table its Table's columns and layout, and a row writer with a wired path none of its own", async () => {
      const columns = [{ id: "made", type: "number", label: "Made" }];
      const proposal = flow({
        nodes: [
          node("w", "writeTable", { folderPath: "renders", tablePath: "cast.table.html", columns, layout: "cards" }),
          node("p", "text", { text: "log.table.html" }),
          node("r", "addRow", { columns }),
        ],
        edges: [wire("p", "text", "r", "path")],
      });
      const written = await configOf("w", proposal);
      expect((written.columns as { id: string }[]).map(({ id }) => id)).toEqual(["name", "lead"]);
      expect(written).not.toHaveProperty("layout");
      expect(await configOf("r", proposal)).not.toHaveProperty("columns");
    });

    it("keeps the outputs an Applet reported, and takes none a proposal makes up", async () => {
      const said = (value: string) => ({ outputs: { direction: { type: "text", value } } });
      const dials = (config: object, appletPath = "dials.applet.html") =>
        flow({ nodes: [node("d", "applet", { appletPath, ...config })], edges: [] });
      const before = dials(said("north"));
      expect(await configOf("d", dials(said("south")), before)).toMatchObject(said("north"));
      expect(await configOf("d", dials({}), before)).toMatchObject(said("north"));
      expect(await configOf("d", dials(said("south")))).not.toHaveProperty("outputs");

      writeFileSync(path.join(space, "other.applet.html"), APPLET);
      expect(await configOf("d", dials(said("north"), "other.applet.html"), before)).not.toHaveProperty("outputs");
    });

    // The problems were there before, the wire's too, so they refuse nothing:
    // what the edit wrote must not stand in for the file.
    it("keeps what a node recorded of a file that is gone, not what an edit writes there", async () => {
      const port = (type: string) => ({ inputs: [], outputs: [{ id: "tone", type, label: "tone" }] });
      const gone = (type: string) =>
        flow({
          nodes: [
            node("a", "applet", { appletPath: "gone.applet.html", ports: port(type) }),
            node("m", "makeObject", { tablePath: "gone.table.html", columns: [{ id: "n", type, label: "N" }] }),
            last,
          ],
          edges: [wire("t", "text", "m", "n")],
        });
      const { content, problems } = await checkProposal(space, "story.flow.html", gone("text"), gone("number"));
      expect(problems).toEqual([]);
      expect(content).toBe(gone("number"));
    });
  });

  // A wire may name the Table instead, which only the run can read.
  it("asks an Add Row node for a Table, unless a wire brings one", async () => {
    const unwired = flow({ nodes: [node("r", "addRow")], edges: [] });
    expect(await problemsOf("story.flow.html", unwired)).toEqual([
      'Add Row "r": it names no Table; "tablePath" is the Table it adds to, unless a wire brings one.',
    ]);
    const wired = flow({
      nodes: [node("p", "prompt", { text: "log.table.html" }), node("r", "addRow")],
      edges: [wire("p", "text", "r", "path")],
    });
    expect(await problemsOf("story.flow.html", wired)).toEqual([]);
  });

  // The assistant's new rows get ids, as every row a host makes does; the
  // file's own rows stay as written, an id or none.
  describe("a Table's rows", () => {
    const columns = [{ id: "shot", label: "Shot", type: "text" as const }];
    const table = (rows: { id?: string; shot: string }[]) =>
      serializeTableFile({
        version: "1.0",
        name: "Shots",
        columns,
        rows: rows.map(({ id, shot }) => ({ ...(id ? { id } : {}), values: { shot } })),
      });
    const lines = (content: string) => content.match(/<tr[^>]*><td>[^<]*/g) ?? [];

    it("gives every row of a new Table an id", async () => {
      const { content, problems } = await checkProposal(
        space,
        "shots.table.html",
        table([{ shot: "12A" }, { shot: "12B" }]),
      );
      expect(problems).toEqual([]);
      expect(lines(content)).toEqual([
        expect.stringMatching(/^<tr data-id="r_[0-9a-f]{8}"><td>12A$/),
        expect.stringMatching(/^<tr data-id="r_[0-9a-f]{8}"><td>12B$/),
      ]);
    });

    it("gives an id only to the rows an edit adds", async () => {
      const before = table([{ id: "r_0000000a", shot: "12A" }, { shot: "12B" }]);
      const after = table([{ id: "r_0000000a", shot: "12A" }, { shot: "12B" }, { shot: "12C" }]);
      const { content } = await checkProposal(space, "shots.table.html", after, before);
      expect(lines(content)).toEqual([
        '<tr data-id="r_0000000a"><td>12A',
        "<tr><td>12B",
        expect.stringMatching(/^<tr data-id="r_[0-9a-f]{8}"><td>12C$/),
      ]);
    });

    it("shows an edit that adds no row as the model wrote it", async () => {
      const before = table([{ id: "r_0000000a", shot: "12A" }, { shot: "12B" }]);
      const after = `${table([{ shot: "12B" }, { id: "r_0000000a", shot: "12A, wider" }])}\n`;
      expect((await checkProposal(space, "shots.table.html", after, before)).content).toBe(after);
    });
  });

  it("names a Table column it would read as text, or that no Flow could name", async () => {
    const table = `<!DOCTYPE html>
<html data-format="table" data-format-version="1.0" data-id="tbl_people">
<body>
  <table data-role="data">
    <thead><tr>
      <th data-field="name" data-type="text">Name</th>
      <th data-field="age" data-type="list">Age</th>
      <th data-type="text">Note</th>
      <th data-field="name" data-type="text">Again</th>
    </tr></thead>
    <tbody></tbody>
  </table>
</body>
</html>`;
    expect(await problemsOf("people.table.html", table)).toEqual([
      `The column "age" is a "list", a type Pragma doesn't have: ${COLUMN_TYPES}.`,
      'The column "Note" has no data-field id.',
      'Two columns are "name"; an id names one column.',
    ]);
    expect(await problemsOf("people.table.html", "<html><body></body></html>")).toEqual([
      'It isn\'t a Table Pragma can read: it needs <html data-format="table">.',
    ]);
  });

  it("names a Class field the reader would misread, and a file that isn't a Class", async () => {
    const classFile = `<!DOCTYPE html>
<html data-format="class" data-format-version="1.0" data-id="col_shots">
<body>
  <table data-role="fields"><thead><tr>
    <th data-field="status" data-type="select" data-options="draft,shot">Status</th>
    <th data-field="take" data-type="decimal">Take</th>
    <th data-field="lens, mm" data-type="text">Lens</th>
  </tr></thead></table>
</body>
</html>`;
    expect(await problemsOf("shots.class.html", classFile)).toEqual([
      `The field "take" is a "decimal", a type Pragma doesn't have: ${TYPES}.`,
      `The field "lens, mm" has a comma in its key, which a view's data-fields can't list.`,
    ]);
    expect(await problemsOf("shots.class.html", "<html><body></body></html>")).toEqual([
      'It isn\'t a Class Pragma can read: it needs <html data-format="class">.',
    ]);
  });

  it("names what an Applet's reader would drop, and what a Flow would refuse", async () => {
    const check = (manifest: string) =>
      problemsOf(
        "new.applet.html",
        `<!DOCTYPE html><html><head><script type="application/json" data-role="manifest">${manifest}</script></head><body></body></html>`,
      );
    expect(await check("{ not json")).toEqual(["Its manifest isn't JSON, so the Applet would open with none."]);
    expect(
      await check('{"ports":{"outputs":[{"id":"a","type":"text"},{"id":"a","type":"text"},{"type":"text"}]}}'),
    ).toEqual(["2 of its outputs would be dropped: a port needs an id of its own and a Flow port type."]);
    const both = '"ports":{"inputs":[{"id":"a","type":"text"}],"outputs":[{"id":"b","type":"text"}]}';
    expect(await check(`{${both}}`)).toEqual([expect.stringContaining("must call pragma.compute")]);
    expect(await check(`{${both}}</script><script>pragma.compute(() => ({ b: "" }));`)).toEqual([]);
    expect(await check('{"capabilities":["generate"]}')).toEqual([expect.stringContaining("declares capabilities")]);
    expect(await check('{"imports":{"x":"missing.js"}}')).toEqual(['Import "x" (missing.js) isn\'t there.']);
    expect(await check('{"ports":{"outputs":[{"id":"a","type":"text"}]}}')).toEqual([]);
  });

  // A turn's other proposals aren't on disk yet: a path finds one before the
  // space's entry, and each one found must be written first.
  describe("with the files proposed along with it", () => {
    const proposed = (entries: Record<string, string>): ProposedEntries => ({
      at: (address) => {
        const entry = entries[address];
        return entry === undefined || entry === "folder" ? entry : { text: entry };
      },
    });
    const CREW = serializeTableFile({
      version: "1.0",
      columns: [{ id: "role", type: "text", label: "Role" }],
      rows: [],
    });

    // The Applet's pins are read from the proposed file before any wire is
    // checked: unread, the node would have no pin for the wire at all.
    it("checks a wire against the pins a proposed Applet gives", async () => {
      const proposal = flow({
        nodes: [node("dials", "applet", { appletPath: "new.applet.html" }), node("s", "showText")],
        edges: [wire("dials", "direction", "s", "text")],
      });
      const check = async (applet: string) =>
        (await checkProposal(space, "story.flow.html", proposal, undefined, proposed({ "new.applet.html": applet })))
          .problems;
      expect(await check(APPLET)).toEqual([]);
      expect(await check(APPLET.replace('"type":"text"', '"type":"number"'))).toEqual([
        'Show Text "s": Story Dials\'s direction is wired into text, a pin of another type. Wire the number into a Number to Text, and its text here.',
      ]);
    });

    it("reads a proposed Table, Applet and import in place of the space's", async () => {
      const applet = APPLET.replace("Story Dials", "New Dials").replace('"helper.js"', '"lib/tone.js"');
      const tone = "export const tone = 3;\n";
      const proposal = flow({
        nodes: [
          node("dials", "applet", { appletPath: "new.applet.html" }),
          node("add", "makeObject", { tablePath: "crew.table.html" }),
          node("row", "addRow", { tablePath: "cast.table.html" }),
        ],
        edges: [],
      });

      const { content, problems, needs } = await checkProposal(
        space,
        "story.flow.html",
        proposal,
        undefined,
        proposed({ "new.applet.html": applet, "lib/tone.js": tone, "crew.table.html": CREW, "cast.table.html": CREW }),
      );

      expect(problems).toEqual([]);
      expect(needs.sort()).toEqual(["cast.table.html", "crew.table.html", "lib/tone.js", "new.applet.html"]);
      const nodes = parseFlowFile(content)?.graph.nodes ?? [];
      const filled = (id: string) => nodes.find((candidate) => candidate.id === id);
      expect(filled("dials")?.config.appletHash).toBe(contentHashFor(applet, [tone]));
      expect(filled("dials")?.label).toBe("New Dials");
      expect(filled("add")?.config.columns).toEqual([{ id: "role", type: "text", label: "Role" }]);
      expect(filled("row")?.config.columns).toEqual([{ id: "role", type: "text", label: "Role" }]);
    });

    it("reads a proposed private note as absent, and a proposed file as no folder", async () => {
      const proposal = flow({
        nodes: [
          node("a", "loadNote", { notePath: "notes/plan.md" }),
          node("p", "prompt", { text: "x" }),
          node("w", "writeNote", { notePath: "drafts/summary.md" }),
          node("v", "writeNote", { notePath: "sheet.md/summary.md" }),
          node("g", "generateImage", { outputFolderPath: "stills" }),
        ],
        edges: [wire("p", "text", "w", "text"), wire("p", "text", "v", "text")],
      });

      const { problems, needs } = await checkProposal(
        space,
        "story.flow.html",
        proposal,
        undefined,
        proposed({
          "notes/plan.md": "---\nvisibility: private\n---\nhidden\n",
          drafts: "folder",
          "sheet.md": "# Sheet\n",
          stills: "folder",
        }),
      );

      expect(problems).toEqual([
        'Load Note "a": "notes/plan.md" isn\'t there.',
        'Write Note "v": "sheet.md/summary.md" is in a folder that isn\'t there.',
      ]);
      expect(needs.sort()).toEqual(["drafts", "stills"]);
    });
  });
});
