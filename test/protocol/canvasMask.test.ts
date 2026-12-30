import { describe, expect, it } from "vitest";
import {
  type CanvasGroup,
  type CanvasLayer,
  canvasPaths,
  isIsolated,
  layerPictures,
  mapLayerPaths,
  type ParsedCanvas,
  parseCanvasFile,
  writeCanvas as patchCanvas,
  withInlinedFiles,
  newCanvasHtml as writeNewCanvas,
} from "../../src/protocol/canvasFile.ts";
import type { LayerMask } from "../../src/protocol/canvasMask.ts";
import { flatTags, withoutIds } from "../support/canvasLayout.ts";

const PATH = "projects/poster.canvas.html";
const SIZE = { width: 300, height: 200 };
const newCanvasHtml = (layers: readonly CanvasLayer[], size = SIZE) =>
  withoutIds(writeNewCanvas({ ...size, layers }, PATH));
const writeCanvas = (canvas: ParsedCanvas, layers: readonly CanvasLayer[], size = SIZE) =>
  withoutIds(patchCanvas(canvas, { ...size, layers }, PATH));
const parsed = (html: string): ParsedCanvas => {
  const canvas = parseCanvasFile(html);
  if (!canvas) throw new Error("not a canvas");
  return canvas;
};

const MASK: LayerMask = { src: "poster.canvas/hide.png", x: 0, y: 0, width: 300, height: 200 };
const SET: LayerMask = {
  ...MASK,
  x: -10,
  y: 20,
  rotation: 12.5,
  softness: 40,
  opacity: 0.6,
  unlinked: true,
  hidden: true,
};
const IMAGE = { name: "Sun", src: "sun.png", x: 10, y: 20, opacity: 1 } as const;
const TEXT = {
  kind: "text",
  name: "Title",
  text: "Hello & <b>\nyou",
  x: 5,
  y: 6,
  size: 48,
  lineHeight: 1.2,
  color: "#000000",
  align: "left",
  opacity: 1,
} as const;
const SHAPE = {
  kind: "shape",
  name: "Dot",
  shape: "ellipse",
  x: 1,
  y: 2,
  width: 50,
  height: 40,
  color: "#ff0000",
  opacity: 1,
} as const;
const stop = (place: number) => ({ color: "#000000", opacity: 1, place });
const GRADIENT = {
  kind: "gradient",
  name: "Fade",
  opacity: 1,
  gradient: { type: "linear", from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, stops: [stop(0), stop(100)] },
} as const;
const ADJUSTMENT = { kind: "adjustment", name: "Invert", filter: "invert", amount: 100, opacity: 1 } as const;
const GROUP: CanvasGroup = { kind: "group", name: "Both", opacity: 1, isolation: "pass-through", layers: [IMAGE] };
const KINDS = { image: IMAGE, text: TEXT, shape: SHAPE, gradient: GRADIENT, adjustment: ADJUSTMENT, group: GROUP };
const kinds = Object.entries(KINDS) as [string, CanvasLayer][];

const bare = (layer: CanvasLayer): unknown => {
  const { key: _key, ...rest } = layer;
  return rest.kind === "group" ? { ...rest, layers: rest.layers.map(bare) } : rest;
};
const urls = (html: string) => [...html.matchAll(/url\('#(mask-[0-9a-f]+)'\)/g)].map((found) => found[1]);
const masksIn = (html: string) => [...html.matchAll(/<mask id="([^"]+)"/g)].map((found) => found[1]);

