import { describe, expect, it } from "vitest";
import { applyRunInputs, FlowInputError, flowRunInputs, flowRunOutputs } from "../../src/protocol/flowInputs.ts";
import { nodePorts } from "../../src/protocol/flowNodes.ts";
import type { FlowGraph } from "../../src/protocol/types.ts";

const graph: FlowGraph = {
  nodes: [
    {
      id: "join-1",
      type: "joinText",
      label: "Greeting",
      position: { x: 0, y: 0 },
      config: { text_1: "hello", separator: ", " },
      exposed: ["text_1", "text", "text_4"],
      appModeOrder: 2,
    },
    {
      id: "toggle-1",
      type: "toggleText",
      position: { x: 0, y: 0 },
      config: { true: "false" },
      exposed: ["true"],
      appModeOrder: 1,
    },
    { id: "image-1", type: "loadImage", position: { x: 0, y: 0 }, config: {}, exposed: ["imagePath"] },
    { id: "video-1", type: "loadVideo", position: { x: 0, y: 0 }, config: {}, exposed: ["videoPath"] },
    { id: "gen-1", type: "generateText", position: { x: 0, y: 0 }, config: {}, exposed: ["model"] },
    // Connect-only sockets are never inputs, even if a hand-edited file says so.
    { id: "gen-2", type: "generateText", position: { x: 0, y: 0 }, config: {}, exposed: ["context"] },
  ],
  edges: [],
};

describe("a flow's run inputs", () => {
  it("takes Match Rows settings as text and integers and exposes its ranked rows as a result", () => {
    const match: FlowGraph = {
      nodes: [
        {
          id: "m",
          type: "matchRows",
          position: { x: 0, y: 0 },
          config: {},
          exposed: ["text", "column", "min_score", "limit", "rows", "top_row", "top_score", "count"],
        },
      ],
      edges: [],
    };
    expect(flowRunInputs(match).map(({ field, type }) => [field, type])).toEqual([
      ["text", "text"],
      ["column", "text"],
      ["min_score", "integer"],
      ["limit", "integer"],
    ]);
    expect(flowRunOutputs(match).map(({ port }) => port)).toEqual(["rows", "top_row", "top_score", "count"]);
    const applied = applyRunInputs(match, { "m.column": "source", "m.min_score": 0, "m.limit": 5 });
    expect(applied.nodes[0].config).toEqual({ column: "source", min_score: "0", limit: "5" });
    expect(() => applyRunInputs(match, { "m.limit": 1.5 })).toThrow(/whole number/);
  });

  it("takes the exposed Text feeding a child filter, leaving the filter socket out of the form", () => {
    const refs: FlowGraph = {
      nodes: [
        { id: "scene", type: "text", position: { x: 0, y: 0 }, config: { text: "99" }, exposed: ["text"] },
        {
          id: "refs",
          type: "resolveReferences",
          config: {
            includeChildren: true,
            filters: [{ id: 2, property: "scene", test: "at-most", values: [] }],
          },
          position: { x: 200, y: 0 },
          exposed: ["filter_2"],
        },
      ],
      edges: [{ id: "e", source: "scene", sourcePort: "text", target: "refs", targetPort: "filter_2" }],
    };
    expect(nodePorts(refs.nodes[1]).inputs).toContainEqual({
      id: "filter_2",
      label: "scene",
      type: "text",
      required: false,
    });
    expect(flowRunInputs(refs)).toEqual([
      { name: "scene.text", nodeId: "scene", field: "text", label: "Text · text", type: "text" },
    ]);
    expect(applyRunInputs(refs, { "scene.text": "160" }).nodes[0].config.text).toBe("160");
    expect(() => applyRunInputs(refs, { "refs.filter_2": "160" })).toThrow(FlowInputError);
  });

  it("are its exposed value-holding fields, typed, in App mode order", () => {
    expect(flowRunInputs(graph)).toEqual([
      { name: "toggle-1.true", nodeId: "toggle-1", field: "true", label: "Toggle · true", type: "boolean" },
      { name: "join-1.text_1", nodeId: "join-1", field: "text_1", label: "Greeting · text_1", type: "text" },
      { name: "join-1.text_4", nodeId: "join-1", field: "text_4", label: "Greeting · text_4", type: "text" },
      { name: "image-1.imagePath", nodeId: "image-1", field: "imagePath", label: "Load Image · Image", type: "path" },
      { name: "video-1.videoPath", nodeId: "video-1", field: "videoPath", label: "Load Video · Video", type: "path" },
      { name: "gen-1.model", nodeId: "gen-1", field: "model", label: "Generate Text (AI) · model", type: "model" },
    ]);
  });

  it("list exposed output ports as outputs, never as inputs", () => {
    expect(flowRunOutputs(graph)).toEqual([
      { name: "join-1.text", nodeId: "join-1", port: "text", label: "Greeting · text" },
    ]);
  });
});

