import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import sharp from "sharp";
import type { ExtrudedLayer } from "../../src/protocol/canvasExtrusion.ts";
import {
  type CanvasImageLayer,
  type CanvasLayer,
  type CanvasObjectLayer,
  type CanvasShapeLayer,
  type CanvasTextLayer,
  newCanvasHtml,
  parseCanvasFile,
} from "../../src/protocol/canvasFile.ts";
import { DEFAULT_FILM } from "../../src/protocol/canvasFilm.ts";
import { parseGradient } from "../../src/protocol/canvasGradient.ts";
import { LOGO_COLORS } from "../../web/lib/logoColors.ts";
import { EXTRUSION } from "../support/extrusion.ts";
import { glb } from "../support/glb.ts";
import { expect, test } from "./fixtures.ts";
import { openFolder, treeRow } from "./tree.ts";

// Pixel view shows the saved pictures, even on a screen that needs more detail.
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
const colorName = (color: Rgb) =>
  isRed(color) ? "red" : isBlue(color) ? "blue" : isGreen(color) ? "green" : isWhite(color) ? "ground" : "other";

const object = (name: string, fields: Partial<CanvasObjectLayer> = {}): CanvasObjectLayer => ({
  ...{ kind: "object", name, model: "sides.glb", snapshot: "none.png", mark: "none" },
  ...{ x: 0, y: 0, width: SIDE, height: SIDE, opacity: 1, view: { turn: 0, tilt: 0, lens: 50 } },
  ...fields,
});
const text = (name: string, fields: Partial<CanvasTextLayer> = {}): CanvasTextLayer => ({
  ...{ kind: "text", name, text: name, font: "letters.woff2", x: 0, y: 0, size: 40, lineHeight: 1 },
  ...{ color: "#cc0505", align: "center", opacity: 1 },
  ...fields,
});
const image = (name: string, fields: Partial<CanvasImageLayer> = {}): CanvasImageLayer => ({
  ...{ name, src: `${name.toLowerCase()}.png`, x: 0, y: 0, opacity: 1 },
  ...fields,
});
const shape = (name: string, fields: Partial<CanvasShapeLayer>): CanvasShapeLayer => ({
  ...{ kind: "shape", name, shape: "ellipse", x: 50, y: 50, width: 100, height: 100, color: "#cc0505", opacity: 1 },
  ...fields,
});
const WHITE = { kind: "solid", name: "Ground", opacity: 1, color: "#ffffff" } as CanvasLayer;
const look = (fields: object) => ({ kind: "adjustment", name: "Look", opacity: 1, ...fields }) as CanvasLayer;

let left: { folder: string; tab: Locator } | undefined;

async function closeCanvas() {
  const tab = left?.tab;
  if (!tab || tab.page().isClosed() || !(await tab.count())) return;
  await tab.locator(".editor-tab-close").click();
  // Closing flushes pending snapshots, which still need the folder.
  await tab.waitFor({ state: "detached" });
}

test.afterEach(async ({ request }) => {
  if (!left) return;
  await closeCanvas();
  const { folder } = left;
  left = undefined;
  expect((await request.post("/api/space/delete", { data: { path: folder } })).ok()).toBe(true);
});

