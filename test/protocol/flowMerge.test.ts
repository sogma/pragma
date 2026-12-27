import { describe, expect, it } from "vitest";
import { mergeFlowChange } from "../../src/protocol/flowMerge.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";

const node = (id: string, config: Record<string, unknown> = {}, extra: Partial<FlowNodeInstance> = {}) =>
  ({
    id,
    type: id.replace(/-\d+$/, ""),
    position: { x: 0, y: 0 },
    config,
    ...extra,
  }) as FlowNodeInstance;

const wire = (from: string, to: string): FlowEdgeInstance => {
  const [source, sourcePort] = from.split(".");
  const [target, targetPort] = to.split(".");
  return { id: `e-${source}-${sourcePort}-${target}-${targetPort}`, source, sourcePort, target, targetPort };
};

const graph = (nodes: FlowNodeInstance[], edges: FlowEdgeInstance[] = [], extra: Partial<FlowGraph> = {}) =>
  ({ nodes, edges, ...extra }) as FlowGraph;

// The comp's Flow: Load Row → Style → Generate Text, and Load Image into its
// reference pin.
const loadRow = node("loadRow-1", { table: "characters.table.html" });
const style = node("toggle-2", { on_true: "In a painterly style:", text: "Append" });
const text = node("generateText-3", { model: "claude-haiku-4-5" });
const loadImage = node("loadImage-4", { path: "refs/mira.png" });
const portrait = node("generateImage-5", { model: "gpt-image-1", aspect_ratio: "3:4" });
const read = graph(
  [loadRow, style, text, loadImage],
  [
    wire("loadRow-1.selected", "toggle-2.value"),
    wire("toggle-2.text", "generateText-3.prompt"),
    wire("loadImage-4.image", "generateText-3.image_1"),
  ],
);
const proposed = graph(
  [loadRow, { ...style, config: { ...style.config, text: "Prepend" } }, text, portrait],
  [
    wire("loadRow-1.selected", "toggle-2.value"),
    wire("toggle-2.text", "generateText-3.prompt"),
    wire("generateText-3.text", "generateImage-5.prompt"),
  ],
);

const ids = (merged: FlowGraph) => merged.nodes.map((each) => each.id);
const byId = (merged: FlowGraph, id: string) => merged.nodes.find((each) => each.id === id);

