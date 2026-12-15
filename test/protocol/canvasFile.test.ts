import { describe, expect, it } from "vitest";
import {
  type CanvasLayer,
  derivedImageSrc,
  layerStyle,
  newCanvasHtml,
  type ParsedCanvas,
  parseCanvasFile,
  writeCanvas,
} from "../../src/protocol/canvasFile.ts";

const PATH = "projects/poster.canvas.html";

function made(layers: Omit<CanvasLayer, "key">[], size = { width: 900, height: 1200 }): ParsedCanvas {
  const parsed = parseCanvasFile(newCanvasHtml({ name: "Poster", ...size, layers }, PATH));
  if (!parsed) throw new Error("not a canvas");
  return parsed;
}

const BEACH = { name: "Background", src: "generated/beach-04.png", x: 0, y: 0, opacity: 1 };
const BOTTLE = { name: "Bottle", src: "generated/bottle-02.png", x: 270, y: 300, opacity: 0.6 };

describe("reading a canvas", () => {
  it("reads its size and its layers, top first", () => {
    const canvas = made([BOTTLE, BEACH]);
    expect(canvas.readOnly).toBeUndefined();
    expect([canvas.width, canvas.height, canvas.name]).toEqual([900, 1200, "Poster"]);
    expect(canvas.layers).toEqual([
      { ...BOTTLE, key: 0 },
      { ...BEACH, key: 1 },
    ]);
  });

  it("reads a hidden layer, and a layer set visible as one written without it", () => {
    const html = made([BOTTLE, BEACH])
      .html.replace('data-name="Bottle"', 'data-name="Bottle" data-visibility="hidden"')
      .replace('data-name="Background"', 'data-name="Background" data-visibility="visible"');
    const canvas = parseCanvasFile(html) as ParsedCanvas;
    expect(canvas.readOnly).toBeUndefined();
    expect(canvas.layers).toEqual([
      { ...BOTTLE, hidden: true, key: 0 },
      { ...BEACH, key: 1 },
    ]);
  });

  it("reads the resolution it prints at, when written", () => {
    expect(made([BEACH]).ppi).toBeUndefined();
    const canvas = parseCanvasFile(newCanvasHtml({ width: 10, height: 10, ppi: 300, layers: [] }, PATH));
    expect([canvas?.ppi, canvas?.readOnly]).toEqual([300, undefined]);
  });

  it("reads blank text as a new canvas and other text as none", () => {
    expect(parseCanvasFile("  \n")?.layers).toEqual([]);
    expect(parseCanvasFile("<html data-format='table'></html>")).toBeUndefined();
    expect(parseCanvasFile("just text")).toBeUndefined();
  });

  it("names a layer it has no name for after its image", () => {
    const page = `<html data-format="canvas"><body><ol data-role="layers" data-width="10" data-height="10"><li data-src="art/My%20Logo.png"></li></ol></body></html>`;
    expect(parseCanvasFile(page)?.layers[0].name).toBe("My Logo");
  });

  it("opens read-only, naming the layer, what it can't draw", () => {
    const page = (li: string, list = 'data-width="10" data-height="10"') =>
      `<html data-format="canvas"><body><ol data-role="layers" ${list}>${li}</ol></body></html>`;
    expect(parseCanvasFile(page('<li data-name="Shadow" data-src="a.png" data-blend="multiply"></li>'))?.readOnly).toBe(
      'Layer "Shadow" uses data-blend, which this version of Pragma can\'t draw.',
    );
    expect(parseCanvasFile(page('<li data-kind="group" data-name="Products"></li>'))?.readOnly).toBe(
      'Layer "Products" is a group layer, which this version of Pragma can\'t draw.',
    );
    expect(parseCanvasFile(page('<li data-src="a.png" data-opacity="2"></li>'))?.readOnly).toBe(
      'Layer 1 sets data-opacity to "2", which this version of Pragma can\'t draw.',
    );
    expect(parseCanvasFile(page('<li data-src="a.png" data-x="1.5"></li>'))?.readOnly).toContain("data-x");
    expect(parseCanvasFile(page('<li data-src="a.png" data-visibility="collapse"></li>'))?.readOnly).toBe(
      'Layer 1 sets data-visibility to "collapse", which this version of Pragma can\'t draw.',
    );
    expect(parseCanvasFile(page("", 'data-width="10"'))?.readOnly).toBe("Its size isn't two whole numbers of pixels.");
    expect(parseCanvasFile(page("", 'data-width="10" data-height="10" data-background="white"'))?.readOnly).toBe(
      "Its layer list uses data-background, which this version of Pragma can't draw.",
    );
    expect(parseCanvasFile(page("", 'data-width="10" data-height="10" data-ppi="72.5"'))?.readOnly).toBe(
      'Its layer list sets data-ppi to "72.5", which this version of Pragma can\'t read.',
    );
    const newer = page("").replace('data-format="canvas"', 'data-format="canvas" data-format-version="2.0"');
    expect(parseCanvasFile(newer)?.readOnly).toContain("version 2.0");
  });

  it("names every layer it can't draw, which a picture leaves out and an export lists", () => {
    const canvas = parseCanvasFile(
      `<html data-format="canvas"><body><ol data-role="layers" data-width="10" data-height="10">` +
        `<li data-name="Shadow" data-src="a.png" data-blend="multiply"></li>` +
        `<li data-kind="group" data-name="Products"></li>` +
        `<li data-src="art/logo.png" data-blend="screen"></li>` +
        `<li data-src="art/sky.png"></li>` +
        `</ol></body></html>`,
    );
    expect(canvas?.undrawn).toEqual(["Shadow", "Products", "logo"]);
    expect(canvas?.layers.map((layer) => layer.name)).toEqual(["sky"]);
    expect(canvas?.readOnly).toContain('Layer "Shadow"');
    expect(made([BEACH]).undrawn).toEqual([]);
  });

  it("keeps a canvas editable for an attribute outside data-* and a metadata key it doesn't know", () => {
    const page = `<html data-format="canvas"><body><dl data-role="metadata"><dt>mood</dt><dd>sunny</dd></dl><ol data-role="layers" data-width="10" data-height="10" class="x"><li data-src="a.png" title="hi" id="a"></li></ol></body></html>`;
    const canvas = parseCanvasFile(page);
    expect(canvas?.readOnly).toBeUndefined();
    expect(canvas?.metadata).toEqual([{ key: "mood", values: ["sunny"] }]);
  });

  it("refuses to write a read-only canvas", () => {
    const page = `<html data-format="canvas"><body><ol data-role="layers" data-width="10" data-height="10"><li data-src="a.png" data-blend="screen"></li></ol></body></html>`;
    const canvas = parseCanvasFile(page) as ParsedCanvas;
    expect(() => writeCanvas(canvas, { width: 10, height: 10, layers: [] }, PATH)).toThrow(/read-only/);
  });
});

