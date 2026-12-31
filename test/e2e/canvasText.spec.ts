import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { APIRequestContext, Page } from "@playwright/test";
import sharp from "sharp";
import { type CanvasLayer, type CanvasTextLayer, newCanvasHtml } from "../../src/protocol/canvasFile.ts";
import { flatTags } from "../support/canvasLayout.ts";
import { variableFont } from "../support/fonts.ts";
import { expect, test } from "./fixtures.ts";
import { openFolder, treeRow } from "./tree.ts";

// A canvas's text is set three ways: by the editor, by a browser opening the
// saved file from disk, and by the server, which lays out its own lines and
// draws their outlines. Each test finds where the ink of each line lands,
// which must agree: the same lines, on the same rows, spanning the same
// width, and as heavy.
//
// The test browser rounds each glyph's advance to a whole pixel on some
// systems, so a line's ends may drift a pixel or two over its length, and a
// line within that drift of its box's width may break elsewhere: no case
// here sets one that close. How dark it draws a thin letter's edges differs too,
// by up to a tenth of the ink, where a weight up is a quarter more or beyond.

const SIZE = { width: 640, height: 400 };
const DRIFT = 6;
const ROWS = 2;
const HEAVIER = 0.15;

// The rail is on Canvas already, unless an earlier test's canvas was still on
// screen as the tree was picked: a click then would close the sidebar.
async function showLayers(page: Page): Promise<void> {
  if (await page.locator(".canvas-view").isVisible()) return;
  await page.locator("#rail").getByRole("button", { name: "Canvas", exact: true }).click();
}

async function spaceRoot(request: APIRequestContext): Promise<string> {
  return ((await (await request.get("/api/space/info")).json()) as { path: string }).path;
}

async function put(root: string, relative: string, content: string | Buffer): Promise<void> {
  const file = path.join(root, ...relative.split("/"));
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

interface Ink {
  left: number;
  right: number;
  // Each line's rows, top first: a run of rows with ink, parted by blank ones.
  lines: [number, number][];
  // In whole pixels of it, a soft edge counted for its share, between the
  // ends above: the side panels lie over the stage's edges at 100%.
  amount: number;
}

// Ink is dark on the white paper each canvas is laid on.
async function inkOf(png: Buffer): Promise<Ink> {
  const { data, info } = await sharp(png).flatten({ background: "#ffffff" }).removeAlpha().raw().toBuffer({
    resolveWithObject: true,
  });
  const light = (x: number, y: number): number => {
    const at = (y * info.width + x) * info.channels;
    return (data[at] + data[at + 1] + data[at + 2]) / (3 * 255);
  };
  let left = info.width;
  let right = -1;
  const inked: boolean[] = [];
  for (let y = 0; y < info.height; y++) {
    inked[y] = false;
    for (let x = 0; x < info.width; x++) {
      if (light(x, y) > 128 / 255) continue;
      inked[y] = true;
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
  }
  const lines: [number, number][] = [];
  inked.forEach((row, y) => {
    if (!row) return;
    const last = lines.at(-1);
    if (last && last[1] === y - 1) last[1] = y;
    else lines.push([y, y]);
  });
  let amount = 0;
  for (let y = lines[0]?.[0] ?? 0; y <= (lines.at(-1)?.[1] ?? -1); y++)
    for (let x = left; x <= right; x++) amount += 1 - light(x, y);
  return { left, right, lines, amount: Math.round(amount) };
}

function expectAlike(seen: Ink, wanted: Ink, where: string): void {
  const off =
    seen.lines.length !== wanted.lines.length ||
    seen.lines.some(
      ([top, bottom], n) => Math.abs(top - wanted.lines[n][0]) > ROWS || Math.abs(bottom - wanted.lines[n][1]) > ROWS,
    ) ||
    Math.abs(seen.left - wanted.left) > DRIFT ||
    Math.abs(seen.right - wanted.right) > DRIFT ||
    Math.abs(seen.amount - wanted.amount) > HEAVIER * wanted.amount;
  expect(off, `${where} set ${JSON.stringify(seen)}, the PNG ${JSON.stringify(wanted)}`).toBe(false);
}

const fontsReady = (page: Page) => page.evaluate(() => document.fonts.ready.then(() => true));

async function inEditor(page: Page, canvasPath: string, layers: number): Promise<Ink> {
  const parts = canvasPath.split("/");
  for (let end = 1; end < parts.length; end++) await openFolder(page, parts.slice(0, end).join("/"));
  await (await treeRow(page, canvasPath)).click();
  const box = page.locator(".editor-canvas .canvas-box");
  await expect(box.locator(":scope > li")).toHaveCount(layers);
  await expect
    .poll(() => box.locator("img").evaluateAll((all) => all.every((img) => (img as HTMLImageElement).complete)))
    .toBe(true);
  await fontsReady(page);
  // The stage is drawn at the zoom that fits it; at 100% its pixels are the file's.
  await page
    .locator(".editor-canvas .canvas-stage")
    .evaluate((stage) => stage.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 0, clientY: 0 })));
  await expect.poll(() => box.evaluate((element) => element.getBoundingClientRect().width)).toBe(SIZE.width);
  return stageInk(page);
}