describe("applyRunInputs", () => {
  it("overrides the named fields for the run and leaves the graph it was given alone", () => {
    const applied = applyRunInputs(graph, { "join-1.text_1": "hi", "join-1.text_4": "there", "toggle-1.true": true });
    expect(applied.nodes[0].config).toEqual({ text_1: "hi", text_4: "there", separator: ", " });
    expect(applied.nodes[1].config).toEqual({ true: "true" });
    expect(graph.nodes[0].config).toEqual({ text_1: "hello", separator: ", " });
    expect(graph.nodes[1].config.true).toBe("false");
  });

  it("refuses a name the flow does not take, listing the ones it does", () => {
    expect(() => applyRunInputs(graph, { "join-1.separator": "; " })).toThrow(FlowInputError);
    expect(() => applyRunInputs(graph, { "gen-2.context": "x" })).toThrow(/takes no input.*It takes: toggle-1\.true/);
  });

  it("refuses a value of the wrong type", () => {
    expect(() => applyRunInputs(graph, { "toggle-1.true": "yes" })).toThrow(/takes true or false/);
    expect(() => applyRunInputs(graph, { "join-1.text_1": 3 })).toThrow(/takes a string/);
  });
});

// A Prompt's text and a Choice's pick are values a user sets, so exposing
// them makes a field: an input a caller can pass, never a result.
describe("a field output", () => {
  const fields: FlowGraph = {
    nodes: [
      { id: "prompt-1", type: "prompt", label: "Description", position: { x: 0, y: 0 }, config: {}, exposed: ["text"] },
      {
        id: "choice-1",
        type: "choice",
        position: { x: 0, y: 0 },
        config: { options: "Wide\nClose-up" },
        exposed: ["text"],
      },
    ],
    edges: [],
  };

  it("is a text input, and no output", () => {
    expect(flowRunInputs(fields)).toEqual([
      { name: "prompt-1.text", nodeId: "prompt-1", field: "text", label: "Description · text", type: "text" },
      { name: "choice-1.text", nodeId: "choice-1", field: "text", label: "Choice · text", type: "text" },
    ]);
    expect(flowRunOutputs(fields)).toEqual([]);
  });

  it("sets the node's own value for the run", () => {
    const applied = applyRunInputs(fields, { "prompt-1.text": "A racing driver", "choice-1.text": "Wide" });
    expect(applied.nodes[0].config).toEqual({ text: "A racing driver" });
    expect(applied.nodes[1].config).toEqual({ options: "Wide\nClose-up", text: "Wide" });
  });

  // The wire stands in for the typed value, so there is none to set.
  it.each([
    ["text", "text"],
    ["prompt", "prompt"],
  ])("is a result once a wire into a Prompt's %s stands in for its value", (port, type) => {
    const wired: FlowGraph = {
      nodes: [{ ...fields.nodes[0] }, { id: "from-1", type, position: { x: 0, y: 0 }, config: {} }],
      edges: [{ id: "e", source: "from-1", sourcePort: port, target: "prompt-1", targetPort: port }],
    };
    expect(flowRunInputs(wired)).toEqual([]);
    expect(flowRunOutputs(wired)).toEqual([
      { name: "prompt-1.text", nodeId: "prompt-1", port: "text", label: "Description · text" },
    ]);
    expect(() => applyRunInputs(wired, { "prompt-1.text": "mine" })).toThrow("prompt-1.text");
  });
});

