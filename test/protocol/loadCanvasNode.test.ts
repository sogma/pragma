import { describe, expect, it } from "vitest";
import type { CanvasLayer } from "../../src/protocol/canvasFile.ts";
import { nodePorts } from "../../src/protocol/flowNodes.ts";
import { flowProblems } from "../../src/protocol/flowProblems.ts";
import {
  type CanvasPinLayer,
  canvasPinLabel,
  canvasPinLayers,
  describePinlessLayers,
  goneCanvasPinName,
  pinlessLayers,
  readCanvasPinId,
  recordCanvasLayers,
  replacedImageLayers,
  wiredImageLayers,
} from "../../src/protocol/loadCanvasNode.ts";
import type { FlowGraph } from "../../src/protocol/types.ts";
import { EXTRUSION } from "../support/extrusion.ts";

const image = (name: string, id?: string): CanvasLayer => ({
  name,
  src: `${name}.png`,
  x: 0,
  y: 0,
  opacity: 1,
  ...(id ? { id } : {}),
});
const text = (name: string, id?: string): CanvasLayer => ({
  kind: "text",
  name,
  text: name,
  x: 0,
  y: 0,
  size: 12,
  lineHeight: 1.2,
  color: "#000000",
  align: "left",
  opacity: 1,
  ...(id ? { id } : {}),
});

const shape = (name: string, id?: string): CanvasLayer => ({
  kind: "shape",
  name,
  shape: "star",
  x: 0,
  y: 0,
  width: 12,
  height: 12,
  color: "#000000",
  opacity: 1,
  ...(id ? { id } : {}),
});

const CHAIR: CanvasLayer = {
  ...{ kind: "object", id: "l_00000011", name: "Chair", model: "chair.glb", snapshot: "poster.canvas/chair.png" },
  ...{ x: 0, y: 0, width: 12, height: 12, opacity: 1, view: { turn: 0, tilt: 0, lens: 50 } },
};

const FADE: CanvasLayer = {
  kind: "gradient",
  name: "Fade",
  opacity: 1,
  gradient: {
    type: "linear",
    from: { x: 0, y: 0 },
    to: { x: 100, y: 0 },
    stops: [
      { color: "#000000", opacity: 1, place: 0 },
      { color: "#000000", opacity: 0, place: 100 },
    ],
  },
};

const BLUE: CanvasLayer = { kind: "solid", name: "Blue", opacity: 1, color: "#3366cc" };

// The template poster's layers, top first.
const POSTER: CanvasLayer[] = [
  { kind: "adjustment", name: "Black and white", filter: "lut", lut: "panchromatic", opacity: 1, id: "l_0000000a" },
  text("Morning light", "l_5c0e8a13"),
  image("Birds"),
  {
    kind: "adjustment",
    name: "Saturation",
    filter: "hue-saturation",
    hue: 0,
    saturation: 30,
    lightness: 0,
    opacity: 1,
    id: "l_0000000c",
  },
  {
    kind: "group",
    name: "Light",
    opacity: 1,
    isolation: "pass-through",
    layers: [image("Sun", "l_3b96e4f0")],
    id: "l_0000000d",
  },
  image("Sky", "l_e284c7d9"),
];

const RECORDED: CanvasPinLayer[] = [
  { id: "l_5c0e8a13", name: "Morning light", kind: "text" },
  { id: "l_3b96e4f0", name: "Sun", kind: "image" },
  { id: "l_e284c7d9", name: "Sky", kind: "image" },
];

const loadCanvas = (layers: unknown) => ({
  id: "canvas",
  type: "loadCanvas",
  position: { x: 0, y: 0 },
  config: { canvasPath: "poster.canvas.html", layers },
});

