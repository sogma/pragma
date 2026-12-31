import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bundled } from "../../src/config/bundled.ts";
import { loadGlobalConfig, rememberSpace, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import { agentModelRef } from "../../src/protocol/agentSetup.ts";
import { serializeClassFile } from "../../src/protocol/classHtml.ts";
import { capabilityDigest } from "../../src/protocol/flowFile.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { IMAGE_REFERENCES_MAX } from "../../src/protocol/flowNodes.ts";
import { parseRootedPath } from "../../src/protocol/rootedPath.ts";
import { parseTableFile } from "../../src/protocol/tableFile.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import { formatDateTimeWithOffset } from "../../src/protocol/types.ts";
import { classRows } from "../../src/server/classRows.ts";
import {
  type AgentFlowCompletion,
  declaresCapability,
  FlowRequestError,
  findReadCapability,
  performFlowAddRow,
  performFlowAddToNote,
  performFlowClassRows,
  performFlowGenerate,
  performFlowMatchDocuments,
  performFlowRead,
  performFlowUpdateRow,
  performFlowWrite,
  performFlowWriteTable,
  readFlowDocument,
  readFlowTarget,
} from "../../src/server/flowAccess.ts";
import { grantCapability, revokeCapability } from "../../src/server/grants.ts";
import { readFlowFile } from "../../src/server/readFlowFile.ts";
import { PathAccessError } from "../../src/server/rootedFiles.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";
import { giveSpaceLibraries } from "../support/libraries.ts";
import { canLockFolders } from "../support/lockedFolder.ts";
import { isoVideo, trackHeader } from "../support/videoFixtures.ts";
import { wavBytes } from "../support/wavFile.ts";

const manifestScript = (manifest: object) =>
  `<script type="application/json" data-role="manifest">${JSON.stringify(manifest)}</script>`;

const APPLET = `<!DOCTYPE html><html><head>${manifestScript({ id: "applet_a", version: "1.0" })}</head><body></body></html>`;

const FLOW = `<!DOCTYPE html><html data-format="flow" data-format-version="1.0" data-id="flow_f"><head><script type="application/json" data-role="graph">${JSON.stringify(
  {
    nodes: [
      { id: "n1", type: "loadFolderNote", position: { x: 0, y: 0 }, config: { folderPath: "notes", notePath: "" } },
      { id: "n2", type: "generateText", position: { x: 0, y: 0 }, config: {} },
      { id: "n3", type: "writeNote", position: { x: 0, y: 0 }, config: { notePath: "out.md" } },
    ],
    edges: [],
  },
)}</script></head><body></body></html>`;

const LIBRARY_FLOW = `<!DOCTYPE html><html data-format="flow" data-format-version="1.0" data-id="flow_lib"><head><script type="application/json" data-role="graph">${JSON.stringify(
  {
    nodes: [
      {
        id: "n1",
        type: "loadImage",
        position: { x: 0, y: 0 },
        config: { imagePath: "lib:footage/sunset.png" },
      },
    ],
    edges: [],
  },
)}</script></head><body></body></html>`;

const TABLE = readFileSync(path.join(bundled.space, "projects/getting-started/writing-prompts.table.html"), "utf8");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// A 1920x1080 clip, five seconds long at 25 frames a second.
const CLIP = isoVideo({ tkhd: trackHeader(1920, 1080), movie: [600, 3000] });
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

let space: string;
let library: string;
let configDir: string;

beforeEach(() => {
  space = tempDir("pragma-access-");
  library = tempDir("pragma-access-library-");
  // A library's folder sits in the config, so this points PRAGMA_CONFIG_DIR
  // at a throwaway directory rather than reading the developer's own.
  configDir = isolateConfig();
  giveSpaceLibraries(configDir, space, [{ id: "footage", label: "Footage", path: library, access: "read-only" }]);
  writeFileSync(path.join(library, "sunset.png"), PNG);
  writeFileSync(path.join(library, "notes.md"), "# In the library\n");
  writeFileSync(path.join(space, "lib.flow.html"), LIBRARY_FLOW);
  writeFileSync(path.join(space, "a.applet.html"), APPLET);
  writeFileSync(path.join(space, "f.flow.html"), FLOW);
  writeFileSync(path.join(space, "t.table.html"), TABLE);
  writeFileSync(path.join(space, "p.png"), PNG);
  mkdirSync(path.join(space, "notes"));
  writeFileSync(path.join(space, "notes", "a.md"), "# A\n");
});

async function statusOf(promise: Promise<unknown>): Promise<number | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error instanceof FlowRequestError ? error.status : undefined;
  }
}

describe("Flow access documents", () => {
  // A flow's capabilities come from its graph, and so does the hash its
  // grants pin to — the capability digest, not the raw file.
  it("resolves a flow to its grant subject and declared keys", async () => {
    const flow = await readFlowDocument(space, "flow", "f.flow.html");
    expect(flow.subject).toEqual({
      path: "f.flow.html",
      contentHash: capabilityDigest((await readFlowFile(path.join(space, "f.flow.html"))).graph),
    });
    expect(flow.capabilities.map((c) => c.key).sort()).toEqual([
      "generateText",
      "readFile:space:notes",
      "writeDocument:space:out.md",
    ]);
    expect(flow.label).toBe("This flow");
  });

  // An Applet declares nothing, so no request is ever made for one.
  it("refuses an unknown kind, an Applet, a missing path, and a kind the path doesn't match", async () => {
    expect(await statusOf(readFlowDocument(space, "widget", "f.flow.html"))).toBe(400);
    expect(await statusOf(readFlowDocument(space, "applet", "a.applet.html"))).toBe(400);
    expect(await statusOf(readFlowDocument(space, "flow", undefined))).toBe(400);
    expect(await statusOf(readFlowDocument(space, "flow", "a.applet.html"))).toBe(400);
  });

  it("a read matches the exact declared path, or a declared folder's direct children", async () => {
    const flow = await readFlowDocument(space, "flow", "f.flow.html");
    const find = (target: string) => findReadCapability(flow, parseRootedPath(target));
    expect(find("notes/b.md")?.key).toBe("readFile:space:notes");
    expect(find("notes/deep/c.md")).toBeUndefined(); // flat containment only
    expect(find("out.md")).toBeUndefined(); // a writeDocument is not a read
  });

  it("a read comes back parsed by the target's kind", async () => {
    const table = await readFlowTarget(space, "t.table.html");
    expect(table.kind).toBe("table");
    if (table.kind === "table") expect(table.columns.length).toBeGreaterThan(0);

    expect(await readFlowTarget(space, "p.png")).toMatchObject({ kind: "image", digest: sha256(PNG) });

    expect(await readFlowTarget(space, "notes/a.md")).toEqual({ kind: "text", content: "# A\n" });
  });

  // A clip goes on by reference (docs/flow.md's Ports and types): its bytes
  // are read only by whoever sends them.
  it("reads a clip as its facts and digest, never its bytes", async () => {
    writeFileSync(path.join(space, "clip.mp4"), CLIP);
    expect(await readFlowTarget(space, "clip.mp4")).toEqual({
      kind: "video",
      mediaType: "video/mp4",
      digest: sha256(CLIP),
      width: 1920,
      height: 1080,
      duration: 5,
      frameRate: 25,
      variableFrameRate: false,
    });
  });

  it("fails a clip whose header can't be read, naming it", async () => {
    writeFileSync(path.join(space, "broken.mp4"), Buffer.from("not a clip at all"));
    await expect(readFlowTarget(space, "broken.mp4")).rejects.toThrow(/"broken\.mp4": Could not read/);
    expect(await statusOf(readFlowTarget(space, "broken.mp4"))).toBe(400);
  });

  it("reads a sound as its digest and length, from either root, and one with no readable header by its digest", async () => {
    const song = wavBytes(8000, 1, 12_000);
    const read = { kind: "audio", mediaType: "audio/wav", digest: sha256(song), duration: 1.5 };
    writeFileSync(path.join(space, "song.wav"), song);
    writeFileSync(path.join(library, "song.wav"), song);
    expect(await readFlowTarget(space, "song.wav")).toEqual(read);
    expect(await readFlowTarget(space, "lib:footage/song.wav")).toEqual(read);

    const noise = Buffer.from("not a sound at all");
    writeFileSync(path.join(space, "noise.mp3"), noise);
    expect(await readFlowTarget(space, "noise.mp3")).toEqual({
      kind: "audio",
      mediaType: "audio/mpeg",
      digest: sha256(noise),
      duration: null,
    });
  });

  // A vector image is not a raster image (protocol.md): it reads as the text it is.
  it("reads a vector image as text, and refuses one in a library", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"/>';
    writeFileSync(path.join(space, "logo.svg"), svg);
    writeFileSync(path.join(library, "logo.svg"), svg);
    expect(await readFlowTarget(space, "logo.svg")).toEqual({ kind: "text", content: svg });
    await expect(readFlowTarget(space, "lib:footage/logo.svg")).rejects.toThrow(/Only raster images/);
  });

  it("a missing target is a 404 naming the stored path, not the disk's", async () => {
    for (const [target, noun] of [
      ["notes/gone.md", "file"],
      ["gone.png", "file"],
      ["gone.table.html", "table"],
    ]) {
      await expect(readFlowTarget(space, target)).rejects.toThrow(`No ${noun} at "${target}"`);
      expect(await statusOf(readFlowTarget(space, target))).toBe(404);
    }
  });

  // Only a file that isn't there fails a read: a blank one is a new document,
  // and one this build can't parse still reads as empty.
  it("a blank or unparseable Table reads as an empty one", async () => {
    writeFileSync(path.join(space, "blank.table.html"), "");
    writeFileSync(path.join(space, "junk.table.html"), "<p>not a table</p>");
    expect(await readFlowTarget(space, "blank.table.html")).toEqual({ kind: "table", columns: [], rows: [] });
    expect(await readFlowTarget(space, "junk.table.html")).toEqual({ kind: "table", columns: [], rows: [] });
  });

  // What a Flow reads can go on to a model, through its Generate nodes.
  it("refuses a private Table, as it refuses a private note", async () => {
    const block = '<dl data-role="metadata"><dt>visibility</dt><dd>private</dd></dl>';
    writeFileSync(path.join(space, "secret.table.html"), `<html data-format="table"><body>${block}</body></html>`);
    writeFileSync(path.join(space, "secret.md"), "---\nvisibility: private\n---\nhidden\n");
    for (const target of ["secret.table.html", "secret.md"]) {
      await expect(readFlowTarget(space, target)).rejects.toThrow(/visibility: private/);
    }
  });

  it("a write needs the target declared and granted, then writes the content as given", async () => {
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), space));
    const flow = await readFlowDocument(space, "flow", "f.flow.html");
    expect(await statusOf(performFlowWrite(space, flow, "notes/a.md", "x"))).toBe(400);
    expect(await statusOf(performFlowWrite(space, flow, "out.md", "x"))).toBe(403);

    await grantCapability(space, flow.subject, "writeDocument:space:out.md");
    await performFlowWrite(space, flow, "out.md", "# Out\n\nWritten.\n");
    expect(readFileSync(path.join(space, "out.md"), "utf8")).toBe("# Out\n\nWritten.\n");
  });
});