async function open(page: Page, request: APIRequestContext, layers: CanvasLayer[], files: Record<string, Uint8Array>) {
  const { path: root } = (await (await request.get("/api/space/info")).json()) as { path: string };
  const folder = `objects-${Date.now()}`;
  const canvasPath = `${folder}/poster.canvas.html`;
  left = { folder, tab: page.locator(`.editor-tab[data-tooltip="${canvasPath}"]`) };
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
    solids: async () =>
      Object.fromEntries(
        (parseCanvasFile(await text())?.layers ?? []).flatMap((each) =>
          "extrusion" in each && each.extrusion ? [[each.name, each as ExtrudedLayer]] : [],
        ),
      ),
    row: (name: string) => view.locator(".canvas-layer-row", { hasText: name }),
    async extrude(name: string) {
      // On its name: the row's middle is a button.
      await view.locator(".canvas-layer-name").getByText(name, { exact: true }).click({ button: "right" });
      await page.locator(".context-menu .has-submenu", { hasText: "Add Effect" }).hover();
      await page.getByRole("menuitem", { name: "3D", exact: true }).click();
      await expect(page.locator("#inspector-controls .canvas-extrusion")).toBeVisible({ timeout: 15_000 });
    },
    async enter(name: string, value: string) {
      const field = page.locator("#inspector-controls").getByRole("textbox", { name, exact: true });
      await field.fill(value);
      await field.press("Enter");
    },
    async look(name: string) {
      await page.getByLabel("View presets").click();
      await page.getByRole("menuitemradio", { name }).click();
    },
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
  } finally {
    await closeCanvas().finally(() => scaled.close());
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

function lightFields(page: Page) {
  const light = page.getByRole("button", { name: "Light enabled", exact: true });
  const section = page.locator("#inspector-controls .canvas-section").filter({ has: light });
  const last = section.locator(".canvas-section-body > :last-child");
  return { light, last, shine: last.getByRole("textbox", { name: "Shine" }) };
}

async function sharedModel(
  page: Page,
  request: APIRequestContext,
  model: Uint8Array,
  first: Partial<CanvasObjectLayer>,
) {
  const box = { width: 100, height: 100, y: 50 };
  const layers = [object("One", { ...box, ...first }), object("Two", { ...box, x: 100 }), WHITE];
  const canvas = await open(page, request, layers, { "sides.glb": model });
  await zoomTo(page, 100);
  await canvas.row("One").click();
  await page.getByRole("button", { name: "Redraw" }).click();
  await expect.poll(async () => (await canvas.objects()).every(({ mark }) => mark !== "none")).toBe(true);
  const colors = (png: Buffer) =>
    sample(png, [
      [0.25, 0.5],
      [0.75, 0.5],
    ]);
  const picture = async () => colors(await exported(request, canvas.canvasPath));
  return { canvas, colors, picture, ...lightFields(page) };
}

test("hiding Light shows a model's base color and texture independently on each layer", async ({ page, request }) => {
  const texture = await solid("#ff4080");
  const model = glb([{ texture, color: [0.5, 1, 1, 1], metallic: 0.8, roughness: 0.1 }]);
  const { canvas, colors, picture, light, shine } = await sharedModel(page, request, model, { unlit: true });
  await expect(shine).toBeDisabled();
  const [base, lit] = await picture();
  // The model halves the texture's red in linear space, giving 188 in sRGB.
  expect(base).toEqual([188, 64, 128]);
  expect(lit).not.toEqual(base);

  await light.click();
  await expect.poll(async () => (await canvas.objects())[0].unlit).toBeUndefined();
  await expect(shine).toBeEnabled();
  expect(await picture()).toEqual([lit, lit]);
  await light.click();
  await expect.poll(canvas.text).toContain('data-shading="unlit"');
  await expect(canvas.live).toHaveCount(0);
  await expect.poll(async () => colors(await canvas.box.screenshot())).toEqual([base, lit]);
  expect(await picture()).toEqual([base, lit]);
  const disk = await page.context().newPage();
  await disk.goto(pathToFileURL(canvas.at("poster.canvas.html")).href);
  await expect.poll(async () => colors(await disk.locator("ol").screenshot())).toEqual([base, lit]);
  await disk.close();
});

test("Shine changes one copy of a model under global light and resets to its own material", async ({
  page,
  request,
}) => {
  const model = glb([{ color: [0.8, 0.1, 0.3, 1], metallic: 0.7, roughness: 0.5 }]);
  const { canvas, colors, picture, light, last, shine } = await sharedModel(page, request, model, {});
  const slider = last.getByRole("slider", { name: "Shine" });
  await expect(last).toHaveClass(/\bcentered\b/);
  await expect(slider).toHaveAttribute("min", "-100");
  await expect(slider).toHaveAttribute("max", "100");
  await expect(shine).toHaveValue("0%");
  const before = await picture();
  expect(before[0]).toEqual(before[1]);

  const change = async (value: number) => {
    await canvas.enter("Shine", String(value));
    await expect.poll(canvas.text).toContain(`data-shading="lit ${value}"`);
    const changed = await picture();
    expect(changed[0]).not.toEqual(before[0]);
    expect(changed[1]).toEqual(before[1]);
    await expect.poll(async () => colors(await canvas.box.screenshot())).toEqual(changed);
    return changed[0];
  };
  const glossy = await change(80);
  expect(await change(-80)).not.toEqual(glossy);
  await expect(page.getByRole("switch", { name: "Global light" })).toBeChecked();
  await light.click();
  await expect.poll(canvas.text).toContain('data-shading="unlit -80"');
  await expect(shine).toBeDisabled();
  await light.click();
  await expect.poll(canvas.text).toContain('data-shading="lit -80"');
  await expect(slider).toHaveValue("-80");
  await last.locator(".field-mark").dblclick();
  await expect.poll(canvas.text).not.toContain("data-shading");
  await expect(shine).toHaveValue("0%");
  expect(await picture()).toEqual(before);
});

test("keeps an object's picture when its model is replaced, until Redraw", async ({ page, request }) => {
  const canvas = await open(page, request, [object("Box"), WHITE], { "sides.glb": TWO_SIDED });
  await canvas.row("Box").click();
  await page.getByRole("button", { name: "Redraw" }).click();
  await expect.poll(async () => (await canvas.objects())[0].mark).not.toBe("none");
  const [text, before] = [await canvas.text(), await canvas.pictures()];
  const picture = await exported(request, canvas.canvasPath);
  await zoomTo(page, 200);
  const detail = canvas.box.locator(".canvas-object-detail");
  await expect(detail).toHaveCount(1);

  await writeFile(canvas.at("sides.glb"), GREEN_BOX);
  await expect(canvas.row("Box")).toContainText("Out of date", { timeout: 10_000 });
  await expect(detail).toHaveCount(0);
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

test("draws text, images and shapes in 3D alike in the editor, from disk, as a PNG and in a download", async ({
  page,
  request,
}, testInfo) => {
  const red = { snapshot: "red.png", box: { left: -10, top: -10, width: 100, height: 100 } };
  const layers = [
    text("Masked", {
      ...{ x: 10, y: 10, extrusion: { ...EXTRUSION, ...red } },
      mask: { src: "half.png", x: 0, y: 0, width: 100, height: 100 },
    }),
    image("Gone", {
      ...{ x: 110, y: 10, width: 80, height: 80, blend: "multiply" },
      extrusion: { ...EXTRUSION, ...red, unlit: true },
    }),
    // 20 × 20 flat, its picture a band across that a quarter turn stands up.
    text("Turned", {
      ...{ x: 40, y: 140, rotation: 90, opacity: 0.5 },
      extrusion: { ...EXTRUSION, ...red, box: { left: -40, top: -10, width: 100, height: 40 } },
    }),
    // The stroke is in the snapshot. It must not spread past it a second time.
    shape("Disc", {
      ...{ x: 170, y: 170, width: 20, height: 20, color: "#00ff00" },
      stroke: { position: "outside", color: "#000000", width: 6 },
      extrusion: { ...EXTRUSION, ...red, box: { left: -10, top: -10, width: 40, height: 40 } },
    }),
    image("Flat", { ...{ x: 100, y: 100 }, extrusion: { ...EXTRUSION, ...red, hidden: true } }),
    { kind: "solid", name: "Ground", opacity: 1, color: "#00ff00" } as CanvasLayer,
  ];
  const half = await sharp(await solid("#000000"))
    .composite([{ input: await solid("#ffffff", 5), left: 0, top: 0 }])
    .png()
    .toBuffer();
  const files = { "red.png": await solid("#ff0000"), "half.png": half, "flat.png": await solid("#0000ff", 100, 100) };
  const canvas = await open(page, request, layers, files);
  const wanted: { at: Point; color: Rgb }[] = [
    { at: [0.12, 0.25], color: [255, 0, 0] },
    { at: [0.38, 0.25], color: [0, 255, 0] },
    { at: [0.75, 0.25], color: [0, 0, 0] },
    { at: [0.25, 0.54], color: [128, 128, 0] },
    { at: [0.25, 0.96], color: [128, 128, 0] },
    { at: [0.05, 0.75], color: [0, 255, 0] },
    { at: [0.75, 0.75], color: [0, 0, 255] },
    { at: [0.78, 0.9], color: [0, 0, 255] },
    { at: [0.82, 0.9], color: [255, 0, 0] },
    { at: [0.9, 0.9], color: [255, 0, 0] },
  ];
  const points = wanted.map(({ at }) => at);
  const off = async (png: Buffer) =>
    (await sample(png, points)).flatMap((color, n) =>
      color.some((channel, c) => Math.abs(channel - wanted[n].color[c]) > 3) ? [`${points[n]}: ${color}`] : [],
    );
  await expect.poll(async () => off(await canvas.box.screenshot())).toEqual([]);
  expect(await off(await exported(request, canvas.canvasPath))).toEqual([]);
  // Alone, a download shows the pictures it holds.
  const download = await request.get(`/api/file/download?path=${encodeURIComponent(canvas.canvasPath)}`);
  const alone = testInfo.outputPath("poster.canvas.html");
  await writeFile(alone, await download.body());
  for (const file of [canvas.at("poster.canvas.html"), alone]) {
    const disk = await page.context().newPage();
    await disk.goto(pathToFileURL(file).href);
    await expect.poll(async () => off(await disk.locator("ol").screenshot())).toEqual([]);
    await disk.close();
  }
});

// Which of a grid of points over a picture are drawn in red, row by row.
const GRID = 40;
async function inkOf(png: Buffer): Promise<boolean[][]> {
  const steps = Array.from({ length: GRID }, (_, at) => (at + 0.5) / GRID);
  const seen = await sample(
    png,
    steps.flatMap((y) => steps.map((x): Point => [x, y])),
  );
  return steps.map((_, row) =>
    seen.slice(row * GRID, (row + 1) * GRID).map(([r, g, b]) => r > 60 && r > 2 * Math.max(g, b)),
  );
}
// The points at which two of them differ, as a share of those drawn.
function apart(one: boolean[][], other: boolean[][]): number {
  const drawn = one.flat().filter(Boolean).length;
  return one.flat().filter((each, at) => each !== other.flat()[at]).length / drawn;
}

const LETTERS = path.resolve("web/public/fonts/dinish/DINish-Regular.woff2");

async function zoomTo(page: Page, percent: number) {
  const field = page.locator(".editor-canvas").getByRole("textbox", { name: "Zoom", exact: true });
  await field.fill(String(percent));
  await field.press("Enter");
  await expect(page.locator(".editor-canvas .canvas-viewport")).toHaveCSS("--canvas-zoom", String(percent / 100));
}

for (const ratio of [1.25, 1.5]) {
  test.describe(`3D with ${100 * ratio}% display scaling`, () => {
    test.use({ deviceScaleFactor: ratio });
    test("draws finer than a document pixel at 100% and holds the model in position", async ({ page, request }) => {
      const canvas = await open(page, request, [object("Box"), WHITE], { "sides.glb": TWO_SIDED });
      await zoomTo(page, 100);
      await canvas.row("Box").click();
      await page.getByRole("button", { name: "Redraw" }).click();
      const detail = canvas.box.locator(".canvas-object-detail");
      await expect(detail).toHaveAttribute("width", String(SIDE * ratio));
      const shot = async () => inkOf(await canvas.box.screenshot());
      const vector = await shot();
      expect(vector.flat().filter(Boolean).length).toBeGreaterThan(200);
      const pixel = page.getByRole("button", { name: "Pixel view" });
      await pixel.click();
      await expect(page.locator(".canvas-proof")).toBeVisible();
      await expect(detail).toHaveCount(0);
      expect(apart(vector, await shot())).toBeLessThan(0.05);
      await pull(page, 30);
      await expect(canvas.box.locator(".canvas-object-live")).toHaveAttribute("width", String(SIDE));
      await page.mouse.up();
      await expect(page.locator(".canvas-proof")).toBeVisible();
      await pixel.click();
      await expect(detail).toHaveAttribute("width", String(SIDE * ratio));
    });
  });
}

test("Vector view refines visible models, text, shapes and images without changing the saved drawing", async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  const extrusion = { ...EXTRUSION, depth: 12 };
  const mask = { src: "white.png", x: 0, y: 0, width: SIDE, height: SIDE };
  const layers = [
    object("Box", { rotation: 12, mask }),
    text("tag line", { text: "Just Do It!", x: 10, y: 86, size: 28, width: 180, extrusion }),
    shape("Curve", {
      shape: "path",
      path: "M-15 20 C125 0 -15 100 115 80",
      color: "none",
      stroke: { position: "center", color: "#2266ff", width: 14 },
      extrusion,
    }),
    image("Photo", { x: 40, y: 40, width: 120, height: 120, extrusion }),
    WHITE,
  ];
  const canvas = await open(page, request, layers, {
    "sides.glb": TWO_SIDED,
    "white.png": await solid("#ffffff"),
    "photo.png": await solid("#089914", 120, 120),
    "letters.woff2": await readFile(LETTERS),
  });
  await canvas.row("Box").click();
  const [write] = await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "PUT" &&
        url.pathname === "/api/file" &&
        url.searchParams.get("path") === canvas.canvasPath
      );
    }),
    page.getByRole("button", { name: "Redraw" }).click(),
  ]);
  expect(write.status()).toBe(200);
  expect((await canvas.objects())[0].mark).not.toBe("none");
  const source = await canvas.text();
  const files = () => readdir(canvas.at("poster.canvas"));
  const saved = await files();
  const details = canvas.box.locator("canvas.canvas-object-detail");
  const pixel = page.getByRole("button", { name: "Pixel view" });
  await zoomTo(page, 100);
  await expect(details).toHaveCount(0);
  await zoomTo(page, 400);
  await expect(details).toHaveCount(4);
  const sharp = () =>
    details.evaluateAll((all: HTMLCanvasElement[]) =>
      all.map((each) => Math.round(each.width / Number.parseFloat(each.style.width))),
    );
  expect(await sharp()).toEqual([4, 4, 4, 4]);
  const frame = page.locator(".canvas-selection");
  const at = await boxOf(frame);
  const letter = canvas.box.locator('li[data-name="tag line"]');
  const before = await boxOf(letter);
  const view = page.locator(".canvas-proof");
  await pixel.click();
  await expect(view).toBeVisible();
  await expect(details).toHaveCount(0);
  expect(await boxOf(frame)).toEqual(at);
  expect(await boxOf(letter)).toEqual(before);
  await pixel.click();
  await expect(view).toHaveCount(0);
  await expect(details).toHaveCount(4);
  await zoomTo(page, 1600);
  await expect.poll(sharp).toEqual([16, 16, 16, 16]);
  const visible = await details.first().evaluate((c: HTMLCanvasElement) => ({ width: c.width, height: c.height }));
  expect(visible.width).toBeLessThan(SIDE * 16);
  expect(visible.height).toBeLessThan(SIDE * 16);
  expect(await canvas.text()).toBe(source);
  expect(await files()).toEqual(saved);
  await canvas.undo();
  await expect.poll(async () => (await canvas.objects())[0].mark).toBe("none");
  await expect(details).toHaveCount(0);
});

