// What an agent may make besides notes: folders, Classes, Tables, Applets,
// Flows that use them and vector images, checked as one set.
import { assert, describe, expect, it, vi } from "vitest";
import { contentHashFor, parseAppletFile } from "../../src/protocol/appletFile.ts";
import { serializeClassFile } from "../../src/protocol/classHtml.ts";
import { parseFlowFile } from "../../src/protocol/flowFile.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import { emptyClass, type FlowEdgeInstance, type FlowNodeInstance, type TableFile } from "../../src/protocol/types.ts";
import {
  type AgentCommand,
  type AgentGrants,
  type AgentRequest,
  type CommandResult,
  changeOutcome,
  createAgentHost,
} from "../../src/server/workArea/agentHost.ts";
import type { WriteDocument } from "../../src/server/workArea/directWrites.ts";
import { type SetupWorkArea, workAreas } from "../support/workAreaFixtures.ts";

const read = (target: string): AgentCommand => ({ name: "read_space_file", arguments: { path: target } });
const create = (target: string, content?: string): AgentCommand => ({
  name: "propose_create_document",
  arguments: { path: target, content },
});
const change = (target: string, find: string, to: string): AgentCommand => ({
  name: "propose_edits",
  arguments: { path: target, changes: [{ find, replace: to }] },
});

const shots: TableFile = {
  version: "1.0",
  columns: [
    { id: "title", type: "text", label: "Title" },
    { id: "still", type: "media", label: "Still" },
    { id: "refs", type: "path", label: "References" },
  ],
  rows: [],
};
const shotsWith = (values: Record<string, string>, more: Partial<TableFile> = {}) =>
  serializeTableFile({ ...shots, ...more, rows: [{ values }] });
const film = serializeClassFile({
  ...emptyClass(),
  name: "Cast",
  fields: [{ id: "role", type: "text", label: "Role" }],
});
const flow = (nodes: Omit<FlowNodeInstance, "position">[], edges: FlowEdgeInstance[] = []) =>
  serializeFlowFile({
    version: "1.0",
    graph: { nodes: nodes.map((node) => ({ ...node, position: { x: 0, y: 0 } })), edges },
  });
const applet = (manifest: object, body = "<p>Dials</p>") =>
  `<!doctype html>\n<script type="application/json" data-role="manifest">${JSON.stringify(manifest)}</script>\n${body}\n`;
const dials = applet({ ports: { inputs: [], outputs: [{ id: "tone", label: "Tone", type: "text" }] } });
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle r="4"/></svg>';
const hidden = "---\nvisibility: private\n---\nmine";

const files = {
  "Notes/Plan.md": "kept",
  "Notes/Diary.md": hidden,
  "Notes/still.png": "png",
  "World/Map.md": "a map",
  "World/lib.js": "export const one = 1;",
};

async function fixture(setup: SetupWorkArea, initial: Record<string, string> = files) {
  const backend = await setup(initial);
  const grants: { current?: AgentGrants } = { current: { read: [""], edit: [""], skills: true } };
  let turns = 0;
  async function turn(
    script: (request: AgentRequest) => Promise<void>,
    { thread = "A", write }: { thread?: string; write?: WriteDocument } = {},
  ) {
    const host = createAgentHost(backend, backend.thread(thread), {
      async run(request) {
        await script(request);
        return { status: "completed" };
      },
    });
    const { signal } = new AbortController();
    await host.prompt({ turnId: `turn ${++turns}`, prompt: "Go on", signal, grants: () => grants.current, write });
  }
  const pending = (thread = "A") => backend.review(backend.begin(backend.thread(thread)));
  const keep = (thread = "A") => backend.decide(pending(thread), "keep", () => undefined);
  const now = (path: string, thread = "A") => backend.reviewView(pending(thread).set).readText(path);
  return { backend, grants, turn, pending, keep, now };
}

const said = (result: CommandResult) => (result.kind === "refused" ? (result.problems?.join("\n") ?? "") : "");
const staged = { kind: "staged" };

