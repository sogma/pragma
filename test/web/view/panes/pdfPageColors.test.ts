/// <reference types="vite/client" />
import { getDocument, OPS, Util } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import moduleText from "../../../../web/view/panes/pdfPageColors.js?raw";
import { drawnPdf, pictureObject, stream } from "../../../support/pdf.ts";

// From its text, as the PDF's frame takes it. The recoloring itself is drawn
// in a real browser, by test/e2e/pdf.spec.ts.
const { pictureSteps } = await import(`data:text/javascript,${encodeURIComponent(moduleText)}`);

const PHOTO = pictureObject([["c06020", "2060c0"]]);
const HELVETICA = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
const PHOTO_ONLY = "/Resources << /XObject << /Photo 3 0 R >> >>";
const FORM = "/Type /XObject /Subtype /Form";

const NAMES = new Map(Object.entries(OPS).map(([name, code]) => [code, name]));
const DRAWS = /^(show|constructPath|shading|paintImage|beginGroup)/;
const PARTS = ["", "", " as a clip"];

/** What drawing a page's pictures alone keeps of its steps, and where on the
 * page they are. `kind` is every picture's; `objects` are numbered from 5. */
async function picturesOf(
  drawing: string,
  { kind = "photo", resources = "", annotations = "", objects = [] as string[] } = {},
) {
  const entries = `/Resources << /XObject << /Photo 3 0 R >> /Font << /F1 4 0 R >> ${resources} >> /Annots [${annotations}]`;
  const loading = getDocument({ data: drawnPdf([drawing], entries, [PHOTO, HELVETICA, ...objects]), verbosity: 0 });
  const page = await (await loading.promise).getPage(1);
  const list = await page.getOperatorList();
  const whole = [0, 0, 612, 792];
  const place = { matrix: page.getViewport({ scale: 1 }).transform, page: whole, canvas: whole };
  const { steps, box, paper } = pictureSteps({ OPS, Util }, list, place, () => (kind === "ink" ? undefined : kind));
  await loading.destroy();
  const drawn = list.fnArray.flatMap((fn, at) => {
    const name = NAMES.get(fn) ?? "";
    return steps[at] && DRAWS.test(name) ? [name + PARTS[steps[at]]] : [];
  });
  return { drawn, box: box?.map(Math.round), paper };
}

describe("a page's pictures", () => {
  it("are kept where the page draws them, without its words and shapes", async () => {
    const words = "BT /F1 12 Tf 72 720 Td (Words) Tj ET 1 0 0 rg 72 72 50 50 re f";
    expect(await picturesOf(`${words} q 200 0 0 100 72 600 cm /Photo Do Q`)).toMatchObject({
      drawn: ["paintImageXObject"],
      box: [72, 92, 272, 192],
    });
  });

  it("are cut to a path the page also paints, and to letters", async () => {
    const triangle = "60 620 m 160 730 l 260 620 l h W 0.85 g f";
    expect(await picturesOf(`q ${triangle} 200 0 0 110 60 620 cm /Photo Do Q`)).toMatchObject({
      drawn: ["constructPath as a clip", "paintImageXObject"],
      box: [60, 62, 260, 172],
    });
    const letters = "BT /F1 90 Tf 7 Tr 320 640 Td (Ink) Tj ET";
    expect((await picturesOf(`q ${letters} 220 0 0 100 310 620 cm /Photo Do Q`)).drawn).toEqual([
      "showText",
      "paintImageXObject",
    ]);
  });

  it("keep the soft mask that fades one, and none that fades ink", async () => {
    const faded = {
      resources: "/ExtGState << /Faded 5 0 R >>",
      objects: [
        "<< /Type /ExtGState /SMask << /S /Luminosity /G 6 0 R >> >>",
        stream("0.5 g 0 0 200 100 re f", `${FORM} /BBox [0 0 200 100] /Group << /S /Transparency /CS /DeviceGray >>`),
      ],
    };
    const photo = "q /Faded gs 200 0 0 100 0 0 cm /Photo Do Q";
    const ink = "q /Faded gs 0 0 200 100 re f Q";
    expect((await picturesOf(`${ink} ${photo} ${ink}`, faded)).drawn).toEqual([
      "beginGroup",
      "constructPath",
      "paintImageXObject",
    ]);
  });

  it("count a pattern that paints one", async () => {
    const tiles = {
      resources: "/Pattern << /Tile 5 0 R >>",
      objects: [
        stream(
          "60 0 0 60 0 0 cm /Photo Do",
          `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 60 60] /XStep 60 /YStep 60 ${PHOTO_ONLY}`,
        ),
      ],
    };
    const drawing = "/Pattern cs /Tile scn 60 460 200 120 re f 0 g 60 60 20 20 re f";
    expect(await picturesOf(drawing, tiles)).toMatchObject({ drawn: ["constructPath"], box: [60, 212, 260, 332] });
  });

  it.each([
    ["a logo in ink", "q 200 0 0 100 72 600 cm /Photo Do Q", { kind: "ink" }],
    ["one its clip hides", "q 10 10 20 20 re W n 200 0 0 100 72 600 cm /Photo Do Q", {}],
    ["one off the page", "q 200 0 0 100 700 600 cm /Photo Do Q", {}],
  ])("leave out %s", async (_, drawing, options) => {
    expect(await picturesOf(drawing, options)).toMatchObject({ drawn: [], box: undefined });
  });

  it("leave out a stamp drawn on a canvas of its own, one that stays upright", async () => {
    const [printed, upright] = [4, 4 + 16];
    const stamp = (left: number, flags: number) =>
      `<< /Type /Annot /Subtype /Stamp /Rect [${left} 60 ${left + 80} 140] /F ${flags} /AP << /N 7 0 R >> >>`;
    const look = stream("q 80 0 0 80 0 0 cm /Photo Do Q", `${FORM} /BBox [0 0 80 80] ${PHOTO_ONLY}`);
    const objects = [stamp(430, printed), stamp(130, upright), look];
    expect(await picturesOf("", { annotations: "5 0 R 6 0 R", objects })).toMatchObject({
      drawn: ["paintImageXObject"],
      box: [430, 652, 510, 732],
    });
  });

  it("are the page itself where paper-like ones cover it between them, as a scan's strips do", async () => {
    const strips = [0, 198, 396, 594].map((bottom) => `q 612 0 0 198 0 ${bottom} cm /Photo Do Q`);
    expect((await picturesOf(strips.join(" "), { kind: "paper" })).paper).toBeCloseTo(1);
    expect((await picturesOf(strips[0], { kind: "paper" })).paper).toBeCloseTo(0.25);
    expect((await picturesOf(strips.join(" "))).paper).toBe(0);
  });
});