test("makes a text's letters solid where they lay flat, mirrored from behind, and typed anew on the stage", async ({
  page,
  request,
}) => {
  const layers = [text("L", { width: SIDE, size: 220, y: -20 }), WHITE];
  const canvas = await open(page, request, layers, { "letters.woff2": await readFile(LETTERS) });
  const stage = async () => inkOf(await canvas.box.screenshot());
  const letter = canvas.box.locator(':scope > li[data-name="L"]');
  await expect(letter.locator('img.canvas-text-ink[alt="L"]')).toBeVisible();
  const [flat, original] = [await stage(), await canvas.text()];
  expect(flat.flat().filter(Boolean).length).toBeGreaterThan(40);

  await canvas.extrude("L");
  await expect.poll(async () => (await canvas.solids()).L?.extrusion.view.turn).toBe(-32);
  expect(apart(flat, await stage())).toBeGreaterThan(0.2);
  // So thin that from the front its sides don't count.
  await canvas.enter("Depth", "4");
  await canvas.look("Front");
  await expect.poll(async () => (await canvas.solids()).L.extrusion.view.turn).toBe(0);
  await expect(canvas.live).toHaveCount(0);
  await expect.poll(async () => apart(flat, await stage())).toBeLessThan(0.1);
  expect(apart(await stage(), await inkOf(await exported(request, canvas.canvasPath)))).toBeLessThan(0.05);

  await pull(page, 180);
  await expect(canvas.live.first()).toBeVisible();
  const behind = flat.map((row) => row.toReversed());
  await expect.poll(async () => apart(behind, await stage())).toBeLessThan(0.1);
  await page.mouse.up();
  await expect.poll(async () => (await canvas.solids()).L.extrusion.view.turn).toBe(-180);
  await expect(canvas.live).toHaveCount(0);
  await expect.poll(async () => apart(behind, await stage())).toBeLessThan(0.1);

  const { snapshot } = (await canvas.solids()).L.extrusion;
  await letter.dblclick();
  await expect(letter).toHaveText("L");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("I");
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await canvas.solids()).I?.extrusion.snapshot ?? snapshot).not.toBe(snapshot);
  const edited = canvas.box.locator(':scope > li[data-name="I"]');
  const picture = edited.locator("img:not(.canvas-text-ink)");
  await expect(picture).toBeVisible();
  expect(await canvas.text()).toContain(">I</li>");

  await page.locator("#inspector-controls").getByRole("button", { name: "Hide 3D" }).click();
  await expect(picture).toHaveCount(0);
  await expect(edited.locator('img.canvas-text-ink[alt="I"]')).toBeVisible();
  await expect(page.locator(".canvas-object-ball")).toBeHidden();
  await expect.poll(async () => (await canvas.solids()).I.extrusion.hidden).toBe(true);
  expect(apart(await stage(), await inkOf(await exported(request, canvas.canvasPath)))).toBeLessThan(0.05);
  for (let step = 0; step < 6; step++) await canvas.undo();
  await expect.poll(canvas.text).toBe(original);
  expect(await readdir(canvas.at(""))).toEqual(["letters.woff2", "poster.canvas.html"]);
});