describe("a Load Canvas's pins", () => {
  it("are the image and text layers with an id, in groups too, top first, never a shape, a 3D object, a gradient, an adjustment or a group", () => {
    expect(canvasPinLayers(POSTER)).toEqual(RECORDED);
    expect(canvasPinLayers([shape("Badge", "l_0000000e"), CHAIR, ...POSTER])).toEqual(RECORDED);
    expect(canvasPinLayers([{ ...FADE, id: "l_0000000f" }, { ...BLUE, id: "l_00000010" }, ...POSTER])).toEqual(
      RECORDED,
    );
    expect(describePinlessLayers(pinlessLayers([shape("Badge"), { ...CHAIR, id: undefined }, FADE, BLUE]))).toBe("");
    expect(nodePorts(loadCanvas(RECORDED)).inputs).toEqual([
      { id: "l_5c0e8a13.text", type: "text", label: "Morning light", required: false },
      { id: "l_3b96e4f0.image", type: "image", label: "Sun", required: false },
      { id: "l_e284c7d9.image", type: "image", label: "Sky", required: false },
    ]);
    expect(nodePorts(loadCanvas(RECORDED)).outputs.map((port) => port.id)).toEqual([
      "image",
      "name",
      "width",
      "height",
      "aspect_ratio",
      "path",
      "properties",
    ]);
  });

  it("leave out a layer without an id and those sharing one, which the card names", () => {
    const shared = [image("Sea", "l_1"), ...POSTER, image("Shore", "l_1")];
    expect(canvasPinLayers(shared)).toEqual(RECORDED);
    expect(describePinlessLayers(pinlessLayers(shared))).toBe(
      "Birds has no id, so it has no pin. Sea and Shore share an id, so they have no pins.",
    );
    expect(describePinlessLayers(pinlessLayers([image("A"), image("B"), image("C")]))).toBe(
      "A, B and C have no id, so they have no pins.",
    );
    expect(describePinlessLayers(pinlessLayers([image("Sky", "l_2")]))).toBe("");
  });

  it("leave out a layer drawn in 3D, which the card names, and take back one whose depth is off", () => {
    const [harbor, photo] = [text("Harbor", "l_1"), image("Photo", "l_2")];
    const solid = (layer: CanvasLayer, hidden?: true) => ({ ...layer, extrusion: { ...EXTRUSION, hidden } });
    const said = (layers: CanvasLayer[]) => describePinlessLayers(pinlessLayers(layers));
    expect(canvasPinLayers([solid(harbor), solid(photo), ...POSTER] as CanvasLayer[])).toEqual(RECORDED);
    expect(said([solid(harbor)] as CanvasLayer[])).toBe("Harbor is 3D, so it has no pin.");
    // Without an id it is 3D first: giving it one would give no pin either.
    expect(said([solid(harbor), solid(photo), solid(image("Sea")), image("Birds")] as CanvasLayer[])).toBe(
      "Harbor, Photo and Sea are 3D, so they have no pins. Birds has no id, so it has no pin.",
    );
    const flat = [solid(harbor, true), solid(photo, true)] as CanvasLayer[];
    expect(canvasPinLayers(flat).map(({ id }) => id)).toEqual(["l_1", "l_2"]);
    expect(said(flat)).toBe("");
  });

  it("are labeled by the layer's name, one over 20 characters cut to end in an ellipsis", () => {
    expect(canvasPinLabel("Morning light")).toBe("Morning light");
    expect(canvasPinLabel("Twenty characters!!!")).toBe("Twenty characters!!!");
    expect(canvasPinLabel("Lorem Ipsum is simply dummy text of the…")).toBe("Lorem Ipsum is simp…");
    expect(canvasPinLabel("Eighteen chars ok! and more")).toBe("Eighteen chars ok!…");
    expect(canvasPinLabel("🌅".repeat(25))).toBe(`${"🌅".repeat(19)}…`);
  });

  it("split into the layer's id and what they set, a setting this host doesn't know included", () => {
    expect(readCanvasPinId("l_5c0e8a13.text")).toEqual({ id: "l_5c0e8a13", setting: "text" });
    expect(readCanvasPinId("l_5c0e8a13.color")).toEqual({ id: "l_5c0e8a13", setting: "color" });
    for (const id of ["image", ".image", "l_1."]) expect(readCanvasPinId(id)).toBeUndefined();
  });

  it("follow a rename by id, and keep a gone layer whose pin a wire names, as a missing pin by its name", () => {
    const renamed = POSTER.map((layer) => (layer.name === "Morning light" ? { ...layer, name: "Headline" } : layer));
    const withoutSky = renamed.filter((layer) => layer.name !== "Sky");
    const wired = new Set(["l_5c0e8a13.text", "l_e284c7d9.image"]);
    const recorded = recordCanvasLayers(canvasPinLayers(withoutSky), RECORDED, wired);
    expect(recorded).toEqual([
      { id: "l_5c0e8a13", name: "Headline", kind: "text" },
      { id: "l_3b96e4f0", name: "Sun", kind: "image" },
      { id: "l_e284c7d9", name: "Sky", kind: "image", gone: true },
    ]);
    const node = loadCanvas(recorded);
    expect(nodePorts(node).inputs.map((port) => [port.id, port.label])).toEqual([
      ["l_5c0e8a13.text", "Headline"],
      ["l_3b96e4f0.image", "Sun"],
    ]);
    expect(goneCanvasPinName(node.config, "l_e284c7d9.image")).toBe("Sky");
    expect(goneCanvasPinName(node.config, "l_3b96e4f0.image")).toBeUndefined();

    expect(recordCanvasLayers(canvasPinLayers(withoutSky), recorded, new Set())).toHaveLength(2);
    expect(recordCanvasLayers(canvasPinLayers(POSTER), recorded, wired)).toEqual(RECORDED);
  });

  it("keep the wired pin of a layer edited into another kind, gone, beside its new one", () => {
    const sky = RECORDED.find((layer) => layer.name === "Sky");
    const retyped = recordCanvasLayers(
      [{ id: "l_e284c7d9", name: "Sky", kind: "text" }],
      RECORDED,
      new Set(["l_e284c7d9.image"]),
    );
    expect(retyped).toEqual([
      { id: "l_e284c7d9", name: "Sky", kind: "text" },
      { ...sky, gone: true },
    ]);
    const node = loadCanvas(retyped);
    expect(nodePorts(node).inputs.map((port) => port.id)).toEqual(["l_e284c7d9.text"]);
    expect(goneCanvasPinName(node.config, "l_e284c7d9.image")).toBe("Sky");
  });

  it("fail a run through a wire into a gone layer's pin or a setting this host lacks, naming the pin", () => {
    const graph: FlowGraph = {
      nodes: [
        { id: "words", type: "text", position: { x: 0, y: 0 }, config: { text: "Hi" } },
        loadCanvas([...RECORDED.slice(0, 2), { ...RECORDED[2], gone: true }]),
      ],
      edges: [
        { id: "e1", source: "words", sourcePort: "text", target: "canvas", targetPort: "l_e284c7d9.image" },
        { id: "e2", source: "words", sourcePort: "text", target: "canvas", targetPort: "l_5c0e8a13.color" },
        { id: "e3", source: "words", sourcePort: "text", target: "canvas", targetPort: "l_5c0e8a13.text" },
      ],
    };
    expect(flowProblems(graph).map((problem) => [problem.code, problem.message])).toEqual([
      ["missingInput", 'a wire goes into "Sky" (l_e284c7d9.image), a pin it doesn\'t have.'],
      ["missingInput", 'a wire goes into "l_5c0e8a13.color", a pin it doesn\'t have.'],
    ]);
    expect(wiredImageLayers(graph.edges, "canvas")).toEqual(new Set(["l_e284c7d9"]));
  });

  // What a run reads: a layer nothing replaces is drawn from its own file.
  it("are replaced by an image through an adjustment, unless the image is an empty optional pick", () => {
    const graph = (config: Record<string, unknown>): FlowGraph => ({
      nodes: [
        { id: "load", type: "loadImage", position: { x: 0, y: 0 }, config },
        { id: "gray", type: "grayscale", position: { x: 0, y: 0 }, config: {} },
        { id: "film", type: "film", position: { x: 0, y: 0 }, config: {} },
        loadCanvas(RECORDED),
      ],
      edges: [
        { id: "e1", source: "load", sourcePort: "image", target: "gray", targetPort: "media" },
        { id: "e2", source: "gray", sourcePort: "media", target: "film", targetPort: "media" },
        { id: "e3", source: "film", sourcePort: "media", target: "canvas", targetPort: "l_e284c7d9.image" },
      ],
    });
    const replaced = (config: Record<string, unknown>) => [...replacedImageLayers(graph(config), "canvas")];
    expect(replaced({ imagePath: "sky.png", optional: "true" })).toEqual(["l_e284c7d9"]);
    expect(replaced({ optional: "true" })).toEqual([]);
  });

  it("read back a hand-edited config no further than it holds up", () => {
    const node = loadCanvas([
      RECORDED[0],
      { id: "l_1.image", name: "Dotted", kind: "image" },
      { id: "l_2", name: "Shape", kind: "shape" },
      { ...RECORDED[0], name: "Again" },
      { id: "l_3", kind: "image" },
      "Sky",
    ]);
    expect(nodePorts(node).inputs.map((port) => [port.id, port.label])).toEqual([
      ["l_5c0e8a13.text", "Morning light"],
      ["l_3.image", "l_3"],
    ]);
  });
});
