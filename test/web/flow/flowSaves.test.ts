// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { FlowFileResponse } from "../../../src/protocol/api.ts";
import type { FlowGraph } from "../../../src/protocol/types.ts";
import { createFlowSaves } from "../../../web/flow/flowSaves.ts";

describe("a Flow's saves", () => {
  it("round the live graph as they round the file, so the two compare equal", () => {
    const graph: FlowGraph = {
      nodes: [
        {
          id: "n1",
          type: "comment",
          position: { x: 83.5897, y: 64.359 },
          size: { width: 240.4, height: 96 },
          config: {},
        },
      ],
      edges: [],
      viewport: { x: 10.2, y: -3.7, zoom: 0.7834 },
    };
    const saves = createFlowSaves({
      graph: () => graph,
      file: () => undefined,
      locked: () => false,
      scheduleSave: () => {},
      saveNow: async () => true,
      onGraphChange: () => {},
      notice: document.createElement("p"),
    });
    saves.opened(graph);
    const file = { kind: "flow", path: "a.flow.html", version: "1.0", graph } as FlowFileResponse;

    const content = saves.compose(file);

    expect(graph.nodes[0]?.position).toEqual({ x: 84, y: 64 });
    expect(graph.nodes[0]?.size).toEqual({ width: 240, height: 96 });
    expect(graph.viewport).toEqual({ x: 10, y: -4, zoom: 0.78 });
    expect(content).toContain('"position": {"x":84,"y":64}');
  });
});
