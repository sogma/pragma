import { assert, expect, it, vi } from "vitest";
import {
  type CanvasAssets,
  type CanvasRenderer,
  parseCanvasFile,
  prepareCanvas,
  renderCanvas,
} from "../../src/protocol/canvasLibrary.ts";
import {
  analyzeFlow,
  type FlowAccess,
  type FlowGraph,
  inlineMedia,
  prepareRun,
  runPrepared,
} from "../../src/protocol/flowLibrary.ts";

it("renders wired text in the layer's font and passes the saved canvas properties to Get Field", async () => {
  const canvas = parseCanvasFile(`<html data-format="canvas" data-format-version="0.5"><body>
    <dl data-role="metadata">
      <dt>description</dt><dd>Morning light</dd>
      <dt>tags</dt><dd>poster</dd>
      <dt>colors</dt><dd>red</dd><dd>blue</dd>
    </dl>
    <ol data-role="layers" data-width="320" data-height="180">
      <li data-id="title" data-type="text" data-name="Title" data-font="display.woff2">Draft</li>
    </ol></body></html>`);
  assert.isDefined(canvas);
  const config = { canvasPath: "card.canvas.html", layers: [{ id: "title", name: "Title", kind: "text" }] };
  const graph: FlowGraph = {
    nodes: [
      { id: "words", type: "text", position: { x: 0, y: 0 }, config: { text: "Yes!" } },
      { id: "card", type: "loadCanvas", position: { x: 300, y: 0 }, config },
      { id: "field", type: "getField", position: { x: 600, y: 0 }, config: { field1Key: "description" } },
    ],
    edges: [
      { id: "wire", source: "words", sourcePort: "text", target: "card", targetPort: "title.text" },
      { id: "props", source: "card", sourcePort: "properties", target: "field", targetPort: "object" },
    ],
  };

  const fonts = [{ data: new Uint8Array([1, 2, 3]) }];
  const assets: CanvasAssets = {
    fonts: async (layer) => (layer.font === "display.woff2" ? fonts : []),
    image: vi.fn(),
    lut: vi.fn(),
    mask: vi.fn(),
  };
  const flatten = vi.fn<CanvasRenderer["flatten"]>().mockResolvedValue({
    mediaType: "image/png",
    data: new Uint8Array([137, 80, 78, 71]),
  });
  const canvasPicture: FlowAccess["canvasPicture"] = async (_kind, _flow, path, replacements) => {
    // The one wire here brings text: an image's bytes would be the host's to read.
    const prepared = prepareCanvas(
      canvas,
      path,
      replacements.map(({ id, name, text }) => ({ id, name, text })),
    );
    const { mediaType, data } = await renderCanvas(prepared, assets, { flatten });
    return { kind: "image", mediaType, data: btoa(String.fromCharCode(...data)), metadata: canvas.metadata };
  };

  const flowPath = "studio.flow.html";
  const run = prepareRun(analyzeFlow(graph), { flowPath, target: { kind: "all" } });
  const result = await runPrepared(run, {
    flowPath,
    access: { canvasPicture } as FlowAccess,
    ensureCapability: async () => true,
    decodeImageDimensions: async () => ({ width: canvas.width, height: canvas.height }),
    pickedImages: new Map(),
    beginLlmActivity: vi.fn(),
    endLlmActivity: vi.fn(),
    scopes: async () => new Set<string>(),
    clock: { year: 2026, month: 1, day: 1, hour: 0, minute: 0, second: 0, offset: 0 },
  });
  expect(result.errors).toEqual(new Map());
  expect(flatten.mock.calls[0][0].layers).toMatchObject([{ kind: "text", text: "Yes!", fonts }]);
  const drawn = inlineMedia("image/png", "iVBORw==", { width: canvas.width, height: canvas.height });
  expect(result.outputs.get("card")?.image).toEqual({ type: "image", ...drawn });
  expect(result.outputs.get("card")?.properties).toEqual({
    type: "object",
    value: { description: "Morning light", tags: ["poster"], colors: ["red", "blue"] },
  });
  expect(result.outputs.get("field")?.field_1).toEqual({ type: "text", value: "Morning light" });
  expect(canvas.layers).toMatchObject([{ text: "Draft" }]);
});