describe("reading a library", () => {
  it("derives a readFile key on the library's address from a Load Image node pointing at a library", async () => {
    const flow = await readFlowDocument(space, "flow", "lib.flow.html");
    expect(flow.capabilities.map((c) => c.key)).toEqual(["readFile:lib:footage/sunset.png"]);
  });

  it("matches that declaration by its address, root included", async () => {
    const flow = await readFlowDocument(space, "flow", "lib.flow.html");
    const find = (target: string) => findReadCapability(flow, parseRootedPath(target));
    expect(find("lib:footage/sunset.png")?.key).toBe("readFile:lib:footage/sunset.png");
    // The same filename without the prefix is a different file in a
    // different root, and must not ride in on the library's grant.
    expect(find("sunset.png")).toBeUndefined();
  });

  it("reads the image out of the library's own root, not a space folder named after the prefix", async () => {
    expect(await readFlowTarget(space, "lib:footage/sunset.png")).toEqual({
      kind: "image",
      mediaType: "image/png",
      digest: sha256(PNG),
      size: PNG.byteLength,
      width: null,
      height: null,
    });
  });

  it("reads a clip out of a library, as Load Video may name one", async () => {
    writeFileSync(path.join(library, "take.mov"), CLIP);
    expect(await readFlowTarget(space, "lib:footage/take.mov")).toMatchObject({
      kind: "video",
      mediaType: "video/quicktime",
      digest: sha256(CLIP),
    });
  });

  it("reads a LUT from either root by its digest alone, its text never handed over", async () => {
    const cube = "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n";
    writeFileSync(path.join(library, "teal.cube"), cube);
    writeFileSync(path.join(space, "teal.cube"), cube);
    const read = { kind: "lut", digest: sha256(Buffer.from(cube)) };
    expect(await readFlowTarget(space, "lib:footage/teal.cube")).toEqual(read);
    expect(await readFlowTarget(space, "teal.cube")).toEqual(read);
  });

  it("says why a LUT can't be used as it is read, before anything is drawn with it", async () => {
    writeFileSync(path.join(space, "curve.cube"), "LUT_1D_SIZE 2\n0 0 0\n1 1 1\n");
    await expect(readFlowTarget(space, "curve.cube")).rejects.toThrow('"curve.cube": This is a 1D LUT');
    expect(await statusOf(readFlowTarget(space, "curve.cube"))).toBe(400);
  });

  it("refuses a library path that isn't an image, rather than reading it as text", async () => {
    await expect(readFlowTarget(space, "lib:footage/notes.md")).rejects.toThrow(/Only raster images/);
  });

  it("refuses a library nobody registered, and a path escaping the one that is", async () => {
    await expect(readFlowTarget(space, "lib:missing/x.png")).rejects.toBeInstanceOf(PathAccessError);
    await expect(readFlowTarget(space, "lib:footage/../x.png")).rejects.toThrow();
  });
});

describe("Antigravity text generation", () => {
  const model = agentModelRef("antigravity", "gemini-pro");
  const signal = new AbortController().signal;

  it("requires its own grant before dispatch and rechecks a queued call's inherited default", async () => {
    const doc = await readFlowDocument(space, "flow", "f.flow.html");
    const request = { instruction: "Describe winter", expectedDefault: model };
    const complete = vi.fn<AgentFlowCompletion>(async ({ authorize }) => {
      saveGlobalConfig({ ...loadGlobalConfig(), defaultTextModel: agentModelRef("codex", "gpt") });
      await authorize();
      return "unreachable";
    });
    const generate = () => performFlowGenerate(space, doc, request, signal, () => complete);
    saveGlobalConfig({ ...loadGlobalConfig(), defaultTextModel: model });
    await grantCapability(space, doc.subject, "generateText");
    await grantCapability(space, doc.subject, "useCodex");
    await expect(generate()).rejects.toThrow("useAntigravity");
    expect(complete).not.toHaveBeenCalled();
    await grantCapability(space, doc.subject, "useAntigravity");
    await expect(generate()).rejects.toMatchObject({ status: 409 });
    expect(complete).toHaveBeenCalledOnce();
    expect(complete.mock.calls[0][0].model).toBe("gemini-pro");
  });
});

describe.each([
  ["claude-subscription", "opus", "useClaudeCode", 32],
  ["antigravity", "gemini-pro", "useAntigravity", 30],
] as const)("%s image references", (agent, id, grant, limit) => {
  const model = agentModelRef(agent, id);
  const signal = new AbortController().signal;
  const request = { instruction: "Compare @image_2 and @image_10 in {{scene}}", model, values: { scene: "winter" } };
  async function png(background: string) {
    const bytes = await sharp({ create: { width: 1, height: 1, channels: 3, background } })
      .png()
      .toBuffer();
    return { mediaType: "image/png", data: bytes.toString("base64") };
  }
  async function grantedFlow() {
    const file = serializeFlowFile({
      version: "1.0",
      name: "Images",
      graph: {
        nodes: [{ id: "gen", type: "generateText", position: { x: 0, y: 0 }, config: { model } }],
        edges: [],
      },
    });
    writeFileSync(path.join(space, "images.flow.html"), file);
    const doc = await readFlowDocument(space, "flow", "images.flow.html");
    await grantCapability(space, doc.subject, "generateText");
    await grantCapability(space, doc.subject, grant);
    return doc;
  }

  it("orders sparse image labels numerically and keeps bytes and paths out of the prompt text", async () => {
    const doc = await grantedFlow();
    const red = await png("red");
    const blue = await png("blue");
    const images = { image_10: blue, image_2: { ...red, label: "ignored", path: "private.png" } };
    const complete: AgentFlowCompletion = async ({ authorize, prompt, images }) => {
      await authorize();
      expect(prompt).toContain("@image_2: (see attached image)\n@image_10: (see attached image)");
      expect(prompt).toContain("Compare @image_2 and @image_10 in winter");
      expect(prompt).not.toContain(red.data);
      expect(prompt).not.toContain("private.png");
      expect(images).toEqual([
        { label: "@image_2", ...red },
        { label: "@image_10", ...blue },
      ]);
      return " @image_2 ";
    };
    expect(await performFlowGenerate(space, doc, { ...request, images }, signal, () => complete)).toEqual({
      reply: "@image_2",
      model,
    });
  });

  it("rejects unknown and out-of-range pins, bad images and excessive payloads before launch", async () => {
    const doc = await grantedFlow();
    const valid = await png("red");
    const complete = vi.fn<AgentFlowCompletion>();
    const invalid: Record<string, typeof valid>[] = [
      { arbitrary: valid },
      { [`image_${IMAGE_REFERENCES_MAX + 1}`]: valid },
      { image_2: { ...valid, data: "https://example.com/img.png" } },
      { image_2: { ...valid, data: "AA==" } },
      { image_2: { ...valid, mediaType: "image/jpeg" } },
    ];
    for (const images of invalid) {
      expect(await statusOf(performFlowGenerate(space, doc, { ...request, images }, signal, () => complete))).toBe(400);
    }
    const large = { ...valid, data: "A".repeat((limit === 30 ? 21 : 24) * 1024 * 1024) };
    const images = { image_2: large, image_10: large };
    await expect(performFlowGenerate(space, doc, { ...request, images }, signal, () => complete)).rejects.toThrow(
      `${limit} MB`,
    );
    expect(complete).not.toHaveBeenCalled();
  });
});

