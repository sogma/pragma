import { describe, expect, it } from "vitest";
import {
  EXTRUSION_LIMITS,
  extrusionMark,
  extrusionValue,
  type LayerExtrusion,
  parseExtrusion,
  parseSnapshotBox,
  snapshotBox,
} from "../../src/protocol/canvasExtrusion.ts";
import {
  asImage,
  type CanvasImageLayer,
  type CanvasLayer,
  type CanvasObjectLayer,
  type CanvasPictureLayer,
  type CanvasSolidShape,
  type CanvasSolidText,
  type CanvasTextLayer,
  canvasPaths,
  drawnImages,
  layerPictures,
  mapLayerPaths,
  newCanvasHtml,
  type ParsedCanvas,
  parseCanvasFile,
  withInlinedFiles,
  writeCanvas,
} from "../../src/protocol/canvasFile.ts";
import { parseGradient } from "../../src/protocol/canvasGradient.ts";
import { DEFAULT_LIGHT, DEFAULT_VIEW } from "../../src/protocol/canvasObject.ts";
import { flatTags, withoutIds } from "../support/canvasLayout.ts";
import { EXTRUSION as SOLID } from "../support/extrusion.ts";

const PATH = "posters/poster.canvas.html";
const SIZE = { width: 1080, height: 1350 };
const SUNSET = { setup: "sunset", right: -48, up: 34, key: 130, fill: 140 } as const;

const HARBOR: CanvasSolidText = {
  kind: "text",
  id: "l_4be1c02f",
  name: "Harbor",
  opacity: 1,
  text: "HARBOR",
  x: 240,
  y: 90,
  size: 200,
  lineHeight: 1.2,
  color: "#f2c14e",
  align: "left",
  extrusion: SOLID,
};
const PHOTO: CanvasImageLayer & { extrusion: LayerExtrusion } = {
  id: "l_5be1c02f",
  name: "Photo",
  opacity: 1,
  src: "photo.jpg",
  x: 100,
  y: 200,
  width: 600,
  height: 240,
  extrusion: { ...SOLID, depthColor: "#334455" },
};
const STAR: CanvasSolidShape = {
  kind: "shape",
  id: "l_7be1c02f",
  name: "Star",
  opacity: 1,
  x: 100,
  y: 200,
  width: 600,
  height: 240,
  shape: "star",
  points: 7,
  cornerRadius: 6,
  color: "none",
  stroke: { width: 4, color: "#ff0000", position: "outside" },
  extrusion: SOLID,
};

const read = (html: string): ParsedCanvas => {
  const canvas = parseCanvasFile(html);
  if (!canvas) throw new Error("not a canvas");
  return canvas;
};
const made = (layers: CanvasLayer[], extra: Partial<Parameters<typeof newCanvasHtml>[0]> = {}) =>
  read(newCanvasHtml({ ...SIZE, layers, ...extra }, PATH));
const page = (attributes: string, text = "") =>
  `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10">` +
  `<li data-name="L" ${attributes}>${text}</li></ol></body></html>`;
const IMAGE = 'data-src="a.png"';
const TEXT = 'data-type="text"';
const SHAPE = 'data-type="shape" data-shape="ellipse" data-width="4" data-height="4"';
const NEEDED = 'data-extrusion="60 4 round 40" data-snapshot="b.png" data-snapshot-box="0 0 4 4"';
const saved = (canvas: ParsedCanvas, layers: CanvasLayer[] = canvas.layers) =>
  writeCanvas(canvas, { width: canvas.width, height: canvas.height, layers }, PATH);
const off = <Layer extends CanvasLayer>(layer: Layer & { extrusion: LayerExtrusion }): Layer => ({
  ...layer,
  extrusion: { ...layer.extrusion, hidden: true },
});

