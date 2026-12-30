import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { agentModelRef } from "../../src/protocol/agentSetup.ts";
import { capabilityDigest } from "../../src/protocol/flowFile.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import { type FlowGraph, noFileAt } from "../../src/protocol/types.ts";
import { type FlowRunOutcome, runFlowHeadless } from "../../src/server/flowRun.ts";
import { grantCapability } from "../../src/server/grants.ts";
import { readFlowFile } from "../../src/server/readFlowFile.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";

const flow = "board.flow.html";
const position = { x: 0, y: 0 };
let space: string;

beforeEach(() => {
  isolateConfig();
  space = tempSpace();
});

// The writer comes first and does not depend on the node under test.
// A check made only when that node starts would leave a file behind.
async function runWith(branch: FlowGraph, ...grants: string[]) {
  const graph: FlowGraph = {
    nodes: [
      { id: "source", type: "text", position, config: { text: "published" } },
      { id: "write", type: "writeNote", position, config: { notePath: "result.md" } },
      ...branch.nodes,
    ],
    edges: [
      { id: "publish", source: "source", sourcePort: "text", target: "write", targetPort: "text" },
      ...branch.edges,
    ],
  };
  const file = path.join(space, flow);
  writeFileSync(file, serializeFlowFile({ version: "1.0", name: "Board", graph }));
  const subject = { path: flow, contentHash: capabilityDigest((await readFlowFile(file)).graph) };
  for (const key of ["writeDocument:space:result.md", ...grants]) await grantCapability(space, subject, key);
  return runFlowHeadless(space, flow, { everyNode: true });
}

function expectStopped(run: FlowRunOutcome, nodeId: string, detail: string) {
  expect(run.errors).toContainEqual({ nodeId, message: expect.stringContaining(detail) });
  expect(run.outputs).toEqual([]);
  expect(existsSync(path.join(space, "result.md"))).toBe(false);
}