describe("adding a row", () => {
  // A Flow in a folder of its own, naming one Table by its address, as a
  // drag does, and one by its bare name beside the Flow, as a hand edit can.
  const ROW_FLOW = serializeFlowFile({
    version: "1.0",
    name: "Rows",
    graph: {
      nodes: [
        { id: "a", type: "addRow", position: { x: 0, y: 0 }, config: { tablePath: "space:renders/log.table.html" } },
        { id: "b", type: "addRow", position: { x: 0, y: 0 }, config: { tablePath: "beside.table.html" } },
      ],
      edges: [],
    },
  });
  const LOG = serializeTableFile({
    version: "1.0",
    name: "Log",
    metadata: [
      { key: "created", values: ["2026-01-01"] },
      { key: "modified", values: ["2026-01-02"] },
    ],
    columns: [
      { id: "prompt", label: "Prompt", type: "text" },
      { id: "image", label: "Image", type: "media" },
      { id: "keep", label: "Keep", type: "checkbox" },
      { id: "status", label: "Status", type: "select", options: ["Draft", "Final"] },
      { id: "added", label: "Added", type: "datetime", default: "now" },
      { id: "due", label: "Due", type: "datetime" },
    ],
    rows: [{ values: { prompt: "first", image: "", keep: "false", status: "Final", added: "", due: "" } }],
  });
  const logPath = () => path.join(space, "renders", "log.table.html");

  beforeEach(async () => {
    mkdirSync(path.join(space, "projects"));
    mkdirSync(path.join(space, "renders"));
    writeFileSync(path.join(space, "projects", "rows.flow.html"), ROW_FLOW);
    writeFileSync(logPath(), LOG);
    writeFileSync(path.join(space, "projects", "beside.table.html"), LOG);
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), space));
    const flow = await readFlowDocument(space, "flow", "projects/rows.flow.html");
    await grantCapability(space, flow.subject, "writeDocument:space:renders/log.table.html");
    await grantCapability(space, flow.subject, "writeDocument:space:projects/beside.table.html");
  });

  const rowFlow = () => readFlowDocument(space, "flow", "projects/rows.flow.html");
  // The last row line, its id set aside: the id a new row gets is checked on
  // its own.
  const lastRow = () =>
    readFileSync(logPath(), "utf8")
      .match(/<tr[^>]*><td>.*<\/tr>/g)
      ?.at(-1)
      ?.replace(/^<tr data-id="r_[0-9a-f]{8}">/, "<tr>");

  it("needs the Table declared and granted", async () => {
    const flow = await readFlowDocument(space, "flow", "f.flow.html");
    expect(await statusOf(performFlowAddRow(space, flow, "space:renders/log.table.html", {}))).toBe(400);
    await grantCapability(space, flow.subject, "writeDocument:space:out.md");
    // Declared, but a note: a row needs a Table.
    expect(await statusOf(performFlowAddRow(space, flow, "out.md", {}))).toBe(400);

    const fresh = await rowFlow();
    writeFileSync(
      path.join(space, "projects", "rows.flow.html"),
      ROW_FLOW.replace('"tablePath": "beside.table.html"', '"tablePath": "other.table.html"'),
    );
    const changed = await rowFlow();
    expect(changed.subject.contentHash).not.toBe(fresh.subject.contentHash);
    expect(await statusOf(performFlowAddRow(space, changed, "space:renders/log.table.html", {}))).toBe(403);
  });

  it("fills a column given nothing as a new row: the time added where asked, a select's first option, no tick", async () => {
    vi.useFakeTimers({ now: new Date(2026, 9, 7, 12, 32, 5, 250), toFake: ["Date"] });
    try {
      const result = await performFlowAddRow(space, await rowFlow(), "space:renders/log.table.html", {
        prompt: "a red door",
      });
      expect(result).toEqual({ path: "renders/log.table.html" });
      expect(lastRow()).toBe(
        `<tr><td>a red door</td><td></td><td>false</td><td>Draft</td><td>${formatDateTimeWithOffset(new Date(2026, 9, 7, 12, 32, 5))}</td><td></td></tr>`,
      );
      const written = readFileSync(logPath(), "utf8");
      expect(written).toContain("<dt>created</dt><dd>2026-01-01</dd>");
      expect(written).toContain("<dt>modified</dt><dd>2026-10-07</dd>");
    } finally {
      vi.useRealTimers();
    }
  });

  // A diff of the append is one row wide: everything else is re-serialized
  // byte for byte.
  it("leaves the rest of the Table as it was", async () => {
    await performFlowAddRow(space, await rowFlow(), "space:renders/log.table.html", { prompt: "second" });
    const before = LOG.split("\n").filter((line) => !line.includes("<dd>2026-01-02</dd>"));
    const after = readFileSync(logPath(), "utf8").split("\n");
    expect(after.filter((line) => !before.includes(line))).toEqual([
      expect.stringContaining("<dt>modified</dt>"),
      expect.stringContaining("<td>second</td>"),
    ]);
  });

  // A Flow names a file from its own folder, a media cell from the Table's.
  it("re-spells a media path from the Table's folder, and a library's as it is", async () => {
    const add = async (image: string) => {
      await performFlowAddRow(space, await rowFlow(), "space:renders/log.table.html", { image });
      return lastRow()?.split("</td><td>")[1];
    };
    expect(await add("space:renders/red-door-1a2b3c.png")).toBe("red-door-1a2b3c.png");
    expect(await add("../renders/red-door-1a2b3c.png")).toBe("red-door-1a2b3c.png");
    expect(await add("door.png")).toBe("../projects/door.png");
    expect(await add("lib:footage/sunset.png")).toBe("lib:footage/sunset.png");
    expect(await add("")).toBe("");
    expect(
      await statusOf(performFlowAddRow(space, await rowFlow(), "space:renders/log.table.html", { image: "x:y/z.png" })),
    ).toBe(400);
  });

  it("writes a path cell from the Table's folder by the scope rule, a folder keeping its slash", async () => {
    const refs = path.join(space, "renders", "refs.table.html");
    writeFileSync(
      refs,
      serializeTableFile({ version: "1.0", columns: [{ id: "ref", label: "Ref", type: "path" }], rows: [] }),
    );
    writeFileSync(
      path.join(space, "projects", "refs.flow.html"),
      serializeFlowFile({
        version: "1.0",
        name: "Refs",
        graph: {
          nodes: [
            {
              id: "a",
              type: "addRow",
              position: { x: 0, y: 0 },
              config: { tablePath: "../renders/refs.table.html" },
            },
          ],
          edges: [],
        },
      }),
    );
    const flow = await readFlowDocument(space, "flow", "projects/refs.flow.html");
    await grantCapability(space, flow.subject, "writeDocument:space:renders/refs.table.html");
    const add = async (ref: string) => {
      await performFlowAddRow(space, flow, "../renders/refs.table.html", { ref });
      return readFileSync(refs, "utf8")
        .match(/<tr[^>]*><td>(.*)<\/td><\/tr>/g)
        ?.at(-1)
        ?.replace(/^<tr data-id="r_[0-9a-f]{8}">/, "<tr>");
    };

    expect(await add("notes/")).toBe("<tr><td>../projects/notes/</td></tr>");
    // A scope over the Table's folder, which the path leaves: from the root.
    writeFileSync(path.join(space, "renders", "AGENTS.md"), "---\npragma: {}\n---\n");
    expect(await add("notes/a.md")).toBe("<tr><td>/projects/notes/a.md</td></tr>");
  });

  it("finds a bare Table name beside the Flow, and answers with its path from the space root", async () => {
    const result = await performFlowAddRow(space, await rowFlow(), "beside.table.html", { prompt: "beside" });
    expect(result).toEqual({ path: "projects/beside.table.html" });
    expect(readFileSync(path.join(space, "projects", "beside.table.html"), "utf8")).toContain("<td>beside</td>");
  });

  it("refuses, writing nothing, a column the Table lacks or a Table it can't fully read", async () => {
    const flow = await rowFlow();
    expect(await statusOf(performFlowAddRow(space, flow, "space:renders/log.table.html", { gone: "x" }))).toBe(400);
    expect(readFileSync(logPath(), "utf8")).toBe(LOG);

    const newer = LOG.replace('data-format-version="1.0"', 'data-format-version="2.0"');
    writeFileSync(logPath(), newer);
    expect(await statusOf(performFlowAddRow(space, flow, "space:renders/log.table.html", {}))).toBe(400);
    expect(readFileSync(logPath(), "utf8")).toBe(newer);

    writeFileSync(logPath(), "<p>not a table</p>");
    expect(await statusOf(performFlowAddRow(space, flow, "space:renders/log.table.html", {}))).toBe(400);
    rmSync(logPath());
    expect(await statusOf(performFlowAddRow(space, flow, "space:renders/log.table.html", {}))).toBe(400);
  });

  it("names a gone Table by its path from the space root, as a loader's read does", async () => {
    rmSync(path.join(space, "projects", "beside.table.html"));
    await expect(performFlowAddRow(space, await rowFlow(), "beside.table.html", {})).rejects.toThrow(
      'No table at "projects/beside.table.html"',
    );
  });

  // A row Pragma creates has an id of its own; a row already there keeps its
  // line as it was.
  it("gives each row it adds an id of its own, leaving the rows there alone", async () => {
    await performFlowAddRow(space, await rowFlow(), "space:renders/log.table.html", { prompt: "second" });
    await performFlowAddRow(space, await rowFlow(), "space:renders/log.table.html", { prompt: "third" });
    const [first, ...added] = readFileSync(logPath(), "utf8").match(/<tr[^>]*><td>/g) ?? [];
    expect(first).toBe("<tr><td>");
    const ids = added.map((line) => /^<tr data-id="(r_[0-9a-f]{8})"><td>$/.exec(line)?.[1]);
    expect(ids).toHaveLength(2);
    expect(ids.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(2);
  });
});

