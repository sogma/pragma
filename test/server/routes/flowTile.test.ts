import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { FolderListingResponse } from "../../../src/protocol/api.ts";
import { serializeFlowFile } from "../../../src/protocol/flowHtml.ts";
import type { FlowGraph } from "../../../src/protocol/types.ts";
import { createSpaceApiRoutes, type SpaceApp } from "../../../src/server/routes.ts";
import { addSpaceLibrary } from "../../../src/server/spaceLibraries.ts";
import { fileVersion } from "../../../src/server/thumbnailStore.ts";
import { isolateConfig, tempDir, tempSpace } from "../../support/isolation.ts";

const name = "Write a scene.flow.html";
const node = { id: "prompt", type: "text", position: { x: -30, y: 40 }, config: { text: "private text" } };
const edge = { id: "e1", source: "prompt", sourcePort: "text", target: "answer", targetPort: "prompt" };
const flow = (nodes: FlowGraph["nodes"], edges: FlowGraph["edges"] = []) =>
  serializeFlowFile({ version: "1.0", graph: { nodes, edges, appModeActive: true } });

let space: string;
let app: SpaceApp;
beforeEach(() => {
  isolateConfig();
  space = tempSpace();
  app = createSpaceApiRoutes(space, undefined, { ownMachine: true });
});

const tile = (file: string, version: string) =>
  app.request(`/api/file/flow-tile?${new URLSearchParams({ path: file, version })}`);

describe("a Flow's gallery tile", () => {
  it("returns geometry, known types for default colors, display state and connected wire indices", async () => {
    const content = flow(
      [
        { ...node, label: "Draft", size: { width: 220, height: 90 }, color: "#F90", collapsed: true },
        {
          ...node,
          id: "answer",
          type: "generateText",
          position: { x: 300, y: 200 },
          color: "url(external)",
          size: { width: -1, height: 1e99 },
          mode: "disabled",
        },
        { ...node, id: "other", type: "constructor", position: { x: 620, y: 40 } },
      ],
      [edge, { ...edge, id: "e2", target: "gone" }],
    );
    await writeFile(path.join(space, name), content);
    const listing = await app.request("/api/space/folder?path=");
    const { entries } = (await listing.json()) as FolderListingResponse;
    const [entry] = entries;
    const response = await tile(entry.path, entry.version);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      graph: {
        nodes: [
          { x: -30, y: 40, width: 220, height: 90, color: "#ff9900", collapsed: true },
          { x: 300, y: 200, type: "generateText", disabled: true },
          { x: 620, y: 40 },
        ],
        edges: [{ source: 0, target: 1 }],
      },
    });
    await writeFile(path.join(space, name), flow([node]));
    expect((await tile(entry.path, entry.version)).status).toBe(409);
  });

  it("leaves the icon for empty, unreadable, ambiguous or overly large graphs", async () => {
    const file = path.join(space, name);
    for (const data of [
      "",
      "<html>not a Flow</html>",
      flow([]),
      flow([node, node]),
      flow([{ ...node, position: { x: 1e99, y: 10 } }]),
      flow(Array.from({ length: 257 }, (_, i) => ({ ...node, id: String(i) }))),
      flow(
        [node],
        Array.from({ length: 513 }, (_, i) => ({ ...edge, id: String(i) })),
      ),
      flow([node]).padEnd(4 * 1024 * 1024 + 1),
    ]) {
      await writeFile(file, data);
      const response = await tile(name, fileVersion(await stat(file)));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({});
    }
  });

  it("reads a registered library's file and refuses unregistered paths, other file kinds and invalid requests", async () => {
    const library = tempDir();
    await addSpaceLibrary(space, library, { id: "scripts", label: "Scripts" });
    const file = path.join(library, name);
    await writeFile(file, flow([node]));
    const version = fileVersion(await stat(file));
    const response = await tile(`lib:scripts/${name}`, version);
    expect(await response.json()).toEqual({ graph: { nodes: [{ x: -30, y: 40, type: "text" }], edges: [] } });
    expect((await tile(`lib:unknown/${name}`, version)).status).toBe(404);
    await mkdir(path.join(space, name));
    expect((await tile(name, version)).status).toBe(400);
    expect((await tile("some.md", version)).status).toBe(400);
    expect((await tile("gone.flow.html", version)).status).toBe(404);
    expect((await tile(name, "invalid")).status).toBe(400);
    expect((await app.request("/api/file/flow-tile")).status).toBe(400);
    expect((await app.request("/api/file/flow-tile", { method: "POST" })).status).toBe(405);
  });
});
