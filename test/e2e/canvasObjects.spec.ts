import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import sharp from "sharp";
import {
  type CanvasLayer,
  type CanvasObjectLayer,
  newCanvasHtml,
  parseCanvasFile,
} from "../../src/protocol/canvasFile.ts";
import { DEFAULT_FILM } from "../../src/protocol/canvasFilm.ts";
import { glb } from "../support/glb.ts";
import { expect, test } from "./fixtures.ts";
import { openFolder, treeRow } from "./tree.ts";

// 3D objects on an open canvas. The page draws them live only while they
// change, and the pictures it leaves behind are what everything else shows.
// Test browsers draw 3D in software, so a picture is read for its colors or
// compared with itself, never with a stored one.

type Rgb = readonly [number, number, number];
type Point = readonly [number, number];

const SIDE = 200;
const CENTER: Point = [0.5, 0.5];
// Red as it faces the viewer, blue from behind.
const TWO_SIDED = glb([
  { size: [1, 1, 0.1], at: [0, 0, 0.06], color: [0.8, 0.02, 0.02, 1] },
  { size: [1, 1, 0.1], at: [0, 0, -0.06], color: [0.02, 0.02, 0.8, 1] },
]);
const GREEN_BOX = glb([{ color: [0.02, 0.6, 0.05, 1] }]);

const isRed = ([r, g, b]: Rgb) => r > 90 && r > 2 * Math.max(g, b);
const isBlue = ([r, g, b]: Rgb) => b > 90 && b > 2 * Math.max(r, g);
const isGreen = ([r, g, b]: Rgb) => g > 90 && g > 2 * Math.max(r, b);
const isWhite = (color: Rgb) => Math.min(...color) > 235;

const object = (name: string, fields: Partial<CanvasObjectLayer> = {}): CanvasObjectLayer => ({
  ...{ kind: "object", name, model: "sides.glb", snapshot: "none.png", mark: "none" },
  ...{ x: 0, y: 0, width: SIDE, height: SIDE, opacity: 1, view: { turn: 0, tilt: 0, lens: 50 } },
  ...fields,
});
const WHITE = { kind: "solid", name: "Ground", opacity: 1, color: "#ffffff" } as CanvasLayer;
const look = (fields: object) => ({ kind: "adjustment", name: "Look", opacity: 1, ...fields }) as CanvasLayer;

let left: { folder: string; page: Page } | undefined;

test.afterEach(async ({ request }) => {
  if (!left) return;
  const { folder, page } = left;
  left = undefined;
  // A test with a browser of its own has closed its tab and the browser.
  if (!page.isClosed()) await page.locator(".editor-tab.active .editor-tab-close").click();
  expect((await request.post("/api/space/delete", { data: { path: folder } })).ok()).toBe(true);
});

async function open(page: Page, request: APIRequestContext, layers: CanvasLayer[], files: Record<string, Uint8Array>) {
  const { path: root } = (await (await request.get("/api/space/info")).json()) as { path: string };
  const folder = `objects-${Date.now()}`;
  left = { folder, page };
  const canvasPath = `${folder}/poster.canvas.html`;
  const at = (name: string) => path.join(root, folder, name);
  await mkdir(at(""), { recursive: true });
  for (const [name, bytes] of Object.entries(files)) await writeFile(at(name), bytes);
  await writeFile(at("poster.canvas.html"), newCanvasHtml({ width: SIDE, height: SIDE, layers }, canvasPath));
  await page.goto("/");
  await openFolder(page, folder);
  await (await treeRow(page, canvasPath)).click();
  const box = page.locator(".editor-canvas .canvas-box");
  await expect(box.locator(":scope > li")).toHaveCount(layers.length);
  const view = page.locator(".canvas-view");
  if (!(await view.isVisible()))
    await page.locator("#rail").getByRole("button", { name: "Canvas", exact: true }).click();
  const text = () => readFile(at("poster.canvas.html"), "utf8");
  const objects = async () =>
    (parseCanvasFile(await text())?.layers ?? []).filter((each) => each.kind === "object") as CanvasObjectLayer[];
  return {
    ...{ at, box, canvasPath, text, objects },
    row: (name: string) => view.locator(".canvas-layer-row", { hasText: name }),
    live: page.locator(".editor-canvas canvas.canvas-object-live"),
    // The pictures on disk that the canvas names, by object.
    pictures: async () =>
      Object.fromEntries(
        await Promise.all(
          (await objects()).map(async ({ name, snapshot }) => [
            name,
            (await readFile(at(snapshot))).toString("base64"),
          ]),
        ),
      ) as Record<string, string>,
    undo: async () => {
      await page.locator(".editor-canvas .canvas-stage").focus();
      await page.keyboard.press("ControlOrMeta+z");
    },
  };
}