describe.each(workAreas)("a project made in one turn, in $storage", ({ create: setup }) => {
  it("is folders, a Class, a Table, an Applet, a picture and the Flow that uses them, kept as one", async () => {
    const { backend, turn, keep } = await fixture(setup);
    const story = flow([
      { id: "one", type: "addRow", config: { tablePath: "Shots.table.html" } },
      { id: "two", type: "applet", config: { appletPath: "Tools/Dials.applet.html" } },
    ]);
    await turn(async ({ invoke }) => {
      for (const command of [
        create("Films/Drift/Stills/"),
        create("Films/Drift/Cast.class.html", film),
        create("Films/Drift/Logo.svg", svg),
        create("Films/Drift/Shots.table.html", shotsWith({ title: "Arrival", still: "Logo.svg", refs: "Stills/" })),
        create("Films/Drift/Tools/Dials.applet.html", dials),
        create("Films/Drift/Log.flow.html", story),
      ]) {
        const result = await invoke(command);
        expect(result, `${JSON.stringify(command.arguments)} ${said(result)}`).toMatchObject(staged);
      }
      expect(await invoke({ name: "list_space_files", arguments: { path: "Films/Drift" } })).toMatchObject({
        paths: ["Cast.class.html", "Log.flow.html", "Logo.svg", "Shots.table.html", "Stills/", "Tools/"].map(
          (name) => `Films/Drift/${name}`,
        ),
      });
    });
    expect(backend.kept().stat("Films")).toBeUndefined();
    expect(await keep()).toMatchObject({ outcome: "kept" });
    const kept = backend.kept();
    expect(kept.stat("Films/Drift/Stills")?.kind).toBe("directory");
    const nodes = parseFlowFile(kept.readText("Films/Drift/Log.flow.html"))?.graph.nodes;
    expect(nodes?.[0].config.columns).toMatchObject([{ id: "title" }, { id: "still" }, { id: "refs" }]);
    expect(nodes?.[1].config).toMatchObject({
      appletHash: contentHashFor(parseAppletFile(dials).html, []),
      ports: { outputs: [{ id: "tone" }] },
    });
  });
});

describe.each(workAreas)("a kind of file, in $storage", ({ create: setup }) => {
  const broken = {
    "Notes/Cast.class.html": [film.replace('data-field="role"', ""), "has no data-field id"],
    "Notes/Dials.applet.html": [dials.replace('"tone"', '""'), "would be dropped"],
    "Notes/Logo.svg": [svg.replace(' xmlns="http://www.w3.org/2000/svg"', ""), "no picture shows"],
  } as const;

  it("is refused when it wouldn't open as it says, in a new file and in an edit", async () => {
    const { turn, now } = await fixture(setup);
    await turn(async ({ invoke }) => {
      for (const [path, [content, why]] of Object.entries(broken)) {
        expect(said(await invoke(create(path, content))), path).toContain(why);
      }
      expect(said(await invoke(create("Notes/Logo.svg", "<p>Not one</p>")))).toContain("isn't an SVG");
      expect(await invoke(create("Notes/Logo.svg", svg))).toMatchObject(staged);
      expect(said(await invoke(change("Notes/Logo.svg", " xmlns=", " data-was=")))).toContain("no picture shows");
      expect(await invoke(change("Notes/Logo.svg", 'r="4"', 'r="3"'))).toMatchObject(staged);
      expect(now("Notes/Logo.svg")).toContain('r="3"');
    });
  });

  it("with problems of its own already can still be changed", async () => {
    const old = Object.fromEntries(Object.entries(broken).map(([path, [content]]) => [path, content]));
    const { turn } = await fixture(setup, { ...files, ...old });
    await turn(async ({ invoke }) => {
      for (const [path, find] of [
        ["Notes/Cast.class.html", "Cast"],
        ["Notes/Dials.applet.html", "Dials"],
        ["Notes/Logo.svg", "circle"],
      ]) {
        await invoke(read(path));
        const result = await invoke(change(path, find, "ellipse"));
        expect(result, `${path} ${said(result)}`).toMatchObject(staged);
      }
    });
  });

  it("no review can show is told by its name, whether or not it's there", async () => {
    const { turn, pending } = await fixture(setup);
    await turn(async ({ invoke }) => {
      for (const command of [
        create("World/new.js", "x"),
        change("World/lib.js", "1", "2"),
        change("gone.js", "1", "2"),
      ])
        expect(said(await invoke(command))).toContain("can change from this thread");
      expect(said(await invoke(create("Notes/Blank.md")))).toContain("entire content");
    });
    expect(pending().operations).toEqual([]);
  });

  it("can link only a file that is there", async () => {
    const { turn } = await fixture(setup);
    const linking = (link: string) => serializeClassFile({ ...emptyClass(), links: [link] });
    await turn(async ({ invoke }) => {
      expect(said(await invoke(create("Notes/Cast.class.html", linking("Gone.flow.html"))))).toContain(
        `The Class's links: there's nothing at "Gone.flow.html"`,
      );
      await invoke(create("Notes/Make.flow.html", flow([{ id: "one", type: "prompt", config: { text: "x" } }])));
      expect(await invoke(create("Notes/Cast.class.html", linking("Make.flow.html")))).toMatchObject(staged);
    });
  });
});