describe("writing a canvas", () => {
  it("writes a new canvas that reads back as written", () => {
    const html = newCanvasHtml({ name: "Poster", width: 900, height: 1200, layers: [BOTTLE, BEACH] }, PATH);
    expect(html).toContain(
      '<li data-name="Bottle" data-src="generated/bottle-02.png" data-x="270" data-y="300" data-opacity="0.6" style="left: 270px; top: 300px; opacity: 0.6; z-index: 2"><img src="generated/bottle-02.png" alt=""></li>',
    );
    expect(html).toContain(
      '<ol data-role="layers" data-width="900" data-height="1200" style="width: 900px; height: 1200px">',
    );
  });

  it("changes nothing in a save that changes nothing", () => {
    const canvas = made([BOTTLE, BEACH]);
    expect(writeCanvas(canvas, canvas, PATH)).toBe(canvas.html);
  });

  it("patches only data-opacity and style, keeping an unknown attribute where it was", () => {
    const html = made([BOTTLE, BEACH]).html.replace(
      '<li data-name="Background"',
      "<li title='kept &amp; as written' data-name=\"Background\"",
    );
    const canvas = parseCanvasFile(html) as ParsedCanvas;
    const layers = canvas.layers.map((layer) => (layer.name === "Background" ? { ...layer, opacity: 0.5 } : layer));
    const out = writeCanvas(canvas, { ...canvas, layers }, PATH);
    expect(lineDiff(html, out)).toEqual([
      [
        `    <li title='kept &amp; as written' data-name="Background" data-src="generated/beach-04.png" style="left: 0px; top: 0px; z-index: 1"><img src="generated/beach-04.png" alt=""></li>`,
        `    <li title='kept &amp; as written' data-name="Background" data-src="generated/beach-04.png" data-opacity="0.5" style="left: 0px; top: 0px; opacity: 0.5; z-index: 1"><img src="generated/beach-04.png" alt=""></li>`,
      ],
    ]);
  });

  it("hides a layer with data-visibility and its style, and shows it again by taking both away", () => {
    const html = made([BOTTLE, BEACH]).html;
    const canvas = parseCanvasFile(html) as ParsedCanvas;
    const hide = (layer: CanvasLayer) => (layer.name === "Background" ? { ...layer, hidden: true } : layer);
    const hidden = writeCanvas(canvas, { ...canvas, layers: canvas.layers.map(hide) }, PATH);
    expect(lineDiff(html, hidden)).toEqual([
      [
        `    <li data-name="Background" data-src="generated/beach-04.png" style="left: 0px; top: 0px; z-index: 1"><img src="generated/beach-04.png" alt=""></li>`,
        `    <li data-name="Background" data-src="generated/beach-04.png" data-visibility="hidden" style="left: 0px; top: 0px; visibility: hidden; z-index: 1"><img src="generated/beach-04.png" alt=""></li>`,
      ],
    ]);
    const read = parseCanvasFile(hidden) as ParsedCanvas;
    const show = (layer: CanvasLayer) => ({ ...layer, hidden: false });
    expect(writeCanvas(read, { ...read, layers: read.layers.map(show) }, PATH)).toBe(html);
  });

  it("writes a new hidden layer hidden", () => {
    const canvas = made([{ ...BEACH, hidden: true }]);
    expect(canvas.html).toContain(
      'data-visibility="hidden" style="left: 0px; top: 0px; visibility: hidden; z-index: 1"',
    );
    expect(canvas.layers[0].hidden).toBe(true);
  });

  it("replaces a changed value where it stands, in its own quotes no longer", () => {
    const html = made([BOTTLE]).html.replace('data-opacity="0.6"', "data-opacity=.6");
    const canvas = parseCanvasFile(html) as ParsedCanvas;
    const out = writeCanvas(canvas, { ...canvas, layers: [{ ...canvas.layers[0], opacity: 0.25 }] }, PATH);
    expect(out).toContain(
      'data-y="300" data-opacity="0.25" style="left: 270px; top: 300px; opacity: 0.25; z-index: 1"',
    );
  });

  it("reorders layers by moving their elements whole, restacking them", () => {
    const canvas = made([BOTTLE, BEACH]);
    const out = writeCanvas(canvas, { ...canvas, layers: [canvas.layers[1], canvas.layers[0]] }, PATH);
    const again = parseCanvasFile(out) as ParsedCanvas;
    expect(again.layers.map((layer) => layer.name)).toEqual(["Background", "Bottle"]);
    expect(out).toContain('style="left: 0px; top: 0px; z-index: 2"');
    expect(out).toContain('style="left: 270px; top: 300px; opacity: 0.6; z-index: 1"');
    expect(writeCanvas(again, { ...again, layers: [again.layers[1], again.layers[0]] }, PATH)).toBe(canvas.html);
  });

  it("adds and removes layers in the list's own layout", () => {
    const canvas = made([BEACH]);
    const added = writeCanvas(canvas, { ...canvas, layers: [BOTTLE, ...canvas.layers] }, PATH);
    expect(added).toBe(newCanvasHtml({ name: "Poster", width: 900, height: 1200, layers: [BOTTLE, BEACH] }, PATH));
    const parsed = parseCanvasFile(added) as ParsedCanvas;
    const removed = writeCanvas(parsed, { ...parsed, layers: [parsed.layers[1]] }, PATH);
    expect(removed).toBe(canvas.html);
    const empty = writeCanvas(canvas, { ...canvas, layers: [] }, PATH);
    expect((parseCanvasFile(empty) as ParsedCanvas).layers).toEqual([]);
    const refilled = writeCanvas(parseCanvasFile(empty) as ParsedCanvas, { ...canvas, layers: [BEACH] }, PATH);
    expect(refilled).toBe(canvas.html);
  });

  it("resizes the list and writes a blank file whole", () => {
    const canvas = made([BEACH]);
    const out = writeCanvas(canvas, { ...canvas, width: 1080 }, PATH);
    expect(out).toContain('data-width="1080" data-height="1200" style="width: 1080px; height: 1200px"');
    const blank = parseCanvasFile("") as ParsedCanvas;
    expect(writeCanvas(blank, { width: 10, height: 20, layers: [] }, PATH)).toBe(
      newCanvasHtml({ width: 10, height: 20, layers: [] }, PATH),
    );
  });

  it("adds, changes and clears data-ppi, and keeps it when an edit leaves it out", () => {
    const canvas = made([BEACH]);
    const set = writeCanvas(canvas, { ...canvas, ppi: 300 }, PATH);
    expect(lineDiff(canvas.html, set)).toEqual([
      [
        '  <ol data-role="layers" data-width="900" data-height="1200" style="width: 900px; height: 1200px">',
        '  <ol data-role="layers" data-width="900" data-height="1200" data-ppi="300" style="width: 900px; height: 1200px">',
      ],
    ]);
    const read = parseCanvasFile(set) as ParsedCanvas;
    expect(writeCanvas(read, { ...read, ppi: 150 }, PATH)).toBe(set.replace('"300"', '"150"'));
    expect(writeCanvas(read, { width: 900, height: 1200, layers: read.layers }, PATH)).toBe(set);
    expect(writeCanvas(read, { ...read, ppi: null }, PATH)).toBe(canvas.html);
  });

  it("puts the stylesheet back when it was changed or left out", () => {
    const canvas = made([BEACH]);
    const changed = canvas.html.replace("isolation: isolate; ", "");
    expect(writeCanvas(parseCanvasFile(changed) as ParsedCanvas, canvas, PATH)).toBe(canvas.html);
    const without = canvas.html.replace(/ {2}<style>[\s\S]*?<\/style>\n/, "");
    expect(writeCanvas(parseCanvasFile(without) as ParsedCanvas, canvas, PATH)).toBe(canvas.html);
  });

  it("gives a layer without an image element one", () => {
    const page = `<html data-format="canvas"><body><ol data-role="layers" data-width="10" data-height="10"><li data-src="a.png"></li></ol></body></html>`;
    const canvas = parseCanvasFile(page) as ParsedCanvas;
    expect(writeCanvas(canvas, canvas, "a.canvas.html")).toContain(
      '<li data-src="a.png" style="left: 0px; top: 0px; z-index: 1"><img src="a.png" alt=""></li>',
    );
  });
});

