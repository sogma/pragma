import { mkdir, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, expect, it } from "vitest";
import type { FlowTileResponse, RecentFlowsResponse } from "../../../src/protocol/api.ts";
import { serializeFlowFile } from "../../../src/protocol/flowHtml.ts";
import { createSpaceApiRoutes, type SpaceApp } from "../../../src/server/routes.ts";
import { isolateConfig, tempSpace } from "../../support/isolation.ts";

let space: string;
let app: SpaceApp;
beforeEach(() => {
  isolateConfig();
  space = tempSpace();
  app = createSpaceApiRoutes(space, undefined, { ownMachine: true });
});

const FLOW = serializeFlowFile({
  version: "1.0",
  graph: { nodes: [{ id: "a", type: "text", position: { x: 7, y: 9 }, config: { text: "private" } }], edges: [] },
});

// Edited so many minutes after one moment.
async function edited(file: string, minute: number, content = FLOW): Promise<void> {
  const full = path.join(space, ...file.split("/"));
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, content);
  const when = new Date(Date.UTC(2026, 0, 1, 0, minute));
  await utimes(full, when, when);
}

const recent = async () => ((await (await app.request("/api/space/recent-flows")).json()) as RecentFlowsResponse).flows;

it("lists the space's Flows by last edit, each with the version its tile takes", async () => {
  expect(await recent()).toEqual([]);
  await edited("first.flow.html", 1);
  await edited("tools/movie/last & only.flow.html", 3);
  await edited("tools/second.flow.html", 2);
  await edited("tools/note.md", 4, "# Note");
  const flows = await recent();
  expect(flows.map(({ path, modified }) => [path, modified])).toEqual([
    ["tools/movie/last & only.flow.html", "2026-01-01T00:03:00.000Z"],
    ["tools/second.flow.html", "2026-01-01T00:02:00.000Z"],
    ["first.flow.html", "2026-01-01T00:01:00.000Z"],
  ]);
  const { path: name, version } = flows[0];
  const tile = await app.request(`/api/file/flow-tile?${new URLSearchParams({ path: name, version })}`);
  expect(((await tile.json()) as FlowTileResponse).graph?.nodes).toEqual([{ x: 7, y: 9, type: "text" }]);
});
