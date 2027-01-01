import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  type AdjustmentLook,
  adjustmentChange,
  CANVAS_FORMAT_VERSION,
  type CanvasAdjustmentLayer,
  type CanvasGroup,
  type CanvasImageLayer,
  type CanvasLayer,
  type CanvasShapeLayer,
  type CanvasTextLayer,
  canvasFilters,
  canvasLockFor,
  canvasPaths,
  cssString,
  derivedSrc,
  drawnLeaves,
  everyLayer,
  fileFontFamily,
  glowParts,
  groupStyle,
  imageDrawing,
  isIsolated,
  type LayerAdjustment,
  type LayerBlur,
  layerMasks,
  layerPictures,
  layerStyle,
  layerWithId,
  mapLayerPaths,
  mergeRange,
  type ParsedCanvas,
  parseCanvasFile,
  parseCanvasFileAtVersion,
  writeCanvas as patchCanvas,
  shadowOffset,
  stackPositions,
  TEXT_DEFAULTS,
  textName,
  textStyle,
  unsupportedPaths,
  withInlinedFiles,
  writeCanvasMetadata,
  newCanvasHtml as writeNewCanvas,
} from "../../src/protocol/canvasFile.ts";
import { DEFAULT_FILM, filmValue } from "../../src/protocol/canvasFilm.ts";
import { DEFAULT_GRADING, GRADING_PRESETS } from "../../src/protocol/colorGrading.ts";
import { flatTags, withoutIds } from "../support/canvasLayout.ts";

const PATH = "projects/poster.canvas.html";

// Without the ids a write gives the layers it adds, drawn at random, as a
// canvas from before ids: the tests of ids call the writers themselves.
const newCanvasHtml = (...args: Parameters<typeof writeNewCanvas>) => withoutIds(writeNewCanvas(...args));
const writeCanvas = (...args: Parameters<typeof patchCanvas>) => withoutIds(patchCanvas(...args));

const SIZE = { width: 900, height: 1200 };

// Each tag on one line, a layout a canvas may have: a save patches
// either layout as written.
function made(layers: CanvasLayer[], size = SIZE): ParsedCanvas {
  const parsed = parseCanvasFile(flatTags(newCanvasHtml({ name: "Poster", ...size, layers }, PATH)));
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
    expect(parseCanvasFile("  \n")).toMatchObject({ layers: [], problems: [] });
    expect(parseCanvasFile('<html data-format="canvas" data-format-version="0.5"></html>')?.problems).toEqual([
      "It has no layer list.",
    ]);
    expect(parseCanvasFile("<html data-format='table'></html>")).toBeUndefined();
    expect(parseCanvasFile("just text")).toBeUndefined();
  });

  it("names a layer it has no name for after its image", () => {
    const page = `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10"><li data-src="art/My%20Logo.png"></li></ol></body></html>`;
    expect(parseCanvasFile(page)?.layers[0].name).toBe("My Logo");
  });

  it("reports layer problems and explains what prevents writing the canvas", () => {
    const page = (li: string, list = 'data-width="10" data-height="10"') =>
      `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" ${list}>${li}</ol></body></html>`;
    expect(
      parseCanvasFile(page('<li data-name="Shadow" data-src="a.png" data-filter="blur(2px)"></li>'))?.problems[0],
    ).toBe('Layer "Shadow" uses data-filter, which this version of Pragma can\'t draw.');
    expect(parseCanvasFile(page('<li data-type="frame" data-name="Box"></li>'))?.problems[0]).toBe(
      'Layer "Box" is a frame layer, which this version of Pragma can\'t draw.',
    );
    expect(parseCanvasFile(page('<li data-src="a.png" data-opacity="2"></li>'))?.problems[0]).toBe(
      'Layer 1 sets data-opacity to "2", which this version of Pragma can\'t draw.',
    );
    expect(parseCanvasFile(page('<li data-src="a.png" data-x="1.5"></li>'))?.problems[0]).toContain("data-x");
    expect(parseCanvasFile(page('<li data-src="a.png" data-visibility="collapse"></li>'))?.problems[0]).toBe(
      'Layer 1 sets data-visibility to "collapse", which this version of Pragma can\'t draw.',
    );
    expect(parseCanvasFile(page("", 'data-width="10"'))?.readOnly).toBe("Its size isn't two whole numbers of pixels.");
    expect(parseCanvasFile(page("", 'data-width="10" data-height="10" data-background="white"'))?.readOnly).toBe(
      "Its layer list uses data-background, which this version of Pragma can't draw.",
    );
    expect(parseCanvasFile(page("", 'data-width="10" data-height="10" data-ppi="72.5"'))?.readOnly).toBe(
      'Its layer list sets data-ppi to "72.5", which this version of Pragma can\'t read.',
    );
  });

  it("compares minors below 1.0, takes 1.x and a file with no version for an older format, and locks only by age", () => {
    const { html } = made([]);
    const at = (version?: string) =>
      parseCanvasFile(
        html.replace(/ data-format-version="[^"]*"/, version === undefined ? "" : ` data-format-version="${version}"`),
      );
    for (const version of [CANVAS_FORMAT_VERSION, "0.5.3", "draft"]) {
      expect(at(version)?.readOnly, version).toBeUndefined();
      expect(canvasLockFor(at(version)), version).toBeUndefined();
    }
    for (const version of ["0.6", "0.10", "2.0", "99"]) {
      expect(at(version)?.readOnly).toBe(`It is format version ${version}, newer than this Pragma writes.`);
      expect(canvasLockFor(at(version))).toBe("newer-format");
    }
    for (const version of [undefined, "1.0", "1.2", "0.4"]) {
      expect(at(version)?.readOnly, version).toContain("It is in an older canvas format.");
      expect(canvasLockFor(at(version))).toBe("unsupported-content");
    }
    expect(canvasLockFor(undefined)).toBe("unreadable");
  });

  it("checks a migration target independently of the editor's write guard", () => {
    const html = made([]).html.replace(/data-format-version="[^"]*"/, 'data-format-version="0.4"');
    expect(parseCanvasFileAtVersion(html, "0.4")?.readOnly).toBeUndefined();
    expect(parseCanvasFileAtVersion(html, "0.3")?.readOnly).toContain("newer");
    expect(canvasLockFor(parseCanvasFile(html))).toBe("unsupported-content");
  });

  it("names every layer it can't draw, which a picture leaves out and an export lists", () => {
    const canvas = parseCanvasFile(
      `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10">` +
        `<li data-name="Shadow" data-src="a.png" data-filter="blur(2px)"></li>` +
        `<li data-type="frame" data-name="Box"></li>` +
        `<li data-src="art/logo.png" data-blend="dissolve"></li>` +
        `<li data-src="art/sky.png"></li>` +
        `</ol></body></html>`,
    );
    expect(canvas?.undrawn).toEqual(["Shadow", "Box", "logo"]);
    expect(canvas?.layers.map((layer) => layer.name)).toEqual(["Shadow", "Box", "logo", "sky"]);
    expect(canvas?.readOnly).toBeUndefined();
    expect(canvas?.problems).toEqual([
      'Layer "Shadow" uses data-filter, which this version of Pragma can\'t draw.',
      'Layer "Box" is a frame layer, which this version of Pragma can\'t draw.',
      'Layer 3 sets data-blend to "dissolve", which this version of Pragma can\'t draw.',
    ]);
    expect(made([BEACH]).problems).toEqual([]);
    expect(made([BEACH]).undrawn).toEqual([]);
  });

  it("keeps a canvas editable for an attribute outside data-* and a metadata key it doesn't know", () => {
    const page = `<html data-format="canvas" data-format-version="0.5"><body><dl data-role="metadata"><dt>mood</dt><dd>sunny</dd></dl><ol data-role="layers" data-width="10" data-height="10" class="x"><li data-src="a.png" title="hi" id="a"></li></ol></body></html>`;
    const canvas = parseCanvasFile(page);
    expect(canvas?.readOnly).toBeUndefined();
    expect(canvas?.metadata).toEqual([{ key: "mood", values: ["sunny"] }]);
  });

  it("refuses to write a read-only canvas", () => {
    const page = `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="bad" data-height="10"><li data-src="a.png" data-filter="blur(2px)"></li></ol></body></html>`;
    const canvas = parseCanvasFile(page) as ParsedCanvas;
    expect(() => writeCanvas(canvas, { width: 10, height: 10, layers: [] }, PATH)).toThrow(/read-only/);
  });

  it("opens read-only for a layer or a layer list that leaves out its end tag", () => {
    const list = (items: string, end = "</ol>") =>
      `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10">${items}${end}</body></html>`;
    const text = (name: string, said: string) => `<li data-type="text" data-name="${name}" data-size="20">${said}`;
    expect(parseCanvasFile(list(`${text("Headline", "Hello")}\n${text("Credit", "From Ben")}</li>`))?.readOnly).toBe(
      'Layer "Headline" leaves out its </li> end tag.',
    );
    expect(parseCanvasFile(list('<li data-src="a.png"><img src="a.png"><li data-src="b.png"></li>'))?.readOnly).toBe(
      "Layer 1 leaves out its </li> end tag.",
    );
    expect(parseCanvasFile(list('<li data-src="a.png"></li>', ""))?.readOnly).toBe("It has no layer list.");
    expect(
      parseCanvasFile(list('<li data-type="group" data-name="Set"><ol><li data-src="a.png"></li></li>'))?.readOnly,
    ).toBe("It has no layer list.");
  });

  it("reads an end tag with spaces before its > or in capitals, and patches around it", () => {
    const canvas = parseCanvasFile(
      `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10">\n` +
        `<li data-type="text" data-name="Headline" data-size="20">Hello</li >\n` +
        `<LI data-type="text" data-name="Credit" data-size="20">From Ben</LI>\n</ol ></body></html>`,
    ) as ParsedCanvas;
    const said = (html: string) => parseCanvasFile(html)?.layers.map((layer) => (layer as CanvasTextLayer).text);
    const [headline, credit] = canvas.layers as CanvasTextLayer[];
    expect(canvas.readOnly).toBeUndefined();
    expect([headline.text, credit.text]).toEqual(["Hello", "From Ben"]);

    const removed = writeCanvas(canvas, { width: 10, height: 10, layers: [credit] }, PATH);
    expect(said(removed)).toEqual(["From Ben"]);
    expect(removed).toContain(">From Ben</LI>\n</ol >");
    expect(said(writeCanvas(canvas, { width: 10, height: 10, layers: [credit, headline] }, PATH))).toEqual([
      "From Ben",
      "Hello",
    ]);
    const typed = writeCanvas(canvas, { width: 10, height: 10, layers: [{ ...headline, text: "Hi" }, credit] }, PATH);
    expect(typed).toContain(">Hi</li >");
    expect(said(typed)).toEqual(["Hi", "From Ben"]);
  });
});

