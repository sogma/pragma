import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import { grantStore } from "../../src/server/grantStore.ts";
import { createSpaceApiRoutes, type SpaceApp } from "../../src/server/routes.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";

const flow = "board.flow.html";
const position = { x: 0, y: 0 };
const canvas = { canvasPath: "card.canvas.html", layers: [{ id: "face", kind: "image", name: "Portrait" }] };
const content = "Only in the document";
let space: string;
let app: SpaceApp;

beforeEach(() => {
  isolateConfig();
  space = tempSpace();
  const graph = {
    nodes: [
      { id: "rows", type: "loadTableRows", position, config: { tablePath: "shots.table.html" } },
      { id: "source", type: "loadImage", position, config: {} },
      { id: "optional", type: "loadImage", position, config: { optional: "true" } },
      { id: "maybe", type: "loadCanvas", position, config: canvas },
      { id: "original", type: "loadCanvas", position, config: canvas },
      { id: "replaced", type: "loadCanvas", position, config: canvas },
    ],
    edges: [
      { id: "optional-wire", source: "optional", sourcePort: "image", target: "maybe", targetPort: "face.image" },
      { id: "wire", source: "source", sourcePort: "image", target: "replaced", targetPort: "face.image" },
    ],
  };
  writeFileSync(path.join(space, flow), serializeFlowFile({ version: "1.0", name: "Board", graph }));
  app = createSpaceApiRoutes(space, undefined, { ownMachine: true });
});

function post(route: string, fields: Record<string, unknown>) {
  return app.request(`/api/sandbox/${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "flow", path: flow, ...fields }),
  });
}

async function grant(capabilityKey: string) {
  expect((await post("grant", { capabilityKey })).status).toBe(204);
}

async function problems(...nodeIds: string[]) {
  const response = await post("dependencies", { nodeIds });
  expect(response.status).toBe(200);
  const body = await response.text();
  expect(body).not.toContain(content);
  return JSON.parse(body);
}

describe("a browser Flow's dependency checks", () => {
  it("checks only the requested nodes and reveals neither a denied Table's existence nor its rows", async () => {
    const denied = await problems("rows");
    expect(denied).toEqual([{ nodeId: "rows", message: 'Permission denied to read "shots.table.html"' }]);
    const table = serializeTableFile({
      version: "1.0",
      columns: [{ id: "shot", type: "text", label: "Shot" }],
      rows: [{ values: { shot: content } }],
    });
    writeFileSync(path.join(space, "shots.table.html"), table);
    expect(await problems("rows")).toEqual(denied);
    await grant("readFile:space:shots.table.html");
    expect(await problems("rows")).toEqual([]);
  });

  it("checks each drawn layer's scope and skips only the image replaced on that node", async () => {
    mkdirSync(path.join(space, "art"));
    writeFileSync(path.join(space, "art/AGENTS.md"), "---\npragma:\n---\n");
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>';
    writeFileSync(path.join(space, "art/face.svg"), svg);
    writeFileSync(path.join(space, "sky.svg"), svg);
    writeFileSync(
      path.join(space, canvas.canvasPath),
      `<html data-format="canvas"><head><title>${content}</title></head><body>
        <ol data-role="layers" data-width="4" data-height="4">
          <li data-id="face" data-name="Portrait" data-src="art/face.svg"></li>
          <li data-id="sky" data-name="Sky" data-src="sky.svg"></li>
        </ol></body></html>`,
    );
    await grant("readFile:space:card.canvas.html");
    expect(await problems("replaced")).toEqual([
      {
        nodeId: "replaced",
        message: expect.stringContaining('hasn\'t been granted "readLayers:space:" for layer "Sky"'),
      },
    ]);
    await grant("readLayers:space:");
    expect(await problems("original", "replaced")).toEqual([
      {
        nodeId: "original",
        message: expect.stringContaining('hasn\'t been granted "readLayers:space:art" for layer "Portrait"'),
      },
    ]);
    expect(await problems("maybe")).toEqual([{ nodeId: "maybe", message: expect.stringContaining("Portrait") }]);
    const picked = await post("dependencies", { nodeIds: ["maybe"], picked: ["optional"] });
    expect(await picked.json()).toEqual([]);
    await grant("readLayers:space:art");
    expect(await problems("original", "replaced")).toEqual([]);
  });

  it("checks all layers with one grant lookup and honors revocation when rendering", async () => {
    const graph = {
      nodes: [
        { id: "first", type: "loadCanvas", position, config: canvas },
        { id: "second", type: "loadCanvas", position, config: canvas },
        { id: "folder", type: "loadFolderImage", position, config: { folderPath: "art", imagePath: "art/face.png" } },
        { id: "where", type: "text", position, config: { text: "sky.png" } },
        { id: "image", type: "loadImage", position, config: {} },
      ],
      edges: [{ id: "path", source: "where", sourcePort: "text", target: "image", targetPort: "path" }],
    };
    writeFileSync(path.join(space, flow), serializeFlowFile({ version: "1.0", name: "Board", graph }));
    mkdirSync(path.join(space, "art"));
    mkdirSync(path.join(space, "frame"));
    writeFileSync(path.join(space, "frame/AGENTS.md"), "---\npragma:\n---\n");
    const png = await sharp({ create: { width: 4, height: 4, channels: 4, background: "red" } })
      .png()
      .toBuffer();
    for (const file of ["art/face.png", "sky.png", "frame/border.png"]) writeFileSync(path.join(space, file), png);
    writeFileSync(
      path.join(space, canvas.canvasPath),
      `<html data-format="canvas"><body><ol data-role="layers" data-width="4" data-height="4">
        <li data-id="face" data-name="Portrait" data-src="art/face.png"></li>
        <li data-id="sky" data-name="Sky" data-src="sky.png"></li>
        <li data-id="border" data-name="Border" data-src="frame/border.png"></li>
      </ol></body></html>`,
    );
    await grant("readFile:space:card.canvas.html");
    await grant("readFile:space:art");
    await grant("readFile:space:sky.png");
    await grant("readLayers:space:frame");

    const lookup = vi.spyOn(grantStore(), "get");
    onTestFinished(() => lookup.mockRestore());
    expect(await problems("first", "second")).toEqual([]);
    expect(lookup).toHaveBeenCalledTimes(1);

    const read = () => post("read", { targetPath: canvas.canvasPath });
    expect((await read()).status).toBe(200);
    expect((await post("revoke", { capabilityKey: "readFile:space:art" })).status).toBe(204);
    const denied = await read();
    expect(denied.status).toBe(403);
    expect(await denied.text()).toContain("Portrait");

    lookup.mockClear();
    expect(await problems("first")).toEqual([{ nodeId: "first", message: expect.stringContaining("Portrait") }]);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("rejects missing, scalar and mixed node id lists", async () => {
    for (const nodeIds of [undefined, "rows", ["rows", 1]]) {
      expect((await post("dependencies", { nodeIds })).status).toBe(400);
    }
  });
});
