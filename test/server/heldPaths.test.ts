import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { newCanvasHtml } from "../../src/protocol/canvasFile.ts";
import { serializeClassFile } from "../../src/protocol/classHtml.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import { emptyClass } from "../../src/protocol/types.ts";
import { linksInto, readHeldPaths } from "../../src/server/heldPaths.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";
import { giveSpaceLibraries } from "../support/libraries.ts";

async function fill(root: string, files: Record<string, string>): Promise<string> {
  for (const [relative, content] of Object.entries(files)) {
    const absolute = path.join(root, ...relative.split("/"));
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }
  return root;
}

const space = (files: Record<string, string>) => fill(tempDir("pragma-held-"), files);

const linkingClass = (...links: string[]) => serializeClassFile({ ...emptyClass(), links });
const linkingTable = (...links: string[]) => serializeTableFile({ version: "1.0", columns: [], rows: [], links });
const flow = (nodes: { id: string; type: string; config: Record<string, unknown> }[]) =>
  serializeFlowFile({
    version: "1.0",
    name: "Flow",
    graph: { nodes: nodes.map((node) => ({ ...node, position: { x: 0, y: 0 } })), edges: [] },
  });

let configDir: string;

beforeEach(() => {
  configDir = isolateConfig();
});

const canvas = (canvasPath: string, ...srcs: string[]) =>
  newCanvasHtml(
    { width: 10, height: 10, layers: srcs.map((src) => ({ name: src, src, x: 0, y: 0, opacity: 1 })) },
    canvasPath,
  );

describe("what a Canvas holds", () => {
  it("holds each layer's path as written, a layer the host can't draw included, and never its src", async () => {
    const written = canvas("projects/poster.canvas.html", "../art/beach.png").replace(
      "<li ",
      '<li data-name="Glow" data-src="../art/glow.png" data-filter="blur(2px)"><img src="elsewhere.png" alt=""></li>\n    <li ',
    );
    const root = await space({ "projects/poster.canvas.html": written });
    const held = await readHeldPaths("projects/poster.canvas.html", path.join(root, "projects", "poster.canvas.html"));
    expect(held?.paths.map((each) => [each.written, each.read, each.kind])).toEqual([
      ["../art/glow.png", "markdown", "canvasLayer"],
      ["../art/beach.png", "markdown", "canvasLayer"],
    ]);
  });
});

describe("what links into entries a delete takes", () => {
  it("finds the Classes and Tables linking a Flow, counting each link", async () => {
    const root = await space({
      "tools/polish.flow.html": flow([]),
      "tools/other.flow.html": flow([]),
      "projects/threads.class.html": linkingClass("../tools/polish.flow.html", "../tools/other.flow.html"),
      "projects/shots.table.html": linkingTable("../tools/polish.flow.html"),
      "notes/plain.md": "Nothing linked.\n",
    });
    expect(await linksInto(root, ["tools/polish.flow.html"])).toEqual({
      files: ["projects/shots.table.html", "projects/threads.class.html"],
      links: 2,
    });
    expect(await linksInto(root, ["tools/polish.flow.html", "tools/other.flow.html"])).toEqual({
      files: ["projects/shots.table.html", "projects/threads.class.html"],
      links: 3,
    });
  });

  it("reads every kind that holds a path: a note's links and embeds, a Table's cells, a Flow's nodes, an Applet's imports", async () => {
    const shots = serializeTableFile({
      version: "1.0",
      columns: [{ id: "shot", type: "media", label: "Shot" }],
      rows: [{ values: { shot: "../art/cover.png" } }],
    });
    const applet = `<!DOCTYPE html><html><head><script type="application/json" data-role="manifest">${JSON.stringify({
      imports: { dial: "../shared/dial.js" },
    })}</script></head><body></body></html>`;
    const root = await space({
      "art/cover.png": "",
      "shared/dial.js": "",
      "notes/a.md": "See [[b]].\n",
      "notes/b.md": "",
      "notes/c.md": "![](../art/cover.png)\n",
      "log/shots.table.html": shots,
      "tools/read.flow.html": flow([{ id: "n", type: "loadNote", config: { notePath: "space:notes/b.md" } }]),
      "tools/cover.applet.html": applet,
    });
    expect((await linksInto(root, ["notes/b.md"])).files).toEqual(["notes/a.md", "tools/read.flow.html"]);
    expect((await linksInto(root, ["art/cover.png"])).files).toEqual(["log/shots.table.html", "notes/c.md"]);
    expect((await linksInto(root, ["shared/dial.js"])).files).toEqual(["tools/cover.applet.html"]);
  });

  it("counts a folder's links from outside it only, a link to the folder itself among them", async () => {
    const root = await space({
      "old/a.md": "[[b]]\n",
      "old/b.md": "",
      "notes/x.md": "[a](../old/a.md) and [the folder](../old/)\n",
      "notes/y.md": "[[elsewhere]]\n",
      "notes/elsewhere.md": "",
    });
    expect(await linksInto(root, ["old"])).toEqual({ files: ["notes/x.md"], links: 2 });
    expect(await linksInto(root, ["notes/x.md", "old"])).toEqual({ files: [], links: 0 });
  });

  it("leaves out a preset's links to a file outside the presets", async () => {
    const root = await space({
      "_presets.json": JSON.stringify({ templates: ["kit/"] }),
      "kit/scene.md": "[[../notes/cast]] and [[beat]]\n",
      "kit/beat.md": "",
      "notes/cast.md": "",
    });
    expect((await linksInto(root, ["notes/cast.md"])).files).toEqual([]);
    expect((await linksInto(root, ["kit/beat.md"])).files).toEqual(["kit/scene.md"]);
    await rm(path.join(root, "_presets.json"));
    expect((await linksInto(root, ["notes/cast.md"])).files).toEqual(["kit/scene.md"]);
  });

  it("reads a library target's own library, and the space naming it", async () => {
    const library = await fill(tempDir("pragma-held-library-"), {
      "refs/still.png": "",
      "refs/notes.md": "![](still.png)\n",
    });
    const root = await space({ "a.md": "![](lib:stills/refs/still.png)\n", "b.md": "" });
    giveSpaceLibraries(configDir, root, [{ id: "stills", label: "Stills", path: library, access: "read-write" }]);
    expect((await linksInto(root, ["lib:stills/refs/still.png"])).files).toEqual(["a.md", "lib:stills/refs/notes.md"]);
    expect((await linksInto(root, ["b.md"])).files).toEqual([]);
  });

  it("counts a Canvas linking an image or a folder holding one", async () => {
    const root = await space({
      "art/beach.png": "png",
      "art/bottle.png": "png",
      "projects/poster.canvas.html": canvas("projects/poster.canvas.html", "../art/beach.png", "/art/bottle.png"),
    });
    expect(await linksInto(root, ["art/beach.png"])).toEqual({ files: ["projects/poster.canvas.html"], links: 1 });
    expect(await linksInto(root, ["art"])).toEqual({ files: ["projects/poster.canvas.html"], links: 2 });
  });

  it("finds nothing for an entry that isn't there", async () => {
    const root = await space({ "a.md": "[[gone]]\n" });
    expect(await linksInto(root, ["gone.md"])).toEqual({ files: [], links: 0 });
  });
});