describe("an Int's fields", () => {
  const ints: FlowGraph = {
    nodes: [
      {
        id: "int-1",
        type: "int",
        position: { x: 0, y: 0 },
        config: { value: "3", control: "increment" },
        exposed: ["value", "control", "int"],
      },
    ],
    edges: [],
  };

  // Its output passes on the value as the run found it, so it is a result:
  // the number the run used, once the card has moved on.
  it("make its value a whole-number input and its control a text one, its output a result", () => {
    expect(flowRunInputs(ints)).toEqual([
      { name: "int-1.value", nodeId: "int-1", field: "value", label: "Int · Value", type: "integer" },
      { name: "int-1.control", nodeId: "int-1", field: "control", label: "Int · Control after run", type: "text" },
    ]);
    expect(flowRunOutputs(ints)).toEqual([{ name: "int-1.int", nodeId: "int-1", port: "int", label: "Int · int" }]);
  });

  it("take a whole number for the value, written into the run's config as text", () => {
    expect(applyRunInputs(ints, { "int-1.value": -40 }).nodes[0].config).toEqual({
      value: "-40",
      control: "increment",
    });
    for (const value of ["40", 2.5, 2 ** 53, Number.NaN]) {
      expect(() => applyRunInputs(ints, { "int-1.value": value }), String(value)).toThrow(
        'Input "int-1.value" takes a whole number.',
      );
    }
  });
});

// A node a run leaves out takes nothing and gives nothing, so a caller is
// offered neither, and a value for it is refused like any field not taken.
describe("a node a run leaves out", () => {
  const graph: FlowGraph = {
    nodes: [
      { id: "prompt-1", type: "prompt", position: { x: 0, y: 0 }, config: {}, exposed: ["text"], mode: "disabled" },
      { id: "show-1", type: "showText", position: { x: 0, y: 0 }, config: {}, exposed: ["text"] },
      { id: "prompt-2", type: "prompt", position: { x: 0, y: 0 }, config: {}, exposed: ["text"] },
    ],
    edges: [{ id: "e", source: "prompt-1", sourcePort: "text", target: "show-1", targetPort: "text" }],
  };

  it("is no run input or result, and its node's fed node isn't either", () => {
    expect(flowRunInputs(graph).map((input) => input.name)).toEqual(["prompt-2.text"]);
    expect(flowRunOutputs(graph)).toEqual([]);
    expect(() => applyRunInputs(graph, { "prompt-1.text": "x" })).toThrow(/takes no input "prompt-1\.text"/);
  });
});

describe("a For Each zone's outputs", () => {
  it("are no results: a For Each's and its zone's nodes' have a value per item, its End's lists do not", () => {
    const zone: FlowGraph = {
      nodes: [
        { id: "each-1", type: "forEach", position: { x: 0, y: 0 }, config: {}, exposed: ["index"] },
        { id: "field-2", type: "getField", position: { x: 0, y: 0 }, config: { field1Key: "a" }, exposed: ["field_1"] },
        {
          id: "end-3",
          type: "forEachEnd",
          position: { x: 0, y: 0 },
          config: { forEach: "each-1" },
          exposed: ["list_1"],
        },
      ],
      edges: [
        { id: "e1", source: "each-1", sourcePort: "item", target: "field-2", targetPort: "object" },
        { id: "e2", source: "field-2", sourcePort: "field_1", target: "end-3", targetPort: "value_1" },
      ],
    };
    expect(flowRunOutputs(zone).map((output) => output.name)).toEqual(["end-3.list_1"]);
  });
});