describe("updating a row", () => {
  const SHOT_FLOW = serializeFlowFile({
    version: "1.0",
    name: "Shots",
    graph: {
      nodes: [
        { id: "u", type: "updateRow", position: { x: 0, y: 0 }, config: { tablePath: "space:shots/shots.table.html" } },
      ],
      edges: [],
    },
  });
  const SHOTS = serializeTableFile({
    version: "1.0",
    name: "Shots",
    metadata: [
      { key: "created", values: ["2026-01-01"] },
      { key: "modified", values: ["2026-01-02"] },
    ],
    columns: [
      { id: "shot", label: "Shot", type: "text" },
      { id: "scene", label: "Scene", type: "text" },
      { id: "frame", label: "Frame", type: "media" },
      { id: "status", label: "Status", type: "select", options: ["Draft", "Framed"] },
    ],
    rows: [
      { values: { shot: "12A", scene: "12", frame: "", status: "Draft" } },
      { values: { shot: "12B", scene: "12", frame: "12b.png", status: "Framed" } },
      { values: { shot: "13A", scene: "13", frame: "", status: "Draft" } },
    ],
  });
  const shotsPath = () => path.join(space, "shots", "shots.table.html");
  const target = "space:shots/shots.table.html";
  const rows = () => readFileSync(shotsPath(), "utf8").match(/<tr[^>]*><td>.*<\/tr>/g);

  beforeEach(async () => {
    mkdirSync(path.join(space, "projects"));
    mkdirSync(path.join(space, "shots"));
    writeFileSync(path.join(space, "projects", "shots.flow.html"), SHOT_FLOW);
    writeFileSync(shotsPath(), SHOTS);
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), space));
    const flow = await readFlowDocument(space, "flow", "projects/shots.flow.html");
    await grantCapability(space, flow.subject, "writeDocument:space:shots/shots.table.html");
  });

  const shotFlow = () => readFlowDocument(space, "flow", "projects/shots.flow.html");
  const update = async (match: Record<string, string>, values: Record<string, string>, place?: number) =>
    performFlowUpdateRow(space, await shotFlow(), target, {
      match,
      values,
      ...(place === undefined ? {} : { place }),
    });
  // A row as Load Table or a Button hands it on: every cell, a media cell from the root.
  const asRead = (index: number, frame = "") => {
    const [shot, scene] = [
      ["12A", "12"],
      ["12B", "12"],
      ["13A", "13"],
    ][index];
    return { shot, scene, frame, status: index === 1 ? "Framed" : "Draft" };
  };

  it("needs the Table declared and granted", async () => {
    const flow = await readFlowDocument(space, "flow", "f.flow.html");
    const request = { match: { shot: "12A" }, values: { status: "Framed" } };
    expect(await statusOf(performFlowUpdateRow(space, flow, target, request))).toBe(400);
    const fresh = await shotFlow();
    const other = '{"id":"v","type":"updateRow","position":{"x":0,"y":0},"config":{"tablePath":"other.table.html"}}';
    writeFileSync(
      path.join(space, "projects", "shots.flow.html"),
      SHOT_FLOW.replace('"nodes": [', `"nodes": [${other},`),
    );
    const changed = await shotFlow();
    expect(changed.subject.contentHash).not.toBe(fresh.subject.contentHash);
    expect(await statusOf(performFlowUpdateRow(space, changed, target, request))).toBe(403);
  });

  // A diff of the change is the row's line and the modified date.
  it("writes the row read at its place when it is still as read, setting only the cells given", async () => {
    vi.useFakeTimers({ now: new Date(2026, 9, 7, 12, 32, 5, 250), toFake: ["Date"] });
    try {
      const result = await update(asRead(0), { status: "Framed", frame: "space:shots/12a.png" }, 0);
      expect(result).toEqual({ path: "shots/shots.table.html" });
    } finally {
      vi.useRealTimers();
    }
    const before = SHOTS.split("\n");
    const after = readFileSync(shotsPath(), "utf8").split("\n");
    expect(after.filter((line) => !before.includes(line))).toEqual([
      expect.stringContaining("<dt>modified</dt><dd>2026-10-07</dd>"),
      "      <tr><td>12A</td><td>12</td><td>12a.png</td><td>Framed</td></tr>",
    ]);
  });

  // Rows told apart only by their place: with none, two alike refuse; with
  // one, the row read is written.
  it("tells rows alike apart by their place", async () => {
    const twins = SHOTS.replace(
      "<td>12B</td><td>12</td><td>12b.png</td><td>Framed</td>",
      "<td>12A</td><td>12</td><td></td><td>Draft</td>",
    );
    writeFileSync(shotsPath(), twins);
    expect(await statusOf(update(asRead(0), { status: "Framed" }))).toBe(400);
    await update(asRead(0), { status: "Framed" }, 1);
    expect(rows()?.slice(0, 2)).toEqual([
      "<tr><td>12A</td><td>12</td><td></td><td>Draft</td></tr>",
      "<tr><td>12A</td><td>12</td><td></td><td>Framed</td></tr>",
    ]);
  });

  // Rows added above it since the read: the one row still as read is found.
  it("finds a row that moved, still as read", async () => {
    writeFileSync(
      shotsPath(),
      SHOTS.replace(
        "      <tr><td>12A</td>",
        "      <tr><td>11A</td><td>11</td><td></td><td>Draft</td></tr>\n      <tr><td>12A</td>",
      ),
    );
    await update(asRead(2), { status: "Framed" }, 2);
    expect(rows()?.[3]).toBe("<tr><td>13A</td><td>13</td><td></td><td>Framed</td></tr>");
  });

  // A row changed since the run read it is never written: what the run made
  // came from the row as it was.
  it("refuses, writing nothing, a row changed since it was read", async () => {
    const edited = SHOTS.replace(
      "<td>13A</td><td>13</td><td></td><td>Draft</td>",
      "<td>13A</td><td>13</td><td></td><td>Shot</td>",
    );
    writeFileSync(shotsPath(), edited);
    await expect(update(asRead(2), { frame: "space:shots/13a.png" }, 2)).rejects.toThrow(
      'Row 3 of "space:shots/shots.table.html" is no longer as the run read it',
    );
    expect(readFileSync(shotsPath(), "utf8")).toBe(edited);
  });

  // With no place, as from a Make Object or a caller outside the app.
  it("finds a row by the fields given, refusing none or several", async () => {
    await update({ scene: "13" }, { status: "Framed" });
    expect(rows()?.[2]).toBe("<tr><td>13A</td><td>13</td><td></td><td>Framed</td></tr>");
    await update({ frame: "/shots/12b.png" }, { status: "Draft" });
    expect(rows()?.[1]).toBe("<tr><td>12B</td><td>12</td><td>12b.png</td><td>Draft</td></tr>");
    const now = readFileSync(shotsPath(), "utf8");
    await expect(update({ shot: "99" }, { status: "Framed" })).rejects.toThrow(
      'No row of "space:shots/shots.table.html" has Shot "99"',
    );
    await expect(update({ scene: "12" }, { status: "Framed" })).rejects.toThrow(
      '2 rows of "space:shots/shots.table.html" have Scene "12". Give a field that tells them apart.',
    );
    await expect(update({ scene: "12", status: "Gone" }, { status: "Framed" })).rejects.toThrow(
      'No row of "space:shots/shots.table.html" has every field of the row to find',
    );
    expect(readFileSync(shotsPath(), "utf8")).toBe(now);
  });

  it("refuses a column the Table lacks, a row to find with no fields, and a Table it can't fully read", async () => {
    expect(await statusOf(update({ shot: "12A" }, { gone: "x" }))).toBe(400);
    expect(await statusOf(update({ gone: "12A" }, { status: "Framed" }))).toBe(400);
    await expect(update({}, { status: "Framed" })).rejects.toThrow("The row to find has no fields to match");
    const newer = SHOTS.replace('data-format-version="1.0"', 'data-format-version="2.0"');
    writeFileSync(shotsPath(), newer);
    expect(await statusOf(update({ shot: "12A" }, { status: "Framed" }))).toBe(400);
    expect(readFileSync(shotsPath(), "utf8")).toBe(newer);
  });

  it("writes nothing when the row already holds every value given", async () => {
    await update(asRead(1, "/shots/12b.png"), { status: "Framed", frame: "space:shots/12b.png" }, 1);
    expect(readFileSync(shotsPath(), "utf8")).toBe(SHOTS);
  });

  // A row with an id is found by it, however it moved and changed since the
  // run read it, unless the run asks for unchanged rows only.
  describe("with an id", () => {
    const WITH_IDS = SHOTS.replace("<tr><td>12A", '<tr data-id="r_0000000a"><td>12A').replace(
      "<tr><td>13A",
      '<tr data-id="r_0000000c"><td>13A',
    );
    const gone12B = "      <tr><td>12B</td><td>12</td><td>12b.png</td><td>Framed</td></tr>\n";
    const shot13A = (status: string) => `<td>13A</td><td>13</td><td></td><td>${status}</td>`;
    const byId = async (values: Record<string, string>, onlyUnchanged = false) =>
      performFlowUpdateRow(space, await shotFlow(), target, {
        match: asRead(2),
        place: 2,
        id: "r_0000000c",
        values,
        ...(onlyUnchanged ? { onlyUnchanged } : {}),
      });

    it("finds it after a row above it went and it was edited", async () => {
      writeFileSync(shotsPath(), WITH_IDS.replace(gone12B, "").replace(shot13A("Draft"), shot13A("Shot")));
      await byId({ frame: "space:shots/13a.png" });
      expect(rows()?.[1]).toBe('<tr data-id="r_0000000c"><td>13A</td><td>13</td><td>13a.png</td><td>Shot</td></tr>');
    });

    it("leaves a changed row alone when only unchanged rows may be written", async () => {
      const edited = WITH_IDS.replace(shot13A("Draft"), shot13A("Shot"));
      writeFileSync(shotsPath(), edited);
      await expect(byId({ frame: "space:shots/13a.png" }, true)).rejects.toThrow(
        'Row 3 of "space:shots/shots.table.html" changed since the run read it, so it was left alone',
      );
      expect(readFileSync(shotsPath(), "utf8")).toBe(edited);
    });

    it("refuses a row deleted since the run read it", async () => {
      writeFileSync(shotsPath(), WITH_IDS.replace(/\s*<tr data-id="r_0000000c">.*?<\/tr>/, ""));
      await expect(byId({ status: "Framed" })).rejects.toThrow(
        'Row 3 of "space:shots/shots.table.html" was deleted since the run read it',
      );
    });

    // The row below holds the same cells under its own id and moves up into
    // the deleted row's place: it is another row, never the one read.
    it("refuses a deleted row whose place a row alike took", async () => {
      const twin = '<tr data-id="r_0000000b"><td>12A</td><td>12</td><td></td><td>Draft</td></tr>';
      const left = WITH_IDS.replace(/<tr><td>12B.*?<\/tr>/, twin).replace(/\s*<tr data-id="r_0000000a">.*?<\/tr>/, "");
      writeFileSync(shotsPath(), left);
      const request = {
        match: asRead(0),
        place: 0,
        id: "r_0000000a",
        values: { status: "Framed" },
        onlyUnchanged: true,
      };
      await expect(performFlowUpdateRow(space, await shotFlow(), target, request)).rejects.toThrow(
        'Row 1 of "space:shots/shots.table.html" was deleted since the run read it',
      );
      expect(readFileSync(shotsPath(), "utf8")).toBe(left);
    });

    it("refuses an id two rows share, writing neither", async () => {
      const copied = WITH_IDS.replace(/(\s*)(<tr data-id="r_0000000c">.*?<\/tr>)/, "$1$2$1$2");
      writeFileSync(shotsPath(), copied);
      await expect(byId({ status: "Framed" })).rejects.toThrow(
        'Rows 3 and 4 of "space:shots/shots.table.html" share the id of the row the run read, so none was changed',
      );
      expect(readFileSync(shotsPath(), "utf8")).toBe(copied);
    });
  });
});

describe("adding to a note", () => {
  // One note named by its address, as a drag does, and a Table the same Flow
  // may write, to show a granted write is still no way to add text to one.
  const NOTE_FLOW = serializeFlowFile({
    version: "1.0",
    name: "Log",
    graph: {
      nodes: [
        { id: "a", type: "addToNote", position: { x: 0, y: 0 }, config: { notePath: "space:logs/run.md" } },
        { id: "b", type: "addRow", position: { x: 0, y: 0 }, config: { tablePath: "space:t.table.html" } },
      ],
      edges: [],
    },
  });
  const notePath = () => path.join(space, "logs", "run.md");
  const noteFlow = () => readFlowDocument(space, "flow", "projects/log.flow.html");

  beforeEach(async () => {
    mkdirSync(path.join(space, "projects"));
    mkdirSync(path.join(space, "logs"));
    writeFileSync(path.join(space, "projects", "log.flow.html"), NOTE_FLOW);
    writeFileSync(notePath(), "---\ntags: [log]\n---\n\n# Run log\n\n- first\n");
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), space));
    const flow = await noteFlow();
    await grantCapability(space, flow.subject, "writeDocument:space:logs/run.md");
    await grantCapability(space, flow.subject, "writeDocument:space:t.table.html");
  });

  it("needs the note declared and granted, and a note rather than any granted file", async () => {
    const other = await readFlowDocument(space, "flow", "f.flow.html");
    expect(await statusOf(performFlowAddToNote(space, other, "space:logs/run.md", "x", "append"))).toBe(400);
    expect(await statusOf(performFlowAddToNote(space, other, "out.md", "x", "append"))).toBe(403);
    expect(await statusOf(performFlowAddToNote(space, await noteFlow(), "space:t.table.html", "x", "append"))).toBe(
      400,
    );
    expect(readFileSync(path.join(space, "t.table.html"), "utf8")).toBe(TABLE);
  });

  it("appends at the end and prepends where the body starts, keeping every byte it held", async () => {
    const flow = await noteFlow();
    await performFlowAddToNote(space, flow, "space:logs/run.md", "- last", "append");
    await performFlowAddToNote(space, flow, "space:logs/run.md", "- zeroth", "prepend");
    expect(readFileSync(notePath(), "utf8")).toBe("---\ntags: [log]\n---\n\n# Run log\n\n- zeroth\n- first\n- last\n");
  });

  it("refuses a gone note by its path from the space root, rather than writing a new one", async () => {
    rmSync(notePath());
    await expect(performFlowAddToNote(space, await noteFlow(), "space:logs/run.md", "x", "append")).rejects.toThrow(
      'No file at "logs/run.md"',
    );
    expect(() => readFileSync(notePath(), "utf8")).toThrow();
  });

  it("writes nothing for an empty text", async () => {
    await performFlowAddToNote(space, await noteFlow(), "space:logs/run.md", "", "append");
    expect(readFileSync(notePath(), "utf8")).toBe("---\ntags: [log]\n---\n\n# Run log\n\n- first\n");
  });

  it("owes a site's note the queue entry and updated stamp a granted write does", async () => {
    writeFileSync(path.join(space, "logs", "_site.json"), JSON.stringify({ id: "ste_log", slug: "log", name: "L" }));
    await performFlowAddToNote(space, await noteFlow(), "space:logs/run.md", "- second", "append");
    expect(JSON.parse(readFileSync(path.join(space, "logs", "_queue.json"), "utf8"))).toEqual([
      { op: "publish", path: "logs/run.md" },
    ]);
    const note = readFileSync(notePath(), "utf8");
    expect(note).toMatch(/^updated: /m);
    expect(note).toMatch(/- first\n- second\n$/);
  });
});