// The selected layer's outline is no ink of the canvas's.
async function stageInk(page: Page): Promise<Ink> {
  const box = page.locator(".editor-canvas .canvas-box");
  await expect
    .poll(() => box.locator("img.canvas-text-ink").evaluateAll(([ink]) => (ink as HTMLImageElement)?.naturalWidth ?? 0))
    .toBeGreaterThan(0);
  return inkOf(await box.screenshot({ style: ".canvas-selection { display: none; }" }));
}

// Drags a handle of the selected layer's outline by `dx` screen pixels.
async function dragHandle(page: Page, name: string, dx: number): Promise<void> {
  const handle = await page.locator(`.editor-canvas .canvas-handle.${name}`).boundingBox();
  if (!handle) throw new Error(`no ${name} handle`);
  const from = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y, { steps: 8 });
  await page.mouse.up();
}

async function fromDisk(page: Page, file: string): Promise<Ink> {
  const disk = await page.context().newPage();
  try {
    await disk.goto(pathToFileURL(file).href);
    await fontsReady(disk);
    return await inkOf(await disk.locator('ol[data-role="layers"]').screenshot());
  } finally {
    await disk.close();
  }
}

async function asPng(request: APIRequestContext, canvasPath: string): Promise<Ink> {
  const picture = await request.get(`/api/canvas/picture?path=${encodeURIComponent(canvasPath)}`);
  expect(picture.status()).toBe(200);
  return inkOf(await picture.body());
}

let left: string | undefined;

test.afterEach(async ({ page, request }) => {
  if (!left) return;
  const folder = left;
  left = undefined;
  if (await page.locator(".editor-canvas").isVisible())
    await page.locator(".editor-tab.active .editor-tab-close").click();
  expect((await request.post("/api/space/delete", { data: { path: folder } })).ok()).toBe(true);
});

const text = (fields: Partial<CanvasTextLayer> & Pick<CanvasTextLayer, "text">): CanvasTextLayer => ({
  kind: "text",
  name: "Text",
  x: 40,
  y: 40,
  size: 48,
  lineHeight: 1.2,
  color: "#000000",
  align: "left",
  opacity: 1,
  ...fields,
});

