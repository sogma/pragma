// What a canvas change shows in Original, Changes and Edited, and what the
// list and the chat's card say of it.
import { describe, expect, it } from "vitest";
import type {
  CanvasGradientLayer,
  CanvasGroup,
  CanvasImageLayer,
  CanvasLayer,
  CanvasObjectLayer,
  CanvasShapeLayer,
  CanvasTextLayer,
} from "../../src/protocol/canvasFile.ts";
import { DEFAULT_FILM } from "../../src/protocol/canvasFilm.ts";
import { parseGradient } from "../../src/protocol/canvasGradient.ts";
import { type CanvasContent, mergeCanvasChange } from "../../src/protocol/canvasMerge.ts";
import { DEFAULT_LIGHT } from "../../src/protocol/canvasObject.ts";
import { DEFAULT_FONT_WEIGHTS, weightName } from "../../src/protocol/textWeight.ts";
import { canvasDrawing } from "../../web/canvasReview.ts";
import type { LayerFacts } from "../../web/lib/canvasChangeText.ts";
import { EXTRUSION } from "../support/extrusion.ts";

const MASK = { src: "poster.canvas/m.png", x: 0, y: 0, width: 480, height: 320 };
const canvas = (layers: CanvasLayer[], over: Partial<CanvasContent> = {}): CanvasContent => ({
  metadata: [],
  width: 480,
  height: 320,
  layers,
  ...over,
});
const image = (id: string, over: Partial<CanvasImageLayer> = {}): CanvasImageLayer => ({
  id,
  name: id,
  src: `${id}.png`,
  x: 0,
  y: 0,
  opacity: 1,
  ...over,
});
const text = (id: string, over: Partial<CanvasTextLayer> = {}): CanvasTextLayer => ({
  id,
  kind: "text",
  name: id,
  text: id,
  x: 0,
  y: 0,
  size: 44,
  lineHeight: 1.2,
  color: "#000000",
  align: "left",
  opacity: 1,
  ...over,
});
const group = (id: string, layers: CanvasLayer[], over: Partial<CanvasGroup> = {}): CanvasGroup => ({
  id,
  kind: "group",
  name: id,
  opacity: 1,
  isolation: "pass-through",
  layers,
  ...over,
});
const box = (id: string, over: Partial<CanvasShapeLayer> = {}): CanvasShapeLayer => ({
  id,
  kind: "shape",
  name: id,
  shape: "rectangle",
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  color: "#ff0000",
  opacity: 1,
  ...over,
});
const object = (id: string, over: Partial<CanvasObjectLayer> = {}): CanvasObjectLayer => ({
  ...{ id, kind: "object", name: id, model: `${id}.glb`, snapshot: `poster.canvas/${id}.png`, mark: "a" },
  ...{ x: 0, y: 0, width: 100, height: 100, opacity: 1, view: { turn: 0, tilt: 0, lens: 50 } },
  ...over,
});
const gradient = (text: string) => {
  const read = parseGradient(text);
  if (!read) throw new Error(`no gradient: ${text}`);
  return read;
};
const fade = (id: string, text: string): CanvasGradientLayer => ({
  id,
  kind: "gradient",
  name: id,
  opacity: 1,
  gradient: gradient(text),
});

const FACTS: LayerFacts = {
  ownSize: () => ({ width: 100, height: 100 }),
  fontName: (layer) => layer.fontFamily ?? "Inter",
  weightName: (layer) => weightName(DEFAULT_FONT_WEIGHTS, layer.weight),
  isIsolated: (each) => each.isolation === "isolate" || each.opacity < 1 || each.blend !== undefined,
};
const names = (layers: readonly CanvasLayer[]): unknown[] =>
  layers.map((layer) => (layer.kind === "group" ? [layer.name, names(layer.layers)] : layer.name));
const saidOf = (was: CanvasLayer, now: CanvasLayer) =>
  canvasDrawing({ was: canvas([was]), now: canvas([now]) }, "changes", FACTS)
    .standIn.marks.values()
    .next()
    .value?.said.map(({ label, from, to }) => (from === undefined ? `${label}: ${to}` : `${label}: ${from} → ${to}`));