describe("mergeFlowChange", () => {
  it("applies the whole change to a graph untouched since the read", () => {
    const { graph: merged, changes, kept } = mergeFlowChange(read, proposed, read);
    expect(ids(merged)).toEqual(["loadRow-1", "toggle-2", "generateText-3", "generateImage-5"]);
    expect(byId(merged, "toggle-2")?.config.text).toBe("Prepend");
    expect(merged.edges.map((edge) => edge.id)).toEqual([
      "e-loadRow-1-selected-toggle-2-value",
      "e-toggle-2-text-generateText-3-prompt",
      "e-generateText-3-text-generateImage-5-prompt",
    ]);
    expect(changes).toEqual([
      { kind: "changed", node: "toggle-2", values: [{ config: "text" }] },
      { kind: "removed", node: "loadImage-4" },
      { kind: "added", node: "generateImage-5" },
      { kind: "wire", node: "generateText-3", port: "image_1", from: { node: "loadImage-4", port: "image" } },
      { kind: "wire", node: "generateImage-5", port: "prompt", to: { node: "generateText-3", port: "text" } },
    ]);
    expect(kept).toEqual([]);
  });

  it("takes away a wire whose two nodes stay", () => {
    const theirs = graph(read.nodes, read.edges.slice(1));
    const { graph: merged, changes } = mergeFlowChange(read, theirs, read);
    expect(merged.edges).toEqual(theirs.edges);
    expect(changes).toEqual([
      { kind: "wire", node: "toggle-2", port: "value", from: { node: "loadRow-1", port: "selected" } },
    ]);
  });

  it("changes nothing when the change changes nothing", () => {
    const live = graph([...read.nodes, node("note-9")], read.edges);
    const merged = mergeFlowChange(read, read, live);
    expect(merged).toEqual({ graph: live, changes: [], kept: [] });
  });

  it("keeps the user's value where both changed it, and applies the rest", () => {
    const live = graph(
      [loadRow, { ...style, config: { ...style.config, text: "Replace" } }, text, loadImage],
      read.edges,
    );
    const { graph: merged, changes, kept } = mergeFlowChange(read, proposed, live);
    expect(byId(merged, "toggle-2")?.config.text).toBe("Replace");
    expect(kept).toEqual([
      { kind: "value", node: "toggle-2", value: { config: "text" }, yours: "Replace", theirs: "Prepend" },
    ]);
    expect(changes.map((change) => change.kind)).toEqual(["removed", "added", "wire", "wire"]);
  });

  it("reads one config key apart from another of the same node", () => {
    const live = graph(
      [loadRow, { ...style, config: { ...style.config, on_true: "Painterly:" } }, text, loadImage],
      read.edges,
    );
    const { graph: merged, kept } = mergeFlowChange(read, proposed, live);
    expect(byId(merged, "toggle-2")?.config).toEqual({ on_true: "Painterly:", text: "Prepend" });
    expect(kept).toEqual([]);
  });

  it("is no conflict when both made the same edit", () => {
    const live = graph([loadRow, proposed.nodes[1], text, loadImage], read.edges);
    const { changes, kept } = mergeFlowChange(read, proposed, live);
    expect(changes.find((change) => change.kind === "changed")).toBeUndefined();
    expect(kept).toEqual([]);
  });

  it("drops a config key the change deletes", () => {
    const theirs = graph([loadRow, { ...style, config: { text: "Append" } }, text, loadImage], read.edges);
    const { graph: merged, changes } = mergeFlowChange(read, theirs, read);
    expect(byId(merged, "toggle-2")?.config).toEqual({ text: "Append" });
    expect(changes).toEqual([{ kind: "changed", node: "toggle-2", values: [{ config: "on_true" }] }]);
  });

  it("decides a node's own fields one by one, its position as one value", () => {
    const moved = { x: 40, y: 80 };
    const theirs = graph(
      [loadRow, { ...style, label: "Style", position: { x: 10, y: 0 } }, text, loadImage],
      read.edges,
    );
    const live = graph([loadRow, { ...style, position: moved }, text, loadImage], read.edges);
    const { graph: merged, changes, kept } = mergeFlowChange(read, theirs, live);
    expect(byId(merged, "toggle-2")).toMatchObject({ label: "Style", position: moved });
    expect(changes).toEqual([{ kind: "changed", node: "toggle-2", values: [{ field: "label" }] }]);
    expect(kept).toEqual([
      { kind: "value", node: "toggle-2", value: { field: "position" }, yours: moved, theirs: { x: 10, y: 0 } },
    ]);
  });

  describe("a node the change removes", () => {
    it("stays, with its wires, when the user edited it since", () => {
      const edited = { ...loadImage, config: { path: "refs/mira-2.png" } };
      const live = graph([loadRow, style, text, edited], read.edges);
      const { graph: merged, changes, kept } = mergeFlowChange(read, proposed, live);
      expect(byId(merged, "loadImage-4")).toEqual(edited);
      expect(merged.edges.some((edge) => edge.source === "loadImage-4")).toBe(true);
      expect(kept).toEqual([{ kind: "node", node: "loadImage-4" }]);
      expect(changes.some((change) => change.kind === "removed")).toBe(false);
    });

    it("stays when the user wired it since", () => {
      const live = graph(read.nodes, [...read.edges, wire("loadImage-4.image", "generateText-3.image_2")]);
      const { graph: merged, kept } = mergeFlowChange(read, proposed, live);
      expect(byId(merged, "loadImage-4")).toEqual(loadImage);
      expect(merged.edges.filter((edge) => edge.source === "loadImage-4")).toHaveLength(2);
      expect(kept).toEqual([{ kind: "node", node: "loadImage-4" }]);
    });

    it("goes when the user only edited something else", () => {
      const live = graph([loadRow, style, { ...text, label: "Describe" }, loadImage], read.edges);
      const { graph: merged } = mergeFlowChange(read, proposed, live);
      expect(byId(merged, "loadImage-4")).toBeUndefined();
      expect(merged.edges.some((edge) => edge.source === "loadImage-4")).toBe(false);
    });
  });

  describe("a node the user removed since the read", () => {
    it("stays removed, and the change's wire into it is dropped", () => {
      const theirs = graph(
        [loadRow, { ...style, config: { ...style.config, text: "Prepend" } }, text, loadImage],
        [...read.edges, wire("loadRow-1.selected", "toggle-2.on_false")],
      );
      const live = graph([loadRow, text, loadImage], [wire("loadImage-4.image", "generateText-3.image_1")]);
      const { graph: merged, changes, kept } = mergeFlowChange(read, theirs, live);
      expect(ids(merged)).toEqual(["loadRow-1", "generateText-3", "loadImage-4"]);
      expect(merged.edges).toEqual(live.edges);
      expect(changes).toEqual([]);
      expect(kept).toEqual([{ kind: "gone", node: "toggle-2" }]);
    });

    it("says nothing when the change left it as it was", () => {
      const live = graph([loadRow, text, loadImage], []);
      const { kept } = mergeFlowChange(read, read, live);
      expect(kept).toEqual([]);
    });

    it("drops a wire the change draws from it, which its gone names", () => {
      const theirs = graph(read.nodes, [...read.edges, wire("loadImage-4.image", "generateText-3.image_2")]);
      const live = graph([loadRow, style, text], read.edges.slice(0, 2));
      const { graph: merged, changes, kept } = mergeFlowChange(read, theirs, live);
      expect(merged.edges).toEqual(live.edges);
      expect(changes).toEqual([]);
      expect(kept).toEqual([{ kind: "gone", node: "loadImage-4" }]);
    });
  });

  it("gives a new node a fresh id when the user has used its id since, and its wire follows", () => {
    const writers = node("generateImage-5", { model: "flux" });
    const live = graph([...read.nodes, writers], read.edges);
    const { graph: merged, changes } = mergeFlowChange(read, proposed, live);
    expect(byId(merged, "generateImage-5")).toEqual(writers);
    expect(byId(merged, "generateImage-6")?.config).toEqual(portrait.config);
    expect(changes).toContainEqual({ kind: "added", node: "generateImage-6", proposedId: "generateImage-5" });
    expect(merged.edges.at(-1)).toEqual(wire("generateText-3.text", "generateImage-6.prompt"));
  });

  it("takes a renamed For Each's End along with it, so each pair stays its own", () => {
    const pair = (x: number) => [
      node("forEach-1", {}, { position: { x, y: 0 } }),
      node("forEachEnd-2", { forEach: "forEach-1" }, { position: { x: x + 300, y: 0 } }),
    ];
    const { graph: merged } = mergeFlowChange(graph([]), graph(pair(0)), graph(pair(500)));
    expect(merged.nodes.map((each) => [each.id, each.config.forEach])).toEqual([
      ["forEach-1", undefined],
      ["forEachEnd-2", "forEach-1"],
      ["forEach-3", undefined],
      ["forEachEnd-4", "forEach-3"],
    ]);
  });

  it("takes a new node the user added the same way, wire and all, as there already", () => {
    const live = graph(
      [...read.nodes, portrait],
      [...read.edges, wire("generateText-3.text", "generateImage-5.prompt")],
    );
    const merged = mergeFlowChange(read, proposed, live);
    expect(ids(merged.graph).filter((id) => id.startsWith("generateImage"))).toEqual(["generateImage-5"]);
    expect(merged.changes.some((change) => change.kind === "added")).toBe(false);
    expect(merged.graph.edges.filter((edge) => edge.target === "generateImage-5")).toHaveLength(1);
  });

  it("keeps the user's wire into an input both rewired", () => {
    const theirs = graph(read.nodes, [...read.edges.slice(0, 2), wire("loadRow-1.selected", "generateText-3.image_1")]);
    const live = graph(read.nodes, [...read.edges.slice(0, 2), wire("toggle-2.text", "generateText-3.image_1")]);
    const { graph: merged, changes, kept } = mergeFlowChange(read, theirs, live);
    expect(merged.edges).toEqual(live.edges);
    expect(changes).toEqual([]);
    expect(kept).toEqual([
      {
        kind: "wire",
        node: "generateText-3",
        port: "image_1",
        yours: { node: "toggle-2", port: "text" },
        theirs: { node: "loadRow-1", port: "selected" },
      },
    ]);
  });

  it("rewires an input in place", () => {
    const theirs = graph(read.nodes, [
      read.edges[0],
      wire("loadRow-1.selected", "generateText-3.prompt"),
      read.edges[2],
    ]);
    const { graph: merged, changes } = mergeFlowChange(read, theirs, read);
    expect(merged.edges).toEqual(theirs.edges);
    expect(changes).toEqual([
      {
        kind: "wire",
        node: "generateText-3",
        port: "prompt",
        from: { node: "toggle-2", port: "text" },
        to: { node: "loadRow-1", port: "selected" },
      },
    ]);
  });

  it("never takes or reports what an Applet's frame wrote", () => {
    const applet = node("applet-7", { appletPath: "tools/grade.applet.html", state: { level: 1 }, outputs: { a: 1 } });
    const base = graph([applet]);
    const theirs = graph([{ ...applet, config: { ...applet.config, state: { level: 9 }, appletHash: "x" } }]);
    const live = graph([{ ...applet, config: { ...applet.config, state: { level: 2 } } }]);
    const { graph: merged, changes, kept } = mergeFlowChange(base, theirs, live);
    expect(merged.nodes[0].config).toEqual({ ...applet.config, state: { level: 2 }, appletHash: "x" });
    expect(changes).toEqual([{ kind: "changed", node: "applet-7", values: [{ config: "appletHash" }] }]);
    expect(kept).toEqual([]);
  });

  it("leaves out a new Applet node's frame", () => {
    const applet = node("applet-7", { appletPath: "tools/grade.applet.html", state: { level: 9 } });
    const { graph: merged } = mergeFlowChange(graph([]), graph([applet]), graph([]));
    expect(merged.nodes[0].config).toEqual({ appletPath: "tools/grade.applet.html" });
  });

  describe("a node whose type changed", () => {
    const swapped = { ...loadImage, type: "loadVideo", config: { path: "refs/mira.mp4" } };
    const theirs = graph([loadRow, style, text, swapped], read.edges);

    it("is taken whole when the user left the node alone", () => {
      const { graph: merged, changes } = mergeFlowChange(read, theirs, read);
      expect(byId(merged, "loadImage-4")).toEqual(swapped);
      expect(changes).toEqual([{ kind: "changed", node: "loadImage-4", values: [{ field: "type" }] }]);
    });

    it("loses whole to an edit the user made since", () => {
      const live = graph([loadRow, style, text, { ...loadImage, label: "Mira" }], read.edges);
      const { graph: merged, kept } = mergeFlowChange(read, theirs, live);
      expect(byId(merged, "loadImage-4")?.type).toBe("loadImage");
      expect(kept).toEqual([
        { kind: "value", node: "loadImage-4", value: { field: "type" }, yours: "loadImage", theirs: "loadVideo" },
      ]);
    });
  });

  it("merges the graph's own fields, but never where the graph looks or which mode it opens in", () => {
    const base = graph([], [], { viewport: { x: 0, y: 0, zoom: 1 }, runAppModeOrder: 0 });
    const theirs = graph([], [], { viewport: { x: 9, y: 9, zoom: 2 }, appModeActive: true, runAppModeOrder: 3 });
    const { graph: merged, changes } = mergeFlowChange(base, theirs, base);
    expect(merged).toEqual({ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 }, runAppModeOrder: 3 });
    expect(changes).toEqual([{ kind: "graph", field: "runAppModeOrder" }]);
  });

  it("keeps what the user added since, in its place", () => {
    const added = node("note-9");
    const live = graph([loadRow, added, style, text, loadImage], read.edges);
    const { graph: merged } = mergeFlowChange(read, proposed, live);
    expect(ids(merged)).toEqual(["loadRow-1", "note-9", "toggle-2", "generateText-3", "generateImage-5"]);
  });
});