// A Flow in a folder reads a bare name as the file beside it, so an entry at
// the space root is named with space: — the case a bare name can't express.
describe("a Flow in a folder naming the space root", () => {
  const NESTED = "projects/a/nested.flow.html";

  beforeEach(async () => {
    mkdirSync(path.join(space, "projects", "a"), { recursive: true });
    mkdirSync(path.join(space, "refs"));
    writeFileSync(path.join(space, "refs", "a.md"), "# Ref\n");
    writeFileSync(path.join(space, "notes.md"), "# Root note\n");
    writeFileSync(
      path.join(space, NESTED),
      serializeFlowFile({
        version: "1.0",
        name: "Nested",
        graph: {
          nodes: [
            { id: "load", type: "loadRow", position: { x: 0, y: 0 }, config: { tablePath: "space:t.table.html" } },
            { id: "write", type: "writeNote", position: { x: 0, y: 0 }, config: { notePath: "space:notes.md" } },
            { id: "add", type: "addRow", position: { x: 0, y: 0 }, config: { tablePath: "space:t.table.html" } },
            {
              id: "folder",
              type: "loadFolderNote",
              position: { x: 0, y: 0 },
              config: { folderPath: "space:refs", notePath: "space:refs/a.md" },
            },
          ],
          edges: [],
        },
      }),
    );
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), space));
    const flow = await readFlowDocument(space, "flow", NESTED);
    for (const key of [
      "readFile:space:t.table.html",
      "writeDocument:space:notes.md",
      "writeDocument:space:t.table.html",
      "readFile:space:refs",
    ]) {
      await grantCapability(space, flow.subject, key);
    }
  });

  it("reads, writes and adds to the root's files, not ones beside the Flow", async () => {
    const flow = await readFlowDocument(space, "flow", NESTED);
    const table = await performFlowRead(space, flow, "space:t.table.html");
    expect(table.kind === "table" && table.columns.length).toBeGreaterThan(0);

    await performFlowWrite(space, flow, "space:notes.md", "# Written\n");
    expect(readFileSync(path.join(space, "notes.md"), "utf8")).toBe("# Written\n");
    expect(() => readFileSync(path.join(space, "projects", "a", "notes.md"))).toThrow();

    const columnId = table.kind === "table" ? table.columns[0].id : "";
    const added = await performFlowAddRow(space, flow, "space:t.table.html", { [columnId]: "from a folder" });
    expect(added).toEqual({ path: "t.table.html" });
    expect(readFileSync(path.join(space, "t.table.html"), "utf8")).toContain("<td>from a folder</td>");
  });

  // A folder's grant matches a child by comparing addresses.
  it("covers a folder's own children, however the read spells the path", async () => {
    const flow = await readFlowDocument(space, "flow", NESTED);
    for (const target of ["space:refs/a.md", "/refs/a.md", "../../refs/a.md"]) {
      expect(await performFlowRead(space, flow, target), target).toEqual({ kind: "text", content: "# Ref\n" });
    }
    // Beside the Flow: another folder, which nothing declares.
    expect(await statusOf(performFlowRead(space, flow, "refs/a.md"))).toBe(400);
  });
});

// A path a wire chose is no declaration: the graph only says a pin may bring
// one. Each file it names is its own key, granted by a user or not at all.
describe("a path a wire chose", () => {
  const WIRED = "projects/wired.flow.html";
  const wiredFlow = (edges: { target: string; targetPort: string }[]) =>
    serializeFlowFile({
      version: "1.0",
      name: "Wired",
      graph: {
        nodes: [
          { id: "src", type: "prompt", position: { x: 0, y: 0 }, config: { text: "x" } },
          { id: "load", type: "loadNote", position: { x: 0, y: 0 }, config: {} },
          { id: "write", type: "writeNote", position: { x: 0, y: 0 }, config: {} },
          { id: "row", type: "addRow", position: { x: 0, y: 0 }, config: {} },
        ],
        edges: edges.map((edge, i) => ({ id: `e${i}`, source: "src", sourcePort: "text", ...edge })),
      },
    });
  const doc = () => readFlowDocument(space, "flow", WIRED);

  beforeEach(() => {
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), space));
    mkdirSync(path.join(space, "projects"), { recursive: true });
    writeFileSync(path.join(space, "t2.table.html"), TABLE);
  });

  it("is allowed only through a pin with a wire into it", async () => {
    writeFileSync(path.join(space, WIRED), wiredFlow([]));
    const unwired = await doc();
    expect([...unwired.wired]).toEqual([]);
    expect(declaresCapability(unwired, "readFile:space:notes/a.md")).toBe(false);
    expect(await statusOf(performFlowRead(space, unwired, "space:notes/a.md"))).toBe(400);

    writeFileSync(path.join(space, WIRED), wiredFlow([{ target: "load", targetPort: "path" }]));
    const wired = await doc();
    expect([...wired.wired]).toEqual(["read"]);
    expect(declaresCapability(wired, "readFile:space:notes/a.md")).toBe(true);
    expect(declaresCapability(wired, "writeDocument:space:notes/a.md")).toBe(false);
  });

  it("reads the one file a user allowed, and no other", async () => {
    writeFileSync(path.join(space, WIRED), wiredFlow([{ target: "load", targetPort: "path" }]));
    const flow = await doc();
    expect(await statusOf(performFlowRead(space, flow, "space:notes/a.md"))).toBe(403);

    await grantCapability(space, flow.subject, "readFile:space:notes/a.md");
    expect(await performFlowRead(space, flow, "space:notes/a.md")).toEqual({ kind: "text", content: "# A\n" });
    expect(await statusOf(performFlowRead(space, flow, "space:t.table.html"))).toBe(403);
  });

  it("reads any file under a folder a user allowed, later ones included, and nothing else there", async () => {
    writeFileSync(path.join(space, WIRED), wiredFlow([{ target: "load", targetPort: "path" }]));
    const flow = await doc();
    for (const key of ["readFolder:space:", "readFolder:space:.git", "readFolder:notes", "readFolder:space:notes/"]) {
      expect(declaresCapability(flow, key), key).toBe(false);
    }
    expect(declaresCapability(flow, "readFolder:space:notes")).toBe(true);
    await grantCapability(space, flow.subject, "readFolder:space:notes");

    mkdirSync(path.join(space, "notes/deep/.drafts"), { recursive: true });
    writeFileSync(path.join(space, "notes/deep/new.md"), "New");
    writeFileSync(path.join(space, "notes/deep/.drafts/x.md"), "Hidden");
    writeFileSync(path.join(space, "notes/deep/own.md"), "---\nvisibility: private\n---\nMine");
    expect(await performFlowRead(space, flow, "space:notes/a.md")).toEqual({ kind: "text", content: "# A\n" });
    expect(await performFlowRead(space, flow, "space:notes/deep/new.md")).toEqual({ kind: "text", content: "New" });
    expect(await statusOf(performFlowRead(space, flow, "space:notes/deep/.drafts/x.md"))).toBe(400);
    await expect(performFlowRead(space, flow, "space:notes/deep/own.md")).rejects.toThrow(/private/i);
    expect(await statusOf(performFlowRead(space, flow, "space:t.table.html"))).toBe(403);
    expect(await statusOf(performFlowWrite(space, flow, "space:notes/a.md", "x"))).toBe(400);

    await revokeCapability(space, flow.subject, "readFolder:space:notes");
    expect(await statusOf(performFlowRead(space, flow, "space:notes/a.md"))).toBe(403);
  });

  it("takes a folder grant with no wire only over a read the graph declares", async () => {
    writeFileSync(
      path.join(space, WIRED),
      wiredFlow([]).replace('"config": {}', '"config": {"notePath": "../notes/a.md"}'),
    );
    const flow = await doc();
    expect(flow.capabilities.map(({ key }) => key)).toEqual(["readFile:space:notes/a.md"]);
    expect(declaresCapability(flow, "readFolder:space:notes")).toBe(true);
    expect(declaresCapability(flow, "readFolder:space:projects")).toBe(false);
    await grantCapability(space, flow.subject, "readFolder:space:notes");
    expect(await performFlowRead(space, flow, "../notes/a.md")).toEqual({ kind: "text", content: "# A\n" });
    // The folder widens what a node may read, never what the graph names.
    writeFileSync(path.join(space, "notes/b.md"), "B");
    expect(await statusOf(performFlowRead(space, flow, "../notes/b.md"))).toBe(400);
  });

  it("keys any spelling of a path by its address, and never reaches a hidden entry", async () => {
    writeFileSync(path.join(space, WIRED), wiredFlow([{ target: "load", targetPort: "path" }]));
    const flow = await doc();
    await grantCapability(space, flow.subject, "readFile:space:notes/a.md");
    for (const target of ["space:notes/a.md", "/notes/a.md", "../notes/a.md"]) {
      expect(await performFlowRead(space, flow, target), target).toEqual({ kind: "text", content: "# A\n" });
    }
    // From the Flow's folder, another file, which nobody allowed.
    expect(await statusOf(performFlowRead(space, flow, "notes/a.md"))).toBe(403);
    for (const target of ["space:notes/../notes/a.md", "space:.env", "../.env"]) {
      expect(await statusOf(performFlowRead(space, flow, target)), target).toBe(400);
    }
    for (const key of ["readFile:notes/a.md", "readFile:../notes/a.md", "readFile:space:.env"]) {
      expect(declaresCapability(flow, key), key).toBe(false);
    }
  });

  it("writes a note and adds a row only where a user allowed each one", async () => {
    writeFileSync(
      path.join(space, WIRED),
      wiredFlow([
        { target: "write", targetPort: "path" },
        { target: "row", targetPort: "path" },
      ]),
    );
    const flow = await doc();
    expect([...flow.wired]).toEqual(["write"]);
    expect(await statusOf(performFlowWrite(space, flow, "space:projects/new.md", "x"))).toBe(403);
    expect(await statusOf(performFlowRead(space, flow, "space:notes/a.md"))).toBe(400);

    await grantCapability(space, flow.subject, "writeDocument:space:projects/new.md");
    await performFlowWrite(space, flow, "space:projects/new.md", "# New\n");
    expect(readFileSync(path.join(space, "projects", "new.md"), "utf8")).toBe("# New\n");

    expect(await statusOf(performFlowAddRow(space, flow, "space:t2.table.html", {}))).toBe(403);
    await grantCapability(space, flow.subject, "writeDocument:space:t2.table.html");
    expect(await performFlowAddRow(space, flow, "space:t2.table.html", {})).toEqual({ path: "t2.table.html" });
  });
});

describe("writing into a folder", () => {
  const FOLDER_FLOW = "projects/folder.flow.html";
  const folderFlow = (config: Record<string, unknown>, wired = false) =>
    serializeFlowFile({
      version: "1.0",
      name: "Folder",
      graph: {
        nodes: [
          { id: "src", type: "prompt", position: { x: 0, y: 0 }, config: { text: "x" } },
          { id: "write", type: "writeFolderNote", position: { x: 0, y: 0 }, config },
        ],
        edges: wired ? [{ id: "e0", source: "src", sourcePort: "text", target: "write", targetPort: "path" }] : [],
      },
    });
  const doc = () => readFlowDocument(space, "flow", FOLDER_FLOW);
  const shot = (name: string) => readFileSync(path.join(space, "projects", "shots", name), "utf8");

  beforeEach(() => {
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), space));
    mkdirSync(path.join(space, "projects", "shots", "old"), { recursive: true });
  });

  it("writes any note directly in a granted folder, and none below it or beside it", async () => {
    writeFileSync(path.join(space, FOLDER_FLOW), folderFlow({ folderPath: "shots/" }));
    const flow = await doc();
    expect(await statusOf(performFlowWrite(space, flow, "shots/Tent.md", "x"))).toBe(403);

    await grantCapability(space, flow.subject, "writeDocument:space:projects/shots");
    await performFlowWrite(space, flow, "shots/Tent.md", "# Tent\n");
    await performFlowWrite(space, flow, "space:projects/shots/Ice.md", "# Ice\n");
    expect([shot("Tent.md"), shot("Ice.md")]).toEqual(["# Tent\n", "# Ice\n"]);
    expect(await statusOf(performFlowWrite(space, flow, "shots/old/Tent.md", "x"))).toBe(400);
    expect(await statusOf(performFlowWrite(space, flow, "Tent.md", "x"))).toBe(400);
  });

  it("asks a wired folder's grant once for the folder, only while a wire reaches the pin", async () => {
    writeFileSync(path.join(space, FOLDER_FLOW), folderFlow({}));
    expect(declaresCapability(await doc(), "writeDocument:space:projects/shots")).toBe(false);

    writeFileSync(path.join(space, FOLDER_FLOW), folderFlow({}, true));
    const flow = await doc();
    expect(declaresCapability(flow, "writeDocument:space:projects/shots")).toBe(true);
    expect(await statusOf(performFlowWrite(space, flow, "space:projects/shots/Tent.md", "x"))).toBe(403);

    await grantCapability(space, flow.subject, "writeDocument:space:projects/shots");
    await performFlowWrite(space, flow, "space:projects/shots/Tent.md", "# Tent\n");
    await performFlowWrite(space, flow, "space:projects/shots/Ice.md", "# Ice\n");
    expect([shot("Tent.md"), shot("Ice.md")]).toEqual(["# Tent\n", "# Ice\n"]);
    expect(await statusOf(performFlowWrite(space, flow, "space:projects/shots/old/Tent.md", "x"))).toBe(403);
  });

  it("refuses a folder that isn't there rather than making it", async () => {
    writeFileSync(path.join(space, FOLDER_FLOW), folderFlow({ folderPath: "drafts/" }));
    const flow = await doc();
    await grantCapability(space, flow.subject, "writeDocument:space:projects/drafts");
    await expect(performFlowWrite(space, flow, "drafts/Tent.md", "x")).rejects.toThrow(
      '"/projects/drafts/" isn\'t a folder',
    );
    expect(existsSync(path.join(space, "projects", "drafts"))).toBe(false);
  });
});