describe("layers given depth", () => {
  it("write their depth and their snapshot, and read back as written", () => {
    const own = { ...SOLID, light: SUNSET, view: { ...SOLID.view, roll: -20 } };
    const layers = [{ ...HARBOR, extrusion: own, rotation: 12.5, blend: "multiply" as const }, PHOTO, STAR];
    const canvas = made(layers, { light: { ...SUNSET, setup: "neon" } });
    expect(canvas.readOnly).toBeUndefined();
    expect(canvas.layers).toEqual(layers.map((layer, key) => ({ ...layer, id: expect.any(String), key })));
    const html = flatTags(canvas.html);
    expect(html).toContain('data-light="neon -48 34 130 140"');
    expect(html).toContain(
      'data-extrusion="60 4 round 40" data-view="-32 14 50 -20" data-light="sunset -48 34 130 140" ' +
        'data-ground-shadow="45 40" data-snapshot="poster.canvas/one.png" data-snapshot-mark="9a41c7d20b5e6f18" ' +
        'data-snapshot-box="-35 -20 670 280"',
    );
    expect(html).toContain('data-extrusion="60 4 round 40 #334455"');
  });

  it("draw their snapshot at its box, a text's words staying in its element", () => {
    const html = flatTags(made([HARBOR, PHOTO]).html);
    expect(html).toContain(
      'style="left: 205px; top: 70px; z-index: 2; width: 670px; height: 280px; font-size: 0; ' +
        "background: url('poster.canvas/one.png') 0 0 / 100% 100% no-repeat\">HARBOR</li>",
    );
    expect(html).toContain(
      'style="left: 65px; top: 180px; z-index: 1"><img src="poster.canvas/one.png" alt="" width="670" height="280"></li>',
    );
  });

  it("switch the light off independently of the layer's own light and the whole effect", () => {
    const own = { ...SUNSET, hidden: true };
    const extrusion = { ...PHOTO.extrusion, light: own, unlit: true };
    const canvas = made([{ ...PHOTO, extrusion }, off({ ...STAR, extrusion })]);
    expect(canvas.html).toContain('data-extrusion="60 4 round 40 #334455 unlit"');
    expect(canvas.html).toContain('data-extrusion="60 4 round 40 #334455 unlit hidden"');
    expect(canvas.layers).toMatchObject([{ extrusion }, { extrusion: { ...extrusion, hidden: true } }]);
    expect(saved(canvas)).toBe(canvas.html);
    const lit = saved(canvas, [{ ...PHOTO, key: 0, extrusion: { ...extrusion, unlit: undefined } }, canvas.layers[1]]);
    expect(lit).toBe(canvas.html.replace('#334455 unlit"', '#334455"'));
  });

  it("draw flat while their depth is off, their values kept", () => {
    const flat = ({ extrusion: _solid, ...layer }: typeof HARBOR | typeof PHOTO | typeof STAR) => layer;
    const drawing = (html: string) => flatTags(html).replace(/ data-[\w-]+="[^"]*"/g, "");
    const layers = [HARBOR, PHOTO, STAR];
    const canvas = made(layers.map(off));
    expect(drawing(canvas.html)).toBe(drawing(made(layers.map(flat)).html));
    expect(canvas.html).toContain('data-extrusion="60 4 round 40 hidden"');
    expect(canvas.html).toContain('data-extrusion="60 4 round 40 #334455 hidden"');
    expect(canvas.layers).toMatchObject(layers.map(off).map(({ id: _id, ...layer }) => layer));
    const shown = (from: ParsedCanvas, layers: CanvasLayer[]) =>
      saved(
        from,
        from.layers.map((layer, at) => ({ ...layers[at], id: layer.id, key: at }) as CanvasLayer),
      );
    const on = shown(canvas, layers);
    expect(withoutIds(flatTags(on))).toBe(withoutIds(flatTags(made(layers).html)));
    expect(shown(read(on), layers.map(off))).toBe(canvas.html);
  });

  it("replace a shape's SVG with its snapshot, keeping the stroke in the solid alone", () => {
    const { extrusion, ...flat } = STAR;
    const canvas = made([flat]);
    expect(canvas.html).not.toContain("data-extrusion");
    const on = read(saved(canvas, [{ ...STAR, key: 0 }]));
    expect(on.html).not.toContain("<svg");
    expect(on.html).toContain('data-stroke="4 #ff0000 outside"');
    expect(flatTags(on.html)).toContain(
      'style="left: 65px; top: 180px; z-index: 1"><img src="poster.canvas/one.png" alt="" width="670" height="280"></li>',
    );
    expect(saved(on)).toBe(on.html);
    const moved = saved(
      on,
      mapLayerPaths(on.layers, (src) => `../${src}`),
    );
    expect(moved).toBe(on.html.replaceAll(extrusion.snapshot, `../${extrusion.snapshot}`));
    expect(saved(on, canvas.layers)).toBe(canvas.html);
  });

  it("frame a shape's vignette by the snapshot when shown, with or without a mask", () => {
    const look = { filter: "vignette", vignette: { color: "#000000", amount: 50, size: 75, softness: 50 } } as const;
    for (const mask of [undefined, { src: "poster.canvas/mask.png", x: 0, y: 0, width: 600, height: 240 }]) {
      const canvas = made([{ ...STAR, mask, adjustments: [look] }]);
      expect(canvas.html).toContain("filter: url('#vignette-000000-50-75-50')");
      expect(canvas.html).toContain('<filter id="vignette-000000-50-75-50"');
      expect(saved(canvas)).toBe(canvas.html);
    }
  });

  it("place an image the canvas scales by where it draws flat, and turn it about the same point", () => {
    const fitted: typeof PHOTO = { ...PHOTO, x: 0, y: 0, replacementFit: "fit", rotation: 90 };
    // Fit to the canvas's width, it is 1080 by 432 and starts 459 down.
    const image = asImage(fitted, SIZE);
    expect(image).toEqual({
      id: PHOTO.id,
      name: "Photo",
      opacity: 1,
      src: SOLID.snapshot,
      x: -35,
      y: 439,
      width: 670,
      height: 280,
      rotation: 90,
    });
    expect(asImage({ ...HARBOR, weight: 700, thicken: 2 }, SIZE)).toEqual(asImage(HARBOR, SIZE));
    const html = flatTags(made([fitted]).html);
    expect(html).toContain('data-replacement-fit="fit"');
    expect(html).toContain("left: -35px; top: 439px; transform: rotate(90deg)");
  });

  it("hold their snapshot in their mask's boxes", () => {
    const mask = { src: "poster.canvas/mask.png", x: 0, y: 0, width: 10, height: 10 };
    const canvas = made([
      { ...HARBOR, rotation: 30, mask },
      { ...PHOTO, mask },
    ]);
    const html = flatTags(canvas.html);
    const background = "background: url('poster.canvas/one.png') 0 0 / 100% 100% no-repeat";
    expect(html).toContain(
      `<div style="transform: rotate(30deg); width: 670px; height: 280px; font-size: 0; ${background}">HARBOR</div>`,
    );
    expect(html).toContain('<div><img src="poster.canvas/one.png" alt="" width="670" height="280" style="');
    expect(html).toContain('left: 205px; top: 70px; transform: rotate(30deg); z-index: 2">');
    expect(saved(canvas)).toBe(canvas.html);
    // Without a mask, the element holds it again.
    const bare = canvas.layers.map(({ mask: _mask, ...layer }) => layer as CanvasLayer);
    expect(withoutIds(flatTags(saved(canvas, bare)))).toBe(
      withoutIds(flatTags(made([{ ...HARBOR, rotation: 30 }, PHOTO]).html)),
    );
  });

  it("draw a text layer's stroke through a filter, as an image does", () => {
    const stroke = { width: 4, color: "#ff0000", position: "outside" } as const;
    const flat = made([{ ...off(HARBOR), stroke }]).html;
    expect(flat).toContain("-webkit-text-stroke: 8px #ff0000");
    expect(flat).not.toContain("<filter");
    const solid = made([{ ...HARBOR, stroke }]).html;
    expect(solid).not.toContain("-webkit-text-stroke");
    expect(solid).toContain('<filter id="stroke-outside-4-ff0000"');
  });

  it("keep the canvas's light in the file, switched off too", () => {
    for (const layer of [HARBOR, PHOTO, STAR, off(HARBOR), off(STAR)])
      expect(made([layer], { light: SUNSET }).html).toContain('data-light="sunset -48 34 130 140"');
    const { extrusion: _solid, ...flat } = HARBOR;
    expect(made([flat], { light: SUNSET }).html).not.toContain("data-light");
  });

  it("change nothing but what an edit changed", () => {
    const html = page(
      `title="hi" data-size="8" ${TEXT} data-extrusion=" 60  4 round 40  #AABBCC" data-view="0 0 50" ` +
        'data-snapshot="b.png" data-snapshot-box="0  -0 4 4"',
      "a",
    );
    const canvas = read(html);
    expect(canvas.readOnly).toBeUndefined();
    expect(canvas.layers[0]).toMatchObject({
      extrusion: { depthColor: "#aabbcc", view: DEFAULT_VIEW, box: { left: 0, top: 0, width: 4, height: 4 } },
    });
    const same = read(saved(canvas));
    expect(saved(same)).toBe(same.html);
    expect(same.html).toContain('data-extrusion=" 60  4 round 40  #AABBCC" data-view="0 0 50"');
    expect(same.html).toContain('data-snapshot-box="0  -0 4 4"');
    const [text] = same.layers as [CanvasSolidText];
    const deeper = saved(same, [{ ...text, extrusion: { ...text.extrusion, depth: 61 } }]);
    expect(deeper).toBe(same.html.replace(" 60  4 round 40  #AABBCC", "61 4 round 40 #aabbcc"));
  });

  it("lose every trace of it when it is removed", () => {
    const canvas = made([HARBOR, PHOTO], { light: SUNSET });
    const flat = canvas.layers.map((layer) => {
      const { extrusion: _solid, ...rest } = layer as CanvasTextLayer;
      return rest;
    });
    const html = saved(canvas, flat);
    expect(html).not.toMatch(/data-(extrusion|view|light|ground-shadow|snapshot)|one\.png|font-size: 0/);
    expect(read(html).layers).toEqual(flat);
  });

  it("carry their snapshot through a move, and name it switched off too", () => {
    const layers = [HARBOR, off(PHOTO), off(STAR)];
    expect(canvasPaths(made(layers))).toEqual([SOLID.snapshot, PHOTO.src, SOLID.snapshot, SOLID.snapshot]);
    expect(mapLayerPaths(layers, (src) => `../${src}`)).toEqual([
      { ...HARBOR, extrusion: { ...SOLID, snapshot: `../${SOLID.snapshot}` } },
      {
        ...PHOTO,
        src: `../${PHOTO.src}`,
        extrusion: { ...PHOTO.extrusion, hidden: true, snapshot: `../${SOLID.snapshot}` },
      },
      { ...STAR, extrusion: { ...SOLID, hidden: true, snapshot: `../${SOLID.snapshot}` } },
    ]);
    expect(layers.map(layerPictures)).toEqual([[SOLID.snapshot], [PHOTO.src, SOLID.snapshot], [SOLID.snapshot]]);
    expect(drawnImages([HARBOR, off(HARBOR), PHOTO, { ...PHOTO, hidden: true }, off(STAR), STAR])).toEqual([
      HARBOR,
      PHOTO,
      STAR,
    ]);
  });

  it("leave whole with their snapshot inlined, in a mask's boxes too", () => {
    const mask = { src: "poster.canvas/mask.png", x: 0, y: 0, width: 10, height: 10 };
    for (const layers of [
      [HARBOR, PHOTO, STAR],
      [
        { ...HARBOR, mask },
        { ...PHOTO, mask },
        { ...STAR, mask },
      ],
    ]) {
      const canvas = made(layers);
      const whole = withInlinedFiles(canvas, PATH, (src) => (src === SOLID.snapshot ? "data:image/png;x" : undefined));
      expect(whole).toBe(
        canvas.html
          .replace("url('poster.canvas/one.png')", "url('data:image/png;x')")
          .replaceAll('<img src="poster.canvas/one.png"', '<img src="data:image/png;x"'),
      );
      expect(whole).not.toBe(canvas.html);
    }
  });

  it("isolates a layer with an invalid extrusion without clamping it", () => {
    const opened = (kind: string, attributes: string) => {
      const canvas = read(page(`${kind} ${attributes}`));
      expect(canvas.readOnly).toBeUndefined();
      return canvas.problems[0];
    };
    for (const kind of [IMAGE, TEXT, SHAPE]) {
      expect(opened(kind, NEEDED)).toBeUndefined();
      for (const [name, was, values] of [
        [
          "data-extrusion",
          "60 4 round 40",
          [
            "",
            "0 4 round 40",
            `${EXTRUSION_LIMITS.depth.max + 1} 4 round 40`,
            "60 -1 round 40",
            "60 41 round 40",
            "60 4 sharp 40",
            "60 4 round 101",
            "60 4 round",
            "60.5 4 round 40",
            "60 4 round 40 red",
            "60 4 round 40 off",
            "60 4 round 40 unlit unlit",
            "60 4 round 40 hidden unlit",
            "60 4 round 40 unlit #ff0000",
            "60 4 round 40 none red",
            "60 4 round 40 #000000 #000000 #000000",
          ],
        ],
        ["data-snapshot-box", "0 0 4 4", ["", "0 0 4", "0 0 0 4", "0 0 4 -4", "0 0.5 4 4", "0 0 4 4 4"]],
      ] as const)
        for (const value of values)
          expect([value, opened(kind, NEEDED.replace(`"${was}"`, `"${value}"`))]).toEqual([
            value,
            `Layer "L" sets ${name} to "${value}", which this version of Pragma can't draw.`,
          ]);
      for (const [name, value] of [
        ["data-view", "181 0 50"],
        ["data-light", "dusk 0 0 100 100"],
        ["data-ground-shadow", "101 0"],
        ["data-snapshot-mark", "a b"],
      ])
        expect(opened(kind, `${NEEDED} ${name}="${value}"`)).toContain(`sets ${name} to "${value}"`);
      for (const without of ['data-snapshot="b.png"', 'data-snapshot-box="0 0 4 4"'])
        expect(opened(kind, NEEDED.replace(without, ""))).toBe('Layer "L" names no picture of itself in 3D.');
      for (const alone of ['data-view="0 0 50"', 'data-snapshot="b.png"', 'data-snapshot-box="0 0 4 4"'])
        expect(opened(kind, alone)).toContain("without data-extrusion");
    }
    expect(opened('data-type="group"', NEEDED)).toContain("uses data-extrusion");
  });

  it("can be what an object becomes in one save", () => {
    const chair: CanvasObjectLayer = {
      kind: "object",
      name: "Chair",
      opacity: 1,
      model: "chair.glb",
      snapshot: "poster.canvas/chair.png",
      mark: "1",
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      view: { turn: 5, tilt: 0, lens: 50 },
      light: SUNSET,
    };
    const canvas = made([chair]);
    const image = { ...asImage(canvas.layers[0] as CanvasObjectLayer, SIZE), extrusion: SOLID };
    const html = saved(canvas, [image]);
    expect(read(html).layers).toEqual([image]);
    expect(html).not.toContain("chair.glb");
    expect(html.match(/data-view=/g)).toHaveLength(1);
    expect(html).not.toContain("data-light");
  });
});