describe("the derived img src", () => {
  it("is relative from the canvas's folder within its root", () => {
    expect(derivedImageSrc("generated/beach.png", PATH)).toBe("generated/beach.png");
    expect(derivedImageSrc("/art/logo.png", PATH)).toBe("../art/logo.png");
    expect(derivedImageSrc("/art/logo.png", "projects/drafts/poster.canvas.html")).toBe("../../art/logo.png");
    expect(derivedImageSrc("../art/a b.png", PATH)).toBe("../art/a%20b.png");
  });

  it("is none for a library image or a path naming nothing", () => {
    expect(derivedImageSrc("lib:stock/sky.png", PATH)).toBeUndefined();
    expect(derivedImageSrc("../../outside.png", PATH)).toBeUndefined();
  });

  it("is rewritten when a move leaves data-src naming the same image", () => {
    const canvas = parseCanvasFile(
      newCanvasHtml({ width: 10, height: 10, layers: [{ ...BEACH, src: "/art/logo.png" }] }, PATH),
    ) as ParsedCanvas;
    const moved = writeCanvas(canvas, canvas, "projects/drafts/poster.canvas.html");
    expect(moved).toContain('data-src="/art/logo.png"');
    expect(moved).toContain('<img src="../../art/logo.png" alt="">');
  });
});

describe("a layer's style", () => {
  it("leaves out full opacity", () => {
    expect(layerStyle({ x: -4, y: 0, opacity: 1 }, 3)).toBe("left: -4px; top: 0px; z-index: 3");
  });

  it("hides a hidden layer after its opacity", () => {
    expect(layerStyle({ x: 0, y: 2, opacity: 0.5, hidden: true }, 1)).toBe(
      "left: 0px; top: 2px; opacity: 0.5; visibility: hidden; z-index: 1",
    );
  });
});

function lineDiff(before: string, after: string): [string, string][] {
  const a = before.split("\n");
  const b = after.split("\n");
  expect(a.length).toBe(b.length);
  return a.flatMap((line, i) => (line === b[i] ? [] : [[line, b[i]] as [string, string]]));
}
