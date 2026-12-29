import type { APIRequestContext, Locator, Page } from "@playwright/test";
import sharp from "sharp";
import { drawnPdf, pictureObject, stream } from "../support/pdf.ts";
import { expect, test } from "./fixtures.ts";
import { treeRow } from "./tree.ts";

type Color = number[];
const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];
const BLUE = [32, 96, 192];
const hex = (color: Color) => color.map((channel) => channel.toString(16).padStart(2, "0")).join("");

// A page with black and red ink, a word to find, and a flat photo with black
// ink over it; then a page printed white on black. Each has the photo again
// as a stamp that stays upright, which is drawn above the page.
const PAPER = [306, 700];
const INK = [122, 575];
const RED = [272, 575];
const PHOTO = [172, 350];
const OVER_PHOTO = [122, 350];
const DRAWINGS = [
  `BT /F1 24 Tf 72 640 Td (otter) Tj ET
0 g 72 550 100 50 re f 0.8 0 0 rg 222 550 100 50 re f
q 200 0 0 100 72 300 cm /Photo Do Q 0 g 97 325 50 50 re f`,
  "0 g 0 0 612 792 re f 1 g 72 550 100 50 re f",
];

async function uploadPdf(request: APIRequestContext): Promise<string> {
  const name = `adapt-${Date.now()}.pdf`;
  const font = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  const photo = pictureObject(Array(8).fill(Array(8).fill(hex(BLUE))));
  const photos = "/XObject << /Photo 4 0 R >>";
  const stamp = "<< /Type /Annot /Subtype /Stamp /Rect [400 420 480 500] /F 20 /AP << /N 6 0 R >> >>";
  const stamped = `/Type /XObject /Subtype /Form /BBox [0 0 80 80] /Resources << ${photos} >>`;
  const objects = [font, photo, stamp, stream("80 0 0 80 0 0 cm /Photo Do", stamped)];
  const entries = `/Resources << /Font << /F1 3 0 R >> ${photos} >> /Annots [5 0 R]`;
  const data = Buffer.from(drawnPdf(DRAWINGS, entries, objects));
  expect((await request.post(`/api/space/upload?dir=&name=${name}`, { data })).ok()).toBe(true);
  return name;
}

const pdf = (page: Page) => page.frameLocator("iframe.editor-pdf-frame");
const canvases = (page: Page, number: number) =>
  pdf(page).locator(`.page[data-page-number="${number}"] .canvasWrapper canvas`);

/** The colors a page shows at points of it, in PDF units from its bottom left. */
const colorsAt = (page: Page, number: number, points: number[][]) =>
  canvases(page, number)
    .first()
    .evaluate((canvas: HTMLCanvasElement, points) => {
      const context = canvas.getContext("2d");
      const pixel = ([x, y]: number[]) =>
        context?.getImageData((x / 612) * canvas.width, (1 - y / 792) * canvas.height, 1, 1).data ?? [];
      return points.map((point) => [...pixel(point)].slice(0, 3));
    }, points);

/** The theme's page and ink colors. */
const themeColors = (page: Page): Promise<Color[]> =>
  page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("i"));
    const colors = ["--bg-primary", "--text-primary"].map((token) => {
      probe.style.color = `var(${token})`;
      return (getComputedStyle(probe).color.match(/\d+/g) ?? []).map(Number);
    });
    probe.remove();
    return colors;
  });

/** The color on screen at the middle of an element, whatever is over it. */
async function middleOf(element: Locator): Promise<Color> {
  const { data, info } = await sharp(await element.screenshot())
    .raw()
    .toBuffer({ resolveWithObject: true });
  const at = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
  return [...data.subarray(at, at + 3)];
}

const adaptRow = (page: Page) => page.getByRole("menuitemcheckbox", { name: "Adapt to theme" });

test("Adapt to theme gives a PDF's pages the theme's colors and leaves its pictures as printed", async ({
  page,
  request,
}) => {
  const name = await uploadPdf(request);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await (await treeRow(page, name)).click();
  const first = () => colorsAt(page, 1, [PAPER, INK, PHOTO, OVER_PHOTO]);
  await expect.poll(first).toEqual([WHITE, BLACK, BLUE, BLACK]);

  await page.getByRole("button", { name: "More options" }).click();
  await adaptRow(page).click();
  const dark = await themeColors(page);
  await expect.poll(first).toEqual([...dark, BLUE, BLACK]);
  expect(await middleOf(pdf(page).locator(".stampAnnotation").first()), "a stamp above the page").toEqual(BLUE);
  const [[red, green, blue]] = await colorsAt(page, 1, [RED]);
  expect(red - Math.max(green, blue), "red ink stays red").toBeGreaterThan(40);
  await expect.poll(() => colorsAt(page, 2, [PAPER, INK]), "a page printed dark").toEqual([BLACK, WHITE]);

  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(() => themeColors(page)).not.toEqual(dark);
  const light = await themeColors(page);
  await expect.poll(first).toEqual([...light, BLUE, BLACK]);

  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await expect.poll(first, "the option is remembered").toEqual([...dark, BLUE, BLACK]);
});

test("a PDF in a dark theme's colors is sharp zoomed in, and shows what Find finds", async ({ page, request }) => {
  const name = await uploadPdf(request);
  await page.addInitScript(() => localStorage.setItem("pragma:pdf-adapt-to-theme", "true"));
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await (await treeRow(page, name)).click();
  const dark = await themeColors(page);
  await expect.poll(() => colorsAt(page, 1, [PAPER, INK])).toEqual(dark);

  await page.keyboard.press("Control+f");
  await page.getByRole("textbox", { name: "Find", exact: true }).fill("otter");
  const mark = pdf(page).locator(".highlight.selected");
  await expect(mark).toBeVisible();
  const { channels } = await sharp(await mark.screenshot()).stats();
  expect(channels[0].mean - channels[2].mean, "the mark is orange on the dark page").toBeGreaterThan(80);

  await page.getByRole("button", { name: "More options" }).click();
  await page.locator(".context-menu .has-submenu", { hasText: "Zoom" }).hover();
  await page.getByRole("menuitemcheckbox", { name: "400%" }).click();
  await expect(canvases(page, 1)).toHaveCount(2);
  const corners = () =>
    canvases(page, 1).evaluateAll((all: HTMLCanvasElement[]) =>
      all.map((canvas) => [...(canvas.getContext("2d")?.getImageData(1, 1, 1, 1).data ?? [])].slice(0, 3)),
    );
  await expect.poll(corners).toEqual([dark[0], dark[0]]);
});
