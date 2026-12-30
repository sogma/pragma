import { describe, expect, it } from "vitest";
import {
  type CanvasObjectLayer,
  type CanvasTextLayer,
  newCanvasHtml,
  parseCanvasFile,
} from "../../src/protocol/canvasFile.ts";
import { DEFAULT_LIGHT } from "../../src/protocol/canvasObject.ts";
import { CANVAS_GUIDE, checkCanvas } from "../../src/server/canvasChange.ts";
import { EXTRUSION } from "../support/extrusion.ts";

const PATH = "posters/dawn.canvas.html";
const title: CanvasTextLayer = {
  kind: "text",
  name: "Title",
  opacity: 1,
  text: "Morning light",
  x: 40,
  y: 210,
  size: 44,
  lineHeight: 1.2,
  color: "#ffffff",
  align: "left",
};
const BEFORE = newCanvasHtml(
  {
    name: "Dawn",
    width: 480,
    height: 320,
    layers: [title, { name: "Sky", opacity: 1, src: "sky.png", x: 0, y: 0 }],
  },
  PATH,
);
const there = () => undefined;
const listItem = (html: string) => `<ol data-role="layers" data-width="480" data-height="320">${html}</ol>`;
const page = (body: string, name = "Dawn") =>
  `<!DOCTYPE html>\n<html data-format="canvas" data-format-version="0.5">\n<head><title>${name}</title></head>\n<body>${body}</body>\n</html>\n`;