test("makes thickened letters solid as heavy as they lay flat", async ({ page, request }) => {
  const heavy = text("S", { width: SIDE, size: 220, y: -20, weight: 700, thicken: 3 });
  const canvas = await open(page, request, [heavy, WHITE], { "letters.woff2": await readFile(LETTERS) });
  const stage = async () => inkOf(await canvas.box.screenshot());
  await expect(canvas.box.locator(':scope > li[data-name="S"] img')).toBeVisible();
  const flat = await stage();
  const plain = `${path.dirname(canvas.canvasPath)}/plain.canvas.html`;
  const layers = [{ ...heavy, thicken: undefined }, WHITE];
  await writeFile(canvas.at("plain.canvas.html"), newCanvasHtml({ width: SIDE, height: SIDE, layers }, plain));
  expect(apart(flat, await inkOf(await exported(request, plain)))).toBeGreaterThan(0.2);

  await canvas.extrude("S");
  await canvas.enter("Depth", "4");
  await canvas.look("Front");
  await expect.poll(async () => (await canvas.solids()).S?.extrusion.view.turn).toBe(0);
  await expect(canvas.live).toHaveCount(0);
  await expect.poll(async () => apart(flat, await stage())).toBeLessThan(0.1);
  expect(apart(flat, await inkOf(await exported(request, canvas.canvasPath)))).toBeLessThan(0.1);
});