describe("writing a Table", () => {
  const TABLE_FLOW = "projects/table.flow.html";
  const shape = {
    columns: [
      { id: "name", label: "Shot", type: "text" as const },
      { id: "framing", label: "Framing", type: "select" as const, options: ["WS", "MS"] },
      { id: "frame", label: "Frame", type: "media" as const },
      { id: "added", label: "Added", type: "datetime" as const, default: "now" as const },
    ],
    layout: "cards" as const,
    card: [{ field: "frame", columns: 3, rows: 3 }, { heading: "Camera" }, { field: "framing" }],
  };
  const tablePath = () => path.join(space, "projects", "shots", "Tent.table.html");
  const doc = () => readFlowDocument(space, "flow", TABLE_FLOW);
  const write = async (rows: Record<string, string>[], target = "shots/Tent.table.html") =>
    performFlowWriteTable(space, await doc(), target, shape, rows);

  beforeEach(async () => {
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), space));
    mkdirSync(path.join(space, "projects", "shots"), { recursive: true });
    writeFileSync(
      path.join(space, TABLE_FLOW),
      serializeFlowFile({
        version: "1.0",
        name: "Table",
        graph: {
          nodes: [{ id: "w", type: "writeTable", position: { x: 0, y: 0 }, config: { folderPath: "shots/" } }],
          edges: [],
        },
      }),
    );
  });

  it("needs the folder declared and granted", async () => {
    expect(await statusOf(write([]))).toBe(403);
    await grantCapability(space, (await doc()).subject, "writeDocument:space:projects/shots");
    expect(await write([])).toEqual({ path: "projects/shots/Tent.table.html" });
    expect(await statusOf(write([], "Tent.table.html"))).toBe(400);
    expect(await statusOf(write([], "shots/Tent.md"))).toBe(400);
  });

  it("writes a new Table in the shape given, each row filled as a new row is, with no title", async () => {
    await grantCapability(space, (await doc()).subject, "writeDocument:space:projects/shots");
    vi.useFakeTimers({ now: new Date(2026, 10, 30, 12, 32, 5, 250), toFake: ["Date"] });
    try {
      await write([{ name: "111A", framing: "MS", frame: "frames/111A.png" }, { name: "111B" }]);
    } finally {
      vi.useRealTimers();
    }
    const written = readFileSync(tablePath(), "utf8");
    const [first, second] = parseTableFile(written)?.rows.map((row) => row.id) ?? [];
    expect([first, second].every((id) => /^r_[0-9a-f]{8}$/.test(id ?? ""))).toBe(true);
    expect(first).not.toBe(second);
    expect(written).toBe(
      serializeTableFile({
        version: "1.0",
        name: "",
        metadata: [
          { key: "created", values: ["2026-11-30"] },
          { key: "modified", values: ["2026-11-30"] },
        ],
        ...shape,
        rows: [
          {
            id: first,
            values: {
              name: "111A",
              framing: "MS",
              frame: "../frames/111A.png",
              added: formatDateTimeWithOffset(new Date(2026, 10, 30, 12, 32, 5)),
            },
          },
          {
            id: second,
            values: {
              name: "111B",
              framing: "WS",
              frame: "",
              added: formatDateTimeWithOffset(new Date(2026, 10, 30, 12, 32, 5)),
            },
          },
        ],
      }),
    );
  });

  it("keeps an existing Table's title, metadata and links, and replaces its columns, rows and cards", async () => {
    await grantCapability(space, (await doc()).subject, "writeDocument:space:projects/shots");
    writeFileSync(
      tablePath(),
      serializeTableFile({
        version: "1.0",
        name: "Tent shots",
        metadata: [
          { key: "description", values: ["The tent at night."] },
          { key: "created", values: ["2026-11-01"] },
          { key: "modified", values: ["2026-11-02"] },
        ],
        columns: [{ id: "old", label: "Old", type: "text" }],
        rows: [{ values: { old: "gone" } }],
        smallCard: [{ title: true }],
        links: ["/tools/shots.flow.html"],
      }),
    );
    vi.useFakeTimers({ now: new Date(2026, 10, 30, 9), toFake: ["Date"] });
    try {
      await write([{ name: "111A", added: "" }]);
    } finally {
      vi.useRealTimers();
    }
    const written = readFileSync(tablePath(), "utf8");
    expect(written).toContain("<title>Tent shots</title>");
    expect(written).toContain("<dt>description</dt><dd>The tent at night.</dd>");
    expect(written).toContain("<dt>created</dt><dd>2026-11-01</dd>");
    expect(written).toContain("<dt>modified</dt><dd>2026-11-30</dd>");
    expect(written).toContain("<li>/tools/shots.flow.html</li>");
    expect(written).toMatch(/<tr data-id="r_[0-9a-f]{8}"><td>111A<\/td><td>WS<\/td><td><\/td><td><\/td><\/tr>/);
    expect(written).toContain('<li data-heading="Camera"></li>');
    expect(written).not.toContain("gone");
    expect(written).not.toContain("small-card");
  });

  // chmod can't keep root from reading, and Windows ignores it.
  it.skipIf(!canLockFolders)(
    "leaves a Table it can't read as it is, rather than writing a blank one over it",
    async () => {
      await grantCapability(space, (await doc()).subject, "writeDocument:space:projects/shots");
      const kept = serializeTableFile({
        version: "1.0",
        name: "Tent shots",
        metadata: [{ key: "description", values: ["The tent at night."] }],
        columns: [{ id: "old", label: "Old", type: "text" }],
        rows: [{ values: { old: "kept" } }],
      });
      writeFileSync(tablePath(), kept);
      chmodSync(tablePath(), 0o000);
      try {
        await expect(write([{ name: "111A", added: "" }])).rejects.toThrow(/EACCES/);
      } finally {
        chmodSync(tablePath(), 0o644);
      }
      expect(readFileSync(tablePath(), "utf8")).toBe(kept);
    },
  );

  // A row written where one with the same cells stood keeps its id, so an
  // Update Row run still holding it finds it; any other row is new.
  it("keeps the id of a row written again in its place, and gives every other row a new one", async () => {
    await grantCapability(space, (await doc()).subject, "writeDocument:space:projects/shots");
    const ids = () => parseTableFile(readFileSync(tablePath(), "utf8"))?.rows.map((row) => row.id) ?? [];
    await write([
      { name: "111A", added: "" },
      { name: "111B", added: "" },
    ]);
    const [a, b] = ids();
    await write([
      { name: "111A", added: "" },
      { name: "111B, wider", added: "" },
      { name: "111C", added: "" },
    ]);
    const [a2, b2, c2] = ids();
    expect(a2).toBe(a);
    expect([b2, c2].every((id) => id && id !== a && id !== b)).toBe(true);
    expect(new Set([a2, b2, c2]).size).toBe(3);
  });

  it("gives ids to the rows of a Table written before rows had them", async () => {
    await grantCapability(space, (await doc()).subject, "writeDocument:space:projects/shots");
    writeFileSync(
      tablePath(),
      serializeTableFile({
        version: "1.0",
        ...shape,
        rows: [{ values: { name: "111A", framing: "WS", frame: "", added: "" } }],
      }),
    );
    await write([{ name: "111A", added: "" }]);
    expect(readFileSync(tablePath(), "utf8")).toMatch(/<tr data-id="r_[0-9a-f]{8}"><td>111A<\/td>/);
  });

  it("leaves a Table holding the same content unwritten, its dates included", async () => {
    await grantCapability(space, (await doc()).subject, "writeDocument:space:projects/shots");
    const rows = [{ name: "111A", added: "" }];
    vi.useFakeTimers({ now: new Date("2026-11-29T09:00:00Z"), toFake: ["Date"] });
    try {
      await write(rows);
      const first = readFileSync(tablePath(), "utf8");
      vi.setSystemTime(new Date("2026-11-30T09:00:00Z"));
      await write(rows);
      expect(readFileSync(tablePath(), "utf8")).toBe(first);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a field the shape has no column for, and a file it can't fully read", async () => {
    await grantCapability(space, (await doc()).subject, "writeDocument:space:projects/shots");
    await expect(write([{ name: "a" }, { lens: "35mm" }])).rejects.toThrow('Row 2 has no column "lens"');
    const newer = TABLE.replace('data-format-version="1.0"', 'data-format-version="2.0"');
    writeFileSync(tablePath(), newer);
    expect(await statusOf(write([]))).toBe(400);
    writeFileSync(tablePath(), "not a table");
    expect(await statusOf(write([]))).toBe(400);
    expect(readFileSync(tablePath(), "utf8")).toBe("not a table");
  });
});