// Each case on paper of its own: a white image under the text.
const CASES: Record<string, CanvasTextLayer> = {
  boxed: text({
    text: "Summer sale on every bottle in the shop, all week long",
    font: "fonts/DINish-Regular.woff2",
    width: 560,
    align: "center",
  }),
  spaced: text({
    text: "Fifty   office waffles,  well-known\n\nand a second paragraph",
    font: "fonts/CourierPrime-Regular.woff2",
    size: 32,
    width: 440,
    lineHeight: 1.5,
  }),
  point: text({ text: "Point text\nright aligned", font: "fonts/DINish-Regular.woff2", size: 64, align: "right" }),
  // The first line overruns its box, which it does from the left edge alone.
  overrun: text({
    text: "HHHHHHHH\nHH",
    font: "fonts/CourierPrime-Regular.woff2",
    x: 240,
    width: 120,
    align: "right",
  }),
  // The unfilled end of the box still counts toward the rotation center.
  turned: text({
    text: "Turn",
    font: "fonts/DINish-Regular.woff2",
    x: 160,
    y: 160,
    width: 320,
    rotation: 27.5,
  }),
  // Cyrillic, which Courier Prime lacks, set in Pragma's default font.
  fallback: text({ text: "Courier and Привет", font: "fonts/CourierPrime-Regular.woff2", size: 40 }),
  plain: text({ text: "Pragma's default font", size: 40 }),
  // Tracking is spaced after the last letter of each line too, and drops
  // DINish's fi and ff ligatures.
  tracked: text({
    text: "Fifty office waffles, all week long",
    font: "fonts/DINish-Regular.woff2",
    width: 560,
    align: "center",
    tracking: 150,
  }),
  // White outside a hard oval, which cuts the ends off the line by where its
  // frame lies: stroked, the editor's picture of the glyphs has wide margins.
  ringed: text({
    text: "HHHHHHHH",
    font: "fonts/CourierPrime-Regular.woff2",
    x: 80,
    size: 90,
    stroke: { width: 8, color: "#000000", position: "outside" },
    adjustments: [{ filter: "vignette", vignette: { color: "#ffffff", amount: 100, size: 55, softness: 1 } }],
  }),
  // Its letters are bars as wide as their weight.
  varied: text({ text: "IIIIII", font: "fonts/Bar.ttf", size: 80, weight: 650 }),
  bold: text({ text: "Pragma's default font", size: 40, weight: 700 }),
  thickened: text({
    text: "Summer sale on every bottle in the shop, all week long",
    font: "fonts/DINish-Regular.woff2",
    width: 560,
    align: "center",
    thicken: 2,
  }),
  // The stroke goes around what the thickening left of the letters.
  "thickened and stroked": text({
    text: "Sale",
    font: "fonts/DINish-Regular.woff2",
    size: 120,
    color: "#333333",
    thicken: 1.5,
    stroke: { width: 6, color: "#000000", position: "outside" },
  }),
  squeezed: text({
    text: "Tight point text\nright aligned",
    font: "fonts/DINish-Regular.woff2",
    size: 64,
    align: "right",
    tracking: -60,
  }),
};

// A browser opening the file has no default font of Pragma's to set text in.
const DEFAULT_FONT_CASES = new Set(["fallback", "plain", "bold"]);

test("sets a text layer's lines alike in the editor, from disk and as its PNG", async ({ page, request }) => {
  test.setTimeout(90_000);
  const root = await spaceRoot(request);
  const folder = `canvas-text-${Date.now()}`;
  left = folder;
  await put(
    root,
    `${folder}/fonts/DINish-Regular.woff2`,
    await readFile("web/public/fonts/dinish/DINish-Regular.woff2"),
  );
  await put(
    root,
    `${folder}/fonts/CourierPrime-Regular.woff2`,
    await readFile("web/public/fonts/courier-prime/CourierPrime-Regular.woff2"),
  );
  await put(root, `${folder}/fonts/Bar.ttf`, variableFont());
  await put(
    root,
    `${folder}/paper.png`,
    await sharp({ create: { ...SIZE, channels: 3, background: "#ffffff" } })
      .png()
      .toBuffer(),
  );
  await page.goto("/");
  for (const [name, layer] of Object.entries(CASES)) {
    const canvasPath = `${folder}/${name}.canvas.html`;
    const drawn = async (title: CanvasTextLayer) => {
      const layers: CanvasLayer[] = [title, { name: "Paper", src: "paper.png", x: 0, y: 0, opacity: 1 }];
      await put(root, canvasPath, newCanvasHtml({ ...SIZE, layers }, canvasPath));
      return { layers, png: await asPng(request, canvasPath) };
    };
    const { weight, thicken, ...plain } = layer;
    const lighter = weight || thicken ? (await drawn(plain)).png.amount : 0;
    const { layers, png } = await drawn(layer);
    expect(png.lines.length, name).toBeGreaterThan(0);
    expect(png.amount, name).toBeGreaterThan(lighter * (1 + HEAVIER));
    if (!DEFAULT_FONT_CASES.has(name))
      expectAlike(await fromDisk(page, path.join(root, ...canvasPath.split("/"))), png, `${name} from disk`);
    expectAlike(await inEditor(page, canvasPath, layers.length), png, `${name} in the editor`);
    await page.locator(".editor-tab.active .editor-tab-close").click();
  }
});