test("makes a shape's gradient and stroke solid and redraws the snapshot as its stroke changes", async ({
  page,
  request,
}) => {
  const disc = shape("Disc", {
    gradient: parseGradient("linear 0 50 100 50, #ff0000 1 50, #00ff00 1 50"),
    stroke: { position: "outside", color: "#0000ff", width: 16 },
  });
  const canvas = await open(page, request, [disc, WHITE], {});
  const item = canvas.box.locator('li[data-name="Disc"]');
  const controls = page.locator("#inspector-controls");
  const points: Point[] = [LEFT, RIGHT, [0.2, 0.5], [0.12, 0.5]];
  const colors = async (png: Buffer) => (await sample(png, points)).map(colorName);
  const stage = async () => colors(await canvas.box.screenshot());
  const thin = ["red", "green", "blue", "ground"];
  const thick = ["red", "green", "blue", "blue"];
  await expect.poll(stage).toEqual(thin);
  await canvas.extrude("Disc");
  await canvas.enter("Depth", "4");
  await canvas.look("Front");
  await expect.poll(async () => (await canvas.solids()).Disc?.extrusion.view.turn).toBe(0);
  await expect(item.locator("img")).toBeVisible();
  await expect.poll(stage).toEqual(thin);
  const before = (await canvas.solids()).Disc;
  await canvas.enter("Stroke width", "32");
  await expect.poll(async () => (await canvas.solids()).Disc.extrusion.snapshot).not.toBe(before.extrusion.snapshot);
  await expect.poll(stage).toEqual(thick);
  expect(await colors(await exported(request, canvas.canvasPath))).toEqual(thick);
  const after = (await canvas.solids()).Disc;
  expect(after.extrusion.mark).not.toBe(before.extrusion.mark);
  await canvas.undo();
  await expect.poll(async () => (await canvas.solids()).Disc).toEqual(before);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(async () => (await canvas.solids()).Disc).toEqual(after);

  await controls.getByRole("button", { name: "Hide 3D" }).click();
  await expect(item.locator("svg")).toBeVisible();
  await expect.poll(async () => (await canvas.solids()).Disc.extrusion.hidden).toBe(true);
  await controls.getByRole("button", { name: "Show 3D" }).click();
  await expect(item.locator("img")).toBeVisible();
  await expect.poll(async () => (await canvas.solids()).Disc.extrusion.hidden).toBeUndefined();
  await canvas.row("Disc").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
  await canvas.row("Disc 2").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Lock", exact: true }).click();
  await expect.poll(async () => (await canvas.solids())["Disc 2"]?.locked).toBe(true);
  await page.reload();
  await expect(canvas.box.locator("li img")).toHaveCount(2);
  await expect.poll(stage).toEqual(thick);
  await canvas.row("Disc 2").click();
  await expect(controls.getByRole("textbox", { name: "Depth", exact: true })).toBeDisabled();
  await expect(controls.getByRole("textbox", { name: "Stroke width" })).toBeDisabled();
});

