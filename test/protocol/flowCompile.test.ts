import { describe, expect, it } from "vitest";
import { analyzeFlow, planRefresh, prepareRun } from "../../src/protocol/flowCompile.ts";
import type { PortValue } from "../../src/protocol/flowExecutors.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";

const node = (id: string, type: string, config: Record<string, unknown> = {}): FlowNodeInstance => ({
  id,
  type,
  position: { x: 0, y: 0 },
  config,
});

const wire = (source: string, sourcePort: string, target: string, targetPort: string): FlowEdgeInstance => ({
  id: `${source}.${sourcePort}>${target}.${targetPort}`,
  source,
  sourcePort,
  target,
  targetPort,
});

// A Table's rows through a For Each zone holding a Generate Text, and a
// branch beside it.
const zoned: FlowGraph = {
  nodes: [
    node("rows", "loadTableRows", { tablePath: "shots.table.html" }),
    node("each", "forEach"),
    node("field", "getField", { field1Key: "title" }),
    node("ask", "prompt"),
    node("gen", "generateText"),
    node("end", "forEachEnd", { forEach: "each" }),
    node("aside", "text", { text: "beside" }),
  ],
  edges: [
    wire("rows", "rows", "each", "list"),
    wire("each", "item", "field", "object"),
    wire("field", "field_1", "ask", "text"),
    wire("ask", "prompt", "gen", "prompt"),
    wire("gen", "text", "end", "value_1"),
  ],
};

const item: Record<string, PortValue> = {
  item: { type: "object", value: { title: "B" } },
  index: { type: "number", value: 2 },
};

const disabled = (each: FlowNodeInstance): FlowNodeInstance => ({ ...each, mode: "disabled" });

const ids = (graph: FlowGraph) => graph.nodes.map((each) => each.id).sort();

describe("analyzing a document", () => {
  // Found, not refused: a run fails only the nodes it reaches.
  it("holds every problem the file has, a disabled branch's and a text-only one's included", () => {
    const graph: FlowGraph = {
      nodes: [{ ...node("off", "showText"), mode: "disabled" }, node("ghost", "futureNode"), node("off", "text")],
      edges: [],
    };
    const analysis = analyzeFlow(graph);
    expect(analysis.problems.map(({ code, node }) => [code, node])).toEqual([
      ["unknownType", "ghost"],
      ["duplicateId", "off"],
    ]);
    expect(analysis.leftOut.has("off")).toBe(true);
    expect(analyzeFlow(zoned).problems).toEqual([]);
  });
});

describe("preparing every node's run", () => {
  it("runs the whole document, its zone looping", () => {
    const prepared = prepareRun(analyzeFlow(zoned), { flowPath: "t.flow.html", target: { kind: "all" } });
    expect(prepared.graph).toBe(zoned);
    expect([...prepared.loops.keys()]).toEqual(["each"]);
    expect(prepared.ownedBy.get("gen")).toBe("each");
    expect(prepared.waitsOn.get("each")).toEqual(new Set(["rows"]));
    expect(prepared.needs.map((need) => need.nodeId)).toEqual(["rows", "gen"]);
  });
});

describe("preparing a node's Generate", () => {
  const generate = (graph: FlowGraph, remembered?: Record<string, PortValue>) =>
    prepareRun(analyzeFlow(graph), {
      flowPath: "t.flow.html",
      target: { kind: "node", nodeId: "gen", remembered: (forEach) => (forEach === "each" ? remembered : undefined) },
    });

  it("runs the whole list before any run reached the zone", () => {
    const prepared = generate(zoned);
    expect(prepared && ids(prepared.graph)).toEqual(["ask", "each", "field", "gen", "rows"]);
    expect([...(prepared?.loops.keys() ?? [])]).toEqual(["each"]);
  });

  it("runs once on the remembered item, asking nothing of what built the list", () => {
    const prepared = generate(zoned, item);
    expect(prepared && ids(prepared.graph)).toEqual(["ask", "each", "field", "gen"]);
    expect(prepared?.given).toEqual(new Map([["each", item]]));
    expect(prepared?.loops.size).toBe(0);
    expect(prepared?.zones.has("each")).toBe(true);
    expect(prepared?.needs.map((need) => need.nodeId)).toEqual(["gen"]);
  });

  // Cut at the remembered For Each first, the part would no longer hold the
  // disabled node, and the Generate would run on an item from a list the
  // document now leaves out.
  it("declines once what lists the zone's items is disabled, remembered item or not", () => {
    const disabled: FlowGraph = {
      ...zoned,
      nodes: zoned.nodes.map((each) => (each.id === "rows" ? { ...each, mode: "disabled" } : each)),
    };
    expect(generate(disabled, item)).toBeUndefined();
    expect(generate(disabled)).toBeUndefined();
  });

  it("declines a node that is gone", () => {
    const gone = prepareRun(analyzeFlow(zoned), {
      flowPath: "t.flow.html",
      target: { kind: "node", nodeId: "nope" },
    });
    expect(gone).toBeUndefined();
  });
});