test("keeps a linked font throughout rotation when only the server can load it", async ({ page, request }) => {
  const root = await spaceRoot(request);
  const folder = `canvas-text-${Date.now()}`;
  left = folder;
  const canvasPath = `${folder}/type.canvas.html`;
  const font = "linked-mono.woff2";
  await put(root, `${folder}/${font}`, await readFile("web/public/fonts/courier-prime/CourierPrime-Regular.woff2"));
  await put(
    root,
    `${folder}/paper.png`,
    await sharp({ create: { ...SIZE, channels: 3, background: "#ffffff" } })
      .png()
      .toBuffer(),
  );
  // Eight capital I's span 276 pixels in Courier Prime and only 109 in
  // the fallback face. The rotation center depends on that width.
  const layers: CanvasLayer[] = [
    text({ text: "IIIIIIII", x: 176, y: 164, size: 60, font }),
    { name: "Paper", src: "paper.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ ...SIZE, layers }, canvasPath));
  await page.route(
    (url) => url.pathname === "/api/file/raw" && url.searchParams.get("path") === `${folder}/${font}`,
    (route) => route.abort(),
  );
  let shapes = 0;
  page.on("request", (sent) => {
    if (new URL(sent.url()).pathname === "/api/canvas/text-outlines") shapes++;
  });
  await page.goto("/");
  const upright = await inEditor(page, canvasPath, layers.length);
  expect(upright.right - upright.left).toBeGreaterThan(260);
  expectAlike(upright, await asPng(request, canvasPath), "before dragging");
  const box = await page.locator(".editor-canvas .canvas-box").boundingBox();
  const handle = await page.locator(".editor-canvas .canvas-handle.rotate").boundingBox();
  if (!box || !handle) throw new Error("no rotation handle");
  const proof = page.locator(".editor-canvas .canvas-proof");
  const preview = page.locator(".editor-canvas .zoom-controls").getByRole("button", { name: "Pixel view" });
  await expect(preview).toHaveAttribute("aria-pressed", "false");
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.keyboard.down("Shift");
  await page.mouse.down();
  await page.mouse.move(box.x + 380, box.y + 200, { steps: 8 });
  await expect(proof).toBeHidden();
  const held = await stageInk(page);

  await page.mouse.up();
  await page.keyboard.up("Shift");
  const onDisk = () => readFile(path.join(root, canvasPath), "utf8");
  await expect.poll(onDisk).toContain('data-rotation="90"');
  const turned = await asPng(request, canvasPath);
  expect(turned.lines).toHaveLength(8);
  expectAlike(held, turned, "while dragging");
  expectAlike(await stageInk(page), turned, "after release");
  await expect(proof).toBeHidden();

  // The live drawing must stay visible while Pixel view loads.
  const release = Promise.withResolvers<void>();
  await page.route(
    (url) => url.pathname === "/api/canvas/picture",
    async (route) => {
      await release.promise;
      await route.continue();
    },
  );
  try {
    const requested = page.waitForRequest((sent) => new URL(sent.url()).pathname === "/api/canvas/picture");
    await preview.click();
    await requested;
    await expect(preview).toHaveAttribute("aria-pressed", "true");
    await expect(proof).toBeHidden();
    expectAlike(await stageInk(page), turned, "while the PNG is loading");
  } finally {
    release.resolve();
  }
  await expect(proof).toBeVisible();
  expectAlike(await stageInk(page), turned, "after the preview settles");
  await preview.click();
  await expect(preview).toHaveAttribute("aria-pressed", "false");
  await expect(proof).toBeHidden();
  expectAlike(await stageInk(page), turned, "back in the editor");
  expect(shapes).toBe(1);
});

test("adds text from the list of layers, typed on the canvas, which the PNG sets as the editor does", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-text-${Date.now()}`;
  left = folder;
  const canvasPath = `${folder}/sale.canvas.html`;
  await put(
    root,
    `${folder}/paper.png`,
    await sharp({ create: { ...SIZE, channels: 3, background: "#ffffff" } })
      .png()
      .toBuffer(),
  );
  await put(
    root,
    canvasPath,
    newCanvasHtml({ ...SIZE, layers: [{ name: "Paper", src: "paper.png", x: 0, y: 0, opacity: 1 }] }, canvasPath),
  );
  await page.goto("/");
  await openFolder(page, folder);
  await (await treeRow(page, canvasPath)).click();
  await expect(page.getByRole("tabpanel", { name: "Controls" })).toBeVisible();
  await showLayers(page);
  await page.locator(".canvas-layers-add").click();
  await page.getByRole("menuitem", { name: "Text" }).click();
  const typed = page.locator(".canvas-box li.editing");
  await expect(typed).toBeFocused();
  await page.keyboard.type("Half price");
  await page.keyboard.press("Enter");
  await page.keyboard.type("today only");
  await expect
    .poll(async () => readFile(path.join(root, ...canvasPath.split("/")), "utf8"))
    .toContain(">Half price\ntoday only</li>");
  await expect(typed).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(typed).toHaveCount(0);
  await expect(page.locator(".canvas-layer-row").first().locator(".canvas-layer-name")).toHaveText("Half price");
  await expect
    .poll(async () => readFile(path.join(root, ...canvasPath.split("/")), "utf8"))
    .toContain(">Half price\ntoday only</li>");
  await page.locator(".editor-tab.active .editor-tab-close").click();
  expectAlike(await inEditor(page, canvasPath, 2), await asPng(request, canvasPath), "the typed text in the editor");
});

test("tries each weight on the canvas as it is pointed at, and saves the one picked and where the slider is let go", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-text-${Date.now()}`;
  left = folder;
  const canvasPath = `${folder}/weights.canvas.html`;
  await put(
    root,
    `${folder}/paper.png`,
    await sharp({ create: { ...SIZE, channels: 3, background: "#ffffff" } })
      .png()
      .toBuffer(),
  );
  const paper: CanvasLayer = { name: "Paper", src: "paper.png", x: 0, y: 0, opacity: 1 };
  const layers: CanvasLayer[] = [text({ text: "Half price", size: 90 }), paper];
  await put(root, canvasPath, newCanvasHtml({ ...SIZE, layers }, canvasPath));
  const onDisk = async () => flatTags(await readFile(path.join(root, ...canvasPath.split("/")), "utf8"));
  const original = await onDisk();
  await page.goto("/");
  const regular = await inEditor(page, canvasPath, layers.length);
  const weights = page.locator(".canvas-text-font").getByRole("button", { name: /^Weight: / });
  const menu = page.locator(".context-menu");
  // Heavier by more than two drawings of one weight ever differ.
  const heavierThan = async (than: Ink) => (await stageInk(page)).amount > than.amount * (1 + HEAVIER);

  await expect(weights).toHaveText("Regular");
  await weights.click();
  await menu.getByRole("menuitemradio", { name: "Black" }).hover();
  await expect.poll(() => heavierThan(regular)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect.poll(async () => (await stageInk(page)).amount).toBe(regular.amount);
  expect(await onDisk()).toBe(original);

  await weights.click();
  await menu.getByRole("menuitemradio", { name: "Bold", exact: true }).click();
  await expect.poll(onDisk).toContain('data-weight="700"');
  await expect(weights).toHaveText("Bold");
  const bold = await stageInk(page);
  expectAlike(bold, await asPng(request, canvasPath), "bold in the editor");

  await weights.click();
  const slider = menu.getByRole("slider", { name: "Thicken" });
  const weight = menu.getByRole("menuitemradio");
  await page.keyboard.press("End");
  for (const [key, back] of [
    ["ArrowUp", weight.last()],
    ["ArrowDown", weight.first()],
  ] as const) {
    await expect(weight.last()).toHaveClass(/highlighted/);
    await page.keyboard.press("ArrowDown");
    await expect(slider).toBeFocused();
    await page.keyboard.press(key);
    await expect(back).toHaveClass(/highlighted/);
  }
  const track = await slider.boundingBox();
  if (!track) throw new Error("no slider");
  const [start, middle] = [track.x + 4, track.y + track.height / 2];
  await page.mouse.move(start, middle);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width - 4, middle, { steps: 6 });
  await expect(slider).toHaveAttribute("aria-valuetext", "3%");
  await expect.poll(() => heavierThan(bold)).toBe(true);
  expect(await onDisk()).toContain('data-weight="700"');
  await page.mouse.up();
  await expect.poll(onDisk).toContain('data-weight="700 3"');
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(weights).toHaveText("Bold +3%");
  expectAlike(await stageInk(page), await asPng(request, canvasPath), "thickened in the editor");

  await page.locator(".editor-canvas .canvas-stage").focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(onDisk).toContain('data-weight="700"');
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(onDisk).toBe(original);
});

test("saves text typed on an infinite canvas as it goes, the canvas growing with it", async ({ page, request }) => {
  const root = await spaceRoot(request);
  const folder = `canvas-text-${Date.now()}`;
  left = folder;
  const canvasPath = `${folder}/note.canvas.html`;
  const note: CanvasTextLayer = {
    kind: "text",
    name: "One",
    text: "One",
    x: 0,
    y: 0,
    width: 300,
    size: 40,
    lineHeight: 1.25,
    color: "#000000",
    align: "left",
    opacity: 1,
  };
  await put(root, canvasPath, newCanvasHtml({ width: 300, height: 50, infinite: true, layers: [note] }, canvasPath));
  const onDisk = async () => flatTags(await readFile(path.join(root, ...canvasPath.split("/")), "utf8"));
  await page.goto("/");
  await openFolder(page, folder);
  await (await treeRow(page, canvasPath)).click();
  await page.locator(".canvas-box li[data-type='text']").dblclick();
  const typed = page.locator(".canvas-box li.editing");
  await expect(typed).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Two");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Three");

  await expect.poll(onDisk).toContain(">One\nTwo\nThree</li>");
  expect(await onDisk()).toContain('data-width="300" data-height="150" data-extent="infinite"');
  await expect(typed).toBeFocused();
  await expect(typed).toHaveText("One\nTwo\nThree");
  await page.keyboard.press("Escape");
  await expect(typed).toHaveCount(0);
  await showLayers(page);
  await expect(page.locator(".canvas-layer-row").first().locator(".canvas-layer-name")).toHaveText("One");

  // A quarter turn exchanges the infinite canvas's sides, leaving the
  // text's own wrapping width and line count intact.
  await expect(page.getByRole("tabpanel", { name: "Controls" })).toBeVisible();
  const angle = page.getByRole("textbox", { name: "Rotation", exact: true });
  await angle.fill("90");
  await angle.press("Enter");
  await expect.poll(onDisk).toContain('data-width="150" data-height="300" data-extent="infinite"');
  expect(await onDisk()).toMatch(/data-type="text"[^>]*data-width="300"[^>]*>One\nTwo\nThree<\/li>/);
  await page.locator(".canvas-box li[data-type='text']").dblclick();
  await expect(typed).toBeFocused();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Four");
  await expect.poll(onDisk).toContain('data-width="200" data-height="300" data-extent="infinite"');
  await expect(typed).toHaveText("One\nTwo\nThree\nFour");
});