test("increasing Depth keeps the front in place and extends the sides behind it", async ({ page, request }) => {
  const extrusion = { ...EXTRUSION, bevel: 0, depthColor: "#00ff00", groundShadow: undefined };
  const canvas = await open(page, request, [shape("Block", { shape: "rectangle", extrusion }), WHITE], {});
  await canvas.row("Block").click();
  const draw = async (depth: number) => {
    await canvas.enter("Depth", String(depth));
    await expect.poll(async () => (await canvas.solids()).Block.extrusion.depth).toBe(depth);
    await expect(canvas.live).toHaveCount(0);
    return canvas.box.screenshot();
  };
  const shallow = await draw(12);
  const front = await inkOf(shallow);
  expect(front.flat().filter(Boolean).length).toBeGreaterThan(200);
  const side = async (png: Buffer) => colorName((await sample(png, [[0.83, 0.5]]))[0]);
  expect(await side(shallow)).toBe("ground");

  for (const picture of [await draw(120), await exported(request, canvas.canvasPath)]) {
    expect(apart(front, await inkOf(picture))).toBeLessThan(0.05);
    expect(await side(picture)).toBe("green");
  }
});

test("hiding Light keeps the original colors of the face, bevel and sides in 3D", async ({ page, request }) => {
  const extrusion = { ...EXTRUSION, depth: 120, bevel: 12, bevelColor: "#ffbf00", depthColor: "#40d0ff" };
  const block = shape("Block", { shape: "rectangle", color: "#ff4080", extrusion });
  const canvas = await open(page, request, [block, WHITE], {});
  await canvas.row("Block").click();
  const controls = page.locator("#inspector-controls");
  const { light, shine } = lightFields(page);
  const colors = (png: Buffer) => sample(png, [CENTER, [0.72, 0.5], [0.83, 0.5]]);
  const original = [
    [255, 64, 128],
    [255, 191, 0],
    [64, 208, 255],
  ];

  await light.click();
  await expect.poll(async () => (await canvas.solids()).Block.extrusion.unlit).toBe(true);
  await expect(shine).toBeDisabled();
  await expect(canvas.live).toHaveCount(0);
  await expect.poll(async () => colors(await canvas.box.screenshot())).toEqual(original);
  const withShadow = await exported(request, canvas.canvasPath);
  expect(await colors(withShadow)).toEqual(original);
  const ground = async (png: Buffer) => isWhite((await sample(png, [[0.95, 0.6]]))[0]);
  expect(await ground(withShadow)).toBe(false);
  await controls.getByRole("button", { name: "Ground shadow enabled" }).click();
  await expect.poll(async () => (await canvas.solids()).Block.extrusion.groundShadow?.hidden).toBe(true);
  const withoutShadow = await exported(request, canvas.canvasPath);
  expect(await ground(withoutShadow)).toBe(true);
  expect(await colors(withoutShadow)).toEqual(original);

  await light.click();
  await expect.poll(async () => (await canvas.solids()).Block.extrusion.unlit).toBeUndefined();
  await expect(shine).toBeEnabled();
  expect(await colors(await exported(request, canvas.canvasPath))).not.toEqual(original);
});