describe("a layer's mask", () => {
  it.each(kinds)("is read back as written on a layer of kind %s, each default left out", (_kind, layer) => {
    for (const mask of [MASK, SET]) {
      const canvas = parsed(newCanvasHtml([{ ...layer, mask }]));
      expect(canvas.readOnly).toBeUndefined();
      expect(canvas.layers.map(bare)).toEqual([{ ...layer, mask }]);
    }
    const plain = newCanvasHtml([{ ...layer, mask: MASK }]);
    expect(plain.match(/data-mask[a-z-]*="[^"]*"/g)).toEqual([
      'data-mask="poster.canvas/hide.png"',
      'data-mask-box="0 0 300 200"',
    ]);
  });

  it("writes every setting that isn't at its default", () => {
    const html = newCanvasHtml([{ ...IMAGE, mask: SET }]);
    expect(html.match(/data-mask[a-z-]*="[^"]*"/g)).toEqual([
      'data-mask="poster.canvas/hide.png"',
      'data-mask-box="-10 20 300 200 12.5"',
      'data-mask-softness="40"',
      'data-mask-opacity="0.6"',
      'data-mask-link="unlinked"',
      'data-mask-visibility="hidden"',
    ]);
  });

  it("isolates a layer with an invalid or incomplete mask", () => {
    const html = newCanvasHtml([{ ...IMAGE, mask: SET }]);
    const said = (from: string, to: string) => {
      expect(html).toContain(from);
      const canvas = parsed(html.replace(from, to));
      expect(canvas.readOnly).toBeUndefined();
      return canvas.problems[0];
    };
    for (const box of ["1 2 3", "0 0 0 10", "0.5 0 10 10", "0 0 10 10 360", "0 0 10 10 -5", "0 0 10 10 5 5"]) {
      expect(said('"-10 20 300 200 12.5"', `"${box}"`)).toContain(`sets data-mask-box to "${box}"`);
    }
    expect(said('data-mask-softness="40"', 'data-mask-softness="251"')).toContain('data-mask-softness to "251"');
    expect(said('data-mask-softness="40"', 'data-mask-softness="1.5"')).toContain('data-mask-softness to "1.5"');
    expect(said('data-mask-opacity="0.6"', 'data-mask-opacity="1.2"')).toContain('data-mask-opacity to "1.2"');
    expect(said('data-mask-link="unlinked"', 'data-mask-link="loose"')).toContain('data-mask-link to "loose"');
    expect(said('data-mask-visibility="hidden"', 'data-mask-visibility="off"')).toContain("data-mask-visibility");
    expect(said('data-mask="poster.canvas/hide.png"', "")).toContain("data-mask-box without data-mask");
    expect(said('data-mask-box="-10 20 300 200 12.5"', "")).toContain("data-mask without data-mask-box");
  });

  it("isolates a group while it shows", () => {
    expect(isIsolated(GROUP)).toBe(false);
    expect(isIsolated({ ...GROUP, mask: MASK })).toBe(true);
    expect(isIsolated({ ...GROUP, mask: { ...MASK, hidden: true } })).toBe(false);
  });

  it("holds a path a move rewrites, and counts among the layer's pictures", () => {
    const layers = kinds.map(([, layer]) => ({ ...layer, mask: MASK }));
    const canvas = parsed(newCanvasHtml(layers));
    expect(canvasPaths(canvas).filter((each) => each === MASK.src)).toHaveLength(kinds.length);
    const moved = mapLayerPaths(canvas.layers, (path) => `moved/${path}`);
    expect(moved.map(({ mask }) => mask?.src)).toEqual(kinds.map(() => `moved/${MASK.src}`));
    expect(layerPictures({ ...IMAGE, mask: MASK })).toEqual(["sun.png", MASK.src]);
    expect(layerPictures({ ...TEXT, mask: MASK })).toEqual([MASK.src]);
  });
});

