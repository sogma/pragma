// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { FLOW_NODE_REGISTRY, nodeCapabilities } from "../../../src/protocol/flowNodes.ts";
import { FOR_EACH_END_TYPE } from "../../../src/protocol/flowZones.ts";
import { resolveDeclaredPath } from "../../../src/protocol/relativeReference.ts";
import type { FlowGraph, FlowNodeInstance } from "../../../src/protocol/types.ts";
import { copyText, type NodeCopy, placeCopy, readCopy } from "../../../web/flow/nodeClipboard.ts";

const node = (id: string, type: string, config: Record<string, unknown> = {}, x = 0, y = 0): FlowNodeInstance => ({
  id,
  type,
  position: { x, y },
  config,
});

const zoneGraph = (): FlowGraph => ({
  nodes: [
    node("rows-1", "loadTableRows", { tablePath: "s.table.html" }),
    node("each-2", "forEach", {}, 300),
    node("field-3", "getField", { field1Key: "title" }, 500),
    node("end-4", "forEachEnd", { forEach: "each-2" }, 800),
  ],
  edges: [
    { id: "e0", source: "rows-1", sourcePort: "rows", target: "each-2", targetPort: "list" },
    { id: "e1", source: "each-2", sourcePort: "item", target: "field-3", targetPort: "object" },
    { id: "e2", source: "field-3", sourcePort: "field_1", target: "end-4", targetPort: "value_1" },
    { id: "e3", source: "each-2", sourcePort: "index", target: "end-4", targetPort: "value_2" },
  ],
});

function counter(start: number) {
  let next = start;
  return (type: string) => `${type}-${next++}`;
}

// A copy out of the Flow at `from`, placed in an empty Flow at `to`.
function pasted(copied: FlowNodeInstance, from: string, to: string): FlowNodeInstance {
  const copy = readCopy(copyText({ nodes: [copied], edges: [] }, copied.id, from) ?? "");
  if (!copy) throw new Error("no copy");
  const [placed] = placeCopy(copy, {
    graph: { nodes: [], edges: [] },
    flowPath: to,
    at: { x: 0, y: 0 },
    newId: counter(9),
  }).nodes;
  return placed;
}

describe("a copy of Flow nodes", () => {
  it("is the Flow format's own entries, marked as a copy and naming its Flow, read back as they were", () => {
    const graph = zoneGraph();
    const text = copyText(graph, "field-3", "projects/a/x.flow.html") ?? "";
    expect(JSON.parse(text)).toEqual({
      pragma: "flow-nodes",
      from: "projects/a/x.flow.html",
      nodes: [graph.nodes[2]],
      edges: [],
    });
    expect(readCopy(text)).toEqual({ from: "projects/a/x.flow.html", nodes: [graph.nodes[2]], edges: [] });
  });

  it("keeps a Button's node name and toolkit appearance separate on paste", () => {
    const appearance = { label: "Shorten selection", buttonLabel: "Tighten", buttonIcon: "scissors" };
    const copied = { ...node("button-1", "button"), ...appearance };
    expect(pasted(copied, "a.flow.html", "b.flow.html")).toMatchObject(appearance);
  });

  it("takes a For Each with its End, from either one, and the wires between them only", () => {
    for (const from of ["each-2", "end-4"]) {
      const copy = readCopy(copyText(zoneGraph(), from, "a.flow.html") ?? "");
      expect(copy?.nodes.map((each) => each.id)).toEqual(["each-2", "end-4"]);
      expect(copy?.edges.map((each) => each.id)).toEqual(["e3"]);
    }
  });

  it("isn't made of a type this version doesn't have", () => {
    expect(copyText({ nodes: [node("later-1", "laterType")], edges: [] }, "later-1", "a.flow.html")).toBeUndefined();
  });

  it("is read only from text marked as one, keeping the known types and the wires between them", () => {
    const marked = (nodes: FlowNodeInstance[], edges: FlowGraph["edges"] = []) =>
      JSON.stringify({ pragma: "flow-nodes", nodes, edges });
    expect(readCopy("notes/a.md")).toBeUndefined();
    expect(readCopy(JSON.stringify({ nodes: [node("text-1", "text")], edges: [] }))).toBeUndefined();
    expect(readCopy(marked([node("later-1", "laterType")]))).toBeUndefined();
    const copy = readCopy(
      marked(
        [node("text-1", "text"), node("later-2", "laterType")],
        [{ id: "w", source: "later-2", sourcePort: "out", target: "text-1", targetPort: "text" }],
      ),
    );
    expect(copy).toEqual({ nodes: [{ ...node("text-1", "text"), size: undefined }].map(readShape), edges: [] });
  });
});

// What the Flow reader gives for a node holding only id, type, position and config.
function readShape(each: FlowNodeInstance): FlowNodeInstance {
  return {
    id: each.id,
    type: each.type,
    typeVersion: undefined,
    position: each.position,
    config: each.config,
    size: undefined,
    label: undefined,
    description: undefined,
    color: undefined,
    buttonLabel: undefined,
    buttonIcon: undefined,
    collapsed: undefined,
    settingsFolded: undefined,
    unusedPinsHidden: undefined,
    mode: undefined,
    exposed: undefined,
    appModeOrder: undefined,
    appModeSize: undefined,
  };
}