describe("a Table column a zone reads or writes", () => {
  const ZONE = "projects/zone.flow.html";
  const zoneFlow = (use: string, field: string) =>
    serializeFlowFile({
      version: "1.0",
      name: "Zone",
      graph: {
        nodes: [
          {
            id: "rows",
            type: "loadTableRows",
            position: { x: 0, y: 0 },
            config: { tablePath: "space:shots.table.html" },
          },
          { id: "each", type: "forEach", position: { x: 0, y: 0 }, config: {} },
          { id: "field", type: "getField", position: { x: 0, y: 0 }, config: { field1Key: field } },
          { id: "use", type: use, position: { x: 0, y: 0 }, config: {} },
        ],
        edges: [
          { id: "e1", source: "rows", sourcePort: "rows", target: "each", targetPort: "list" },
          { id: "e2", source: "each", sourcePort: "item", target: "field", targetPort: "object" },
          { id: "e3", source: "field", sourcePort: "field_1", target: "use", targetPort: "path" },
        ],
      },
    });
  const shots = (images: string[]) =>
    serializeTableFile({
      version: "1.0",
      columns: [
        { id: "image", label: "Image", type: "media" },
        { id: "out", label: "Out", type: "path" },
      ],
      rows: images.map((image) => ({
        values: { image, out: image.replace("refs/", "notes/").replace(".png", ".md") },
      })),
    });
  const doc = () => readFlowDocument(space, "flow", ZONE);

  beforeEach(() => {
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), space));
    mkdirSync(path.join(space, "projects"), { recursive: true });
    mkdirSync(path.join(space, "refs"), { recursive: true });
    for (const name of ["a", "b", "c"]) writeFileSync(path.join(space, "refs", `${name}.png`), PNG);
    writeFileSync(path.join(space, "shots.table.html"), shots(["refs/a.png", "refs/b.png"]));
  });

  it("is declared, and reads a file the column names once granted, and no other", async () => {
    writeFileSync(path.join(space, ZONE), zoneFlow("loadImage", "image"));
    const flow = await doc();
    const key = "readColumn:space:shots.table.html#image";
    expect(declaresCapability(flow, key)).toBe(true);
    expect(await statusOf(performFlowRead(space, flow, "space:refs/a.png"))).toBe(403);

    await grantCapability(space, flow.subject, key);
    for (const target of ["space:refs/a.png", "space:refs/b.png"]) {
      await expect(performFlowRead(space, flow, target), target).resolves.toMatchObject({ kind: "image" });
    }
    expect(await statusOf(performFlowRead(space, flow, "space:refs/c.png"))).toBe(403);
    expect(await statusOf(performFlowRead(space, flow, "space:t.table.html"))).toBe(403);
  });

  it("reaches what the column names as it reads now, rows added later included", async () => {
    writeFileSync(path.join(space, ZONE), zoneFlow("loadImage", "image"));
    const flow = await doc();
    await grantCapability(space, flow.subject, "readColumn:space:shots.table.html#image");
    writeFileSync(path.join(space, "shots.table.html"), shots(["refs/b.png", "refs/c.png"]));
    await expect(performFlowRead(space, flow, "space:refs/c.png")).resolves.toMatchObject({ kind: "image" });
    expect(await statusOf(performFlowRead(space, flow, "space:refs/a.png"))).toBe(403);
  });

  it("writes a file the column names once its write is granted", async () => {
    writeFileSync(path.join(space, ZONE), zoneFlow("writeNote", "out"));
    const flow = await doc();
    expect(await statusOf(performFlowWrite(space, flow, "space:notes/a.md", "# A\n"))).toBe(403);
    await grantCapability(space, flow.subject, "writeColumn:space:shots.table.html#out");
    await performFlowWrite(space, flow, "space:notes/a.md", "# New A\n");
    expect(readFileSync(path.join(space, "notes", "a.md"), "utf8")).toBe("# New A\n");
    expect(await statusOf(performFlowWrite(space, flow, "space:notes/z.md", "x"))).toBe(403);
  });
});

describe("a column a toolkit's Table hands a zone", () => {
  const ROWS = "projects/rows.flow.html";
  const rowsFlow = serializeFlowFile({
    version: "1.0",
    name: "Rows",
    graph: {
      nodes: [
        { id: "click", type: "button", position: { x: 0, y: 0 }, config: {} },
        { id: "each", type: "forEach", position: { x: 0, y: 0 }, config: {} },
        { id: "field", type: "getField", position: { x: 0, y: 0 }, config: { field1Key: "image" } },
        { id: "use", type: "loadImage", position: { x: 0, y: 0 }, config: {} },
      ],
      edges: [
        { id: "e1", source: "click", sourcePort: "selected_rows", target: "each", targetPort: "list" },
        { id: "e2", source: "each", sourcePort: "item", target: "field", targetPort: "object" },
        { id: "e3", source: "field", sourcePort: "field_1", target: "use", targetPort: "path" },
      ],
    },
  });
  const pictures = (images: string[]) =>
    serializeTableFile({
      version: "1.0",
      columns: [{ id: "image", label: "Image", type: "media" }],
      rows: images.map((image) => ({ values: { image } })),
    });

  beforeEach(() => {
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), space));
    mkdirSync(path.join(space, "projects"), { recursive: true });
    mkdirSync(path.join(space, "refs"), { recursive: true });
    for (const name of ["a", "b"]) writeFileSync(path.join(space, "refs", `${name}.png`), PNG);
    writeFileSync(path.join(space, "shots.table.html"), pictures(["refs/a.png"]));
    writeFileSync(path.join(space, "others.table.html"), pictures(["refs/b.png"]));
    writeFileSync(path.join(space, ROWS), rowsFlow);
  });

  it("is a key a user may grant for any Table of the space, by a column the graph's Button zone uses", async () => {
    const flow = await readFlowDocument(space, "flow", ROWS);
    expect(declaresCapability(flow, "readColumn:space:shots.table.html#image")).toBe(true);
    expect(declaresCapability(flow, "readColumn:space:others.table.html#image")).toBe(true);
    for (const key of [
      "readColumn:space:shots.table.html#title",
      "writeColumn:space:shots.table.html#image",
      "readColumn:space:notes/a.md#image",
      "readColumn:space:.hidden.table.html#image",
    ]) {
      expect(declaresCapability(flow, key), key).toBe(false);
    }
  });

  it("reads only what the granted Table's column names", async () => {
    const flow = await readFlowDocument(space, "flow", ROWS);
    expect(await statusOf(performFlowRead(space, flow, "space:refs/a.png"))).toBe(403);
    await grantCapability(space, flow.subject, "readColumn:space:shots.table.html#image");
    await expect(performFlowRead(space, flow, "space:refs/a.png")).resolves.toMatchObject({ kind: "image" });
    expect(await statusOf(performFlowRead(space, flow, "space:refs/b.png"))).toBe(403);
  });
});

function makeClassPrivate(classPath: string): void {
  const file = path.join(space, classPath);
  const html = readFileSync(file, "utf8");
  writeFileSync(file, html.replace("</dl>", "<dt>visibility</dt><dd>private</dd></dl>"));
}

describe("reading a Class", () => {
  const FLOW_PATH = "tools/lookup.flow.html";
  const lookupFlow = (pathWired = false) =>
    serializeFlowFile({
      version: "1.0",
      name: "Lookup",
      graph: {
        nodes: [
          { id: "src", type: "prompt", position: { x: 0, y: 0 }, config: { text: "x" } },
          {
            id: "load",
            type: "loadClass",
            position: { x: 0, y: 0 },
            config: pathWired ? {} : { classPath: "world.class.html" },
          },
        ],
        edges: pathWired ? [{ id: "e1", source: "src", sourcePort: "text", target: "load", targetPort: "path" }] : [],
      },
    });
  const doc = () => readFlowDocument(space, "flow", FLOW_PATH);
  const query = {
    filters: [{ property: "scene", test: "at-most", values: ["160"] }],
    sort: { property: "scene", order: "desc" as const },
    limit: 1,
  };

  beforeEach(() => {
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), space));
    mkdirSync(path.join(space, "tools"), { recursive: true });
    mkdirSync(path.join(space, "characters", "Lina"), { recursive: true });
    for (const [name, scene] of [
      ["arrival", 120],
      ["frostbite", 145],
      ["thaw", 172],
    ] as const) {
      writeFileSync(path.join(space, "characters", "Lina", `${name}.md`), `---\nscene: ${scene}\n---\n# ${name}\n`);
    }
    writeFileSync(path.join(space, "characters", "Lina", "brainstorm.md"), "---\ntags: [idea, cold]\n---\n# B\n");
    writeFileSync(
      path.join(space, "tools", "world.class.html"),
      serializeClassFile({
        version: "1.0",
        filter: [{ property: "file.folder", test: "within", values: ["characters"] }],
        fields: [{ id: "scene", type: "number", label: "Scene" }],
        views: [],
        links: [],
      }),
    );
  });

  it("answers the query once the Class is granted, with what the node's editor offers", async () => {
    writeFileSync(path.join(space, FLOW_PATH), lookupFlow());
    const flow = await doc();
    expect(await statusOf(performFlowClassRows(space, flow, "world.class.html", query))).toBe(403);

    await grantCapability(space, flow.subject, "readClass:space:tools/world.class.html");
    const found = await performFlowClassRows(space, flow, "world.class.html", query);
    expect(found.rows).toEqual([
      expect.objectContaining({ scene: "145", "file.name": "frostbite", "file.path": "/characters/Lina/frostbite.md" }),
    ]);
    expect(found.matched).toBe(2);
    expect(found.fields).toEqual([expect.objectContaining({ id: "scene", label: "Scene" })]);
    expect(found.keys).toEqual(
      expect.arrayContaining([
        { key: "scene", list: false },
        { key: "tags", list: true },
      ]),
    );
    // Every spelling of the one Class.
    expect((await performFlowClassRows(space, flow, "/tools/world.class.html", query)).matched).toBe(2);
  });

  it("excludes private notes, malformed frontmatter and private Tables before collecting keys, counting and limiting", async () => {
    const folder = path.join(space, "characters", "Lina");
    writeFileSync(path.join(folder, "a-hidden.md"), "---\nvisibility: private\nsecret: hidden\n---\n");
    writeFileSync(path.join(folder, "a-invalid.md"), "---\nbroken: [\n---\n");
    writeFileSync(
      path.join(folder, "a-damaged.table.html"),
      '<html><body><dl data-role="metadata"><dt>visibility</dt><dd>private</dd></dl></body></html>',
    );
    writeFileSync(
      path.join(folder, "a-private.table.html"),
      serializeTableFile({
        version: "1.0",
        columns: [],
        rows: [],
        metadata: [
          { key: "visibility", values: ["unlisted", "private"] },
          { key: "budget", values: ["hidden"] },
        ],
      }),
    );
    writeFileSync(path.join(folder, "act.table.html"), serializeTableFile({ version: "1.0", columns: [], rows: [] }));
    writeFileSync(path.join(space, FLOW_PATH), lookupFlow());
    const flow = await doc();
    await grantCapability(space, flow.subject, "readClass:space:tools/world.class.html");

    const found = await performFlowClassRows(space, flow, "world.class.html", {
      filters: [],
      sort: { property: "file.name", order: "asc" },
      limit: 2,
    });
    expect(found.matched).toBe(5);
    expect(found.keys.map(({ key }) => key).sort()).toEqual(["scene", "tags"]);
    expect(found.rows.map((row) => row["file.name"])).toEqual(["act", "arrival"]);
    const owner = await classRows(space, "tools/world.class.html");
    expect(owner.map((row) => row.name)).toEqual(
      expect.arrayContaining(["a-hidden.md", "a-invalid.md", "a-private.table.html"]),
    );
  });

  it("never expands an unreadable definition into a Class that holds the whole space", async () => {
    writeFileSync(path.join(space, FLOW_PATH), lookupFlow());
    const flow = await doc();
    await grantCapability(space, flow.subject, "readClass:space:tools/world.class.html");
    writeFileSync(path.join(space, "tools", "world.class.html"), "<html></html>");
    const found = await performFlowClassRows(space, flow, "world.class.html", { filters: [] });
    expect(found).toEqual({ rows: [], matched: 0, fields: [], types: [], keys: [] });
  });

  it("treats a private Class as missing even with a grant", async () => {
    writeFileSync(path.join(space, FLOW_PATH), lookupFlow());
    const flow = await doc();
    await grantCapability(space, flow.subject, "readClass:space:tools/world.class.html");
    makeClassPrivate("tools/world.class.html");
    expect(await statusOf(performFlowClassRows(space, flow, "world.class.html", query))).toBe(404);
    const file = path.join(space, "tools", "world.class.html");
    writeFileSync(file, readFileSync(file, "utf8").replace("visibility", "vis&#105;bility"));
    expect(await statusOf(performFlowClassRows(space, flow, "world.class.html", query))).toBe(404);
  });

  it("resolves the Class using the spelling on disk", async () => {
    writeFileSync(path.join(space, FLOW_PATH), lookupFlow());
    const flow = await doc();
    await grantCapability(space, flow.subject, "readClass:space:tools/world.class.html");
    renameSync(path.join(space, "tools", "world.class.html"), path.join(space, "tools", "World.class.html"));
    expect((await performFlowClassRows(space, flow, "world.class.html", query)).matched).toBe(2);
  });

  it("resolves world when only the Load Class query names it", async () => {
    writeFileSync(path.join(space, "characters", "AGENTS.md"), "---\npragma:\n  screenplay:\n    world: Lina/\n---\n");
    writeFileSync(path.join(space, "characters", "other.md"), "# Outside Lina\n");
    writeFileSync(path.join(space, FLOW_PATH), lookupFlow());
    const flow = await doc();
    await grantCapability(space, flow.subject, "readClass:space:tools/world.class.html");
    const found = await performFlowClassRows(space, flow, "world.class.html", {
      filters: [{ property: "file.folder", test: "within", values: ["world"] }],
    });
    expect(found.rows.map((row) => row["file.name"]).sort()).toEqual(["arrival", "brainstorm", "frostbite", "thaw"]);
  });

  it("reads only the Class it declares, never its folder or another file", async () => {
    writeFileSync(path.join(space, FLOW_PATH), lookupFlow());
    writeFileSync(
      path.join(space, "tools", "other.class.html"),
      readFileSync(path.join(space, "tools", "world.class.html")),
    );
    const flow = await doc();
    await grantCapability(space, flow.subject, "readClass:space:tools/world.class.html");
    for (const target of ["other.class.html", "/tools", "/characters/Lina/thaw.md"]) {
      expect(await statusOf(performFlowClassRows(space, flow, target, query)), target).toBe(400);
    }
  });

  it("reads a wired Class a user allowed, and refuses a wired path that isn't a Class", async () => {
    writeFileSync(path.join(space, FLOW_PATH), lookupFlow(true));
    const flow = await doc();
    expect([...flow.wired]).toEqual(["class"]);
    expect(declaresCapability(flow, "readClass:space:tools/world.class.html")).toBe(true);
    expect(await statusOf(performFlowClassRows(space, flow, "/tools/world.class.html", query))).toBe(403);

    await grantCapability(space, flow.subject, "readClass:space:tools/world.class.html");
    expect((await performFlowClassRows(space, flow, "/tools/world.class.html", query)).matched).toBe(2);

    await grantCapability(space, flow.subject, "readClass:space:notes/a.md");
    expect(await statusOf(performFlowClassRows(space, flow, "/notes/a.md", query))).toBe(400);
  });
});