describe("headless Flow dependency checks", () => {
  const rows = { id: "rows", type: "loadTableRows", position, config: { tablePath: "shots.table.html" } };
  const table = serializeTableFile({
    version: "1.0",
    columns: [{ id: "scene", type: "text", label: "Scene" }],
    rows: [{ values: { scene: "Arrival" } }],
  });

  it("names Antigravity before an independent write when only another agent has permission", async () => {
    const run = await runWith(
      {
        nodes: [
          { id: "prompt", type: "prompt", position, config: { text: "Hi" } },
          { id: "gen", type: "generateText", position, config: { model: agentModelRef("antigravity", "gemini-pro") } },
        ],
        edges: [{ id: "ask", source: "prompt", sourcePort: "prompt", target: "gen", targetPort: "prompt" }],
      },
      "generateText",
      "useCodex",
    );
    expectStopped(run, "gen", "Permission denied to use Antigravity");
  });

  it("stops before an independent write when a granted Table is missing", async () => {
    const run = await runWith({ nodes: [rows], edges: [] }, "readFile:space:shots.table.html");
    expectStopped(run, "rows", noFileAt("shots.table.html"));
  });

  it("reports the missing grant without disclosing whether the Table exists", async () => {
    const run = await runWith({ nodes: [rows], edges: [] });
    expectStopped(run, "rows", 'Permission denied to read "shots.table.html"');
    writeFileSync(path.join(space, "shots.table.html"), table);
    const present = await runFlowHeadless(space, flow, { everyNode: true });
    expect(present.errors).toEqual(run.errors);
    expect(existsSync(path.join(space, "result.md"))).toBe(false);
  });

  it("treats a private Class as absent even with its read grant", async () => {
    writeFileSync(
      path.join(space, "shots.class.html"),
      '<html data-format="class"><body><dl data-role="metadata"><dt>visibility</dt><dd>private</dd></dl></body></html>',
    );
    const load = { id: "load", type: "loadClass", position, config: { classPath: "shots.class.html" } };
    const run = await runWith({ nodes: [load], edges: [] }, "readClass:space:shots.class.html");
    expectStopped(run, "load", noFileAt("shots.class.html"));
  });

  it("checks a wired Add Row column against the live Table before either write", async () => {
    writeFileSync(path.join(space, "shots.table.html"), table);
    const config = { tablePath: "shots.table.html", columns: [{ id: "status", type: "text", label: "Status" }] };
    const run = await runWith(
      {
        nodes: [{ id: "add", type: "addRow", position, config }],
        edges: [{ id: "state", source: "source", sourcePort: "text", target: "add", targetPort: "status" }],
      },
      "writeDocument:space:shots.table.html",
    );
    expectStopped(run, "add", "status");
    expect(readFileSync(path.join(space, "shots.table.html"), "utf8")).toBe(table);
  });

  it("checks a wired text replacement against the live Canvas before writing", async () => {
    writeFileSync(
      path.join(space, "card.canvas.html"),
      '<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="320" data-height="180"></ol></body></html>',
    );
    const config = { canvasPath: "card.canvas.html", layers: [{ id: "title", kind: "text", name: "Headline" }] };
    const run = await runWith(
      {
        nodes: [{ id: "card", type: "loadCanvas", position, config }],
        edges: [{ id: "title", source: "source", sourcePort: "text", target: "card", targetPort: "title.text" }],
      },
      "readFile:space:card.canvas.html",
    );
    expectStopped(run, "card", "Headline");
  });

  const cardPath = "card.canvas.html";
  const snapshot = 'data-extrusion="12 2 flat 40" data-snapshot="title.png" data-snapshot-box="0 0 4 4"';
  const card = {
    id: "card",
    type: "loadCanvas",
    position,
    config: { canvasPath: cardPath, layers: [{ id: "title", kind: "text", name: "Tag line" }] },
  };
  const words = { id: "title", source: "source", sourcePort: "text", target: "card", targetPort: "title.text" };
  const solid = async (hidden = false, content = 'data-type="text" data-size="4"') => {
    writeFileSync(
      path.join(space, "title.png"),
      await sharp({ create: { width: 4, height: 4, channels: 4, background: "red" } })
        .png()
        .toBuffer(),
    );
    writeFileSync(
      path.join(space, cardPath),
      `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="4" data-height="4">
        <li data-type="group"${hidden ? ' data-visibility="hidden"' : ""}><ol>
          <li ${content} data-name="Tag line" data-id="title" ${snapshot}>Old</li>
        </ol></li>
      </ol></body></html>`,
    );
  };

  it("stops before an independent write when a 3D replacement needs an editor", async () => {
    await solid();
    const run = await runWith({ nodes: [card], edges: [words] }, "readFile:space:card.canvas.html");
    expectStopped(run, "card", "“Tag line” in 3D needs a Pragma window with WebGL");
  });

  it("lets an empty text wire clear a 3D title without reading its picture", async () => {
    await solid();
    const clear = { id: "clear", type: "text", position, config: { text: "" } };
    const run = await runWith(
      { nodes: [clear, card], edges: [{ ...words, source: clear.id }] },
      "readFile:space:card.canvas.html",
    );
    expect(run.errors).toEqual([]);
    expect(readFileSync(path.join(space, "result.md"), "utf8")).toBe("published");
  });

  it("uses the 3D snapshot when an optional image has no selection", async () => {
    await solid(false, 'data-src="photo.png"');
    const image = { id: "maybe", type: "loadImage", position, config: { optional: "true" } };
    const config = { ...card.config, layers: [{ id: "title", kind: "image", name: "Tag line" }] };
    const wire = { ...words, source: image.id, sourcePort: "image", targetPort: "title.image" };
    const run = await runWith(
      { nodes: [image, { ...card, config }], edges: [wire] },
      "readFile:space:card.canvas.html",
      "readLayers:space:",
    );
    expect(run.errors).toEqual([]);
    expect(readFileSync(path.join(space, "result.md"), "utf8")).toBe("published");
  });

  it.each([false, true])("uses no renderer for a saved picture or a hidden wire (hidden group %s)", async (hidden) => {
    await solid(hidden);
    const run = await runWith(
      { nodes: [card], edges: hidden ? [words] : [] },
      "readFile:space:card.canvas.html",
      ...(hidden ? [] : ["readLayers:space:"]),
    );
    expect(run.errors).toEqual([]);
    expect(readFileSync(path.join(space, "result.md"), "utf8")).toBe("published");
  });

  it("stops before an independent write when a LUT node's file is missing", async () => {
    const lut = { id: "lut", type: "lut", position, config: { lutPath: "gone.cube" } };
    const run = await runWith({ nodes: [lut], edges: [] }, "readFile:space:gone.cube");
    expectStopped(run, "lut", noFileAt("gone.cube"));
  });

  it("ignores disabled dependencies and saved paths replaced by a wire", async () => {
    writeFileSync(path.join(space, "live.table.html"), table);
    const run = await runWith(
      {
        nodes: [
          { id: "off", type: "loadClass", position, config: { classPath: "gone.class.html" }, mode: "disabled" },
          { id: "where", type: "text", position, config: { text: "live.table.html" } },
          rows,
        ],
        edges: [{ id: "path", source: "where", sourcePort: "text", target: "rows", targetPort: "path" }],
      },
      "readFile:space:live.table.html",
    );
    expect(run.errors).toEqual([]);
    expect(run.outputs.find((output) => output.nodeId === "rows")?.values.rows).toEqual({
      type: "object",
      value: [{ scene: "Arrival" }],
    });
    expect(readFileSync(path.join(space, "result.md"), "utf8")).toBe("published");
  });
});