const solid = (background: string, width = 10, height = 10) =>
  sharp({ create: { width, height, channels: 3, background } })
    .png()
    .toBuffer();

async function sample(png: Buffer, points: readonly Point[] = [CENTER]): Promise<Rgb[]> {
  const { data, info } = await sharp(png)
    .flatten({ background: "#ffffff" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return points.map(([x, y]) => {
    const at = (Math.floor(y * info.height) * info.width + Math.floor(x * info.width)) * info.channels;
    return [data[at], data[at + 1], data[at + 2]] as const;
  });
}

const exported = async (request: APIRequestContext, canvasPath: string): Promise<Buffer> => {
  const picture = await request.get(`/api/canvas/picture?path=${encodeURIComponent(canvasPath)}`);
  expect(picture.status()).toBe(200);
  return picture.body();
};

async function boxOf(element: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await element.boundingBox();
  if (!box) throw new Error("nothing drawn");
  return box;
}

// Presses the ball and pulls it to the right, half a degree for each pixel.
async function pull(page: Page, degrees: number): Promise<void> {
  const ball = await page.locator(".canvas-object-ball").boundingBox();
  if (!ball) throw new Error("no ball to turn");
  const [x, y] = [ball.x + ball.width / 2, ball.y + ball.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + degrees, y);
  await page.mouse.move(x + degrees * 2, y);
}

test("draws an object's picture alike in the editor, from disk and as the canvas's PNG, blended and masked", async ({
  page,
  request,
}) => {
  const half = await sharp(await solid("#000000"))
    .composite([{ input: await solid("#ffffff", 5), left: 0, top: 0 }])
    .png()
    .toBuffer();
  const box = { width: 100, height: 100 };
  const layers = [
    object("Masked", { snapshot: "red.png", ...box, mask: { src: "half.png", x: 0, y: 0, ...box } }),
    object("Multiplied", { snapshot: "red.png", x: 100, ...box, blend: "multiply" }),
    object("Half", { snapshot: "red.png", y: 100, ...box, opacity: 0.5 }),
    { kind: "solid", name: "Ground", opacity: 1, color: "#00ff00" } as CanvasLayer,
  ];
  const canvas = await open(page, request, layers, { "red.png": await solid("#ff0000"), "half.png": half });
  const points: Point[] = [
    [0.12, 0.25],
    [0.38, 0.25],
    [0.75, 0.25],
    [0.25, 0.75],
    [0.75, 0.75],
  ];
  const wanted: Rgb[] = [
    [255, 0, 0],
    [0, 255, 0],
    [0, 0, 0],
    [128, 128, 0],
    [0, 255, 0],
  ];
  const off = (seen: readonly Rgb[]) =>
    seen.filter((color, at) => color.some((channel, n) => Math.abs(channel - wanted[at][n]) > 3)).length;
  await expect.poll(async () => off(await sample(await canvas.box.screenshot(), points))).toBe(0);
  expect(off(await sample(await exported(request, canvas.canvasPath), points))).toBe(0);
  const disk = await page.context().newPage();
  await disk.goto(pathToFileURL(canvas.at("poster.canvas.html")).href);
  await expect.poll(async () => off(await sample(await disk.locator("ol").screenshot(), points))).toBe(0);
  await disk.close();
});

test("adds an object, turns it live, and shows exactly its picture at rest, which Undo and Redo bring back", async ({
  page,
  request,
}) => {
  const canvas = await open(page, request, [WHITE], { "sides.glb": TWO_SIDED });
  await page.getByLabel("Add a layer").click();
  await page.getByRole("menuitem", { name: "3D object…" }).click();
  await page.getByPlaceholder("Search files").fill("sides");
  await page.keyboard.press("Enter");
  await expect(canvas.row("sides")).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await canvas.objects()).length).toBe(1);

  await page.getByLabel("View presets").click();
  await page.getByRole("menuitemradio", { name: "Front" }).click();
  await expect.poll(async () => (await canvas.objects())[0].view.turn).toBe(0);
  const [front] = await canvas.objects();
  const { sides: before } = await canvas.pictures();
  expect(isRed((await sample(await canvas.box.screenshot()))[0])).toBe(true);

  await pull(page, 180);
  await expect(canvas.live.first()).toBeVisible();
  await expect(page.locator(".canvas-object-said")).toHaveText("Turn −180° · Tilt 0°");
  await expect.poll(async () => isBlue((await sample(await canvas.box.screenshot()))[0])).toBe(true);
  expect((await canvas.objects())[0]).toEqual(front);
  await page.mouse.up();
  await expect.poll(async () => (await canvas.objects())[0].view.turn).toBe(-180);
  await expect(canvas.live).toHaveCount(0);
  await expect(page.locator(".canvas-object-said")).toBeHidden();

  // The stage shows the file itself, byte for byte.
  const shown = () =>
    canvas.box
      .locator("img")
      .first()
      .evaluate(async (img: HTMLImageElement) => {
        const bytes = new Uint8Array(await (await fetch(img.src)).arrayBuffer());
        return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
      });
  const { sides: after } = await canvas.pictures();
  expect(await shown()).toBe(after);
  expect(after).not.toBe(before);
  expect(isBlue((await sample(await canvas.box.screenshot()))[0])).toBe(true);
  expect(isBlue((await sample(await exported(request, canvas.canvasPath)))[0])).toBe(true);

  await canvas.undo();
  await expect.poll(async () => (await canvas.objects())[0]).toEqual(front);
  expect((await canvas.pictures()).sides).toBe(before);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(async () => (await canvas.objects())[0].view.turn).toBe(-180);
  expect((await canvas.pictures()).sides).toBe(after);
  // Every other picture went with the save that let go of it.
  const owned = (await readdir(canvas.at("poster.canvas"))).filter((name) => name.endsWith(".png"));
  expect(owned).toEqual([path.basename((await canvas.objects())[0].snapshot)]);
});