describe("canvasDrawing", () => {
  const was = canvas([
    text("title", { text: "Morning light" }),
    image("birds", { x: 30 }),
    group("light", [image("sun", { x: 300, y: 90, width: 100, height: 100 }), box("haze")]),
    image("sky"),
  ]);
  const now = canvas([
    text("date", { id: undefined }),
    text("title", { text: "Dawn walk", size: 56, align: "center" }),
    group("light", [image("sun", { x: 150, y: 40, width: 129, height: 129 })]),
    image("sky"),
  ]);

  it("puts what was removed back after the layer it followed, faint on the stage alone", () => {
    const { standIn } = canvasDrawing({ was, now }, "changes", FACTS);
    expect(names(standIn.layers)).toEqual(["date", "title", "birds", ["light", ["sun", "haze"]], "sky"]);
    expect(names(standIn.stage)).toEqual(names(standIn.layers));
    expect(standIn.layers[2].opacity).toBe(1);
    expect(standIn.stage[2].opacity).toBeCloseTo(0.45);
    expect(standIn.marks.get(standIn.layers[2])?.kind).toBe("removed");
    expect(standIn.stage[4].opacity).toBe(1);
  });

  it("marks each change, and the groups that hold one", () => {
    const { standIn } = canvasDrawing({ was, now }, "changes", FACTS);
    const kinds = [...standIn.marks].map(([layer, { kind }]) => [layer.name, kind]);
    expect(Object.fromEntries(kinds)).toEqual({
      date: "added",
      title: "changed",
      birds: "removed",
      sun: "changed",
      haze: "removed",
    });
    expect([...standIn.holding].map(({ name }) => name)).toEqual(["light"]);
  });

  it("shows the canvas as it was, and as it is, plain", () => {
    const original = canvasDrawing({ was, now }, "original", FACTS).standIn;
    const edited = canvasDrawing({ was, now }, "edited", FACTS).standIn;
    expect([names(original.layers), original.marks.size]).toEqual([names(was.layers), 0]);
    expect([names(edited.layers), edited.marks.size]).toEqual([names(now.layers), 0]);
  });

  it("gives the chat a line for each layer, one value told in full and more by name", () => {
    const { lines, count } = canvasDrawing({ was, now }, "changes", FACTS);
    expect(lines.map(({ name, kind, said, target }) => [name, kind, said, target])).toEqual([
      ["date", "added", "added", "date"],
      ["title", "changed", "Text, Size, Align", "title"],
      ["birds", "removed", "removed", "birds"],
      ["sun", "changed", "Position, Scale", "sun"],
      ["haze", "removed", "removed", "haze"],
    ]);
    expect(count).toBe(5);
    const one = canvasDrawing({ was: canvas([text("a")]), now: canvas([text("a", { size: 56 })]) }, "changes", FACTS);
    expect(one.lines[0]).toMatchObject({ name: "a · Size", said: "44 → 56" });
  });

  it("picks the layer a line names", () => {
    const { standIn } = canvasDrawing({ was, now }, "changes", FACTS, 2);
    expect(standIn.picked).toBe(standIn.layers[2]);
  });

  it("says the canvas's own changes first", () => {
    const { lines, standIn } = canvasDrawing(
      {
        was: canvas([], { metadata: [{ key: "client", values: ["A"] }] }),
        now: canvas([], { width: 960, ppi: 300, metadata: [{ key: "client", values: ["B"] }] }),
      },
      "changes",
      FACTS,
      0,
    );
    expect(standIn.said).toEqual([
      { label: "Size", from: "480 × 320", to: "960 × 320" },
      { label: "Resolution", from: "None", to: "300 ppi" },
      { label: "client", from: "A", to: "B" },
    ]);
    expect(lines).toMatchObject([{ name: "Canvas", said: "Size, Resolution, client", target: "canvas" }]);
    expect(standIn.picked).toBe("canvas");
  });

  it("shows each side of a change by its own light, and names the light's change", () => {
    const light = { ...DEFAULT_LIGHT, setup: "sunset" } as const;
    const change = { was: canvas([object("chair")]), now: canvas([object("chair")], { light }) };
    expect(canvasDrawing(change, "original", FACTS).standIn.canvas.light).toBeUndefined();
    const { standIn } = canvasDrawing(change, "changes", FACTS);
    expect(standIn.canvas.light).toEqual(light);
    expect(standIn.said).toEqual([
      {
        label: "Global light",
        from: "Studio, -40°, 45°, 100%, 100%",
        to: "Sunset, -40°, 45°, 100%, 100%",
      },
    ]);
  });

  it("keeps a removed adjustment in the list and off the stage", () => {
    const tint: CanvasLayer = { id: "t", kind: "adjustment", name: "Tint", filter: "sepia", amount: 50, opacity: 1 };
    const { standIn } = canvasDrawing({ was: canvas([tint]), now: canvas([]) }, "changes", FACTS);
    expect([standIn.layers[0].hidden, standIn.stage[0].hidden]).toEqual([undefined, true]);
  });

  it("reads an infinite canvas in the open one's frame", () => {
    const infinite = { infinite: true } as const;
    const before = canvas([image("a"), image("b", { x: 100 }), image("c", { x: 200 })], infinite);
    const after = canvas([image("a", { x: 50 }), image("b", { x: 150 })], { ...infinite, width: 530 });
    const changes = canvasDrawing({ was: before, now: after }, "changes", FACTS).standIn;
    expect([...changes.marks.keys()].map((layer) => [layer.name, (layer as CanvasImageLayer).x])).toEqual([["c", 250]]);
    expect(canvasDrawing({ was: before, now: after }, "original", FACTS).standIn.shift).toEqual({ x: -50, y: -0 });
  });

  it("marks what stayed the user's", () => {
    const base = canvas([text("a"), text("b"), text("c")]);
    const theirs = canvas([text("a", { size: 60, align: "right" })]);
    const live = canvas([text("a", { size: 20 }), text("b", { size: 20 }), text("c")]);
    const merge = mergeCanvasChange(base, theirs, live);
    const { lines, standIn } = canvasDrawing(
      { was: live, now: merge.canvas, nowOf: merge.nowOf, kept: merge.kept },
      "changes",
      FACTS,
    );
    expect(lines.map(({ name, kind, said }) => [name, kind, said])).toEqual([
      ["a", "kept", "changed, yours kept"],
      ["b", "kept", "yours kept"],
      ["c", "removed", "removed"],
    ]);
    expect(standIn.marks.get(standIn.layers[1])?.said).toEqual([{ label: "Kept", to: "You changed it", kept: true }]);
  });
});