describe("matching documents in a folder", () => {
  const FLOW_PATH = "tools/cast.flow.html";
  const castFlow = (folderWired = false) =>
    serializeFlowFile({
      version: "1.0",
      name: "Cast",
      graph: {
        nodes: [
          { id: "src", type: "prompt", position: { x: 0, y: 0 }, config: { text: "x" } },
          {
            id: "match",
            type: "matchDocuments",
            position: { x: 0, y: 0 },
            config: folderWired ? {} : { folderPath: "../story/world" },
          },
        ],
        edges: folderWired
          ? [{ id: "e1", source: "src", sourcePort: "text", target: "match", targetPort: "folder" }]
          : [],
      },
    });
  const doc = () => readFlowDocument(space, "flow", FLOW_PATH);
  const TEXT = "Lina's hands shake.\nThe VOSTOK STATION hums, and Marcus waits.\nLina again, and Stone.";

  beforeEach(() => {
    mkdirSync(path.join(space, "tools"), { recursive: true });
    mkdirSync(path.join(space, "story", "world", "characters"), { recursive: true });
    mkdirSync(path.join(space, "story", "world", "places"), { recursive: true });
    writeFileSync(path.join(space, "story", "world", "characters", "Lina.md"), "# Lina\n");
    writeFileSync(path.join(space, "story", "world", "characters", "Lina.png"), PNG);
    writeFileSync(
      path.join(space, "story", "world", "characters", "Marcus.md"),
      "---\nvisibility: private\n---\n# M\n",
    );
    writeFileSync(path.join(space, "story", "world", "places", "Vostok Station.table.html"), TABLE);
    writeFileSync(path.join(space, "story", "world", "places", "Stone.md"), "# One stone\n");
    writeFileSync(path.join(space, "story", "world", "characters", "Stone.md"), "# Another\n");
  });

  it("answers the documents the text names once the folder is granted, subfolders included", async () => {
    writeFileSync(path.join(space, FLOW_PATH), castFlow());
    const flow = await doc();
    expect(await statusOf(performFlowMatchDocuments(space, flow, "../story/world", TEXT))).toBe(403);

    await grantCapability(space, flow.subject, "readDocuments:space:story/world");
    // The picture beside Lina's note never makes her name ambiguous, the
    // private Marcus is left out, and the two Stones match neither.
    expect(await performFlowMatchDocuments(space, flow, "../story/world", TEXT)).toEqual({
      documents: [
        { name: "Lina", path: "/story/world/characters/Lina.md" },
        { name: "VOSTOK STATION", path: "/story/world/places/Vostok Station.table.html" },
      ],
    });
    expect((await performFlowMatchDocuments(space, flow, "/story/world", "Lina")).documents).toHaveLength(1);
  });

  it("reads only the folder it declares, never one above or beside it", async () => {
    writeFileSync(path.join(space, FLOW_PATH), castFlow());
    const flow = await doc();
    await grantCapability(space, flow.subject, "readDocuments:space:story/world");
    for (const target of ["/story", "/story/world/characters", "/notes"]) {
      expect(await statusOf(performFlowMatchDocuments(space, flow, target, TEXT)), target).toBe(400);
    }
  });

  it("matches a wired folder a user allowed, and fails one that isn't a folder", async () => {
    writeFileSync(path.join(space, FLOW_PATH), castFlow(true));
    const flow = await doc();
    expect([...flow.wired]).toEqual(["documents"]);
    expect(declaresCapability(flow, "readDocuments:space:story/world/characters")).toBe(true);
    expect(await statusOf(performFlowMatchDocuments(space, flow, "/story/world/characters", TEXT))).toBe(403);

    await grantCapability(space, flow.subject, "readDocuments:space:story/world/characters");
    expect((await performFlowMatchDocuments(space, flow, "/story/world/characters", TEXT)).documents).toEqual([
      { name: "Lina", path: "/story/world/characters/Lina.md" },
      { name: "Stone", path: "/story/world/characters/Stone.md" },
    ]);

    await grantCapability(space, flow.subject, "readDocuments:space:notes/a.md");
    expect(await statusOf(performFlowMatchDocuments(space, flow, "/notes/a.md", TEXT))).toBe(400);
    await grantCapability(space, flow.subject, "readDocuments:space:gone");
    expect(await statusOf(performFlowMatchDocuments(space, flow, "/gone", TEXT))).toBe(404);
  });
});

describe("the notes a Load Class hands a node", () => {
  const FLOW_PATH = "tools/notes.flow.html";
  const doc = () => readFlowDocument(space, "flow", FLOW_PATH);
  const handingFlow = (getField = false) =>
    serializeFlowFile({
      version: "1.0",
      name: "Notes",
      graph: {
        nodes: [
          { id: "c", type: "loadClass", position: { x: 0, y: 0 }, config: { classPath: "lina.class.html" } },
          ...(getField
            ? [{ id: "g", type: "getField", position: { x: 0, y: 0 }, config: { field1Key: "file.path" } }]
            : []),
          { id: "n", type: "loadNote", position: { x: 0, y: 0 }, config: {} },
        ],
        edges: getField
          ? [
              { id: "e1", source: "c", sourcePort: "row", target: "g", targetPort: "object" },
              { id: "e2", source: "g", sourcePort: "field_1", target: "n", targetPort: "path" },
            ]
          : [{ id: "e1", source: "c", sourcePort: "path", target: "n", targetPort: "path" }],
      },
    });

  beforeEach(() => {
    saveGlobalConfig(rememberSpace(loadGlobalConfig(), space));
    mkdirSync(path.join(space, "tools"), { recursive: true });
    mkdirSync(path.join(space, "lina"), { recursive: true });
    writeFileSync(path.join(space, "lina", "frostbite.md"), "# Frostbite\n");
    writeFileSync(
      path.join(space, "tools", "lina.class.html"),
      serializeClassFile({
        version: "1.0",
        filter: [{ property: "file.folder", test: "is", values: ["lina"] }],
        fields: [],
        views: [],
        links: [],
      }),
    );
  });

  for (const getField of [false, true]) {
    it(`reads a note the Class holds under its grant alone, ${getField ? "through a Get Field's file.path" : "from its path"}`, async () => {
      writeFileSync(path.join(space, FLOW_PATH), handingFlow(getField));
      const flow = await doc();
      expect(flow.classNotes).toEqual(["space:tools/lina.class.html"]);
      expect(await statusOf(performFlowRead(space, flow, "/lina/frostbite.md"))).toBe(403);

      await grantCapability(space, flow.subject, "readClass:space:tools/lina.class.html");
      expect(await performFlowRead(space, flow, "/lina/frostbite.md")).toEqual({
        kind: "text",
        content: "# Frostbite\n",
      });
      // A note outside the Class, and one that left it, are no longer reached.
      expect(await statusOf(performFlowRead(space, flow, "/notes/a.md"))).toBe(403);
      renameSync(path.join(space, "lina", "frostbite.md"), path.join(space, "notes", "frostbite.md"));
      expect(await statusOf(performFlowRead(space, flow, "/notes/frostbite.md"))).toBe(403);
    });
  }

  it("stops granting access to a member note when its Class becomes private", async () => {
    writeFileSync(path.join(space, FLOW_PATH), handingFlow());
    const flow = await doc();
    await grantCapability(space, flow.subject, "readClass:space:tools/lina.class.html");
    const read = () => performFlowRead(space, flow, "/lina/frostbite.md");
    expect(await read()).toEqual({ kind: "text", content: "# Frostbite\n" });
    makeClassPrivate("tools/lina.class.html");
    expect(await statusOf(read())).toBe(403);
  });

  it("never takes a blank non-Class file as a grant over every note", async () => {
    writeFileSync(path.join(space, FLOW_PATH), handingFlow().replace("lina.class.html", "blank.md"));
    writeFileSync(path.join(space, "tools", "blank.md"), "");
    const flow = await doc();
    await grantCapability(space, flow.subject, "readClass:space:tools/blank.md");
    expect(await statusOf(performFlowRead(space, flow, "/lina/frostbite.md"))).toBe(403);
  });

  it("hands nothing on from a Class a wire replaces", async () => {
    const wired = serializeFlowFile({
      version: "1.0",
      name: "Notes",
      graph: {
        nodes: [
          { id: "p", type: "prompt", position: { x: 0, y: 0 }, config: { text: "x" } },
          { id: "c", type: "loadClass", position: { x: 0, y: 0 }, config: { classPath: "lina.class.html" } },
          { id: "n", type: "loadNote", position: { x: 0, y: 0 }, config: {} },
        ],
        edges: [
          { id: "e0", source: "p", sourcePort: "text", target: "c", targetPort: "path" },
          { id: "e1", source: "c", sourcePort: "path", target: "n", targetPort: "path" },
        ],
      },
    });
    writeFileSync(path.join(space, FLOW_PATH), wired);
    expect((await doc()).classNotes).toEqual([]);
  });
});