test("keeps an object and an image at its own size in their frame through a drag at 150% display scaling", async ({
  playwright,
  request,
  baseURL,
}) => {
  const square = { width: 60, height: 60 };
  const image = { ...square, name: "Image", src: "red.png", x: 0, y: 100, opacity: 1 } as CanvasLayer;
  const layers = [object("Object", { ...square, snapshot: "red.png" }), image, WHITE];
  const files = { "red.png": await solid("#ff0000", 60, 60) };
  // A context's `deviceScaleFactor` lays the page out as at 100%, where both
  // keep up.
  const scaled = await playwright.chromium.launch({
    args: ["--force-device-scale-factor=1.5", "--window-size=1500,940"],
  });
  try {
    const page = await scaled.newPage({ baseURL, viewport: null });
    const canvas = await open(page, request, layers, files);
    for (const name of ["Object", "Image"]) {
      const layer = canvas.box.locator(`:scope > li[data-name="${name}"]`);
      const from = await boxOf(layer);
      const [x, y] = [from.x + from.width / 2, from.y + from.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 90, y + 45, { steps: 3 });
      // The button still held. A step is a canvas pixel, so the pointer may be
      // up to half of one ahead.
      const frame = await boxOf(page.locator(".canvas-selection"));
      expect(Math.hypot(frame.x - from.x - 90, frame.y - from.y - 45)).toBeLessThan(from.width / 60);
      const drawn = await boxOf(layer);
      expect(Math.hypot(drawn.x - frame.x, drawn.y - frame.y), `${name} beside its frame`).toBeLessThan(1);
      await page.mouse.up();
    }
    await page.locator(".editor-tab.active .editor-tab-close").click();
  } finally {
    await scaled.close();
  }
});

test("lights every object at once, and one Undo takes the light and all three pictures back", async ({
  page,
  request,
}) => {
  const third = { width: 60, height: 60 };
  const layers = [
    object("One", third),
    object("Two", { ...third, x: 70, locked: true }),
    object("Three", { ...third, x: 140, hidden: true }),
    WHITE,
  ];
  const canvas = await open(page, request, layers, { "sides.glb": TWO_SIDED });
  await expect(canvas.row("One")).toContainText("Missing picture");
  await canvas.row("One").click();
  await page.getByRole("button", { name: "Redraw" }).click();
  await expect.poll(async () => new Set((await canvas.objects()).map(({ mark }) => mark)).has("none")).toBe(false);
  await expect(canvas.row("Two")).not.toContainText("Missing picture");
  const [text, before] = [await canvas.text(), await canvas.pictures()];

  await page.locator(".settings-select", { hasText: "Studio" }).click();
  await page.getByRole("menuitemradio", { name: "Neon" }).click();
  await expect.poll(canvas.text).toContain('data-light="neon');
  const after = await canvas.pictures();
  for (const name of ["One", "Two", "Three"]) expect(after[name]).not.toBe(before[name]);
  await canvas.undo();
  await expect.poll(canvas.text).toBe(text);
  expect(await canvas.pictures()).toEqual(before);
});