describe("a mask's drawing in the file", () => {
  it.each(kinds)(
    "names one mask by its place and picture on a layer of kind %s, and none while it is off",
    (_, layer) => {
      const html = newCanvasHtml([{ ...layer, mask: MASK }]);
      expect(masksIn(html)).toHaveLength(1);
      expect(urls(html)).toEqual(masksIn(html));
      expect(html).toContain('href="poster.canvas/hide.png"');
      const off = newCanvasHtml([{ ...layer, mask: { ...MASK, hidden: true } }]);
      expect(masksIn(off)).toEqual([]);
      expect(off).not.toContain('data-role="mask"');
    },
  );

  it("draws a layer's adjustments and blur inside its mask, and its other effects around it", () => {
    const layer: CanvasLayer = {
      ...IMAGE,
      mask: MASK,
      blur: { radius: 4, edges: "soft" },
      shadow: { angle: 90, distance: 4, blur: 2, color: "#000000", opacity: 1 },
      adjustments: [{ filter: "invert", amount: 100 }],
    };
    const [outside, inside] = flatTags(newCanvasHtml([layer])).split('<div data-role="mask"');
    expect(outside).toContain("filter: drop-shadow(0px 4px 2px #000000)");
    expect(outside).not.toContain("blur(4px)");
    expect(inside).toContain('style="filter: invert(100%) blur(4px)"');
  });

  it("undoes the layer's turn around the mask, whether or not the file says the layer's size", () => {
    const boxes = (fields: object) =>
      flatTags(newCanvasHtml([{ ...IMAGE, mask: MASK, ...fields } as CanvasLayer]))
        .match(/<div data-role="mask" style="([^"]*)"><div style="([^"]*)"/)
        ?.slice(1);
    const [outer, inner] = boxes({ rotation: 30 }) ?? [];
    expect([outer, inner]).toEqual([expect.stringContaining("transform: rotate(-30deg)"), "transform: rotate(30deg)"]);
    const [sized] = boxes({ rotation: 90, width: 41, height: 40 }) ?? [];
    expect(sized).toContain("transform: rotate(-90deg) translate(-0.5px, -0.5px)");
    const [unsized] = boxes({ rotation: 270 }) ?? [];
    expect(unsized).toContain("transform-origin: 0 0; transform: translate(round(up, 50%, 1px)");
  });

  it("runs the mask on past its box only as far as something reads it", () => {
    const pieces = (mask: LayerMask, fields: object = {}) =>
      newCanvasHtml([{ ...IMAGE, ...fields, mask }]).match(/<use href/g)?.length;
    expect(pieces(MASK)).toBe(1);
    expect(pieces({ ...MASK, softness: 2 })).toBe(9);
    expect(pieces({ ...MASK, x: 10 })).toBe(2);
    expect(pieces(MASK, { stroke: { width: 4, color: "#000000", position: "inside" } })).toBe(9);
    const beneath = newCanvasHtml([
      { ...GROUP, blur: { radius: 5, edges: "soft" }, layers: [{ ...IMAGE, mask: MASK }] },
    ]);
    expect(beneath.match(/<use href/g)).toHaveLength(9);
  });

  it("gives two masks that draw apart ids of their own", () => {
    const html = newCanvasHtml([
      { ...IMAGE, mask: MASK },
      { ...IMAGE, mask: { ...MASK, softness: 5 } },
      { ...IMAGE, x: 11, mask: MASK },
      { ...IMAGE, mask: { ...MASK, unlinked: true } },
    ]);
    expect(masksIn(html)).toHaveLength(3);
    expect(new Set(urls(html)).size).toBe(3);
  });
});

describe("saving a mask", () => {
  it.each(kinds)("adds, changes and takes away one on a layer of kind %s, every other byte kept", (_kind, layer) => {
    const before = newCanvasHtml([{ ...IMAGE, name: "Above" }, layer]);
    const plain = parsed(before);
    const at = 1;
    const withMask = (canvas: ParsedCanvas, mask?: LayerMask) =>
      canvas.layers.map((each, index) => {
        const { mask: _mask, ...rest } = each;
        return index === at && mask ? { ...rest, mask } : (rest as CanvasLayer);
      });
    const masked = writeCanvas(plain, withMask(plain, MASK));
    expect(masked).toBe(writeCanvas(parsed(masked), parsed(masked).layers));
    expect(bare(parsed(masked).layers[at])).toEqual({ ...layer, mask: MASK });
    const softer = writeCanvas(parsed(masked), withMask(parsed(masked), { ...MASK, softness: 8 }));
    expect(bare(parsed(softer).layers[at])).toEqual({ ...layer, mask: { ...MASK, softness: 8 } });
    expect(writeCanvas(parsed(softer), withMask(parsed(softer)))).toBe(before);
  });

  it("patches a masked text's words inside its boxes, and refuses other markup in them", () => {
    const html = newCanvasHtml([{ ...TEXT, mask: MASK }]);
    const canvas = parsed(html);
    const [layer] = canvas.layers;
    const next = writeCanvas(canvas, [{ ...layer, text: "Bye" } as CanvasLayer]);
    expect(next).toBe(html.replace("Hello &amp; &lt;b&gt;\nyou", "Bye"));
    expect(parsed(html.replace("Hello", "<i>Hello</i>")).problems[0]).toContain("holds markup");
  });

  it("changes nothing in a save that changes nothing, a group's own layers included", () => {
    const html = newCanvasHtml([{ ...GROUP, mask: SET, layers: [{ ...IMAGE, mask: MASK }, TEXT] }]);
    const canvas = parsed(html);
    expect(writeCanvas(canvas, canvas.layers)).toBe(html);
  });
});

describe("a canvas with its masks inlined", () => {
  it("draws each from the picture it's given under the ids it had", () => {
    const html = newCanvasHtml([
      { ...IMAGE, mask: MASK },
      { ...ADJUSTMENT, mask: MASK },
    ]);
    const inlined = withInlinedFiles(
      parsed(html),
      PATH,
      () => undefined,
      undefined,
      (src) => (src === MASK.src ? "data:image/png;base64,AAAA" : undefined),
    );
    expect(inlined).toBe(html.replaceAll('href="poster.canvas/hide.png"', 'href="data:image/png;base64,AAAA"'));
    expect(urls(inlined)).toEqual(urls(html));
  });
});