test("scales a text box from its corner, its lines breaking where they did, and rewraps it from its side", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-text-${Date.now()}`;
  left = folder;
  const canvasPath = `${folder}/sale.canvas.html`;
  await put(
    root,
    `${folder}/fonts/DINish-Regular.woff2`,
    await readFile("web/public/fonts/dinish/DINish-Regular.woff2"),
  );
  await put(
    root,
    `${folder}/paper.png`,
    await sharp({ create: { ...SIZE, channels: 3, background: "#ffffff" } })
      .png()
      .toBuffer(),
  );
  const sale = text({ text: "Summer sale on every bottle", font: "fonts/DINish-Regular.woff2", size: 40, width: 300 });
  const layers: CanvasLayer[] = [sale, { name: "Paper", src: "paper.png", x: 0, y: 0, opacity: 1 }];
  await put(root, canvasPath, newCanvasHtml({ ...SIZE, layers }, canvasPath));
  const onDisk = async () => flatTags(await readFile(path.join(root, ...canvasPath.split("/")), "utf8"));
  await page.goto("/");
  const before = await inEditor(page, canvasPath, layers.length);
  expect(before.lines.length).toBeGreaterThan(1);

  // At 100%, half as large again: 40 px to 60, 300 wide to 450.
  await dragHandle(page, "bottom-right", 150);
  await expect.poll(onDisk).toMatch(/data-x="40" data-y="40" data-width="450"[^>]*data-size="60"/);
  const scaled = await stageInk(page);
  expect(scaled.lines.length).toBe(before.lines.length);
  expectAlike(scaled, await asPng(request, canvasPath), "the scaled text in the editor");

  // 350 wide, its size kept, so it takes more lines.
  await dragHandle(page, "right", -100);
  await expect.poll(onDisk).toMatch(/data-x="40" data-y="40" data-width="350"[^>]*data-size="60"/);
  const narrowed = await stageInk(page);
  expect(narrowed.lines.length).toBeGreaterThan(before.lines.length);
  expectAlike(narrowed, await asPng(request, canvasPath), "the rewrapped text in the editor");
});