describe("an extrusion's values", () => {
  it("read as written", () => {
    for (const text of [
      "1 0 flat 0",
      "400 40 round 100 #00ff7f",
      "60 4 round 40 hidden",
      "60 4 flat 40 #000000 hidden",
      "60 4 flat 40 #000000 #ffffff",
      "60 4 round 40 none #22305c hidden",
      "60 4 round 40 unlit",
      "60 4 round 40 #ff0000 unlit hidden",
      "60 4 round 40 none #22305c unlit",
      "60 4 round 40 #112233 #22305c unlit hidden",
    ])
      expect(extrusionValue(parseExtrusion(text) as LayerExtrusion)).toBe(text);
    expect(parseExtrusion("60 4 round 40")).toEqual({ depth: 60, bevel: 4, edge: "round", shine: 40 });
    expect(parseExtrusion("60 4 round 40 NONE")).toBeUndefined();
    for (const plain of ["60 4 round 40 none", "60 4 round 40 none none"])
      expect(extrusionValue(parseExtrusion(plain) as LayerExtrusion)).toBe("60 4 round 40");
    expect(parseSnapshotBox(" -4  0 12 9 ")).toEqual({ left: -4, top: 0, width: 12, height: 9 });
  });
});

describe("a snapshot's box", () => {
  it("has the flat layer's middle, in whole pixels, and holds all that is asked", () => {
    for (const flat of [
      { width: 600, height: 240 },
      { width: 601, height: 241 },
      { width: 1, height: 2 },
    ])
      for (const reach of [
        { across: 334.2, down: 139.5 },
        { across: 0, down: 0.4 },
        { across: 12, down: 3.5 },
      ]) {
        const box = snapshotBox(flat, reach);
        for (const side of Object.values(box)) expect(Number.isInteger(side)).toBe(true);
        expect([box.left + box.width / 2, box.top + box.height / 2]).toEqual([flat.width / 2, flat.height / 2]);
        expect(box.width).toBeGreaterThanOrEqual(2 * reach.across);
        expect(box.height).toBeGreaterThanOrEqual(2 * reach.down);
        expect(box.width).toBeLessThan(2 * reach.across + 3);
        expect(box.height).toBeLessThan(2 * reach.down + 3);
      }
    // No more than it needs where the sides already match.
    expect(snapshotBox({ width: 10, height: 10 }, { across: 8, down: 5 })).toEqual({
      left: -3,
      top: 0,
      width: 16,
      height: 10,
    });
  });
});

