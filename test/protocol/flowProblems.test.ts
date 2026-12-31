import { describe, expect, it } from "vitest";
import {
  type FlowProblem,
  flowAuthoringProblems,
  flowProblems,
  missingPortIds,
  problemKey,
  problemLine,
} from "../../src/protocol/flowProblems.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";

const at = { x: 0, y: 0 };

// Each problem as a listing shows it, once.
function linesOf(graph: FlowGraph, check: (graph: FlowGraph) => FlowProblem[] = flowProblems): string[] {
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
  return [...new Set(check(graph).map((problem) => problemLine(problem, nodesById)))];
}

const authoring = (graph: FlowGraph) => linesOf(graph, flowAuthoringProblems);

const graph: FlowGraph = {
  nodes: [
    { id: "load-1", type: "loadImage", position: at, config: {} },
    { id: "gen-1", type: "generateText", position: at, config: {}, label: "Writer" },
    { id: "show-1", type: "showText", position: at, config: {} },
    { id: "old-1", type: "kit", position: at, config: {} },
  ],
  edges: [
    { id: "a", source: "load-1", sourcePort: "image", target: "gen-1", targetPort: "image1" },
    { id: "b", source: "load-1", sourcePort: "image", target: "gen-1", targetPort: "image_2" },
    { id: "c", source: "gen-1", sourcePort: "reply", target: "show-1", targetPort: "text" },
    { id: "d", source: "old-1", sourcePort: "out", target: "gen-1", targetPort: "model" },
    { id: "e", source: "gone-1", sourcePort: "text", target: "gen-1", targetPort: "prompt" },
  ],
};

describe("flowProblems", () => {
  it("names each wire into or out of a missing pin, each unknown node, and each wire to no node", () => {
    expect(linesOf(graph)).toEqual([
      'Writer "gen-1": a wire goes into "image1", a pin it doesn\'t have.',
      'Writer "gen-1": a wire comes out of "reply", a pin it doesn\'t have.',
      '"old-1" is a kit node, a type this version of Pragma doesn\'t have.',
      'A wire names "gone-1", a node this Flow doesn\'t have.',
    ]);
  });

  it("finds nothing wrong with a graph whose every wire has its pins", () => {
    expect(flowProblems({ nodes: graph.nodes.slice(0, 3), edges: graph.edges.slice(1, 2) })).toEqual([]);
  });

  it("lists a missing pin once, however many wires name it", () => {
    const [gen] = graph.nodes.slice(1, 2);
    const fanned = [
      ...graph.edges,
      { id: "f", source: "gen-1", sourcePort: "reply", target: "load-1", targetPort: "x" },
    ];
    expect(missingPortIds(gen, fanned, "source")).toEqual(["reply"]);
    expect(missingPortIds(gen, fanned, "target")).toEqual(["image1"]);
  });

  // An editor draws none of these, but a Flow written as text, or an Applet
  // whose pins changed, can hold each.
  it("names a wire joining two types, a broken zone and a loop, each on its node", () => {
    const problems = flowProblems({
      nodes: [
        { id: "img", type: "loadImage", position: at, config: {}, label: "Still" },
        { id: "show", type: "showText", position: at, config: {} },
        { id: "end", type: "forEachEnd", position: at, config: { forEach: "gone" } },
        { id: "a", type: "showText", position: at, config: {} },
        { id: "b", type: "showText", position: at, config: {} },
      ],
      edges: [
        { id: "w", source: "img", sourcePort: "image", target: "show", targetPort: "text" },
        { id: "x", source: "a", sourcePort: "text", target: "b", targetPort: "text" },
        { id: "y", source: "b", sourcePort: "text", target: "a", targetPort: "text" },
      ],
    });
    expect(problems).toEqual([
      {
        code: "typeMismatch",
        node: "show",
        wire: { source: "img", sourcePort: "image", target: "show", targetPort: "text" },
        pin: "text",
        message: "Still's image is wired into text, a pin of another type.",
      },
      { code: "zone", node: "end", message: "Its For Each is gone. Add For Each again, which brings its own End." },
      { code: "loop", node: "a", message: "Its wires lead back into it, so a run never starts it." },
      { code: "loop", node: "b", message: "Its wires lead back into it, so a run never starts it." },
    ]);
  });

  it("names a setting the node can't read, as a run does, and none it can", () => {
    const sepia = (adjust: string): FlowNodeInstance => ({ id: "s", type: "sepia", position: at, config: { adjust } });
    expect(flowProblems({ nodes: [sepia("sepia(teal)")], edges: [] })).toEqual([
      {
        code: "setting",
        node: "s",
        field: "adjust",
        message: `This version of Pragma can't read the settings "sepia(teal)". It reads ones like "sepia(100%)".`,
      },
    ]);
    expect(flowProblems({ nodes: [sepia("sepia(40%)")], edges: [] })).toEqual([]);
  });

  it("finds no loop in wires that only meet again downstream", () => {
    const show = (id: string): FlowNodeInstance => ({ id, type: "showText", position: at, config: {} });
    const wire = (source: string, target: string): FlowEdgeInstance => ({
      id: `${source}>${target}`,
      source,
      sourcePort: "text",
      target,
      targetPort: "text",
    });
    const joined = { nodes: [show("a"), show("b"), show("c"), show("d")], edges: [wire("a", "b"), wire("a", "c")] };
    expect(flowProblems({ ...joined, edges: [...joined.edges, wire("b", "d"), wire("c", "d")] })).toEqual([]);
    expect(flowProblems({ ...joined, edges: [wire("a", "a")] }).map((problem) => problem.node)).toEqual(["a"]);
  });

  // An edit is answered only for the problems it adds, whatever it renamed.
  it("keys a problem by what it is: alike after a rename, apart for another wire", () => {
    const into = (label: string | undefined, targetPort: string): FlowGraph => ({
      nodes: [
        { id: "img", type: "loadImage", position: at, config: {}, label },
        { id: "gen", type: "generateText", position: at, config: {} },
      ],
      edges: [{ id: "w", source: "img", sourcePort: "image", target: "gen", targetPort }],
    });
    const [before] = flowProblems(into(undefined, "prompt"));
    const [renamed] = flowProblems(into("Still", "prompt"));
    const [other] = flowProblems(into(undefined, "model"));
    expect(renamed.message).not.toBe(before.message);
    expect(problemKey(renamed)).toBe(problemKey(before));
    expect([before.code, other.code]).toEqual(["typeMismatch", "typeMismatch"]);
    expect(problemKey(other)).not.toBe(problemKey(before));
  });
});