describe("what changed in a layer, in words", () => {
  it.each<[string, CanvasLayer, CanvasLayer, string[]]>([
    [
      "an image's scale",
      image("a", { width: 100, height: 100 }),
      image("a", { width: 129, height: 129 }),
      ["Scale: 100% → 129%"],
    ],
    ["an image stretched", image("a"), image("a", { width: 100, height: 50 }), ["Size: Its own → 100 × 50"]],
    [
      "a fitted image's scale",
      image("a", { replacementFit: "crop", width: 9, height: 9 }),
      image("a", { replacementFit: "crop", width: 9, height: 9, scaleX: 120, scaleY: 120 }),
      ["Scale: 100% → 120%"],
    ],
    ["a text box", text("a"), text("a", { width: 200 }), ["Box width: Auto → 200"]],
    [
      "an object's place, its picture unsaid",
      object("a"),
      object("a", { x: 30, snapshot: "poster.canvas/b.png", mark: "b" }),
      ["Position: 0, 0 → 30, 0"],
    ],
    ["an object's light switched off", object("a"), object("a", { unlit: true }), ["Light: Global light → Off"]],
    ["an object's shine", object("a"), object("a", { shine: -65 }), ["Shine: 0% → -65%"]],
    [
      "how an object is seen and lit",
      object("a"),
      object("a", {
        ...{ model: "b.glb", view: { turn: -32, tilt: 14, lens: 85 }, width: 50, height: 50 },
        ...{
          light: { ...DEFAULT_LIGHT, setup: "neon", fillColor: "#0189d2" },
          groundShadow: { amount: 45, softness: 40 },
        },
      }),
      [
        "3D file: a.glb → b.glb",
        "View: 0°, 0°, 50 mm → -32°, 14°, 85 mm",
        "Light: Global light → Neon, -40°, 45°, 100%, 100% #0189d2",
        "Ground shadow: Off → 45%, softness 40%",
        "Size: 100 × 100 → 50 × 50",
      ],
    ],
    ["3D added", text("a"), text("a", { extrusion: EXTRUSION }), ["3D: Added"]],
    ["3D removed", image("a", { extrusion: EXTRUSION }), image("a"), ["3D: Removed"]],
    [
      "3D switched off",
      text("a", { extrusion: EXTRUSION }),
      text("a", { extrusion: { ...EXTRUSION, hidden: true } }),
      ["3D: On → Off"],
    ],
    [
      "3D light switched off",
      text("a", { extrusion: EXTRUSION }),
      text("a", { extrusion: { ...EXTRUSION, unlit: true } }),
      ["3D light: Global light → Off"],
    ],
    [
      "each setting of 3D, its picture unsaid",
      text("a", { extrusion: EXTRUSION }),
      text("a", {
        extrusion: {
          ...{ depth: 90, bevel: 0, edge: "flat", shine: 10, light: DEFAULT_LIGHT },
          ...{ depthColor: "#22305c", bevelColor: "#f2c14e" },
          ...{ view: { turn: 0, tilt: 0, lens: 85 }, snapshot: "poster.canvas/b.png", mark: "b" },
          box: { left: 0, top: 0, width: 9, height: 9 },
        },
      }),
      [
        "3D depth: 60 px → 90 px",
        "3D depth color: None → #22305c",
        "3D bevel: 4 px → 0 px",
        "3D bevel's shape: Round → Flat",
        "3D bevel color: None → #f2c14e",
        "3D shine: 40% → 10%",
        "3D view: -32°, 14°, 50 mm → 0°, 0°, 85 mm",
        "3D light: Global light → Studio, -40°, 45°, 100%, 100%",
        "3D ground shadow: 45%, softness 40% → Off",
      ],
    ],
    ["a font", text("a"), text("a", { fontFamily: "Lora" }), ["Font: Inter → Lora"]],
    ["a weight", text("a"), text("a", { weight: 700 }), ["Weight: Regular → Bold"]],
    [
      "a weight its font draws as the one before",
      text("a", { weight: 650 }),
      text("a", { weight: 700 }),
      ["Weight: 650 → 700"],
    ],
    ["thicker letters", text("a", { thicken: 1.5 }), text("a", { thicken: 2 }), ["Thicken: 1.5% → 2%"]],
    ["letters no longer thickened", text("a", { thicken: 1.5 }), text("a"), ["Thicken: 1.5% → Off"]],
    ["opacity and what it does to a group", group("a", []), group("a", [], { opacity: 0.8 }), ["Opacity: 100% → 80%"]],
    ["a blend", image("a"), image("a", { blend: "multiply" }), ["Blend: Normal → Multiply"]],
    ["visibility", image("a"), image("a", { hidden: true }), ["Visibility: Visible → Hidden"]],
    [
      "a line's ends, not its box",
      box("a", { shape: "line", x: 10, y: 20, width: 100, height: 1 }),
      box("a", { shape: "line", x: 10, y: 20, width: 100, height: 40, direction: "down-right" }),
      ["End: 110, 20 → 110, 60"],
    ],
    [
      "a line turned about",
      box("a", { shape: "line" }),
      box("a", { shape: "line", direction: "left" }),
      ["Start: 0, 5 → 10, 5", "End: 10, 5 → 0, 5"],
    ],
    [
      "what else a line sets",
      box("a", { shape: "line" }),
      box("a", {
        ...{ shape: "line", thickness: 12, lineStyle: "dotted" },
        arrowheads: { start: "none", end: "open", size: 150 },
      }),
      [
        "Thickness: Default → 12 px",
        "Line style: Solid → Dotted",
        "End arrowhead: None → Open",
        "Arrowhead size: 100% → 150%",
      ],
    ],
    [
      "a path closed with one more point",
      box("a", { shape: "path", path: "M0 0 L100 0" }),
      box("a", { shape: "path", path: "M0 0 L100 0 L50 100 Z" }),
      ["Path: Open → Closed", "Points: 2 → 3"],
    ],
    [
      "a path's points moved, and its box with them",
      box("a", { shape: "path", path: "M0 0 L100 0 L50 100 Z" }),
      box("a", { shape: "path", path: "M0 20 L100 0 L50 100 Z", height: 12 }),
      ["Path: Reshaped", "Size: 10 × 10 → 10 × 12"],
    ],
    ["corners", box("a"), box("a", { cornerRadii: [8, 8, 0, 0] }), ["Corners: 0 px → 8, 8, 0, 0 px"]],
    [
      "an effect added, and one changed",
      image("a", { stroke: { width: 3, color: "#000000", position: "outside" } }),
      image("a", {
        stroke: { width: 5, color: "#000000", position: "inside" },
        blur: { radius: 8, edges: "soft" },
      }),
      ["Blur: Added", "Stroke width: 3 px → 5 px", "Stroke position: Outside → Inside"],
    ],
    [
      "Film values in the selected format and the units of their controls",
      image("a", { adjustments: [{ filter: "film", film: DEFAULT_FILM }] }),
      image("a", {
        adjustments: [
          {
            filter: "film",
            hidden: true,
            film: {
              ...DEFAULT_FILM,
              emulsion: "fast",
              format: 8,
              grain: 65,
              seed: 190,
              tint: "#ff6226",
              bloomOff: true,
            },
          },
        ],
      }),
      [
        "Film: On → Off",
        "Film emulsion: Unbacked → High speed",
        "Film format: 35 mm → 8 mm",
        "Film grain amount: 42% → 65%",
        "Film grain size: 1.1× → 3.9×",
        "Film grain seed: 47 → 190",
        "Film halation radius: 18 px → 63 px",
        "Film halation tint: #ff4821 → #ff6226",
        "Film bloom: On → Off",
        "Film bloom radius: 40 px → 140 px",
      ],
    ],
    [
      "a Film adjustment layer's settings and blend",
      { id: "a", kind: "adjustment", name: "a", opacity: 1, filter: "film", film: DEFAULT_FILM },
      {
        id: "a",
        kind: "adjustment",
        name: "a",
        opacity: 0.6,
        blend: "screen",
        filter: "film",
        film: { ...DEFAULT_FILM, grain: 65, halationOff: true },
      },
      ["Grain amount: 42% → 65%", "Halation: On → Off", "Opacity: 100% → 60%", "Blend: Normal → Screen"],
    ],
    [
      "a layer's own look",
      image("a", { adjustments: [{ filter: "brightness-contrast", brightness: 100, contrast: 100 }] }),
      image("a", {
        adjustments: [
          { filter: "brightness-contrast", brightness: 120, contrast: 100 },
          { filter: "sepia", amount: 5 },
        ],
      }),
      ["Brightness: 100% → 120%", "Sepia: Added"],
    ],
    [
      "an adjustment's amount",
      { id: "a", kind: "adjustment", name: "a", opacity: 1, filter: "grayscale", amount: 30 },
      { id: "a", kind: "adjustment", name: "a", opacity: 1, filter: "grayscale", amount: 55 },
      ["Amount: 30% → 55%"],
    ],
    [
      "another adjustment",
      { id: "a", kind: "adjustment", name: "a", opacity: 1, filter: "grayscale", amount: 30 },
      { id: "a", kind: "adjustment", name: "a", opacity: 1, filter: "invert", amount: 100 },
      ["Adjustment: Grayscale → Invert"],
    ],
    [
      "a solid layer's color",
      { id: "a", kind: "solid", name: "a", opacity: 1, color: "#000000" },
      { id: "a", kind: "solid", name: "a", opacity: 1, color: "#3366cc" },
      ["Color: #000000 → #3366cc"],
    ],
    [
      "a gradient's stops, each value apart",
      fade("a", "linear 50 0 50 100, #000000 1 0, #000000 0 100"),
      fade("a", "linear 50 0 50 100, #ff0000 0.5 0, #000000 0 80"),
      ["Stop 1 color: #000000 → #ff0000", "Stop 1 opacity: 100% → 50%", "Stop 2 position: 100% → 80%"],
    ],
    [
      "a gradient's line, moved at either end",
      fade("a", "linear 50 0 50 100, #000000 1 0, #000000 0 100"),
      fade("a", "linear 33.33 0 50 -20, #000000 1 0, #000000 0 100"),
      ["Gradient line: Moved"],
    ],
    [
      "a gradient of the other type",
      fade("a", "linear 50 50 50 100, #000000 1 0, #000000 0 100"),
      fade("a", "radial 50 50 100 50, #000000 1 0, #000000 0 100"),
      ["Gradient: Linear → Radial", "Gradient line: Moved"],
    ],
    [
      "three stops changed, each in full",
      fade("a", "linear 0 0 100 0, #000000 1 0, #000000 1 50, #000000 1 80, #000000 1 100"),
      fade("a", "linear 0 0 100 0, #ff0000 1 0, #00ff00 1 50, #0000ff 1 80, #000000 1 100"),
      ["Stop 1 color: #000000 → #ff0000", "Stop 2 color: #000000 → #00ff00", "Stop 3 color: #000000 → #0000ff"],
    ],
    [
      "more than three stops changed, an added one among them, by their count",
      fade("a", "linear 0 0 100 0, #000000 1 0, #000000 1 50, #000000 1 100"),
      fade("a", "linear 0 0 100 0, #ff0000 1 0, #00ff00 0.5 40, #0000ff 1 50, #ffffff 1 100"),
      ["Stops: 4 changed"],
    ],
    [
      "a stop added before one that changed",
      fade("a", "linear 0 0 100 0, #000000 1 0, #000000 0 100"),
      fade("a", "linear 0 0 100 0, #000000 1 0, #ff0000 0.4 50, #0000ff 0 100"),
      ["Stop 2: None → #ff0000 at 50%, 40% opaque", "Stop 3 color: #000000 → #0000ff"],
    ],
    [
      "a stop removed before one that changed, numbered as they were",
      fade("a", "linear 0 0 100 0, #000000 1 0, #ff0000 1 50, #000000 0 100"),
      fade("a", "linear 0 0 100 0, #000000 1 0, #000000 0 90"),
      ["Stop 2: #ff0000 at 50% → None", "Stop 3 position: 100% → 90%"],
    ],
    ["a mask added", image("a"), image("a", { mask: MASK }), ["Mask: Added"]],
    ["a mask removed", box("a", { mask: MASK }), box("a"), ["Mask: Removed"]],
    [
      "each setting of a mask",
      image("a", { mask: MASK }),
      image("a", { mask: { ...MASK, softness: 12, opacity: 0.6, unlinked: true, hidden: true } }),
      ["Mask: On → Off", "Mask softness: 0 px → 12 px", "Mask opacity: 100% → 60%", "Mask link: Linked → Unlinked"],
    ],
    [
      "a mask painted anew, and one moved alone",
      image("a", { mask: { ...MASK, unlinked: true } }),
      image("a", { mask: { ...MASK, src: "poster.canvas/n.png", x: 8, unlinked: true } }),
      ["Mask picture: Changed", "Mask place: Moved"],
    ],
    [
      "a mask that went with its layer, by the layer's place alone",
      image("a", { mask: MASK }),
      image("a", { x: 30, mask: { ...MASK, x: 30 } }),
      ["Position: 0, 0 → 30, 0"],
    ],
    [
      "a shape's color giving way to a gradient",
      box("a"),
      box("a", { gradient: gradient("linear 0 0 100 0, #000000 1 0, #000000 0 100") }),
      ["Gradient: Solid → Linear"],
    ],
    [
      "a shape's gradient taken off",
      box("a", { gradient: gradient("radial 0 0 100 0, #000000 1 0, #000000 0 100") }),
      box("a"),
      ["Gradient: Radial → Solid"],
    ],
  ])("says %s", (_, before, after, said) => {
    expect(saidOf(before, after)).toEqual(said);
  });

  it("names the group a layer went to, and which way one moved", () => {
    const [a, b, c, d] = [image("a"), image("b"), image("c"), image("d")];
    const { standIn } = canvasDrawing(
      { was: canvas([a, d, b, c, group("g", [])]), now: canvas([c, a, d, group("g", [b])]) },
      "changes",
      FACTS,
    );
    const said = Object.fromEntries([...standIn.marks].map(([layer, mark]) => [layer.name, mark.said]));
    expect(said).toEqual({
      c: [{ label: "Order", to: "Moved up" }],
      b: [{ label: "Group", from: "None", to: "g" }],
    });
  });

  it("says nothing of a picture in 3D drawn anew", () => {
    const again = { ...EXTRUSION, snapshot: "poster.canvas/b.png", mark: "b" };
    expect(saidOf(text("a", { extrusion: EXTRUSION }), text("a", { extrusion: again }))).toBeUndefined();
  });

  it("names a setting it has no words for", () => {
    const later = { ...box("a"), someSetting: { of: 1 } } as CanvasShapeLayer;
    expect(saidOf(box("a"), later)).toEqual(["Some setting: Added"]);
  });
});