describe("placing a copy", () => {
  it("keeps the fields Pragma doesn't read of each node and wire", () => {
    const graph = zoneGraph();
    Object.assign(graph.nodes[1], { tint: "warm" });
    Object.assign(graph.edges[3], { bend: 0.5 });
    const copy = readCopy(copyText(graph, "each-2", "a.flow.html") ?? "") as NodeCopy;
    const placed = placeCopy(copy, { graph, flowPath: "a.flow.html", at: { x: 0, y: 0 }, newId: counter(5) });
    expect(placed.nodes[0]).toMatchObject({ id: "forEach-5", tint: "warm" });
    expect(placed.edges).toEqual([
      {
        id: "e-forEach-5-index-forEachEnd-6-value_2",
        source: "forEach-5",
        sourcePort: "index",
        target: "forEachEnd-6",
        targetPort: "value_2",
        bend: 0.5,
      },
    ]);
  });

  it("renames every node and wire, the new End naming the new For Each", () => {
    const copy = readCopy(copyText(zoneGraph(), "end-4", "a.flow.html") ?? "") as NodeCopy;
    const placed = placeCopy(copy, {
      graph: zoneGraph(),
      flowPath: "a.flow.html",
      at: { x: 0, y: 0 },
      newId: counter(5),
    });
    expect(placed.nodes.map((each) => [each.id, each.config])).toEqual([
      ["forEach-5", {}],
      ["forEachEnd-6", { forEach: "forEach-5" }],
    ]);
    expect(placed.edges).toEqual([
      {
        id: "e-forEach-5-index-forEachEnd-6-value_2",
        source: "forEach-5",
        sourcePort: "index",
        target: "forEachEnd-6",
        targetPort: "value_2",
      },
    ]);
    expect(copy.nodes[1].config).toEqual({ forEach: "each-2" });
  });

  it("puts its top left corner at the point, in whole units, and steps past a copy already there", () => {
    const copy = readCopy(copyText(zoneGraph(), "each-2", "a.flow.html") ?? "") as NodeCopy;
    const graph = { nodes: [], edges: [] } as FlowGraph;
    const place = () => {
      const placed = placeCopy(copy, { graph, flowPath: "a.flow.html", at: { x: 100.4, y: 200.6 }, newId: counter(5) });
      graph.nodes.push(...placed.nodes);
      return placed.nodes.map((each) => each.position);
    };
    expect(place()).toEqual([
      { x: 100, y: 201 },
      { x: 600, y: 201 },
    ]);
    expect(place()).toEqual([
      { x: 130, y: 231 },
      { x: 630, y: 231 },
    ]);
  });

  it("leaves out an End copied without its For Each", () => {
    const copy: NodeCopy = { nodes: [node("end-4", "forEachEnd", { forEach: "each-2" })], edges: [] };
    const placed = placeCopy(copy, {
      graph: zoneGraph(),
      flowPath: "a.flow.html",
      at: { x: 0, y: 0 },
      newId: counter(5),
    });
    expect(placed.nodes).toEqual([]);
  });
});

describe("a copy pasted into a Flow in another folder", () => {
  it("writes each path again from there, naming the entry it named", () => {
    const from = "projects/a/x.flow.html";
    const to = "projects/b/y.flow.html";
    expect(pasted(node("note-1", "loadNote", { notePath: "notes/a.md" }), from, to).config).toEqual({
      notePath: "../a/notes/a.md",
    });
    expect(
      pasted(node("prompt-1", "prompt", { text: "notes/a.md", imagePaths: ["a.png", "/b.png"] }), from, to).config,
    ).toEqual({
      text: "notes/a.md",
      imagePaths: ["../a/a.png", "/b.png"],
    });
    expect(pasted(node("applet-1", "applet", { appletPath: "dial.applet.html" }), from, to).config).toEqual({
      appletPath: "../a/dial.applet.html",
    });
    expect(
      pasted(node("pick-1", "loadFolderNote", { folderPath: "scenes/", notePath: "scenes/one.md" }), from, to).config,
    ).toEqual({ folderPath: "../a/scenes/", notePath: "../a/scenes/one.md" });
  });

  it("keeps a path that names the same entry from there as written, and one that names nothing", () => {
    const from = "projects/a/x.flow.html";
    const config = { imagePath: "lib:footage/still.png", videoPath: "../../../above.mp4" };
    expect(pasted(node("image-1", "loadImage", config), from, "projects/b/y.flow.html").config).toEqual(config);
    const same = { notePath: "notes/a.md" };
    expect(pasted(node("note-1", "loadNote", same), from, "projects/a/z.flow.html").config).toEqual(same);
  });

  // The registry's side of the rule the paste leans on: every path a node
  // declares or takes from a wire sits under a key ending in Path or Paths.
  it("names, through every path a node declares, the entries the original names", () => {
    const [from, to] = ["a/f.flow.html", "b/g.flow.html"];
    const entries = (each: FlowNodeInstance, flowPath: string) => {
      const definition = FLOW_NODE_REGISTRY[each.type];
      const inputKey = definition?.pathInput?.configKey;
      const paths = nodeCapabilities(each).flatMap((capability) => ("path" in capability ? [capability.path] : []));
      if (inputKey) paths.push(String(each.config[inputKey]));
      return paths.map((path) => resolveDeclaredPath(from === flowPath ? "a" : "b", path));
    };
    for (const [type, definition] of Object.entries(FLOW_NODE_REGISTRY)) {
      // Pasted only beside its For Each, and holding no path.
      if (type === FOR_EACH_END_TYPE) continue;
      const config = Object.fromEntries(
        definition.configKeys.map((key) => [key, key.endsWith("Paths") ? [`${key}.md`] : `${key}.md`]),
      );
      const original = node(`${type}-1`, type, config);
      expect(entries(pasted(original, from, to), to), type).toEqual(entries(original, from));
    }
  });
});