test("makes an image a box whose sides carry on its edge, or a plate cut to what it shows", async ({
  page,
  request,
}) => {
  const photo = await sharp(await solid("#cc0505", 80, 80))
    .composite([{ input: await solid("#0505cc", 40, 80), left: 40, top: 0 }])
    .png()
    .toBuffer();
  const disc = await sharp(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><circle cx="40" cy="40" r="38" fill="#089914"/></svg>',
    ),
  )
    .png()
    .toBuffer();
  const layers = [image("Photo", { x: 10, y: 60 }), image("Disc", { x: 110, y: 60 }), WHITE];
  const canvas = await open(page, request, layers, { "photo.png": photo, "disc.png": disc });
  const colors = async (points: readonly Point[]) =>
    (await sample(await canvas.box.screenshot(), points)).map(colorName);
  const middles = (x: number, y = 0.5): Point[] => [
    [x - 0.1, y],
    [x + 0.1, y],
  ];

  await canvas.extrude("Disc");
  await canvas.look("Front");
  // Its corner stays clear, where a box would show.
  const middle: Point = [0.75, 0.5];
  const corner: Point = [0.57, 0.32];
  await expect.poll(() => colors([middle, corner])).toEqual(["green", "ground"]);

  await canvas.extrude("Photo");
  await canvas.enter("Depth", "80");
  await canvas.look("Top");
  // From above the sides extend upward from the center, across the selection's top edge.
  const top = middles(0.25, 0.35);
  await expect.poll(() => colors(top)).toEqual(["red", "blue"]);
  await page.getByRole("button", { name: "Depth color: none" }).click();
  await page.locator(".color-picker").getByRole("button", { name: "Green", exact: true }).click();
  await expect.poll(async () => (await canvas.solids()).Photo.extrusion.depthColor).toBe(LOGO_COLORS.green);
  await expect(canvas.live).toHaveCount(0);
  await expect.poll(async () => new Set(await colors(top)).size).toBe(1);

  // One drawn from another file keeps its picture till it is asked for anew.
  await canvas.look("Front");
  await expect.poll(() => colors(middles(0.25))).toEqual(["red", "blue"]);
  await writeFile(canvas.at("photo.png"), await solid("#089914", 80, 80));
  await expect(canvas.row("Photo")).toContainText("Out of date", { timeout: 10_000 });
  await expect(page.getByText("This 3D picture is out of date.")).toBeVisible();
  expect(await colors(middles(0.25))).toEqual(["red", "blue"]);
  await page.getByRole("button", { name: "Redraw" }).click();
  await expect.poll(() => colors(middles(0.25))).toEqual(["green", "green"]);
  await expect(canvas.row("Photo")).not.toContainText("Out of date");
});

test("closing a stroke-only path adds its last segment to the 3D picture", async ({ page, request }) => {
  const corner = shape("Corner", {
    shape: "path",
    path: "M0 0 L100 0 L100 100",
    color: "none",
    stroke: { position: "center", color: "#cc0505", width: 14 },
  });
  const canvas = await open(page, request, [corner, WHITE], {});
  await canvas.extrude("Corner");
  await canvas.look("Front");
  await expect.poll(async () => (await canvas.solids()).Corner?.extrusion.view.turn).toBe(0);
  const before = (await canvas.solids()).Corner.extrusion;
  const crosses = async (png: Buffer) => isRed((await sample(png))[0]);
  expect(await crosses(await exported(request, canvas.canvasPath))).toBe(false);
  await page.locator("#inspector-controls").getByRole("button", { name: "Closed", exact: true }).click();
  await expect.poll(async () => (await canvas.solids()).Corner.extrusion.snapshot).not.toBe(before.snapshot);
  await expect.poll(async () => crosses(await canvas.box.screenshot())).toBe(true);
  expect(await crosses(await exported(request, canvas.canvasPath))).toBe(true);
  await expect(canvas.row("Corner")).not.toContainText("Out of date");
});