describe("flowAuthoringProblems", () => {
  const node = (id: string, type: string, config: Record<string, unknown> = {}): FlowNodeInstance => ({
    id,
    type,
    position: at,
    config,
  });
  const wire = (source: string, sourcePort: string, target: string, targetPort: string): FlowEdgeInstance => ({
    id: `${source}:${sourcePort}>${target}:${targetPort}`,
    source,
    sourcePort,
    target,
    targetPort,
  });

  it("finds nothing wrong with a Flow an editor could have drawn", () => {
    expect(
      authoring({
        nodes: [node("p", "prompt", { text: "hi" }), node("g", "generateText", { model: "m" }), node("s", "showText")],
        edges: [wire("p", "prompt", "g", "prompt"), wire("g", "text", "s", "text")],
      }),
    ).toEqual([]);
  });

  it("keeps every problem the editor reports", () => {
    expect(authoring({ nodes: [node("k", "kit")], edges: [] })).toEqual([
      '"k" is a kit node, a type this version of Pragma doesn\'t have.',
    ]);
  });

  it("names a wire joining two types, and two wires into one input", () => {
    expect(
      authoring({
        nodes: [node("n", "loadNote"), node("p", "prompt"), node("s", "showText")],
        edges: [wire("n", "properties", "s", "text"), wire("p", "text", "s", "text")],
      }),
    ).toEqual([
      'Show Text "s": Load Note\'s properties is wired into text, a pin of another type.',
      'Show Text "s": two wires go into "text"; an input takes one.',
    ]);
  });

  it("says what to wire instead of a text into a prompt pin", () => {
    expect(
      authoring({
        nodes: [node("t", "text"), node("g", "generateText", { model: "m" })],
        edges: [wire("t", "text", "g", "prompt")],
      }),
    ).toEqual([
      "Generate Text (AI) \"g\": Text's text is wired into prompt, a pin of another type. Wire the text into a Prompt's text, and that Prompt's prompt here.",
    ]);
  });

  it("names a repeated node id", () => {
    expect(authoring({ nodes: [node("a", "prompt"), node("a", "showText")], edges: [] })).toEqual([
      'Show Text "a": another node is "a" too; a node\'s id names one node.',
    ]);
  });

  // A run reads only the keys a type declares, and a widget's fallback under
  // its port id.
  it("names a config key the type doesn't have, but not a widget's fallback", () => {
    expect(
      authoring({
        nodes: [node("j", "joinText", { text_1: "x", separator: " " }), node("t", "loadRow", { table: "x" })],
        edges: [],
      }),
    ).toEqual(['Load Row "t": its config has "table", which a Load Row node doesn\'t.']);
  });

  // An unknown type is its node's problem, whatever else the node holds.
  it("names a field that isn't the graph's, a wire's or a node's", () => {
    const later = { later: 1 };
    expect(
      authoring({
        nodes: [{ ...node("t", "text"), ...later }, node("s", "showText"), { ...node("k", "kit"), ...later }],
        edges: [{ ...wire("t", "text", "s", "text"), ...later }],
        ...later,
      } as FlowGraph),
    ).toEqual([
      '"k" is a kit node, a type this version of Pragma doesn\'t have.',
      'The graph has "later", a field this version of Pragma doesn\'t read.',
      'Show Text "s": the wire into "text" has "later", a field this version of Pragma doesn\'t read.',
      'Text "t": it has "later", a field this version of Pragma doesn\'t read.',
    ]);
  });

  it("names a checkbox holding anything but the text true or false", () => {
    expect(
      authoring({
        nodes: [node("t", "toggleText", { true: true }), node("i", "loadImage", { optional: "true" })],
        edges: [],
      }),
    ).toEqual(['Toggle "t": "true" holds true; a checkbox holds the text "true" or "false".']);
  });

  // A number a run would read as blank, and text it would fail on.
  it("names a whole-number field holding anything but one written as text", () => {
    expect(
      authoring({
        nodes: [
          node("a", "int", { value: 5 }),
          node("b", "int", { value: "1.5" }),
          node("c", "int", { value: "-8" }),
          node("d", "matchRows", { min_score: "70", limit: 3 }),
        ],
        edges: [],
      }),
    ).toEqual([
      'Int "a": "value" holds 5; it holds a whole number written as text, such as "42".',
      'Int "b": "value" holds "1.5"; it holds a whole number written as text, such as "42".',
      'Match Rows "d": "limit" holds 3; it holds a whole number written as text, such as "42".',
    ]);
  });
});