describe("preparing a Button's click", () => {
  const toolkit: FlowGraph = {
    nodes: [
      node("go", "button"),
      node("show", "showResult"),
      node("say", "prompt", { text: "Translate:" }),
      node("join", "joinText", { separator: "" }),
      node("stray", "text", { text: "never clicked" }),
      node("off", "button"),
    ],
    edges: [
      wire("say", "text", "join", "text_1"),
      wire("go", "selection", "join", "text_2"),
      wire("join", "text", "show", "text"),
    ],
  };
  const click = (graph: FlowGraph, buttonId: string) =>
    prepareRun(analyzeFlow(graph), { flowPath: "t.flow.html", target: { kind: "button", buttonId } });

  it("runs the Button first, then what it reaches and what those need", () => {
    const prepared = click(toolkit, "go");
    expect(prepared && ids(prepared.graph)).toEqual(["go", "join", "say", "show"]);
    expect(prepared?.lead).toBe("go");
  });

  it("declines a Button that is gone or disabled, and a node that is no Button", () => {
    const disabled: FlowGraph = {
      ...toolkit,
      nodes: toolkit.nodes.map((each) => (each.id === "off" ? { ...each, mode: "disabled" } : each)),
    };
    expect(click(disabled, "off")).toBeUndefined();
    expect(click(toolkit, "nope")).toBeUndefined();
    expect(click(toolkit, "stray")).toBeUndefined();
  });
});

describe("knowing before a run what only a user gives it", () => {
  const all = (graph: FlowGraph) =>
    prepareRun(analyzeFlow(graph), { flowPath: "t.flow.html", target: { kind: "all" } });
  const needs = (graph: FlowGraph) => all(graph).userNeeds.map(({ nodeId, need }) => [nodeId, need]);

  it("names a Load Image with nothing to read, and no other", () => {
    const graph: FlowGraph = {
      nodes: [
        node("pick", "loadImage"),
        node("stored", "loadImage", { imagePath: "images/a.png" }),
        node("maybe", "loadImage", { optional: "true" }),
        node("where", "text", { text: "images/b.png" }),
        node("wired", "loadImage"),
      ],
      edges: [wire("where", "text", "wired", "path")],
    };
    expect(needs(graph)).toEqual([["pick", "pickedImage"]]);
  });

  it("names what acts on the document a toolkit button was clicked in", () => {
    const graph: FlowGraph = {
      nodes: [node("doc", "currentDocument"), node("put", "replaceSelection"), node("go", "button")],
      edges: [wire("doc", "selection", "put", "text")],
    };
    expect(needs(graph)).toEqual([
      ["doc", "document"],
      ["put", "document"],
      ["go", "document"],
    ]);
  });

  it("names an Applet a run has to call, which only a window can", () => {
    const port = { id: "a", type: "text" };
    const applet = (id: string, inputs: unknown[], outputs: unknown[]) =>
      node(id, "applet", { appletPath: "a.applet.html", ports: { inputs, outputs } });
    const graph: FlowGraph = {
      nodes: [applet("gives", [], [port]), applet("shows", [port], []), applet("both", [port], [port])],
      edges: [],
    };
    expect(needs(graph)).toEqual([["both", "window"]]);
  });

  it("leaves out what the run never starts, and what it is given", () => {
    const graph: FlowGraph = {
      nodes: [
        { ...node("off", "loadImage"), mode: "disabled" },
        node("fed", "showText"),
        node("pick", "loadImage"),
        node("ghost", "loadImage"),
      ],
      edges: [wire("off", "name", "fed", "text"), wire("nowhere", "text", "ghost", "path")],
    };
    expect(needs(graph)).toEqual([
      ["pick", "pickedImage"],
      ["ghost", "pickedImage"],
    ]);
    const given = new Map([["pick", { name: { type: "text" as const, value: "a" } }]]);
    const prepared = prepareRun(analyzeFlow(graph), { flowPath: "t.flow.html", target: { kind: "all", given } });
    expect(prepared.userNeeds).toEqual([{ nodeId: "ghost", need: "pickedImage" }]);
  });
});

