import { mkdirSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import sharp from "sharp";
import { assert, describe, expect, it, onTestFinished } from "vitest";
import { findSpaceId, loadGlobalConfig } from "../../src/config/loadConfig.ts";
import { newCanvasHtml } from "../../src/protocol/canvasFile.ts";
import type { MetadataEntry } from "../../src/protocol/types.ts";
import { createDiskCanvasPictureStore } from "../../src/server/canvasPictureStore.ts";
import { type EditorContext, runChatOn } from "../../src/server/chatHandler.ts";
import { fileVersion, type ThumbnailFacts, type ThumbnailStore } from "../../src/server/thumbnailStore.ts";
import { type AgentCommand, type AgentGrants, createAgentHost } from "../../src/server/workArea/agentHost.ts";
import { createAssistantTurn } from "../../src/server/workArea/assistantTurn.ts";
import { readEditorContext, type SandboxEditor } from "../../src/server/workArea/editorContext.ts";
import { createEditorSandbox } from "../../src/server/workArea/editorSandbox.ts";
import { openPrivateMcp } from "../../src/server/workArea/privateMcp.ts";
import { openSandboxBackend } from "../../src/server/workArea/sandboxBackend.ts";
import { openScreen } from "../../src/server/workArea/screen.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";
import { giveSpaceLibraries } from "../support/libraries.ts";
import { pdfOf } from "../support/pdf.ts";
import { type AssistantCall, scriptedAssistant } from "../support/scriptedAssistant.ts";

const CANVAS = "Art/Poster.canvas.html";
const PRIVATE: MetadataEntry[] = [{ key: "visibility", values: ["private"] }];
const read = (path: string) => ({ name: "read_space_file" as const, arguments: { path } });
const look = (path: string) => ({ name: "look_at_image" as const, arguments: { path } });
const replace = (path: string) => ({
  name: "propose_edit_file" as const,
  arguments: { path, newContent: "changed" },
});
const png = (background: string) =>
  sharp({ create: { width: 4, height: 4, channels: 4, background } })
    .png()
    .toBuffer();
const canvas = (layers: { name: string; src: string }[], metadata?: MetadataEntry[]) =>
  newCanvasHtml(
    {
      name: "Poster",
      width: 4,
      height: 4,
      metadata,
      layers: layers.map((layer) => ({ ...layer, x: 0, y: 0, opacity: 1 })),
    },
    CANVAS,
  );
const pixel = async (data: Uint8Array) => [...(await sharp(data).raw().toBuffer()).subarray(0, 3)];

function memoryThumbnails(): ThumbnailStore {
  const kept = new Map<string, { facts: ThumbnailFacts; bytes: Uint8Array | null }>();
  const id = ({ file, version }: { file: string; version: string }) => `${file}\n${version}`;
  return {
    facts: async (key) => kept.get(id(key))?.facts,
    read: async (key) => kept.get(id(key))?.bytes ?? undefined,
    write: async (key, bytes, facts) => {
      kept.set(id(key), { facts, bytes });
    },
    usage: async () => ({ bytes: 0, count: kept.size }),
    clear: async () => kept.clear(),
  };
}

// The thread may read and change Notes alone, so everything in Art is
// reached by being on screen or not at all.
async function fixture(files: Record<string, string | Uint8Array> = {}) {
  const configDir = isolateConfig();
  const root = tempSpace();
  const spaceId = findSpaceId(loadGlobalConfig(), root);
  assert(spaceId);
  const put = (name: string, content: string | Uint8Array) => {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  };
  put("Notes/Plan.md", "kept plan");
  put("Art/sun.png", await png("#ff0000"));
  put(CANVAS, canvas([{ name: "Sun", src: "sun.png" }]));
  for (const [name, content] of Object.entries(files)) put(name, content);
  const backend = await openSandboxBackend({ spaceRoot: root, spaceId });
  const thread = backend.thread("A");
  const sandbox = createEditorSandbox(root);
  assert(sandbox);
  const { assistantViewing } = sandbox;
  const grants: { current?: AgentGrants } = { current: { read: ["Notes"], edit: ["Notes"] } };
  const pictures = {
    thumbnails: memoryThumbnails(),
    canvasPictures: createDiskCanvasPictureStore(tempDir("pragma-agent-canvas-pictures-")),
  };
  const open = (editor: SandboxEditor) => openScreen(root, sandbox, editor, pictures);
  const context = async (editor: SandboxEditor) =>
    (await readEditorContext(backend, thread, () => grants.current, open(editor))).context;

  // Runs `use` as an agent's turn over what `editor` shows.
  async function turn(
    editor: SandboxEditor,
    use: (request: {
      invoke(command: AgentCommand): Promise<unknown>;
      looks: { image: boolean; gallery: boolean };
    }) => Promise<void>,
  ) {
    const screen = open(editor);
    const host = createAgentHost(backend, thread, {
      async run(request) {
        await use(request);
        return { status: "completed" };
      },
    });
    await host.prompt({
      turnId: "turn",
      prompt: "Look.",
      signal: new AbortController().signal,
      screen,
      grants: () => grants.current,
    });
    return screen.looks.sent();
  }

  // The same turn through the built-in assistant's own loop, which reads the
  // whole space.
  async function chat(calls: AssistantCall[], shown: EditorContext, beside?: EditorContext, tabs: string[] = []) {
    const model = scriptedAssistant(calls);
    const signal = new AbortController().signal;
    const response = await runChatOn(model, root, shown, [], "Look.", {
      sandbox: createAssistantTurn({
        backend,
        thread,
        turn: "a".repeat(32),
        signal,
        grants: () => grants.current && { ...grants.current, read: [""] },
        viewing: assistantViewing,
        open,
      }),
      scope: "Notes",
      beside,
      tabs: tabs.map((tab) => ({ path: tab, filePath: path.join(root, tab) })),
      imagesInToolResults: true,
    });
    const last = (call: number) => {
      const message = model.doStreamCalls[call].prompt.at(-1);
      const part = message?.role === "tool" ? message.content[0] : undefined;
      return part?.type === "tool-result" ? part.output : undefined;
    };
    const initial = model.doStreamCalls[0];
    return {
      response,
      last,
      prompt: String(initial.prompt[0].content),
      offered: initial.tools?.map((each) => each.name) ?? [],
    };
  }
  const file = (name: string) => path.join(root, name);
  return { configDir, root, put, file, backend, thread, grants, pictures, open, context, turn, chat };
}

const refused = { kind: "refused", code: "unavailable" };

describe("what is on screen, for a thread in the review sandbox", () => {
  it.each(["focused", "beside"] as const)(
    "reads and sees a canvas %s, and makes a change to one outside its folders wait",
    async (place) => {
      const { chat, file, backend } = await fixture();
      const poster: EditorContext = { view: "canvas", filePath: file(CANVAS) };
      const note: EditorContext = { view: "document", filePath: file("Notes/Plan.md") };
      const kept = backend.kept().readText(CANVAS);
      const moved = { find: 'data-name="Sun"', replace: 'data-name="Star"' };
      assert(kept.includes(moved.find));
      const edit = { name: "propose_edits", arguments: { path: CANVAS, changes: [moved] } };
      const calls = [read(CANVAS), look(CANVAS), edit].map(({ name, arguments: input }) => ({ name, input }));
      const { prompt, offered, last, response } = await (place === "focused"
        ? chat(calls, poster, note)
        : chat(calls, note, poster));
      expect(prompt).toContain(`"${place}":{"kind":"canvas","path":"${CANVAS}"`);
      expect(offered).toContain("look_at_image");
      expect(offered).not.toContain("look_at_gallery");
      expect(last(1)).toMatchObject({ type: "text", value: expect.stringContaining("sun.png") });
      const shown = last(2);
      assert(shown?.type === "content" && shown.value[1]?.type === "file" && shown.value[1].data.type === "data");
      expect(shown.value[0]).toEqual({ type: "text", text: `The canvas \`${CANVAS}\`:` });
      expect(await pixel(shown.value[1].data.data as Uint8Array)).toEqual([255, 0, 0]);
      expect(last(3)).toMatchObject({ value: expect.stringContaining("outside the folders this thread changes") });
      expect(response.lookedAt).toEqual([CANVAS]);
      expect(backend.kept().readText(CANVAS)).toBe(kept);
      expect(backend.working().readText(CANVAS)).toContain(moved.replace);
    },
  );

  it("changes a canvas of its folders, drawing only a file the thread may read", async () => {
    const { chat, turn, grants, backend, put } = await fixture({
      "Notes/Secret.canvas.html": canvas([{ name: "Sun", src: "../Art/sun.png" }], PRIVATE),
    });
    put("Notes/moon.png", await png("#0000ff"));
    grants.current = { read: ["Art"], edit: ["Art"] };
    const change = (find: string, replace: string) => ({
      name: "propose_edits" as const,
      arguments: { path: CANVAS, changes: [{ find, replace }] },
    });
    const moon = change('data-src="sun.png"', 'data-src="../Notes/moon.png"');
    await turn({}, async ({ invoke }) => {
      await invoke(read(CANVAS));
      expect(await invoke(moon)).toMatchObject({
        kind: "refused",
        problems: [expect.stringContaining('can\'t read a file at "Notes/moon.png"')],
      });
      expect(await invoke(change('data-src="sun.png"', 'data-src="sun.png" data-x="2"'))).toMatchObject({
        kind: "staged",
      });
    });
    expect(backend.working().readText(CANVAS)).toContain("left: 2px");
    expect(backend.kept().readText(CANVAS)).toContain("left: 0px");

    // The built-in assistant reads the whole space, so it draws from it.
    const { last } = await chat(
      [
        read(CANVAS),
        change('data-src="sun.png"', 'data-src="../Notes/Secret.canvas.html"'),
        change('data-src="sun.png"', 'data-src="../Notes/gone.png"'),
        moon,
      ].map(({ name, arguments: input }) => ({ name, input })),
      { view: "none" },
    );
    expect(last(2)).toMatchObject({ value: expect.stringContaining("Request refused") });
    expect(last(3)).toMatchObject({ value: expect.stringContaining('can\'t read a file at "Notes/gone.png"') });
    expect(last(4)).toMatchObject({ value: expect.stringContaining("Staged") });
    expect(backend.working().readText(CANVAS)).toContain("../Notes/moon.png");
  });

  it("leaves a locked layer of a canvas as it is, one it locked itself included", async () => {
    const { chat, grants, backend } = await fixture();
    grants.current = { read: ["Art"], edit: ["Art"] };
    const change = (find: string, replace: string) => ({
      name: "propose_edits",
      input: { path: CANVAS, changes: [{ find, replace }] },
    });
    const { last } = await chat(
      [
        { name: "read_space_file", input: { path: CANVAS } },
        change('data-src="sun.png"', 'data-src="sun.png" data-lock="locked"'),
        change('data-lock="locked"', 'data-lock="unlocked"'),
        change('data-lock="locked"', 'data-lock="locked" data-x="2"'),
      ],
      { view: "none" },
    );
    expect(last(2)).toMatchObject({ value: expect.stringContaining("Staged") });
    for (const call of [3, 4]) {
      expect(last(call)).toMatchObject({ value: expect.stringContaining('The layer "Sun" is locked') });
    }
    expect(backend.working().readText(CANVAS)).toContain('data-lock="locked"');
    expect(backend.working().readText(CANVAS)).toContain("left: 0px");
  });

  it("shows a pending canvas as it stands in the review", async () => {
    const { backend, thread, turn, put } = await fixture();
    put("Art/moon.png", await png("#0000ff"));
    await backend.refresh();
    const before = backend.working().stat(CANVAS);
    assert(before);
    await backend.stage(
      { set: backend.begin(thread), turnId: "previous", callId: "canvas" },
      [
        {
          kind: "replace",
          path: CANVAS,
          expected: before.revision,
          content: canvas([{ name: "Moon", src: "moon.png" }]),
        },
      ],
      () => undefined,
    );
    await turn({ focused: CANVAS }, async ({ invoke }) => {
      const result = (await invoke(look(CANVAS))) as { items: { image: { data: Uint8Array } }[] };
      expect(await pixel(result.items[0].image.data)).toEqual([0, 0, 255]);
    });
  });

  it("lets a thread read a file outside its folders only while it's shown, never a tab behind", async () => {
    const { turn, context } = await fixture({ "Art/Brief.md": "the brief", "Art/Other.md": "another" });
    await turn({ focused: "Notes/Plan.md", beside: "Art/Brief.md", tabs: ["Art/Other.md"] }, async ({ invoke }) => {
      expect(await invoke(read("Art/Brief.md"))).toMatchObject({ content: "the brief" });
      expect(await invoke(replace("Art/Brief.md"))).toMatchObject({ kind: "staged", outside: true });
      expect(await invoke(read("Art/Other.md"))).toEqual(refused);
      expect(await invoke({ name: "list_space_files", arguments: { path: "Art" } })).toEqual(refused);
    });
    await turn({ focused: "Notes/Plan.md" }, async ({ invoke, looks }) => {
      expect(await invoke(read("Art/Brief.md"))).toEqual(refused);
      expect(await invoke(look("Art/sun.png"))).toEqual(refused);
      expect(looks).toEqual({ image: false, gallery: false });
    });
    expect(await context({ beside: "Art/Brief.md" })).toContain("outside this thread's folders");
  });

  it("places a selection in instructions only when no other thread has changed them", async () => {
    const { backend, context } = await fixture({ "Notes/AGENTS.md": "Kept rules." });
    const selection = { startLine: 1, startColumn: 1, endLine: 1, endColumn: 5 };
    const shown = () => context({ focused: "Notes/AGENTS.md", selection });
    expect(await shown()).toContain('"selection"');
    const kept = backend.kept().stat("Notes/AGENTS.md");
    assert(kept);
    await backend.stage(
      { set: backend.begin(backend.thread("B")), turnId: "other", callId: "rules" },
      [{ kind: "replace", path: kept.path, expected: kept.revision, content: "Rule changes." }],
      () => undefined,
    );
    const told = await shown();
    expect(told).not.toContain('"selection"');
    expect(told).toContain("Another thread's changes to it wait for the user");
  });

  it("names every kind of file, and says what it can't see into", async () => {
    const { context, turn } = await fixture({
      "Notes/Cast.class.html": "<html>class source</html>",
      "Notes/Game.applet.html": "<html>applet source</html>",
      "Notes/Logo.svg": "<svg/>",
      "Notes/Clip.mp4": "clip",
      "Notes/Song.mp3": "song",
      "Notes/Paper.pdf": "pdf",
    });
    const kinds = { Cast: "Class", Game: "Applet", Logo: "vector image" };
    const files = ["Notes/Cast.class.html", "Notes/Game.applet.html", "Notes/Logo.svg"];
    for (const [at, kind] of Object.values(kinds).entries()) {
      const told = await context({ focused: files[at] });
      expect(told).toContain(`"focused":{"kind":"${kind}","path":"${files[at]}"`);
      expect(told).not.toContain("can't change it");
      await turn({ focused: files[at] }, async ({ invoke }) => {
        expect(await invoke(read(files[at]))).toMatchObject({ kind: "read" });
      });
    }
    for (const [name, kind] of Object.entries({ "Clip.mp4": "video", "Song.mp3": "audio file", "Paper.pdf": "PDF" })) {
      expect(await context({ focused: `Notes/${name}` })).toContain(
        `{"kind":"${kind}","path":"Notes/${name}","note":"You can't see or read what it holds."}`,
      );
    }
  });

  it("lets built-in chat read a page on demand only while the PDF is focused", async () => {
    const { chat, file, grants } = await fixture({ "Art/Terms.pdf": pdfOf([["Clause one"], ["Clause two"]]) });
    const pdf: EditorContext = { view: "pdf", filePath: file("Art/Terms.pdf") };
    const note: EditorContext = { view: "document", filePath: file("Notes/Plan.md") };
    const beside = await chat([], note, pdf);
    expect(beside.offered).not.toContain("read_current_pdf");
    expect(beside.prompt).not.toContain("read_current_pdf");

    const revoke = () => {
      grants.current = undefined;
    };
    const { offered, prompt, last } = await chat(
      [
        { name: "read_current_pdf", input: { page: 2 } },
        { name: "read_current_pdf", input: { page: 1 }, before: revoke },
      ],
      pdf,
      note,
    );
    expect(offered).toContain("read_current_pdf");
    expect(prompt).toContain("read_current_pdf");
    expect(prompt).not.toContain("Clause");
    expect(last(1)).toMatchObject({ type: "json", value: { text: expect.stringContaining("Clause two") } });
    expect(last(2)).toMatchObject({ type: "text", value: expect.stringContaining("Request refused (denied)") });
    expect(JSON.stringify([last(1), last(2)])).not.toContain("Clause one");
  });

  it("keeps a private file out of every answer", async () => {
    const { context, turn, backend, thread } = await fixture({
      "Art/Secret.canvas.html": canvas([{ name: "Sun", src: "sun.png" }], PRIVATE),
      "Art/Diary.md": "---\nvisibility: private\n---\nmine",
    });
    // Clearing the mark in the review leaves the kept file as private as it was.
    const before = backend.working().stat("Art/Secret.canvas.html");
    assert(before);
    const set = backend.begin(thread);
    const content = canvas([{ name: "Sun", src: "sun.png" }]);
    await backend.stage(
      { set, turnId: "previous", callId: "canvas" },
      [{ kind: "replace", path: "Art/Secret.canvas.html", expected: before.revision, content }],
      () => undefined,
    );
    for (const focused of ["Art/Secret.canvas.html", "Art/Diary.md"]) {
      expect(await context({ focused, tabs: [focused] })).toBeUndefined();
      const sent = await turn({ focused, beside: "Art" }, async ({ invoke }) => {
        expect(await invoke(read(focused))).toEqual(refused);
        expect(await invoke(look(focused))).toEqual(refused);
      });
      expect(sent.lookedAt).toBeUndefined();
    }
    const gallery = await context({ focused: "Art" });
    expect(gallery).toContain('"entries":["Poster.canvas.html","sun.png"]');
  });

  it("holds a library to what it lets the assistant see", async () => {
    const { configDir, root, context, turn, put } = await fixture();
    const [open, shut] = [tempDir("pragma-library-open-"), tempDir("pragma-library-shut-")];
    writeFileSync(path.join(open, "Bible.md"), "the bible");
    writeFileSync(path.join(open, "Mine.md"), "---\nvisibility: private\n---\nmine");
    for (const folder of [open, shut]) writeFileSync(path.join(folder, "still.png"), await png("#00ff00"));
    writeFileSync(path.join(shut, "Bible.md"), "shut bible");
    const libraries = (assistant?: "read-only") =>
      giveSpaceLibraries(configDir, root, [
        { id: "open", label: "Open", path: open, access: "read-write", assistant },
        { id: "shut", label: "Shut", path: shut, access: "read-write" },
      ]);
    libraries("read-only");
    expect(
      await context({ focused: "lib:open/Bible.md", tabs: ["lib:shut/Bible.md", "lib:open/still.png"] }),
    ).toContain('"openTabs":["lib:open/still.png"]');
    expect(await context({ focused: "lib:shut/Bible.md", beside: "lib:open/Mine.md" })).toBeUndefined();
    await turn({ focused: "lib:open/Bible.md", beside: "lib:open/still.png" }, async ({ invoke }) => {
      expect(await invoke(read("lib:open/Bible.md"))).toMatchObject({ content: "the bible" });
      expect(await invoke(look("lib:open/still.png"))).toMatchObject({ kind: "pictures" });
      expect(await invoke(replace("lib:open/Bible.md"))).toMatchObject({ kind: "refused" });
      expect(await invoke(read("lib:open/Mine.md"))).toEqual(refused);
      // Closed while the turn runs.
      libraries();
      expect(await invoke(read("lib:open/Bible.md"))).toEqual(refused);
      expect(await invoke(look("lib:open/still.png"))).toEqual(refused);
    });
    await turn({ focused: "lib:shut/Bible.md", beside: "lib:shut/still.png" }, async ({ invoke }) => {
      expect(await invoke(read("lib:shut/Bible.md"))).toEqual(refused);
      expect(await invoke(look("lib:shut/still.png"))).toEqual(refused);
    });
    put(CANVAS, canvas([{ name: "Still", src: "lib:shut/still.png" }]));
    const sent = await turn({ focused: CANVAS }, async ({ invoke }) => {
      expect(await invoke(look(CANVAS))).toMatchObject({
        kind: "refused",
        problems: [expect.stringContaining("draws from a library the assistant can't see")],
      });
    });
    expect(sent.lookedAt).toBeUndefined();
  });

  it("looks at a gallery's pictures in either group, numbered as its listing", async () => {
    const { chat, file, pictures, root } = await fixture({
      "Art/Diary.md": "---\nvisibility: private\n---\nmine",
      "Art/deep/far.png": await png("#ffffff"),
    });
    await pictures.thumbnails.write(
      { root, file: file("Art/sun.png"), version: fileVersion(await stat(file("Art/sun.png"))) },
      await sharp(await png("#ff0000"))
        .webp()
        .toBuffer(),
      { width: 4, height: 4 },
    );
    const { prompt, offered, last, response } = await chat(
      [
        { name: "look_at_gallery", input: {} },
        { name: "look_at_image", input: { path: "Art/sun.png" } },
        { name: "look_at_image", input: { path: "Art/deep/far.png" } },
      ],
      { view: "document", filePath: file("Notes/Plan.md") },
      { view: "folder", dirPath: file("Art") },
    );
    expect(prompt).toContain('"entries":["deep/","Poster.canvas.html","sun.png"]');
    expect(offered).toEqual(expect.arrayContaining(["look_at_image", "look_at_gallery"]));
    expect(JSON.stringify(last(1))).toContain("3. `Art/sun.png`: image, 4 × 4");
    expect(last(2)).toMatchObject({ type: "content", value: [expect.anything(), { mediaType: "image/png" }] });
    expect(last(3)?.type).toBe("error-text");
    expect(response.lookedAtGallery).toEqual({ folder: "Art", images: 1 });
    expect(response.lookedAt).toEqual(["Art/sun.png"]);
  });

  it("names the tabs behind, for the built-in assistant to read wherever they are", async () => {
    const { chat, file } = await fixture({
      "Art/Brief.md": "the brief",
      "Notes/Diary.md": "---\nvisibility: private\n---\nmine",
      "Notes/Cast.class.html": "<html></html>",
    });
    const { prompt, last } = await chat(
      [read("Notes/Cast.class.html"), read("Art/Brief.md")].map(({ name, arguments: input }) => ({ name, input })),
      { view: "document", filePath: file("Notes/Plan.md") },
      undefined,
      ["Notes/Cast.class.html", "Notes/Diary.md", "Art/Brief.md", "Notes/Gone.md", "Art"],
    );
    expect(prompt).toContain(
      '"openTabs":[{"path":"Notes/Cast.class.html","link":"[[Notes/Cast.class.html]]"},' +
        '{"path":"Art/Brief.md","link":"[[Art/Brief]]"},{"path":"Art/","link":"[[Art/]]"}]',
    );
    expect(last(1)).toMatchObject({ value: expect.stringContaining("<html></html>") });
    expect(last(2)).toMatchObject({ value: expect.stringContaining("the brief") });
  });

  it("hands an agent the looks as image content, and a library's path only while it's on screen", async () => {
    const { configDir, root, open, backend, thread, grants } = await fixture();
    const library = tempDir("pragma-library-mcp-");
    writeFileSync(path.join(library, "Bible.md"), "the bible");
    writeFileSync(path.join(library, "Other.md"), "another");
    giveSpaceLibraries(configDir, root, [
      { id: "shelf", label: "Shelf", path: library, access: "read-only", assistant: "read-only" },
    ]);
    const screen = open({ focused: CANVAS, beside: "lib:shelf/Bible.md" });
    const host = createAgentHost(backend, thread, {
      async run(request) {
        const connection = await openPrivateMcp(request, request.writable);
        onTestFinished(connection.close);
        expect(Object.keys(connection.inputs)).toContain("look_at_image");
        expect(Object.keys(connection.inputs)).not.toContain("look_at_gallery");
        const client = new Client({ name: "test", version: "1" });
        onTestFinished(() => client.close());
        const headers = Object.fromEntries(connection.server.headers.map(({ name, value }) => [name, value]));
        const url = new URL(connection.server.url);
        await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
        const shown = await client.callTool(look(CANVAS));
        assert(Array.isArray(shown.content));
        expect(shown.content[1]).toMatchObject({ type: "image", mimeType: "image/png" });
        expect(await pixel(Buffer.from(shown.content[1].data, "base64"))).toEqual([255, 0, 0]);
        expect(JSON.stringify(await client.callTool(read("lib:shelf/Bible.md")))).toContain("the bible");
        for (const command of [read("lib:shelf/Other.md"), replace("lib:shelf/Bible.md"), look("Art/sun.png")])
          expect((await client.callTool(command)).isError).toBe(true);
        return { status: "completed" };
      },
    });
    await host.prompt({
      turnId: "turn",
      prompt: "Look.",
      signal: new AbortController().signal,
      screen,
      grants: () => grants.current,
    });
    expect(screen.looks.sent().lookedAt).toEqual([CANVAS]);
  });
});