describe.each(workAreas)("a new folder, in $storage", ({ create: setup }) => {
  it("comes with the files in it, so two threads can each put one there", async () => {
    const { backend, turn, keep, pending } = await fixture(setup);
    for (const thread of ["A", "B"]) {
      await turn(
        async ({ invoke }) => {
          expect(await invoke(create(`Films/Drift/${thread}.md`, thread))).toMatchObject(staged);
        },
        { thread },
      );
      expect(pending(thread).operations.flatMap(({ changes }) => changes.map(({ path }) => path))).toEqual([
        `Films/Drift/${thread}.md`,
      ]);
    }
    await keep("B");
    expect(backend.kept().stat("Films/Drift/A.md")).toBeUndefined();
    await keep("A");
    expect(
      backend
        .kept()
        .list("Films/Drift")
        .map(({ path }) => path),
    ).toEqual(["Films/Drift/A.md", "Films/Drift/B.md"]);
  });

  it("is made again when the one a file waits in has gone since", async () => {
    const { backend, turn, keep } = await fixture(setup);
    await turn(async ({ invoke }) => void (await invoke(create("World/New.md", "x"))));
    const other = backend.begin(backend.thread("B"));
    const world = backend.kept().stat("World");
    assert(world);
    // Another set takes the folder away only once nothing waits in it.
    await expect(
      backend.stage(
        { set: other, turnId: "t", callId: "c" },
        [{ kind: "delete", path: "World", expected: world.revision }],
        () => {},
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    await keep();
    expect(backend.kept().readText("World/New.md")).toBe("x");
  });

  it("can be empty, is one entry of the review, and holds its place against other threads", async () => {
    const { backend, turn, keep, pending } = await fixture(setup);
    await turn(async ({ invoke }) => {
      expect(await invoke(create("Films/Empty/"))).toMatchObject({
        kind: "staged",
        receipt: { paths: ["Films/Empty"] },
      });
      expect(await invoke(create("Films/Empty/", ""))).toEqual({ kind: "refused", code: "conflict" });
      expect(said(await invoke(create("Films/Other/", "text")))).toContain("A folder has no content");
      expect(said(await invoke(create(".agents/skills/plan/")))).toContain("come with its files");
    });
    await turn(
      async ({ invoke }) => {
        expect(await invoke(create("Films/Empty/B.md", "B"))).toEqual({
          kind: "blocked",
          path: "Films/Empty/B.md",
          thread: "A",
        });
        expect(await invoke(create("Films/Beside.md", "B"))).toMatchObject(staged);
      },
      { thread: "B" },
    );
    expect(pending().operations.flatMap(({ changes }) => changes)).toMatchObject([
      { path: "Films/Empty", after: { kind: "directory" } },
    ]);
    await keep();
    expect(backend.kept().list("Films/Empty")).toEqual([]);
  });

  it("never takes a file's place, nor the name of a folder spelled another way", async () => {
    const { turn, pending } = await fixture(setup);
    await turn(async ({ invoke }) => {
      expect(said(await invoke(create("Notes/Plan.md/More.md", "x")))).toBe("`Notes/Plan.md` is a file, not a folder.");
      expect(said(await invoke(create("notes/Drift/More.md", "x")))).toContain(
        "`Notes` is already there, spelled that way",
      );
      expect(said(await invoke(create("World/lib.js/")))).toBe("");
      expect(await invoke(create("Films/One.md", "x"))).toMatchObject(staged);
      expect(said(await invoke(create("films/Two.md", "x")))).toContain("`Films` is already there");
    });
    expect(pending().operations).toHaveLength(1);
  });

  it("refuses at Keep a file that has come to stand where a folder would go", async () => {
    const { backend, turn, keep } = await fixture(setup);
    await turn(async ({ invoke }) => void (await invoke(create("Films/One.md", "x"))));
    await turn(
      async ({ invoke }) => {
        // A's folder is in B's view, so B can't take the name.
        expect(await invoke(create("Films", "x"))).toMatchObject({ kind: "refused" });
      },
      { thread: "B" },
    );
    await keep();
    expect(backend.kept().stat("Films")?.kind).toBe("directory");
  });
});

describe.each(workAreas)("a file a Table's cell names, in $storage", ({ create: setup }) => {
  it("is one the thread can read, of the cell's kind", async () => {
    const { grants, turn } = await fixture(setup);
    await turn(async ({ invoke }) => {
      const cell = async (values: Record<string, string>, more?: Partial<TableFile>) => {
        const result = await invoke(create("Notes/Shots.table.html", shotsWith(values, more)));
        assert(result.kind === "refused", JSON.stringify(values));
        return said(result);
      };
      expect(await cell({ still: "gone.png" })).toBe(
        `Row 1, column "still": there's nothing at "gone.png" this thread can use.`,
      );
      // A private file reads as absent.
      expect(await cell({ refs: "Diary.md" })).toContain(`there's nothing at "Diary.md"`);
      expect(await cell({ refs: "https://example.com/a.png" })).toContain("there's nothing at");
      expect(await cell({ refs: "../World" })).toContain("so its path ends in `/`");
      expect(await cell({ refs: "Plan.md/" })).toContain("so its path doesn't end in `/`");
      expect(await cell({ still: "Plan.md" })).toContain("isn't a picture, a video or a sound");
      expect(await cell({ still: "../World" })).toContain("is a folder, not a file");
      expect(await cell({ still: "lib:shared/a.png" })).toContain("a library's file can't be named");
      const stills = { ...shots.columns[1], mediaFolder: "Plan.md" };
      expect(await cell({}, { columns: [shots.columns[0], stills] })).toContain("isn't a folder");
      expect(await cell({}, { links: ["Plan.md"] })).toContain("isn't a Flow");
      grants.current = { read: ["Notes"], edit: ["Notes"] };
      expect(await cell({ refs: "../World/Map.md" })).toContain("there's nothing at");
      const whole = { title: "Arrival", still: "still.png", refs: "space:Notes/Plan.md" };
      expect(await invoke(create("Notes/Shots.table.html", shotsWith(whole)))).toMatchObject(staged);
    });
  });

  it("may only wait with it, never in another thread, and an unchanged one is left alone", async () => {
    const { turn, now } = await fixture(setup, {
      ...files,
      "Notes/Old.table.html": shotsWith({ title: "One", still: "long-gone.png" }),
    });
    const write = vi.fn<WriteDocument>(async () => ({ undo: true }));
    await turn(async ({ invoke }) => void (await invoke(create("World/Mark.svg", svg))), { thread: "B" });
    await turn(
      async ({ invoke }) => {
        await invoke(read("Notes/Old.table.html"));
        expect(await invoke(change("Notes/Old.table.html", "<td>long-gone.png", "<td>../World/Mark.svg"))).toEqual({
          kind: "blocked",
          path: "Notes/Old.table.html",
          thread: "B",
          needs: ["World/Mark.svg"],
        });
        expect(await invoke(create("Notes/Mark.svg", svg))).toMatchObject(staged);
      },
      { write: undefined },
    );
    await turn(
      async ({ invoke }) => {
        await invoke(read("Notes/Old.table.html"));
        // Naming a file that waits, the Table waits with it in Editing too.
        const named = await invoke(change("Notes/Old.table.html", "<td></td></tr>", "<td>Mark.svg</td></tr>"));
        expect(named, said(named)).toMatchObject(staged);
      },
      { write },
    );
    expect(write).not.toHaveBeenCalled();
    expect(now("Notes/Old.table.html")).toContain("<td>long-gone.png</td><td>Mark.svg</td>");
  });
});

describe.each(workAreas)("a Flow over what it uses, in $storage", ({ create: setup }) => {
  const shown = (appletPath: string) => flow([{ id: "one", type: "applet", config: { appletPath } }]);
  const node = (text: string) => parseFlowFile(text)?.graph.nodes[0];

  it("records an Applet by its code and what it imports, all the thread can read", async () => {
    const importing = applet({ meta: { name: "One" }, imports: { one: "../World/lib.js" } });
    const { backend, grants, turn, now } = await fixture(setup, { ...files, "Notes/One.applet.html": importing });
    await turn(async ({ invoke }) => {
      expect(await invoke(create("Notes/Show.flow.html", shown("One.applet.html")))).toMatchObject(staged);
      expect(node(now("Notes/Show.flow.html"))).toMatchObject({
        label: "One",
        config: { appletHash: contentHashFor(parseAppletFile(importing).html, [files["World/lib.js"]]) },
      });
      expect(said(await invoke(create("Notes/Gone.flow.html", shown("Gone.applet.html"))))).toContain("unavailable");
      expect(said(await invoke(create("Notes/Not.flow.html", shown("Plan.md"))))).toContain("isn't an Applet");
      const missing = applet({ imports: { one: "gone.js" } });
      expect(said(await invoke(create("Notes/Two.applet.html", missing)))).toContain("isn't there");
      grants.current = { read: ["Notes"], edit: ["Notes"] };
      expect(said(await invoke(create("Notes/Again.flow.html", shown("One.applet.html"))))).toContain("isn't there");
    });
    expect(backend.review(backend.begin(backend.thread("A"))).operations[0].changes[0].needs).toEqual([
      "Notes/One.applet.html",
      "World/lib.js",
    ]);
  });

  it("answers only for the problems a change adds, a copy of an old one among them", async () => {
    const old = shown("Gone.applet.html");
    const { turn, now } = await fixture(setup, { ...files, "Notes/Old.flow.html": old });
    await turn(async ({ invoke }) => {
      await invoke(read("Notes/Old.flow.html"));
      const twice = flow([
        { id: "one", type: "applet", config: { appletPath: "Gone.applet.html" } },
        { id: "two", type: "applet", config: { appletPath: "Gone.applet.html" } },
      ]);
      const whole = (newContent: string): AgentCommand => ({
        name: "propose_edit_file",
        arguments: { path: "Notes/Old.flow.html", newContent },
      });
      expect(said(await invoke(whole(twice)))).toContain("unavailable");
      const beside = flow([
        { id: "one", type: "applet", config: { appletPath: "Gone.applet.html" } },
        { id: "two", type: "prompt", config: { text: "Hello" } },
      ]);
      expect(await invoke(whole(beside))).toMatchObject(staged);
      // The node it couldn't read is as it was.
      expect(node(now("Notes/Old.flow.html"))?.config).toEqual(node(old)?.config);
    });
  });

  it("follows a Table and an Applet changed after it, and says when it no longer fits", async () => {
    const { turn, now, keep } = await fixture(setup, { ...files, "Notes/Dials.applet.html": dials });
    await turn(async ({ invoke }) => {
      await invoke(create("Notes/Shots.table.html", shotsWith({ title: "Arrival" })));
      const story = flow(
        [
          { id: "one", type: "makeObject", config: { tablePath: "Shots.table.html" } },
          { id: "two", type: "applet", config: { appletPath: "Dials.applet.html" } },
          { id: "three", type: "prompt", config: {} },
        ],
        [{ id: "e", source: "two", sourcePort: "tone", target: "three", targetPort: "text" }],
      );
      const made = await invoke(create("Notes/Story.flow.html", story));
      expect(made, said(made)).toMatchObject(staged);
      const header = '        <th data-field="mood" data-type="text">Mood</th>\n      </tr>';
      const wider = await invoke(
        change("Notes/Shots.table.html", "      </tr>\n    </thead>", `${header}\n    </thead>`),
      );
      expect(wider, said(wider)).toMatchObject(staged);
      expect(wider).not.toHaveProperty("unfit");
      const [first] = parseFlowFile(now("Notes/Story.flow.html"))?.graph.nodes ?? [];
      expect((first.config.columns as { id: string }[]).map(({ id }) => id)).toEqual([
        "title",
        "still",
        "refs",
        "mood",
      ]);

      await invoke(read("Notes/Dials.applet.html"));
      const result = await invoke(change("Notes/Dials.applet.html", '"id":"tone"', '"id":"mood"'));
      expect(result, said(result)).toMatchObject({ kind: "staged", unfit: [{ path: "Notes/Story.flow.html" }] });
      assert(result.kind === "staged");
      expect(changeOutcome(result)).toContain('This leaves the Flow "Notes/Story.flow.html"');
      expect(changeOutcome(result)).toContain("tone");
      const back = await invoke(change("Notes/Dials.applet.html", '"id":"mood"', '"id":"tone"'));
      expect(back).toMatchObject(staged);
      expect(back).not.toHaveProperty("unfit");
    });
    expect(await keep()).toMatchObject({ outcome: "kept" });
  });

  it("follows a canvas changed after it", async () => {
    const poster = (...names: string[]) =>
      `<!DOCTYPE html>\n<html data-format="canvas" data-format-version="1.0"><body><ol data-role="layers" data-width="4" data-height="4">${names
        .map(
          (name) =>
            `<li data-id="l_${name}" data-name="${name}" data-kind="text" data-x="0" data-y="0" data-size="12" data-color="#000000">${name}</li>`,
        )
        .join("\n")}</ol></body></html>`;
    const { turn, now, keep } = await fixture(setup, { ...files, "Notes/Poster.canvas.html": poster("title") });
    const layers = () => node(now("Notes/Show.flow.html"))?.config.layers;
    await turn(async ({ invoke }) => {
      const show = flow([{ id: "one", type: "loadCanvas", config: { canvasPath: "Poster.canvas.html" } }]);
      expect(await invoke(create("Notes/Show.flow.html", show))).toMatchObject(staged);
      expect(layers()).toEqual([{ id: "l_title", name: "title", kind: "text" }]);
      await invoke(read("Notes/Poster.canvas.html"));
      const renamed = await invoke(change("Notes/Poster.canvas.html", 'data-name="title"', 'data-name="Heading"'));
      expect(renamed, said(renamed)).toMatchObject(staged);
      expect(layers()).toEqual([{ id: "l_title", name: "Heading", kind: "text" }]);
    });
    expect(await keep()).toMatchObject({ outcome: "kept" });
  });

  it("waits with a folder that waits, and never writes to one only another thread adds", async () => {
    const write = vi.fn<WriteDocument>(async () => ({ undo: true }));
    const { grants, turn, keep, backend } = await fixture(setup);
    const making = (folder: string) => flow([{ id: "one", type: "writeTable", config: { folderPath: folder } }]);
    await turn(
      async ({ invoke }) => {
        expect(await invoke(create("Films/A.md", "A"))).toMatchObject(staged);
      },
      { thread: "B" },
    );
    await turn(
      async ({ invoke }) => {
        const result = await invoke(create("Notes/Make.flow.html", making("../Films/Out")));
        expect(result, said(result)).toMatchObject({ kind: "blocked", thread: "B", needs: ["Films"] });
      },
      { write },
    );
    grants.current = { read: [""], edit: ["Notes"] };
    await turn(async ({ invoke }) => void (await invoke(create("Films/C.md", "C"))), { write });
    grants.current = { read: [""], edit: [""] };
    await turn(
      async ({ invoke }) => {
        const result = await invoke(create("Notes/Make.flow.html", making("../Films/Out")));
        expect(result, said(result)).toMatchObject(staged);
      },
      { write },
    );
    expect(write).not.toHaveBeenCalled();
    // The folder is this thread's to bring whoever else has a file for it.
    await keep();
    expect(backend.kept().stat("Films/A.md")).toBeUndefined();
    expect(backend.kept().stat("Notes/Make.flow.html")?.kind).toBe("file");
  });
});