test("keeps an object's picture when its model is replaced, until Redraw", async ({ page, request }) => {
  const canvas = await open(page, request, [object("Box"), WHITE], { "sides.glb": TWO_SIDED });
  await canvas.row("Box").click();
  await page.getByRole("button", { name: "Redraw" }).click();
  await expect.poll(async () => (await canvas.objects())[0].mark).not.toBe("none");
  const [text, before] = [await canvas.text(), await canvas.pictures()];
  const picture = await exported(request, canvas.canvasPath);

  await writeFile(canvas.at("sides.glb"), GREEN_BOX);
  await expect(canvas.row("Box")).toContainText("Out of date", { timeout: 10_000 });
  await expect(page.getByText("This picture is out of date.")).toBeVisible();
  expect(isRed((await sample(await canvas.box.screenshot()))[0])).toBe(true);
  expect((await exported(request, canvas.canvasPath)).equals(picture)).toBe(true);
  expect(await canvas.text()).toBe(text);

  await page.getByRole("button", { name: "Redraw" }).click();
  await expect.poll(async () => isGreen((await sample(await canvas.box.screenshot()))[0])).toBe(true);
  await expect(canvas.row("Box")).not.toContainText("Out of date");
  await expect.poll(canvas.text).not.toBe(text);
  await canvas.undo();
  await expect.poll(canvas.text).toBe(text);
  expect(await canvas.pictures()).toEqual(before);
  await expect(canvas.row("Box")).toContainText("Out of date");
});

const FILM = { filter: "film", film: { ...DEFAULT_FILM, grainOff: true }, opacity: 1 } as const;
const SWAP = [
  "LUT_3D_SIZE 2",
  ...[0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${b} ${g} ${r}`))),
  "",
].join("\n");
const LEFT: Point = [0.35, 0.5];
const RIGHT: Point = [0.65, 0.5];

for (const { name, layers, swapped, masked } of [
  { name: "a Film of its own", layers: [object("Box", { adjustments: [FILM] }), WHITE] },
  { name: "a Film layer above it", layers: [look(FILM), object("Box"), WHITE] },
  {
    name: "a LUT layer above it",
    layers: [look({ filter: "lut", lut: "swap.cube" }), object("Box"), WHITE],
    swapped: true,
  },
  {
    name: "a mask",
    layers: [object("Box", { mask: { src: "half.png", x: 0, y: 0, width: SIDE, height: SIDE } }), WHITE],
    masked: true,
  },
]) {
  test(`shows an object through ${name} as it turns, and the same once it is drawn`, async ({ page, request }) => {
    const half = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#000000" } })
      .composite([
        {
          input: { create: { width: 5, height: 10, channels: 3, background: "#ffffff" } },
          left: 0,
          top: 0,
        },
      ])
      .png()
      .toBuffer();
    const canvas = await open(page, request, layers, {
      "sides.glb": TWO_SIDED,
      "swap.cube": Buffer.from(SWAP),
      "half.png": half,
    });
    const [front, back] = swapped ? [isBlue, isRed] : [isRed, isBlue];
    const seen = async () => {
      const [left, right] = await sample(await canvas.box.screenshot(), [LEFT, RIGHT]);
      const say = (color: Rgb) =>
        front(color) ? "front" : back(color) ? "back" : isWhite(color) ? "ground" : color.join();
      return [say(left), say(right)];
    };
    await canvas.row("Box").click();
    await page.getByRole("button", { name: "Redraw" }).click();
    await expect.poll(seen).toEqual(["front", masked ? "ground" : "front"]);
    await pull(page, 180);
    // The button still held, so what shows is the live drawing.
    await expect.poll(seen).toEqual(["back", masked ? "ground" : "back"]);
    await page.mouse.up();
    await expect.poll(async () => (await canvas.objects())[0].view.turn).toBe(-180);
    await expect(canvas.live).toHaveCount(0);
    await expect.poll(seen).toEqual(["back", masked ? "ground" : "back"]);
  });
}

test("converts an object to an image without a pixel changing, which the Brush then paints on", async ({
  page,
  request,
}) => {
  await page.addInitScript(() => {
    const brush = { size: 40, hardness: 100, opacity: 100, pressure: true, color: "#00ff00" };
    localStorage.setItem("pragma:canvas-brush", JSON.stringify(brush));
  });
  const canvas = await open(page, request, [object("Box"), WHITE], { "sides.glb": TWO_SIDED });
  await canvas.row("Box").click();
  await page.getByRole("button", { name: "Redraw" }).click();
  await expect.poll(async () => (await canvas.objects())[0].mark).not.toBe("none");
  const before = await exported(request, canvas.canvasPath);

  await canvas.row("Box").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Convert to image" }).click();
  await expect.poll(canvas.objects).toEqual([]);
  expect((await exported(request, canvas.canvasPath)).equals(before)).toBe(true);
  await expect(page.locator(".canvas-object-ball")).toBeHidden();

  await page.locator(".editor-canvas .canvas-stage").focus();
  await page.keyboard.press("b");
  const at = await canvas.box.boundingBox();
  if (!at) throw new Error("no canvas box");
  await page.mouse.move(at.x + at.width * 0.4, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.move(at.x + at.width * 0.6, at.y + at.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => isGreen((await sample(await exported(request, canvas.canvasPath)))[0])).toBe(true);
  expect(parseCanvasFile(await canvas.text())?.layers.map((layer) => layer.name)).toEqual(["Box", "Ground"]);
});