// A refresh runs with nobody asked, so what it leaves out matters most.
describe("preparing a refresh", () => {
  const text = (value: string): Record<string, PortValue> => ({ text: { type: "text", value } });
  const none = () => undefined;
  // Text and a Generate Text joined into a Show Text, whose text a note takes.
  const mixed: FlowGraph = {
    nodes: [
      node("typed", "text", { text: "a kite" }),
      node("ask", "prompt", { text: "Describe it" }),
      node("gen", "generateText"),
      node("join", "joinText"),
      node("show", "showText"),
      node("alone", "showText"),
      node("write", "writeNote", { notePath: "out.md" }),
      node("after", "showText"),
    ],
    edges: [
      wire("typed", "text", "join", "text_1"),
      wire("typed", "text", "alone", "text"),
      wire("ask", "prompt", "gen", "prompt"),
      wire("gen", "text", "join", "text_2"),
      wire("join", "text", "show", "text"),
      wire("show", "text", "write", "text"),
      wire("write", "path", "after", "text"),
    ],
  };
  const shown = ["show", "alone", "after"];

  it("waits where a node that isn't live has given nothing yet", () => {
    expect(planRefresh(analyzeFlow(mixed), shown, none)).toMatchObject({
      ready: ["alone"],
      waiting: ["show", "after"],
    });
  });

  it("takes a node's last result in its place, and prepares neither it nor what feeds it", () => {
    const last = (id: string) => (id === "gen" ? text("A red kite.") : undefined);
    const target = { kind: "refresh" as const, nodeIds: shown, last };
    const run = prepareRun(analyzeFlow(mixed), { flowPath: "f.flow.html", target });
    expect(run && ids(run.graph)).toEqual(["alone", "gen", "join", "show", "typed"]);
    expect([...(run?.given.keys() ?? [])]).toEqual(["gen"]);
    expect([run?.refreshing, run?.regenerating]).toEqual([true, undefined]);
    expect(run?.needs).toEqual([]);
  });

  it("never runs a node that isn't live, asked for by name or not", () => {
    const target = { kind: "refresh" as const, nodeIds: ["gen", "write", "ghost"], last: () => text("x") };
    expect(prepareRun(analyzeFlow(mixed), { flowPath: "f.flow.html", target })).toBeUndefined();
  });

  it("waits behind a disabled node, whatever ran before", () => {
    const off = { ...mixed, nodes: mixed.nodes.map((each) => (each.id === "typed" ? disabled(each) : each)) };
    expect(planRefresh(analyzeFlow(off), shown, () => text("old"))).toMatchObject({ ready: [], waiting: shown });
  });

  it("leaves a zone's cards to its runs, and shows what the zone last gave", () => {
    const graph: FlowGraph = {
      nodes: [...zoned.nodes, node("inside", "showText"), node("outside", "showObject")],
      edges: [...zoned.edges, wire("field", "field_1", "inside", "text"), wire("end", "values_1", "outside", "object")],
    };
    const plan = planRefresh(analyzeFlow(graph), ["inside", "outside"], (id) => (id === "end" ? {} : undefined));
    expect([plan.ready, plan.waiting]).toEqual([["outside"], []]);
  });

  it("draws a Load Canvas with the saved layer where a wire has brought nothing", () => {
    const graph: FlowGraph = {
      nodes: [
        node("typed", "text", { text: "Eureka!" }),
        node("image", "generateImage"),
        node("canvas", "loadCanvas", { canvasPath: "a.canvas.html" }),
      ],
      edges: [wire("typed", "text", "canvas", "l_00000001.text"), wire("image", "image", "canvas", "l_00000002.image")],
    };
    const analysis = analyzeFlow(graph);
    const plan = planRefresh(analysis, ["canvas"], none);
    expect([plan.ready, [...plan.given]]).toEqual([["canvas"], [["image", {}]]]);
    // The same object each time: an editor compares what a card was given.
    expect(planRefresh(analysis, ["canvas"], none).given.get("image")).toBe(plan.given.get("image"));
  });
});