describe("what a solid's snapshot was drawn from", () => {
  const flat = { width: 600, height: 240 };
  const textMark = (over: Partial<CanvasSolidText> = {}, contents = "font") =>
    extrusionMark({ ...HARBOR, ...over }, undefined, SUNSET, contents);
  const imageMark = (over: Partial<typeof PHOTO> = {}, contents = "photo", size = flat) =>
    extrusionMark({ ...PHOTO, ...over }, size, SUNSET, contents);
  const shapeMark = (over: Partial<CanvasSolidShape> = {}) =>
    extrusionMark({ ...STAR, ...over }, undefined, SUNSET, "");

  it("is said by what the flat layer shows, how it is made solid, and how it is lit", () => {
    expect(textMark()).toBe("f37bcad2e7c93dd6");
    const solids: Partial<LayerExtrusion>[] = [
      { depth: 61 },
      { bevel: 5 },
      { edge: "flat" },
      { shine: 41 },
      { unlit: true },
      { depthColor: "#000000" },
      { bevelColor: "#000000" },
      { view: { ...SOLID.view, lens: 51 } },
      { view: { ...SOLID.view, roll: 1 } },
      { light: DEFAULT_LIGHT },
      { light: { ...SUNSET, keyColor: "#ff0000" } },
      { light: { ...SUNSET, fillColor: "#ff0000" } },
      { groundShadow: undefined },
    ];
    for (const change of solids) {
      expect(textMark({ extrusion: { ...SOLID, ...change } })).not.toBe(textMark());
      expect(imageMark({ extrusion: { ...PHOTO.extrusion, ...change } })).not.toBe(imageMark());
      expect(shapeMark({ extrusion: { ...SOLID, ...change } })).not.toBe(shapeMark());
    }
    const texts: Partial<CanvasSolidText>[] = [
      { text: "HARBOUR" },
      { weight: 700 },
      { thicken: 1.5 },
      { size: 201 },
      { lineHeight: 1 },
      { tracking: 5 },
      { width: 300 },
      { color: "#000000" },
      { align: "center" },
      { rotation: 1 },
    ];
    const marks = texts.map((change) => textMark(change));
    expect(new Set([textMark(), ...marks]).size).toBe(texts.length + 1);
    expect(textMark({}, "another")).not.toBe(textMark());
    expect(imageMark({ rotation: 1 })).not.toBe(imageMark());
    expect(imageMark({}, "another")).not.toBe(imageMark());
    expect(imageMark({}, "photo", { width: 601, height: 240 })).not.toBe(imageMark());
  });

  it("uses only the light's direction for an unlit layer with a visible ground shadow", () => {
    const unlit = { ...SOLID, unlit: true };
    const mark = (patch: Partial<LayerExtrusion>) => textMark({ extrusion: { ...unlit, ...patch } });
    expect(mark({ shine: 100 })).toBe(mark({}));
    expect(mark({ light: { ...SUNSET, key: 0, fillColor: "#00ff00" } })).toBe(mark({}));
    expect(mark({ light: DEFAULT_LIGHT })).not.toBe(mark({}));
    expect(mark({ groundShadow: undefined })).not.toBe(mark({}));
    for (const off of [{ groundShadow: undefined }, { view: DEFAULT_VIEW }]) {
      expect(mark({ ...off, light: DEFAULT_LIGHT })).toBe(mark(off));
    }
  });

  it("tracks the shape's outline, paint and size, excluding settings the solid doesn't show", () => {
    const gradient = parseGradient("linear 0 0 100 100, #ffffff 1 0, #000000 1 100");
    const changes: Partial<CanvasSolidShape>[] = [
      { width: 400 },
      { height: 400 },
      { rotation: 45 },
      { points: 10 },
      { cornerRadius: 0 },
      { innerRadius: 50 },
      { stroke: undefined },
      { color: "#112233" },
      { gradient },
    ];
    expect(new Set([shapeMark(), ...changes.map(shapeMark)]).size).toBe(changes.length + 1);
    expect(shapeMark({ x: 82, opacity: 0.5, blend: "screen" })).toBe(shapeMark());
    expect(shapeMark({ gradient, color: "#112233" })).toBe(shapeMark({ gradient }));
    const line = { shape: "line", thickness: 8, lineStyle: "dotted" } as const;
    const heads = { start: "none", end: "triangle", size: 100 } as const;
    expect(shapeMark(line)).not.toBe(shapeMark({ ...line, arrowheads: heads }));
    expect(shapeMark({ ...line, arrowheads: heads })).toBe(
      shapeMark({ ...line, arrowheads: { size: 100, end: "triangle", start: "none" } }),
    );
  });

  it("marks snapshots with half the depth in front of the layer as out of date", () => {
    expect(textMark()).not.toBe("1c1524f85cd2d460");
    expect(imageMark()).not.toBe("b995ed8c58059c1d");
    expect(shapeMark()).not.toBe("8c31a5d7e7fc9aaa");
  });

  it("is the same for what draws the same", () => {
    const moved = { x: 0, y: 0, name: "Other", opacity: 0.5, blend: "multiply" as const, hidden: true };
    expect(textMark(moved)).toBe(textMark());
    expect(imageMark({ ...moved, shadow: { angle: 0, distance: 1, blur: 1, color: "#000000", opacity: 1 } })).toBe(
      imageMark(),
    );
    const elsewhere = { snapshot: "two.png", mark: "2", box: { left: 0, top: 0, width: 1, height: 1 }, hidden: true };
    expect(textMark({ extrusion: { ...SOLID, ...elsewhere } })).toBe(textMark());
    expect(textMark({ extrusion: { ...SOLID, light: SUNSET } })).toBe(textMark());
    expect(textMark({ extrusion: { ...SOLID, light: { ...DEFAULT_LIGHT, hidden: true } } })).toBe(textMark());
    expect(textMark({ rotation: 0, tracking: 0, weight: 400, thicken: 0 })).toBe(textMark());
    expect(textMark({ extrusion: { ...SOLID, groundShadow: { amount: 45, softness: 40, hidden: true } } })).toBe(
      textMark({ extrusion: { ...SOLID, groundShadow: undefined } }),
    );
  });

  it("keeps a layer it draws apart from every field the two kinds don't share", () => {
    const layers: CanvasPictureLayer[] = [HARBOR, PHOTO, STAR];
    for (const layer of layers) {
      const image = asImage(layer, SIZE);
      expect(Object.keys(image).sort()).toEqual(["height", "id", "name", "opacity", "src", "width", "x", "y"]);
    }
    const flat = off(PHOTO);
    expect(asImage(flat, SIZE)).toBe(flat);
  });
});