describe("writing a canvas", () => {
  it("writes a new canvas a line to an attribute and to a style's declaration, reading back as written", () => {
    const written = writeNewCanvas({ name: "Poster", width: 900, height: 1200, layers: [BOTTLE, BEACH] }, PATH);
    expect(written.replace(/"l_[0-9a-f]{8}"/g, '"l_?"')).toContain(
      [
        '  <ol data-role="layers"',
        '    data-width="900"',
        '    data-height="1200"',
        '    style="',
        "      width: 900px;",
        '      height: 1200px">',
        '    <li data-id="l_?"',
        '      data-name="Bottle"',
        '      data-src="generated/bottle-02.png"',
        '      data-x="270"',
        '      data-y="300"',
        '      data-opacity="0.6"',
        '      style="',
        "        left: 270px;",
        "        top: 300px;",
        "        opacity: 0.6;",
        '        z-index: 2"><img src="generated/bottle-02.png" alt=""></li>',
        '    <li data-id="l_?"',
        '      data-name="Background"',
      ].join("\n"),
    );
    expect(parseCanvasFile(withoutIds(written))?.layers).toEqual([
      { ...BOTTLE, key: 0 },
      { ...BEACH, key: 1 },
    ]);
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
    expect(flatTags(added)).toBe(
      flatTags(newCanvasHtml({ name: "Poster", width: 900, height: 1200, layers: [BOTTLE, BEACH] }, PATH)),
    );
    const parsed = parseCanvasFile(added) as ParsedCanvas;
    const removed = writeCanvas(parsed, { ...parsed, layers: [parsed.layers[1]] }, PATH);
    expect(removed).toBe(canvas.html);
    const empty = writeCanvas(canvas, { ...canvas, layers: [] }, PATH);
    expect((parseCanvasFile(empty) as ParsedCanvas).layers).toEqual([]);
    const refilled = writeCanvas(parseCanvasFile(empty) as ParsedCanvas, { ...canvas, layers: [BEACH] }, PATH);
    expect(flatTags(refilled)).toBe(canvas.html);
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

  it("marks a canvas infinite with data-extent, takes it away for fixed, and keeps it when an edit leaves it out", () => {
    const canvas = made([BEACH]);
    expect(canvas.infinite).toBeUndefined();
    const set = writeCanvas(canvas, { ...canvas, infinite: true }, PATH);
    expect(lineDiff(canvas.html, set)).toEqual([
      [
        '  <ol data-role="layers" data-width="900" data-height="1200" style="width: 900px; height: 1200px">',
        '  <ol data-role="layers" data-width="900" data-height="1200" data-extent="infinite" style="width: 900px; height: 1200px">',
      ],
    ]);
    const read = parseCanvasFile(set) as ParsedCanvas;
    expect(read.infinite).toBe(true);
    expect(writeCanvas(read, { width: 900, height: 1200, layers: read.layers }, PATH)).toBe(set);
    expect(writeCanvas(read, { ...read, infinite: false }, PATH)).toBe(canvas.html);
    const fixed = set.replace('data-extent="infinite"', 'data-extent="fixed"');
    const keptFixed = parseCanvasFile(fixed) as ParsedCanvas;
    expect([keptFixed.infinite, keptFixed.readOnly]).toEqual([undefined, undefined]);
    expect(writeCanvas(keptFixed, { width: 900, height: 1200, layers: keptFixed.layers }, PATH)).toBe(fixed);
    expect(flatTags(newCanvasHtml({ width: 10, height: 20, infinite: true, layers: [] }, PATH))).toContain(
      '<ol data-role="layers" data-width="10" data-height="20" data-extent="infinite" style',
    );
    const blank = { ...(parseCanvasFile("") as ParsedCanvas), infinite: true as const };
    expect(writeCanvas(blank, { width: 10, height: 20, layers: [] }, PATH)).toContain('data-extent="infinite"');
  });

  it("opens read-only for an extent it doesn't know", () => {
    const page =
      '<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10" data-extent="endless"></ol></body></html>';
    expect(parseCanvasFile(page)?.readOnly).toBe(
      'Its layer list sets data-extent to "endless", which this version of Pragma can\'t draw.',
    );
  });

  it("puts the stylesheet back when it was changed or left out", () => {
    const canvas = made([BEACH]);
    const changed = canvas.html.replace("isolation: isolate; ", "");
    expect(writeCanvas(parseCanvasFile(changed) as ParsedCanvas, canvas, PATH)).toBe(canvas.html);
    const without = canvas.html.replace(/ {2}<style>[\s\S]*?<\/style>\n/, "");
    expect(writeCanvas(parseCanvasFile(without) as ParsedCanvas, canvas, PATH)).toBe(canvas.html);
  });

  it("gives a layer without an image element one", () => {
    const page = `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10"><li data-src="a.png"></li></ol></body></html>`;
    const canvas = parseCanvasFile(page) as ParsedCanvas;
    expect(writeCanvas(canvas, canvas, "a.canvas.html")).toContain(
      '<li data-src="a.png" style="left: 0px; top: 0px; z-index: 1"><img src="a.png" alt=""></li>',
    );
  });
});

const SHADE = { name: "Shade", src: "art/shade.png", x: 0, y: 0, opacity: 1, blend: "multiply" as const };
const group = (layers: CanvasLayer[], fields: Partial<CanvasGroup> = {}): CanvasGroup => ({
  kind: "group",
  name: "Things",
  opacity: 1,
  isolation: "pass-through",
  layers,
  ...fields,
});

describe("unsupported layers", () => {
  const vignette = `<li data-id="effect" data-type='vignette'
       data-name="Vignette" data-settings="-50 77 58" style="backdrop-filter: url('#old')"></li>`;
  const image = '<li data-src="sky.png"></li>';
  const filters = '<svg data-role="filters"><filter id="old"><feBlend mode="screen"/></filter></svg>';
  const read = (items: string) =>
    parseCanvasFile(
      `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10">${items}</ol>${filters}</body></html>`,
    ) as ParsedCanvas;

  it("keeps a problem in stack order but leaves it out of pictures and live filters", () => {
    const canvas = read(vignette + image);
    const [bad, sky] = canvas.layers;
    expect(canvas.readOnly).toBeUndefined();
    expect(bad).toMatchObject({
      kind: "unsupported",
      id: "effect",
      name: "Vignette",
      key: 0,
      markup: vignette,
      problem: canvas.problems[0],
    });
    expect(canvas.undrawn).toEqual(["Vignette"]);
    expect(drawnLeaves(canvas.layers)).toEqual([sky]);
    expect(canvasFilters(canvas.layers, canvas)).toBeUndefined();
    expect(mergeRange(canvas.layers, [0], 2)).toMatch(/can't draw/);
    expect(mergeRange([group([bad]), sky], [0], 2)).toMatch(/can't draw/);
    expect(mergeRange([SHADE, sky, bad], [0], 2)).toEqual([SHADE, sky]);
    expect(withInlinedFiles(canvas, PATH, () => undefined)).toContain(
      "li:nth-of-type(1) { display: none !important; }",
    );
  });

  it("moves the exact element into a group, edits a sibling and drops the warning and its filter on deletion", () => {
    const canvas = read(vignette + image);
    const [bad, sky] = canvas.layers;
    const moved = patchCanvas(canvas, { ...canvas, layers: [group([{ ...sky, name: "Clouds" }, bad])] }, PATH);
    expect(moved).toContain(vignette);
    expect(moved).toContain("li:nth-of-type(1) > ol > li:nth-of-type(2) { display: none !important; }");
    expect(moved).toContain('<filter id="old"><feBlend mode="screen"/></filter>');
    const again = parseCanvasFile(moved) as ParsedCanvas;
    expect(again.readOnly).toBeUndefined();
    const [folder] = again.layers as [CanvasGroup];
    expect(folder.layers.map(({ name }) => name)).toEqual(["Clouds", "Vignette"]);
    expect(patchCanvas(again, again, PATH)).toBe(moved);
    const deleted = patchCanvas(again, { ...again, layers: [folder.layers[0]] }, PATH);
    expect(deleted).not.toContain("nth-of-type");
    expect(deleted).not.toContain('data-role="filters"');
    expect(parseCanvasFile(deleted)).toMatchObject({ problems: [], undrawn: [] });
  });

  it("doesn't accept caller-supplied markup, copies or conversions", () => {
    const canvas = read(vignette + image);
    const [bad, sky] = canvas.layers;
    if (bad.kind !== "unsupported") throw new Error("Expected the unsupported layer");
    const save = (layers: CanvasLayer[]) => patchCanvas(canvas, { ...canvas, layers }, PATH);
    expect(() => save([{ ...bad, markup: image }])).toThrow();
    expect(() => save([{ ...bad, key: 1, markup: image }])).toThrow();
    expect(() => save([bad, bad])).toThrow();
    expect(() => save([{ ...sky, key: 0 }])).toThrow();
    expect(() => writeNewCanvas(canvas, PATH)).toThrow();
  });

  it("holds files and locks inside an undrawn group without editing the group", () => {
    const markup =
      '<li data-type="group" data-extra="1" data-mask="mask.png"><ol>' +
      '<li data-src="a.png" data-snapshot="snapshot.png" data-lock=" locked "></li>' +
      '<li data-type="text" data-font="abc.ttf">Hello</li>' +
      '<li data-type="lut" data-src="color.cube"></li></ol></li>';
    const canvas = read(markup + image);
    const [bad] = canvas.layers;
    if (bad.kind !== "unsupported") throw new Error("Expected the unsupported group");
    expect(bad.locked).toBe(true);
    const pictures = ["mask.png", "a.png", "snapshot.png"];
    expect(layerPictures(bad)).toEqual(pictures);
    expect(unsupportedPaths(bad)).toEqual([...pictures, "abc.ttf", "color.cube"]);
    expect(canvasPaths(canvas)).toEqual([...unsupportedPaths(bad), "sky.png"]);
    const layers = mapLayerPaths(canvas.layers, () => "clouds.png");
    expect(layers[0]).toBe(bad);
    const saved = patchCanvas(canvas, { ...canvas, layers }, PATH);
    expect(saved).toContain(markup);
    expect(saved).toContain('data-src="clouds.png"');
    expect(saved).toContain("font-family: 'abc.ttf'; src: url('abc.ttf')");
  });

  it("keeps a mask's dependent filter and image in a saved file only", () => {
    const mask = { src: "mask.png", x: 0, y: 0, width: 40, height: 40, softness: 5 };
    const html = made([{ ...BEACH, mask }]).html.replace('data-name="Background"', 'data-extra="yes"');
    const canvas = parseCanvasFile(html) as ParsedCanvas;
    expect(canvas.undrawn).toHaveLength(1);
    const block = html.slice(html.indexOf('<svg data-role="filters"'), html.indexOf("</svg>") + 6);
    expect(block).toContain("<filter");
    expect(block).toContain("<image");
    expect(block).toContain("<mask");
    expect(patchCanvas(canvas, canvas, PATH)).toContain(block);
    expect(canvasFilters(canvas.layers, canvas)).toBeUndefined();
  });

  it("blocks malformed lists and layers even after a local problem or inside an unsupported group", () => {
    const unclosed = `<li data-src="a.png">${image}`;
    for (const items of [vignette + unclosed, `<li data-type="group" data-extra="x"><ol>${unclosed}</ol></li>`]) {
      const canvas = read(items);
      expect(canvas.problems).toHaveLength(2);
      expect(canvas.readOnly).toContain("</li>");
      expect(() => patchCanvas(canvas, canvas, PATH)).toThrow(/read-only/);
      expect(() => writeCanvasMetadata(canvas, [], PATH)).toThrow(/read-only/);
    }
    expect(read(`<li data-type="group"><ol data-extra="yes">${image}</ol></li>`).readOnly).toContain("data-extra");
  });
});

describe("layers that can merge over transparency", () => {
  const look: CanvasAdjustmentLayer = { kind: "adjustment", name: "Look", filter: "invert", amount: 1, opacity: 1 };

  it("keeps the selected siblings in order and respects locks and visibility inside and outside a group", () => {
    const layers = [group([BOTTLE, BEACH]), BOTTLE];
    expect(mergeRange(layers, [0, 0], 2)).toEqual([BOTTLE, BEACH]);
    expect(mergeRange([group([BOTTLE, BEACH], { locked: true })], [0, 0], 2)).toMatch(/unlock/i);
    expect(mergeRange([group([{ ...BEACH, hidden: true }]), BOTTLE], [0], 2)).toMatch(/show/i);
    expect(mergeRange([group([{ ...BEACH, locked: true }]), BOTTLE], [0], 2)).toMatch(/unlock/i);
    expect(mergeRange([look, look], [0], 2)).toMatch(/picture/);
  });

  it("follows blends through pass-through groups up to the nearest isolated backdrop", () => {
    const layers = [SHADE, BOTTLE];
    expect(mergeRange([group(layers), BEACH], [0, 0], 2)).toMatch(/underneath/);
    expect(mergeRange([group(layers, { isolation: "isolate" }), BEACH], [0, 0], 2)).toEqual(layers);
    expect(mergeRange([group([look]), BOTTLE, BEACH], [0], 2)).toMatch(/underneath/);
    expect(mergeRange([look, BOTTLE, BEACH], [0], 3)).toEqual([look, BOTTLE, BEACH]);
    const paper = { kind: "solid", name: "Paper", color: "#ffffff", opacity: 1 } as const;
    expect(mergeRange([look, paper, BEACH], [0], 2)).toEqual([look, paper]);
    expect(mergeRange([look, { ...paper, opacity: 0.5 }, BEACH], [0], 2)).toMatch(/underneath/);
  });

  it("keeps off-canvas pixels available to a parent effect unless the group itself is merged", () => {
    const blur: LayerBlur = { radius: 2, edges: "soft" };
    const layers = [group([BOTTLE, BEACH], { blur }), BEACH];
    expect(mergeRange(layers, [0, 0], 2)).toMatch(/whole group/);
    expect(mergeRange(layers, [0], 2)).toEqual(layers);
    expect(mergeRange([group([BOTTLE, BEACH], { blur: { ...blur, hidden: true } })], [0, 0], 2)).toEqual([
      BOTTLE,
      BEACH,
    ]);
  });
});

describe("groups and blend modes", () => {
  it("reads a group's layers inside it and a layer's blend mode, keyed in the order they're written", () => {
    const canvas = made([group([SHADE, BOTTLE]), BEACH]);
    expect(canvas.layers).toEqual([
      {
        ...group([
          { ...SHADE, key: 1 },
          { ...BOTTLE, key: 2 },
        ]),
        key: 0,
      },
      { ...BEACH, key: 3 },
    ]);
    const page = `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10"><li data-type="group" data-name="G"></li><li data-type="image" data-src="b.png"></li></ol></body></html>`;
    expect(parseCanvasFile(page)?.layers).toEqual([
      { kind: "group", name: "G", opacity: 1, isolation: "isolate", layers: [], key: 0 },
      { name: "b", src: "b.png", x: 0, y: 0, opacity: 1, key: 1 },
    ]);
  });

  it("reports a mode it doesn't know or an attribute the kind doesn't take, inside a group too", () => {
    const page = (li: string) =>
      `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10">${li}</ol></body></html>`;
    expect(
      parseCanvasFile(page('<li data-name="Shade" data-src="a.png" data-blend="dissolve"></li>'))?.problems[0],
    ).toBe('Layer "Shade" sets data-blend to "dissolve", which this version of Pragma can\'t draw.');
    expect(parseCanvasFile(page('<li data-type="group" data-name="G" data-isolation="auto"></li>'))?.problems[0]).toBe(
      'Layer "G" sets data-isolation to "auto", which this version of Pragma can\'t draw.',
    );
    expect(
      parseCanvasFile(page('<li data-name="S" data-src="a.png" data-isolation="isolate"></li>'))?.problems[0],
    ).toBe('Layer "S" uses data-isolation, which this version of Pragma can\'t draw.');
    expect(parseCanvasFile(page('<li data-type="group" data-name="G" data-src="a.png"></li>'))?.problems[0]).toBe(
      'Layer "G" uses data-src, which this version of Pragma can\'t draw.',
    );
    const inner = parseCanvasFile(
      page(
        '<li data-type="group" data-name="G"><ol><li data-type="shape" data-name="T"></li><li data-src="b.png"></li></ol></li>',
      ),
    );
    expect(inner?.problems[0]).toContain('Layer "T"');
    expect(inner?.undrawn).toEqual(["T"]);
    expect(((inner as ParsedCanvas).layers[0] as CanvasGroup).layers.map((layer) => layer.name)).toEqual(["T", "b"]);
  });

  it("writes a group's layers in a list of its own, its defaults left out", () => {
    const html = made([group([SHADE, BOTTLE]), BEACH]).html;
    expect(html).toContain(
      [
        '    <li data-type="group" data-name="Things" data-isolation="pass-through">',
        "      <ol>",
        '        <li data-name="Shade" data-src="art/shade.png" data-blend="multiply" style="left: 0px; top: 0px; mix-blend-mode: multiply; z-index: 3"><img src="art/shade.png" alt=""></li>',
        '        <li data-name="Bottle" data-src="generated/bottle-02.png" data-x="270" data-y="300" data-opacity="0.6" style="left: 270px; top: 300px; opacity: 0.6; z-index: 2"><img src="generated/bottle-02.png" alt=""></li>',
        "      </ol>",
        "    </li>",
        '    <li data-name="Background"',
      ].join("\n"),
    );
    expect(made([group([], { isolation: "isolate", name: "Empty" })]).html).toContain(
      '<li data-type="group" data-name="Empty" style="z-index: 1">\n      <ol>\n      </ol>\n    </li>',
    );
  });

  it("moves a layer into a group and out again, keeping its text", () => {
    const html = made([group([SHADE]), BEACH]).html.replace(
      '<li data-name="Background"',
      "<li title='kept' data-name=\"Background\"",
    );
    const canvas = parseCanvasFile(html) as ParsedCanvas;
    const [things, beach] = canvas.layers as [CanvasGroup, CanvasLayer];
    const inside = writeCanvas(canvas, { ...canvas, layers: [{ ...things, layers: [...things.layers, beach] }] }, PATH);
    expect(inside).toContain(
      `        <li title='kept' data-name="Background" data-src="generated/beach-04.png" style="left: 0px; top: 0px; z-index: 1">`,
    );
    const read = parseCanvasFile(inside) as ParsedCanvas;
    const moved = read.layers[0] as CanvasGroup;
    const out = writeCanvas(
      read,
      { ...read, layers: [{ ...moved, layers: [moved.layers[0]] }, moved.layers[1]] },
      PATH,
    );
    expect(out).toBe(html);
  });

  it("wraps kept layers in a new group, each keeping its text", () => {
    const html = made([BOTTLE, BEACH]).html.replace('<li data-name="Bottle"', "<li title='kept' data-name=\"Bottle\"");
    const canvas = parseCanvasFile(html) as ParsedCanvas;
    const out = writeCanvas(canvas, { ...canvas, layers: [group([canvas.layers[0]]), canvas.layers[1]] }, PATH);
    expect(flatTags(out)).toContain(
      [
        '    <li data-type="group" data-name="Things" data-isolation="pass-through">',
        "      <ol>",
        `        <li title='kept' data-name="Bottle" data-src="generated/bottle-02.png" data-x="270" data-y="300" data-opacity="0.6" style="left: 270px; top: 300px; opacity: 0.6; z-index: 2">`,
      ].join("\n"),
    );
  });

  it("takes data-blend and data-isolation away when set back to their defaults", () => {
    const canvas = made([group([SHADE], { blend: "screen" })]);
    const things = canvas.layers[0] as CanvasGroup;
    const shade = { ...things.layers[0], blend: "normal" } as CanvasLayer;
    const reset: CanvasGroup = { ...things, isolation: "isolate", blend: undefined, layers: [shade] };
    const out = writeCanvas(canvas, { ...canvas, layers: [reset] }, PATH);
    expect(out).toContain('<li data-type="group" data-name="Things" style="z-index: 1">');
    expect(out).toContain('<li data-name="Shade" data-src="art/shade.png" style="left: 0px; top: 0px; z-index: 1">');
  });

  it("numbers an isolated group's layers within it and a pass-through group's among those around it", () => {
    const through = group([SHADE, BOTTLE]);
    const isolated = group([SHADE, BOTTLE], { opacity: 0.5 });
    const positions = (layers: CanvasLayer[]) =>
      [...stackPositions(layers)].map(([layer, at]) => [layer.name, at] as const);
    expect(positions([through, BEACH])).toEqual([
      ["Background", 1],
      ["Bottle", 2],
      ["Shade", 3],
    ]);
    expect(positions([isolated, BEACH])).toEqual([
      ["Background", 1],
      ["Things", 2],
      ["Bottle", 1],
      ["Shade", 2],
    ]);
  });

  it("styles a pass-through group only to hide it, and an isolated one as a layer", () => {
    const layers: CanvasLayer[] = [];
    expect(groupStyle({ isolation: "pass-through", opacity: 1, layers }, undefined, SIZE)).toBe("");
    expect(groupStyle({ isolation: "pass-through", opacity: 1, hidden: true, layers }, undefined, SIZE)).toBe(
      "visibility: hidden",
    );
    expect(groupStyle({ isolation: "pass-through", opacity: 1, blend: "screen", layers }, 2, SIZE)).toBe(
      "mix-blend-mode: screen; z-index: 2",
    );
    expect(groupStyle({ isolation: "isolate", opacity: 0.25, hidden: true, layers }, 1, SIZE)).toBe(
      "opacity: 0.25; visibility: hidden; z-index: 1",
    );
  });
});

describe("a layer's size", () => {
  it("scales against the canvas and applies manual percentages afterwards", () => {
    const canvas = { width: 1920, height: 1080 };
    const source = { ...BEACH, width: 800, height: 600 };
    const draw = (replacementFit: "crop" | "fit" | "fill" | "stretch") =>
      imageDrawing({ ...source, replacementFit }, canvas);
    expect(draw("crop")).toMatchObject({ x: 560, y: 240, width: 800, height: 600 });
    expect(draw("fit")).toMatchObject({ x: 240, y: 0, width: 1440, height: 1080 });
    expect(draw("fill")).toMatchObject({ x: 0, y: -180, width: 1920, height: 1440 });
    expect(draw("stretch")).toMatchObject({ x: 0, y: 0, width: 1920, height: 1080 });
    const layer = { ...source, replacementFit: "fit", scaleX: 50, scaleY: 25, x: 10, y: -5 } as const;
    expect(imageDrawing(layer, canvas)).toMatchObject({ x: 610, y: 400, width: 720, height: 270 });
    expect(imageDrawing(layer, { width: 600, height: 600 })).toMatchObject({ x: 160, y: 238, width: 300, height: 113 });
  });

  it("writes the drawn size and anchor to HTML and keeps the source dimensions on resize", () => {
    const layer = {
      ...BEACH,
      width: 120,
      height: 60,
      replacementFit: "fill",
      replacementAlign: "bottom-right",
    } as const;
    const canvas = made([layer], { width: 100, height: 100 });
    expect(canvas.readOnly).toBeUndefined();
    expect(canvas.layers[0]).toMatchObject(layer);
    expect(canvas.html).toContain(
      'style="left: -100px; top: 0px; z-index: 1"><img src="generated/beach-04.png" alt="" width="200" height="100">',
    );
    const edit = { ...layer, key: 0, replacementFit: "fit", replacementAlign: "left", scaleX: 50, scaleY: 50 } as const;
    const changed = parseCanvasFile(
      writeCanvas(canvas, { ...canvas, width: 160, layers: [edit] }, PATH),
    ) as ParsedCanvas;
    expect(changed.layers).toEqual([edit]);
    expect(changed.html).toContain(
      'style="left: 0px; top: 30px; z-index: 1"><img src="generated/beach-04.png" alt="" width="80" height="40">',
    );
    const resized = writeCanvas(changed, { ...changed, width: 200 }, PATH);
    expect(resized).toContain('alt="" width="100" height="50"');
  });

  it("keeps SVG stretching when inlining a download", () => {
    const canvas = made([{ ...BEACH, src: "art.svg", width: 80, height: 80, replacementFit: "stretch" }]);
    expect(canvas.html).toContain('src="art.svg#svgView(preserveAspectRatio(none))"');
    const download = withInlinedFiles(canvas, PATH, () => "data:image/svg+xml;base64,BBBB");
    expect(download).toContain(
      'src="data:image/svg+xml;base64,BBBB#svgView(preserveAspectRatio(none))" alt="" width="900" height="1200"',
    );
  });

  it("removes discarded scaling choices on save", () => {
    const canvas = made([{ ...BOTTLE, width: 30, height: 90 }]);
    for (const discarded of ["tile", "original"]) {
      const html = canvas.html.replace('data-name="Bottle"', `data-name="Bottle" data-replacement-fit="${discarded}"`);
      const read = parseCanvasFile(html) as ParsedCanvas;
      expect(read.readOnly).toBeUndefined();
      expect(read.layers).toEqual(canvas.layers);
      expect(writeCanvas(read, read, PATH)).toBe(canvas.html);
    }
  });

  it("requires a known scaling mode, alignment and source dimensions for scaling", () => {
    const html = made([BOTTLE]).html;
    const read = (attributes: string) =>
      parseCanvasFile(html.replace('data-name="Bottle"', `data-name="Bottle" ${attributes}`));
    expect(read('data-replacement-fit="original" data-replacement-align="center"')?.layers).toEqual([
      { ...BOTTLE, key: 0 },
    ]);
    expect(read('data-replacement-fit="cover"')?.problems[0]).toContain("data-replacement-fit");
    expect(read('data-replacement-align="middle"')?.problems[0]).toContain("data-replacement-align");
    expect(read('data-replacement-fit="fit"')?.problems[0]).toContain("data-width and data-height");
    expect(read('data-scale-x="0"')?.problems[0]).toContain("data-scale-x");
    expect(read('data-scale-y="NaN"')?.problems[0]).toContain("data-scale-y");
    expect(read('data-scale-canvas="1 0"')?.problems[0]).toContain("data-scale-canvas");
    expect(read('data-replacement-fit="crop"')?.problems[0]).toContain("data-width and data-height");
  });

  it("reads data-width and data-height, and reports one without the other or a size not above 0", () => {
    const html = made([BOTTLE, BEACH]).html;
    const sized = parseCanvasFile(
      html.replace('data-name="Bottle"', 'data-name="Bottle" data-width="80" data-height="40"'),
    );
    expect(sized?.problems[0]).toBeUndefined();
    expect(sized?.layers[0]).toMatchObject({ name: "Bottle", width: 80, height: 40 });
    expect(sized?.layers[1]).not.toHaveProperty("width");
    const half = parseCanvasFile(html.replace('data-name="Bottle"', 'data-name="Bottle" data-width="80"'));
    expect(half?.problems[0]).toBe(
      `Layer "Bottle" sets data-width without data-height, which this version of Pragma can't draw.`,
    );
    const none = parseCanvasFile(
      html.replace('data-name="Bottle"', 'data-name="Bottle" data-width="0" data-height="40"'),
    );
    expect(none?.problems[0]).toBe(`Layer "Bottle" sets data-width to "0", which this version of Pragma can't draw.`);
  });

  it("reports a group given a size", () => {
    const group: CanvasGroup = { kind: "group", name: "Light", opacity: 1, isolation: "isolate", layers: [BOTTLE] };
    const html = made([group]).html.replace('data-type="group"', 'data-type="group" data-width="8" data-height="8"');
    expect(parseCanvasFile(html)?.problems[0]).toBe(
      `Layer "Light" uses data-width, which this version of Pragma can't draw.`,
    );
  });

  it("writes a size into data-* and the img, and takes both away when it is cleared", () => {
    const html = made([BOTTLE, BEACH]).html;
    const canvas = parseCanvasFile(html) as ParsedCanvas;
    const scale = (layer: CanvasLayer) => (layer.name === "Bottle" ? { ...layer, width: 120, height: 60 } : layer);
    const scaled = writeCanvas(canvas, { ...canvas, layers: canvas.layers.map(scale) }, PATH);
    expect(lineDiff(html, scaled)).toEqual([
      [
        `    <li data-name="Bottle" data-src="generated/bottle-02.png" data-x="270" data-y="300" data-opacity="0.6" style="left: 270px; top: 300px; opacity: 0.6; z-index: 2"><img src="generated/bottle-02.png" alt=""></li>`,
        `    <li data-name="Bottle" data-src="generated/bottle-02.png" data-x="270" data-y="300" data-opacity="0.6" data-width="120" data-height="60" style="left: 270px; top: 300px; opacity: 0.6; z-index: 2"><img src="generated/bottle-02.png" alt="" width="120" height="60"></li>`,
      ],
    ]);
    const read = parseCanvasFile(scaled) as ParsedCanvas;
    const clear = (layer: CanvasLayer) => ({ ...layer, width: undefined, height: undefined }) as CanvasLayer;
    expect(writeCanvas(read, { ...read, layers: read.layers.map(clear) }, PATH)).toBe(html);
  });

  it("writes a new layer's size, which reads back as written", () => {
    const canvas = made([{ ...BOTTLE, width: 30, height: 90 }]);
    expect(canvas.html).toContain(
      '<li data-name="Bottle" data-src="generated/bottle-02.png" data-x="270" data-y="300" data-width="30" data-height="90" data-opacity="0.6"',
    );
    expect(canvas.html).toContain('<img src="generated/bottle-02.png" alt="" width="30" height="90">');
    expect(canvas.layers[0]).toMatchObject({ width: 30, height: 90 });
  });
});

describe("the derived img src", () => {
  it("is relative from the canvas's folder within its root", () => {
    expect(derivedSrc("generated/beach.png", PATH)).toBe("generated/beach.png");
    expect(derivedSrc("/art/logo.png", PATH)).toBe("../art/logo.png");
    expect(derivedSrc("/art/logo.png", "projects/drafts/poster.canvas.html")).toBe("../../art/logo.png");
    expect(derivedSrc("../art/a b.png", PATH)).toBe("../art/a%20b.png");
  });

  it("is none for a library image or a path naming nothing", () => {
    expect(derivedSrc("lib:stock/sky.png", PATH)).toBeUndefined();
    expect(derivedSrc("../../outside.png", PATH)).toBeUndefined();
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

describe("a canvas with its images inlined", () => {
  it("sets each layer's img src it's given and changes no other byte", () => {
    const canvas = made([
      group([{ ...BOTTLE, width: 30, height: 40 }], { name: "Product" }),
      { ...BEACH, src: "lib:stock/sky.png" },
      { ...BEACH, name: "Gone", src: "gone.png" },
    ]);
    const inlined = withInlinedFiles(canvas, PATH, (src) => (src === "gone.png" ? undefined : `data:${src}`));
    expect(lineDiff(canvas.html, inlined)).toEqual([
      [
        expect.stringContaining('<img src="generated/bottle-02.png" alt="" width="30" height="40">'),
        expect.stringContaining('<img src="data:generated/bottle-02.png" alt="" width="30" height="40">'),
      ],
      [expect.stringContaining('<img alt="">'), expect.stringContaining('<img alt="" src="data:lib:stock/sky.png">')],
    ]);
  });

  it("gives a layer written without an img one", () => {
    const html = flatTags(newCanvasHtml({ width: 10, height: 10, layers: [BEACH] }, PATH)).replace(/<img [^>]*>/, "");
    const canvas = parseCanvasFile(html) as ParsedCanvas;
    expect(withInlinedFiles(canvas, PATH, () => "data:x")).toBe(
      html.replace(
        'style="left: 0px; top: 0px; z-index: 1">',
        'style="left: 0px; top: 0px; z-index: 1"><img src="data:x" alt="">',
      ),
    );
  });
});

const TITLE: CanvasTextLayer = {
  kind: "text",
  name: "Title",
  text: "Summer & <sale>\nAll week",
  x: 40,
  y: 60,
  width: 500,
  font: "../fonts/Display%20Bold.woff2",
  fontFamily: "India Sans",
  size: 64,
  lineHeight: 1.2,
  color: "#c0392b",
  align: "center",
  opacity: 1,
};
const TITLE_HTML =
  '<li data-type="text" data-name="Title" data-x="40" data-y="60" data-width="500" data-font="../fonts/Display%20Bold.woff2" data-font-family="India Sans" data-size="64" data-color="#c0392b" data-align="center" style="left: 40px; top: 60px; width: 500px; font-family: \'../fonts/Display%20Bold.woff2\', \'India Sans\', sans-serif; font-size: 64px; line-height: 1.2; color: #c0392b; text-align: center; z-index: 1">Summer &amp; &lt;sale&gt;\nAll week</li>';
const FACES =
  "  <style data-role=\"fonts\">\n@font-face { font-family: '../fonts/Display%20Bold.woff2'; src: url('../fonts/Display%20Bold.woff2'); }\n</style>\n";

describe("layer rotation", () => {
  it("keeps the unturned boxes and sources through a new file, a patch and a reset", () => {
    const image = { ...BOTTLE, width: 31, height: 20, rotation: 90 };
    const text = { ...TITLE, rotation: 352.75 };
    const html = newCanvasHtml({ width: 900, height: 1200, layers: [image, text] }, PATH);
    expect(html).toContain("transform: translate(0.5px, 0.5px) rotate(90deg)");
    expect(html).toContain("transform: rotate(352.75deg)");
    const canvas = parseCanvasFile(
      html.replace('data-name="Bottle"', 'title="keep" data-name="Bottle"'),
    ) as ParsedCanvas;
    expect(canvas.layers).toEqual([
      { ...image, key: 0 },
      { ...text, key: 1 },
    ]);
    const layers = canvas.layers.map((layer) => ({ ...layer, rotation: 32.5 }));
    const edited = writeCanvas(canvas, { ...canvas, layers }, PATH);
    expect(edited.match(/data-rotation="32.5"/g)).toHaveLength(2);
    expect(edited.match(/transform: rotate\(32.5deg\)/g)).toHaveLength(2);
    const turned = parseCanvasFile(edited) as ParsedCanvas;
    const reset = writeCanvas(
      turned,
      { ...turned, layers: turned.layers.map((layer) => ({ ...layer, rotation: undefined })) },
      PATH,
    );
    expect(reset).toContain('title="keep"');
    expect(reset).not.toMatch(/data-rotation|transform: rotate/);
    expect(parseCanvasFile(reset)?.layers).toEqual([
      { ...BOTTLE, key: 0, width: 31, height: 20 },
      { ...TITLE, key: 1 },
    ]);
  });

  it("reports invalid angles or a turn on another kind", () => {
    for (const fields of [
      'data-src="pic.png" data-rotation="-10"',
      'data-src="pic.png" data-rotation="90deg"',
      'data-type="text" data-rotation="360"',
      'data-type="text" data-rotation="NaN"',
      'data-type="group" data-rotation="1"',
      'data-type="invert" data-settings="1" data-rotation="15"',
    ]) {
      const html = `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10"><li ${fields}></li></ol></body></html>`;
      const read = parseCanvasFile(html);
      expect(read?.problems[0]).toContain("data-rotation");
      expect(read?.undrawn).toHaveLength(1);
    }
  });
});

describe("a text layer", () => {
  const page = (li: string) =>
    `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10">${li}</ol></body></html>`;

  it("writes its text as the element's content and its type as data-*, reading back as written", () => {
    const html = newCanvasHtml({ name: "Poster", width: 900, height: 1200, layers: [TITLE] }, PATH);
    expect(flatTags(html)).toContain(TITLE_HTML);
    expect(parseCanvasFile(html)?.layers).toEqual([{ ...TITLE, key: 0 }]);
  });

  it("leaves out what is at its default, but its size", () => {
    const plain = { ...TITLE, x: 0, y: 0, width: undefined, font: undefined, fontFamily: undefined, ...TEXT_DEFAULTS };
    const html = newCanvasHtml({ width: 10, height: 10, layers: [{ ...plain, text: "Hi" }] }, PATH);
    expect(flatTags(html)).toContain(
      '<li data-type="text" data-name="Title" data-size="48" data-color="#000000" style="left: 0px; top: 0px; width: max-content; font-family: sans-serif; font-size: 48px; line-height: 1.2; color: #000000; text-align: left; z-index: 1">Hi</li>',
    );
    expect(html).not.toContain('data-role="fonts"');
  });

  it("reads one written with no type but its kind at the defaults, named by its first line with words", () => {
    const canvas = parseCanvasFile(page('<li data-type="text">\n  \n  Hello   there,  world \nagain</li>'));
    expect(canvas?.problems[0]).toBeUndefined();
    expect(canvas?.layers).toEqual([
      {
        kind: "text",
        name: "Hello there, world",
        text: "\n  \n  Hello   there,  world \nagain",
        x: 0,
        y: 0,
        opacity: 1,
        key: 0,
        ...TEXT_DEFAULTS,
      },
    ]);
    expect(parseCanvasFile(page('<li data-type="text"></li>'))?.layers[0].name).toBe("Layer 1");
  });

  it("reports markup in its text, or a type it can't draw", () => {
    const refused = (li: string) => parseCanvasFile(page(li))?.problems[0];
    expect(refused('<li data-type="text" data-name="T">a <b>bold</b> word</li>')).toBe(
      'Layer "T" holds markup, which this version of Pragma can\'t draw.',
    );
    expect(refused('<li data-type="text" data-name="T" data-slant="10">a</li>')).toBe(
      'Layer "T" uses data-slant, which this version of Pragma can\'t draw.',
    );
    expect(refused('<li data-type="text" data-name="T" data-src="a.png">a</li>')).toContain("uses data-src");
    for (const [attribute, value] of [
      ["data-size", "0"],
      ["data-size", "big"],
      ["data-line-height", "-1"],
      ["data-color", "red"],
      ["data-align", "justify"],
      ["data-width", "0"],
    ]) {
      expect(refused(`<li data-type="text" data-name="T" ${attribute}="${value}">a</li>`)).toBe(
        `Layer "T" sets ${attribute} to "${value}", which this version of Pragma can't draw.`,
      );
    }
  });

  it("writes a text change as its content alone, and a type change as its attributes and style", () => {
    const canvas = made([TITLE, BEACH]);
    const edit = (change: Partial<CanvasTextLayer>) =>
      writeCanvas(
        canvas,
        { width: 900, height: 1200, layers: [{ ...canvas.layers[0], ...change } as CanvasLayer, canvas.layers[1]] },
        PATH,
      );
    expect(lineDiff(canvas.html, edit({ text: "Summer & <sale>\nAll month" }))).toEqual([
      ["All week</li>", "All month</li>"],
    ]);
    expect(lineDiff(canvas.html, edit({ color: "#ffffff", align: "left" }))).toEqual([
      [
        expect.stringContaining('data-color="#c0392b" data-align="center"'),
        expect.stringContaining('data-color="#ffffff" style="left: 40px; top: 60px; width: 500px;'),
      ],
    ]);
    expect(edit({ color: "#ffffff", align: "left" })).toContain("color: #ffffff; text-align: left; z-index: 2");
  });

  it("keeps a face in the head for each font file its text layers link, and drops the block with the last", () => {
    const canvas = made([TITLE]);
    expect(canvas.html).toContain(`</style>\n${FACES}</head>`);
    const relinked = writeCanvas(
      canvas,
      { width: 900, height: 1200, layers: [{ ...canvas.layers[0], font: "/fonts/Other.ttf" } as CanvasLayer] },
      PATH,
    );
    expect(relinked).toContain("@font-face { font-family: '/fonts/Other.ttf'; src: url('../fonts/Other.ttf'); }");
    expect(relinked).not.toContain("Display");
    const unlinked = writeCanvas(
      canvas,
      { width: 900, height: 1200, layers: [{ ...canvas.layers[0], font: undefined } as CanvasLayer] },
      PATH,
    );
    expect(unlinked).not.toContain('data-role="fonts"');
    expect(unlinked).toContain("</style>\n</head>");
    const added = writeCanvas(made([BEACH]), { width: 900, height: 1200, layers: [TITLE, BEACH] }, PATH);
    expect(added).toContain(`</style>\n${FACES}</head>`);
  });

  it("gives a library's font file no face, which a browser can't load", () => {
    const html = newCanvasHtml({ width: 10, height: 10, layers: [{ ...TITLE, font: "lib:type/Display.woff2" }] }, PATH);
    expect(html).not.toContain("@font-face");
    expect(html).toContain("font-family: 'lib:type/Display.woff2', 'India Sans', sans-serif");
  });

  it("inlines each font file's face it's given", () => {
    const canvas = made([TITLE]);
    const inlined = withInlinedFiles(
      canvas,
      PATH,
      () => undefined,
      () => "data:font/woff2;base64,AAAA",
    );
    expect(lineDiff(canvas.html, inlined)).toEqual([
      [
        "@font-face { font-family: '../fonts/Display%20Bold.woff2'; src: url('../fonts/Display%20Bold.woff2'); }",
        "@font-face { font-family: '../fonts/Display%20Bold.woff2'; src: url('data:font/woff2;base64,AAAA'); }",
      ],
    ]);
  });

  it("moves its font file's path with the file", () => {
    const moved = mapLayerPaths([group([TITLE]), BEACH], (path) => `moved/${path}`);
    expect(((moved[0] as CanvasGroup).layers[0] as CanvasTextLayer).font).toBe("moved/../fonts/Display%20Bold.woff2");
    expect((moved[1] as typeof BEACH).src).toBe("moved/generated/beach-04.png");
    expect(mapLayerPaths([{ ...TITLE, font: undefined }], () => "x")).toEqual([{ ...TITLE, font: undefined }]);
  });

  it("names its font in CSS strings that neither quotes nor a style element's end break out of", () => {
    expect(cssString("it's \\ </style>\n")).toBe("'it\\'s \\\\ \\3c /style>\\a '");
    expect(fileFontFamily({ fontFamily: "Font's" })).toBe("'Font\\'s', sans-serif");
    expect(fileFontFamily({})).toBe("sans-serif");
  });

  it("writes its tracking as data-tracking and letter-spacing in ems, leaving out 0", () => {
    const canvas = made([{ ...TITLE, tracking: -25 }]);
    expect(canvas.html).toContain('data-size="64" data-tracking="-25" data-color="#c0392b"');
    expect(canvas.html).toContain("line-height: 1.2; letter-spacing: -0.025em; color: #c0392b");
    expect(canvas.layers[0]).toEqual({ ...TITLE, tracking: -25, key: 0 });
    const widened = writeCanvas(
      canvas,
      { width: 900, height: 1200, layers: [{ ...canvas.layers[0], tracking: 200 } as CanvasLayer] },
      PATH,
    );
    expect(lineDiff(canvas.html, widened)).toEqual([
      [expect.stringContaining('data-tracking="-25"'), expect.stringContaining('data-tracking="200"')],
    ]);
    expect(widened).toContain("letter-spacing: 0.2em");
    const reset = writeCanvas(
      canvas,
      { width: 900, height: 1200, layers: [{ ...canvas.layers[0], tracking: undefined } as CanvasLayer] },
      PATH,
    );
    expect(reset).not.toMatch(/data-tracking|letter-spacing: -/);
    expect(parseCanvasFile(page('<li data-type="text" data-tracking="0">a</li>'))?.layers[0]).not.toHaveProperty(
      "tracking",
    );
  });

  it("reports tracking that isn't a whole number from -1000 to 10000", () => {
    for (const value of ["10.5", "-1001", "10001", "0.1em", ""]) {
      expect(
        parseCanvasFile(page(`<li data-type="text" data-name="T" data-tracking="${value}">a</li>`))?.problems[0],
      ).toBe(`Layer "T" sets data-tracking to "${value}", which this version of Pragma can't draw.`);
    }
    for (const value of ["-1000", "10000"]) {
      const read = parseCanvasFile(page(`<li data-type="text" data-tracking="${value}">a</li>`));
      expect(read?.problems[0]).toBeUndefined();
      expect(read?.layers[0]).toMatchObject({ tracking: Number(value) });
    }
  });

  it("writes its weight and what thickens it as data-weight, a font-weight and a line in ems", () => {
    const canvas = made([{ ...TITLE, weight: 650, thicken: 1.5 }, BEACH]);
    expect(canvas.layers).toEqual([
      { ...TITLE, weight: 650, thicken: 1.5, key: 0 },
      { ...BEACH, key: 1 },
    ]);
    expect(canvas.html).toContain('data-font-family="India Sans" data-weight="650 1.5" data-size="64"');
    expect(canvas.html).toContain("'India Sans', sans-serif; font-weight: 650; font-size: 64px;");
    expect(canvas.html).toContain("color: #c0392b; -webkit-text-stroke: 0.03em #c0392b; text-align: center;");
    const edit = (change: Partial<CanvasTextLayer>) => {
      const [title, beach] = canvas.layers;
      return writeCanvas(canvas, { ...canvas, layers: [{ ...title, ...change } as CanvasLayer, beach] }, PATH);
    };
    expect(edit({})).toBe(canvas.html);
    for (const [change, value, style] of [
      [{ weight: 300 }, "300 1.5", "font-weight: 300; "],
      [{ weight: undefined }, "400 1.5", "-webkit-text-stroke: 0.03em"],
      [{ thicken: undefined }, "650", "font-weight: 650; "],
      [{ thicken: 0.33 }, "650 0.33", "-webkit-text-stroke: 0.0066em #c0392b"],
    ] as const) {
      const changed = edit(change);
      expect(lineDiff(canvas.html, changed)).toEqual([
        [expect.stringContaining('data-weight="650 1.5"'), expect.stringContaining(`data-weight="${value}"`)],
      ]);
      expect(changed).toContain(style);
      expect(parseCanvasFile(changed)?.layers[0]).toEqual({ ...canvas.layers[0], ...change });
    }
    const plain = edit({ weight: undefined, thicken: undefined });
    expect(plain).toBe(made([TITLE, BEACH]).html);
  });

  it("keeps a weight written at its default, and one no edit touched, as written", () => {
    for (const value of ["400", " 400  0", "700", "700 1.50"]) {
      const canvas = parseCanvasFile(page(`<li data-type="text" data-weight="${value}">a</li>`)) as ParsedCanvas;
      expect(canvas.readOnly).toBeUndefined();
      const [layer] = canvas.layers;
      const moved = writeCanvas(canvas, { ...canvas, layers: [{ ...layer, x: 5 } as CanvasLayer] }, PATH);
      expect(moved).toContain(`data-weight="${value}"`);
      expect(moved).toContain('data-x="5"');
    }
    const { layers } = parseCanvasFile(page('<li data-type="text" data-weight="400 0">a</li>')) as ParsedCanvas;
    expect(layers[0]).not.toHaveProperty("weight");
    expect(layers[0]).not.toHaveProperty("thicken");
  });

  it("reports a weight past its limits, or on another kind", () => {
    const refused = (li: string) => parseCanvasFile(page(li))?.problems[0];
    for (const value of ["", "bold", "0", "1001", "650.5", "400 11", "400 1 1"])
      expect(refused(`<li data-type="text" data-name="T" data-weight="${value}">a</li>`)).toBe(
        `Layer "T" sets data-weight to "${value}", which this version of Pragma can't draw.`,
      );
    expect(refused('<li data-name="P" data-src="a.png" data-weight="700"></li>')).toContain("uses data-weight");
  });

  it("styles its box as wide as its longest line without a width", () => {
    expect(textStyle({ ...TITLE, width: undefined, opacity: 0.5, blend: "screen" }, 2, "x")).toBe(
      "left: 40px; top: 60px; width: max-content; font-family: x; font-size: 64px; line-height: 1.2; color: #c0392b; text-align: center; opacity: 0.5; mix-blend-mode: screen; z-index: 2",
    );
  });

  it("goes by its first line with words, shortened", () => {
    expect(textName("\n  \n Big   sale ")).toBe("Big sale");
    expect(textName(" \n ")).toBeUndefined();
    expect(textName("x".repeat(50))).toBe(`${"x".repeat(39)}…`);
  });
});

describe("a shape layer", () => {
  const page = (li: string) =>
    `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10">${li}</ol></body></html>`;
  const SQUARE: CanvasShapeLayer = {
    kind: "shape",
    name: "Square",
    shape: "rectangle",
    x: 20,
    y: 30,
    width: 100,
    height: 80,
    color: "#c0392b",
    opacity: 1,
  };
  const SQUARE_HTML =
    '<li data-type="shape" data-name="Square" data-shape="rectangle" data-x="20" data-y="30" data-width="100" data-height="80" data-color="#c0392b" style="left: 20px; top: 30px; z-index: 1">' +
    '<svg width="100" height="80" aria-hidden="true" style="display: block; overflow: visible"><path d="M0 0L100 0L100 80L0 80Z" fill="#c0392b"/></svg></li>';

  it("writes its box, color and drawing, reading back as written under the stylesheet every canvas has", () => {
    const html = newCanvasHtml({ ...SIZE, layers: [SQUARE] }, PATH);
    expect(flatTags(html)).toContain(SQUARE_HTML);
    expect(parseCanvasFile(html)?.layers).toEqual([{ ...SQUARE, key: 0 }]);
    const sheet = (text: string) => text.match(/<style>[\s\S]*?<\/style>/)?.[0];
    expect(sheet(html)).toBe(sheet(newCanvasHtml({ ...SIZE, layers: [BEACH] }, PATH)));
  });

  it("writes what each shape sets, read back as written, and leaves it out at its default", () => {
    const layers: CanvasShapeLayer[] = [
      { ...SQUARE, name: "Card", cornerRadii: [12, 12, 12, 12] },
      { ...SQUARE, name: "Tab", cornerRadii: [12, 8, 0, 4] },
      { ...SQUARE, name: "Stop", shape: "polygon", sides: 8, rotation: 22.5 },
      { ...SQUARE, name: "Badge", shape: "star", points: 12, innerRadius: 80, color: "none" },
      { ...SQUARE, name: "Play", shape: "triangle", cornerRadius: 6 },
      { ...SQUARE, name: "Sign", shape: "polygon", sides: 8, cornerRadius: 7 },
      { ...SQUARE, name: "Star", shape: "star", cornerRadius: 9 },
    ];
    const html = newCanvasHtml({ ...SIZE, layers }, PATH);
    for (const written of [
      'data-corner-radius="12"',
      'data-corner-radius="12 8 0 4"',
      'data-sides="8"',
      'data-points="12"',
      'data-inner-radius="80"',
      'data-color="none"',
      'data-corner-radius="6"',
      'data-corner-radius="7"',
      'data-corner-radius="9"',
    ]) {
      expect(html).toContain(written);
    }
    expect(parseCanvasFile(html)?.layers).toEqual(layers.map((layer, key) => ({ ...layer, key })));
    const defaults = parseCanvasFile(
      page(
        '<li data-type="shape" data-shape="star" data-width="4" data-height="4" data-points="5" data-inner-radius="38"></li>',
      ),
    );
    expect(defaults?.problems[0]).toBeUndefined();
    expect(defaults?.layers).toEqual([
      {
        kind: "shape",
        name: "Layer 1",
        shape: "star",
        x: 0,
        y: 0,
        width: 4,
        height: 4,
        color: "#000000",
        opacity: 1,
        key: 0,
      },
    ]);
  });

  it("writes a line by its box, its direction and what else it sets, and none of that at its default", () => {
    const line: CanvasShapeLayer = { ...SQUARE, name: "Line", shape: "line", height: 1 };
    const layers: CanvasShapeLayer[] = [
      line,
      { ...line, name: "Route", height: 80, direction: "up-left", thickness: 12, lineStyle: "dashed" },
      { ...line, name: "Arrow", arrowheads: { start: "none", end: "triangle", size: 100 } },
      { ...line, name: "Span", arrowheads: { start: "bar", end: "open", size: 250 }, lineStyle: "dotted" },
    ];
    const html = newCanvasHtml({ ...SIZE, layers }, PATH);
    const [plain, route, arrow, span] = flatTags(html).match(/<li [^>]*data-shape="line"[^>]*>/g) ?? [];
    expect(plain).not.toMatch(/data-(direction|thickness|line-style|arrowheads|rotation)/);
    expect(route).toContain('data-direction="up-left" data-thickness="12" data-line-style="dashed"');
    expect(arrow).toContain('data-arrowheads="none triangle"');
    expect(span).toContain('data-line-style="dotted" data-arrowheads="bar open 250"');
    expect(parseCanvasFile(html)?.layers).toEqual(layers.map((layer, key) => ({ ...layer, key })));
    const defaults = page(
      '<li data-type="shape" data-name="S" data-shape="line" data-width="9" data-height="1" data-direction="right" data-thickness="4" data-line-style="solid" data-arrowheads="none none 100"></li>',
    );
    expect(parseCanvasFile(defaults)?.layers).toEqual([
      {
        kind: "shape",
        name: "S",
        shape: "line",
        x: 0,
        y: 0,
        width: 9,
        height: 1,
        color: "#000000",
        opacity: 1,
        key: 0,
      },
    ]);
  });

  it("writes a path's line, which it can't do without", () => {
    const path: CanvasShapeLayer = { ...SQUARE, name: "Path", shape: "path", path: "M0 100 C20 40 60 0 100 0 Z" };
    const html = newCanvasHtml({ ...SIZE, layers: [path, { ...path, rotation: 30 }] }, PATH);
    expect(flatTags(html).match(/<li [^>]*data-shape="path"[^>]*>/g)?.[1]).toMatch(
      /data-rotation="30" data-color="#c0392b" data-path="M0 100 C20 40 60 0 100 0 Z"/,
    );
    expect(parseCanvasFile(html)?.layers).toEqual([
      { ...path, key: 0 },
      { ...path, rotation: 30, key: 1 },
    ]);
    const spelled = page(
      '<li data-type="shape" data-name="S" data-shape="path" data-width="9" data-height="9" data-path="M0,0L50 , 5"></li>',
    );
    expect(parseCanvasFile(spelled)?.layers[0]).toMatchObject({ path: "M0 0 L50 5" });
    const written = parseCanvasFile(spelled) as ParsedCanvas;
    const moved = { ...written.layers[0], x: 3 } as CanvasLayer;
    expect(writeCanvas(written, { width: 10, height: 10, layers: [moved] }, PATH)).toContain('data-path="M0,0L50 , 5"');
  });

  it("reads four radii alike as one, four zeros as none, and keeps the bytes they were written in", () => {
    const rectangle = (radius: string) =>
      page(
        `<li data-type="shape" data-name="S" data-shape="rectangle" data-width="4" data-height="4" data-corner-radius="${radius}"></li>`,
      );
    const radiiOf = (radius: string) =>
      (parseCanvasFile(rectangle(radius))?.layers[0] as CanvasShapeLayer | undefined)?.cornerRadii;
    expect([radiiOf("2"), radiiOf("2 2 2 2"), radiiOf(" 1  0 2 1 ")]).toEqual([
      [2, 2, 2, 2],
      [2, 2, 2, 2],
      [1, 0, 2, 1],
    ]);
    expect([radiiOf("0"), radiiOf("0 0 0 0")]).toEqual([undefined, undefined]);
    const written = parseCanvasFile(rectangle("2 2 2 2")) as ParsedCanvas;
    const edited = (change: Partial<CanvasShapeLayer>) =>
      writeCanvas(
        written,
        { width: 10, height: 10, layers: [{ ...written.layers[0], ...change } as CanvasLayer] },
        PATH,
      );
    expect(edited({ x: 3 })).toContain('data-corner-radius="2 2 2 2"');
    expect(edited({ cornerRadii: [3, 3, 3, 3] })).toContain('data-corner-radius="3"');
  });

  it("writes a gradient beside its color, and patches or takes off that alone", () => {
    const gradient = {
      type: "linear",
      from: { x: 50, y: 0 },
      to: { x: 50, y: 100 },
      stops: [
        { color: "#000000", opacity: 0, place: 0 },
        { color: "#000000", opacity: 0.8, place: 100 },
      ],
    } as const;
    const canvas = made([{ ...SQUARE, gradient }]);
    expect(canvas.html).toContain('data-gradient="linear 50 0 50 100, #000000 0 0, #000000 0.8 100"');
    expect(canvas.html).toContain('x1="50" y1="0" x2="50" y2="80"');
    expect(canvas.layers).toEqual([{ ...SQUARE, gradient, key: 0 }]);
    const edit = (from: ParsedCanvas, change: Partial<CanvasShapeLayer>) =>
      writeCanvas(from, { ...SIZE, layers: [{ ...from.layers[0], ...change } as CanvasLayer] }, PATH);
    expect(edit(canvas, { gradient: { ...gradient, type: "radial" } })).toContain('data-gradient="radial 50 0');
    expect(edit(canvas, { gradient: undefined })).toBe(made([SQUARE]).html);
    // Written by hand, its bytes outlast a change to anything else.
    const byHand = canvas.html.replace("#000000 0.8 100", "#000000 .80 100");
    expect(edit(parseCanvasFile(byHand) as ParsedCanvas, { x: 21 })).toContain("#000000 .80 100");
  });

  it("reports a shape, a value or a setting it can't draw", () => {
    const refused = (attributes: string) =>
      parseCanvasFile(page(`<li data-type="shape" data-name="S" ${attributes}></li>`))?.problems[0];
    const box = 'data-width="4" data-height="4"';
    expect(refused(box)).toBe('Layer "S" names no shape.');
    expect(refused('data-shape="star" data-width="4"')).toBe('Layer "S" needs data-width and data-height.');
    expect(refused(`data-shape="path" ${box}`)).toBe('Layer "S" needs data-path.');
    expect(refused(`data-shape="ellipse" ${box} data-corner-radius="5"`)).toBe(
      'Layer "S" uses data-corner-radius, which this version of Pragma can\'t draw.',
    );
    expect(refused(`data-shape="ellipse" ${box} data-sides="5"`)).toBe(
      'Layer "S" uses data-sides, which this version of Pragma can\'t draw.',
    );
    for (const [shape, attribute] of [
      ["ellipse", "data-thickness"],
      ["rectangle", "data-direction"],
      ["line", "data-corner-radius"],
      ["line", "data-rotation"],
      ["star", "data-path"],
    ]) {
      expect(refused(`data-shape="${shape}" ${box} ${attribute}="5"`)).toBe(
        `Layer "S" uses ${attribute}, which this version of Pragma can't draw.`,
      );
    }
    for (const [shape, attribute, value] of [
      ["heart", "data-shape", "heart"],
      ["ellipse", "data-color", "red"],
      ["ellipse", "data-gradient", ""],
      ["ellipse", "data-gradient", "conic 50 0 50 100, #000000 0 0, #000000 1 100"],
      ["rectangle", "data-corner-radius", "-1"],
      ["rectangle", "data-corner-radius", "1.5"],
      ["rectangle", "data-corner-radius", "1 2"],
      ["rectangle", "data-corner-radius", "1 2 3 -4"],
      ["rectangle", "data-corner-radius", "1 2 3 4 5"],
      ["polygon", "data-sides", "5 5 5 5"],
      ["star", "data-corner-radius", "1 2 3 4"],
      ["triangle", "data-corner-radius", "-1"],
      ["polygon", "data-sides", "2"],
      ["polygon", "data-sides", "101"],
      ["star", "data-points", "2"],
      ["star", "data-inner-radius", "0"],
      ["star", "data-inner-radius", "101"],
      ["line", "data-direction", "north"],
      ["line", "data-thickness", "0"],
      ["line", "data-thickness", "1001"],
      ["line", "data-thickness", "1.5"],
      ["line", "data-line-style", "wavy"],
      ["line", "data-arrowheads", "triangle"],
      ["line", "data-arrowheads", "none arrow"],
      ["line", "data-arrowheads", "none bar 24"],
      ["line", "data-arrowheads", "none bar 1001"],
      ["line", "data-arrowheads", "none bar 50 50"],
      ["path", "data-path", "M0 0"],
      ["path", "data-path", "M0 0 Q1 1 2 2"],
    ]) {
      const set = attribute === "data-shape" ? "" : ` ${attribute}="${value}"`;
      expect(refused(`data-shape="${shape}" ${box}${set}`)).toBe(
        `Layer "S" sets ${attribute} to "${value}", which this version of Pragma can't draw.`,
      );
    }
  });

  it("patches a changed shape alone, its drawing with it, and keeps the bytes of one nobody edited", () => {
    const canvas = made([{ ...SQUARE, name: "Other" }, SQUARE]);
    const edit = (change: Partial<CanvasShapeLayer>) =>
      writeCanvas(
        canvas,
        { ...SIZE, layers: [canvas.layers[0], { ...canvas.layers[1], ...change } as CanvasLayer] },
        PATH,
      );
    expect(edit({})).toBe(canvas.html);
    const rounded = edit({ cornerRadii: [10, 10, 10, 10] });
    expect(lineDiff(canvas.html, rounded)).toEqual([
      [
        expect.stringContaining('data-color="#c0392b" style='),
        expect.stringMatching(/data-color="#c0392b" data-corner-radius="10" style=.*A10 10 0 0 1/),
      ],
    ]);
    const read = parseCanvasFile(rounded) as ParsedCanvas;
    const star = { ...read.layers[1], shape: "star", cornerRadii: undefined, cornerRadius: 4 } as CanvasLayer;
    expect(writeCanvas(read, { ...SIZE, layers: [read.layers[0], star] }, PATH)).toContain('data-corner-radius="4"');
    const square = { ...read.layers[1], cornerRadii: undefined } as CanvasLayer;
    expect(writeCanvas(read, { ...SIZE, layers: [read.layers[0], square] }, PATH)).toBe(canvas.html);
  });

  it("draws its stroke in its own drawing, never as a filter, and none while it is off", () => {
    const stroke = { width: 4, color: "#ffffff", position: "outside" } as const;
    const html = newCanvasHtml({ ...SIZE, layers: [{ ...SQUARE, stroke }] }, PATH);
    expect(html).toContain('data-stroke="4 #ffffff outside"');
    expect(html).toContain(
      'stroke="#ffffff" stroke-width="8"/><path d="M0 0L100 0L100 80L0 80Z" fill="#c0392b"/></svg>',
    );
    expect(html).not.toContain('data-role="filters"');
    expect(html).not.toContain("filter:");
    const off = newCanvasHtml({ ...SIZE, layers: [{ ...SQUARE, stroke: { ...stroke, hidden: true } }] }, PATH);
    expect(off).not.toContain("stroke-width");
  });

  it("frames a vignette of its own by its box, which a stroke draws past", () => {
    const vignette: LayerAdjustment = {
      filter: "vignette",
      vignette: { color: "#125ec4", amount: 50, size: 75, softness: 50 },
    };
    const filterOf = (layer: CanvasLayer) =>
      newCanvasHtml({ ...SIZE, layers: [layer] }, PATH).match(/<filter id="[^"]*"/)?.[0];
    const framed = filterOf({ ...SQUARE, adjustments: [vignette] });
    expect(framed).toBeDefined();
    expect(framed).not.toBe(filterOf({ ...BEACH, adjustments: [vignette] }));
    expect(framed).not.toBe(filterOf({ ...SQUARE, width: 101, adjustments: [vignette] }));
  });
});

describe("a gradient layer", () => {
  const page = (li: string) =>
    `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10">${li}</ol></body></html>`;
  const stop = (opacity: number, place: number) => ({ color: "#000000", opacity, place });
  const FADE = {
    kind: "gradient",
    name: "Fade",
    opacity: 0.5,
    blend: "multiply",
    gradient: { type: "linear", from: { x: 50, y: 0 }, to: { x: 50, y: 100 }, stops: [stop(0, 0), stop(1, 100)] },
  } as const satisfies CanvasLayer;
  const TEXT = "linear 50 0 50 100, #000000 0 0, #000000 1 100";
  const written = (canvas: ParsedCanvas, layers: readonly CanvasLayer[], size = SIZE) =>
    writeCanvas(canvas, { ...size, layers: [...layers] }, PATH);

  it("writes its line and stops with no box, drawn over the whole canvas, and reads back as written", () => {
    const html = newCanvasHtml({ ...SIZE, layers: [FADE] }, PATH);
    const { width, height } = SIZE;
    expect(flatTags(html)).toContain(
      `<li data-type="gradient" data-name="Fade" data-gradient="${TEXT}" data-opacity="0.5" data-blend="multiply" style="opacity: 0.5; mix-blend-mode: multiply; z-index: 1"><svg width="${width}" height="${height}"`,
    );
    expect(html).toContain(`<path d="M0 0L${width} 0L${width} ${height}L0 ${height}Z" fill="url(#gradient-`);
    expect(parseCanvasFile(html)?.layers).toEqual([{ ...FADE, key: 0 }]);
    const marked = { ...FADE, hidden: true, locked: true, labelColor: "#e5484d" };
    expect(parseCanvasFile(newCanvasHtml({ ...SIZE, layers: [marked] }, PATH))?.layers).toEqual([
      { ...marked, key: 0 },
    ]);
  });

  it("redraws at a new size its attributes don't say, and patches only what changed", () => {
    const canvas = parseCanvasFile(newCanvasHtml({ ...SIZE, layers: [FADE, BEACH] }, PATH)) as ParsedCanvas;
    expect(written(canvas, canvas.layers)).toBe(canvas.html);
    const wide = written(canvas, canvas.layers, { width: 900, height: 30 });
    expect(wide).toContain('<svg width="900" height="30"');
    expect(wide).toContain('x1="450" y1="0" x2="450" y2="30"');
    expect(wide).toContain(`data-gradient="${TEXT}"`);
    const [fade, beach] = canvas.layers;
    const turned = { ...fade, gradient: { ...FADE.gradient, to: { x: 100, y: 0 } } } as CanvasLayer;
    expect(written(canvas, [turned, beach])).toContain('data-gradient="linear 50 0 100 0, ');
    expect(written(canvas, [{ ...fade, name: "Dusk" }, beach])).toBe(
      canvas.html.replace('data-name="Fade"', 'data-name="Dusk"'),
    );
  });

  it("reports a gradient it can't draw, a box, an adjustment or an effect", () => {
    const refused = (attributes: string) =>
      parseCanvasFile(page(`<li data-type="gradient" data-name="G" ${attributes}></li>`))?.problems[0];
    expect(refused(`data-gradient="${TEXT}"`)).toBeUndefined();
    expect(refused("")).toBe('Layer "G" names no gradient.');
    for (const [attribute, value] of [
      ["data-gradient", "conic 50 0 50 100, #000000 0 0, #000000 1 100"],
      ["data-opacity", "2"],
      ["data-blend", "glow"],
    ]) {
      const rest = attribute === "data-gradient" ? "" : ` data-gradient="${TEXT}"`;
      expect(refused(`${attribute}="${value}"${rest}`)).toBe(
        `Layer "G" sets ${attribute} to "${value}", which this version of Pragma can't draw.`,
      );
    }
    for (const attribute of ["data-x", "data-width", "data-rotation", "data-color", "data-stroke", "data-adjust"]) {
      expect(refused(`data-gradient="${TEXT}" ${attribute}="1"`)).toBe(
        `Layer "G" uses ${attribute}, which this version of Pragma can't draw.`,
      );
    }
  });
});

describe("a solid layer", () => {
  const page = (li: string) =>
    `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10">${li}</ol></body></html>`;
  const BLUE = { kind: "solid", name: "Blue", opacity: 1, color: "#3366cc" } as const satisfies CanvasLayer;
  const { width, height } = SIZE;

  it("writes its color with no box, drawn over the whole canvas, and reads back as written", () => {
    const html = newCanvasHtml({ ...SIZE, layers: [BLUE] }, PATH);
    expect(flatTags(html)).toContain(
      `<li data-type="solid" data-name="Blue" data-color="#3366cc" style="z-index: 1"><svg width="${width}" height="${height}"`,
    );
    expect(html).toContain(`<path d="M0 0L${width} 0L${width} ${height}L0 ${height}Z" fill="#3366cc"/>`);
    expect(html).not.toContain("<filter");
    expect(parseCanvasFile(html)?.layers).toEqual([{ ...BLUE, key: 0 }]);
    const mask = { src: "mask.png", x: 0, y: 0, width: 10, height: 10 };
    const marked = { ...BLUE, opacity: 0.5, blend: "multiply", hidden: true, locked: true, mask } as const;
    expect(parseCanvasFile(newCanvasHtml({ ...SIZE, layers: [marked] }, PATH))?.layers).toEqual([
      { ...marked, key: 0 },
    ]);
  });

  it("follows the canvas's size, and patches only what changed", () => {
    const canvas = parseCanvasFile(newCanvasHtml({ ...SIZE, layers: [BEACH, BLUE] }, PATH)) as ParsedCanvas;
    const [beach, blue] = canvas.layers;
    const written = (layer: CanvasLayer, size = SIZE) => writeCanvas(canvas, { ...size, layers: [beach, layer] }, PATH);
    expect(written(blue)).toBe(canvas.html);
    expect(written(blue, { width: 900, height: 30 })).toContain('<svg width="900" height="30"');
    expect(written({ ...blue, color: "#ff9900" } as CanvasLayer)).toBe(canvas.html.replaceAll("#3366cc", "#ff9900"));
  });

  it("is black without a color, and reports one it can't draw, a box, an adjustment or an effect", () => {
    const read = (attributes: string) =>
      parseCanvasFile(page(`<li data-type="solid" data-name="B" ${attributes}></li>`));
    expect(read("")?.layers[0]).toMatchObject({ kind: "solid", color: "#000000" });
    expect(read('data-color=" #AABBCC "')?.layers[0]).toMatchObject({ color: "#aabbcc" });
    for (const color of ["", "none", "blue", "#abc", "#11223344", "#xy1234"]) {
      expect(read(`data-color="${color}"`)?.problems[0]).toBe(
        `Layer "B" sets data-color to "${color}", which this version of Pragma can't draw.`,
      );
    }
    for (const attribute of ["data-x", "data-width", "data-gradient", "data-stroke", "data-adjust"]) {
      expect(read(`${attribute}="1"`)?.problems[0]).toBe(
        `Layer "B" uses ${attribute}, which this version of Pragma can't draw.`,
      );
    }
  });
});

describe("an adjustment layer", () => {
  const page = (li: string) =>
    `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10">${li}</ol></body></html>`;
  const WARM: CanvasAdjustmentLayer = { kind: "adjustment", name: "Warm", filter: "sepia", amount: 50, opacity: 1 };
  const GRAY: CanvasAdjustmentLayer = {
    kind: "adjustment",
    name: "Gray",
    filter: "grayscale",
    amount: 16,
    opacity: 0.5,
  };

  it("writes its filter function in percent, and reads back as written", () => {
    const html = newCanvasHtml({ width: 900, height: 1200, layers: [WARM, GRAY, BEACH] }, PATH);
    expect(flatTags(html)).toContain(
      '<li data-type="sepia" data-name="Warm" data-settings="50%" style="width: 900px; height: 1200px; backdrop-filter: sepia(50%); z-index: 3"></li>',
    );
    expect(flatTags(html)).toContain(
      '<li data-type="grayscale" data-name="Gray" data-settings="16%" data-opacity="0.5" style="width: 900px; height: 1200px; backdrop-filter: grayscale(16%); opacity: 0.5; z-index: 2"></li>',
    );
    expect(parseCanvasFile(html)?.layers).toEqual([
      { ...WARM, key: 0 },
      { ...GRAY, key: 1 },
      { ...BEACH, key: 2 },
    ]);
  });

  it("reads an amount written as a number or a percentage", () => {
    const read = (type: string, settings: string) =>
      parseCanvasFile(page(`<li data-type="${type}" data-settings="${settings}"></li>`));
    expect(read("sepia", ".25")?.layers[0]).toMatchObject({ filter: "sepia", amount: 25, name: "Layer 1" });
    expect(read("invert", " .5 ")?.layers[0]).toMatchObject({ filter: "invert", amount: 50 });
    expect(read("brightness-contrast", "250% .5")?.layers[0]).toMatchObject({
      filter: "brightness-contrast",
      brightness: 250,
      contrast: 50,
    });
  });

  it("reports a filter it can't draw, markup inside it, or what its kind doesn't take", () => {
    const refused = (li: string) => parseCanvasFile(page(li))?.problems[0];
    for (const [type, settings] of [
      ["grayscale", "150%"],
      ["grayscale", "grayscale(50%)"],
      ["sepia", "20% 30%"],
      ["invert", ""],
      ["brightness-contrast", "120%"],
      ["brightness-contrast", "120% 80% 100%"],
      ["brightness-contrast", "brightness(110%) contrast(125%)"],
    ]) {
      expect(refused(`<li data-type="${type}" data-name="A" data-settings="${settings}"></li>`)).toBe(
        `Layer "A" sets data-settings to "${settings}", which this version of Pragma can't draw.`,
      );
    }
    expect(refused('<li data-type="blur" data-name="A" data-settings="2px"></li>')).toBe(
      'Layer "A" is a blur layer, which this version of Pragma can\'t draw.',
    );
    expect(refused('<li data-type="invert" data-name="A"></li>')).toBe('Layer "A" has no data-settings.');
    expect(refused('<li data-type="invert" data-name="A" data-settings="1" data-x="4"></li>')).toBe(
      'Layer "A" uses data-x, which this version of Pragma can\'t draw.',
    );
    expect(refused('<li data-type="invert" data-name="A" data-settings="1"><img src="a.png"></li>')).toBe(
      'Layer "A" holds markup, which this version of Pragma can\'t draw.',
    );
    expect(refused('<li data-type="invert" data-name="A" data-settings="1" data-blend="plus-lighter"></li>')).toBe(
      'Layer "A" sets data-blend to "plus-lighter", which this version of Pragma can\'t draw.',
    );
  });

  it("stops at the canvas, and at an isolated group holding one, but not at a group passing it through", () => {
    const inside = (isolation: CanvasGroup["isolation"]): CanvasGroup => ({
      kind: "group",
      name: "Inside",
      opacity: 1,
      isolation,
      layers: [WARM, BOTTLE],
    });
    expect(made([BEACH]).html).toContain('style="width: 900px; height: 1200px">');
    expect(made([WARM, BEACH]).html).toContain('style="width: 900px; height: 1200px; filter: opacity(1)">');
    const through = made([inside("pass-through"), BEACH]).html;
    expect(through).toContain('style="width: 900px; height: 1200px; filter: opacity(1)">');
    expect(through).toContain('<li data-type="group" data-name="Inside" data-isolation="pass-through">');
    const isolated = made([inside("isolate"), BEACH]).html;
    expect(isolated).toContain('style="width: 900px; height: 1200px">');
    expect(isolated).toContain('<li data-type="group" data-name="Inside" style="filter: opacity(1); z-index: 2">');
  });

  it("writes brightness and contrast as one pair, drawn by its backdrop filter, or byte tables in a blend mode", () => {
    const pair: CanvasAdjustmentLayer = {
      kind: "adjustment",
      name: "Lift",
      filter: "brightness-contrast",
      brightness: 110,
      contrast: 80.5,
      opacity: 1,
    };
    const canvas = made([pair, BEACH]);
    expect(flatTags(canvas.html)).toContain(
      'data-settings="110% 80.5%" style="width: 900px; height: 1200px; backdrop-filter: brightness(110%) contrast(80.5%); z-index: 2"></li>',
    );
    expect(canvas.layers[0]).toEqual({ ...pair, key: 0 });
    const blended = writeCanvas(
      canvas,
      { width: 900, height: 1200, layers: [{ ...canvas.layers[0], blend: "luminosity" } as CanvasLayer, BEACH] },
      PATH,
    );
    expect(blended).toContain("backdrop-filter: url('#adjustment-brightness-contrast-110-80_5-luminosity')");
    const tables =
      /<feComponentTransfer in="SourceGraphic">(.*?)<\/feComponentTransfer><feBlend in2="SourceGraphic" mode="luminosity"\/>/.exec(
        blended,
      )?.[1];
    // White lifted past white stays there for contrast to read.
    expect(tables?.match(/tableValues="([^"]*)"/g)).toHaveLength(3);
    expect(
      tables
        ?.match(/tableValues="([^"]*)"/)?.[1]
        .split(" ")
        .slice(-1),
    ).toEqual(["0.902"]);
    expect(tables).toContain('<feFuncA type="linear" slope="0" intercept="1"/>');
  });

  const TONE: CanvasAdjustmentLayer = {
    kind: "adjustment",
    name: "Tone",
    filter: "hue-saturation",
    hue: 20,
    saturation: 30,
    lightness: -10,
    opacity: 1,
  };

  it("writes hue, saturation and lightness as one value, drawn through an SVG filter, and reads back as written", () => {
    const canvas = made([TONE, BEACH]);
    expect(flatTags(canvas.html)).toContain(
      `data-settings="20 30 -10" style="width: 900px; height: 1200px; backdrop-filter: url('#adjustment-hue-saturation-20-30-m10-normal'); z-index: 2"></li>`,
    );
    // Turned and scaled as one matrix, held to [0, 1], then darkened.
    expect(canvas.html).toContain(
      '<filter id="adjustment-hue-saturation-20-30-m10-normal" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB"><feColorMatrix in="SourceGraphic" type="matrix" values="1.08 -0.476 0.397 0 0 0.016 1.125 -0.142 0 0 -0.397 0.16 1.238 0 0 0 0 0 0 1"/><feColorMatrix type="matrix" values="0.9 0 0 0 0 0 0.9 0 0 0 0 0 0.9 0 0 0 0 0 1 0"/><feBlend in2="SourceGraphic" mode="normal"/><feComposite in2="SourceGraphic" operator="in"/></filter>',
    );
    expect(canvas.layers[0]).toEqual({ ...TONE, key: 0 });
    const level = { ...canvas.layers[0], lightness: 0 } as CanvasLayer;
    const flat = writeCanvas(canvas, { width: 900, height: 1200, layers: [level, canvas.layers[1]] }, PATH);
    expect(flat).toContain('<filter id="adjustment-hue-saturation-20-30-0-normal"');
    expect(flat.match(/<feColorMatrix/g)).toHaveLength(1);
    expect(flat).not.toContain("m10");
  });

  it("reads hue, saturation and lightness as whole numbers within their ends, and reports others", () => {
    const read = (value: string) =>
      parseCanvasFile(page(`<li data-type="hue-saturation" data-name="A" data-settings="${value}"></li>`));
    expect(read(" -180 100 100 ")?.layers[0]).toMatchObject({ hue: -180, saturation: 100, lightness: 100 });
    expect(read("-0 0 0")?.layers[0]).toMatchObject({ hue: 0, saturation: 0, lightness: 0 });
    for (const value of ["181 0 0", "0 -101 0", "0 0 101", "1.5 0 0", "+5 0 0", "0 0", "0 0 0 0", ""]) {
      expect(read(value)?.problems[0]).toBe(
        `Layer "A" sets data-settings to "${value}", which this version of Pragma can't draw.`,
      );
    }
  });

  it("round trips Color grading on a layer and across layers, skipping a neutral grade only in normal mode", () => {
    const look = { filter: "color-grading" as const, grading: GRADING_PRESETS[1].grading };
    const layer: CanvasAdjustmentLayer = { kind: "adjustment", name: "Grade", opacity: 1, ...look };
    const image = { ...BEACH, adjustments: [look] };
    const { html, layers } = made([layer, image]);
    expect(html).toContain('data-settings="shadows(202 32 100 -4)');
    expect(html).toContain('data-adjust="color-grading(shadows(202 32 100 -4)');
    expect(html).toContain('id="adjustment-color-grading-shadows-');
    expect(html).toContain('id="color-grading-shadows-');
    expect(layers).toEqual([
      { ...layer, key: 0 },
      { ...image, key: 1 },
    ]);
    const neutral = { ...layer, grading: DEFAULT_GRADING };
    expect(made([neutral, BEACH]).html).toContain('data-settings="neutral"');
    expect(made([neutral, BEACH]).html).not.toContain("backdrop-filter");
    expect(made([{ ...neutral, blend: "multiply" }, BEACH]).html).toContain(
      "backdrop-filter: url('#adjustment-color-grading-neutral-multiply')",
    );
  });

  it("refuses malformed grades and preserves an untouched grade's written order and spacing", () => {
    const grade = (settings: string) =>
      `<li data-type="color-grading" data-name="Grade" data-settings="${settings}"></li>`;
    expect(parseCanvasFile(page(grade("ranges(101 0)")))?.problems[0]).toContain(
      'sets data-settings to "ranges(101 0)"',
    );
    const settings = " ranges(50 5)  shadows(125 20 80 0) ";
    const read = parseCanvasFile(page(`${grade(settings)}<li data-name="L" data-src="a.png"></li>`));
    if (!read) throw new Error("not a canvas");
    const [layer, image] = read.layers;
    expect(
      writeCanvas(read, { width: read.width, height: read.height, layers: [layer, { ...image, opacity: 0.5 }] }, PATH),
    ).toContain(`data-settings="${settings}"`);
  });

  const MIXED: CanvasAdjustmentLayer = {
    kind: "adjustment",
    name: "Mix",
    filter: "channel-mixer",
    mixer: { r: [80, 20, 0, -10], b: [0, 30, 70, 0] },
    opacity: 1,
  };

  it("writes a channel mixer's mixes drawn as one matrix, and reads them back as written", () => {
    const canvas = made([MIXED, BEACH]);
    expect(flatTags(canvas.html)).toContain(
      `<li data-type="channel-mixer" data-name="Mix" data-settings="r(80 20 0 -10) b(0 30 70 0)" style="width: 900px; height: 1200px; backdrop-filter: url('#adjustment-channel-mixer-r-80-20-0-m10-b-0-30-70-0-normal'); z-index: 2"></li>`,
    );
    expect(canvas.html).toContain(
      '<filter id="adjustment-channel-mixer-r-80-20-0-m10-b-0-30-70-0-normal" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB"><feColorMatrix in="SourceGraphic" type="matrix" values="0.8 0.2 0 0 -0.1 0 1 0 0 0 0 0.3 0.7 0 0 0 0 0 0 1"/><feBlend in2="SourceGraphic" mode="normal"/><feComposite in2="SourceGraphic" operator="in"/></filter>',
    );
    expect(canvas.layers[0]).toEqual({ ...MIXED, key: 0 });
  });

  it("draws a channel mixer that changes nothing only in a blend mode", () => {
    const still = { ...MIXED, mixer: {} } as CanvasAdjustmentLayer;
    const { html } = made([still, BEACH]);
    expect(html).toContain('data-settings="r(100 0 0 0)"');
    expect(html).not.toContain("backdrop-filter");
    expect(made([{ ...still, blend: "multiply" }, BEACH]).html).toContain(
      "backdrop-filter: url('#adjustment-channel-mixer-r-100-0-0-0-multiply')",
    );
  });

  it("refuses a channel mixer's mix past its ends, and leaves one nobody edited as it was written", () => {
    const layer = (settings: string) => `<li data-type="channel-mixer" data-name="A" data-settings="${settings}"></li>`;
    const far = "r(201 0 0 0)";
    expect(parseCanvasFile(page(layer(far)))?.problems[0]).toBe(
      `Layer "A" sets data-settings to "${far}", which this version of Pragma can't draw.`,
    );
    const written = layer(" b(0 0 90 0)  r(100 0 0 0) ");
    const read = parseCanvasFile(page(`${written}<li data-name="L" data-src="a.png"></li>`));
    if (!read) throw new Error("not a canvas");
    const [mixer, image] = read.layers;
    const { width, height } = read;
    const after = writeCanvas(read, { width, height, layers: [mixer, { ...image, opacity: 0.5 }] }, PATH);
    expect(after).toContain('data-settings=" b(0 0 90 0)  r(100 0 0 0) "');
  });

  it("draws a blend mode through an SVG filter after the list, written and taken away as the modes change", () => {
    const canvas = made([WARM, BEACH]);
    const blended = { ...canvas.layers[0], blend: "luminosity" } as CanvasLayer;
    const after = writeCanvas(canvas, { width: 900, height: 1200, layers: [blended, canvas.layers[1]] }, PATH);
    expect(after).toContain(
      'data-blend="luminosity" style="width: 900px; height: 1200px; backdrop-filter: url(\'#adjustment-sepia-50-luminosity\'); z-index: 2"></li>',
    );
    expect(after).toContain(
      '  </ol>\n  <svg data-role="filters" width="0" height="0" aria-hidden="true" style="position: absolute">\n    <filter id="adjustment-sepia-50-luminosity" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB"><feColorMatrix in="SourceGraphic" type="matrix" values="0.697 0.385 0.095 0 0 0.175 0.843 0.084 0 0 0.136 0.267 0.566 0 0 0 0 0 0 1"/><feBlend in2="SourceGraphic" mode="luminosity"/><feComposite in2="SourceGraphic" operator="in"/></filter>\n  </svg>\n',
    );
    const read = parseCanvasFile(after);
    if (!read) throw new Error("not a canvas");
    const stronger = { ...read.layers[0], amount: 80 } as CanvasLayer;
    const changed = writeCanvas(read, { width: 900, height: 1200, layers: [stronger, read.layers[1]] }, PATH);
    expect(changed).toContain('<filter id="adjustment-sepia-80-luminosity"');
    expect(changed).not.toContain("sepia-50");
    const normal = { ...read.layers[0], blend: undefined } as CanvasLayer;
    expect(writeCanvas(read, { width: 900, height: 1200, layers: [normal, read.layers[1]] }, PATH)).toBe(canvas.html);
  });

  const PAN: CanvasAdjustmentLayer = {
    kind: "adjustment",
    name: "Pan",
    filter: "lut",
    lut: "panchromatic",
    opacity: 1,
  };
  const FILM: CanvasAdjustmentLayer = {
    kind: "adjustment",
    name: "Film",
    filter: "lut",
    lut: "../looks/film.cube",
    opacity: 0.5,
  };

  it("writes a LUT by its look's name or its file's path, or none, and reads back as written", () => {
    const none: CanvasAdjustmentLayer = { ...FILM, name: "None", lut: "", opacity: 1 };
    const html = newCanvasHtml({ width: 900, height: 1200, layers: [PAN, FILM, none, BEACH] }, PATH);
    expect(flatTags(html)).toContain(
      `<li data-type="lut" data-name="Pan" data-look="panchromatic" style="width: 900px; height: 1200px; backdrop-filter: url('#adjustment-lut-panchromatic-normal'); z-index: 4"></li>`,
    );
    expect(flatTags(html)).toContain(
      '<li data-type="lut" data-name="Film" data-src="../looks/film.cube" data-opacity="0.5" style="width: 900px; height: 1200px; opacity: 0.5; z-index: 3"></li>',
    );
    expect(flatTags(html)).toContain(
      '<li data-type="lut" data-name="None" style="width: 900px; height: 1200px; z-index: 2"></li>',
    );
    expect(flatTags(html)).toContain(
      '<filter id="adjustment-lut-panchromatic-normal" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB"><feColorMatrix in="SourceGraphic" type="matrix" values="0.21 0.72 0.07 0 0 0.21 0.72 0.07 0 0 0.21 0.72 0.07 0 0 0 0 0 0 1"/><feBlend in2="SourceGraphic" mode="normal"/><feComposite in2="SourceGraphic" operator="in"/></filter>',
    );
    expect(html.match(/<filter /g)).toHaveLength(1);
    expect(parseCanvasFile(html)?.layers).toEqual([
      { ...PAN, key: 0 },
      { ...FILM, key: 1 },
      { ...none, key: 2 },
      { ...BEACH, key: 3 },
    ]);
  });

  it("reads a LUT's name trimmed, and reports one it can't draw or a file beside a look", () => {
    const read = (li: string) => parseCanvasFile(page(li));
    expect(read('<li data-type="lut" data-look=" orthochromatic "></li>')?.layers[0]).toMatchObject({
      filter: "lut",
      lut: "orthochromatic",
    });
    for (const [attribute, value] of [
      ["data-look", "sepia"],
      ["data-look", "constructor"],
      ["data-look", "film.cube"],
      ["data-look", ""],
      ["data-src", "look.png"],
      ["data-src", "panchromatic"],
    ]) {
      expect(read(`<li data-type="lut" data-name="A" ${attribute}="${value}"></li>`)?.problems[0]).toBe(
        `Layer "A" sets ${attribute} to "${value}", which this version of Pragma can't draw.`,
      );
    }
    expect(
      read('<li data-type="lut" data-name="A" data-src="film.cube" data-look="panchromatic"></li>')?.problems[0],
    ).toBe('Layer "A" sets both data-src and data-look.');
    expect(read('<li data-type="lut" data-src="looks/film.cube"></li>')?.layers[0]).toMatchObject({
      lut: "looks/film.cube",
      name: "film",
    });
  });

  it("changes its type and swaps its values when a filter becomes a LUT, the look's filter written beside", () => {
    const canvas = made([WARM, BEACH]);
    const looked = { ...canvas.layers[0], filter: "lut", lut: "orthochromatic" } as CanvasLayer;
    const html = writeCanvas(canvas, { width: 900, height: 1200, layers: [looked, canvas.layers[1]] }, PATH);
    expect(html).toContain(
      `<li data-type="lut" data-name="Warm" data-look="orthochromatic" style="width: 900px; height: 1200px; backdrop-filter: url('#adjustment-lut-orthochromatic-normal'); z-index: 2"></li>`,
    );
    expect(html).toContain('<filter id="adjustment-lut-orthochromatic-normal"');
    const read = parseCanvasFile(html);
    if (!read) throw new Error("not a canvas");
    const film = { ...read.layers[0], lut: "film.cube" } as CanvasLayer;
    const filmed = writeCanvas(read, { width: 900, height: 1200, layers: [film, read.layers[1]] }, PATH);
    expect(filmed).toContain('data-src="film.cube" style="width: 900px; height: 1200px; z-index: 2"></li>');
    expect(filmed).not.toContain("data-look");
    expect(filmed).not.toContain("<svg");
  });

  it("keeps the digest of a linked image or LUT file as written, and takes it away with the link", () => {
    const [was, now] = ["a".repeat(64), "b".repeat(64)];
    const film = { ...FILM, srcDigest: was };
    const beach = { ...BEACH, srcDigest: was };
    const canvas = made([film, beach]);
    expect(flatTags(canvas.html)).toContain(`data-src="../looks/film.cube" data-src-digest="${was}"`);
    expect(flatTags(canvas.html)).toContain(`data-src="generated/beach-04.png" data-src-digest="${was}"`);
    expect(canvas.layers).toEqual([
      { ...film, key: 0 },
      { ...beach, key: 1 },
    ]);
    expect(writeCanvas(canvas, canvas, PATH)).toBe(canvas.html);
    const [lut, image] = canvas.layers as [CanvasAdjustmentLayer, CanvasImageLayer];
    const saved = (layers: CanvasLayer[]) => writeCanvas(canvas, { ...canvas, layers }, PATH);
    const accepted = saved([
      { ...lut, srcDigest: now },
      { ...image, srcDigest: now },
    ] as CanvasLayer[]);
    expect(accepted).toBe(canvas.html.replaceAll(was, now));
    expect(saved([{ ...lut, lut: "panchromatic" } as CanvasLayer, { ...image, srcDigest: undefined }])).not.toContain(
      "data-src-digest",
    );
    expect(parseCanvasFile(page('<li data-type="object" data-src-digest="a"></li>'))?.problems[0]).toContain(
      "data-src-digest",
    );
    const moved = mapLayerPaths(canvas.layers, (path) => `moved/${path}`);
    expect(moved).toMatchObject([{ srcDigest: was }, { srcDigest: was }]);
  });

  it("holds and moves its LUT file's path, never its look's name", () => {
    const canvas = made([PAN, FILM, BEACH]);
    expect(canvasPaths(canvas)).toEqual(["../looks/film.cube", "generated/beach-04.png"]);
    const moved = mapLayerPaths(canvas.layers, (path) => `moved/${path}`);
    expect(moved.map((layer) => (layer.kind === "adjustment" && layer.filter === "lut" ? layer.lut : ""))).toEqual([
      "panchromatic",
      "moved/../looks/film.cube",
      "",
    ]);
  });

  const CURVES: CanvasAdjustmentLayer = {
    kind: "adjustment",
    name: "Curves",
    filter: "curves",
    opacity: 1,
    curves: {
      rgb: [
        [0, 0],
        [64, 48],
        [255, 255],
      ],
      r: [
        [0, 255],
        [255, 0],
      ],
      b: [
        [0, 0],
        [255, 64],
      ],
    },
  };
  const POINTS = "rgb(0 0, 64 48, 255 255) r(0 255, 255 0) b(0 0, 255 64)";

  it("keeps the control points and draws the resulting three sRGB tables in the file", () => {
    const canvas = made([CURVES, BEACH]);
    expect(canvas.layers[0]).toEqual({ ...CURVES, key: 0 });
    expect(canvas.html).toContain(`data-settings="${POINTS}"`);
    expect(canvas.html).toContain('color-interpolation-filters="sRGB"><feComponentTransfer in="SourceGraphic">');
    const tables = [...canvas.html.matchAll(/<feFunc([RGB]) type="table" tableValues="([^"]+)"/g)];
    expect(tables.map((match) => match[1])).toEqual(["R", "G", "B"]);
    const [red, green, blue] = tables.map((match) => match[2].split(" ").map((n) => Math.floor(Number(n) * 255)));
    for (const table of [red, green, blue]) expect(table).toHaveLength(256);
    expect([red[0], red[191], red[255]]).toEqual([255, 48, 0]);
    expect([green[0], green[64], green[255]]).toEqual([0, 48, 255]);
    expect([blue[0], blue[255]]).toEqual([0, 48]);
    expect(writeCanvas(canvas, canvas, PATH)).toBe(canvas.html);
  });

  it("draws no backdrop for neutral curves in Normal mode, including a point on the diagonal", () => {
    const neutral = made([{ ...CURVES, curves: {} }, BEACH]);
    expect(neutral.html).toContain('data-settings="rgb(0 0, 255 255)"');
    expect(neutral.html).not.toContain("backdrop-filter");
    expect(neutral.html).not.toContain("<svg");
    const anchored: CanvasAdjustmentLayer = {
      ...CURVES,
      curves: {
        r: [
          [0, 0],
          [16, 16],
          [255, 255],
        ],
      },
    };
    const anchoredHtml = made([anchored, BEACH]).html;
    expect(anchoredHtml).toContain('data-settings="r(0 0, 16 16, 255 255)"');
    expect(anchoredHtml).not.toContain("backdrop-filter");
    expect(made([{ ...anchored, blend: "multiply" }, BEACH]).html).toContain(
      '<feBlend in2="SourceGraphic" mode="multiply"/>',
    );
  });

  it("shares a filter only when the curves and blend mode agree", () => {
    const { html } = made([
      CURVES,
      { ...CURVES, opacity: 0.4 },
      { ...CURVES, blend: "screen" },
      { ...CURVES, curves: { r: CURVES.curves.r } },
    ]);
    const ids = [...html.matchAll(/backdrop-filter: url\('#([^']+)'\)/g)].map((match) => match[1]);
    expect(ids).toHaveLength(4);
    expect(ids[0]).toBe(ids[1]);
    expect(new Set(ids).size).toBe(3);
    expect([...html.matchAll(/<filter id="([^"]+)"/g)].map((match) => match[1])).toEqual([...new Set(ids)]);
  });

  it("leaves an unchanged curve as written and patches the points and derived filter together", () => {
    const original = made([CURVES, BEACH]).html.replace(POINTS, ` ${POINTS} `);
    const canvas = parseCanvasFile(original) as ParsedCanvas;
    expect(writeCanvas(canvas, { ...canvas, width: 500 }, PATH)).toContain(`data-settings=" ${POINTS} "`);
    const edited = { ...CURVES, key: 0, curves: { r: CURVES.curves.r } };
    const html = writeCanvas(canvas, { ...canvas, layers: [edited, canvas.layers[1]] }, PATH);
    expect(html).toContain('data-settings="r(0 255, 255 0)"');
    expect(html).toBe(made([edited, BEACH]).html);
    expect(parseCanvasFile(html)?.layers[0]).toEqual(edited);
    const lut = writeCanvas(canvas, { ...canvas, layers: [{ ...FILM, key: 0 }, canvas.layers[1]] }, PATH);
    expect(lut).not.toContain("data-settings");
    expect(lut).not.toContain("<svg");
    expect(parseCanvasFile(lut)?.layers[0]).toEqual({ ...FILM, key: 0 });
  });

  it("reports malformed curves", () => {
    for (const value of ["", "rgb(0 0, 0 100)", "r(0 0, 255 256)", "x(0 0, 255 255)"]) {
      const canvas = parseCanvasFile(page(`<li data-type="curves" data-name="A" data-settings="${value}"></li>`));
      expect(canvas?.problems[0]).toContain('Layer "A" sets data-settings');
      expect(canvas?.undrawn).toEqual(["A"]);
    }
  });

  it("takes a solid color as a layer's own look alone, and reports one over the canvas", () => {
    const look = { filter: "solid-color", color: "#3366cc" } as const;
    const image = { ...BEACH, adjustments: [look, { ...look, color: "#ffffff", hidden: true }] };
    const canvas = made([image]);
    expect(canvas.layers).toEqual([{ ...image, key: 0 }]);
    expect(canvas.html).toContain('data-adjust="solid-color(#3366cc); solid-color(#ffffff) hidden"');
    expect(canvas.html).toContain("filter: url('#solid-color-3366cc')");
    expect(canvas.html.match(/<filter id=/g)).toHaveLength(1);
    const over = parseCanvasFile(page('<li data-type="solid-color" data-name="A" data-settings="#3366cc"></li>'));
    expect(over?.problems[0]).toBe('Layer "A" is a solid-color layer, which this version of Pragma can\'t draw.');
  });

  it("stores Film as an adjustment layer and in the order of a layer's own adjustments", () => {
    const film = { ...DEFAULT_FILM, format: 16, size: 1.173469, grainOff: true, bloomOff: true } as const;
    const value =
      "unbacked 16 softness(22) grain(42 1.173469 38 22 47 off) halation(68 18 65 #ff4821) bloom(23 40 73 off)";
    const look = { filter: "film", film } as const;
    const over: CanvasAdjustmentLayer = { kind: "adjustment", name: "Film", opacity: 0.37, blend: "screen", ...look };
    const adjustments: LayerAdjustment[] = [
      { filter: "invert", amount: 30 },
      look,
      { filter: "grayscale", amount: 75 },
      { ...look, hidden: true },
    ];
    const image: CanvasImageLayer = { ...BOTTLE, adjustments, blur: { radius: 2, edges: "soft" } };
    const canvas = made([over, image]);
    expect(canvas.readOnly).toBeUndefined();
    expect(canvas.layers).toEqual([
      { ...over, key: 0 },
      { ...image, key: 1 },
    ]);
    expect(canvas.html.match(/data-type="film"/g)).toHaveLength(1);
    expect(canvas.html).toContain(`data-settings="${value}"`);
    expect(canvas.html).toContain(`data-adjust="invert(30%); film(${value}); grayscale(75%); film(${value}) hidden"`);
    expect(canvas.html).toMatch(/backdrop-filter: url\('#adjustment-film-[^']+-screen'\)/);
    expect(canvas.html).toMatch(/filter: invert\(30%\) url\('#film-[^']+'\) grayscale\(75%\) blur\(2px\)/);
    const changed = { ...over, key: 0, film: { ...film, seed: 82 } };
    const edited = writeCanvas(canvas, { ...canvas, layers: [changed, canvas.layers[1]] }, PATH);
    expect(parseCanvasFile(edited)?.layers).toEqual([changed, canvas.layers[1]]);
  });

  it("skips a hidden Film look and a Film with every component off, even on a blended adjustment", () => {
    const film = { ...DEFAULT_FILM, softnessOff: true, grain: 0, halationOff: true, bloom: 0 };
    const none = { filter: "film", film } as const;
    const look = { filter: "film", film: DEFAULT_FILM } as const;
    const over: CanvasAdjustmentLayer = { kind: "adjustment", name: "Off", opacity: 1, blend: "multiply", ...none };
    const group: CanvasGroup = {
      kind: "group",
      name: "Pair",
      isolation: "pass-through",
      layers: [BEACH],
      opacity: 1,
      adjustments: [none, { ...look, hidden: true }],
    };
    const canvas = made([over, group]);
    expect(canvas.html).not.toContain("<filter id=");
    expect(canvas.html).not.toContain("backdrop-filter:");
    expect(isIsolated(group)).toBe(false);
    expect(isIsolated({ ...group, adjustments: [look] })).toBe(true);
  });

  it("reads a masked child's highlights for each Film pass on its group, before the group's own mask", () => {
    const look = { filter: "film", film: DEFAULT_FILM } as const;
    const mask = { src: "mask.png", x: 0, y: 0, ...SIZE };
    const child = { ...BEACH, mask };
    const padding = (adjustments: LayerAdjustment[]) => {
      const group: CanvasGroup = {
        kind: "group",
        name: "Pair",
        isolation: "isolate",
        opacity: 1,
        mask,
        layers: [child],
        adjustments,
      };
      const masks = layerMasks([group], SIZE, () => ({ key: mask.src }));
      expect(masks.get(group)?.padding).toBe(SIZE.height);
      return (masks.get(child)?.padding ?? 0) - SIZE.height;
    };
    const once = padding([look]);
    expect(once).toBeGreaterThan(0);
    expect(padding([look, { ...look, hidden: true }, look])).toBe(2 * once);
  });

  it("preserves untouched Film values and refuses malformed settings and Film as an effect", () => {
    const value = filmValue(DEFAULT_FILM);
    const read = (settings: string) =>
      parseCanvasFile(page(`<li data-type="film" data-name="L" data-settings="${settings}"></li>`));
    const written = value.replace("1.1", "1.100").replace("#ff4821", "#FF4821");
    const parsed = read(written);
    if (!parsed) throw new Error("missing canvas");
    expect(parsed.layers[0]).toMatchObject({ filter: "film", film: DEFAULT_FILM });
    const renamed = writeCanvas(parsed, { ...SIZE, layers: [{ ...parsed.layers[0], name: "Other" }] }, PATH);
    expect(renamed).toContain(`data-settings="${written}"`);
    expect(renamed).not.toContain("data-blend");
    expect(renamed).not.toContain("data-opacity");
    const image = (attrs: string) => parseCanvasFile(page(`<li data-src="a.png" ${attrs}></li>`));
    expect(image(`data-settings="${value}"`)?.problems[0]).toContain("uses data-settings");
    for (const bad of [
      "",
      value.replace("unbacked", "constructor"),
      value.replace(" 35 ", " 32 "),
      value.replace("22)", "101)"),
      value.replace("1.1", "0.29"),
      value.replace("1.1", "3.01"),
      value.replace("47)", "100000)"),
      value.replace("18 65", "81 65"),
      value.replace("#ff4821", "orange"),
      value.replace("40 73", "181 73"),
      `${value} 0.6 screen`,
      `${value} hidden`,
    ]) {
      expect(read(bad)?.problems[0], bad).toContain("sets data-settings");
      expect(image(`data-adjust="film(${bad})"`)?.problems[0], bad).toContain("sets data-adjust");
    }
  });

  const OVAL = { filter: "vignette", vignette: { color: "#125ec4", amount: 50, size: 75, softness: 50 } } as const;

  it("draws a vignette in the whole canvas for its own layer and a group, and in a picture's own box", () => {
    const over: CanvasAdjustmentLayer = { kind: "adjustment", name: "Edges", opacity: 1, ...OVAL };
    const image = { ...BEACH, adjustments: [OVAL, { ...OVAL, hidden: true }] };
    const group: CanvasLayer = { kind: "group", name: "G", isolation: "isolate", opacity: 1, layers: [image] };
    const canvas = made([over, { ...group, adjustments: [OVAL] }]);
    expect(canvas.layers[0]).toEqual({ ...over, key: 0 });
    expect(canvas.layers[1]).toMatchObject({ adjustments: [OVAL], layers: [{ adjustments: image.adjustments }] });
    expect(canvas.html).toContain('data-settings="#125ec4 50 75 50"');
    expect(canvas.html).toContain('data-adjust="vignette(#125ec4 50 75 50); vignette(#125ec4 50 75 50) hidden"');
    expect(canvas.html).toContain("backdrop-filter: url('#adjustment-vignette-125ec4-50-75-50-normal')");
    expect(canvas.html).toContain("filter: url('#vignette-125ec4-50-75-50')");
    expect(canvas.html).toContain("filter: url('#vignette-125ec4-50-75-50-0_0_900_1200')");
    expect(canvas.html.match(/<filter id=/g)).toHaveLength(3);
    expect(canvas.html).toContain('x="-900" y="-1200" width="2700" height="3600"');
    // Its bytes stay as they are in a save of another layer.
    const [first, second] = canvas.layers;
    const renamed = writeCanvas(canvas, { ...canvas, layers: [{ ...first, name: "Corners" }, second] }, PATH);
    expect(renamed.slice(renamed.indexOf("<li", renamed.indexOf("<li") + 1))).toBe(
      canvas.html.slice(canvas.html.indexOf("<li", canvas.html.indexOf("<li") + 1)),
    );
  });

  it("shares a vignette's filter only when the colors agree too", () => {
    const warm = { ...OVAL, vignette: { ...OVAL.vignette, color: "#eb9208" } };
    const adjustments = [OVAL, warm, OVAL];
    const { html, layers } = made([{ ...BEACH, adjustments }]);
    expect(layers[0]).toMatchObject({ adjustments });
    expect(html).toContain(
      "filter: url('#vignette-125ec4-50-75-50') url('#vignette-eb9208-50-75-50') url('#vignette-125ec4-50-75-50')",
    );
    expect(html.match(/<filter id=/g)).toHaveLength(2);
  });

  it("names a vignette's filter by its roundness, below 0 and above", () => {
    const round = (roundness: number) => ({ ...OVAL, vignette: { ...OVAL.vignette, roundness } });
    const over: CanvasAdjustmentLayer = { kind: "adjustment", name: "Edges", opacity: 1, ...round(-40) };
    const canvas = made([over, { ...BEACH, adjustments: [round(40), round(-40)] }]);
    expect(canvas.layers).toMatchObject([round(-40), { adjustments: [round(40), round(-40)] }]);
    expect(canvas.html).toContain('data-settings="#125ec4 50 75 50 -40"');
    expect(canvas.html).toContain('data-adjust="vignette(#125ec4 50 75 50 40); vignette(#125ec4 50 75 50 -40)"');
    expect(canvas.html).toContain("backdrop-filter: url('#adjustment-vignette-125ec4-50-75-50-m40-normal')");
    expect(canvas.html).toContain("filter: url('#vignette-125ec4-50-75-50-40') url('#vignette-125ec4-50-75-50-m40')");
  });

  it("frames a group's vignette again when the canvas takes another size", () => {
    const group: CanvasLayer = { kind: "group", name: "G", isolation: "isolate", opacity: 1, layers: [BEACH] };
    const canvas = made([{ ...group, adjustments: [OVAL] }]);
    const wider = writeCanvas(canvas, { ...canvas, width: 1000 }, PATH);
    expect(wider).toContain("filter: url('#vignette-125ec4-50-75-50-0_0_1000_1200')");
    expect(wider).toContain('<filter id="vignette-125ec4-50-75-50-0_0_1000_1200"');
    expect(wider).not.toContain("0_0_900_1200");
  });

  it("draws no filter for a vignette of 0, unless its blend mode still changes what lies beneath", () => {
    const none = { filter: "vignette", vignette: { ...OVAL.vignette, amount: 0 } } as const;
    const layer: CanvasAdjustmentLayer = { kind: "adjustment", name: "None", opacity: 1, ...none };
    const canvas = made([layer, { ...BEACH, adjustments: [none] }]);
    expect(canvas.html).toContain('data-settings="#125ec4 0 75 50"');
    expect(canvas.layers).toMatchObject([none, { adjustments: [none] }]);
    expect(canvas.html).not.toContain("<filter id=");
    expect(canvas.html).not.toContain("url('#");
    expect(made([{ ...layer, blend: "multiply" }]).html).toContain(
      '<filter id="adjustment-vignette-125ec4-0-75-50-multiply"',
    );
  });

  it("refuses a vignette out of range", () => {
    for (const value of [
      "",
      "-50 75 50",
      "50 75 50",
      "0 75 50 40",
      "#000 50 75 50",
      "#000000 -50 75 50",
      "#000000 101 75 50",
      "#000000 0 101 50",
      "#000000 0 75 0",
      "#000000 1.5 75 50",
      "#000000 0 75 50 101",
    ]) {
      const canvas = parseCanvasFile(page(`<li data-type="vignette" data-name="A" data-settings="${value}"></li>`));
      expect(canvas?.problems[0]).toContain('Layer "A" sets data-settings');
    }
  });

  const LEVELS: CanvasAdjustmentLayer = {
    kind: "adjustment",
    name: "Levels",
    filter: "levels",
    opacity: 1,
    levels: {
      rgb: { black: 20, gamma: 2, white: 220, outBlack: 10, outWhite: 210 },
      r: { black: 0, gamma: 0.5, white: 140, outBlack: 0, outWhite: 70 },
    },
  };

  it("saves levels and their sRGB tables together and preserves untouched settings as written", () => {
    const canvas = made([LEVELS, BEACH]);
    expect(canvas.layers[0]).toEqual({ ...LEVELS, key: 0 });
    const written = "rgb(20 2 220 10 210) r(0 0.5 140 0 70)";
    expect(canvas.html).toContain(`data-settings="${written}"`);
    expect(canvas.html).toContain('<feFuncA type="linear" slope="0" intercept="1"/></feComponentTransfer><feBlend');
    expect(canvas.html).toContain(
      "backdrop-filter: url('#adjustment-levels-rgb-20-2-220-10-210-r-0-0_5-140-0-70-normal')",
    );
    const tables = [...canvas.html.matchAll(/<feFunc[RGB] type="table" tableValues="([^"]+)"/g)].map((match) =>
      match[1].split(" ").map((n) => Math.floor(Number(n) * 255)),
    );
    expect(tables.map((table) => [table[70], table[255]])).toEqual([
      [10, 110],
      [110, 210],
      [110, 210],
    ]);
    const padded = parseCanvasFile(canvas.html.replace(written, ` ${written} `)) as ParsedCanvas;
    expect(writeCanvas(padded, { ...padded, width: 500 }, PATH)).toContain(`data-settings=" ${written} "`);
    const neutral = { ...LEVELS, key: 0, levels: {} };
    const reset = writeCanvas(padded, { ...padded, layers: [neutral, padded.layers[1]] }, PATH);
    expect(reset).toContain('data-settings="rgb(0 1 255 0 255)"');
    expect(reset).not.toContain("backdrop-filter");
    expect(reset).not.toContain("<svg");
    expect(made([{ ...neutral, blend: "multiply" }, BEACH]).html).toContain(
      '<feBlend in2="SourceGraphic" mode="multiply"/>',
    );
  });

  it("reports malformed levels", () => {
    for (const value of ["", "rgb(0 1 0 0 255)", "r(0 -1 255 0 255)"]) {
      const canvas = parseCanvasFile(page(`<li data-type="levels" data-name="A" data-settings="${value}"></li>`));
      expect(canvas?.problems[0]).toContain('Layer "A" sets data-settings');
      expect(canvas?.undrawn).toEqual(["A"]);
    }
  });

  // A gamma of 5 undone by one of 0.2: exact, it changes nothing, and in the
  // file's bytes it does.
  const undone = (gamma: number) => ({ black: 0, gamma, white: 255, outBlack: 0, outWhite: 255 });
  const invert = [
    [0, 255],
    [255, 0],
  ] as const;
  it.each<[string, AdjustmentLook, boolean]>([
    ["no curve", { filter: "curves", curves: {} }, false],
    ["curves that cancel out", { filter: "curves", curves: { rgb: invert, r: invert, g: invert, b: invert } }, false],
    ["no level", { filter: "levels", levels: { rgb: undone(1) } }, false],
    [
      "levels that nearly cancel out",
      { filter: "levels", levels: { r: undone(5), g: undone(5), b: undone(5), rgb: undone(0.2) } },
      true,
    ],
  ])("draws %s in the flattened image where the file does", (_, look, drawn) => {
    const layer: CanvasAdjustmentLayer = { kind: "adjustment", name: "Look", opacity: 1, ...look } as never;
    expect(made([layer, BEACH]).html.includes("backdrop-filter")).toBe(drawn);
    expect(made([{ ...BEACH, adjustments: [look] }]).html.includes("<filter")).toBe(drawn);
    expect(adjustmentChange(look) !== undefined).toBe(drawn);
  });

  // The flattened image takes these with their decimals. The file has to keep
  // its bytes, or opening a canvas and saving it would change it.
  it("writes curves, levels, and brightness with contrast into its filters as whole numbers", () => {
    const bright = { kind: "adjustment", name: "Bright", opacity: 1, filter: "brightness-contrast" } as const;
    const { html } = made([CURVES, LEVELS, { ...bright, brightness: 130, contrast: 72.5 }, BEACH]);
    const filters = html.slice(html.indexOf("<svg"), html.indexOf("</svg>"));
    expect(createHash("sha256").update(filters).digest("hex").slice(0, 16)).toBe("15e89b2b0072ec43");
  });

  it("patches only data-settings and style for a new amount, and its style alone for a new size", () => {
    const canvas = made([WARM, BEACH]);
    const edit = (layer: CanvasLayer, size = { width: 900, height: 1200 }) =>
      writeCanvas(canvas, { ...size, layers: [layer, canvas.layers[1]] }, PATH);
    expect(lineDiff(canvas.html, edit({ ...canvas.layers[0], amount: 80 } as CanvasLayer))).toEqual([
      [
        expect.stringContaining('data-settings="50%"'),
        '    <li data-type="sepia" data-name="Warm" data-settings="80%" style="width: 900px; height: 1200px; backdrop-filter: sepia(80%); z-index: 2"></li>',
      ],
    ]);
    const resized = edit(canvas.layers[0], { width: 300, height: 200 });
    expect(resized).toContain(
      'data-settings="50%" style="width: 300px; height: 200px; backdrop-filter: sepia(50%); z-index: 2"',
    );
  });
});

describe("a layer's style", () => {
  it("leaves out full opacity", () => {
    expect(layerStyle({ x: -4, y: 0, opacity: 1 }, 3)).toBe("left: -4px; top: 0px; z-index: 3");
  });

  it("blends after its opacity", () => {
    expect(layerStyle({ x: 0, y: 0, opacity: 0.5, blend: "color-dodge" }, 1)).toBe(
      "left: 0px; top: 0px; opacity: 0.5; mix-blend-mode: color-dodge; z-index: 1",
    );
  });

  it("hides a hidden layer after its opacity", () => {
    expect(layerStyle({ x: 0, y: 2, opacity: 0.5, hidden: true }, 1)).toBe(
      "left: 0px; top: 2px; opacity: 0.5; visibility: hidden; z-index: 1",
    );
  });
});

describe("a layer's effects", () => {
  const page = (li: string) =>
    `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10">${li}</ol></body></html>`;
  const STROKE = { width: 4, color: "#ffffff", position: "outside" } as const;
  const SHADOW = { angle: 90, distance: 8, blur: 12, color: "#102030", opacity: 0.5 };
  const TEXT: CanvasTextLayer = {
    kind: "text",
    name: "Title",
    text: "Sale",
    x: 0,
    y: 0,
    size: 48,
    lineHeight: 1.2,
    color: "#000000",
    align: "left",
    opacity: 1,
  };

  it("reads a stroke and a shadow on an image, a text layer and a group, each switched off by a last word", () => {
    const read = (attributes: string, kind = "") =>
      parseCanvasFile(page(`<li${kind} data-name="L"${kind ? "" : ' data-src="a.png"'} ${attributes}>Sale</li>`))
        ?.layers[0];
    expect(read('data-stroke=" 4  #FFFFFF outside "')).toMatchObject({ stroke: STROKE });
    expect(read('data-shadow="300 8 0 #102030 .5 hidden"')).toMatchObject({
      shadow: { angle: 300, distance: 8, blur: 0, color: "#102030", opacity: 0.5, hidden: true },
    });
    expect(read('data-stroke="1 #000000 inside hidden"', ' data-type="text"')).toMatchObject({
      kind: "text",
      stroke: { width: 1, color: "#000000", position: "inside", hidden: true },
    });
    const grouped = parseCanvasFile(
      page('<li data-type="group" data-name="G" data-stroke="250 #000000 center"><ol></ol></li>'),
    );
    expect(grouped?.layers[0]).toMatchObject({ kind: "group", stroke: { width: 250, position: "center" } });
    expect(read("")).not.toHaveProperty("stroke");
  });

  it("casts a shadow away from its light, each offset a whole pixel, halves away from zero", () => {
    const at = (angle: number, distance: number) => shadowOffset({ angle, distance });
    expect([at(90, 8), at(0, 8), at(180, 8), at(270, 8)]).toEqual([
      { x: 0, y: 8 },
      { x: -8, y: 0 },
      { x: 8, y: 0 },
      { x: 0, y: -8 },
    ]);
    expect([at(45, 10), at(60, 1), at(120, 5), at(30, 3), at(0, 0)]).toEqual([
      { x: -7, y: 7 },
      { x: -1, y: 1 },
      { x: 3, y: 4 },
      { x: -3, y: 2 },
      { x: 0, y: 0 },
    ]);
  });

  it("reports an effect it can't draw, or one on an adjustment", () => {
    const refused = (attribute: string, value: string) =>
      parseCanvasFile(page(`<li data-name="L" data-src="a.png" ${attribute}="${value}"></li>`))?.problems[0];
    for (const value of [
      "0 #000000 outside",
      "251 #000000 outside",
      "4 #000 outside",
      "4 #000000 around",
      "4 #000000",
    ]) {
      expect(refused("data-stroke", value)).toBe(
        `Layer "L" sets data-stroke to "${value}", which this version of Pragma can't draw.`,
      );
    }
    for (const value of [
      "360 8 2 #000000 0.5",
      "-90 8 2 #000000 0.5",
      "90 251 2 #000000 0.5",
      "90 -8 2 #000000 0.5",
      "90 8 251 #000000 0.5",
      "90 8 1.5 #000000 0.5",
      "90 8 2 #000000 1.5",
      "90 8 2 #000000 0.5 off",
    ]) {
      expect(refused("data-shadow", value)).toBe(
        `Layer "L" sets data-shadow to "${value}", which this version of Pragma can't draw.`,
      );
    }
    expect(
      parseCanvasFile(
        page('<li data-type="invert" data-name="A" data-settings="1" data-stroke="4 #000000 outside"></li>'),
      )?.problems[0],
    ).toBe('Layer "A" uses data-stroke, which this version of Pragma can\'t draw.');
  });

  it("writes an image's effects as data-* and a filter, its stroke's in the filters block, reading back as written", () => {
    const html = newCanvasHtml(
      { width: 900, height: 1200, layers: [{ ...BOTTLE, stroke: STROKE, shadow: SHADOW }] },
      PATH,
    );
    expect(flatTags(html)).toContain(
      'data-opacity="0.6" data-stroke="4 #ffffff outside" data-shadow="90 8 12 #102030 0.5" style="left: 270px; top: 300px; filter: url(\'#stroke-outside-4-ffffff\') drop-shadow(0px 8px 12px rgb(16 32 48 / 0.5)); opacity: 0.6; z-index: 1">',
    );
    expect(flatTags(html)).toContain(
      '<filter id="stroke-outside-4-ffffff" filterUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000" color-interpolation-filters="sRGB"><feMorphology in="SourceAlpha" operator="dilate" radius="4" result="band"/><feColorMatrix in="band" type="matrix" values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 1 0" result="stroke"/><feMerge><feMergeNode in="stroke"/><feMergeNode in="SourceGraphic"/></feMerge></filter>',
    );
    expect(parseCanvasFile(html)?.layers).toEqual([{ ...BOTTLE, stroke: STROKE, shadow: SHADOW, key: 0 }]);
  });

  it("writes an inner and an outer glow as data-* and a filter each, drawn around the stroke in order", () => {
    const INNER = { size: 6, spread: 0, color: "#ffe680", opacity: 0.75 };
    const OUTER = { size: 10, spread: 25, color: "#00ff00", opacity: 1 };
    const inside = { width: 4, color: "#ffffff", position: "inside" } as const;
    const { html } = made([{ ...BOTTLE, innerGlow: INNER, stroke: inside, outerGlow: OUTER, shadow: SHADOW }]);
    expect(html).toContain(
      `data-stroke="4 #ffffff inside" data-inner-glow="6 0 #ffe680 0.75" data-outer-glow="10 25 #00ff00 1" data-shadow="90 8 12 #102030 0.5" style="left: 270px; top: 300px; filter: url('#inner-glow-6-0-ffe680-0_75') url('#stroke-inside-4-ffffff') url('#outer-glow-10-25-00ff00-1') drop-shadow(0px 8px 12px rgb(16 32 48 / 0.5));`,
    );
    expect(html).toContain(
      '<filter id="inner-glow-6-0-ffe680-0_75" filterUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000" color-interpolation-filters="sRGB"><feComponentTransfer in="SourceAlpha" result="clear"><feFuncA type="table" tableValues="1 0"/></feComponentTransfer><feGaussianBlur in="clear" stdDeviation="6" result="soft"/><feComposite in="soft" in2="SourceAlpha" operator="in" result="edge"/><feColorMatrix in="edge" type="matrix" values="0 0 0 0 1 0 0 0 0 0.902 0 0 0 0 0.502 0 0 0 0.75 0" result="glow"/><feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="glow"/></feMerge></filter>',
    );
    expect(html).toContain(
      '<feMorphology in="SourceAlpha" operator="dilate" radius="3" result="grown"/><feGaussianBlur in="grown" stdDeviation="7" result="soft"/><feColorMatrix in="soft" type="matrix" values="0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 1 0" result="glow"/><feMerge><feMergeNode in="glow"/><feMergeNode in="SourceGraphic"/></feMerge>',
    );
    expect(parseCanvasFile(html)?.layers).toEqual([
      {
        ...BOTTLE,
        innerGlow: INNER,
        stroke: inside,
        outerGlow: OUTER,
        shadow: SHADOW,
        key: 0,
      },
    ]);
    expect(glowParts({ size: 5, spread: 50 })).toEqual({ grow: 3, blur: 2 });
    const off = made([{ ...BEACH, outerGlow: { ...OUTER, hidden: true } }]).html;
    expect(off).toContain('data-outer-glow="10 25 #00ff00 1 hidden"');
    expect(off).not.toContain("<filter");
    for (const value of [
      "0 0 #ffffff 1",
      "251 0 #ffffff 1",
      "8 101 #ffffff 1",
      "8 0 #ffffff 2",
      "8 0 #fff 1",
      "8 #ffffff 1",
    ]) {
      expect(
        parseCanvasFile(page(`<li data-name="L" data-src="a.png" data-inner-glow="${value}"></li>`))?.problems[0],
      ).toBe(`Layer "L" sets data-inner-glow to "${value}", which this version of Pragma can't draw.`);
    }
  });

  it("writes a soft blur as a function and one keeping its edges as a filter, before the other effects", () => {
    const soft = made([{ ...BOTTLE, blur: { radius: 12, edges: "soft" }, stroke: STROKE, shadow: SHADOW }]).html;
    expect(soft).toContain(
      `data-blur="12 soft" data-stroke="4 #ffffff outside" data-shadow="90 8 12 #102030 0.5" style="left: 270px; top: 300px; filter: blur(12px) url('#stroke-outside-4-ffffff') drop-shadow(`,
    );
    const keep = made([{ ...BOTTLE, blur: { radius: 12, edges: "keep" } }]).html;
    expect(keep).toContain(`data-blur="12 keep" style="left: 270px; top: 300px; filter: url('#blur-keep-12');`);
    expect(keep).toContain(
      '<filter id="blur-keep-12" filterUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceGraphic" stdDeviation="12" result="soft"/><feComponentTransfer in="soft" result="full"><feFuncA type="linear" slope="255"/></feComponentTransfer><feComposite in="full" in2="SourceGraphic" operator="atop"/></filter>',
    );
    expect(parseCanvasFile(keep)?.layers).toEqual([{ ...BOTTLE, blur: { radius: 12, edges: "keep" }, key: 0 }]);
    const off = made([{ ...BEACH, blur: { radius: 12, edges: "keep", hidden: true } }]).html;
    expect(off).toContain('data-blur="12 keep hidden"');
    expect(off).not.toContain("<filter");
    for (const value of [
      "0 soft",
      "251 soft",
      "1.5 soft",
      "12",
      "12 hard",
      "12 soft off",
      "12 soft 0.5",
      "12 soft 0.5 hidden",
      "12 soft 1.5 screen",
      "12 soft 0.5 glow",
      "12 soft screen 0.5",
      "12 soft 0.5 screen off",
    ]) {
      expect(parseCanvasFile(page(`<li data-name="L" data-src="a.png" data-blur="${value}"></li>`))?.problems[0]).toBe(
        `Layer "L" sets data-blur to "${value}", which this version of Pragma can't draw.`,
      );
    }
  });

  it("writes a blur's opacity and mode while either is off its default, and draws it with its layer by a filter", () => {
    const steps = (blur: LayerBlur) => {
      const { html } = made([{ ...BOTTLE, blur }]);
      expect(parseCanvasFile(html)?.layers).toEqual([{ ...BOTTLE, blur, key: 0 }]);
      const [, id, inner] = html.match(/<filter id="([^"]*)"[^>]*>([\s\S]*?)<\/filter>/) ?? [];
      expect(html).toContain(`filter: url('#${id}');`);
      return [html.match(/data-blur="([^"]*)"/)?.[1], id, inner];
    };
    const soft = '<feGaussianBlur in="SourceGraphic" stdDeviation="12" result="soft"/>';
    const raise = (from: string, slope: string, result: string) =>
      `<feComponentTransfer in="${from}" result="${result}"><feFuncA type="linear" slope="${slope}"/></feComponentTransfer>`;
    expect(steps({ radius: 12, edges: "soft", opacity: 0.6 })).toEqual([
      "12 soft 0.6 normal",
      "blur-soft-12-0_6-normal",
      `${soft}<feComposite in="soft" in2="SourceGraphic" operator="arithmetic" k2="0.6" k3="0.4"/>`,
    ]);
    expect(steps({ radius: 12, edges: "soft", blend: "screen" })).toEqual([
      "12 soft 1 screen",
      "blur-soft-12-1-screen",
      `${soft}<feBlend in="soft" in2="SourceGraphic" mode="screen" result="mixed"/>`,
    ]);
    expect(steps({ radius: 12, edges: "keep", opacity: 0.6 })).toEqual([
      "12 keep 0.6 normal",
      "blur-keep-12-0_6-normal",
      `${soft}${raise("soft", "255", "full")}${raise("full", "0.6", "faded")}<feComposite in="faded" in2="SourceGraphic" operator="atop"/>`,
    ]);
    expect(steps({ radius: 12, edges: "keep", opacity: 0.6, blend: "plus-lighter" })).toEqual([
      "12 keep 0.6 plus-lighter",
      "blur-keep-12-0_6-plus-lighter",
      `${soft}${raise("soft", "255", "full")}${raise("full", "0.6", "faded")}${raise("SourceGraphic", "255", "whole")}<feComposite in="faded" in2="whole" operator="arithmetic" k2="1" k3="1" result="mixed"/><feComposite in="mixed" in2="SourceGraphic" operator="in"/>`,
    ]);
  });

  it("reads a blur's default opacity and mode as none, keeping them as written, and switches off a mixed one", () => {
    const written = page('<li data-name="L" data-src="a.png" data-blur="12 soft 1 normal"></li>');
    const [layer] = parseCanvasFile(written)?.layers ?? [];
    expect(layer).toMatchObject({ blur: { radius: 12, edges: "soft" } });
    expect(Object.keys((layer as CanvasImageLayer).blur ?? {})).toEqual(["radius", "edges"]);
    const parsed = parseCanvasFile(written);
    if (!parsed) throw new Error("no canvas");
    const renamed = writeCanvas(parsed, { width: 4, height: 4, layers: [{ ...layer, name: "M" }] }, PATH);
    expect(renamed).toContain('data-blur="12 soft 1 normal"');
    const off = { radius: 12, edges: "keep", opacity: 0.5, blend: "screen", hidden: true } as const;
    const { html } = made([{ ...BEACH, blur: off }]);
    expect(html).toContain('data-blur="12 keep 0.5 screen hidden"');
    expect(html).not.toContain("<filter");
    expect(parseCanvasFile(html)?.layers).toEqual([{ ...BEACH, blur: off, key: 0 }]);
  });

  it("isolates a pass-through group that is blurred, and blurs a text layer's own stroke with it", () => {
    const blur = { radius: 3, edges: "soft" } as const;
    const group = { opacity: 1, isolation: "pass-through" } as const;
    expect(isIsolated(group)).toBe(false);
    expect(isIsolated({ ...group, blur })).toBe(true);
    const stroke = { width: 3, color: "#ff0000", position: "center" } as const;
    expect(textStyle({ ...TEXT, blur, stroke }, 1, "sans-serif")).toContain(
      "-webkit-text-stroke: 3px #ff0000; filter: blur(3px); z-index: 1",
    );
  });

  it("grows, shrinks or both the coverage by a stroke's width, over the layer but outside", () => {
    const filters = (position: "center" | "inside", width: number) =>
      made([{ ...BEACH, stroke: { width, color: "#000000", position } }]).html.match(/<filter [\s\S]*?<\/filter>/)?.[0];
    expect(filters("inside", 3)).toContain(
      '<feMorphology in="SourceAlpha" operator="erode" radius="3" result="shrunk"/><feComposite in="SourceAlpha" in2="shrunk" operator="out" result="band"/>',
    );
    expect(filters("inside", 3)).toContain('<feMergeNode in="SourceGraphic"/><feMergeNode in="stroke"/>');
    expect(filters("center", 5)).toContain(
      '<feMorphology in="SourceAlpha" operator="dilate" radius="3" result="grown"/><feMorphology in="SourceAlpha" operator="erode" radius="2" result="shrunk"/><feComposite in="grown" in2="shrunk" operator="out" result="band"/>',
    );
    expect(filters("center", 1)).toContain(
      '<feMorphology in="SourceAlpha" operator="dilate" radius="1" result="grown"/><feComposite in="grown" in2="SourceAlpha" operator="out" result="band"/>',
    );
  });

  it("strokes text outside or centered as its own stroke, and inside through a filter", () => {
    const style = (position: "outside" | "center" | "inside") =>
      textStyle({ ...TEXT, stroke: { width: 3, color: "#ff0000", position } }, 1, "sans-serif");
    expect(style("outside")).toContain(
      "text-align: left; -webkit-text-stroke: 6px #ff0000; paint-order: stroke fill; z-index: 1",
    );
    expect(style("center")).toContain("text-align: left; -webkit-text-stroke: 3px #ff0000; z-index: 1");
    expect(style("inside")).toContain("text-align: left; filter: url('#stroke-inside-3-ff0000'); z-index: 1");
    expect(made([{ ...TEXT, stroke: { width: 3, color: "#ff0000", position: "outside" } }]).html).not.toContain(
      'data-role="filters"',
    );
  });

  it("strokes thickened text through a filter wherever the stroke lies, the text's own line thickening it", () => {
    for (const position of ["outside", "center", "inside"] as const) {
      const stroke = { width: 3, color: "#ff0000", position };
      const html = made([{ ...TEXT, thicken: 2, stroke }]).html;
      expect(html).toContain(
        `-webkit-text-stroke: 0.04em ${TEXT.color}; text-align: left; filter: url('#stroke-${position}-3-ff0000');`,
      );
      expect(html).toContain(`<filter id="stroke-${position}-3-ff0000"`);
      expect(html).not.toContain("paint-order");
    }
  });

  it("draws nothing for an effect switched off, and keeps it", () => {
    const off = { ...BEACH, stroke: { ...STROKE, hidden: true }, shadow: { ...SHADOW, hidden: true } };
    const html = newCanvasHtml({ width: 900, height: 1200, layers: [off] }, PATH);
    expect(flatTags(html)).toContain(
      'data-stroke="4 #ffffff outside hidden" data-shadow="90 8 12 #102030 0.5 hidden" style="left: 0px; top: 0px; z-index: 1"',
    );
    expect(html).not.toContain('data-role="filters"');
    expect(parseCanvasFile(html)?.layers[0]).toEqual({ ...off, key: 0 });
  });

  it("patches an effect added, changed and removed, the rest of the element as written", () => {
    const canvas = made([BEACH]);
    const size = { width: 900, height: 1200 };
    const stroked = writeCanvas(
      canvas,
      { ...size, layers: [{ ...canvas.layers[0], stroke: STROKE } as CanvasLayer] },
      PATH,
    );
    expect(lineDiff(canvas.html, stroked.replace(/\n {2}<svg[\s\S]*<\/svg>/, ""))).toEqual([
      [
        '    <li data-name="Background" data-src="generated/beach-04.png" style="left: 0px; top: 0px; z-index: 1"><img src="generated/beach-04.png" alt=""></li>',
        '    <li data-name="Background" data-src="generated/beach-04.png" data-stroke="4 #ffffff outside" style="left: 0px; top: 0px; filter: url(\'#stroke-outside-4-ffffff\'); z-index: 1"><img src="generated/beach-04.png" alt=""></li>',
      ],
    ]);
    const read = parseCanvasFile(stroked);
    if (!read) throw new Error("not a canvas");
    const wider = { ...read.layers[0], stroke: { ...STROKE, width: 6 } } as CanvasLayer;
    const changed = writeCanvas(read, { ...size, layers: [wider] }, PATH);
    expect(changed).toContain('data-stroke="6 #ffffff outside"');
    expect(changed).toContain('<filter id="stroke-outside-6-ffffff"');
    expect(changed).not.toContain("stroke-outside-4");
    const removed = { ...read.layers[0], stroke: undefined } as CanvasLayer;
    expect(writeCanvas(read, { ...size, layers: [removed] }, PATH)).toBe(canvas.html);
  });

  it("isolates a group it draws on, whose filter bounds an adjustment's backdrop in place of opacity(1)", () => {
    const shaded = group([SHADE], { isolation: "pass-through", shadow: SHADOW });
    expect(groupStyle(shaded, 2, SIZE)).toBe("filter: drop-shadow(0px 8px 12px rgb(16 32 48 / 0.5)); z-index: 2");
    expect(groupStyle({ ...shaded, shadow: { ...SHADOW, hidden: true } }, undefined, SIZE)).toBe("");
    const adjusted = group([{ kind: "adjustment", name: "A", filter: "invert", amount: 100, opacity: 1 }, SHADE], {
      stroke: STROKE,
    });
    expect(groupStyle(adjusted, 2, SIZE)).toBe("filter: url('#stroke-outside-4-ffffff'); z-index: 2");
    expect(stackPositions([shaded, BEACH]).get(shaded)).toBe(2);
  });
});

describe("a layer's own adjustments", () => {
  const page = (li: string) =>
    `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10">${li}</ol></body></html>`;
  const CURVE = {
    rgb: [
      [0, 0],
      [64, 48],
      [255, 255],
    ] as [number, number][],
  };
  const LOOKS: LayerAdjustment[] = [
    { filter: "brightness-contrast", brightness: 120, contrast: 90 },
    { filter: "curves", curves: CURVE },
    { filter: "lut", lut: "looks/teal (v2);b 100%28.cube", hidden: true },
    { filter: "lut", lut: "panchromatic" },
  ];
  const SHADOW = { angle: 90, distance: 8, blur: 12, color: "#102030", opacity: 0.5 };

  it("writes each look in order, a LUT path's %, (, ) and ; escaped, drawn before the effects and read back as written", () => {
    const { html, layers } = made([{ ...BEACH, adjustments: LOOKS, shadow: SHADOW }]);
    expect(html).toContain(
      'data-adjust="brightness(120%) contrast(90%); curves(rgb(0 0, 64 48, 255 255)); lut(looks/teal %28v2%29%3Bb 100%2528.cube) hidden; lut(panchromatic)" data-shadow="90 8 12 #102030 0.5"',
    );
    expect(html).toContain(
      "filter: brightness(120%) contrast(90%) url('#curves-rgb-0-0-64-48-255-255') url('#look-panchromatic') drop-shadow(0px 8px 12px rgb(16 32 48 / 0.5));",
    );
    expect(html).toContain(
      '<filter id="look-panchromatic" filterUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000" color-interpolation-filters="sRGB"><feColorMatrix in="SourceGraphic" type="matrix" values="0.21 0.72 0.07 0 0 0.21 0.72 0.07 0 0 0.21 0.72 0.07 0 0 0 0 0 1 0"/></filter>',
    );
    expect(html).toContain('<filter id="curves-rgb-0-0-64-48-255-255" filterUnits="userSpaceOnUse"');
    expect(html).not.toContain("<feBlend");
    expect(layers[0]).toEqual({ ...BEACH, adjustments: LOOKS, shadow: SHADOW, key: 0 });
    expect(canvasPaths(made([{ ...BEACH, adjustments: LOOKS }]))).toEqual([
      "generated/beach-04.png",
      "looks/teal (v2);b 100%28.cube",
    ]);
  });

  it("reads one on an image, a text layer and a group, a LUT naming none, and spaces around each", () => {
    const read = (attributes: string, kind = "") =>
      parseCanvasFile(page(`<li${kind} data-name="L"${kind ? "" : ' data-src="a.png"'} ${attributes}>Sale</li>`))
        ?.layers[0];
    expect(read('data-adjust=" sepia(50%)  hidden ;lut( ) "')).toMatchObject({
      adjustments: [
        { filter: "sepia", amount: 50, hidden: true },
        { filter: "lut", lut: "" },
      ],
    });
    expect(read('data-adjust="invert(1)"', ' data-type="text"')).toMatchObject({
      kind: "text",
      adjustments: [{ filter: "invert", amount: 100 }],
    });
    const grouped = parseCanvasFile(
      page('<li data-type="group" data-name="G" data-adjust="grayscale(1)"><ol></ol></li>'),
    );
    expect(grouped?.layers[0]).toMatchObject({ kind: "group", adjustments: [{ filter: "grayscale", amount: 100 }] });
    expect(read("")).not.toHaveProperty("adjustments");
  });

  it("writes hue and saturation of a layer's own through an SVG filter that keeps each pixel's alpha", () => {
    const adjustments: LayerAdjustment[] = [{ filter: "hue-saturation", hue: 0, saturation: -100, lightness: 25 }];
    const { html, layers } = made([{ ...BEACH, adjustments }]);
    expect(html).toContain(
      `data-adjust="hue-saturation(0 -100 25)" style="left: 0px; top: 0px; filter: url('#hue-saturation-0-m100-25'); z-index: 1"`,
    );
    expect(html).toContain(
      '<filter id="hue-saturation-0-m100-25" filterUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000" color-interpolation-filters="sRGB"><feColorMatrix in="SourceGraphic" type="matrix" values="0.213 0.715 0.072 0 0 0.213 0.715 0.072 0 0 0.213 0.715 0.072 0 0 0 0 0 1 0"/><feColorMatrix type="matrix" values="0.75 0 0 0 0.25 0 0.75 0 0 0.25 0 0 0.75 0 0.25 0 0 0 1 0"/></filter>',
    );
    expect(layers[0]).toEqual({ ...BEACH, adjustments, key: 0 });
  });

  it("writes a channel mixer of a layer's own through an SVG filter that keeps each pixel's alpha", () => {
    const adjustments: LayerAdjustment[] = [
      { filter: "channel-mixer", mixer: { r: [0, 0, 100, 0], gray: [40, 40, 20, 5] } },
    ];
    const { html, layers } = made([{ ...BEACH, adjustments }]);
    const id = "channel-mixer-r-0-0-100-0-gray-40-40-20-5";
    expect(html).toContain(
      `data-adjust="channel-mixer(r(0 0 100 0) gray(40 40 20 5))" style="left: 0px; top: 0px; filter: url('#${id}'); z-index: 1"`,
    );
    expect(html).toContain(
      `<filter id="${id}" filterUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000" color-interpolation-filters="sRGB"><feColorMatrix in="SourceGraphic" type="matrix" values="0.4 0.4 0.2 0 0.05 0.4 0.4 0.2 0 0.05 0.4 0.4 0.2 0 0.05 0 0 0 1 0"/></filter>`,
    );
    expect(layers[0]).toEqual({ ...BEACH, adjustments, key: 0 });
  });

  it("keeps a layer's own levels in order and shares only identical unblended filters", () => {
    const levels = { b: { black: 10, gamma: 1.25, white: 245, outBlack: 10, outWhite: 240 } };
    const look = { filter: "levels" as const, levels };
    const adjustments = [look, { ...look, hidden: true }, look];
    const { html, layers } = made([{ ...BEACH, adjustments }]);
    expect(layers[0]).toEqual({ ...BEACH, key: 0, adjustments });
    const written = "levels(b(10 1.25 245 10 240))";
    expect(html).toContain(`data-adjust="${written}; ${written} hidden; ${written}"`);
    const id = "levels-b-10-1_25-245-10-240";
    expect(html).toContain(`filter: url('#${id}') url('#${id}')`);
    expect(html.match(/<filter id=/g)).toHaveLength(1);
    expect(html).not.toContain("<feFuncA");
    expect(html).not.toContain("<feBlend");
  });

  it("reports a look it can't draw, an empty one, or any on an adjustment layer", () => {
    for (const value of [
      "",
      "blur(2px)",
      "curves(x(0 0, 255 255))",
      "levels(rgb(0 0 255 0 255))",
      "solid-color(#abc)",
      "lut(teal.png)",
      "invert(1) off",
      "invert(1);",
      "saturate(120%)",
      "hue-saturation(0 0)",
      "hue-saturation(200 0 0)",
      "channel-mixer(r(100 0 0))",
      "color-grading(global(0 10 100))",
      "vignette(-50 75 50)",
      "vignette(50 75 50) hidden",
      "vignette(#000000 50 75)",
      "vignette(#000000 -50 75 50)",
      "vignette(#000000 0 75 0)",
      "vignette(#000000 0 75 50 -101)",
    ]) {
      expect(
        parseCanvasFile(page(`<li data-name="L" data-src="a.png" data-adjust="${value}"></li>`))?.problems[0],
      ).toBe(`Layer "L" sets data-adjust to "${value}", which this version of Pragma can't draw.`);
    }
    expect(
      parseCanvasFile(page('<li data-type="invert" data-name="A" data-settings="1" data-adjust="invert(1)"></li>'))
        ?.problems[0],
    ).toBe('Layer "A" uses data-adjust, which this version of Pragma can\'t draw.');
  });

  it("draws nothing in the page for a LUT file, an empty LUT, neutral curves, levels or mixer, or one switched off", () => {
    const drawn = (look: LayerAdjustment) => made([{ ...BEACH, adjustments: [look] }]).html;
    for (const look of [
      { filter: "lut", lut: "looks/teal.cube" },
      { filter: "lut", lut: "" },
      { filter: "curves", curves: {} },
      { filter: "levels", levels: {} },
      { filter: "channel-mixer", mixer: {} },
      { filter: "color-grading", grading: DEFAULT_GRADING },
      { filter: "sepia", amount: 50, hidden: true },
    ] as LayerAdjustment[]) {
      expect(drawn(look)).toContain('style="left: 0px; top: 0px; z-index: 1"');
      expect(drawn(look)).not.toContain("<svg");
    }
  });

  it("changes text before its stroke, drawn with the glyphs or through a filter", () => {
    const TEXT: CanvasTextLayer = {
      kind: "text",
      name: "Title",
      text: "Sale",
      x: 0,
      y: 0,
      size: 48,
      lineHeight: 1.2,
      color: "#000000",
      align: "left",
      opacity: 1,
      adjustments: [{ filter: "sepia", amount: 50 }],
    };
    const style = (position: "outside" | "inside") =>
      textStyle({ ...TEXT, stroke: { width: 3, color: "#ff0000", position } }, 1, "sans-serif");
    expect(style("outside")).toContain(
      "-webkit-text-stroke: 6px #ff0000; paint-order: stroke fill; filter: sepia(50%);",
    );
    expect(style("inside")).toContain("filter: sepia(50%) url('#stroke-inside-3-ff0000');");
  });

  it("isolates a group with one shown, even one the page can't draw", () => {
    const tinted = group([SHADE], { isolation: "pass-through", adjustments: [{ filter: "grayscale", amount: 100 }] });
    expect(groupStyle(tinted, 2, SIZE)).toBe("filter: grayscale(100%); z-index: 2");
    const graded = { ...tinted, adjustments: [{ filter: "lut", lut: "looks/teal.cube" }] as LayerAdjustment[] };
    expect(isIsolated(graded)).toBe(true);
    expect(isIsolated({ ...tinted, adjustments: [{ filter: "grayscale", amount: 100, hidden: true }] })).toBe(false);
  });

  it("patches data-adjust added, changed and removed, the rest of the element as written, and moves its LUT file", () => {
    const canvas = made([BEACH]);
    const size = { width: 900, height: 1200 };
    const adjusted = writeCanvas(
      canvas,
      { ...size, layers: [{ ...canvas.layers[0], adjustments: [{ filter: "invert", amount: 100 }] } as CanvasLayer] },
      PATH,
    );
    expect(lineDiff(canvas.html, adjusted)).toEqual([
      [
        expect.stringContaining('data-src="generated/beach-04.png" style'),
        '    <li data-name="Background" data-src="generated/beach-04.png" data-adjust="invert(100%)" style="left: 0px; top: 0px; filter: invert(100%); z-index: 1"><img src="generated/beach-04.png" alt=""></li>',
      ],
    ]);
    const read = parseCanvasFile(adjusted) as ParsedCanvas;
    const graded = { ...read.layers[0], adjustments: [{ filter: "lut", lut: "looks/teal.cube" }] } as CanvasLayer;
    const changed = writeCanvas(read, { ...size, layers: [graded] }, PATH);
    expect(changed).toContain('data-adjust="lut(looks/teal.cube)" style="left: 0px; top: 0px; z-index: 1"');
    const [moved] = mapLayerPaths([graded], (path) => `moved/${path}`);
    expect(moved).toMatchObject({
      src: "moved/generated/beach-04.png",
      adjustments: [{ lut: "moved/looks/teal.cube" }],
    });
    const removed = { ...read.layers[0], adjustments: undefined } as CanvasLayer;
    expect(writeCanvas(read, { ...size, layers: [removed] }, PATH)).toBe(canvas.html);
  });
});

describe("a canvas laid out a line to an attribute", () => {
  const laidOut = (layers: CanvasLayer[]) => {
    const html = newCanvasHtml({ name: "Poster", width: 900, height: 1200, layers }, PATH);
    return { html, canvas: parseCanvasFile(html) as ParsedCanvas };
  };
  // `out` holds `after` where `html` held `before`, and is otherwise `html`.
  const swapped = (html: string, out: string, before: string, after: string) => {
    expect(html).toContain(before);
    expect(out).toContain(after);
    expect(out.replace(after, before)).toBe(html);
  };

  it("patches a layer line by line: a value where it stands, one added on a line before style, one removed with its line", () => {
    const shadow = { angle: 90, distance: 8, blur: 12, color: "#102030", opacity: 0.5 };
    const { html, canvas } = laidOut([{ ...BOTTLE, shadow }, BEACH]);
    const [bottle, beach] = canvas.layers;
    const stroked = {
      ...bottle,
      x: 300,
      opacity: 1,
      shadow: undefined,
      stroke: { width: 3, color: "#000000", position: "outside" as const },
    };
    const out = writeCanvas(canvas, { ...canvas, layers: [stroked, beach] }, PATH);
    expect(out).toContain('<filter id="stroke-outside-3-000000"');
    swapped(
      html.replace(/\n {2}<svg[\s\S]*<\/svg>/, ""),
      out.replace(/\n {2}<svg[\s\S]*<\/svg>/, ""),
      [
        '      data-x="270"',
        '      data-y="300"',
        '      data-opacity="0.6"',
        '      data-shadow="90 8 12 #102030 0.5"',
        '      style="',
        "        left: 270px;",
        "        top: 300px;",
        "        filter: drop-shadow(0px 8px 12px rgb(16 32 48 / 0.5));",
        "        opacity: 0.6;",
        '        z-index: 2">',
      ].join("\n"),
      [
        '      data-x="300"',
        '      data-y="300"',
        '      data-opacity="1"',
        '      data-stroke="3 #000000 outside"',
        '      style="',
        "        left: 300px;",
        "        top: 300px;",
        "        filter: url('#stroke-outside-3-000000');",
        '        z-index: 2">',
      ].join("\n"),
    );
  });

  it("rewrites only the declarations that changed, a font's name holding a semicolon kept in one", () => {
    const odd = { ...TITLE, fontFamily: "Odd; Name", font: undefined };
    const { html, canvas } = laidOut([odd]);
    expect(html).toContain("        font-family: 'Odd; Name', sans-serif;\n");
    const recolored = { ...canvas.layers[0], color: "#00ff00" } as CanvasLayer;
    const out = writeCanvas(canvas, { ...canvas, layers: [recolored] }, PATH);
    expect(lineDiff(html, out)).toEqual([
      ['      data-color="#c0392b"', '      data-color="#00ff00"'],
      ["        color: #c0392b;", "        color: #00ff00;"],
    ]);
  });

  it("gives a group that comes to need a style one laid out as its tag is", () => {
    const { html, canvas } = laidOut([group([BEACH])]);
    const out = writeCanvas(canvas, { ...canvas, layers: [{ ...canvas.layers[0], opacity: 0.5 }] }, PATH);
    swapped(
      html,
      out,
      '      data-isolation="pass-through">',
      [
        '      data-isolation="pass-through"',
        '      data-opacity="0.5"',
        '      style="',
        "        opacity: 0.5;",
        '        z-index: 1">',
      ].join("\n"),
    );
  });
});

describe("layer ids", () => {
  const ID = /^l_[0-9a-f]{8}$/;
  const ids = (html: string) => everyLayer((parseCanvasFile(html) as ParsedCanvas).layers).map((layer) => layer.id);
  const LOOK: CanvasAdjustmentLayer = { kind: "adjustment", name: "Warm", filter: "sepia", amount: 0.2, opacity: 1 };

  it("gives every layer of a new canvas its own, groups and adjustments too, which reads back", () => {
    const html = writeNewCanvas({ width: 900, height: 1200, layers: [LOOK, TITLE, group([SHADE]), BEACH] }, PATH);
    const read = ids(html);
    expect(read).toHaveLength(5);
    for (const id of read) expect(id).toMatch(ID);
    expect(new Set(read).size).toBe(5);
    expect(html).toContain(`<li data-id="${read[1]}"\n      data-type="text"`);
  });

  it("keeps a layer's id through a rename, a move into a group and back, and never gives a layer already there one", () => {
    const html = writeNewCanvas({ width: 900, height: 1200, layers: [BOTTLE, group([])] }, PATH).replace(
      / data-id="l_[0-9a-f]{8}"(\s*data-type="group")/,
      "$1",
    );
    const canvas = parseCanvasFile(html) as ParsedCanvas;
    const [bottle, things] = canvas.layers;
    expect([bottle.id, things.id === undefined]).toEqual([expect.stringMatching(ID), true]);
    const inside = patchCanvas(
      canvas,
      { ...canvas, layers: [{ ...(things as CanvasGroup), layers: [{ ...bottle, name: "Flask" }] }] },
      PATH,
    );
    expect(ids(inside)).toEqual([undefined, bottle.id]);
    const read = parseCanvasFile(inside) as ParsedCanvas;
    const [group1] = read.layers as [CanvasGroup];
    const out = patchCanvas(read, { ...read, layers: [group1.layers[0], { ...group1, layers: [] }] }, PATH);
    expect(ids(out)).toEqual([bottle.id, undefined]);
  });

  it("gives each layer a save adds a new id, a copy of a layer included, and leaves one given to it unwritten", () => {
    const canvas = parseCanvasFile(
      writeNewCanvas({ width: 900, height: 1200, layers: [BOTTLE] }, PATH),
    ) as ParsedCanvas;
    const [bottle] = canvas.layers as [CanvasImageLayer];
    const { key: _key, ...copy } = bottle;
    const out = patchCanvas(canvas, { ...canvas, layers: [copy, bottle, { ...BEACH, id: bottle.id }] }, PATH);
    const read = ids(out);
    expect(read[1]).toBe(bottle.id);
    for (const id of read) expect(id).toMatch(ID);
    expect(new Set(read).size).toBe(3);
  });

  it("reports an id of anything but letters, digits, _ and -, or past 64 characters", () => {
    const html = (id: string) => made([BEACH]).html.replace("<li ", `<li data-id="${id}" `);
    for (const id of ["Sky-1_b", "x".repeat(64)]) expect(parseCanvasFile(html(id))?.problems[0]).toBeUndefined();
    for (const id of ["l_1.image", "", "x".repeat(65), "sky 1", "ciel-é"]) {
      expect(parseCanvasFile(html(id))?.problems[0]).toBe(
        `Layer "Background" sets data-id to "${id}", which this version of Pragma can't read.`,
      );
    }
  });

  it("names a layer by its id only when no other layer has it", () => {
    const html = made([TITLE, group([SHADE]), BEACH])
      .html.replace('<li data-type="text"', '<li data-id="l_00000001" data-type="text"')
      .replace('<li data-name="Shade"', '<li data-id="l_00000002" data-name="Shade"')
      .replace('<li data-name="Background"', '<li data-id="l_00000002" data-name="Background"');
    const { layers } = parseCanvasFile(html) as ParsedCanvas;
    expect(layerWithId(layers, "l_00000001")?.name).toBe("Title");
    expect(layerWithId(layers, "l_00000002")).toBeUndefined();
    expect(layerWithId(layers, "l_00000003")).toBeUndefined();
  });
});

function lineDiff(before: string, after: string): [string, string][] {
  const a = before.split("\n");
  const b = after.split("\n");
  expect(a.length).toBe(b.length);
  return a.flatMap((line, i) => (line === b[i] ? [] : [[line, b[i]] as [string, string]]));
}

describe("a layer's lock", () => {
  const WARM: CanvasAdjustmentLayer = { kind: "adjustment", name: "Warm", filter: "sepia", amount: 50, opacity: 1 };
  const LIGHT: CanvasGroup = { kind: "group", name: "Light", opacity: 1, isolation: "isolate", layers: [BOTTLE] };

  it("writes a new locked layer of each kind locked, which reads back as written", () => {
    const canvas = made([
      { ...TITLE, locked: true },
      { ...WARM, locked: true },
      { ...LIGHT, locked: true },
      { ...BEACH, locked: true },
    ]);
    expect(canvas.readOnly).toBeUndefined();
    expect(canvas.html.match(/data-lock="locked"/g)).toHaveLength(4);
    const locked = everyLayer(canvas.layers).filter((layer) => layer.locked);
    expect(locked.map((layer) => layer.name)).toEqual(["Title", "Warm", "Light", "Background"]);
  });

  it("reads unlocked as a layer written without it, and reports another value on any kind", () => {
    const html = made([BOTTLE, BEACH]).html;
    const unlocked = parseCanvasFile(html.replace('data-name="Bottle"', 'data-name="Bottle" data-lock="unlocked"'));
    expect(unlocked?.problems[0]).toBeUndefined();
    expect(unlocked?.layers[0]).toEqual({ ...BOTTLE, key: 0 });
    const page = (li: string) =>
      `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10">${li}</ol></body></html>`;
    for (const li of [
      '<li data-src="a.png" data-lock="yes"></li>',
      '<li data-type="text" data-size="12" data-lock="yes">Hi</li>',
      '<li data-type="invert" data-settings="1" data-lock="yes"></li>',
      '<li data-type="group" data-lock="yes"><ol></ol></li>',
    ]) {
      expect(parseCanvasFile(page(li))?.problems[0]).toMatch(/sets data-lock to "yes", which this version/);
    }
  });

  it("locks a layer with data-lock alone, its style untouched, and unlocks it by taking it away", () => {
    const html = made([BOTTLE, BEACH]).html;
    const canvas = parseCanvasFile(html) as ParsedCanvas;
    const lock = (layer: CanvasLayer) => (layer.name === "Background" ? { ...layer, locked: true } : layer);
    const locked = writeCanvas(canvas, { ...canvas, layers: canvas.layers.map(lock) }, PATH);
    expect(lineDiff(html, locked)).toEqual([
      [
        `    <li data-name="Background" data-src="generated/beach-04.png" style="left: 0px; top: 0px; z-index: 1"><img src="generated/beach-04.png" alt=""></li>`,
        `    <li data-name="Background" data-src="generated/beach-04.png" data-lock="locked" style="left: 0px; top: 0px; z-index: 1"><img src="generated/beach-04.png" alt=""></li>`,
      ],
    ]);
    const read = parseCanvasFile(locked) as ParsedCanvas;
    expect(read.layers[1].locked).toBe(true);
    const unlock = (layer: CanvasLayer) => ({ ...layer, locked: false });
    expect(writeCanvas(read, { ...read, layers: read.layers.map(unlock) }, PATH)).toBe(html);
  });
});

describe("a layer's label color", () => {
  const WARM: CanvasAdjustmentLayer = { kind: "adjustment", name: "Warm", filter: "sepia", amount: 50, opacity: 1 };
  const LIGHT: CanvasGroup = { kind: "group", name: "Light", opacity: 1, isolation: "isolate", layers: [BOTTLE] };

  it("writes a new layer of each kind with its label color, which reads back as written", () => {
    const canvas = made([
      { ...TITLE, labelColor: "#ecb72b" },
      { ...WARM, labelColor: "#0189d2" },
      { ...LIGHT, labelColor: "#0db14c" },
      { ...BEACH, labelColor: "#f0353b" },
    ]);
    expect(canvas.readOnly).toBeUndefined();
    expect(canvas.html.match(/data-label-color="#[0-9a-f]{6}"/g)).toHaveLength(4);
    const labeled = everyLayer(canvas.layers).flatMap((layer) =>
      layer.labelColor ? [layer.name, layer.labelColor] : [],
    );
    expect(labeled).toEqual(["Title", "#ecb72b", "Warm", "#0189d2", "Light", "#0db14c", "Background", "#f0353b"]);
  });

  it("reads capitals as lowercase, keeps them on a save that leaves the color alone, and refuses a non-color", () => {
    const html = made([BOTTLE, BEACH]).html.replace(
      'data-name="Bottle"',
      'data-name="Bottle" data-label-color="#ECB72B"',
    );
    const canvas = parseCanvasFile(html) as ParsedCanvas;
    expect(canvas.readOnly).toBeUndefined();
    expect(canvas.layers[0].labelColor).toBe("#ecb72b");
    const rename = (layer: CanvasLayer) => (layer.name === "Bottle" ? { ...layer, name: "Flask" } : layer);
    const renamed = writeCanvas(canvas, { ...canvas, layers: canvas.layers.map(rename) }, PATH);
    expect(renamed).toContain('data-name="Flask" data-label-color="#ECB72B"');

    const page = (li: string) =>
      `<html data-format="canvas" data-format-version="0.5"><body><ol data-role="layers" data-width="10" data-height="10">${li}</ol></body></html>`;
    for (const li of [
      '<li data-src="a.png" data-label-color="red"></li>',
      '<li data-type="text" data-size="12" data-label-color="red">Hi</li>',
      '<li data-type="invert" data-settings="1" data-label-color="red"></li>',
      '<li data-type="group" data-label-color="red"><ol></ol></li>',
    ]) {
      expect(parseCanvasFile(page(li))?.problems[0]).toMatch(/sets data-label-color to "red", which this version/);
    }
  });

  it("marks a layer with data-label-color alone, its style untouched, and clears it by taking it away", () => {
    const html = made([BOTTLE, BEACH]).html;
    const canvas = parseCanvasFile(html) as ParsedCanvas;
    const mark = (layer: CanvasLayer) => (layer.name === "Background" ? { ...layer, labelColor: "#0189d2" } : layer);
    const marked = writeCanvas(canvas, { ...canvas, layers: canvas.layers.map(mark) }, PATH);
    expect(lineDiff(html, marked)).toEqual([
      [
        `    <li data-name="Background" data-src="generated/beach-04.png" style="left: 0px; top: 0px; z-index: 1"><img src="generated/beach-04.png" alt=""></li>`,
        `    <li data-name="Background" data-src="generated/beach-04.png" data-label-color="#0189d2" style="left: 0px; top: 0px; z-index: 1"><img src="generated/beach-04.png" alt=""></li>`,
      ],
    ]);
    const read = parseCanvasFile(marked) as ParsedCanvas;
    expect(read.layers[1].labelColor).toBe("#0189d2");
    const clear = (layer: CanvasLayer) => ({ ...layer, labelColor: undefined });
    expect(writeCanvas(read, { ...read, layers: read.layers.map(clear) }, PATH)).toBe(html);
  });
});

describe("a canvas's metadata", () => {
  const DESCRIPTION = { key: "description", values: ["Summer poster"] };

  it("puts new metadata in place of the block, every other byte as written", () => {
    const written = flatTags(newCanvasHtml({ width: 4, height: 4, layers: [BEACH], metadata: [DESCRIPTION] }, PATH));
    const parsed = parseCanvasFile(written);
    if (!parsed) throw new Error("not a canvas");
    const tags = { key: "tags", values: ["studio", "summer"] };
    const changed = writeCanvasMetadata(parsed, [DESCRIPTION, tags], PATH);
    expect(changed).toBe(
      written.replace(
        "<dd>Summer poster</dd>\n",
        "<dd>Summer poster</dd>\n    <dt>tags</dt><dd>studio</dd><dd>summer</dd>\n",
      ),
    );
    expect(parseCanvasFile(changed)?.metadata).toEqual([DESCRIPTION, tags]);
    expect(writeCanvasMetadata(parsed, [], PATH)).toBe(
      written.replace("    <dt>description</dt><dd>Summer poster</dd>\n", ""),
    );
  });

  it("adds the block just before the layer list of a canvas with none", () => {
    const bare = [
      "<!DOCTYPE html>",
      '<html data-format="canvas" data-format-version="0.5">',
      "<body>",
      '  <ol data-role="layers" data-width="4" data-height="4">',
      '    <li data-name="Background" data-src="generated/beach-04.png"></li>',
      "  </ol>",
      "</body>",
      "</html>",
      "",
    ].join("\n");
    const parsed = parseCanvasFile(bare);
    if (!parsed) throw new Error("not a canvas");
    expect(writeCanvasMetadata(parsed, [DESCRIPTION], PATH)).toBe(
      bare.replace(
        "<body>\n",
        '<body>\n  <dl data-role="metadata">\n    <dt>description</dt><dd>Summer poster</dd>\n  </dl>\n\n',
      ),
    );
  });

  it("writes a blank canvas whole, at the size and extent it was read with", () => {
    const blank = parseCanvasFile("");
    if (!blank) throw new Error("not a canvas");
    const written = parseCanvasFile(
      writeCanvasMetadata({ ...blank, width: 300, height: 200, infinite: true }, [DESCRIPTION], PATH),
    );
    expect(written).toMatchObject({ width: 300, height: 200, infinite: true, metadata: [DESCRIPTION], layers: [] });
  });

  it("refuses a canvas read read-only", () => {
    const parsed = parseCanvasFile(
      newCanvasHtml({ width: 4, height: 4, layers: [] }, PATH).replace(
        'data-format-version="0.5"',
        'data-format-version="9.0"',
      ),
    );
    if (!parsed) throw new Error("not a canvas");
    expect(() => writeCanvasMetadata(parsed, [DESCRIPTION], PATH)).toThrow(/read-only/);
  });
});