describe("a canvas the assistant writes", () => {
  it("fills in what a layer's own attributes come to, and leaves every other byte", async () => {
    const asked = BEFORE.replace('data-size="44"', 'data-size="56"');
    const { content, problems } = await checkCanvas(asked, PATH, BEFORE, there);
    expect(problems).toEqual([]);
    expect(content).toContain("font-size: 56px");
    const sky = (html: string) => html.slice(html.indexOf('data-name="Sky"'));
    expect(sky(content)).toBe(sky(BEFORE));
  });

  it("writes a layer given by its attributes alone, with an id of its own", async () => {
    const asked = BEFORE.replace(
      "<li data-id",
      '<li data-id="mine" data-type="text" data-name="Date" data-x="130" data-size="24" data-color="#ffffff">21 June</li><li data-id',
    );
    const { content, problems } = await checkCanvas(asked, PATH, BEFORE, there);
    expect(problems).toEqual([]);
    const [date, ...rest] = parseCanvasFile(content)?.layers ?? [];
    expect(date).toMatchObject({ kind: "text", name: "Date", text: "21 June", x: 130, size: 24 });
    expect(date.id).toMatch(/^l_/);
    expect(rest.map((layer) => layer.id)).toEqual(parseCanvasFile(BEFORE)?.layers.map((layer) => layer.id));
    expect(content).toContain("left: 130px");
  });

  it("writes a new canvas whole", async () => {
    const asked = page(listItem('<li data-type="shape" data-shape="ellipse" data-width="10" data-height="10"></li>'));
    const { content, problems } = await checkCanvas(asked, PATH, undefined, there);
    expect(problems).toEqual([]);
    expect(parseCanvasFile(content)).toMatchObject({ name: "Dawn", width: 480, layers: [{ shape: "ellipse" }] });
    expect(content).toContain("<svg");
  });

  it("keeps the metadata a change sets", async () => {
    const asked = BEFORE.replace(
      /<dl data-role="metadata">[\s\S]*?<\/dl>/,
      '<dl data-role="metadata"><dt>status</dt><dd data-type="text">draft</dd></dl>',
    );
    const { content } = await checkCanvas(asked, PATH, BEFORE, there);
    expect(parseCanvasFile(content)?.metadata).toMatchObject([{ key: "status" }]);
  });

  it.each([
    ["what isn't a canvas", "<p>Hello</p>", /isn't a canvas/],
    ["a layer it can't draw", BEFORE.replace('data-size="44"', 'data-size="big"'), /sets data-size to "big"/],
    ["an attribute the format doesn't define", BEFORE.replace("data-size", "data-zoom"), /uses data-zoom/],
    ["another title", BEFORE.replace("<title>Dawn", "<title>Dusk"), /<title> can't be changed/],
    ["a file that isn't an image", BEFORE.replace('data-src="sky.png"', 'data-src="notes.md"'), /isn't an image/],
  ])("refuses %s", async (_what, asked, problem) => {
    const { content, problems } = await checkCanvas(asked, PATH, BEFORE, there);
    expect(problems).toEqual([expect.stringMatching(problem)]);
    expect(content).toBe(asked);
  });

  it("asks a new canvas to name the format version", async () => {
    const asked = page(listItem("")).replace(' data-format-version="0.5"', "");
    const { problems } = await checkCanvas(asked, PATH, undefined, there);
    expect(problems).toEqual([expect.stringContaining('data-format-version="0.5"')]);
    expect(CANVAS_GUIDE).toContain('<html data-format="canvas" data-format-version="0.5">');
  });

  it("keeps the digest the canvas had for a layer's file, and takes none from the text", async () => {
    const digest = "a".repeat(64);
    const noted = BEFORE.replace('data-src="sky.png"', `data-src="sky.png" data-src-digest="${digest}"`);
    const said = async (asked: string) => {
      const { content, problems } = await checkCanvas(asked, PATH, noted, there);
      expect(problems).toEqual([]);
      return parseCanvasFile(content)?.layers.find((layer) => layer.name === "Sky");
    };
    const moved = noted.replace('data-src="sky.png"', 'data-src="sky.png" data-x="5"');
    for (const asked of [
      moved,
      moved.replace(` data-src-digest="${digest}"`, ""),
      moved.replace(digest, "b".repeat(64)),
    ])
      expect(await said(asked)).toMatchObject({ x: 5, srcDigest: digest });
    const other = noted.replace('data-src="sky.png"', 'data-src="dusk.png"');
    const relinked = await said(other);
    expect(relinked).toMatchObject({ src: "dusk.png" });
    expect(relinked).not.toHaveProperty("srcDigest");
  });

  it("refuses two layers with one id", async () => {
    const { id } = parseCanvasFile(BEFORE)?.layers[0] ?? {};
    const asked = BEFORE.replace("<li data-id", `<li data-id="${id}" data-type="text">Copy</li><li data-id`);
    expect((await checkCanvas(asked, PATH, BEFORE, there)).problems).toEqual([expect.stringContaining(`"${id}"`)]);
  });

  describe("with a 3D object", () => {
    const chair: CanvasObjectLayer = {
      ...{ kind: "object", name: "Chair", model: "models/chair.glb", snapshot: "dawn.canvas/a.png", mark: "a1" },
      ...{ x: 10, y: 20, width: 100, height: 100, opacity: 1, view: { turn: 5, tilt: 0, lens: 50 } },
    };
    const light = { ...DEFAULT_LIGHT, setup: "neon" } as const;
    const lit = newCanvasHtml({ name: "Dawn", width: 480, height: 320, light, layers: [chair, title] }, PATH);
    const check = (asked: string, before = lit) => checkCanvas(asked, PATH, before, there);

    it("moves, names, blends, orders and deletes it, and keeps its picture", async () => {
      const asked = lit
        .replace('data-x="10"', 'data-x="60"')
        .replace('data-name="Chair"', 'data-name="Seat" data-blend="multiply"');
      const { content, problems } = await check(asked);
      expect(problems).toEqual([]);
      const canvas = parseCanvasFile(content);
      expect(canvas?.light).toEqual(light);
      expect(canvas?.layers[0]).toMatchObject({ ...chair, name: "Seat", x: 60, blend: "multiply" });

      const gone = await check(lit.replace(/<li data-id="[^"]*"\s+data-type="object"[\s\S]*?<\/li>/, ""));
      expect(gone.problems).toEqual([]);
      expect(gone.content).not.toContain("data-light");
    });

    it.each([
      ["view", 'data-view="5 0 50"', 'data-view="90 0 50"'],
      ["size", /data-width="100"\s+data-height="100"/, 'data-width="50" data-height="50"'],
      ["rotation", 'data-x="10"', 'data-x="10" data-rotation="30"'],
      ["own light", 'data-x="10"', 'data-x="10" data-light="studio 0 0 100 100"'],
      ["model", "models/chair.glb", "models/lamp.glb"],
      ["picture", 'data-snapshot="dawn.canvas/a.png"', 'data-snapshot="sky.png"'],
    ] as const)("refuses another %s, and says who can change it", async (_what, from, to) => {
      const { problems } = await check(lit.replace(from, to));
      expect(problems).toEqual([expect.stringMatching(/^"Chair" is a 3D object, and only the editor can draw/)]);
    });

    it("refuses to add one, to convert one and to change the light they share", async () => {
      expect((await check(lit, BEFORE)).problems[0]).toMatch(/^"Chair" is a new 3D object\./);
      const added = page(listItem(lit.match(/<li[\s\S]*?<\/li>/)?.[0] ?? ""));
      expect((await checkCanvas(added, PATH, undefined, there)).problems).toHaveLength(1);
      const id = parseCanvasFile(lit)?.layers[0].id;
      const image = `<li data-id="${id}" data-name="Chair" data-src="dawn.canvas/a.png"></li>`;
      const converted = await check(lit.replace(/<li[\s\S]*?<\/li>/, image));
      expect(converted.problems).toEqual([expect.stringContaining("only the editor can convert it")]);
      const other = [lit.replace('data-light="neon', 'data-light="sunset'), lit.replace(/\s+data-light="[^"]*"/, "")];
      for (const asked of other) {
        expect(asked).not.toBe(lit);
        expect((await check(asked)).problems).toEqual([expect.stringContaining("data-light on the layer list")]);
      }
    });
  });

  describe("with extruded layers", () => {
    const light = { ...DEFAULT_LIGHT, setup: "neon" } as const;
    const extrusion = { ...EXTRUSION, snapshot: "dawn.canvas/a.png" };
    const sky = { name: "Sky", opacity: 1, src: "sky.png", x: 0, y: 0, extrusion };
    const lit = newCanvasHtml(
      { name: "Dawn", width: 480, height: 320, light, layers: [{ ...title, extrusion }, sky] },
      PATH,
    );
    const check = (asked: string, before = lit) => checkCanvas(asked, PATH, before, there);

    it("allows edits to a shape's stroke only with the extrusion off", async () => {
      const star = {
        kind: "shape",
        shape: "star",
        name: "Star",
        x: 0,
        y: 0,
        width: 600,
        height: 240,
        color: "none",
        opacity: 1,
        stroke: { width: 4, color: "#223344", position: "outside" },
        extrusion,
      } as const;
      const before = newCanvasHtml({ name: "Dawn", width: 640, height: 320, layers: [star] }, PATH);
      const wider = before.replace('data-stroke="4 ', 'data-stroke="8 ');
      expect((await check(wider, before)).problems).toEqual([expect.stringContaining("shape, fill, stroke")]);
      const flat = await check(wider.replace('round 40"', 'round 40 hidden"'), before);
      expect(flat.problems).toEqual([]);
      expect(parseCanvasFile(flat.content)?.layers[0]).toMatchObject({
        stroke: { width: 8 },
        extrusion: { hidden: true },
      });
    });

    it("moves, names and blends one, draws it flat or takes its depth away", async () => {
      const asked = lit
        .replace('data-x="40"', 'data-x="60"')
        .replace('data-name="Sky"', 'data-name="Air" data-blend="multiply"');
      const moved = await check(asked);
      expect(moved.problems).toEqual([]);
      expect(parseCanvasFile(moved.content)?.layers).toMatchObject([
        { x: 60, extrusion },
        { name: "Air", blend: "multiply", extrusion },
      ]);
      // Flat, its words are the assistant's to change.
      const off = lit.replace('round 40"', 'round 40 hidden"').replace("Morning light", "Evening light");
      const flat = await check(off);
      expect(flat.problems).toEqual([]);
      expect(flat.content).toContain("font-size: 44px");
      const { extrusion: _solid, ...bare } = (parseCanvasFile(lit)?.layers ?? [])[0] as CanvasTextLayer;
      const gone = newCanvasHtml({ name: "Dawn", width: 480, height: 320, light, layers: [bare] }, PATH);
      const id = /data-id="[^"]*"/;
      expect((await check(gone.replace(id, id.exec(lit)?.[0] ?? ""))).problems).toEqual([]);
    });

    it.each([
      ["words", "Morning light<", "Evening light<", "Title"],
      ["size", 'data-size="44"', 'data-size="56"', "Title"],
      ["depth", 'data-extrusion="60', 'data-extrusion="80', "Title"],
      ["image", 'data-src="sky.png"', 'data-src="sea.png"', "Sky"],
    ])("refuses other %s, and says who can change it", async (_what, from, to, name) => {
      expect(lit).toContain(from);
      expect((await check(lit.replace(from, to))).problems).toEqual([
        expect.stringMatching(new RegExp(`^"${name}" is 3D, and only the editor can draw`)),
      ]);
    });

    it("refuses to make one 3D and to change the light they share", async () => {
      const flat = newCanvasHtml({ name: "Dawn", width: 480, height: 320, layers: [title] }, PATH);
      const [attributes] = /data-extrusion[\s\S]*?data-snapshot-box="[^"]*"/.exec(lit) ?? [""];
      const solid = flat.replace("data-size", `${attributes} data-size`);
      expect((await check(solid, flat)).problems).toEqual([
        expect.stringMatching(/^"Title" is made 3D by data-extrusion, which only the editor can do\./),
      ]);
      expect((await check(lit.replace('data-light="neon', 'data-light="sunset'))).problems).toEqual([
        expect.stringContaining("data-light on the layer list"),
      ]);
    });
  });

  it("refuses a change to a locked layer, by its name, and takes one to the others", async () => {
    const locked = BEFORE.replace('data-name="Sky"', 'data-name="Sky" data-lock="locked"');
    const problems = async (asked: string) => (await checkCanvas(asked, PATH, locked, there)).problems;
    const refused = ['The layer "Sky" is locked: leave it exactly as it was, or ask the user to unlock it.'];
    expect(await problems(locked.replace('data-lock="locked"', 'data-lock="locked" data-opacity="0.4"'))).toEqual(
      refused,
    );
    expect(await problems(BEFORE)).toEqual(refused);
    expect(await problems(locked.replace('data-size="44"', 'data-size="56"'))).toEqual([]);
  });

  it("asks only after the files a change names, by their address", async () => {
    const asked: string[] = [];
    const missing = (address: string) => {
      asked.push(address);
      return `"${address}" isn't there.`;
    };
    expect((await checkCanvas(BEFORE.replace("44", "50"), PATH, BEFORE, missing)).problems).toEqual([]);
    expect(asked).toEqual([]);
    const { problems } = await checkCanvas(BEFORE.replace('"sky.png"', '"../art/sea.png"'), PATH, BEFORE, missing);
    expect(asked).toEqual(["art/sea.png"]);
    expect(problems).toEqual([`A layer names a file it can't draw: "art/sea.png" isn't there.`]);
  });

  it("refuses to change a canvas Pragma can't read", async () => {
    const newer = BEFORE.replace('data-format-version="0.5"', 'data-format-version="9.0"');
    expect((await checkCanvas(BEFORE, PATH, newer, there)).problems).toEqual([
      expect.stringMatching(/can't be changed from chat/),
    ]);
  });
});
