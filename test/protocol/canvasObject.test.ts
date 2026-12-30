import { describe, expect, it } from "vitest";
import {
  asImage,
  type CanvasImageLayer,
  type CanvasLayer,
  type CanvasObjectLayer,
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
import {
  DEFAULT_LIGHT,
  DEFAULT_VIEW,
  lightInUse,
  parseLight,
  shownGroundShadow,
  snapshotMark,
} from "../../src/protocol/canvasObject.ts";
import { flatTags } from "../support/canvasLayout.ts";

const PATH = "posters/poster.canvas.html";
const SIZE = { width: 1080, height: 1350 };
const SUNSET = { setup: "sunset", right: -48, up: 34, key: 130, fill: 140 } as const;

const CHAIR: CanvasObjectLayer = {
  kind: "object",
  id: "l_4be1c02f",
  name: "Chair",
  opacity: 1,
  model: "models/chair.glb",
  snapshot: "poster.canvas/one.png",
  mark: "9a41c7d20b5e6f18",
  x: 40,
  y: 90,
  width: 1000,
  height: 1000,
  view: { turn: -32, tilt: 14, lens: 50 },
};

const read = (html: string): ParsedCanvas => {
  const canvas = parseCanvasFile(html);
  if (!canvas) throw new Error("not a canvas");
  return canvas;
};
const made = (layers: CanvasLayer[], extra: Partial<Parameters<typeof newCanvasHtml>[0]> = {}) =>
  read(newCanvasHtml({ ...SIZE, layers, ...extra }, PATH));
const page = (attributes: string, list = "") =>
  `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10" ${list}>` +
  `<li data-type="object" data-name="O" ${attributes}></li></ol></body></html>`;
const NEEDED = 'data-src="a.glb" data-snapshot="a.png" data-width="4" data-height="4"';
const objectOf = (canvas: ParsedCanvas | undefined) => canvas?.layers[0] as CanvasObjectLayer;

describe("an object layer", () => {
  it("writes its model, its view and its picture, and reads back as written", () => {
    const layer: CanvasObjectLayer = {
      ...CHAIR,
      rotation: 12.5,
      groundShadow: { amount: 45, softness: 40 },
      light: SUNSET,
      blend: "multiply",
      adjustments: [{ filter: "sepia", amount: 40 }],
      shadow: { angle: 90, distance: 4, blur: 6, color: "#000000", opacity: 0.5 },
      mask: { src: "poster.canvas/mask.png", x: 0, y: 0, width: 10, height: 10 },
    };
    const canvas = made([layer], { light: { ...SUNSET, setup: "neon" } });
    expect(canvas.readOnly).toBeUndefined();
    expect(canvas.light).toEqual({ ...SUNSET, setup: "neon" });
    expect(canvas.layers).toEqual([{ ...layer, id: expect.any(String), key: 0 }]);
    const html = flatTags(canvas.html);
    expect(html).toContain('data-light="neon -48 34 130 140"');
    expect(html).toContain('data-src="models/chair.glb" data-x="40" data-y="90" data-width="1000" data-height="1000"');
    expect(html).toContain('data-view="-32 14 50" data-light="sunset -48 34 130 140" data-ground-shadow="45 40"');
    expect(html).toContain('data-snapshot="poster.canvas/one.png" data-snapshot-mark="9a41c7d20b5e6f18"');
    expect(html).toContain('<img src="poster.canvas/one.png" alt="" width="1000" height="1000"');
  });

  it("keeps a roll as the view's last number, and leaves one of 0 out without touching a file that writes it", () => {
    const rolled = made([{ ...CHAIR, view: { ...CHAIR.view, roll: -20 } }]);
    expect(flatTags(rolled.html)).toContain('data-view="-32 14 50 -20"');
    expect(objectOf(rolled).view).toEqual({ ...CHAIR.view, roll: -20 });
    const canvas = read(page(`${NEEDED} data-view="5 0 50 0"`));
    expect(objectOf(canvas).view).toEqual({ turn: 5, tilt: 0, lens: 50 });
    const same = writeCanvas(canvas, { width: 10, height: 10, layers: canvas.layers }, PATH);
    expect(same).toContain('data-view="5 0 50 0"');
    const of = (view: CanvasObjectLayer["view"]) => snapshotMark({ ...CHAIR, view }, undefined, "digest");
    expect(of({ ...CHAIR.view, roll: 0 })).toBe(of(CHAIR.view));
    expect(of({ ...CHAIR.view, roll: 1 })).not.toBe(of(CHAIR.view));
  });

  it("leaves defaults out of the file, but for a light of its own", () => {
    const canvas = made([{ ...CHAIR, view: DEFAULT_VIEW, light: DEFAULT_LIGHT, mark: undefined }], {
      light: DEFAULT_LIGHT,
    });
    const html = flatTags(canvas.html);
    expect(html.match(/data-light="[^"]*"/g)).toEqual(['data-light="studio -40 45 100 100"']);
    for (const name of ["data-view", "data-shading", "data-ground-shadow", "data-snapshot-mark", "data-rotation"])
      expect(html).not.toContain(name);
    expect(objectOf(canvas)).toMatchObject({ view: DEFAULT_VIEW, light: DEFAULT_LIGHT });
    // A save made for another reason keeps it.
    const renamed = read(writeCanvas(canvas, { ...SIZE, layers: [{ ...canvas.layers[0], name: "Seat" }] }, PATH));
    expect(objectOf(renamed).light).toEqual(DEFAULT_LIGHT);
  });

  it("keeps the values of a light or a ground shadow that is off", () => {
    const off = { light: { ...SUNSET, hidden: true }, groundShadow: { amount: 45, softness: 40, hidden: true } };
    const canvas = made([{ ...CHAIR, ...off }]);
    expect(canvas.html).toContain('data-light="sunset -48 34 130 140 hidden"');
    expect(canvas.html).toContain('data-ground-shadow="45 40 hidden"');
    expect(objectOf(canvas)).toMatchObject(off);
  });

  it("keeps shading independent of the saved light and ground shadow", () => {
    const groundShadow = { amount: 45, softness: 40 };
    for (const light of [undefined, SUNSET, { ...SUNSET, hidden: true }]) {
      const canvas = made([{ ...CHAIR, light, unlit: true, groundShadow }], { light: SUNSET });
      expect(canvas.html).toContain('data-shading="unlit"');
      expect(canvas.problems).toEqual([]);
      const layer = objectOf(canvas);
      expect(layer.unlit).toBe(true);
      expect(layer.light).toEqual(light);
      expect(layer.groundShadow).toEqual(groundShadow);
      expect(writeCanvas(canvas, { ...SIZE, layers: [layer] }, PATH)).toBe(canvas.html);
      const lit = writeCanvas(canvas, { ...SIZE, layers: [{ ...layer, unlit: undefined }] }, PATH);
      expect(lit).not.toContain("data-shading");
      expect(objectOf(read(lit))).toEqual({ ...layer, unlit: undefined });
    }
  });

  it("keeps signed shine with the model when lighting is switched off and back on", () => {
    for (const shine of [-100, -1, 1, 100]) {
      const canvas = made([{ ...CHAIR, shine, light: SUNSET }]);
      const layer = objectOf(canvas);
      expect(canvas.problems).toEqual([]);
      expect(layer.shine).toBe(shine);
      expect(canvas.html).toContain(`data-shading="lit ${shine}"`);
      const off = read(writeCanvas(canvas, { ...SIZE, layers: [{ ...layer, unlit: true }] }, PATH));
      expect(off.html).toBe(canvas.html.replace('data-shading="lit ', 'data-shading="unlit '));
      expect(objectOf(off)).toMatchObject({ shine, unlit: true, light: SUNSET });
      const back = writeCanvas(off, { ...SIZE, layers: [{ ...objectOf(off), unlit: undefined }] }, PATH);
      expect(back).toBe(canvas.html);
      const reset = writeCanvas(canvas, { ...SIZE, layers: [{ ...layer, shine: 0 }] }, PATH);
      expect(reset).not.toContain("data-shading");
    }
  });

  it("omits zero shine and preserves an explicit zero on unrelated edits", () => {
    const off = made([{ ...CHAIR, unlit: true, shine: 0 }]);
    expect(off.html).toContain('data-shading="unlit"');
    const written = off.html.replace('data-shading="unlit"', 'data-shading="unlit   0"');
    const canvas = read(written);
    expect(objectOf(canvas).shine).toBeUndefined();
    expect(writeCanvas(canvas, { ...SIZE, layers: canvas.layers }, PATH)).toBe(written);
  });

  it("writes the canvas's light only while an object is there to light", () => {
    const image = { name: "Sky", src: "sky.png", x: 0, y: 0, opacity: 1 };
    const lit = made(
      [{ kind: "group", name: "Set", isolation: "isolate", opacity: 1, layers: [{ ...CHAIR, hidden: true }] }, image],
      {
        light: SUNSET,
      },
    );
    expect(lit.html).toContain('data-light="sunset -48 34 130 140"');
    // An edit that says nothing of the light keeps it.
    const kept = writeCanvas(
      lit,
      { ...SIZE, layers: [lit.layers[0], { ...lit.layers[1], x: 5 } as CanvasLayer] },
      PATH,
    );
    expect(read(kept).light).toEqual(SUNSET);
    const without = writeCanvas(lit, { ...SIZE, layers: [lit.layers[1]] }, PATH);
    expect(without).not.toContain("data-light");
    expect(made([image], { light: SUNSET }).html).not.toContain("data-light");
    const back = writeCanvas(lit, { ...SIZE, light: DEFAULT_LIGHT, layers: lit.layers }, PATH);
    expect(back).not.toContain("data-light");
  });

  it("changes nothing but what an edit changed", () => {
    // Defaults a host wrote out, odd spacing and an attribute that isn't data.
    const html = page(
      `title="hi" ${NEEDED} data-view="  0   0 50 " data-ground-shadow="0  10" data-shading="lit"`,
      'data-light="studio -40 45 100 100"',
    );
    const canvas = read(html);
    expect(canvas.readOnly).toBeUndefined();
    const same = read(writeCanvas(canvas, { width: 10, height: 10, layers: canvas.layers }, PATH));
    const again = read(writeCanvas(same, { width: 10, height: 10, layers: same.layers }, PATH));
    expect(again.html).toBe(same.html);
    for (const kept of [
      `title="hi" ${NEEDED}`,
      'data-view="  0   0 50 "',
      'data-ground-shadow="0  10"',
      'data-shading="lit"',
      'data-light="studio -40 45 100 100"',
    ])
      expect(same.html).toContain(kept);
    const turned = writeCanvas(
      same,
      { width: 10, height: 10, layers: [{ ...objectOf(same), view: { turn: 90, tilt: 0, lens: 50 } }] },
      PATH,
    );
    expect(turned).toBe(same.html.replace('data-view="  0   0 50 "', 'data-view="90 0 50"'));
  });

  it("holds a light's own colors, and only as many as it has", () => {
    const [keyColor, fillColor] = ["#ff2020", "#0189d2"];
    for (const [colors, written] of [
      [{ keyColor }, " #ff2020"],
      [{ fillColor }, " none #0189d2"],
      [{ keyColor, fillColor }, " #ff2020 #0189d2"],
      [{}, ""],
    ] as const) {
      const light = { ...SUNSET, ...colors };
      const canvas = made([{ ...CHAIR, light: { ...light, hidden: true } }], { light });
      expect(flatTags(canvas.html)).toContain(`data-light="sunset -48 34 130 140${written}"`);
      expect(flatTags(canvas.html)).toContain(`data-light="sunset -48 34 130 140${written} hidden"`);
      expect([canvas.light, objectOf(canvas).light]).toEqual([light, { ...light, hidden: true }]);
    }
    expect(parseLight("studio 0 0 100 100 none NONE")).toBeUndefined();
    expect(parseLight("studio 0 0 100 100 #ABCDEF none")).toEqual(parseLight("studio 0 0 100 100 #abcdef"));
  });

  it("isolates a layer with a value it can't draw without clamping it", () => {
    const COLORED = ["red", "none none none", "#ff0000 #ff00"].map((colors) => `studio 0 0 100 100 ${colors}`);
    expect(read(page(NEEDED)).readOnly).toBeUndefined();
    for (const [name, values] of Object.entries({
      "data-view": [
        "",
        "0 0",
        "181 0 50",
        "0 -91 50",
        "0 0 7",
        "0 0 201",
        "1.5 0 50",
        "0 0 50 hidden",
        "0 0 50 181",
        "0 0 50 1.5",
        "0 0 50 1 1",
      ],
      "data-light": ["", "dusk 0 0 100 100", "studio 91 0 100 100", "studio 0 0 201 100", "studio 0 0 100", ...COLORED],
      "data-shading": ["", "hidden", "none", "unlit lit", "lit 101", "unlit -101", "lit 1.2", "lit 30 40", "50"],
      "data-ground-shadow": ["", "101 0", "50", "50 -1", "50 50 off"],
      "data-snapshot-mark": ["", "a b", "é", "a".repeat(65)],
    })) {
      for (const value of values) {
        const canvas = read(page(`${NEEDED} ${name}="${value}"`));
        expect(canvas.readOnly).toBeUndefined();
        expect([name, value, canvas.problems[0]]).toEqual([
          name,
          value,
          `Layer "O" sets ${name} to "${value}", which this version of Pragma can't draw.`,
        ]);
      }
    }
    expect(read(page(NEEDED, 'data-light="studio -40 45 100 100 hidden"')).readOnly).toContain("data-light");
    for (const [without, why] of [
      ['data-src="a.glb"', "names no 3D model"],
      ['data-snapshot="a.png"', "names no picture"],
      ['data-width="4"', "needs data-width and data-height"],
      ['data-height="4"', "needs data-width and data-height"],
    ])
      expect(read(page(NEEDED.replace(without, ""))).problems[0]).toContain(why);
    expect(read(page(NEEDED.replace('height="4"', 'height="5"'))).problems[0]).toContain("equal");
    for (const attribute of ["data-replacement-fit", "data-shape", "data-color", "data-text"])
      expect(read(page(`${NEEDED} ${attribute}="fill"`)).problems[0]).toContain(attribute);
  });

  it("carries its model and its picture through a move, and counts the picture alone as one", () => {
    expect(canvasPaths(made([CHAIR]))).toEqual(expect.arrayContaining([CHAIR.model, CHAIR.snapshot]));
    const [moved] = mapLayerPaths([CHAIR], (src) => `../${src}`);
    expect(moved).toEqual({ ...CHAIR, model: `../${CHAIR.model}`, snapshot: `../${CHAIR.snapshot}` });
    expect(layerPictures(CHAIR)).toEqual([CHAIR.snapshot]);
    expect(drawnImages([CHAIR, { ...CHAIR, hidden: true }])).toEqual([CHAIR]);
  });

  it("leaves whole with its picture inlined, its model's path as written", () => {
    const canvas = made([CHAIR]);
    const whole = withInlinedFiles(canvas, PATH, (src) => (src === CHAIR.snapshot ? "data:x" : undefined));
    expect(whole).toBe(canvas.html.replace('<img src="poster.canvas/one.png"', '<img src="data:x"'));
  });
});

describe("an object made into an image", () => {
  it("stays the same layer, showing the same picture", () => {
    const canvas = made(
      [
        {
          ...CHAIR,
          rotation: 30,
          opacity: 0.5,
          groundShadow: { amount: 9, softness: 9 },
          light: SUNSET,
          unlit: true,
          shine: -40,
        },
      ],
      { light: SUNSET },
    );
    const before = objectOf(canvas);
    const image = asImage(before, SIZE);
    expect(image).not.toHaveProperty("shine");
    const html = writeCanvas(canvas, { ...SIZE, layers: [image] }, PATH);
    const after = read(html);
    expect(after.readOnly).toBeUndefined();
    expect(after.layers).toEqual([image]);
    expect(after.layers[0].id).toBe(before.id);
    expect((after.layers[0] as CanvasImageLayer).src).toBe(CHAIR.snapshot);
    for (const gone of [
      'data-type="object"',
      "data-view",
      "data-light",
      "data-shading",
      "data-ground-shadow",
      "data-snapshot",
      CHAIR.model,
    ])
      expect(html).not.toContain(gone);
    const drawing = (text: string) => /<img[^>]*>/.exec(text)?.[0];
    expect(drawing(html)).toBe(drawing(canvas.html));
  });
});

describe("what a picture was drawn from", () => {
  const settings = { view: CHAIR.view, width: 1000, groundShadow: { amount: 45, softness: 40 } };
  const mark = snapshotMark(settings, SUNSET, "model");

  it("is said by its model, view, light, ground shadow, size and rotation", () => {
    expect(mark).toMatch(/^[0-9a-f]{16}$/);
    for (const other of [
      snapshotMark(settings, SUNSET, "another"),
      snapshotMark(settings, undefined, "model"),
      snapshotMark({ ...settings, view: { ...settings.view, lens: 51 } }, SUNSET, "model"),
      snapshotMark({ ...settings, light: DEFAULT_LIGHT }, SUNSET, "model"),
      snapshotMark({ ...settings, unlit: true }, SUNSET, "model"),
      snapshotMark({ ...settings, groundShadow: undefined }, SUNSET, "model"),
      snapshotMark({ ...settings, width: 1001 }, SUNSET, "model"),
      snapshotMark({ ...settings, rotation: 1 }, SUNSET, "model"),
    ])
      expect(other).not.toBe(mark);
  });

  it("is the same for settings that draw the same", () => {
    expect(snapshotMark({ ...settings, light: SUNSET }, undefined, "model")).toBe(mark);
    expect(snapshotMark({ ...settings, light: { ...DEFAULT_LIGHT, hidden: true } }, SUNSET, "model")).toBe(mark);
    expect(snapshotMark({ ...settings, rotation: 0 }, SUNSET, "model")).toBe(mark);
    const [off, none] = [{ amount: 45, softness: 40, hidden: true }, undefined].map((groundShadow) =>
      snapshotMark({ ...settings, groundShadow }, SUNSET, "model"),
    );
    expect(off).toBe(none);
    expect(snapshotMark({ ...settings, groundShadow: { amount: 0, softness: 7 } }, SUNSET, "model")).toBe(none);
  });

  it("marks shine only where it changes the model's appearance", () => {
    const of = (shine: number, unlit = false) => snapshotMark({ ...settings, shine, unlit }, SUNSET, "model");
    expect(of(0)).toBe(mark);
    expect(new Set([of(-40), of(0), of(40)]).size).toBe(3);
    expect(of(-40, true)).toBe(of(40, true));
  });

  it("only tracks an unlit model's lighting when it moves a visible shadow", () => {
    const own = { ...settings, unlit: true };
    const lit = snapshotMark(own, SUNSET, "model");
    expect(snapshotMark(own, { ...SUNSET, key: 0, fillColor: "#112233" }, "model")).toBe(lit);
    expect(snapshotMark(own, DEFAULT_LIGHT, "model")).not.toBe(lit);
    expect(snapshotMark({ ...own, rotation: 10 }, SUNSET, "model")).not.toBe(lit);
    for (const off of [{ groundShadow: undefined }, { view: DEFAULT_VIEW }]) {
      const before = snapshotMark({ ...own, ...off }, SUNSET, "model");
      expect(snapshotMark({ ...own, ...off, rotation: 10 }, DEFAULT_LIGHT, "model")).toBe(before);
    }
  });

  it("follows the light in use", () => {
    expect(lightInUse({}, SUNSET)).toBe(SUNSET);
    expect(lightInUse({})).toBe(DEFAULT_LIGHT);
    expect(lightInUse({ light: { ...SUNSET, hidden: true } })).toBe(DEFAULT_LIGHT);
    expect(lightInUse({ light: SUNSET })).toEqual(SUNSET);
    expect(shownGroundShadow({ groundShadow: { amount: 1, softness: 0 } })).toEqual({ amount: 1, softness: 0 });
  });
});
