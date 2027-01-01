import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import sharp from "sharp";
import type { CurvePresetsResponse } from "../../src/protocol/api.ts";
import {
  type AdjustmentFilter,
  BLEND_MODES,
  type CanvasAdjustmentLayer,
  type CanvasImageLayer,
  type CanvasLayer,
  type CanvasShapeLayer,
  type LayerAdjustment,
  type LayerBlur,
  newCanvasHtml,
  parseCanvasFile,
  TEXT_DEFAULTS,
} from "../../src/protocol/canvasFile.ts";
import { DEFAULT_FILM, FILM_EMULSIONS, type LayerFilm } from "../../src/protocol/canvasFilm.ts";
import { parseGradient } from "../../src/protocol/canvasGradient.ts";
import type { ChannelMixer } from "../../src/protocol/channelMixer.ts";
import { DEFAULT_GRADING } from "../../src/protocol/colorGrading.ts";
import { parseFlowFile } from "../../src/protocol/flowFile.ts";
import { canvasPinLayers, loadCanvasConfig } from "../../src/protocol/loadCanvasNode.ts";
import { imageMediaTypeForPath } from "../../src/protocol/types.ts";
import { formatFileSize } from "../../web/lib/dom.ts";
import { flatTags } from "../support/canvasLayout.ts";
import { expect, test } from "./fixtures.ts";
import { openFolder, treeRow } from "./tree.ts";

// A canvas is drawn three ways: by the editor, by a browser opening the
// saved file from disk, and by the server as its PNG. Each test reads the
// three at the same points of the picture, which must agree.

type Rgb = readonly [number, number, number];
const RED: Rgb = [255, 0, 0];
const BLUE: Rgb = [0, 0, 255];
const HALF_GREEN_ON_RED: Rgb = [128, 128, 0];

// A 20 × 40 canvas: a JPEG stored on its side (orientation 6), red over blue
// once turned upright, under a green square at half opacity.
const SIZE = { width: 20, height: 40 };
const POINTS: readonly (readonly [number, number])[] = [
  [0.25, 0.15],
  [0.5, 0.325],
  [0.1, 0.325],
  [0.5, 0.85],
];
const DRAWN = [RED, HALF_GREEN_ON_RED, RED, BLUE];

async function spaceRoot(request: APIRequestContext): Promise<string> {
  return ((await (await request.get("/api/space/info")).json()) as { path: string }).path;
}

const solid = (background: string, width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background } })
    .png()
    .toBuffer();

// Stored 40 × 20, red on the left: upright, red on top.
async function sideways(): Promise<Buffer> {
  const left = await solid("#ff0000", 20, 20);
  return sharp({ create: { width: 40, height: 20, channels: 3, background: "#0000ff" } })
    .composite([{ input: left, left: 0, top: 0 }])
    .withMetadata({ orientation: 6 })
    .jpeg({ quality: 100, chromaSubsampling: "4:4:4" })
    .toBuffer();
}

async function put(root: string, relative: string, content: string | Buffer): Promise<void> {
  const file = path.join(root, ...relative.split("/"));
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

// A folder of its own per test: `projects/` a scope, the images outside it.
async function made(request: APIRequestContext) {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  const canvasPath = `${folder}/projects/poster.canvas.html`;
  await put(root, `${folder}/projects/AGENTS.md`, '---\npragma: ""\n---\n');
  await put(root, `${folder}/art/side.jpg`, await sideways());
  await put(root, `${folder}/art/dot.png`, await solid("#00ff00", 10, 10));
  const layers: CanvasLayer[] = [
    { name: "Dot", src: `/${folder}/art/dot.png`, x: 5, y: 8, opacity: 0.5 },
    { name: "Side", src: `/${folder}/art/side.jpg`, x: 0, y: 0, opacity: 1 },
  ];
  const content = newCanvasHtml({ ...SIZE, layers }, canvasPath);
  expect(
    (
      await request.post("/api/space/create", {
        data: { parentPath: `${folder}/projects`, name: "poster.canvas.html", type: "file", content },
      })
    ).ok(),
  ).toBe(true);
  left = { folder };
  return { root, folder, canvasPath };
}

async function sample(png: Buffer, points = POINTS): Promise<Rgb[]> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return points.map(([fx, fy]) => {
    const x = Math.min(info.width - 1, Math.floor(fx * info.width));
    const y = Math.min(info.height - 1, Math.floor(fy * info.height));
    const at = (y * info.width + x) * info.channels;
    return [data[at], data[at + 1], data[at + 2]] as const;
  });
}

function expectNear(seen: readonly Rgb[], wanted: readonly Rgb[], where: string): void {
  const far = seen.some((color, index) => color.some((channel, at) => Math.abs(channel - wanted[index][at]) > 24));
  expect(far, `${where} drew ${JSON.stringify(seen)}, not ${JSON.stringify(wanted)}`).toBe(false);
}

const loaded = (page: Page, images: string) =>
  expect
    .poll(() =>
      page
        .locator(images)
        .evaluateAll(
          (all) =>
            all.length > 0 &&
            all.every((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0),
        ),
    )
    .toBe(true);

async function openCanvas(page: Page, canvasPath: string): Promise<void> {
  const parts = canvasPath.split("/");
  for (let end = 1; end < parts.length; end++) await openFolder(page, parts.slice(0, end).join("/"));
  await (await treeRow(page, canvasPath)).click();
}

async function inEditor(page: Page, canvasPath: string, points = POINTS, layers = 2): Promise<Rgb[]> {
  await openCanvas(page, canvasPath);
  const box = page.locator(".editor-canvas .canvas-box");
  await expect(box.locator(":scope > li")).toHaveCount(layers);
  await loaded(page, ".editor-canvas .canvas-box img");
  return sample(await box.screenshot(), points);
}

// The saved picture covers a canvas with Film at rest. Held back, the stage
// still shows its own drawing, for a test to compare.
const keepLive = (page: Page) =>
  page.route(
    ({ pathname, searchParams: asked }) =>
      pathname === "/api/canvas/picture" && asked.has("revision") && !asked.has("copy"),
    () => {},
  );

async function desktopDrop(page: Page, name: string, bytes?: Buffer): Promise<void> {
  const files = bytes
    ? { name, mimeType: imageMediaTypeForPath(name) ?? "application/octet-stream", buffer: bytes }
    : name;
  await page.locator(".editor-canvas .canvas-stage").drop({ files });
}

function importedSrc(html: string, index = 0): string {
  const layer = parseCanvasFile(html)?.layers[index];
  if (!layer || !("src" in layer)) throw new Error("No imported image");
  expect(layer.src).toMatch(/^poster\.canvas\/[a-f0-9]{32}\.(png|jpg)$/);
  return layer.src;
}

async function fromDisk(page: Page, file: string, points = POINTS): Promise<Rgb[]> {
  const disk = await page.context().newPage();
  try {
    await disk.goto(pathToFileURL(file).href);
    await loaded(disk, "img");
    return await sample(await disk.locator('ol[data-role="layers"]').screenshot(), points);
  } finally {
    await disk.close();
  }
}

const pictureUrl = (canvasPath: string) => `/api/canvas/picture?path=${encodeURIComponent(canvasPath)}`;

async function asPng(request: APIRequestContext, canvasPath: string, points = POINTS): Promise<Rgb[]> {
  const picture = await request.get(pictureUrl(canvasPath));
  expect(picture.status()).toBe(200);
  return sample(await picture.body(), points);
}

// The suite shares one space and one layout, and later tests click rows
// near the top of the tree: each test's folder goes, and the tabs it opened
// close, whether it passed or not.
let left: { folder: string; tabs?: number } | undefined;

// Counted once the page has restored the saved layout's tabs.
async function noteTabs(page: Page): Promise<void> {
  const pills = page.locator(".editor-group-tabs").first().locator(".editor-tab");
  await expect(pills.first()).toBeVisible();
  if (left) left.tabs = await pills.count();
}

test.afterEach(async ({ page, request }) => {
  if (!left) return;
  const { folder, tabs } = left;
  left = undefined;
  if (await page.locator(".dialog-panel").isVisible()) await page.keyboard.press("Escape");
  const pills = page.locator(".editor-group-tabs").first().locator(".editor-tab");
  while (tabs !== undefined && (await pills.count()) > tabs) {
    await page.locator(".editor-tab.active .editor-tab-close").click();
  }
  expect((await request.post("/api/space/delete", { data: { path: folder } })).ok()).toBe(true);
});

test("opens Show assets and follows a direct link to an image hidden from the tree", async ({ page, request }) => {
  const { root, folder, canvasPath } = await made(request);
  const assets = `${folder}/projects/poster.canvas`;
  const note = `${folder}/projects/Visit.md`;
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const listed = page.waitForResponse(
    async (response) =>
      new URL(response.url()).pathname === "/api/space/tree" &&
      (await response.text()).includes(JSON.stringify(assets)),
  );
  await desktopDrop(page, "sun.png", await solid("#ff8000", 20, 40));
  await listed;
  const src = importedSrc(await readFile(path.join(root, canvasPath), "utf8"));
  const label = path.basename(src, ".png");
  await put(root, note, `# Visit\n\n[[${src}|View sun]]\n`);
  await expect(page.locator(`#tree-nodes .node-label[data-path="${assets}"]`)).toHaveCount(0);
  await (await treeRow(page, canvasPath)).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Show assets", exact: true }).click();
  await expect(page.locator(".editor-gallery .gallery-tile-name", { hasText: label })).toBeVisible();
  await (await treeRow(page, note)).click();
  await page.getByText("View sun", { exact: true }).first().click();
  await expect(page.locator(".editor-tab.active .editor-tab-label")).toHaveText(label);
});

test("cancels removal of a linked image, confirms it and restores the image from History", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  const note = `${folder}/projects/Visit.md`;
  const bytes = await solid("#ff8000", 20, 40);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  await desktopDrop(page, "sun.png", bytes);
  const layers = page.locator(".editor-canvas .canvas-box > li");
  await expect(layers).toHaveCount(3);
  const text = fileText(root, canvasPath);
  const imported = await text();
  const src = importedSrc(imported);
  const image = path.join(root, folder, "projects", src);
  await put(root, note, `# Visit\n\n![](${src})\n`);
  await page.keyboard.press("ControlOrMeta+z");
  const warning = page.locator(".dialog-panel", { hasText: "Remove linked images?" });
  await expect(warning).toContainText(note);
  await page.keyboard.press("Escape");
  await expect(layers).toHaveCount(3);
  expect(await text()).toBe(imported);
  expect(await readFile(image)).toEqual(bytes);
  const rows = await canvasPanels(page);
  await rows.first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await warning.getByRole("button", { name: "Remove images" }).click();
  await expect(layers).toHaveCount(2);
  await expect.poll(text).not.toContain(src);
  await expect(readFile(image)).rejects.toMatchObject({ code: "ENOENT" });

  await page.locator(".editor-tab.active").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open history" }).click();
  const versions = page.locator(`.history-file:has(> [data-path="${canvasPath}"]) .history-version > .node-label`);
  await versions.first().click();
  await page.locator(".version-restore-button").click();
  await expect(layers).toHaveCount(3);
  await expect.poll(text).toBe(imported);
  expect(await readFile(image)).toEqual(bytes);
});

test("pastes a clipboard image above the selected layer and undoes it in one step", async ({
  page,
  request,
  context,
}) => {
  const { root, canvasPath } = await made(request);
  await context.grantPermissions(["clipboard-write"]);
  await page.goto("/");
  await noteTabs(page);
  await page.getByRole("button", { name: "New tab" }).first().click();
  await inEditor(page, canvasPath);
  const rows = await canvasPanels(page);
  await rows.last().click();
  await page.locator(".editor-canvas .canvas-stage").focus();
  await page.evaluate(
    async (bytes) => {
      const image = new Blob([new Uint8Array(bytes)], { type: "image/png" });
      await navigator.clipboard.write([new ClipboardItem({ "image/png": image, "text/plain": "Sunset" })]);
    },
    Array.from(await solid("#ff8000", 8, 4)),
  );
  await page.keyboard.press("ControlOrMeta+v");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  const text = fileText(root, canvasPath);
  const src = importedSrc(await text(), 1);
  const points = [
    [0.5, 0.5],
    [0.2, 0.525],
    [0.5, 0.65],
  ] as const;
  expectNear(await asPng(request, canvasPath, points), [[255, 128, 0], BLUE, BLUE], "the pasted image");

  await page.keyboard.press("ControlOrMeta+z");
  await expect(rows).toHaveCount(2);
  await expect.poll(text).not.toContain(src);
});

test("owns a desktop drop on the starter poster through undo, redo, reopen and download", async ({
  page,
  request,
}, testInfo) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  const project = path.join(root, folder);
  for (const file of ["AGENTS.md", "README.md", "poster.canvas.html", "retitle-poster.flow.html", "images"]) {
    await cp(path.join(root, "projects/getting-started", file), path.join(project, file), { recursive: true });
  }
  left = { folder };
  const canvasPath = `${folder}/poster.canvas.html`;
  const poster = path.join(project, "poster.canvas.html");
  const companion = path.join(project, "poster.canvas");
  const original = await readFile(poster, "utf8");
  const readme = await readFile(path.join(project, "README.md"));
  const flow = await readFile(path.join(project, "retitle-poster.flow.html"));
  const source = testInfo.outputPath("sunset.jpg");
  const bytes = await sharp(await solid("#ff8000", 480, 320))
    .jpeg()
    .toBuffer();
  await writeFile(source, bytes);
  const orange: Rgb[] = POINTS.map(() => [255, 128, 0]);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath, POINTS, 8);
  expect(existsSync(companion)).toBe(false);
  await desktopDrop(page, source);
  const box = page.locator(".editor-canvas .canvas-box");
  await expect(box.locator(":scope > li")).toHaveCount(9);
  await expect(page.locator(".editor-canvas .canvas-stage")).toBeFocused();
  await unlink(source);
  expect(JSON.parse(await readFile(path.join(companion, "_manifest.json"), "utf8"))).toEqual({
    owner: "poster.canvas.html",
  });
  const written = await readFile(poster, "utf8");
  const src = importedSrc(written);
  expect(src.endsWith(".jpg")).toBe(true);
  const image = path.join(project, src);
  expect(await readFile(image)).toEqual(bytes);
  expect(parseCanvasFile(written)?.layers[0]).toMatchObject({
    id: expect.any(String),
    name: "sunset",
  });

  await page.keyboard.press("ControlOrMeta+z");
  await expect(box.locator(":scope > li")).toHaveCount(8);
  await expect.poll(() => readFile(poster, "utf8")).toBe(original);
  await expect.poll(() => existsSync(companion)).toBe(false);

  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(() => readFile(poster, "utf8")).toBe(written);
  expect(await readFile(image)).toEqual(bytes);
  await loaded(page, ".editor-canvas .canvas-box img");
  expectNear(await sample(await box.screenshot()), orange, "the editor after redo");
  await page.reload();
  expectNear(await inEditor(page, canvasPath, POINTS, 9), orange, "the reopened editor");
  const rows = await canvasPanels(page);
  await rows.first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename…" }).click();
  const field = page.locator(".canvas-view .canvas-layer-rename");
  await field.fill("Background");
  await field.press("Enter");
  await expect.poll(() => readFile(poster, "utf8")).toContain('data-name="Background"');
  const renamed = await readFile(poster, "utf8");
  expect(renamed).not.toContain("sunset");
  expect(importedSrc(renamed)).toBe(src);
  expect(await readFile(image)).toEqual(bytes);
  expectNear(await fromDisk(page, poster), orange, "the file from disk");
  expectNear(await asPng(request, canvasPath), orange, "the PNG");
  const download = await request.get(`/api/file/download?path=${encodeURIComponent(canvasPath)}`);
  const downloaded = testInfo.outputPath("poster.canvas.html");
  expect(await download.text()).not.toContain("sunset");
  await writeFile(downloaded, await download.body());
  expectNear(await fromDisk(page, downloaded), orange, "the self-contained download");
  expect(await readFile(path.join(project, "README.md"))).toEqual(readme);
  expect(await readFile(path.join(project, "retitle-poster.flow.html"))).toEqual(flow);
  const node = parseFlowFile(flow.toString())?.graph.nodes.find((item) => item.type === "loadCanvas");
  const saved = loadCanvasConfig(node?.config ?? {});
  expect(saved.canvasPath).toBe("poster.canvas.html");
  expect(canvasPinLayers(parseCanvasFile(written)?.layers ?? [])).toEqual(expect.arrayContaining(saved.layers));

  await (await treeRow(page, `${folder}/README.md`)).click();
  const toggle = page.locator(".editor-toolbar-reading-toggle");
  await toggle.click();
  const embedded = '.editor-reading-content img[alt="Poster"]';
  await loaded(page, embedded);
  expectNear(await sample(await page.locator(embedded).screenshot()), orange, "the README embed");
  await toggle.click();
});

test("draws alike in the editor, from disk and as its PNG, before and after a move within its scope", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);

  expectNear(await inEditor(page, canvasPath), DRAWN, "the editor");
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/"))), DRAWN, "the file from disk");
  expectNear(await asPng(request, canvasPath), DRAWN, "the PNG");
  expect(existsSync(path.join(root, folder, "projects/poster.canvas"))).toBe(false);

  // A path from the space root still names the image once the canvas is
  // deeper in its scope; only the derived src changes.
  const moved = `${folder}/projects/drafts/poster.canvas.html`;
  expect(
    (
      await request.post("/api/space/create", {
        data: { parentPath: `${folder}/projects`, name: "drafts", type: "directory" },
      })
    ).ok(),
  ).toBe(true);
  expect((await request.post("/api/space/move", { data: { from: canvasPath, to: moved } })).ok()).toBe(true);
  const text = flatTags(await readFile(path.join(root, ...moved.split("/")), "utf8"));
  expect(text).toContain(`data-src="/${folder}/art/dot.png"`);
  expect(text).toContain('<img src="../../art/dot.png" alt="">');

  expectNear(await inEditor(page, moved), DRAWN, "the editor after the move");
  expectNear(await fromDisk(page, path.join(root, ...moved.split("/"))), DRAWN, "the file from disk after the move");
  expectNear(await asPng(request, moved), DRAWN, "the PNG after the move");
});

test("keeps same-named desktop drops separate and refreshes an owned image changed on disk", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  const project = path.join(root, folder, "projects");
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const box = page.locator(".editor-canvas .canvas-box");
  const red = await solid("#ff0000", SIZE.width, SIZE.height);
  const blue = await solid("#0000ff", SIZE.width, SIZE.height);
  await desktopDrop(page, "sky.png", red);
  await expect(box.locator(":scope > li")).toHaveCount(3);
  await desktopDrop(page, "sky.png", blue);
  await expect(box.locator(":scope > li")).toHaveCount(4);
  const written = await readFile(path.join(root, canvasPath), "utf8");
  const copy = path.join(project, importedSrc(written));
  const first = path.join(project, importedSrc(written, 1));
  expect(copy).not.toBe(first);
  expect(await readFile(first)).toEqual(red);
  expect(await readFile(copy)).toEqual(blue);
  expectNear(
    await asPng(request, canvasPath),
    POINTS.map(() => BLUE),
    "the second layer",
  );
  await writeFile(copy, red);
  await expect(async () => {
    expectNear(
      await sample(await box.screenshot()),
      POINTS.map(() => RED),
      "the updated layer",
    );
  }).toPass({ timeout: 15_000 });
  expectNear(
    await asPng(request, canvasPath),
    POINTS.map(() => RED),
    "the updated PNG",
  );
  const rows = await canvasPanels(page);
  const linked = page.getByRole("tabpanel", { name: "Controls" }).locator(".canvas-linked");
  await expect(rows.locator(".canvas-layer-link")).toHaveCount(2);
  await rows.nth(2).click();
  await expect(linked).toBeVisible();
  await rows.first().click();
  await expect(rows.first().locator(".canvas-layer-link")).toHaveCount(0);
  await expect(linked).toHaveCount(0);
});

test("leaves self-contained when downloaded, drawing from a folder that holds nothing else", async ({
  page,
  request,
}, testInfo) => {
  const { canvasPath } = await made(request);
  const download = await request.get(`/api/file/download?path=${encodeURIComponent(canvasPath)}`);
  expect(download.ok()).toBe(true);
  const file = testInfo.outputPath("poster.canvas.html");
  await writeFile(file, await download.body());
  expectNear(await fromDisk(page, file), DRAWN, "the downloaded file from disk");
});

test("marks a linked image Changed once its file is replaced, till the change is accepted", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  await put(root, `${folder}/art/side.png`, await solid("#ff0000", 20, 20));
  const layer: CanvasLayer = { name: "Side", src: `/${folder}/art/side.png`, x: 0, y: 0, opacity: 1 };
  await put(root, canvasPath, newCanvasHtml({ width: 40, height: 40, layers: [layer] }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath, POINTS, 1);
  const row = await canvasPanels(page);
  const settings = page.getByRole("tabpanel", { name: "Controls" });
  const digest = async () => /data-src-digest="([^"]*)"/.exec(await fileText(root, canvasPath)())?.[1];
  await row.click();
  await settings.getByLabel("X", { exact: true }).fill("4");
  await page.keyboard.press("Enter");
  await expect.poll(digest).toMatch(/^[0-9a-f]{64}$/);
  const first = await digest();
  await expect(row).not.toContainText("Changed");

  await put(root, `${folder}/art/side.png`, await solid("#0000ff", 20, 20));
  await expect(row).toContainText("Changed");
  expect(await digest()).toBe(first);
  await page.reload();
  await expect(row).toContainText("Changed");
  await row.click();
  await settings.getByRole("button", { name: "Accept change" }).click();
  await expect(row).not.toContainText("Changed");
  await expect.poll(digest).not.toBe(first);
});

test("keeps an opacity edit over an image replaced under it, and exports what the pane shows", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  await canvasPanels(page);

  const slider = page.getByRole("slider", { name: "Opacity", exact: true });
  await slider.hover({ position: { x: 32, y: 2 } });
  const track = await slider.boundingBox();
  if (!track) throw new Error("No layer opacity slider");
  await page.mouse.down();
  await page.mouse.move(track.x + track.width, track.y + track.height / 2, { steps: 4 });
  await expect(page.getByRole("textbox", { name: "Opacity", exact: true })).toHaveValue("100%");
  await page.mouse.up();
  await put(root, `${folder}/art/dot.png`, await solid("#ffffff", 10, 10));
  const box = page.locator(".editor-canvas .canvas-box");
  const white: Rgb[] = [RED, [255, 255, 255], RED, BLUE];
  await expect(async () => expectNear(await sample(await box.screenshot()), white, "the editor")).toPass({
    timeout: 15_000,
  });

  await page.locator('.editor-toolbar-box button[aria-label="More options"]').click();
  await page.locator(".context-menu button", { hasText: "Export…" }).click();
  const dialog = page.locator(".dialog-panel");
  await expect(dialog.locator(".dialog-title")).toHaveText("Export");
  await dialog.locator("input").first().press("Enter");
  await expect(dialog).toHaveCount(0);

  const exported = await request.get(`/api/file/raw?path=${encodeURIComponent(`${folder}/projects/poster.png`)}`);
  expect(exported.status()).toBe(200);
  expectNear(await sample(await exported.body()), white, "the exported PNG");

  await page.locator('.editor-toolbar-box button[aria-label="More options"]').click();
  await page.locator(".context-menu button", { hasText: "Export…" }).click();
  await expect(dialog.locator(".dialog-field-description")).toBeHidden();
  // The dialog eases to the height WebP's quality needs: slowed right down,
  // held halfway through the time, then let go.
  const tall = () => dialog.evaluate((panel) => panel.getBoundingClientRect().height);
  const slowed = (on: boolean) =>
    page.evaluate((on) => {
      const { style } = document.documentElement;
      if (on) style.setProperty("--panel-slide-duration", "60s");
      else style.removeProperty("--panel-slide-duration");
    }, on);
  const before = await tall();
  await slowed(true);
  await dialog.getByLabel("Format").selectOption({ label: "WebP" });
  await expect(dialog).toHaveClass(/is-resizing/);
  const halfway = await dialog.evaluate((panel) => {
    const moves = panel.getAnimations({ subtree: true }).filter((each) => each.effect?.getTiming().duration === 60_000);
    for (const moving of moves) moving.currentTime = 30_000;
    const body = panel.querySelector<HTMLElement>(".dialog-body");
    const { bottom, height } = panel.getBoundingClientRect();
    const foot = panel.querySelector(".dialog-actions")?.getBoundingClientRect().bottom ?? 0;
    return { height, foot: bottom - foot, bar: body ? body.offsetWidth - body.clientWidth : undefined };
  });
  await slowed(false);
  await dialog.evaluate((panel) => {
    const moves = panel.getAnimations({ subtree: true }).filter((each) => each.effect?.getTiming().duration === 60_000);
    for (const moving of moves) moving.finish();
  });
  await expect(dialog).not.toHaveClass(/is-resizing/);
  const after = await tall();
  expect(halfway.height).toBeGreaterThan(before + 1);
  expect(halfway.height).toBeLessThan(after - 1);
  expect(halfway.foot, "the buttons ride the panel's edge").toBeCloseTo(16, 0);
  expect(halfway.bar, "no scrollbar on the way").toBe(0);
  await dialog.getByLabel("Format").selectOption({ label: "JPEG" });
  await expect(dialog).not.toHaveClass(/is-resizing/);
  await expect(dialog.locator(".dialog-input-suffix")).toHaveText(".jpg");
  await expect(dialog).toContainText("Transparent areas turn white.");
  await expect(dialog.getByRole("switch", { name: "Preserve transparency" })).toBeHidden();
  const size = dialog.locator(".export-size");
  await expect(size).toHaveText(/^File size: \d/);
  const body = dialog.locator(".dialog-body");
  expect(await body.evaluate((body) => body.scrollWidth - body.clientWidth), "sideways scroll").toBe(0);
  // At 150% a border is drawn narrower than it is set, and a segment laid over
  // its track's border can reach past it by less than scrollWidth counts,
  // which still gives the dialog a scrollbar. Only the track is zoomed: the
  // whole page would squeeze the dialog.
  const past = await dialog.getByRole("group", { name: "Save to" }).evaluate((track) => {
    track.style.zoom = "1.5";
    const rights = [...track.children].map((segment) => segment.getBoundingClientRect().right);
    const reach = Math.max(...rights) - track.getBoundingClientRect().right;
    track.style.zoom = "";
    return reach;
  });
  expect(past, "how far a segment reaches past its track at 150%").toBeLessThan(0.01);
  await dialog.getByRole("textbox", { name: "Quality" }).fill("30");
  await dialog.getByRole("textbox", { name: "Quality" }).press("Enter");
  await expect(size).toHaveAttribute("aria-busy", "false");
  const [said] = (await size.innerText()).match(/\d.*$/) ?? [];
  await dialog.getByRole("button", { name: "Export" }).click();
  await expect(dialog).toHaveCount(0);
  const jpeg = await request.get(`/api/file/raw?path=${encodeURIComponent(`${folder}/projects/poster.jpg`)}`);
  expect(jpeg.headers()["content-type"]).toBe("image/jpeg");
  expect((await sharp(await jpeg.body()).metadata()).format).toBe("jpeg");
  expect(said).toBe(formatFileSize((await jpeg.body()).byteLength));

  // The name is taken in the canvas's folder, which a download never reaches.
  await page.locator('.editor-toolbar-box button[aria-label="More options"]').click();
  await page.locator(".context-menu button", { hasText: "Export…" }).click();
  const folders = page.getByRole("dialog", { name: "Choose a folder" });
  await dialog.locator(".folder-field").click();
  await expect(folders).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(folders).toHaveCount(0);
  await expect(dialog.locator(".folder-field")).toBeFocused();
  await dialog.getByRole("button", { name: "16-bit", exact: true }).click();
  await dialog.getByRole("button", { name: "This device" }).click();
  await expect(dialog.locator(".folder-field")).toBeHidden();
  const downloading = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("poster.png");
  const png = await readFile(await download.path());
  expect((await sharp(png).metadata()).bitsPerSample).toBe(16);
  expectNear(await sample(png), white, "the downloaded PNG");
  await expect(dialog).toHaveCount(0);
  expect(flatTags(await readFile(path.join(root, ...canvasPath.split("/")), "utf8"))).toContain(
    `data-name="Dot" data-src="/${folder}/art/dot.png" data-x="5" data-y="8" data-opacity="1"`,
  );
});

test("keeps separate bit depths for PNG and OpenEXR in the Export dialog", async ({ page, request }) => {
  const { folder, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  await page.locator('.editor-toolbar-box button[aria-label="More options"]').click();
  await page.locator(".context-menu button", { hasText: "Export…" }).click();
  const dialog = page.locator(".dialog-panel");
  const format = dialog.getByLabel("Format");
  const depths = dialog.getByRole("group", { name: "Bit depth", exact: true });
  const depth = (name: string) => depths.getByRole("button", { name, exact: true });
  const quality = dialog.getByRole("textbox", { name: "Quality" });
  await expect(depth("8-bit")).toHaveAttribute("aria-pressed", "true");
  await depth("16-bit").click();
  await format.selectOption({ label: "OpenEXR" });
  await expect(dialog.locator(".dialog-input-suffix")).toHaveText(".exr");
  await expect(depth("16-bit float")).toHaveAttribute("aria-pressed", "true");
  await expect(quality).toBeHidden();
  await expect(dialog.getByRole("switch", { name: "Preserve transparency" })).toBeChecked();
  await depth("32-bit float").press("Space");
  await format.selectOption({ label: "WebP" });
  await expect(depths).toBeHidden();
  await expect(quality).toBeVisible();
  await format.selectOption({ label: "PNG" });
  await expect(depth("16-bit")).toHaveAttribute("aria-pressed", "true");
  await format.selectOption({ label: "OpenEXR" });
  await expect(depth("32-bit float")).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "Export" }).click();
  await expect(dialog).toHaveCount(0);
  const file = `${folder}/projects/poster.exr`;
  await expect(await treeRow(page, file)).toBeVisible();
  const exported = await request.get(`/api/file/raw?path=${encodeURIComponent(file)}`);
  expect(exported.headers()["content-type"]).toBe("image/x-exr");
  const exr = await request.get(`${pictureUrl(canvasPath)}&as=exr&depth=32`);
  expect(await exported.body()).toEqual(await exr.body());
});

test("updates an open gallery's tile when an image the canvas links is replaced in another folder", async ({
  page,
  request,
}) => {
  const { root, folder } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await openFolder(page, folder);
  await (await treeRow(page, `${folder}/projects`)).click({ button: "right" });
  await page.locator(".context-menu button", { hasText: "Open in new tab" }).click();
  const thumb = page.locator('.editor-gallery img.gallery-tile-thumb[src*="/api/canvas/picture"]');
  await expect(thumb).toHaveCount(1);
  const first = await thumb.getAttribute("src");

  await put(root, `${folder}/art/dot.png`, await solid("#ffffff", 10, 10));
  // The copy it had shows until the new one is drawn.
  await expect
    .poll(
      async () => {
        const src = await thumb.getAttribute("src");
        return src !== first && !src?.includes("held=");
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  const redrawn = await request.get((await thumb.getAttribute("src")) ?? "");
  expectNear(await sample(await redrawn.body()), [RED, [255, 128, 128], RED, BLUE], "the new tile");
});

test("fades the softened cached tile over the live layers once they are ready", async ({ page, request }) => {
  const { canvasPath } = await made(request);
  expect((await request.get(`${pictureUrl(canvasPath)}&copy=tile`)).ok()).toBe(true);
  await page.goto("/");
  await noteTabs(page);
  const pictures: [string | null, string | null][] = [];
  page.on("request", (sent) => {
    const { pathname, searchParams } = new URL(sent.url());
    if (pathname === "/api/canvas/picture" && searchParams.get("path") === canvasPath)
      pictures.push([searchParams.get("copy"), searchParams.get("held")]);
  });
  const thumbnail = Promise.withResolvers<void>();
  await page.route("**/api/canvas/picture?**held=current**", async (route) => {
    await thumbnail.promise;
    await route.continue();
  });
  const stills = Promise.withResolvers<void>();
  await page.route("**/api/file/still?**", async (route) => {
    await stills.promise;
    await route.continue();
  });
  const stage = page.locator(".editor-canvas .canvas-stage");
  const preview = stage.locator(".canvas-viewport .canvas-loading-preview");
  const checker = stage.locator(".canvas-viewport > .canvas-checker");
  const tile = preview.locator(".canvas-loading-tile");
  const layers = stage.locator(".canvas-side");
  try {
    await openCanvas(page, canvasPath);
    await expect(stage).toHaveAttribute("aria-busy", "true");
    await expect(checker).toBeHidden();
    await expect(tile).toHaveCount(0);
    // Seek the reveal in its first frame so a slow runner still sees the start.
    const reveal = await stage.evaluateHandle((stage) => {
      const widths: number[] = [];
      const opening = new MutationObserver(() => {
        const line = stage.querySelector(".picture-progress");
        if (!line) return;
        opening.disconnect();
        const moves = line.getAnimations({ subtree: true });
        for (const time of [150, 300, 450]) {
          for (const move of moves) move.currentTime = time;
          const fill = getComputedStyle(line, "::after");
          widths.push(Number.parseFloat(fill.scale) * new DOMMatrix(fill.transform).a);
        }
      });
      opening.observe(stage, { childList: true, subtree: true });
      return widths;
    });
    thumbnail.resolve();
    await expect(tile).toBeVisible();
    await expect(stage).toHaveClass(/is-loading/);
    await expect(checker).toBeHidden();
    await expect(preview.locator(".canvas-checker")).toBeVisible();
    await expect(preview.locator(".picture-soft")).toHaveCSS("backdrop-filter", /blur\(/);
    const line = preview.getByRole("progressbar", { name: "Loading preview" });
    await expect(line).toHaveCSS("opacity", "1");
    await expect(line).toHaveAttribute("aria-valuetext", "Thumbnail ready");
    const [start, middle, end] = await reveal.jsonValue();
    expect(start).toBe(0);
    expect(middle).toBeGreaterThan(0);
    expect(middle).toBeLessThan(end);
    expect(end).toBeCloseTo(0.25);
    await expect(stage.locator(".canvas-loading .spinner")).toBeHidden();
    await expect(layers).toHaveCSS("opacity", "0");
    // Pause at the handoff so a slow test runner can't miss the fade.
    await stage.evaluate((stage) => {
      const ready = new MutationObserver(() => {
        if (stage.classList.contains("is-loading")) return;
        ready.disconnect();
        for (const fade of stage.querySelector(".canvas-loading-preview")?.getAnimations() ?? []) fade.pause();
      });
      ready.observe(stage, { attributes: true, attributeFilter: ["class"] });
    });
  } finally {
    thumbnail.resolve();
    stills.resolve();
  }
  await expect(stage).not.toHaveClass(/is-loading/);
  await expect(checker).toBeVisible();
  await expect(layers).toHaveCSS("opacity", "1");
  await expect(tile).toBeVisible();
  const halfway = await preview.evaluate((preview) => {
    const [fade] = preview.getAnimations();
    fade.currentTime = 100;
    const opacity = Number(getComputedStyle(preview).opacity);
    fade.finish();
    return { opacity, duration: fade.effect?.getTiming().duration };
  });
  expect(halfway.duration).toBe(200);
  expect(halfway.opacity).toBeGreaterThan(0);
  expect(halfway.opacity).toBeLessThan(1);
  await expect(preview).toHaveCount(0);
  expect(pictures).toEqual([["tile", "current"]]);
  await stage.focus();
  await page.keyboard.press("Delete");
  await expect(stage.locator(".canvas-box > li")).toHaveCount(1);
});

test("takes edits from the sidebars while the stage loads, and keeps a value half typed", async ({ page, request }) => {
  const { root, canvasPath } = await made(request);
  expect((await request.get(`${pictureUrl(canvasPath)}&copy=tile`)).ok()).toBe(true);
  await page.goto("/");
  await noteTabs(page);
  const stills = Promise.withResolvers<void>();
  await page.route("**/api/file/still?**", async (route) => {
    await stills.promise;
    await route.continue();
  });
  const stage = page.locator(".editor-canvas .canvas-stage");
  const tile = stage.locator(".canvas-viewport .canvas-loading-tile");
  const x = page.getByRole("tabpanel", { name: "Controls" }).getByRole("textbox", { name: "X", exact: true });
  const written = fileText(root, canvasPath);
  try {
    await openCanvas(page, canvasPath);
    await expect(tile).toBeVisible();
    const rows = await canvasPanels(page);
    await rows.nth(1).click();
    await page.keyboard.press("Delete");
    await expect(rows).toHaveCount(1);
    // It was a picture of the canvas before the edit.
    await expect(tile).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(rows).toHaveCount(2);
    await x.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("37");
    await expect(stage).toHaveClass(/is-loading/);
  } finally {
    stills.resolve();
  }
  await expect(stage).not.toHaveClass(/is-loading/);
  await expect(x).toBeFocused();
  await expect(x).toHaveValue("37");
  await page.keyboard.press("Enter");
  await expect.poll(written).toContain('data-x="37"');
});

test("takes the loading picture off as a Film under another is dragged", async ({ page, request }) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/films.canvas.html`;
  await put(root, `${folder}/red.png`, await solid("#ff0000", 40, 40));
  const film = { kind: "adjustment", filter: "film", film: DEFAULT_FILM, opacity: 1 } as const;
  const layers: CanvasLayer[] = [
    { ...film, name: "Top" },
    { ...film, name: "Low" },
    { name: "Red", src: "red.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 40, height: 40, layers }, canvasPath));
  expect((await request.get(`${pictureUrl(canvasPath)}&copy=tile`)).ok()).toBe(true);
  await page.goto("/");
  await noteTabs(page);
  const stills = Promise.withResolvers<void>();
  await page.route("**/api/file/still?**", async (route) => {
    await stills.promise;
    await route.continue();
  });
  const stage = page.locator(".editor-canvas .canvas-stage");
  const tile = stage.locator(".canvas-viewport .canvas-loading-tile");
  try {
    await openCanvas(page, canvasPath);
    await expect(tile).toBeVisible();
    const rows = await canvasPanels(page);
    await rows.locator(".canvas-layer-name", { hasText: "Low" }).click();
    const slider = page.locator("#inspector-controls .canvas-film").getByRole("slider", { name: "Grain amount" });
    await expect(tile).toBeVisible();
    await slider.hover();
    await page.mouse.down();
    await expect(tile).toHaveCount(0);
    await expect(stage).toHaveClass(/is-loading/);
    await page.mouse.up();
  } finally {
    stills.resolve();
  }
  await expect(stage).not.toHaveClass(/is-loading/);
});

test("hides the checker and early layers until an uncached canvas is ready", async ({ page, request }) => {
  const { canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  const slow = Promise.withResolvers<void>();
  await page.route("**/api/file/still?**side.jpg**", async (route) => {
    await slow.promise;
    await route.continue();
  });
  const stage = page.locator(".editor-canvas .canvas-stage");
  // A flash before the first picture arrives is easy to miss after opening.
  const opening = await page.evaluateHandle(() => {
    const seen = { loading: false, checker: false, layers: false };
    const visible = (selector: string) => {
      const node = document.querySelector(selector);
      return (
        !!node?.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
        node.getBoundingClientRect().width > 0
      );
    };
    const look = () => {
      if (document.querySelector(".canvas-stage.is-loading")) seen.loading = true;
      else if (seen.loading) return;
      seen.checker ||= visible(".canvas-viewport > .canvas-checker");
      seen.layers ||= visible(".canvas-stage .canvas-side");
      requestAnimationFrame(look);
    };
    look();
    return seen;
  });
  try {
    await openCanvas(page, canvasPath);
    await loaded(page, '.canvas-side img[src*="dot.png"]');
    await expect(stage.locator(".canvas-loading")).toHaveCSS("opacity", "1");
    await expect(stage).toHaveClass(/is-loading/);
    await expect(stage.locator(".canvas-loading-preview")).toHaveCount(0);
  } finally {
    slow.resolve();
  }
  await expect(stage).not.toHaveClass(/is-loading/);
  expect(await opening.jsonValue()).toEqual({ loading: true, checker: false, layers: false });
  await expect(stage.locator(".canvas-viewport > .canvas-checker")).toBeVisible();
  await expect(stage.locator(".canvas-side")).toHaveCSS("opacity", "1");
});

test("returns to an uncached canvas tab on its last complete picture", async ({ page, request }) => {
  const { canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  expectNear(await inEditor(page, canvasPath), DRAWN, "the first open");
  const stage = page.locator(".editor-canvas .canvas-stage");
  await page.getByRole("button", { name: "New tab" }).first().click();
  await expect(stage).toHaveCount(0);

  // A picture in the browser cache can decode before a second request.
  const release = await page.evaluateHandle(() => {
    const gate = Promise.withResolvers<void>();
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = async function () {
      if (this.src.includes("side.jpg")) await gate.promise;
      return decode.call(this);
    };
    return gate.resolve;
  });
  try {
    await page.locator(".editor-tab.active .editor-tab-close").click();
    const preview = stage.locator("canvas.canvas-loading-tile");
    await expect(preview).toBeVisible();
    await expect(stage).toHaveClass(/is-loading/);
    const png = await preview.evaluate((bitmap: HTMLCanvasElement) => bitmap.toDataURL().split(",")[1]);
    expectNear(await sample(Buffer.from(png, "base64")), DRAWN, "the previous picture");
  } finally {
    await release.evaluate((resolve) => resolve());
  }
  await expect(stage).not.toHaveClass(/is-loading/);
  await expect(stage.locator(".canvas-loading-preview")).toHaveCount(0);
});

test("shares the idle canvas picture with the gallery and reopens on the last saved edit", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  const tile = `${pictureUrl(canvasPath)}&copy=tile`;
  const idlePicture = async (action: () => Promise<unknown>) => {
    const uploaded = page.waitForResponse((response) => {
      const { pathname, searchParams } = new URL(response.url());
      return pathname === "/api/canvas/tile" && searchParams.get("path") === canvasPath;
    });
    await action();
    await page.clock.fastForward(5_000);
    const response = await uploaded;
    expect(response.status()).toBe(204);
    const revision = new URL(response.url()).searchParams.get("revision");
    // Only ask for an existing tile. A gallery request would make one on a miss.
    const current = await request.get(`${tile}&held=current&revision=${revision}`);
    expect(current.status()).toBe(200);
    return current.body();
  };
  await page.clock.install();
  await page.goto("/");
  await noteTabs(page);
  const first = await idlePicture(() => inEditor(page, canvasPath));
  expectNear(await sample(first), DRAWN, "the first open");

  const stage = page.locator(".editor-canvas .canvas-stage");
  const edited = await idlePicture(async () => {
    await stage.focus();
    await page.keyboard.press("Delete");
    await expect.poll(fileText(root, canvasPath)).not.toContain('data-name="Dot"');
  });
  expectNear(await sample(edited), [RED, RED, RED, BLUE], "the saved edit");

  // A fresh page can't borrow a snapshot from the pane's memory.
  const still = Promise.withResolvers<void>();
  await page.route("**/api/file/still?**side.jpg**", async (route) => {
    await still.promise;
    await route.continue();
  });
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(stage.locator("img.canvas-loading-tile")).toBeVisible();
  } finally {
    still.resolve();
  }
  await expect(stage).not.toHaveClass(/is-loading/);
  expect(await (await request.get(tile)).body()).toEqual(edited);
});

test("waits for Compare to close before sharing a newly painted layer", async ({ page, request }) => {
  const { root, canvasPath } = await made(request);
  await page.clock.install();
  await page.addInitScript(() =>
    localStorage.setItem(
      "pragma:canvas-brush",
      JSON.stringify({ size: 12, hardness: 100, opacity: 100, color: "#ffff00" }),
    ),
  );
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  await canvasPanels(page);
  await page.locator(".editor-canvas .canvas-stage").focus();
  await page.keyboard.press("b");
  await page.locator(".editor-canvas .canvas-box").click();
  await expect.poll(fileText(root, canvasPath)).toContain('data-name="Paint"');
  await page.keyboard.press("v");
  const compare = page.getByRole("button", { name: "Compare", exact: true });
  await compare.click();
  await expect(page.locator(".canvas-viewport-split")).toBeVisible();
  const file = await request.get(`/api/file?path=${encodeURIComponent(canvasPath)}`);
  const { revision } = await file.json();
  const current = `${pictureUrl(canvasPath)}&copy=tile&held=current&revision=${revision}`;
  await page.clock.fastForward(5000);
  expect((await request.get(current)).status()).toBe(204);
  await compare.click();
  await page.clock.fastForward(5000);
  await expect.poll(async () => (await request.get(current)).status()).toBe(200);
  const tile = await (await request.get(current)).body();
  expectNear(await sample(tile, [[0.5, 0.5]]), [[255, 255, 0]], "the painted tile");
});

test("requests a hidden group's text outlines only when the group is shown", async ({ page, request }) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/labels.canvas.html`;
  const labels = Array.from(
    { length: 24 },
    (_, index): CanvasLayer => ({
      ...TEXT_DEFAULTS,
      kind: "text",
      name: `Label ${index}`,
      text: String(index),
      x: 0,
      y: index * 60,
      opacity: 1,
    }),
  );
  const layers: CanvasLayer[] = [
    { kind: "group", name: "Labels", opacity: 1, isolation: "isolate", hidden: true, layers: labels },
    { name: "Paper", src: "paper.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, `${folder}/paper.png`, await solid("#ffffff", 100, 1440));
  await put(root, canvasPath, newCanvasHtml({ width: 100, height: 1440, layers }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  let outlines = 0;
  page.on("request", (sent) => {
    if (new URL(sent.url()).pathname === "/api/canvas/text-outlines") outlines++;
  });
  await openCanvas(page, canvasPath);
  await loaded(page, ".editor-canvas .canvas-box img");
  await expect(page.locator(".editor-canvas .canvas-stage")).not.toHaveClass(/is-loading/);
  const rows = await canvasPanels(page);
  expect(outlines).toBe(0);
  await rows.first().locator(".canvas-layer-eye").click();
  await expect(page.locator(".canvas-stage .canvas-box .canvas-text-ink")).toHaveCount(labels.length);
  expect(outlines).toBe(labels.length);
});

test("keeps editing available while skipping a layer, and its export names that layer", async ({ page, request }) => {
  const { root, folder, canvasPath } = await made(request);
  // A filter this version can't draw, written as a later version would.
  const file = path.join(root, ...canvasPath.split("/"));
  await writeFile(
    file,
    (await readFile(file, "utf8")).replace('data-name="Dot"', 'data-name="Dot" data-filter="blur(2px)"'),
  );

  await page.goto("/");
  await noteTabs(page);
  await openCanvas(page, canvasPath);
  await expect(page.locator(".editor-statusbar-problems")).toHaveText("1 problem");
  await expect(page.getByRole("button", { name: "Pixel view" })).toBeEnabled();

  await page.locator('.editor-toolbar-box button[aria-label="More options"]').click();
  await expect(page.locator(".context-menu .has-submenu", { hasText: "Add layer" })).toBeVisible();
  await page.locator(".context-menu button", { hasText: "Export…" }).click();
  const dialog = page.locator(".dialog-panel");
  await expect(dialog).toContainText('The export will leave out one layer: "Dot" (Pragma can\'t draw it).');
  await dialog.locator("button", { hasText: "Export" }).click();
  await expect(dialog.locator(".dialog-title")).toHaveText("Export");
  await dialog.locator("input").first().press("Enter");
  await expect(dialog).toHaveCount(0);

  const exported = await request.get(`/api/file/raw?path=${encodeURIComponent(`${folder}/projects/poster.png`)}`);
  expectNear(await sample(await exported.body()), [RED, RED, RED, BLUE], "the exported PNG");
});

test("keeps an unsupported Vignette intact until deleted and restores it on undo", async ({ page, request }) => {
  const { root, canvasPath } = await made(request);
  const file = path.join(root, canvasPath);
  const read = () => readFile(file, "utf8");
  const raw = `<li data-id="l_5e9c9e0e" data-name="Vignette" data-type="vignette"
        data-settings="-50 77 58" data-opacity="1"></li>`;
  await writeFile(
    file,
    (await read()).replace(/<li [^>]*data-name="Side"/, (side) => `${raw}\n    ${side}`),
  );

  await page.goto("/");
  await noteTabs(page);
  expectNear(await inEditor(page, canvasPath), DRAWN, "the editor");
  const rows = await canvasPanels(page);
  const names = rows.locator(".canvas-layer-name");
  const vignette = rows.filter({ hasText: "Vignette" });
  const problems = page.locator(".editor-statusbar-problems");
  await expect(names).toHaveText(["Dot", "Vignette", "Side"]);
  await expect(vignette.locator(".canvas-layer-warning")).toBeVisible();
  await expect(problems).toHaveText("1 problem");
  await expect(page.locator(".editor-tab.active .editor-tab-lock")).toHaveCount(0);
  await vignette.click();
  await expect(page.getByRole("tabpanel", { name: "Controls" }).locator(".inline-warning")).toContainText(
    'sets data-settings to "-50 77 58"',
  );
  await rows.first().locator(".canvas-layer-eye").click();
  await expect.poll(read).toContain('data-visibility="hidden"');
  expect(await read()).toContain(raw);
  expectNear(await fromDisk(page, file), [RED, RED, RED, BLUE], "the file from disk");
  expectNear(await asPng(request, canvasPath), [RED, RED, RED, BLUE], "the PNG");
  await vignette.click({ button: "right" });
  const items = page.getByRole("menu", { name: "Layer", exact: true }).getByRole("menuitem");
  await expect(items).toHaveText(["Delete"]);
  await items.click();
  await expect(names).toHaveText(["Dot", "Side"]);
  await expect(problems).toBeHidden();
  await expect.poll(read).not.toContain(raw);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(names).toHaveText(["Dot", "Vignette", "Side"]);
  await expect(problems).toHaveText("1 problem");
  await expect.poll(read).toContain(raw);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(problems).toBeHidden();
  await expect.poll(read).not.toContain(raw);
});

test("lists a read-only canvas's problems in the Console and clears its tab lock after repair", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  const file = path.join(root, canvasPath);
  const original = await readFile(file, "utf8");
  await writeFile(
    file,
    original
      .replace('data-format-version="0.5"', 'data-format-version="99.0"')
      .replace('data-name="Side"', 'data-name="Side" data-blend="dissolve"'),
  );
  await page.goto("/");
  await noteTabs(page);
  await openCanvas(page, canvasPath);
  const tab = page.locator(".editor-tab", { hasText: "poster" });
  const lock = tab.locator(".editor-tab-lock");
  const problems = page.locator(".editor-statusbar-problems");
  await expect(lock).toBeVisible();
  await expect(lock).toHaveAttribute("data-tooltip", /Read only/);
  await expect(tab).toHaveAccessibleDescription(/Read only/);
  await expect(page.locator(".editor-canvas .canvas-notice")).toBeHidden();
  await expect(problems).toHaveText("2 problems");
  await problems.click();
  const entry = page.locator(".console-entry-level-warn", { hasText: canvasPath });
  await expect(entry).toBeVisible();
  await expect(entry).toContainText("This canvas is read-only. It is format version 99.0");
  await expect(entry).toContainText('Layer "Side" sets data-blend to "dissolve"');
  await page.getByRole("button", { name: "Close Console" }).click();

  await page.getByRole("button", { name: "New tab" }).first().click();
  await expect(page.locator(".editor-canvas")).toHaveCount(0);
  await expect(lock).toBeVisible();
  await expect(page.locator(".editor-tab.active .editor-tab-lock")).toHaveCount(0);
  await expect(problems).toBeHidden();
  await writeFile(file, original);
  await page.locator(".editor-tab.active .editor-tab-close").click();
  await expect(page.locator(".editor-canvas .canvas-box > li")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Pixel view" })).toBeEnabled();
  await expect(lock).toHaveCount(0);
  await expect(tab).not.toHaveAttribute("aria-description");
  await expect(problems).toBeHidden();
});

test("resizes from ⋮ › Canvas size…, and the editor, the file from disk and the PNG agree", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);

  await page.locator('.editor-toolbar-box button[aria-label="More options"]').click();
  await page.locator(".context-menu button", { hasText: "Canvas size…" }).click();
  const sizeDialog = page.locator(".size-dialog-panel");
  const width = sizeDialog.locator('input[aria-label="Width"]');
  await expect(width).toBeFocused();
  await sizeDialog.locator('button[aria-label="Keep the ratio"]').click();
  await width.fill("40");
  await width.press("Enter");
  await expect(sizeDialog).toHaveCount(0);

  // The ratio is kept, so 20 × 40 becomes 40 × 80, and the centered anchor
  // moves every layer 10 right and 20 down.
  const file = path.join(root, ...canvasPath.split("/"));
  const text = async () => flatTags(await readFile(file, "utf8"));
  await expect.poll(text, { timeout: 10_000 }).toContain('data-width="40" data-height="80"');
  expect(await text()).toMatch(/data-name="Dot"[^>]*data-x="15" data-y="28"/);
  const moved: readonly (readonly [number, number])[] = [
    [0.375, 0.325],
    [0.5, 0.4125],
    [0.3, 0.4125],
    [0.5, 0.675],
  ];
  const box = page.locator(".editor-canvas .canvas-box");
  expectNear(await sample(await box.screenshot(), moved), DRAWN, "the editor");
  expectNear(await fromDisk(page, file, moved), DRAWN, "the file from disk");
  expectNear(await sample(await (await request.get(pictureUrl(canvasPath))).body(), moved), DRAWN, "the PNG");

  const readout = page.locator(".editor-statusbar-readout");
  await expect(readout).toHaveText("2 layers · 40 × 80");
  await readout.click();
  await expect(width).toBeFocused();
  await expect(width).toHaveValue("40");
});

// Opens both sidebars on the canvas: its layers, whose rows it returns, and
// the selected one's settings.
async function canvasPanels(page: Page) {
  if (!(await page.locator("#right-sidebar").isVisible())) await page.locator("#header-right-sidebar-toggle").click();
  await expect(page.getByRole("tabpanel", { name: "Controls" })).toBeVisible();
  const view = page.locator(".canvas-view");
  if (!(await view.isVisible())) await railApp(page).click();
  return view.locator(".canvas-layer-row");
}

async function iconFieldRows(fields: Locator) {
  await expect(fields).toHaveText("");
  return fields.locator(".field-mark").evaluateAll((marks) => {
    const lines = Map.groupBy(marks, (mark) => mark.getBoundingClientRect().top);
    return [...lines.values()].map((line) => line.map((mark) => mark.getAttribute("data-tooltip")));
  });
}

const railApp = (page: Page) => page.locator("#rail").getByRole("button", { name: "Canvas", exact: true });
const railSpace = (page: Page) => page.locator("#rail").getByRole("button", { name: "Space", exact: true });

const fileText = (root: string, canvasPath: string) => async () =>
  flatTags(await readFile(path.join(root, ...canvasPath.split("/")), "utf8"));

test("moves a layer dragged on the stage, pans from empty stage, and the editor, the file from disk and the PNG agree", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const box = page.locator(".editor-canvas .canvas-box");
  const text = fileText(root, canvasPath);

  // Dot, 10 × 10 at 5, 8, moves 5 right and 12 down, onto the blue half.
  const at = await box.boundingBox();
  if (!at) throw new Error("no canvas box");
  const zoom = at.width / SIZE.width;
  await page.mouse.move(at.x + 10 * zoom, at.y + 13 * zoom);
  await page.mouse.down();
  await page.mouse.move(at.x + 15 * zoom, at.y + 25 * zoom, { steps: 8 });
  await page.mouse.up();
  await expect.poll(text, { timeout: 10_000 }).toMatch(/data-name="Dot"[^>]*data-x="10" data-y="20"/);

  const points: readonly (readonly [number, number])[] = [
    [0.25, 0.15],
    [0.5, 0.325],
    [0.75, 0.625],
    [0.25, 0.85],
  ];
  const drawn: Rgb[] = [RED, RED, [0, 128, 128], BLUE];
  expectNear(await sample(await box.screenshot(), points), drawn, "the editor");
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/")), points), drawn, "the file from disk");
  expectNear(await sample(await (await request.get(pictureUrl(canvasPath))).body(), points), drawn, "the PNG");

  // A press beside the canvas pans the view and leaves the file alone.
  const written = await text();
  const stage = await page.locator(".editor-canvas .canvas-stage").boundingBox();
  if (!stage) throw new Error("no stage");
  await page.mouse.move(stage.x + 8, stage.y + 8);
  await page.mouse.down();
  await page.mouse.move(stage.x + 48, stage.y + 28, { steps: 8 });
  await page.mouse.up();
  const panned = await box.boundingBox();
  expect(Math.round((panned?.x ?? 0) - at.x)).toBe(40);
  expect(await text()).toBe(written);
});

test("drags the selected group together, then picks an individual layer with a click", async ({ page, request }) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/pair.canvas.html`;
  await put(root, `${folder}/red.png`, await solid("#ff0000", 10, 10));
  await put(root, `${folder}/blue.png`, await solid("#0000ff", 40, 20));
  const layers: CanvasLayer[] = [
    {
      kind: "group",
      name: "Pair",
      opacity: 1,
      isolation: "isolate",
      layers: [
        { name: "Left", src: "red.png", x: 0, y: 0, opacity: 1 },
        { name: "Right", src: "red.png", x: 20, y: 0, opacity: 1 },
      ],
    },
    { name: "Background", src: "blue.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 40, height: 20, layers }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  const points = [
    [0.125, 0.25],
    [0.625, 0.25],
    [0.375, 0.75],
    [0.875, 0.75],
  ] as const;
  expectNear(await inEditor(page, canvasPath, points), [RED, RED, BLUE, BLUE], "before");
  const rows = await canvasPanels(page);
  await rows.first().click();
  const box = page.locator(".editor-canvas .canvas-box");
  const at = await box.boundingBox();
  if (!at) throw new Error("no canvas box");
  const zoom = at.width / 40;
  await page.mouse.move(at.x + 5 * zoom, at.y + 5 * zoom);
  await page.mouse.down();
  await page.mouse.move(at.x + 15 * zoom, at.y + 15 * zoom, { steps: 8 });
  const moved = [BLUE, BLUE, RED, RED];
  expectNear(await sample(await box.screenshot(), points), moved, "during the drag");
  await page.mouse.up();
  await expect(rows.first()).toHaveAttribute("aria-selected", "true");
  await expect.poll(fileText(root, canvasPath)).toMatch(/data-name="Right"[^>]*data-x="30"[^>]*data-y="10"/);
  expectNear(await asPng(request, canvasPath, points), moved, "the PNG");
  await page.mouse.click(at.x + 35 * zoom, at.y + 15 * zoom);
  await expect(rows.nth(2)).toHaveAttribute("aria-selected", "true");
});

test("hides a layer from its row's eye, which the editor, the file from disk and the PNG leave out", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const rows = await canvasPanels(page);
  const text = fileText(root, canvasPath);

  await rows.first().locator(".canvas-layer-eye").click();
  await expect.poll(text, { timeout: 10_000 }).toMatch(/data-name="Dot"[^>]*data-visibility="hidden"/);
  await expect(rows.first()).toHaveClass(/concealed/);
  await expect(rows.first().locator(".canvas-layer-eye")).toHaveAttribute("aria-label", "Show Dot");
  const bare: Rgb[] = [RED, RED, RED, BLUE];
  const box = page.locator(".editor-canvas .canvas-box");
  expectNear(await sample(await box.screenshot()), bare, "the editor");
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/"))), bare, "the file from disk");
  expectNear(await asPng(request, canvasPath), bare, "the PNG");

  await rows.first().locator(".canvas-layer-eye").click();
  await expect.poll(text, { timeout: 10_000 }).not.toContain("data-visibility");
  expectNear(await sample(await box.screenshot()), DRAWN, "the editor shown again");
});

test("renames, duplicates and deletes a layer from its row's menu", async ({ page, request }) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const rows = await canvasPanels(page);
  const names = rows.locator(".canvas-layer-name");
  const text = fileText(root, canvasPath);
  const menu = (label: string) => page.locator(".context-menu button", { hasText: label });

  const fileMenu = page.getByRole("menu", { name: "File" });
  await rows.first().locator(".canvas-layer-thumb").click({ button: "right" });
  await expect(fileMenu.getByRole("menuitem")).toHaveText([
    "Open",
    "Open in new tab",
    "Open to the side",
    "Reveal in space",
  ]);
  await expect(fileMenu.getByText("Copy path")).toBeVisible();
  await page.keyboard.press("Escape");

  const layerMenu = page.getByRole("menu", { name: "Layer" });
  await rows.first().click({ button: "right" });
  await expect(layerMenu.getByRole("menuitem")).toHaveText([
    "Rename…",
    "Color…",
    "Duplicate",
    "Lock",
    "Embed",
    "Add Mask",
    "Export…",
    "Delete",
  ]);
  await menu("Rename…").click();
  const field = page.locator(".canvas-view .canvas-layer-rename");
  await expect(field).toBeFocused();
  await field.fill("Spot");
  await field.press("Enter");
  await expect.poll(text, { timeout: 10_000 }).toContain('data-name="Spot"');
  await expect(page.locator(".canvas-view .canvas-layer-list")).toBeFocused();

  // F2 renames the selected layer too, and Escape keeps its name.
  await page.keyboard.press("F2");
  await expect(field).toHaveValue("Spot");
  await field.fill("Gone");
  await field.press("Escape");
  await expect(names).toHaveText(["Spot", "Side"]);

  await rows.first().click({ button: "right" });
  await menu("Duplicate").click();
  await expect(names).toHaveText(["Spot 2", "Spot", "Side"]);
  await expect(rows.first()).toHaveAttribute("aria-selected", "true");
  await expect
    .poll(text, { timeout: 10_000 })
    .toMatch(/data-name="Spot 2"[^>]*data-x="5" data-y="8"[\s\S]*data-name="Spot"/);

  await rows.first().click({ button: "right" });
  await menu("Delete").click();
  await expect(names).toHaveText(["Spot", "Side"]);
  await expect(rows.first()).toHaveAttribute("aria-selected", "true");
  await expect.poll(text, { timeout: 10_000 }).not.toContain("Spot 2");

  // A right-click on the stage selects the layer there and opens its menu.
  const at = await page.locator(".editor-canvas .canvas-box").boundingBox();
  if (!at) throw new Error("no canvas box");
  const zoom = at.width / SIZE.width;
  await page.mouse.click(at.x + 2 * zoom, at.y + 30 * zoom, { button: "right" });
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(layerMenu.locator(":scope > :nth-last-child(-n+3) > .context-menu-name")).toHaveText([
    "Reveal in space",
    "Copy path",
    "Delete",
  ]);

  // Off every layer, it opens the canvas's rows and keeps the selection.
  await page.keyboard.press("Escape");
  await expect(layerMenu).toHaveCount(0);
  await page.mouse.click(at.x - 12, at.y + at.height / 2, { button: "right" });
  const canvasMenu = page.getByRole("menu", { name: "Canvas", exact: true });
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await canvasMenu.locator(".has-submenu", { hasText: "Guides" }).hover();
  const square = canvasMenu.getByRole("menuitemcheckbox", { name: "1:1", exact: true });
  await square.click();
  await expect(square).toHaveAttribute("aria-checked", "true");
  await square.click();
  await expect(square).toHaveAttribute("aria-checked", "false");
  await canvasMenu.getByRole("menuitem", { name: "Canvas size…" }).click();
  const sizes = page.getByRole("dialog");
  await expect(sizes).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sizes).toHaveCount(0);

  await page.mouse.click(at.x + 2 * zoom, at.y + 30 * zoom, { button: "right" });
  await layerMenu.getByRole("menuitem", { name: "Open", exact: true }).click();
  await expect(page.locator('.editor-tab[aria-selected="true"] .editor-tab-label')).toHaveText("side");
});

test("exports one layer from its row, trimmed or at the canvas's size, hidden and as changed beside the dialog, and not from the stage", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  // As large as the canvas, but clear along its left edge.
  const cutout = sharp(await solid("#ffffff", SIZE.width - 1, SIZE.height))
    .ensureAlpha()
    .extend({ left: 1, background: { r: 0, g: 0, b: 0, alpha: 0 } });
  await put(root, `${folder}/art/cutout.png`, await cutout.png().toBuffer());
  const layers: CanvasLayer[] = [
    { name: "Dot", src: `/${folder}/art/dot.png`, x: 5, y: 8, opacity: 0.5 },
    { name: "Cutout", src: `/${folder}/art/cutout.png`, x: 0, y: 0, opacity: 1 },
    { name: "Side", src: `/${folder}/art/side.jpg`, x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ ...SIZE, layers }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath, POINTS, layers.length);
  const rows = await canvasPanels(page);
  const menu = page.getByRole("menu", { name: "Layer" });
  const dialog = page.locator(".dialog-panel");
  const extent = dialog.getByRole("group", { name: "Size", exact: true });
  const exporting = async () => {
    await rows.first().locator(".canvas-layer-name").click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Export…" }).click();
    await expect(dialog.locator(".dialog-title")).toHaveText("Export layer");
    await expect(dialog.getByLabel("Name")).toHaveValue("Dot");
    await expect(extent.getByRole("button", { name: "Trimmed" })).toHaveAttribute("aria-pressed", "true");
  };
  const read = async (picture: Buffer) => {
    const { data, info } = await sharp(picture).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x + 1) * 4)];
    return { size: [info.width, info.height], at };
  };

  // Size is offered only where the image is smaller than the canvas once
  // trimmed, which the image itself says.
  for (const [name, offered] of [
    ["Side", false],
    ["Cutout", true],
  ] as const) {
    const judged = page.waitForResponse((response) => response.url().includes("&trim=1"));
    await rows.filter({ hasText: name }).locator(".canvas-layer-name").click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Export…" }).click();
    await (await judged).finished();
    await expect(extent).toBeVisible({ visible: offered });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
  }

  await exporting();
  const tops = [dialog.getByLabel("Name"), extent, dialog.getByLabel("Format")].map(
    async (field) => (await field.boundingBox())?.y,
  );
  const [name, size, format] = await Promise.all(tops);
  expect(size).toBeGreaterThan(name ?? Infinity);
  expect(format).toBeGreaterThan(size ?? Infinity);
  const opacity = page.getByRole("textbox", { name: "Opacity" });
  await opacity.fill("40");
  await opacity.press("Enter");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const saved = await request.get(`/api/file/raw?path=${encodeURIComponent(`${folder}/projects/Dot.png`)}`);
  const trimmed = await read(await saved.body());
  expect(trimmed.size).toEqual([10, 10]);
  expect([trimmed.at(0, 0), trimmed.at(9, 9)]).toEqual([
    [0, 255, 0, 102],
    [0, 255, 0, 102],
  ]);

  await rows.first().locator(".canvas-layer-eye").click();
  await exporting();
  await dialog.getByLabel("Format").selectOption({ label: "WebP" });
  const fileSize = dialog.locator(".export-size");
  await expect(fileSize).toHaveText(/^File size: \d/);
  await extent.getByRole("button", { name: "Full canvas" }).click();
  await expect(fileSize).toHaveAttribute("aria-busy", "true");
  await expect(fileSize).toHaveAttribute("aria-busy", "false");
  const [said] = (await fileSize.innerText()).match(/\d.*$/) ?? [];
  await dialog.getByRole("button", { name: "This device" }).click();
  const downloading = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("Dot.webp");
  const webp = await readFile(await download.path());
  expect(formatFileSize(webp.byteLength)).toBe(said);
  const whole = await read(webp);
  expect(whole.size).toEqual([SIZE.width, SIZE.height]);
  expect([whole.at(0, 0)[3], whole.at(10, 13)[3]]).toEqual([0, 102]);
  await expect(dialog).toHaveCount(0);

  const box = await page.locator(".editor-canvas .canvas-box").boundingBox();
  if (!box) throw new Error("no canvas box");
  const zoom = box.width / SIZE.width;
  await page.mouse.click(box.x + 2 * zoom, box.y + 30 * zoom, { button: "right" });
  await expect(menu.getByRole("menuitem", { name: "Duplicate" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Export…" })).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("merges a range from the keyboard and a toggled selection by right-click, each in one undo step", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/poster.canvas.html`;
  await put(root, `${folder}/red.png`, await solid("#ff0000", 32, 32));
  await put(root, `${folder}/green.png`, await solid("#00ff00", 32, 32));
  const layers: CanvasLayer[] = [
    { name: "Tint", src: "green.png", x: 0, y: 0, opacity: 0.5 },
    { name: "Left", src: "red.png", x: 16, y: 0, opacity: 1 },
    { name: "Right", src: "red.png", x: 64, y: 0, opacity: 1 },
    { kind: "solid", name: "Paper", color: "#0000ff", opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 96, height: 32, layers }, canvasPath));
  const points = [8, 24, 40, 56, 80].map((x) => [x / 96, 0.5] as const);
  const wanted: Rgb[] = [[0, 128, 128], HALF_GREEN_ON_RED, RED, BLUE, RED];
  await page.addLocatorHandler(page.getByRole("button", { name: "Don't trust" }), (button) => button.click());
  await page.goto("/");
  await noteTabs(page);
  expectNear(await inEditor(page, canvasPath, points, 4), wanted, "the original");
  const rows = await canvasPanels(page);
  const names = rows.locator(".canvas-layer-name");
  const chosen = page.locator('.canvas-view .canvas-layer-row[aria-selected="true"] .canvas-layer-name');
  const menu = page.getByRole("menu", { name: "Selected layers" });
  const merge = menu.getByRole("menuitem", { name: "Merge layers", exact: true });
  const text = fileText(root, canvasPath);
  const before = await text();

  await names.first().click();
  await names.nth(2).click({ modifiers: ["Shift"] });
  await expect(chosen).toHaveText(["Tint", "Left", "Right"]);
  await expect(page.locator(".canvas-view").getByRole("button", { name: "Merge layers" })).toHaveCount(0);
  await page.mouse.move(0, 0);
  await page.keyboard.press("Shift+F10");
  await expect(menu.getByRole("menuitem")).toHaveText(["Color…", "Merge layers", "Duplicate", "Lock", "Delete"]);
  await expect(menu.locator(".menu-item-separated")).toHaveText(["Merge layers", "Duplicate", "Delete"]);
  const remove = menu.getByRole("menuitem", { name: "Delete", exact: true });
  const idle = await remove.evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.keyboard.press("End");
  await expect(remove).not.toHaveCSS("background-color", idle);
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(names).toHaveText(["Merged layer", "Paper"]);
  await expect(chosen).toHaveText("Merged layer");
  await expect(menu).toBeHidden();
  await expect.poll(text).toContain("poster.canvas/");
  const merged = await text();
  // Paper must still show through the gap between the two red squares.
  expect((await sharp(path.join(root, folder, importedSrc(merged))).stats()).isOpaque).toBe(false);
  expectNear(await fromDisk(page, path.join(root, canvasPath), points), wanted, "the file from disk");
  expectNear(await asPng(request, canvasPath, points), wanted, "the PNG");

  await page.keyboard.press("ControlOrMeta+z");
  await expect(names).toHaveText(["Tint", "Left", "Right", "Paper"]);
  await expect.poll(text).toBe(before);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(text).toBe(merged);
  await page.reload();
  expectNear(await inEditor(page, canvasPath, points), wanted, "the reopened editor");

  await canvasPanels(page);
  await names.first().click();
  await names.last().click({ modifiers: ["ControlOrMeta"] });
  await names.first().click({ button: "right" });
  await expect(merge).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(chosen).toHaveText(["Merged layer", "Paper"]);
  await names.first().click({ button: "right" });
  await merge.click();
  await expect(rows).toHaveCount(1);
  await expect.poll(text).not.toContain('data-name="Paper"');
  expectNear(await asPng(request, canvasPath, points), wanted, "the PNG after the second merge");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toBe(merged);
  expectNear(await asPng(request, canvasPath, points), wanted, "the PNG after undoing the second merge");
});

test("selects no layer from empty stage, deletes the one clicked with Delete, and takes that back with Undo and Redo", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const rows = await canvasPanels(page);
  const names = rows.locator(".canvas-layer-name");
  const chosen = page.locator('.canvas-view .canvas-layer-row[aria-selected="true"] .canvas-layer-name');
  const text = fileText(root, canvasPath);
  const written = await text();
  const at = await page.locator(".editor-canvas .canvas-box").boundingBox();
  const stage = await page.locator(".editor-canvas .canvas-stage").boundingBox();
  if (!at || !stage) throw new Error("no canvas box");
  const zoom = at.width / SIZE.width;
  await expect(chosen).toHaveText("Dot");

  await page.mouse.click(stage.x + 8, stage.y + 8);
  await expect(chosen).toHaveCount(0);

  // Dot, 10 × 10 at 5, 8.
  await page.mouse.click(at.x + 10 * zoom, at.y + 13 * zoom);
  await expect(chosen).toHaveText("Dot");
  await page.keyboard.press("Delete");
  await expect(names).toHaveText(["Side"]);
  await expect(chosen).toHaveText("Side");
  await expect.poll(text, { timeout: 10_000 }).not.toContain('data-name="Dot"');

  await page.keyboard.press("ControlOrMeta+z");
  await expect(names).toHaveText(["Dot", "Side"]);
  await expect(chosen).toHaveText("Dot");
  await expect.poll(text, { timeout: 10_000 }).toBe(written);

  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(names).toHaveText(["Side"]);
  await expect.poll(text, { timeout: 10_000 }).not.toContain('data-name="Dot"');
});

test("selects an area with Marquee and Lasso from ⋮ › Tools, leaving the file alone, places text with Type and pans with Hand", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const rows = await canvasPanels(page);
  const names = rows.locator(".canvas-layer-name");
  const chosen = page.locator('.canvas-view .canvas-layer-row[aria-selected="true"] .canvas-layer-name');
  const text = fileText(root, canvasPath);
  const written = await text();
  const readout = page.locator(".editor-statusbar-wordcount").first();
  const tools = page.locator(".canvas-tools");
  const tool = (name: string) => tools.locator(`button[data-tool="${name}"]`);
  const stage = page.locator(".editor-canvas .canvas-stage");
  const outline = page.locator(".editor-canvas .canvas-selection");
  const box = page.locator(".editor-canvas .canvas-box");
  const at = await box.boundingBox();
  if (!at) throw new Error("no canvas box");
  const zoom = at.width / SIZE.width;
  const point = (x: number, y: number) => [at.x + x * zoom, at.y + y * zoom] as const;

  await expect(tools).toBeHidden();
  await page.locator('.editor-toolbar-box button[aria-label="More options"]').click();
  await page.locator(".context-menu button", { hasText: "Tools" }).click();
  await expect(tools).toBeVisible();
  await expect(tool("move")).toHaveAttribute("aria-pressed", "true");
  await expect(chosen).toHaveText("Dot");
  await expect(outline).toBeVisible();

  // From beside the canvas, held inside its edges, and no pan.
  await tool("marquee").click();
  await expect(stage).toHaveAttribute("data-tool", "marquee");
  await expect(outline).toBeHidden();
  await page.mouse.move(at.x - 20, at.y + 2 * zoom);
  await page.mouse.down();
  await page.mouse.move(...point(6, 10), { steps: 4 });
  await page.mouse.move(...point(12, 20), { steps: 4 });
  await page.mouse.up();
  await expect(readout).toHaveText("Selection 12 × 18 · 20 × 40");
  expect((await box.boundingBox())?.x).toBe(at.x);
  // The pointer is over the canvas: a tool not picked is as gray as ⋮.
  const gray = await page
    .locator('.editor-toolbar-box button[aria-label="More options"]')
    .evaluate((button) => getComputedStyle(button).color);
  await expect(tool("move")).toHaveCSS("color", gray);
  await expect(tool("marquee")).not.toHaveCSS("color", gray);
  await expect(chosen).toHaveText("Dot");
  await page.keyboard.press("Escape");
  await expect(readout).toHaveText("2 layers · 20 × 40");

  // Alt pressed partway through a Lasso drag draws a straight side, and let go
  // draws on freehand; the button stays down.
  await tool("lasso").click();
  const line = page.locator(".editor-canvas .canvas-area-ants");
  const icon = () =>
    tool("lasso")
      .locator(".toolbar-column-glyph")
      .evaluate((glyph: HTMLElement) => glyph.style.getPropertyValue("--column-glyph"));
  const sides = async () => ((await line.getAttribute("d")) ?? "").split("L").length - 1;
  await page.mouse.move(...point(2, 4));
  // Its button shows the Polygon lasso for as long, ahead of a press too.
  await page.keyboard.down("Alt");
  expect(await icon()).toBe("var(--icon-lasso-polygon)");
  await page.keyboard.up("Alt");
  expect(await icon()).toBe("var(--icon-lasso)");
  await page.mouse.down();
  await page.mouse.move(...point(8, 5), { steps: 4 });
  await expect(readout).toHaveText("Hold Alt for straight sides");
  const before = await sides();
  await page.keyboard.down("Alt");
  await expect(readout).toHaveText("Let go of Alt to go on freehand");
  expect(await icon()).toBe("var(--icon-lasso-polygon)");
  await page.mouse.move(...point(12, 16), { steps: 4 });
  await page.mouse.move(...point(18, 6), { steps: 4 });
  expect(await sides()).toBe(before + 1);
  await page.keyboard.up("Alt");
  await expect(readout).toHaveText("Hold Alt for straight sides");
  expect(await icon()).toBe("var(--icon-lasso)");
  await page.mouse.move(...point(18, 20), { steps: 4 });
  expect(await sides()).toBe(before + 5);

  // Alt held as the button lifts keeps the outline open for clicks.
  await page.keyboard.down("Alt");
  await page.mouse.up();
  await expect(readout).toHaveText("Click to add a point · let go of Alt to close");
  await page.mouse.click(...point(12, 28));
  await page.mouse.move(...point(4, 38));
  await page.keyboard.up("Alt");
  await expect(readout).toHaveText("Selection 16 × 24 · 20 × 40");
  await page.keyboard.press("Escape");
  await expect(readout).toHaveText("2 layers · 20 × 40");

  // Pointing at a tool with shapes lists them in its tooltip's place, and the
  // list goes as the pointer does.
  const shapes = page.getByRole("menu", { name: "Lasso tools" });
  await tool("lasso").hover();
  await expect(shapes).toBeVisible();
  await expect(page.locator(".tooltip")).toBeHidden();
  await page.mouse.move(...point(2, 4));
  await expect(shapes).toBeHidden();

  // A second click on the tool in use, or a right-click, lists its shapes.
  await tool("lasso").click({ button: "right" });
  await page.locator(".context-menu [role^=menuitem]", { hasText: "Polygon lasso" }).click();
  await expect(tool("lasso")).toHaveAttribute("aria-label", "Polygon lasso tool");
  for (const [x, y] of [
    [2, 4],
    [16, 4],
    [16, 30],
  ]) {
    await page.mouse.click(...point(x, y));
  }
  await expect(readout).toHaveText("Click to add a point · click the first point or double-click to close");
  await page.mouse.click(...point(2, 4));
  await expect(readout).toHaveText("Selection 14 × 26 · 20 × 40");
  await page.keyboard.press("ControlOrMeta+d");
  await expect(readout).toHaveText("2 layers · 20 × 40");
  expect(await text()).toBe(written);

  // Type places a line at the click, above the selected layer, and types.
  await page.keyboard.press("t");
  await expect(tool("type")).toHaveAttribute("aria-pressed", "true");
  await page.mouse.click(...point(4, 34));
  await page.keyboard.type("Hi");
  await page.keyboard.press("Escape");
  await expect(names).toHaveText(["Hi", "Dot", "Side"]);
  await expect.poll(text, { timeout: 10_000 }).toMatch(/data-name="Hi"[^>]*data-x="4"/);

  // Hand pans from over a layer, on past the stage's edge, and changes
  // nothing.
  const placed = await text();
  await page.keyboard.press("h");
  await expect(tool("hand")).toHaveAttribute("aria-pressed", "true");
  await expect(stage).toHaveCSS("cursor", "grab");
  // Whole pixels, as a mouse event reports them.
  const [layerX, layerY] = point(10, 13).map(Math.round);
  const edge = Math.round((await stage.boundingBox())?.x ?? 0);
  await page.mouse.move(layerX, layerY);
  await page.mouse.down();
  await page.mouse.move(edge - 20, layerY + 30, { steps: 4 });
  await expect(stage).toHaveCSS("cursor", "grabbing");
  await page.mouse.up();
  const panned = await box.boundingBox();
  expect(panned?.x).toBeCloseTo(at.x + edge - 20 - layerX, 0);
  expect(panned?.y).toBeCloseTo(at.y + 30, 0);
  await expect(chosen).toHaveText("Hi");
  expect(await text()).toBe(placed);

  // The middle button lights Hand while it pans, the tool picked kept.
  await page.keyboard.press("m");
  await page.mouse.move(edge + 60, layerY);
  await page.mouse.down({ button: "middle" });
  await expect(tool("hand")).toHaveAttribute("aria-pressed", "true");
  await expect(tool("marquee")).toHaveAttribute("aria-pressed", "false");
  await expect(stage).toHaveAttribute("data-tool", "marquee");
  await page.mouse.up({ button: "middle" });
  await expect(tool("hand")).toHaveAttribute("aria-pressed", "false");
  await expect(tool("marquee")).toHaveAttribute("aria-pressed", "true");

  // Close leaves Move picked; a tool's key opens the column again.
  await tools.locator(".canvas-tools-close").click();
  await expect(tools).toBeHidden();
  await expect(stage).toHaveAttribute("data-tool", "move");
  await page.keyboard.press("m");
  await expect(tools).toBeVisible();
  await expect(tool("marquee")).toHaveAttribute("aria-pressed", "true");
  await tools.locator(".canvas-tools-close").click();
});

test("moves the selected layer by a part the canvas crops, and pans from any other's", async ({ page, request }) => {
  const { root, canvasPath } = await made(request);
  // Dot past the canvas's right edge, all of it.
  const file = path.join(root, ...canvasPath.split("/"));
  const parsed = parseCanvasFile(await readFile(file, "utf8"));
  if (!parsed) throw new Error("no canvas");
  const [dot, side] = parsed.layers as CanvasImageLayer[];
  await writeFile(file, newCanvasHtml({ ...SIZE, layers: [{ ...dot, x: 24 }, side] }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath, []);
  const rows = await canvasPanels(page);
  const text = fileText(root, canvasPath);
  const written = await text();
  const box = page.locator(".editor-canvas .canvas-box");
  const drag = async (x: number, y: number, by: number) => {
    const at = await box.boundingBox();
    if (!at) throw new Error("no canvas box");
    const zoom = at.width / SIZE.width;
    const start = [at.x + x * zoom, at.y + y * zoom] as const;
    await page.mouse.move(...start);
    await page.mouse.down();
    await page.mouse.move(start[0] + by * zoom, start[1], { steps: 4 });
    await page.mouse.up();
    return (((await box.boundingBox())?.x ?? 0) - at.x) / zoom;
  };

  await rows.filter({ hasText: "Side" }).click();
  expect(await drag(29, 13, -4)).toBeCloseTo(-4, 0);
  expect(await text()).toBe(written);

  await rows.filter({ hasText: "Dot" }).click();
  expect(await drag(29, 13, -14)).toBe(0);
  await expect.poll(text, { timeout: 10_000 }).toMatch(/data-name="Dot"[^>]*data-x="10"/);
});

test("draws a shape by a drag with the Shape tool, strokes it and places one by a click, Move picked after each, and the editor, the file from disk and the PNG agree", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const rows = await canvasPanels(page);
  const names = rows.locator(".canvas-layer-name");
  const text = fileText(root, canvasPath);
  const written = await text();
  const readout = page.locator(".editor-statusbar-wordcount").first();
  const tools = page.locator(".canvas-tools");
  const tool = (name: string) => tools.locator(`button[data-tool="${name}"]`);
  const stage = page.locator(".editor-canvas .canvas-stage");
  const items = page.locator(".editor-canvas .canvas-box > li");
  const box = page.locator(".editor-canvas .canvas-box");
  const at = await box.boundingBox();
  if (!at) throw new Error("no canvas box");
  const zoom = at.width / SIZE.width;
  const point = (x: number, y: number) => [at.x + x * zoom, at.y + y * zoom] as const;

  // Escape drops the one being drawn and keeps the tool.
  await stage.focus();
  await page.keyboard.press("u");
  await expect(tool("shape")).toHaveAttribute("aria-label", "Rectangle tool");
  await expect(readout).toHaveText("Drag to draw a rectangle, or click to place one");
  await page.mouse.move(...point(2, 28));
  await page.mouse.down();
  await page.mouse.move(...point(8, 34), { steps: 4 });
  await expect(items).toHaveCount(3);
  await expect(readout).toHaveText("6 × 6");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(items).toHaveCount(2);
  await expect(stage).toHaveAttribute("data-tool", "shape");
  expect(await text()).toBe(written);

  await page.mouse.move(...point(2, 28));
  await page.mouse.down();
  await page.mouse.move(...point(10, 38), { steps: 4 });
  await page.mouse.up();
  await expect(names).toHaveText(["Rectangle", "Dot", "Side"]);
  await expect(tool("move")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".editor-canvas .canvas-selection")).toBeVisible();

  // A new shape's stroke is at hand in its settings.
  const width = page.getByRole("textbox", { name: "Stroke width", exact: true });
  await expect(width).toBeDisabled();
  await page.getByRole("button", { name: "Stroke color: none" }).click();
  await page.getByRole("button", { name: "Set custom color" }).click();
  await page.keyboard.type("#ff0000");
  await page.keyboard.press("Enter");
  const stroke = page.getByRole("slider", { name: "Stroke width", exact: true });
  await stroke.press("End");
  await expect(width).toHaveValue("100 px");
  await width.fill("175");
  await width.press("Enter");
  await expect(width).toHaveValue("175 px");
  await expect(stroke).toHaveValue("100");
  await width.fill("2");
  await width.press("Enter");
  await page.getByRole("button", { name: "Inside", exact: true }).click();
  await expect.poll(text, { timeout: 10_000 }).toMatch(/data-stroke="2 #ff0000 inside"/);

  // The second click of a double click is Move's, and leaves the view alone.
  await stage.focus();
  await page.keyboard.press("Shift+U");
  await expect(tool("shape")).toHaveAttribute("aria-label", "Ellipse tool");
  await page.mouse.dblclick(...point(15, 34));
  await expect(names).toHaveText(["Ellipse", "Rectangle", "Dot", "Side"]);
  expect(await box.boundingBox()).toEqual(at);
  await expect(tool("move")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(text, { timeout: 10_000 }).toMatch(/data-shape="ellipse"/);

  const drawn = [
    [6 / 20, 33 / 40],
    [3 / 20, 33 / 40],
    [15 / 20, 34 / 40],
    [18.5 / 20, 30.5 / 40],
    [0.5 / 20, 33 / 40],
  ] as const;
  const BLACK: Rgb = [0, 0, 0];
  const wanted = [BLACK, RED, BLACK, BLUE, BLUE];
  await page.mouse.move(at.x - 60, at.y);
  expectNear(await asPng(request, canvasPath, drawn), wanted, "the PNG");
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/")), drawn), wanted, "the file from disk");
  await page.reload();
  await expect(items).toHaveCount(4);
  expectNear(await inEditor(page, canvasPath, drawn, 4), wanted, "the editor");
  await tools.locator(".canvas-tools-close").click();
});

test("draws a line by a drag, pulls an end by its handle and gives it a head, the editor, the file from disk and the PNG agreeing", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const names = (await canvasPanels(page)).locator(".canvas-layer-name");
  const text = fileText(root, canvasPath);
  const readout = page.locator(".editor-statusbar-wordcount").first();
  const tools = page.locator(".canvas-tools");
  const stage = page.locator(".editor-canvas .canvas-stage");
  const items = page.locator(".editor-canvas .canvas-box > li");
  const at = await page.locator(".editor-canvas .canvas-box").boundingBox();
  if (!at) throw new Error("no canvas box");
  const zoom = at.width / SIZE.width;
  const point = (x: number, y: number) => [at.x + x * zoom, at.y + y * zoom] as const;

  await stage.focus();
  await page.keyboard.press("u");
  for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+U");
  await expect(tools.locator('button[data-tool="shape"]')).toHaveAttribute("aria-label", "Line tool");
  await page.mouse.move(...point(3, 24));
  await page.mouse.down();
  await page.mouse.move(...point(12, 34), { steps: 4 });
  await expect(readout).toHaveText("13 px · 48°");
  await page.mouse.up();
  await expect(names).toHaveText(["Line", "Dot", "Side"]);
  await expect(stage).toHaveAttribute("data-tool", "move");

  // Shift holds it level as its end is pulled.
  const handles = page.locator(".canvas-line-handle:visible");
  await expect(handles).toHaveCount(2);
  await handles.last().hover();
  await page.mouse.down();
  await page.keyboard.down("Shift");
  await page.mouse.move(...point(17, 25), { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect.poll(text, { timeout: 10_000 }).toMatch(/data-x="3" data-y="24" data-width="14" data-height="1"/);

  const set = async (label: string, value: string) => {
    const input = page.getByRole("textbox", { name: label, exact: true });
    await input.fill(value);
    await input.press("Enter");
  };
  await set("Thickness", "2");
  await page.getByRole("button", { name: "End arrowhead: None" }).click();
  await page.getByRole("menuitemradio", { name: "Circle" }).click();
  await set("End Y", "34");
  await set("Start Y", "34");
  await expect
    .poll(text, { timeout: 10_000 })
    .toMatch(/data-y="34" data-width="14" data-height="1" .*data-thickness="2" data-arrowheads="none circle"/);

  // A press between its ends drags it whole.
  await page.mouse.move(...point(5, 34));
  await page.mouse.down();
  await page.mouse.move(...point(5, 30), { steps: 4 });
  await page.mouse.up();
  await expect.poll(text, { timeout: 10_000 }).toMatch(/data-x="3" data-y="30"/);

  // The line, its head past its thickness, and clear above and below the line.
  const drawn = [
    [6 / 20, 30 / 40],
    [13 / 20, 27.5 / 40],
    [6 / 20, 27.5 / 40],
    [6 / 20, 33 / 40],
  ] as const;
  const BLACK: Rgb = [0, 0, 0];
  const wanted = [BLACK, BLACK, BLUE, BLUE];
  await page.mouse.move(at.x - 60, at.y);
  expectNear(await asPng(request, canvasPath, drawn), wanted, "the PNG");
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/")), drawn), wanted, "the file from disk");
  await page.reload();
  await expect(items).toHaveCount(3);
  expectNear(await inEditor(page, canvasPath, drawn, 3), wanted, "the editor");

  // The next line starts like this one, after a reload too.
  await stage.focus();
  await page.keyboard.press("u");
  for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+U");
  await page.mouse.move(...point(3, 10));
  await page.mouse.down();
  await page.mouse.move(...point(15, 10), { steps: 4 });
  await page.mouse.up();
  await expect(items).toHaveCount(4);
  await expect
    .poll(text, { timeout: 10_000 })
    .toMatch(/data-x="3" data-y="10" data-width="12" .*data-thickness="2" data-arrowheads="none circle"/);
  await tools.locator(".canvas-tools-close").click();
});

test("draws a path with the Pen, undoes a point, moves one and closes it, the editor, the file from disk and the PNG agreeing", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const names = (await canvasPanels(page)).locator(".canvas-layer-name");
  const text = fileText(root, canvasPath);
  const readout = page.locator(".editor-statusbar-wordcount").first();
  const tools = page.locator(".canvas-tools");
  const stage = page.locator(".editor-canvas .canvas-stage");
  const items = page.locator(".editor-canvas .canvas-box > li");
  const at = await page.locator(".editor-canvas .canvas-box").boundingBox();
  if (!at) throw new Error("no canvas box");
  const zoom = at.width / SIZE.width;
  const point = (x: number, y: number) => [at.x + x * zoom, at.y + y * zoom] as const;
  const click = async (x: number, y: number) => {
    await page.mouse.move(...point(x, y));
    await page.mouse.down();
    await page.mouse.up();
  };

  await stage.focus();
  await page.keyboard.press("p");
  await expect(tools.locator('button[data-tool="pen"]')).toHaveAttribute("aria-pressed", "true");
  await expect(stage).toHaveCSS("cursor", /^url\("data:image\/svg/);
  await click(4, 24);
  await expect(items).toHaveCount(2);
  await click(16, 24);
  await expect(names).toHaveText(["Path", "Dot", "Side"]);
  await click(16, 30);
  await page.keyboard.press("ControlOrMeta+z");
  await click(16, 36);
  await expect
    .poll(text, { timeout: 10_000 })
    .toMatch(/data-width="12" data-height="12" .*data-path="M0 0 L100 0 L100 100"/);
  await click(4, 36);
  await page.mouse.move(...point(4, 24));
  await expect(readout).toHaveText("Click to close the path");
  await click(4, 24);
  await expect.poll(text, { timeout: 10_000 }).toMatch(/data-path="M0 0 L100 0 L100 100 L0 100 Z"/);
  await expect(stage).toHaveAttribute("data-tool", "pen");

  // A drag moves the point, and Controls says where it is.
  await page.mouse.move(...point(4, 36));
  await page.mouse.down();
  await page.mouse.move(...point(4, 32), { steps: 4 });
  await page.mouse.up();
  await expect(page.getByLabel("Point Y", { exact: true })).toHaveValue("32");
  await page.getByLabel("Point Y", { exact: true }).fill("36");
  await page.getByLabel("Point Y", { exact: true }).press("Enter");
  await expect.poll(text, { timeout: 10_000 }).toMatch(/data-path="M0 0 L100 0 L100 100 L0 100 Z"/);
  await page.getByRole("textbox", { name: "Stroke width", exact: true }).fill("5");
  await page.getByRole("textbox", { name: "Stroke width", exact: true }).press("Enter");
  await expect.poll(text, { timeout: 10_000 }).toContain('data-stroke="5 #000000 center"');

  // Its stroke along the top and the left, clear of the selection's own line,
  // and nothing inside it or around it.
  const drawn = [
    [10 / 20, 25 / 40],
    [5 / 20, 30 / 40],
    [10 / 20, 30 / 40],
    [10 / 20, 39 / 40],
  ] as const;
  const BLACK: Rgb = [0, 0, 0];
  const wanted = [BLACK, BLACK, BLUE, BLUE];
  await page.mouse.move(at.x - 60, at.y);
  expectNear(await asPng(request, canvasPath, drawn), wanted, "the PNG");
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/")), drawn), wanted, "the file from disk");
  await page.reload();
  await expect(items).toHaveCount(3);
  expectNear(await inEditor(page, canvasPath, drawn, 3), wanted, "the editor");

  // The next path starts like this one, after a reload too.
  await stage.focus();
  await page.keyboard.press("p");
  await click(4, 10);
  await click(16, 10);
  await expect(names).toHaveText(["Path 2", "Path", "Dot", "Side"]);
  await expect
    .poll(text, { timeout: 10_000 })
    .toMatch(/data-y="10" data-width="12" data-height="1" .*data-path="M0 0 L100 0" data-stroke="5 #000000 center"/);
  await tools.locator(".canvas-tools-close").click();
});

test("fills the canvas along a drag with the Gradient tool, moves an end by its handle, and the editor, the file from disk and the PNG agree", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const names = (await canvasPanels(page)).locator(".canvas-layer-name");
  const text = fileText(root, canvasPath);
  const written = await text();
  const readout = page.locator(".editor-statusbar-wordcount").first();
  const tools = page.locator(".canvas-tools");
  const stage = page.locator(".editor-canvas .canvas-stage");
  const items = page.locator(".editor-canvas .canvas-box > li");
  const line = page.locator(".editor-canvas .canvas-gradient-line");
  const at = await page.locator(".editor-canvas .canvas-box").boundingBox();
  if (!at) throw new Error("no canvas box");
  const zoom = at.width / SIZE.width;
  const point = (x: number, y: number) => [at.x + x * zoom, at.y + y * zoom] as const;

  // Escape drops the one being drawn and keeps the tool.
  await stage.focus();
  await page.keyboard.press("Shift+G");
  await expect(tools.locator('button[data-tool="gradient"]')).toHaveAttribute("aria-pressed", "true");
  await expect(readout).toHaveText("Drag to add a linear gradient");
  await page.mouse.move(...point(10, 0));
  await page.mouse.down();
  await page.mouse.move(...point(4, 20), { steps: 4 });
  await expect(items).toHaveCount(3);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(items).toHaveCount(2);
  expect(await text()).toBe(written);

  await page.mouse.move(...point(10, 0));
  await page.mouse.down();
  await page.mouse.move(...point(10, 20), { steps: 4 });
  await page.mouse.up();
  await expect(names).toHaveText(["Gradient", "Dot", "Side"]);
  await expect(stage).toHaveAttribute("data-tool", "gradient");
  await expect(readout).toHaveText("Drag to redraw, or click the line to add a stop");
  // Its handle takes the press from the pan and from a new line; Shift holds
  // the line upright.
  await line.locator('[data-end="to"]').hover();
  await page.mouse.down();
  await page.keyboard.down("Shift");
  await page.mouse.move(...point(11, 40), { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(names).toHaveText(["Gradient", "Dot", "Side"]);
  await expect
    .poll(text, { timeout: 10_000 })
    .toMatch(/data-gradient="linear 50(\.\d+)? -?0?(\.\d+)? 50(\.\d+)? (99|100)(\.\d+)?, #000000 1 0, #000000 0 100"/);

  // A click on the line adds a stop, and one pulled off it goes.
  const stops = line.locator(".canvas-gradient-stop");
  const drawnText = await text();
  await page.mouse.click(...point(10, 20));
  await expect(stops).toHaveCount(3);
  const added = await stops.nth(1).boundingBox();
  if (!added) throw new Error("no stop");
  await page.mouse.move(added.x + added.width / 2, added.y + added.height / 2);
  await page.mouse.down();
  await page.mouse.move(added.x - 90, added.y, { steps: 4 });
  await page.mouse.up();
  await expect(stops).toHaveCount(2);
  await expect.poll(text, { timeout: 10_000 }).toBe(drawnText);

  // Black at a quarter and at three quarters of the way to clear.
  const drawn = [
    [16.5 / 20, 10.5 / 40],
    [16.5 / 20, 30.5 / 40],
  ] as const;
  const wanted: Rgb[] = [
    [67, 0, 0],
    [0, 0, 194],
  ];
  await page.mouse.move(at.x - 60, at.y);
  expectNear(await asPng(request, canvasPath, drawn), wanted, "the PNG");
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/")), drawn), wanted, "the file from disk");
  await page.reload();
  await expect(items).toHaveCount(3);
  expectNear(await inEditor(page, canvasPath, drawn, 3), wanted, "the editor");
  await tools.locator(".canvas-tools-close").click();
});

test("fills the canvas from + › Solid color, clear parts too, alike in the editor, from disk and as its PNG", async ({
  page,
  request,
}) => {
  const { root, folder } = await made(request);
  const canvasPath = `${folder}/projects/clear.canvas.html`;
  const layers: CanvasLayer[] = [{ name: "Dot", src: `/${folder}/art/dot.png`, x: 5, y: 8, opacity: 1 }];
  await put(root, canvasPath, newCanvasHtml({ ...SIZE, layers }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath, POINTS, 1);
  const rows = await canvasPanels(page);
  await page.locator(".canvas-view .canvas-layers-add").click();
  await page.getByRole("menuitem", { name: "Solid color", exact: true }).click();
  await expect(rows.locator(".canvas-layer-name")).toHaveText(["Solid color", "Dot"]);
  // A press goes through it, to the layer below.
  const box = await page.locator(".editor-canvas .canvas-box").boundingBox();
  if (!box) throw new Error("no canvas box");
  await page.mouse.click(box.x + box.width / 2, box.y + (box.height * 13) / 40);
  await expect(page.locator('.canvas-layer-row[aria-selected="true"] .canvas-layer-name')).toHaveText("Dot");
  const swatch = page.getByRole("button", { name: "Solid color: #000000" });
  await rows.first().locator(".canvas-layer-name").click();
  await expect(swatch).toBeVisible();
  const text = fileText(root, canvasPath);
  await expect.poll(text).toMatch(/data-type="solid"\s+data-name="Solid color"\s+data-color="#000000"/);

  const black: Rgb[] = POINTS.map(() => [0, 0, 0]);
  expectNear(await asPng(request, canvasPath), black, "the PNG");
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/"))), black, "the file from disk");
  await page.reload();
  expectNear(await inEditor(page, canvasPath), black, "the editor");
  const picture = await request.get(pictureUrl(canvasPath));
  const { data } = await sharp(await picture.body())
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  expect(data.every((value, at) => value === (at % 4 === 3 ? 255 : 0))).toBe(true);
});

test("reads only the selected layer with the Magic wand, whatever lies over it", async ({ page, request }) => {
  const { root, folder } = await made(request);
  const canvasPath = `${folder}/projects/layers.canvas.html`;
  const shape = { kind: "shape", shape: "rectangle", opacity: 1 } as const;
  const layers: CanvasLayer[] = [
    { kind: "adjustment", name: "Grade", filter: "invert", amount: 100, opacity: 1 },
    // Over half of the dot, and faint enough to show it.
    { ...shape, name: "Shade", x: 200, y: 0, width: 200, height: 300, color: "#2040a0" },
    {
      ...shape,
      name: "Dot",
      x: 150,
      y: 100,
      width: 100,
      height: 80,
      color: "#d02020",
      opacity: 0.3,
    },
    { ...shape, name: "Paper", x: 0, y: 0, width: 400, height: 300, color: "#f0f0e8" },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 400, height: 300, layers }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  const parts = canvasPath.split("/");
  for (let end = 1; end < parts.length; end++) await openFolder(page, parts.slice(0, end).join("/"));
  await (await treeRow(page, canvasPath)).click();
  await expect(page.locator(".editor-canvas .canvas-box > li")).toHaveCount(layers.length);
  const rows = await canvasPanels(page);
  const readout = page.locator(".editor-statusbar-wordcount").first();
  const at = await page.locator(".editor-canvas .canvas-box").boundingBox();
  if (!at) throw new Error("no canvas box");
  const click = (x: number, y: number) => page.mouse.click(at.x + (x * at.width) / 400, at.y + (y * at.height) / 300);

  // The top layer is selected as the canvas opens.
  await page.locator(".editor-canvas .canvas-stage").focus();
  await page.keyboard.press("w");
  await expect(readout).toHaveText("Select a layer that shows something");
  await click(170, 140);
  await expect(readout).toHaveText("Select a layer that shows something.");

  await rows.filter({ hasText: "Dot" }).click();
  await expect(readout).toHaveText("Click to select on “Dot” · drag sideways for tolerance");
  await click(170, 140);
  await expect(readout).toHaveText(/^Selection 100 × 80 /);
  await click(20, 20);
  await expect(readout).toHaveText(/^Selection 400 × 300 /);
  await rows.filter({ hasText: "Shade" }).click();
  await click(230, 140);
  await expect(readout).toHaveText(/^Selection 200 × 300 /);
});

test("selects by color with the Magic wand, joins the Marquee and Lasso to it, steps back with Undo, and paints and masks inside it", async ({
  page,
  request,
}) => {
  const { root, folder } = await made(request);
  // More pixels than the wand floods at once, so its edge is read apart.
  const size = { width: 2000, height: 1500 };
  const dots = '<circle cx="1000" cy="750" r="400" fill="#d02020"/><circle cx="1800" cy="200" r="100" fill="#d02020"/>';
  const drawing = `<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="1500"><rect width="100%" height="100%" fill="#f0f0e8"/>${dots}</svg>`;
  await put(root, `${folder}/art/dots.png`, await sharp(Buffer.from(drawing)).png().toBuffer());
  const canvasPath = `${folder}/projects/dots.canvas.html`;
  const layer = { name: "Dots", src: `/${folder}/art/dots.png`, x: 0, y: 0, ...size, opacity: 1 };
  await put(root, canvasPath, newCanvasHtml({ ...size, layers: [layer] }, canvasPath));
  await page.addInitScript(() => {
    const brush = { size: 200, hardness: 100, opacity: 100, color: "#ffff00", pressure: false };
    localStorage.setItem("pragma:canvas-brush", JSON.stringify(brush));
  });
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath, POINTS, 1);
  await canvasPanels(page);
  const text = fileText(root, canvasPath);
  const written = await text();
  const stage = page.locator(".editor-canvas .canvas-stage");
  const readout = page.locator(".editor-statusbar-wordcount").first();
  const at = await page.locator(".editor-canvas .canvas-box").boundingBox();
  if (!at) throw new Error("no canvas box");
  const zoom = at.width / size.width;
  const drag = async (...points: [number, number][]) => {
    for (const [index, [x, y]] of points.entries()) {
      await page.mouse.move(at.x + x * zoom, at.y + y * zoom, { steps: index ? 6 : 1 });
      if (!index) await page.mouse.down();
    }
    await page.mouse.up();
  };
  // The pointer lands on whole screen pixels, a few of the canvas's each.
  const selects = (width: number, height: number, off = 2 / zoom) =>
    expect
      .poll(async () => {
        const [across, down] = (await readout.textContent())?.match(/^Selection (\d+) × (\d+)/)?.slice(1) ?? [];
        return Math.max(Math.abs(Number(across) - width), Math.abs(Number(down) - height));
      })
      .toBeLessThanOrEqual(off);

  await stage.focus();
  await page.keyboard.press("w");
  await expect(readout).toHaveText("Click to select on “Dots” · drag sideways for tolerance");
  await expect(page.locator(".canvas-wand")).toBeVisible();
  await drag([1000, 750]);
  await selects(800, 800, 1);

  await page.keyboard.press("m");
  await page.keyboard.down("Shift");
  await expect(readout).toHaveText("Drag to add to the selection");
  await drag([1300, 700], [1900, 900]);
  await page.keyboard.up("Shift");
  await selects(1300, 800);
  await page.keyboard.press("l");
  await page.keyboard.down("Alt");
  await drag([700, 300], [550, 300], [550, 1200], [700, 1200]);
  await page.keyboard.up("Alt");
  await selects(1200, 800);

  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  await selects(800, 800, 1);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await selects(1200, 800);
  expect(await text()).toBe(written);

  // Taken away, the wand's, the Marquee's, and past them all.
  const row = [650, 1000, 1600, 1950].map((x) => [x / size.width, 750 / size.height] as const);
  const [red, pale, yellow]: Rgb[] = [
    [208, 32, 32],
    [240, 240, 232],
    [255, 255, 0],
  ];
  await page.keyboard.press("b");
  await drag([500, 750], [1980, 750]);
  await expect.poll(text).toContain('data-name="Paint"');
  expectNear(await asPng(request, canvasPath, row), [red, yellow, yellow, pale], "the PNG painted");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toBe(written);
  await selects(1200, 800);

  await page.getByRole("button", { name: "Add mask" }).click();
  await expect.poll(text).toContain("data-mask=");
  await expect(page.locator(".editor-canvas .canvas-area-ants")).toBeHidden();
  const masked = await (await request.get(pictureUrl(canvasPath))).body();
  const black = await sharp(masked).flatten({ background: "#000000" }).toBuffer();
  expectNear(await sample(black, row), [[0, 0, 0], red, pale, [0, 0, 0]], "the PNG masked");
  await stage.focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toBe(written);
  await selects(1200, 800);
});

test("adds to a Selection brush stroke by a tap and a Marquee, cuts a gap with Alt and paints only inside the result", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  await page.addInitScript(() => {
    const brush = { size: 8, hardness: 100, opacity: 100, color: "#ffff00", pressure: false };
    localStorage.setItem("pragma:canvas-brush", JSON.stringify(brush));
  });
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  await canvasPanels(page);
  const text = fileText(root, canvasPath);
  const written = await text();
  const stage = page.locator(".editor-canvas .canvas-stage");
  const overlay = stage.locator(".canvas-area-overlay");
  const controls = page.getByRole("tabpanel", { name: "Controls" });
  const size = controls.getByRole("textbox", { name: "Size", exact: true });
  await stage.focus();
  await page.keyboard.press("q");
  await expect(page.getByRole("button", { name: "Selection brush tool" })).toHaveAttribute("aria-pressed", "true");
  await expect(controls.getByRole("button", { name: "Add", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(size).toHaveValue("40 px");
  await expect(controls.getByRole("textbox", { name: "Overlay opacity" })).toHaveValue("45%");
  await size.fill("5");
  await size.press("Enter");
  await stage.focus();
  await page.keyboard.press("]");
  await expect(size).toHaveValue("6 px");

  const at = await stage.locator(".canvas-box").boundingBox();
  if (!at) throw new Error("no canvas box");
  const zoom = at.width / SIZE.width;
  const point = (x: number, y: number) => [at.x + x * zoom, at.y + y * zoom] as const;
  const drag = async (x: number, y: number, toX: number, toY: number) => {
    await page.mouse.move(...point(x, y));
    await page.mouse.down();
    await page.mouse.move(...point(toX, toY), { steps: 5 });
    await page.mouse.up();
  };
  await drag(10, 23, 10, 36);
  await expect(overlay).toBeVisible();
  const tint = async () => sample(await stage.locator(".canvas-box").screenshot(), [[0.5, 27.5 / SIZE.height]]);
  expect((await tint())[0][0]).toBeGreaterThan(60);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(overlay).toBeHidden();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(overlay).toBeVisible();
  await page.mouse.click(...point(10, 14));
  await page.keyboard.down("Alt");
  await page.mouse.move(...point(10, 29));
  await page.mouse.down();
  expectNear(await tint(), [BLUE], "live subtraction");
  await page.mouse.up();
  await page.keyboard.up("Alt");

  await page.keyboard.press("m");
  await page.keyboard.down("Shift");
  await drag(8, 3, 12, 7);
  await page.keyboard.up("Shift");
  await page.keyboard.press("q");
  await expect(overlay).toBeVisible();
  await page.keyboard.press("ControlOrMeta+d");
  await expect(overlay).toBeHidden();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(overlay).toBeVisible();
  expect(await text()).toBe(written);
  expect(existsSync(path.join(root, folder, "projects/poster.canvas"))).toBe(false);

  await page.keyboard.press("b");
  await expect(overlay).toBeHidden();
  await expect(stage.locator(".canvas-area-ants")).toBeVisible();
  await expect(size).toHaveValue("8 px");
  await drag(10, 3, 10, 37);
  await expect.poll(text).toContain('data-name="Paint"');
  // The Marquee, an untouched pixel, the tap, then the stroke on both sides of its gap.
  const column = [5, 9, 14, 25, 29, 34].map((y) => [0.5, y / SIZE.height] as const);
  const yellow: Rgb = [255, 255, 0];
  expectNear(
    await asPng(request, canvasPath, column),
    [yellow, HALF_GREEN_ON_RED, yellow, yellow, BLUE, yellow],
    "the PNG",
  );
});

test("fades a Selection brush stroke in the overlay, the Content-Aware Fill patch, paint and a mask", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/poster.canvas.html`;
  const size = { width: 160, height: 120 };
  await put(root, `${folder}/photo.png`, await solid("#0000ff", size.width, size.height));
  const layer = { name: "Photo", src: "photo.png", x: 0, y: 0, ...size, opacity: 1 };
  await put(root, canvasPath, newCanvasHtml({ ...size, layers: [layer] }, canvasPath));
  await page.addInitScript(() => {
    const brush = { size: 90, hardness: 100, opacity: 100, color: "#ff0000", pressure: false };
    localStorage.setItem("pragma:canvas-brush", JSON.stringify(brush));
  });
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath, POINTS, 1);
  await canvasPanels(page);
  const text = fileText(root, canvasPath);
  const written = await text();
  const stage = page.locator(".editor-canvas .canvas-stage");
  const box = stage.locator(".canvas-box");
  await stage.focus();
  await page.keyboard.press("q");
  const brush = page.locator(".canvas-selection-brush");
  const hardness = brush.getByRole("textbox", { name: "Hardness" });
  const stroke = brush.locator(".canvas-brush-stroke");
  const pink: Rgb = [255, 42, 85];
  const ink = () =>
    stroke.evaluate((canvas: HTMLCanvasElement) => {
      const data = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
      if (!data) throw new Error("No brush preview");
      let sum = 0;
      let peak = 3;
      for (let i = 3; i < data.length; i += 4) {
        sum += data[i];
        if (data[i] > data[peak]) peak = i;
      }
      return { sum, color: [data[peak - 3], data[peak - 2], data[peak - 1]] as const, alpha: data[peak] };
    });
  await expect(hardness).toHaveValue("100%");
  await expect.poll(async () => (await ink()).sum).toBeGreaterThan(0);
  const hard = await ink();
  expectNear([hard.color], [pink], "the selection tint in the brush preview");
  expect(hard.alpha).toBe(115);
  await hardness.press("Shift+ArrowDown");
  const tried = await ink();
  expect(tried.sum).toBeLessThan(hard.sum);
  await hardness.press("Escape");
  expect(await ink()).toEqual(hard);
  await hardness.fill("0");
  await hardness.press("Enter");
  await expect(hardness).toHaveValue("0%");
  expect((await ink()).sum).toBeLessThan(tried.sum);
  const at = await box.boundingBox();
  if (!at) throw new Error("no canvas box");
  // Across the 40 px stroke, sample its center, halfway to its edge and outside.
  const column = [60, 49.5, 30].map((y) => [0.5, y / size.height] as const);
  const tint = async () => sample(await box.screenshot(), column);
  const tinted: Rgb[] = [[115, 19, 179], [57, 9, 217], BLUE];
  await page.mouse.move(at.x + at.width / 4, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.move(at.x + (3 * at.width) / 4, at.y + at.height / 2, { steps: 5 });
  expectNear(await tint(), tinted, "the live stroke");
  await page.mouse.up();
  expectNear(await tint(), tinted, "the selection");

  const ring = stage.locator(".canvas-brush-ring");
  // How strong the preview's color is in its corner, and where its stroke starts.
  const preview = () =>
    stroke.evaluate((canvas: HTMLCanvasElement) => {
      const alpha = (x: number, y: number) => canvas.getContext("2d")?.getImageData(x, y, 1, 1).data[3] ?? -1;
      return [alpha(2, canvas.height - 3), alpha(30, canvas.height / 2)].map((value) => Math.round(value / 115));
    });
  // The pointer's sign: its middle, its upright bar and a place clear of both.
  const pointed = [at.x + (3 * at.width) / 4, at.y + at.height / 2].map(Math.round);
  const clip = { x: pointed[0] - 10, y: pointed[1] - 10, width: 20, height: 20 };
  const sign = async () =>
    sample(await page.screenshot({ clip }), [
      [0.47, 0.47],
      [0.47, 0.37],
      [0.7, 0.3],
    ]);
  const light: Rgb = [213, 184, 232];
  const shows = async (mode: "add" | "subtract") => {
    const adds = mode === "add";
    await expect.poll(preview).toEqual(adds ? [0, 1] : [1, 0]);
    expectNear([(await ink()).color], [pink], "the brush preview");
    expectNear(await sign(), [light, adds ? light : tinted[0], tinted[0]], `the sign to ${mode}`);
  };
  for (const [name, key, saved, held] of [
    ["Subtract", "Shift", "subtract", "add"],
    ["Add", "Alt", "add", "subtract"],
  ] as const) {
    const choice = brush.getByRole("button", { name, exact: true });
    await choice.click();
    await stage.focus();
    await page.mouse.move(pointed[0], pointed[1]);
    await expect(ring).toBeVisible();
    await shows(saved);
    await page.keyboard.down(key);
    await shows(held);
    await expect(choice).toHaveAttribute("aria-pressed", "true");
    expectNear(await tint(), tinted, `the selection while holding ${key}`);
    await page.keyboard.up(key);
    await shows(saved);
    expectNear(await tint(), tinted, `the selection with ${name} active`);
  }

  await page.getByRole("button", { name: "Content-Aware Fill", exact: true }).click();
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect.poll(text).toContain('data-name="Content-Aware Fill"');
  const patch = path.join(root, folder, importedSrc(await text()));
  const black = { background: "#000000" };
  const faded: Rgb = [0, 0, 128];
  const overBlack = await sharp(patch).flatten(black).toBuffer();
  const inside = [0.5, 0.25].map((y) => [0.5, y] as const);
  expectNear(await sample(overBlack, inside), [BLUE, faded], "the saved patch");

  await stage.focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toBe(written);
  await page.keyboard.press("b");
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await expect.poll(text).toContain('data-name="Paint"');
  expectNear(await asPng(request, canvasPath, column), [[255, 0, 0], [128, 0, 127], BLUE], "the paint");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toBe(written);
  await page.getByRole("button", { name: "Add mask" }).click();
  await expect.poll(text).toContain("data-mask=");
  const png = await (await request.get(pictureUrl(canvasPath))).body();
  expectNear(await sample(await sharp(png).flatten(black).toBuffer(), column), [BLUE, faded, [0, 0, 0]], "the mask");
});

test("previews a Content-Aware Fill and saves only the brushed patch above the linked photo in one undo step", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/poster.canvas.html`;
  const size = { width: 128, height: 96 };
  // The red spot interrupts a thin blue stripe. Only the original photo
  // should supply the stripe, even after a retry and a preview toggle.
  const pixels = Buffer.alloc(size.width * size.height * 3);
  for (let i = 0; i < size.width * size.height; i++) {
    const x = (i % size.width) - 64;
    const y = Math.floor(i / size.width) - 48;
    pixels.set(Math.abs(y + 0.56 * x) <= 3 ? BLUE : [127 + x, 127 + y, 127], i * 3);
  }
  const photo = await sharp(pixels, { raw: { ...size, channels: 3 } })
    .composite([{ input: await solid("#ff0000", 12, 12), left: 58, top: 42 }])
    .png()
    .toBuffer();
  await put(root, `${folder}/photo.png`, photo);
  // The patch must sample blue from the photo and turn cyan under the tint exactly once.
  const layers: CanvasLayer[] = [
    { kind: "solid", name: "Tint", color: "#00ff00", opacity: 0.5 },
    { name: "Photo", src: "photo.png", x: 0, y: 0, ...size, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ ...size, layers }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  const center = [[0.5, 0.5]] as const;
  const repaired: Rgb[] = [[0, 128, 128]];
  expectNear(await inEditor(page, canvasPath, center), [HALF_GREEN_ON_RED], "the spot");
  const names = (await canvasPanels(page)).locator(".canvas-layer-name");
  await names.filter({ hasText: "Photo" }).click();
  const text = fileText(root, canvasPath);
  const written = await text();
  const stage = page.locator(".editor-canvas .canvas-stage");
  const box = stage.locator(".canvas-box");
  await stage.focus();
  await page.keyboard.press("q");
  const at = await box.boundingBox();
  if (!at) throw new Error("no canvas box");
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  const fill = page.getByRole("button", { name: "Content-Aware Fill", exact: true });
  const apply = page.getByRole("button", { name: "Apply", exact: true });
  await fill.click();
  await expect(apply).toBeEnabled();
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await expect(stage.locator(".canvas-brush-ring")).toBeHidden();
  expectNear(await sample(await box.screenshot(), center), repaired, "the preview");
  const retry = page.getByRole("button", { name: "Try again", exact: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    await retry.click();
    await expect(apply).toBeEnabled();
  }
  expectNear(await sample(await box.screenshot(), center), repaired, "the stripe after a full cycle");
  await page.getByRole("button", { name: "Preview fill" }).click();
  expectNear(
    await sample(await box.screenshot(), center),
    [HALF_GREEN_ON_RED],
    "the original without the selection tint",
  );
  await page.keyboard.press("Escape");
  await expect(fill).toBeVisible();
  await expect(names).toHaveText(["Tint", "Photo"]);
  expect(await text()).toBe(written);
  expect(existsSync(path.join(root, folder, "poster.canvas"))).toBe(false);

  await fill.click();
  await apply.click();
  await expect(names).toHaveText(["Tint", "Content-Aware Fill", "Photo"]);
  await expect.poll(text).toContain('data-name="Content-Aware Fill"');
  const html = await text();
  const src = importedSrc(html, 1);
  const saved = parseCanvasFile(html)?.layers;
  expect(saved?.[2]).toMatchObject({ src: "photo.png", name: "Photo" });
  expect(await readFile(path.join(root, folder, "photo.png"))).toEqual(photo);
  const patch = await readFile(path.join(root, folder, src));
  const { data, info } = await sharp(patch).raw().toBuffer({ resolveWithObject: true });
  expect(info.channels).toBe(4);
  // A fractional brush center can put the 40 px tap across 41 pixel columns or rows.
  expect([40, 41]).toContain(info.width);
  expect([40, 41]).toContain(info.height);
  expect(data[3]).toBe(0);
  expectNear(await sample(patch, center), [BLUE], "the untinted patch");
  await page.mouse.move(0, 0);
  expectNear(await sample(await box.screenshot(), center), repaired, "the editor");
  expectNear(await fromDisk(page, path.join(root, canvasPath), center), repaired, "the file from disk");
  expectNear(await asPng(request, canvasPath, center), repaired, "the PNG");

  await stage.focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toBe(written);
  await expect(fill).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(text).toContain(src);
  expectNear(await asPng(request, canvasPath, center), repaired, "the PNG after Redo");
});

test("paints a new layer with the Brush, takes part of it back with the Eraser, and the editor, the file from disk and the PNG agree", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  await page.addInitScript(() => {
    const hard = { size: 8, hardness: 100, opacity: 100, pressure: true };
    localStorage.setItem("pragma:canvas-brush", JSON.stringify({ ...hard, color: "#ffff00" }));
    localStorage.setItem("pragma:canvas-eraser", JSON.stringify(hard));
  });
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const names = (await canvasPanels(page)).locator(".canvas-layer-name");
  const text = fileText(root, canvasPath);
  const written = await text();
  const linked = await readFile(path.join(root, folder, "art/dot.png"));
  const readout = page.locator(".editor-statusbar-wordcount").first();
  const stage = page.locator(".editor-canvas .canvas-stage");
  const at = await page.locator(".editor-canvas .canvas-box").boundingBox();
  if (!at) throw new Error("no canvas box");
  const zoom = at.width / SIZE.width;
  const drag = async (from: number, to: number) => {
    await page.mouse.move(at.x + from * zoom, at.y + 20 * zoom);
    await page.mouse.down();
    await page.mouse.move(at.x + to * zoom, at.y + 20 * zoom, { steps: 5 });
    await page.mouse.up();
  };
  const files = () => readdir(path.join(root, folder, "projects/poster.canvas")).catch(() => []);

  await stage.focus();
  await page.keyboard.press("b");
  await expect(readout).toHaveText("Drag to paint on a new layer");
  await drag(4, 16);
  await expect(names).toHaveText(["Paint", "Dot", "Side"]);
  await expect(readout).toHaveText("Drag to paint on “Paint”");
  await expect.poll(text).toContain('data-name="Paint"');
  const painted = importedSrc(await text());

  await stage.focus();
  await page.keyboard.press("e");
  await drag(16, 19);
  await expect.poll(text).not.toContain(painted);
  const erased = importedSrc(await text());
  expect((await files()).sort()).toEqual(["_manifest.json", path.basename(erased)].sort());

  // Each stroke is one step, its image back with it.
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toContain(painted);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toBe(written);
  expect(await files()).toEqual([]);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(text).toContain(erased);
  expect(await readFile(path.join(root, folder, "art/dot.png"))).toEqual(linked);

  const drawn = [
    [4.5 / 20, 20.5 / 40],
    [15.5 / 20, 20.5 / 40],
    [4.5 / 20, 30.5 / 40],
  ] as const;
  const wanted: Rgb[] = [[255, 255, 0], BLUE, BLUE];
  await page.keyboard.press("v");
  await page.mouse.move(at.x - 60, at.y);
  expectNear(await sample(await page.locator(".editor-canvas .canvas-box").screenshot(), drawn), wanted, "the stroke");
  expectNear(await asPng(request, canvasPath, drawn), wanted, "the PNG");
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/")), drawn), wanted, "the file from disk");
  await page.reload();
  await expect(page.locator(".editor-canvas .canvas-box > li")).toHaveCount(3);
  expectNear(await inEditor(page, canvasPath, drawn, 3), wanted, "the editor");
});

test("paints on a dropped photo itself, as a new file, and brings the photo back with Undo", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  const photo = await solid("#ff8000", 20, 40);
  await page.addInitScript(() =>
    localStorage.setItem(
      "pragma:canvas-brush",
      JSON.stringify({ size: 8, hardness: 100, opacity: 100, color: "#0000ff", pressure: true }),
    ),
  );
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  await desktopDrop(page, "sun.png", photo);
  const names = (await canvasPanels(page)).locator(".canvas-layer-name");
  await expect(names).toHaveCount(3);
  const text = fileText(root, canvasPath);
  await expect.poll(text).toContain("poster.canvas/");
  const src = importedSrc(await text());
  await names.first().click();
  await page.locator(".editor-canvas .canvas-stage").focus();
  await page.keyboard.press("b");
  const at = await page.locator(".editor-canvas .canvas-box").boundingBox();
  if (!at) throw new Error("no canvas box");
  await page.mouse.move(at.x + at.width / 4, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.move(at.x + (at.width * 3) / 4, at.y + at.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(text).not.toContain(src);
  await expect(names).toHaveCount(3);
  const drawn = [
    [0.5, 20.5 / 40],
    [0.5, 5.5 / 40],
  ] as const;
  expectNear(await asPng(request, canvasPath, drawn), [BLUE, [255, 128, 0]], "the PNG");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toContain(src);
  expect(await readFile(path.join(root, folder, "projects", src))).toEqual(photo);
});

test("Clone Stamp samples the embedded image beneath another layer and paints only inside the selection", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  await page.addInitScript(() =>
    localStorage.setItem(
      "pragma:canvas-clone-stamp",
      JSON.stringify({ size: 6, hardness: 100, opacity: 100, pressure: false }),
    ),
  );
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const rows = await canvasPanels(page);
  const side = rows.last();
  await side.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Embed", exact: true }).click();
  const text = fileText(root, canvasPath);
  await expect.poll(text).toContain("poster.canvas/side.jpg");
  const embedded = await text();
  await side.click();
  const stage = page.locator(".editor-canvas .canvas-stage");
  const box = stage.locator(".canvas-box");
  await stage.focus();
  await page.keyboard.press("m");
  const at = await box.boundingBox();
  if (!at) throw new Error("no canvas box");
  const zoom = at.width / SIZE.width;
  const point = (x: number, y: number) => [at.x + x * zoom, at.y + y * zoom] as const;
  await page.mouse.move(...point(2, 22));
  await page.mouse.down();
  await page.mouse.move(...point(13, 32), { steps: 5 });
  await page.mouse.up();

  // Dot makes the source look olive. Only the red underneath it belongs to Side.
  await page.keyboard.press("s");
  await expect(page.getByRole("button", { name: "Clone Stamp tool" })).toHaveAttribute("aria-pressed", "true");
  const source = stage.locator(".canvas-brush-sign.clone-source");
  const atSource = async (x: number, y: number) => {
    const mark = await source.boundingBox();
    if (!mark) throw new Error("no clone source");
    const [left, top] = point(x, y);
    expect(Math.abs(mark.x + mark.width / 2 - left)).toBeLessThan(2);
    expect(Math.abs(mark.y + mark.height / 2 - top)).toBeLessThan(2);
  };
  await page.mouse.move(...point(10, 19));
  await expect(source).toBeHidden();
  await page.keyboard.down("Alt");
  await atSource(10, 19);
  await page.mouse.move(...point(7, 13));
  await atSource(7, 13);
  await page.mouse.click(...point(7, 13));
  await page.keyboard.up("Alt");
  await page.mouse.move(...point(7, 26));
  await atSource(7, 13);
  const preview = stage.locator(".canvas-clone-preview");
  const destination = async () => sample(await box.screenshot(), [[7.5 / 20, 26.5 / 40]]);
  await expect(preview).toBeVisible();
  expectNear(await destination(), [RED], "the clone preview");
  await page.keyboard.down("Alt");
  await expect(preview).toBeHidden();
  await page.keyboard.up("Alt");
  await expect(preview).toBeVisible();
  expectNear(await destination(), [RED], "the restored preview");
  await page.mouse.move(0, 0);
  await expect(preview).toBeHidden();
  expectNear(await destination(), [BLUE], "the unpainted destination");
  expect(await text()).toBe(embedded);

  await page.mouse.move(...point(7, 26));
  await page.mouse.down();
  await expect(preview).toBeHidden();
  await page.mouse.move(...point(16, 26), { steps: 5 });
  await atSource(16, 13);
  await page.mouse.up();
  await page.keyboard.down("Alt");
  await atSource(16, 26);
  await page.keyboard.up("Alt");
  await atSource(16, 13);
  await expect.poll(text).not.toContain("poster.canvas/side.jpg");
  await expect(preview).toBeVisible();
  expectNear(await sample(await box.screenshot(), [[16.5 / 20, 26.5 / 40]]), [BLUE], "outside the selection");
  await page.mouse.move(...point(7, 30));
  await atSource(7, 17);
  expectNear(await sample(await box.screenshot(), [[7.5 / 20, 30.5 / 40]]), [RED], "the next stamp preview");
  const stamped = importedSrc(await text(), 1);
  await expect(rows.locator(".canvas-layer-name")).toHaveText(["Dot", "Side"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toContain("poster.canvas/side.jpg");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(text).toContain(stamped);

  await page.keyboard.press("ControlOrMeta+d");
  await page.mouse.move(0, 0);
  const points = [
    [7.5 / 20, 13.5 / 40],
    [7.5 / 20, 26.5 / 40],
    [11.5 / 20, 26.5 / 40],
    [16.5 / 20, 26.5 / 40],
  ] as const;
  const wanted = [HALF_GREEN_ON_RED, RED, RED, BLUE];
  expectNear(await sample(await box.screenshot(), points), wanted, "the editor");
  expectNear(await fromDisk(page, path.join(root, canvasPath), points), wanted, "the file from disk");
  expectNear(await asPng(request, canvasPath, points), wanted, "the PNG");
  await page.reload();
  await expect(page.locator(".editor-canvas .canvas-box > li")).toHaveCount(2);
  expectNear(await inEditor(page, canvasPath, points), wanted, "the reopened editor");
});

test("adds a mask from a layer's menu, hides part of the layer with the Eraser, and the editor, the file from disk, the download and the PNG agree", async ({
  page,
  request,
}, testInfo) => {
  const { root, folder, canvasPath } = await made(request);
  await page.addInitScript(() => {
    const hard = { size: 8, hardness: 100, opacity: 100, pressure: true };
    localStorage.setItem("pragma:canvas-eraser", JSON.stringify(hard));
  });
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const rows = await canvasPanels(page);
  const text = fileText(root, canvasPath);
  const written = await text();
  const files = () => readdir(path.join(root, folder, "projects/poster.canvas")).catch(() => []);
  const maskSrc = async () => parseCanvasFile(await text())?.layers[1]?.mask?.src;

  await rows.nth(1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add Mask" }).click();
  await expect(rows.nth(1).locator(".canvas-layer-mask")).toHaveClass(/picked/);
  await expect(page.locator(".editor-statusbar-wordcount").first()).toHaveText("Drag to hide parts of “Side”");
  await expect.poll(maskSrc).toBeTruthy();
  const added = (await maskSrc()) as string;

  const box = page.locator(".editor-canvas .canvas-box");
  const at = await box.boundingBox();
  if (!at) throw new Error("no canvas box");
  const zoom = at.width / SIZE.width;
  await page.mouse.move(at.x + 2 * zoom, at.y + 30 * zoom);
  await page.mouse.down();
  await page.mouse.move(at.x + 18 * zoom, at.y + 30 * zoom, { steps: 5 });
  await page.mouse.up();
  await expect.poll(maskSrc).not.toBe(added);
  const erased = (await maskSrc()) as string;
  expect((await files()).sort()).toEqual(["_manifest.json", path.basename(erased)].sort());

  await page.locator(".editor-canvas .canvas-stage").focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(maskSrc).toBe(added);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toBe(written);
  expect(await files()).toEqual([]);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(maskSrc).toBe(erased);

  const drawn = [
    [10.5 / 20, 30.5 / 40],
    [10.5 / 20, 37.5 / 40],
    [10.5 / 20, 2.5 / 40],
  ] as const;
  const wanted: Rgb[] = [[255, 255, 255], BLUE, RED];
  await page.keyboard.press("v");
  await page.mouse.move(at.x - 60, at.y);
  const file = path.join(root, ...canvasPath.split("/"));
  // What the mask hides is clear: white in each of the pages it is drawn on.
  const flat = async (png: Buffer) => sample(await sharp(png).flatten({ background: "#ffffff" }).toBuffer(), drawn);
  expectNear(await flat(await (await request.get(pictureUrl(canvasPath))).body()), wanted, "the PNG");
  expectNear(await fromDisk(page, file, drawn), wanted, "the file from disk");
  const download = await request.get(`/api/file/download?path=${encodeURIComponent(canvasPath)}`);
  const downloaded = testInfo.outputPath("poster.canvas.html");
  await writeFile(downloaded, await download.body());
  expectNear(await fromDisk(page, downloaded, drawn), wanted, "the self-contained download");
  await page.reload();
  const [, ...shown] = await inEditor(page, canvasPath, drawn);
  expectNear(shown, wanted.slice(1), "the reopened editor");
});

test("draws masks alike in the editor, from disk and as its PNG, on every kind of layer and under a LUT file's look", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/masks.canvas.html`;
  // Shows the left half of a cell and hides the right.
  const half = await sharp({ create: { width: CELL, height: CELL, channels: 3, background: "#000000" } })
    .composite([{ input: await solid("#ffffff", CELL / 2, CELL), left: 0, top: 0 }])
    .png()
    .toBuffer();
  await put(root, `${folder}/half.png`, half);
  await put(root, `${folder}/red.png`, await solid("#ff0000", CELL, CELL));
  await put(
    root,
    `${folder}/invert.cube`,
    cube(([r, g, b]) => [1 - r, 1 - g, 1 - b]),
  );
  const GREEN: Rgb = [0, 255, 0];
  const mask = (cell: number, fields: object = {}) => ({
    mask: { src: "half.png", x: cell * CELL, y: 0, width: CELL, height: CELL, ...fields },
  });
  const red = (cell: number, fields: object = {}) =>
    ({ name: `Red ${cell}`, src: "red.png", x: cell * CELL, y: 0, opacity: 1, ...fields }) as CanvasLayer;
  const square = (cell: number, fields: object = {}) =>
    ({
      ...{ kind: "shape", shape: "rectangle", name: `Square ${cell}`, x: cell * CELL, y: 0 },
      ...{ width: CELL, height: CELL, color: "#ff0000", opacity: 1, ...fields },
    }) as CanvasLayer;
  const group = (cell: number, layers: CanvasLayer[], fields: object = {}) =>
    ({ kind: "group", name: `Group ${cell}`, opacity: 1, isolation: "isolate", layers, ...fields }) as CanvasLayer;
  const look = (fields: object) => ({ kind: "adjustment", name: "Look", opacity: 1, ...fields }) as CanvasLayer;
  const cells: [name: string, layer: CanvasLayer, shown: Rgb, hidden: Rgb][] = [
    ["an image", red(0, mask(0)), RED, GREEN],
    ["a shape", square(1, mask(1)), RED, GREEN],
    ["a group", group(2, [red(2)], mask(2)), RED, GREEN],
    ["a passed-through group", group(3, [red(3)], { isolation: "pass-through", ...mask(3) }), RED, GREEN],
    ["a half-open mask", red(4, mask(4, { opacity: 0.5 })), RED, [128, 128, 0]],
    ["a turned mask", red(5, mask(5, { rotation: 180 })), GREEN, RED],
    ["a mask switched off", red(6, mask(6, { hidden: true })), RED, RED],
    ["a mask whose picture is gone", red(7, mask(7, { src: "gone.png" })), GREEN, GREEN],
    ["a turned layer", red(8, { rotation: 90, ...mask(8) }), RED, GREEN],
    ["an adjustment", group(9, [look({ filter: "invert", amount: 100, ...mask(9) }), red(9)]), [0, 255, 255], RED],
    [
      "a look over a masked layer",
      group(10, [look({ filter: "lut", lut: "invert.cube" }), red(10, mask(10))]),
      [0, 255, 255],
      GREEN,
    ],
    [
      "a masked look",
      group(11, [look({ filter: "lut", lut: "invert.cube", ...mask(11) }), red(11)]),
      [0, 255, 255],
      RED,
    ],
  ];
  const green = square(0, { name: "Ground", width: CELL * cells.length, color: "#00ff00" });
  const layers = [...cells.map(([, layer]) => layer), green];
  await put(root, canvasPath, newCanvasHtml({ width: CELL * cells.length, height: CELL, layers }, canvasPath));
  const points = cells.flatMap((_, cell) => [0.25, 0.75].map((part) => [(cell + part) / cells.length, 0.5] as const));
  const far = (seen: readonly Rgb[], count = cells.length) =>
    cells.slice(0, count).flatMap(([name, , ...wanted], cell) =>
      wanted.flatMap((color, side) => {
        const drawn = seen[cell * 2 + side];
        return color.some((channel, at) => Math.abs(channel - drawn[at]) > 3)
          ? [`${name}, ${side ? "right" : "left"}: ${drawn.join()} for ${color.join()}`]
          : [];
      }),
    );
  expect(far(await asPng(request, canvasPath, points)), "the PNG").toEqual([]);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath, points, layers.length);
  const box = page.locator(".editor-canvas .canvas-box");
  await expect.poll(async () => far(await sample(await box.screenshot(), points)), { timeout: 10_000 }).toEqual([]);
  // A browser opening the file draws no LUT file's look.
  const file = path.join(root, ...canvasPath.split("/"));
  expect(far(await fromDisk(page, file, points), cells.length - 2), "the file from disk").toEqual([]);
});

test("shows a stroke on a mask as it is painted, on every kind of layer, and the same once it ends", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  await page.addInitScript(() => {
    const hard = { size: 16, hardness: 100, opacity: 100, pressure: true };
    localStorage.setItem("pragma:canvas-eraser", JSON.stringify(hard));
  });
  const canvasPath = `${folder}/strokes.canvas.html`;
  // Taller than wide, or the strip of tools lies over the last cells.
  const [side, columns, lines] = [40, 3, 4];
  const corner = (cell: number) => ({ x: (cell % columns) * side, y: Math.floor(cell / columns) * side });
  await put(root, `${folder}/white.png`, await solid("#ffffff", side, side));
  await put(root, `${folder}/red.png`, await solid("#ff0000", side, side));
  await put(
    root,
    `${folder}/invert.cube`,
    cube(([r, g, b]) => [1 - r, 1 - g, 1 - b]),
  );
  const [GREEN, CYAN]: Rgb[] = [
    [0, 255, 0],
    [0, 255, 255],
  ];
  const masked = (cell: number, fields: object = {}) => ({
    ...{ name: `Masked ${cell}`, ...corner(cell), opacity: 1 },
    mask: { src: "white.png", ...corner(cell), width: side, height: side, ...fields },
  });
  const red = (cell: number, fields: object = {}) =>
    ({ name: `Red ${cell}`, src: "red.png", ...corner(cell), opacity: 1, ...fields }) as CanvasLayer;
  const square = (cell: number, fields: object = {}) =>
    ({
      ...{ kind: "shape", shape: "rectangle", name: "Square", ...corner(cell) },
      ...{ width: side, height: side, color: "#ff0000", opacity: 1, ...fields },
    }) as CanvasLayer;
  const group = (layers: CanvasLayer[], fields: object = {}) =>
    ({ kind: "group", name: "Group", opacity: 1, isolation: "isolate", layers, ...fields }) as CanvasLayer;
  const look = (fields: object) => ({ kind: "adjustment", name: "Look", opacity: 1, ...fields }) as CanvasLayer;
  // Its picture alone: no model is there to draw it from.
  const object = (cell: number, fields: object) =>
    ({
      ...{ kind: "object", name: "Object", model: "gone.glb", snapshot: "red.png", ...corner(cell) },
      ...{ width: side, height: side, view: { turn: 0, tilt: 0, lens: 50 }, opacity: 1, ...fields },
    }) as CanvasLayer;
  // What each shows, and what it does where the stroke went.
  const cells: [name: string, layer: CanvasLayer, shown: Rgb, hidden: Rgb][] = [
    ["an image", red(0, masked(0)), RED, GREEN],
    ["a turned image", red(1, { ...masked(1), rotation: 90 }), RED, GREEN],
    ["an image that multiplies", red(2, { ...masked(2), blend: "multiply" }), [0, 0, 0], GREEN],
    ["a half-open mask", red(3, masked(3, { opacity: 0.5 })), RED, [128, 128, 0]],
    ["a shape", square(4, masked(4)), RED, GREEN],
    ["a group", group([red(5)], masked(5)), RED, GREEN],
    ["a passed-through group", group([red(6)], { ...masked(6), isolation: "pass-through" }), RED, GREEN],
    ["an adjustment", group([look({ filter: "invert", amount: 100, ...masked(7) }), red(7)]), CYAN, RED],
    ["a look", group([look({ filter: "lut", lut: "invert.cube", ...masked(8) }), red(8)]), CYAN, RED],
    ["an image under a look", group([look({ filter: "lut", lut: "invert.cube" }), red(9, masked(9))]), CYAN, GREEN],
    ["a 3D object", object(10, masked(10)), RED, GREEN],
  ];
  const size = { width: side * columns, height: side * lines };
  const layers = [...cells.map(([, layer]) => layer), square(0, { name: "Ground", ...size, color: "#00ff00" })];
  await put(root, canvasPath, newCanvasHtml({ ...size, layers }, canvasPath));
  // A place in a cell, as parts of the canvas.
  const point = (cell: number, across: number, down: number) => {
    const { x, y } = corner(cell);
    return [(x + across * side) / size.width, (y + down * side) / size.height] as const;
  };
  const points = cells.flatMap((_, cell) => [point(cell, 0.25, 0.5), point(cell, 0.75, 0.5)]);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath, points, layers.length);
  const rows = await canvasPanels(page);
  const box = page.locator(".editor-canvas .canvas-box");
  // A look over the layer holds a copy of it.
  const drawnLive = box.locator(".canvas-live-mask-box:not(canvas *)");
  let painted = 0;
  const onStage = async () => sample(await box.screenshot(), points);
  const far = (seen: readonly Rgb[]) =>
    cells.flatMap(([name, , shown, hidden], cell) =>
      [shown, cell < painted ? hidden : shown].flatMap((color, at) => {
        const drawn = seen[cell * 2 + at];
        return color.some((channel, n) => Math.abs(channel - drawn[n]) > 3)
          ? [`${name}, ${at ? "right" : "left"}: ${drawn.join()} for ${color.join()}`]
          : [];
      }),
    );
  await expect.poll(async () => far(await onStage()), { timeout: 10_000 }).toEqual([]);
  for (const [cell, [name]] of cells.entries()) {
    await rows.getByRole("button", { name: `Mask of Masked ${cell}`, exact: true }).click();
    await page.locator(".editor-canvas .canvas-stage").focus();
    await page.keyboard.press("e");
    const at = await box.boundingBox();
    if (!at) throw new Error("no canvas box");
    const [[x, top], [, bottom]] = [point(cell, 0.75, 0.2), point(cell, 0.75, 0.8)];
    await page.mouse.move(at.x + x * at.width, at.y + top * at.height);
    await page.mouse.down();
    await page.mouse.move(at.x + x * at.width, at.y + bottom * at.height, { steps: 6 });
    painted = cell + 1;
    await expect(drawnLive, name).toHaveCount(1);
    await expect.poll(async () => far(await onStage()), `${name}, the button held`).toEqual([]);
    await page.mouse.up();
    await expect(drawnLive, name).toHaveCount(0);
    expect(far(await onStage()), `${name}, the stroke done`).toEqual([]);
  }
  await expect.poll(async () => far(await asPng(request, canvasPath, points)), "the PNG").toEqual([]);
});

test("keeps a layer's stroke off the canvas's edge while its mask is painted, where the layer runs on past it", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  await page.addInitScript(() => {
    const hard = { size: 16, hardness: 100, opacity: 100, pressure: true };
    localStorage.setItem("pragma:canvas-eraser", JSON.stringify(hard));
  });
  const canvasPath = `${folder}/edge.canvas.html`;
  await put(root, `${folder}/white.png`, await solid("#ffffff", 40, 40));
  await put(root, `${folder}/red.png`, await solid("#ff0000", 80, 80));
  const layers: CanvasLayer[] = [
    {
      ...{ name: "Sky", src: "red.png", x: -20, y: -20, opacity: 1 },
      mask: { src: "white.png", x: 0, y: 0, width: 40, height: 40 },
      stroke: { width: 6, color: "#0000ff", position: "inside" },
    },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 40, height: 40, layers }, canvasPath));
  // Each edge of the canvas, then beside the hole the stroke on the mask makes.
  const points = [
    [0.05, 0.5],
    [0.95, 0.5],
    [0.5, 0.05],
    [0.5, 0.95],
    [0.73, 0.5],
  ] as const;
  await page.goto("/");
  await noteTabs(page);
  expectNear(await inEditor(page, canvasPath, points, 1), [RED, RED, RED, RED, RED], "the canvas as it opened");
  const rows = await canvasPanels(page);
  await rows.locator(".canvas-layer-mask").click();
  await page.locator(".editor-canvas .canvas-stage").focus();
  await page.keyboard.press("e");
  const box = page.locator(".editor-canvas .canvas-box");
  const at = await box.boundingBox();
  if (!at) throw new Error("no canvas box");
  const drawn = async () => sample(await box.screenshot(), points);
  const wanted: Rgb[] = [RED, RED, RED, RED, BLUE];
  await page.mouse.move(at.x + at.width / 2, at.y + at.height * 0.45);
  await page.mouse.down();
  await page.mouse.move(at.x + at.width / 2, at.y + at.height * 0.55, { steps: 4 });
  await expect(box.locator(".canvas-live-mask-box")).toHaveCount(1);
  expectNear(await drawn(), wanted, "the button held");
  await page.mouse.up();
  await expect(box.locator(".canvas-live-mask-box")).toHaveCount(0);
  expectNear(await drawn(), wanted, "the stroke done");
});

test("shows scrollbars while what the stage draws reaches past the view, and pans by their thumbs", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/scrolled.canvas.html`;
  await put(root, `${folder}/warm.png`, await solid("#cc6633", 40, 30));
  await put(root, `${folder}/cool.png`, await solid("#3366cc", 20, 20));
  const layers: CanvasLayer[] = [
    { name: "Far", src: "cool.png", x: 200, y: 150, opacity: 1 },
    { name: "Warm", src: "warm.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 40, height: 30, layers }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath, [[0.5, 0.5]]);
  const overflowing = page.locator(".editor-canvas .stage-scrollbar.is-overflowing");
  const stage = await page.locator(".editor-canvas .canvas-stage").boundingBox();
  if (!stage) throw new Error("no stage");

  // The canvas crops Far, but its outline shows past the edge while selected.
  await expect(overflowing).toHaveCount(2);
  await page.mouse.click(stage.x + 8, stage.y + 8);
  await expect(page.locator(".editor-canvas .canvas-selection")).toBeHidden();
  await expect(overflowing).toHaveCount(0);

  await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
  for (let step = 0; step < 6; step++) await page.mouse.wheel(0, -400);
  await expect(overflowing).toHaveCount(2);
  const panned = () =>
    page
      .locator(".editor-canvas .canvas-viewport")
      .evaluate((node) => new DOMMatrix(getComputedStyle(node).transform).e);
  const before = await panned();
  const thumb = page.locator(".editor-canvas .stage-scrollbar-x .stage-scrollbar-thumb");
  const from = await thumb.boundingBox();
  if (!from) throw new Error("no thumb");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 40, from.y + from.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect.poll(panned).toBeLessThan(before);
  expect((await thumb.boundingBox())?.x).toBeCloseTo(from.x + 40, 0);
  await expect(page.locator(".editor-canvas .canvas-selection")).toBeHidden();
});

// Every blend mode, a cell each, over one warm backdrop, then Multiply at
// half opacity, then the nested fixture: a Multiply layer in a group that
// passes through, is isolated, and is isolated at half opacity.
const CELL = 6;
const CELLS = BLEND_MODES.length + 4;

test("draws every blend mode and group alike in the editor, from disk and as its PNG", async ({ page, request }) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/modes.canvas.html`;
  await put(root, `${folder}/warm.png`, await solid("#cc6633", CELL * CELLS, CELL));
  await put(root, `${folder}/cool.png`, await solid("#3366cc", CELL, CELL));
  const cool = (cell: number, fields: Partial<CanvasLayer> = {}) =>
    ({ name: `Cell ${cell}`, src: "cool.png", x: cell * CELL, y: 0, opacity: 1, ...fields }) as CanvasLayer;
  const shade = (cell: number) => [cool(cell, { blend: "multiply" })];
  const first = BLEND_MODES.length;
  const layers: CanvasLayer[] = [
    { kind: "group", name: "Through", opacity: 1, isolation: "pass-through", layers: shade(first + 1) },
    { kind: "group", name: "Isolated", opacity: 1, isolation: "isolate", layers: shade(first + 2) },
    { kind: "group", name: "Faded", opacity: 0.5, isolation: "isolate", layers: shade(first + 3) },
    cool(first, { opacity: 0.5, blend: "multiply" }),
    ...BLEND_MODES.map((blend, cell) => cool(cell, blend === "normal" ? {} : { blend })),
    { name: "Warm", src: "warm.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: CELL * CELLS, height: CELL, layers }, canvasPath));
  const points = Array.from({ length: CELLS }, (_, cell) => [(cell + 0.5) / CELLS, 0.5] as const);

  const png = await asPng(request, canvasPath, points);
  // Multiply alone, passed through, and the isolated group's gray as it is.
  expect(png[BLEND_MODES.indexOf("multiply")]).toEqual([41, 41, 41]);
  expect(png[first + 1]).toEqual([41, 41, 41]);
  expect(png[first + 2]).toEqual([51, 102, 204]);
  await page.goto("/");
  await noteTabs(page);
  const name = (cell: number) =>
    cell < first ? BLEND_MODES[cell] : ["multiply 50%", "through", "isolated", "faded"][cell - first];
  const agree = (seen: readonly Rgb[], where: string) => {
    const far = seen.flatMap((color, cell) =>
      color.some((channel, at) => Math.abs(channel - png[cell][at]) > 3)
        ? [`${name(cell)}: ${color.join(",")} for ${png[cell].join(",")}`]
        : [],
    );
    expect(far, `${where} drew apart from the PNG`).toEqual([]);
  };
  agree(await inEditor(page, canvasPath, points, layers.length), "the editor");
  agree(await fromDisk(page, path.join(root, ...canvasPath.split("/")), points), "the file from disk");
});

test("draws strokes and shadows alike in the editor, from disk and as its PNG, a group's around what it draws", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/effects.canvas.html`;
  await put(root, `${folder}/paper.png`, await solid("#ffffff", 160, 40));
  await put(root, `${folder}/red.png`, await solid("#ff0000", 12, 12));
  const red = (x: number, fields: Partial<CanvasImageLayer> = {}): CanvasImageLayer => ({
    name: `Red ${x}`,
    src: "red.png",
    x,
    y: 14,
    opacity: 1,
    ...fields,
  });
  const GREEN: Rgb = [0, 255, 0];
  const layers: CanvasLayer[] = [
    red(10, { stroke: { width: 4, color: "#0000ff", position: "outside" } }),
    red(40, { stroke: { width: 3, color: "#0000ff", position: "inside" } }),
    red(70, { shadow: { angle: 180, distance: 8, blur: 0, color: "#000000", opacity: 1 } }),
    {
      kind: "group",
      name: "Pair",
      opacity: 1,
      isolation: "pass-through",
      stroke: { width: 3, color: "#00ff00", position: "outside" },
      layers: [red(110), red(124)],
    },
    { name: "Paper", src: "paper.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 160, height: 40, layers }, canvasPath));
  // A stroke's band, the layer within it, a shadow past it, and a group's
  // stroke outside its first layer and between its two.
  const at = (x: number, y: number) => [(x + 0.5) / 160, (y + 0.5) / 40] as const;
  const points = [at(8, 20), at(16, 20), at(41, 20), at(46, 20), at(86, 20), at(75, 20), at(108, 20), at(116, 20)];
  const wanted: Rgb[] = [BLUE, RED, BLUE, RED, [0, 0, 0], RED, GREEN, RED];
  expectNear(await asPng(request, canvasPath, points), wanted, "the PNG");
  await page.goto("/");
  await noteTabs(page);
  expectNear(await inEditor(page, canvasPath, points, layers.length), wanted, "the editor");
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/")), points), wanted, "the file from disk");
});

test("draws shapes alike in the editor, from disk and as its PNG, a stroke along each one's outline and a gradient along its line", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/shapes.canvas.html`;
  await put(root, `${folder}/paper.png`, await solid("#ffffff", 660, 120));
  const shape = (name: CanvasShapeLayer["shape"], x: number, fields: Partial<CanvasShapeLayer> = {}) =>
    ({
      kind: "shape",
      name,
      shape: name,
      x,
      y: 10,
      width: 40,
      height: 40,
      color: "#ff0000",
      opacity: 1,
      ...fields,
    }) as const;
  const gradient = (text: string) => {
    const read = parseGradient(text);
    if (!read) throw new Error(`no gradient: ${text}`);
    return read;
  };
  const layers: CanvasLayer[] = [
    shape("triangle", 10),
    shape("star", 70, { stroke: { width: 4, color: "#0000ff", position: "outside" } }),
    shape("ellipse", 130, { color: "none", stroke: { width: 4, color: "#0000ff", position: "inside" } }),
    shape("rectangle", 190, { y: 25, height: 10, rotation: 90 }),
    shape("rectangle", 250, { cornerRadii: [40, 0, 20, 0] }),
    shape("star", 310, { cornerRadius: 4 }),
    shape("rectangle", 370, { rotation: 90, gradient: gradient("linear 0 50 100 50, #ff0000 1 0, #0000ff 1 100") }),
    shape("ellipse", 430, { gradient: gradient("radial 50 50 100 50, #ff0000 1 0, #ff0000 0 100") }),
    shape("ellipse", 490, { stroke: { width: 40, color: "#0000ff", position: "inside" } }),
    // A dashed line with a triangle at its end, then a slanted one whose
    // gradient runs along it.
    shape("line", 550, {
      ...{ y: 20, width: 50, height: 1, thickness: 4, lineStyle: "dashed" },
      arrowheads: { start: "none", end: "triangle", size: 100 },
      stroke: { width: 3, color: "#0000ff", position: "outside" },
    }),
    shape("line", 610, {
      ...{ thickness: 10, direction: "up-right" },
      gradient: gradient("linear 0 100 100 0, #ff0000 1 0, #0000ff 1 100"),
    }),
    // A second row: a closed curve turned over, a stroke outside it; an open
    // path, filled straight across its ends; one that goes around its middle
    // twice, in an outside stroke alone.
    shape("path", 10, {
      y: 70,
      ...{ path: "M0 100 C0 -33 100 -33 100 100 Z", rotation: 180 },
      stroke: { width: 4, color: "#0000ff", position: "outside" },
    }),
    shape("path", 70, {
      y: 70,
      path: "M0 0 L100 0 L100 100",
      stroke: { width: 6, color: "#0000ff", position: "center" },
    }),
    shape("path", 130, {
      y: 70,
      ...{ color: "none", path: "M0 0 L100 0 L100 100 L0 100 L0 0 L100 0 L100 100 L0 100 Z" },
      stroke: { width: 4, color: "#0000ff", position: "outside" },
    }),
    { name: "Paper", src: "paper.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 660, height: 120, layers }, canvasPath));
  // Each shape's fill and a corner of its box it leaves clear, clear of the
  // selected triangle's handles too; the star's stroke past its top point; the
  // ellipse's within its edge.
  //
  // The last solid rectangle's four corners, each with its own radius; the
  // rounded star's top point, short of its box, and its middle.
  //
  // A quarter and three quarters down the turned linear gradient; the radial
  // one's middle and halfway out. The last ellipse's middle and near its edge,
  // both within a stroke as wide as it is.
  const at = (x: number, y: number) => [(x + 0.5) / 660, (y + 0.5) / 120] as const;
  const points = [
    at(30, 45),
    at(15, 15),
    at(90, 30),
    at(90, 7),
    at(72, 12),
    at(131, 30),
    at(150, 30),
    at(210, 13),
    at(194, 30),
    at(254, 14),
    at(288, 13),
    at(288, 48),
    at(253, 47),
    at(330, 14),
    at(330, 30),
    at(390, 19),
    at(390, 39),
    at(450, 30),
    at(460, 30),
    at(510, 30),
    at(494, 30),
    // The first dash and the stroke over it, the gap after it, the head and the
    // clear beside its tip.
    at(555, 20),
    at(555, 16),
    at(566, 20),
    at(586, 23),
    at(598, 12),
    // A quarter along the slanted one, three quarters, and a corner off its way.
    at(619, 39),
    at(640, 20),
    at(614, 14),
    // The turned curve's top edge with the stroke over it, its middle, and the
    // corner of its box it leaves clear.
    at(30, 67),
    at(30, 90),
    at(13, 106),
    // The open path's line, what it goes around, no line across its ends.
    at(90, 70),
    at(100, 80),
    at(85, 87),
    at(80, 100),
    // Beside the last one's edge, and its middle.
    at(127, 90),
    at(150, 90),
  ];
  const WHITE: Rgb = [255, 255, 255];
  const wanted: Rgb[] = [
    ...[RED, WHITE, RED, BLUE, WHITE, BLUE, WHITE, RED, WHITE, WHITE, RED, WHITE, RED, WHITE, RED],
    [193, 0, 62],
    [65, 0, 190],
    [255, 6, 6],
    [255, 134, 134],
    ...[BLUE, BLUE],
    ...[RED, BLUE, WHITE, RED, WHITE],
    [191, 0, 64],
    [64, 0, 191],
    WHITE,
    ...[BLUE, RED, WHITE],
    ...[BLUE, RED, WHITE, WHITE],
    ...[BLUE, WHITE],
  ];
  expectNear(await asPng(request, canvasPath, points), wanted, "the PNG");
  await page.goto("/");
  await noteTabs(page);
  expectNear(await inEditor(page, canvasPath, points, layers.length), wanted, "the editor");
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/")), points), wanted, "the file from disk");

  const rows = await canvasPanels(page);
  await rows.locator(".canvas-layer-name", { hasText: "star" }).first().click();
  const fields = page.locator("#inspector-controls .canvas-star-fields");
  expect(await iconFieldRows(fields)).toEqual([
    ["Rotation", "Points"],
    ["Inner radius", "Corner radius"],
  ]);

  const angle = fields.getByRole("textbox", { name: "Rotation" });
  await angle.fill("45");
  await angle.press("Enter");
  await expect(angle).toHaveValue("45°");
  await expect(page.getByRole("button", { name: "Reset rotation" })).toHaveCount(0);
  await fields.locator(".field-mark").first().dblclick();
  await expect(angle).toHaveValue("0°");
});

test("previews a Color grading range, keeps one wheel drag as one edit and reopens its preset", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/grade.canvas.html`;
  const width = 120;
  const height = 80;
  await put(root, `${folder}/gray.png`, await solid("#808080", width, height));
  const layers: CanvasLayer[] = [{ name: "Gray", src: "gray.png", x: 0, y: 0, opacity: 1 }];
  await put(root, canvasPath, newCanvasHtml({ width, height, layers }, canvasPath));
  const text = fileText(root, canvasPath);
  await keepLive(page);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await noteTabs(page);
  const center = [[0.5, 0.5]] as const;
  const plain = await inEditor(page, canvasPath, center, 1);
  const rows = await canvasPanels(page);
  await page.locator(".canvas-view .canvas-layers-add").click();
  await page.locator(".context-menu .has-submenu", { hasText: "Adjustment" }).hover();
  await page.getByRole("menuitem", { name: "Color grading", exact: true }).click();
  const fields = page.locator("#inspector-controls .canvas-grading");
  const picker = page.locator(".canvas-layer-settings-head").getByRole("button", { name: /^Color grading presets/ });
  await expect(picker).toHaveAccessibleName("Color grading presets: Custom");
  const wheel = fields.getByRole("button", { name: "Midtones color wheel" });
  const strength = fields.getByRole("textbox", { name: "Tint strength" });
  const box = page.locator(".editor-canvas .canvas-box");
  const seen = async () => sample(await box.screenshot(), center);
  await expect.poll(text).toContain('data-settings="neutral"');
  const neutral = await text();
  const global = fields.getByRole("button", { name: "Global color wheel" });
  const innerRed = async (target: Locator) => (await sample(await target.screenshot(), [[0.3, 0.3]]))[0][0];
  expect(await innerRed(wheel)).toBeGreaterThan(await innerRed(global));
  await global.click();
  expect(await innerRed(global)).toBeGreaterThan(await innerRed(wheel));
  expect(await text()).toBe(neutral);
  const [hue, tint, saturation, luminance] = await Promise.all(
    ["Hue", "Tint strength", "Saturation", "Luminance"].map((name) =>
      fields.getByRole("textbox", { name, exact: true }).evaluate((field) => field.getBoundingClientRect().top),
    ),
  );
  expect(hue).toBe(tint);
  expect(saturation).toBe(luminance);
  expect(saturation).toBeGreaterThan(hue);
  const tone = fields.getByRole("button", { name: "Color & tone", exact: true });
  const temperature = fields.getByRole("textbox", { name: "Temperature" });
  await expect(temperature).toBeVisible();
  await tone.click();
  await expect(temperature).toBeHidden();
  await expect(fields.getByRole("textbox", { name: "Balance" })).toBeVisible();
  await tone.press("Enter");
  await expect(temperature).toBeVisible();
  await wheel.hover();
  const bounds = await wheel.boundingBox();
  if (!bounds) throw new Error("Missing midtones wheel");
  await page.mouse.down();
  await page.mouse.move(Math.round(bounds.x + bounds.width / 2) - 80, Math.round(bounds.y + bounds.height / 2), {
    steps: 5,
  });
  await expect(wheel).toHaveCSS("cursor", "none");
  await expect(strength).toHaveValue("20%");
  const color = await seen();
  expect(color[0][0]).toBeGreaterThan(color[0][2] + 12);
  expect(await text()).toBe(neutral);
  await page.mouse.up();
  await expect.poll(text).toContain("midtones(");
  const saved = await text();
  const png = await asPng(request, canvasPath, center);
  expectNear(color, png, "the Color grading preview");
  expectNear(await fromDisk(page, path.join(root, canvasPath), center), png, "the standalone grade");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toBe(neutral);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(text).toBe(saved);
  await fields.getByRole("button", { name: "Preview shadows" }).hover();
  await page.mouse.down();
  const [r, g, b] = (await seen())[0];
  expect(r).toBeLessThan(10);
  expect([r, g]).toEqual([g, b]);
  await page.mouse.up();
  expect(await seen()).toEqual(color);
  expect(await text()).toBe(saved);

  await picker.click();
  const custom = page.getByRole("menuitemradio", { name: "Custom", exact: true });
  await expect(custom).toBeChecked();
  await page
    .locator(".context-menu-pair")
    .filter({ has: custom })
    .getByRole("menuitem", { name: "Save preset…" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Save Color grading preset" });
  await dialog.getByRole("textbox").fill("Golden hour");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(picker).toHaveText("Golden hour");
  await rows.first().getByRole("button", { name: "Hide Color grading" }).click();
  expect(await seen()).toEqual(plain);
  await rows.first().getByRole("button", { name: "Show Color grading" }).click();
  await expect.poll(text).toBe(saved);
  await page.emulateMedia({ colorScheme: "light" });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await canvasPanels(page);
  await rows.first().locator(".canvas-layer-name").click();
  await expect(picker).toHaveText("Golden hour");
  await expect(strength).toHaveValue("20%");
  expect(await seen()).toEqual(color);

  await rows.first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
  await expect(rows).toHaveCount(3);
  await expect(strength).toHaveValue("20%");
  await rows.first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Lock", exact: true }).click();
  await expect(wheel).toBeDisabled();
  await expect(picker).toBeDisabled();
});

test("previews a Color grading preset on an image, restores its name on undo and resets it while folded", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const rows = await canvasPanels(page);
  await rows.locator(".canvas-layer-name", { hasText: "Side" }).click({ button: "right" });
  await page.locator(".context-menu .has-submenu", { hasText: "Add Adjustment" }).hover();
  await page.getByRole("menuitem", { name: "Color grading", exact: true }).click();
  const text = fileText(root, canvasPath);
  const neutral = 'data-adjust="color-grading(neutral)"';
  await expect.poll(text).toContain(neutral);
  const section = page.locator("#inspector-controls").getByRole("group", { name: "Color grading", exact: true });
  const head = section.locator(".canvas-part-head");
  const picker = head.getByRole("button", { name: /^Color grading presets/ });
  const strength = section.getByRole("textbox", { name: "Tint strength" });
  const box = page.locator(".editor-canvas .canvas-box");
  const blueInRed = async () => (await sample(await box.screenshot()))[0][2];
  await picker.press("ArrowDown");
  const blue = page.getByRole("menuitemradio", { name: "Blue hour" });
  await blue.hover();
  await expect(strength).toHaveValue("50%");
  await expect.poll(blueInRed).toBeGreaterThan(25);
  expect(await text()).toContain(neutral);
  await page.keyboard.press("Escape");
  await expect(strength).toHaveValue("0%");
  await expect.poll(blueInRed).toBeLessThan(5);

  await picker.click();
  await blue.click();
  await expect.poll(text).toContain("midtones(219 50 100 4)");
  await expect(picker).toHaveText("Blue hour");
  await strength.press("ArrowDown");
  await expect.poll(text).toContain("midtones(219 49 100 4)");
  await expect(picker).toHaveText("Custom");
  await picker.press("ControlOrMeta+z");
  await expect(picker).toHaveText("Blue hour");
  await expect(strength).toHaveValue("50%");

  await head.getByRole("button", { name: "Color grading", exact: true }).click();
  await expect(strength).toBeHidden();
  await head.getByRole("button", { name: "Reset color grading" }).click();
  await expect.poll(text).toContain(neutral);
  await expect(picker).toHaveText("Custom");
  await expect(strength).toBeHidden();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(picker).toHaveText("Blue hour");
  await expect.poll(text).toContain("midtones(219 50 100 4)");
});

test("previews Film on an image, keeps its grain edits across formats and draws the halo in all three pictures", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/film.canvas.html`;
  const width = 256;
  const height = 192;
  const light = await solid("#ffffff", width / 2, height);
  const scene = await sharp(await solid("#505050", width, height))
    .composite([{ input: light, left: width / 2, top: 0 }])
    .png()
    .toBuffer();
  await put(root, `${folder}/light.png`, scene);
  const layers: CanvasLayer[] = [{ name: "Light", src: "light.png", x: 0, y: 0, opacity: 1 }];
  await put(root, canvasPath, newCanvasHtml({ width, height, layers }, canvasPath));
  const text = fileText(root, canvasPath);
  await keepLive(page);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath, POINTS, 1);
  const rows = await canvasPanels(page);
  await rows.locator(".canvas-layer-name").click({ button: "right" });
  await page.locator(".context-menu .has-submenu", { hasText: "Add Adjustment" }).hover();
  await page.getByRole("menuitem", { name: "Film", exact: true }).click();
  const box = page.locator(".editor-canvas .canvas-box");
  const render = box.locator("canvas.canvas-film-render");
  const editor = page.locator("#inspector-controls .canvas-film");
  const size = editor.getByRole("textbox", { name: "Grain size" });
  const sizeSlider = editor.getByRole("slider", { name: "Grain size" });
  const format = (mm: number) => editor.getByRole("button", { name: `${mm} mm`, exact: true }).click();
  await expect(render).toBeVisible();
  await expect(editor.locator(".canvas-film-detail")).toBeVisible();
  await expect(size).toHaveValue("1.1×");
  await format(16);
  await expect(size).toHaveValue("2.2×");
  await expect(editor.getByRole("textbox", { name: "Halation radius" })).toHaveValue("35 px");
  await expect(editor.getByRole("textbox", { name: "Bloom radius" })).toHaveValue("78 px");
  await expect.poll(text).toContain('data-adjust="film(unbacked 16 ');
  const before = await text();
  await editor.getByRole("button", { name: "Emulsion: Unbacked" }).click();
  await page.locator(".context-menu button", { hasText: "High speed" }).hover();
  await expect(size).toHaveValue("2.9×");
  await page.keyboard.press("Escape");
  await expect(size).toHaveValue("2.2×");
  expect(await text()).toBe(before);

  const grain = async () => sample(await box.screenshot(), POINTS);
  const originalGrain = await grain();
  const mark = editor.locator(".field-mark", { hasText: "Size" });
  await mark.hover();
  const handle = await mark.boundingBox();
  if (!handle) throw new Error("No grain size handle");
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 + 8, handle.y + handle.height / 2, { steps: 4 });
  await expect(size).toHaveValue("2.6×");
  await expect(sizeSlider).toHaveValue("2.6");
  expect(await grain()).not.toEqual(originalGrain);
  expect(await text()).toBe(before);
  await page.mouse.up();
  await expect.poll(text).toContain("grain(42 1.326531 ");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toBe(before);
  expect(await grain()).toEqual(originalGrain);
  await size.click();
  await page.keyboard.type("2.3");
  await size.press("Enter");
  await format(35);
  await expect(size).toHaveValue("1.2×");
  await format(16);
  await expect(size).toHaveValue("2.3×");
  await expect(sizeSlider).toHaveValue("2.3");
  await expect(editor.locator(".picker.edited")).toBeVisible();

  // Keep the scene's light scatter alone. A flat area far from the light
  // stays gray, and the same gray near the light takes on the red halo.
  await editor.getByRole("button", { name: "Grain enabled" }).click();
  await expect(size).toBeDisabled();
  await expect(sizeSlider).toBeDisabled();
  await editor.getByRole("button", { name: "Bloom enabled" }).click();
  await format(35);
  await expect.poll(text).toContain("grain(42 1.173469 38 22 47 off)");
  await expect.poll(text).toContain("bloom(23 40 73 off)");
  await expect.poll(text).toContain('data-adjust="film(unbacked 35 ');
  const points = [40, 118, 176].map((x) => [(x + 0.5) / width, 0.5] as const);
  const png = await asPng(request, canvasPath, points);
  expect(png[0]).toEqual([80, 80, 80]);
  expect(png[1][0] - png[1][2]).toBeGreaterThan(30);
  expect(png[2]).toEqual([255, 255, 255]);
  expectNear(await sample(await box.screenshot(), points), png, "the Film preview");
  expectNear(await fromDisk(page, path.join(root, canvasPath), points), png, "the file from disk");
  await page.reload();
  await expect(render).toBeVisible();
  expectNear(await sample(await box.screenshot(), points), png, "the reopened editor");
  await canvasPanels(page);
  await page.locator(".canvas-layer-part-name", { hasText: "Film" }).click();
  await expect(size).toBeDisabled();
  await format(16);
  await expect(size).toHaveValue("2.3×");
  await rows.first().click({ button: "right" });
  await page.locator(".context-menu .has-submenu", { hasText: "Add Adjustment" }).hover();
  await page.getByRole("menuitem", { name: "Invert", exact: true }).click();
  await expect.poll(text).toContain("; invert(100%)");
  const inverted = await asPng(request, canvasPath, points);
  expectNear(await sample(await box.screenshot(), points), inverted, "invert after Film");
  await page.locator(".canvas-layer-part-name", { hasText: "Film" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move down", exact: true }).click();
  await expect.poll(text).toContain('data-adjust="invert(100%); film(');
  const moved = await asPng(request, canvasPath, points);
  expect(moved[1][0] - inverted[1][0]).toBeGreaterThan(30);
  expectNear(await sample(await box.screenshot(), points), moved, "invert before Film");
  await expect(size).toHaveValue("2.3×");
  await rows.first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
  await expect(render).toHaveCount(2);
  await rows.first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Lock", exact: true }).click();
  await page.locator(".canvas-layer-part-name", { hasText: "Film" }).first().click();
  await expect(editor.getByRole("button", { name: "Grain enabled" })).toBeDisabled();
  await expect(editor.getByRole("button", { name: "35 mm" })).toBeDisabled();
});

test("Film as an adjustment layer spreads light across layers and matches the exported composite", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/composite.canvas.html`;
  const width = 256;
  const height = 192;
  await put(root, `${folder}/light.png`, await solid("#ffffff", width / 2, height));
  await put(root, `${folder}/dark.png`, await solid("#505050", width / 2, height));
  const layers: CanvasLayer[] = [
    { name: "Light", src: "light.png", x: width / 2, y: 0, opacity: 1 },
    { name: "Dark", src: "dark.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width, height, layers }, canvasPath));
  const text = fileText(root, canvasPath);
  await keepLive(page);
  await page.goto("/");
  await noteTabs(page);
  const points = [40, 118, 176].map((x) => [(x + 0.5) / width, 0.5] as const);
  const plain = await inEditor(page, canvasPath, points);
  const rows = await canvasPanels(page);
  const box = page.locator(".editor-canvas .canvas-box");
  await page.locator(".canvas-view .canvas-layers-add").click();
  await page.locator(".context-menu .has-submenu", { hasText: "Adjustment" }).hover();
  await page.getByRole("menuitem", { name: "Film", exact: true }).click();
  await expect(rows.locator(".canvas-layer-name")).toHaveText(["Film", "Light", "Dark"]);
  const editor = page.locator("#inspector-controls .canvas-film");
  await expect(editor.locator(".canvas-film-detail")).toBeVisible();
  await editor.getByRole("button", { name: "Grain enabled" }).click();
  await editor.getByRole("button", { name: "Bloom enabled" }).click();
  await expect.poll(text).toContain('data-settings="unbacked 35 ');
  await expect.poll(text).toContain("bloom(23 40 73 off)");
  const png = await asPng(request, canvasPath, points);
  expect(png[1][0] - plain[1][0]).toBeGreaterThan(30);
  const seen = async () => sample(await box.screenshot(), points);
  await expect.poll(async () => (await seen())[1][0]).toBeGreaterThan(110);
  expectNear(await seen(), png, "the Film adjustment");
  expectNear(await fromDisk(page, path.join(root, canvasPath), points), png, "the standalone composite");
  await rows.first().getByRole("button", { name: "Hide Film" }).click();
  expect(await seen()).toEqual(plain);
  await rows.first().getByRole("button", { name: "Show Film" }).click();
  await expect.poll(async () => (await seen())[1][0]).toBeGreaterThan(110);
  await expect.poll(text).not.toContain('data-visibility="hidden"');
  await page.reload();
  await expect.poll(async () => (await seen())[1][0]).toBeGreaterThan(110);
  expectNear(await seen(), png, "the reopened composite");
});

// Only Bloom is on, and both stripes fall below its threshold, so any loss of
// contrast comes from resampling.
const STRIPED_FILM = { ...DEFAULT_FILM, softnessOff: true, grainOff: true, halationOff: true, bloomThreshold: 100 };
const STRIPES: CanvasImageLayer = { name: "Stripes", src: "stripes.png", x: 0, y: 0, opacity: 1 };
for (const [kind, layers] of [
  ["a large image", [{ ...STRIPES, adjustments: [{ filter: "film", film: STRIPED_FILM }] }]],
  [
    "a large canvas as an adjustment layer",
    [{ kind: "adjustment", name: "Film", filter: "film", film: STRIPED_FILM, opacity: 1 }, STRIPES],
  ],
] satisfies [string, CanvasLayer[]][]) {
  test(`Film on ${kind} restores one-pixel detail after a drag`, async ({ page, request }) => {
    test.setTimeout(60_000);
    const root = await spaceRoot(request);
    const folder = `canvas-${Date.now()}`;
    left = { folder };
    const canvasPath = `${folder}/striped.canvas.html`;
    const width = 3072;
    const height = 1536;
    const stripes = Buffer.alloc(width * height, Buffer.from([192, 32]));
    const png = await sharp(stripes, { raw: { width, height, channels: 1 } })
      .png()
      .toBuffer();
    await put(root, `${folder}/stripes.png`, png);
    await put(root, canvasPath, newCanvasHtml({ width, height, layers }, canvasPath));
    await page.goto("/");
    await noteTabs(page);
    const box = page.locator(".editor-canvas .canvas-box");
    const proof = page.locator(".editor-canvas .canvas-proof");
    const detail = () =>
      proof.evaluate((picture: HTMLImageElement) => {
        const context = document.createElement("canvas").getContext("2d");
        if (!context) throw new Error("No canvas context");
        const { naturalWidth: w, naturalHeight: h } = picture;
        context.drawImage(picture, 0, 0);
        const top = context.getImageData(0, 0, 1, 1).data[3];
        context.drawImage(picture, -w / 2, -h / 2);
        const pair = context.getImageData(0, 0, 2, 1).data;
        return [w, h, pair[0], pair[4], top];
      });
    // Drawing Film without a GPU, saving and flattening take seconds on a slow
    // machine. The server's answer is waited for on its own, so a failure says
    // whether the picture was never asked for, never drawn or never shown.
    const sharpened = async (change: () => Promise<void>) => {
      const asked = `${pictureUrl(canvasPath)}&revision=`;
      const [answer] = await Promise.all([
        page.waitForResponse((response) => response.url().includes(asked), { timeout: 20_000 }),
        change(),
      ]);
      expect(answer.status(), "the saved picture's answer").toBe(200);
      await expect(proof).toBeVisible({ timeout: 15_000 });
    };

    await sharpened(() => openCanvas(page, canvasPath));
    await expect(box.locator(":scope > li")).toHaveCount(layers.length);
    await expect(page.getByRole("button", { name: "Pixel view" })).toHaveAttribute("aria-pressed", "false");
    expect(await detail()).toEqual([width, height, 192, 32, 255]);
    const at = await box.boundingBox();
    if (!at) throw new Error("no canvas box");
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 4);
    await page.mouse.down();
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2, { steps: 3 });
    await expect(proof).toBeHidden();
    await sharpened(() => page.mouse.up());
    expect(await detail()).toEqual([width, height, 192, 32, 0]);

    // A sharp bitmap can still lose both stripes when centered half a
    // screen pixel from the grid. Check the displayed pair at 1:1 too.
    const zoom = page.locator(".editor-canvas").getByRole("textbox", { name: "Zoom", exact: true });
    await zoom.fill("100");
    await zoom.press("Enter");
    await expect(page.locator(".editor-canvas .canvas-viewport")).toHaveCSS("--canvas-zoom", "1");
    const x = Math.floor(at.x + at.width / 2);
    const y = Math.floor(at.y + at.height / 2);
    const screen = await page.screenshot({ clip: { x, y, width: 2, height: 1 } });
    const pair = await sample(screen, [
      [0, 0],
      [0.5, 0],
    ]);
    expect(pair.map(([red]) => red).sort((a, b) => a - b)).toEqual([32, 192]);
  });
}

// Counts writes to the actual Film output, including any second rendering in
// a sampled copy, and each paint a sampled copy asks for. Copying the
// finished bitmap needs no backdrop.
const countDraws = (page: Page) =>
  page.evaluateHandle(() => {
    const count = { film: 0, samples: 0 };
    const context = CanvasRenderingContext2D.prototype;
    context.drawImage = new Proxy(context.drawImage, {
      apply(draw, target: CanvasRenderingContext2D, args) {
        if (target.canvas.matches(".canvas-film-layer[data-backdrop]")) count.film++;
        return Reflect.apply(draw, target, args);
      },
    });
    const canvas = HTMLCanvasElement.prototype as HTMLCanvasElement & { requestPaint(): void };
    const paint = canvas.requestPaint;
    canvas.requestPaint = function () {
      if (this.matches(".canvas-sample")) count.samples++;
      paint.call(this);
    };
    return count;
  });

test("shows the saved picture over the stage and takes it away without drawing Film again", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/covered.canvas.html`;
  await put(root, `${folder}/dark.png`, await solid("#505050", 256, 192));
  // The layer above the Film keeps the stage's own drawing while zoomed in,
  // as a canvas this small is once fitted.
  const layers: CanvasLayer[] = [
    {
      kind: "shape",
      shape: "rectangle",
      name: "Above",
      color: "#505050",
      x: 200,
      y: 0,
      width: 56,
      height: 192,
      opacity: 1,
    },
    { kind: "adjustment", name: "Film", filter: "film", film: DEFAULT_FILM, opacity: 1 },
    { name: "Dark", src: "dark.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 256, height: 192, layers }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath, POINTS, layers.length);
  const calls = await countDraws(page);
  // Two frames without a draw: what a change made due has been drawn.
  const settled = () =>
    page.evaluate(async (count) => {
      const frame = () => new Promise(requestAnimationFrame);
      for (let last = -1; last !== count.film; ) {
        last = count.film;
        for (let k = 0; k < 2; k++) await frame();
      }
      return count.film;
    }, calls);
  const before = await settled();
  const toggle = page.getByRole("button", { name: "Pixel view" });
  const proof = page.locator(".editor-canvas .canvas-proof");
  await toggle.click();
  await expect(proof).toBeVisible();
  expect(await settled()).toBe(before);
  await toggle.click();
  await expect(proof).toHaveCount(0);
  expect(await settled()).toBe(before);
  const field = page.locator(".editor-canvas").getByRole("textbox", { name: "Zoom", exact: true });
  for (const [percent, count] of [
    [50, 1],
    [150, 0],
  ]) {
    await field.fill(String(percent));
    await field.press("Enter");
    await expect(proof).toHaveCount(count);
    expect(await settled()).toBe(before);
  }
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
});

test("draws the layers under a Film where the canvas has them at 150% display scaling", async ({
  playwright,
  request,
  baseURL,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/scaled.canvas.html`;
  const side = 32;
  // Every other column and row, so half a screen pixel's shift grays them.
  const dots = Buffer.from(Array.from({ length: side * side }, (_, k) => (((k % side) + (k >> 5)) % 2 ? 32 : 192)));
  const png = sharp(dots, { raw: { width: side, height: side, channels: 1 } }).png();
  await put(root, `${folder}/stripes.png`, await png.toBuffer());
  const layers: CanvasLayer[] = [
    { kind: "adjustment", name: "Film", filter: "film", film: STRIPED_FILM, opacity: 1 },
    { ...STRIPES, x: 1, y: 3 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 40, height: 40, layers }, canvasPath));
  // A context's `deviceScaleFactor` reports the scale and lays the page out as
  // at 100%, where nothing shifts.
  const scaled = await playwright.chromium.launch({ args: ["--force-device-scale-factor=1.5"] });
  try {
    const page = await scaled.newPage({ baseURL, viewport: null });
    await page.goto("/");
    await noteTabs(page);
    await inEditor(page, canvasPath, POINTS, layers.length);
    const film = page.locator(".editor-canvas .canvas-film-layer[data-backdrop]");
    const seen = () =>
      film.evaluate((canvas: HTMLCanvasElement) => {
        const data = canvas.getContext("2d")?.getImageData(1, 3, 32, 32).data ?? [];
        return [...new Set(Array.from(data).filter((_, k) => k % 4 === 0))].sort((a, b) => a - b);
      });
    await expect.poll(seen).toEqual([32, 192]);
  } finally {
    await scaled.close();
  }
});

test("zoom reuses Film and the Navigator picture, then an edit draws Film once for both", async ({ page, request }) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/zoom.canvas.html`;
  const width = 256;
  const height = 192;
  await put(root, `${folder}/light.png`, await solid("#ffffff", width / 2, height));
  await put(root, `${folder}/dark.png`, await solid("#505050", width, height));
  const film = { ...DEFAULT_FILM, grainOff: true, bloomOff: true };
  const layers: CanvasLayer[] = [
    { kind: "adjustment", name: "Film", filter: "film", film, opacity: 1 },
    { name: "Light", src: "light.png", x: width / 2, y: 0, opacity: 1 },
    { name: "Dark", src: "dark.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width, height, layers }, canvasPath));
  await page.clock.install();
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath, POINTS, layers.length);
  const rows = await canvasPanels(page);
  const navigator = page.locator(".canvas-view .navigator-picture");
  const red = () =>
    navigator.evaluate((canvas: HTMLCanvasElement) => canvas.getContext("2d")?.getImageData(118, 96, 1, 1).data[0]);
  const zoom = async (percent: number) => {
    const field = page.locator(".editor-canvas").getByRole("textbox", { name: "Zoom", exact: true });
    await field.fill(String(percent));
    await field.press("Enter");
    await expect(page.locator(".editor-canvas .canvas-viewport")).toHaveCSS("--canvas-zoom", String(percent / 100));
  };
  await zoom(125);
  await expect.poll(red).toBeGreaterThan(110);
  await page.clock.runFor(400);

  const calls = await countDraws(page);
  await zoom(175);
  await zoom(400);
  expect(await calls.jsonValue()).toEqual({ film: 0, samples: 0 });
  // Cross the pixelated-view threshold and run past the zoom debounce.
  await page.clock.runFor(400);
  expect(await calls.jsonValue()).toEqual({ film: 0, samples: 0 });
  await rows.getByRole("button", { name: "Hide Light" }).click();
  await expect.poll(red).toBe(80);
  await page.clock.runFor(400);
  const { film: draws, samples } = await calls.jsonValue();
  expect(draws).toBe(1);
  expect(samples).toBeGreaterThan(0);
});

test("a gradient and a path's outside stroke show in the Navigator, and under Film", async ({ page, request }) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const width = 200;
  const height = 100;
  const gradient = parseGradient("linear 0 0 100 0, #ff0000 1 0, #ff0000 1 100");
  if (!gradient) throw new Error("no gradient");
  const ball = (name: string, x: number): CanvasLayer => ({
    kind: "shape",
    shape: "ellipse",
    name,
    color: "#000000",
    gradient,
    x,
    y: 20,
    width: 60,
    height: 60,
    opacity: 1,
  });
  // Drawn twice as wide, its inner half cut away by a mask: uncut, it would
  // cover the middle.
  const frame: CanvasLayer = {
    kind: "shape",
    shape: "path",
    name: "Frame",
    path: "M0 0 L100 0 L100 100 L0 100 Z",
    color: "none",
    stroke: { width: 10, color: "#ff0000", position: "outside" },
    x: 90,
    y: 40,
    width: 20,
    height: 20,
    opacity: 1,
  };
  const film = { ...DEFAULT_FILM, grainOff: true, bloomOff: true };
  const sky: CanvasLayer = { kind: "solid", name: "Sky", color: "#0000ff", opacity: 1 };
  const balls: Record<string, CanvasLayer[]> = {
    plain: [ball("Right", 120), ball("Left", 20), frame, sky],
    film: [
      ball("Right", 120),
      { kind: "adjustment", name: "Film", filter: "film", film, opacity: 1 },
      ball("Left", 20),
      frame,
      sky,
    ],
  };
  const points = [
    [0.25, 0.5],
    [0.75, 0.5],
    [0.425, 0.5],
    [0.5, 0.5],
  ] as const;
  for (const [name, layers] of Object.entries(balls)) {
    await put(
      root,
      `${folder}/${name}.canvas.html`,
      newCanvasHtml({ width, height, layers }, `${folder}/${name}.canvas.html`),
    );
  }
  await keepLive(page);
  await page.goto("/");
  await noteTabs(page);
  for (const [name, layers] of Object.entries(balls)) {
    if (name !== "plain") await railSpace(page).click();
    else await openFolder(page, folder);
    await (await treeRow(page, `${folder}/${name}.canvas.html`)).click();
    const box = page.locator(".editor-canvas .canvas-box");
    await expect(box.locator(":scope > li")).toHaveCount(layers.length);
    await canvasPanels(page);
    const shown = async (picture: Promise<Buffer>) =>
      (await sample(await picture, points)).map(([red, , blue]) => (red > 150 && blue < 100 ? "red" : "sky"));
    const all = ["red", "red", "red", "sky"];
    await expect.poll(() => shown(box.screenshot()), { message: `${name} on the canvas` }).toEqual(all);
    const small = page.locator(".canvas-view .navigator-picture");
    await expect.poll(() => shown(small.screenshot()), { message: `${name} in the Navigator` }).toEqual(all);
  }
});

test("Film uses a smaller backdrop during a layer drag and restores detail at the new position", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/drag.canvas.html`;
  const width = 800;
  const height = 400;
  await put(root, `${folder}/light.png`, await solid("#ffffff", width / 2, height));
  const layers: CanvasLayer[] = [
    { kind: "adjustment", name: "Film", filter: "film", film: DEFAULT_FILM, opacity: 1 },
    { name: "Light", src: "light.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width, height, layers }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const box = page.locator(".editor-canvas .canvas-box");
  const film = box.locator(".canvas-film-layer");
  const image = () =>
    film.evaluate((canvas: HTMLCanvasElement) => {
      const alpha = (x: number) => canvas.getContext("2d")?.getImageData(canvas.width * x, 50, 1, 1).data[3];
      return [canvas.width, alpha(0.25), alpha(0.75)];
    });
  await expect.poll(image).toEqual([width, 255, 0]);
  const at = await box.boundingBox();
  if (!at) throw new Error("no canvas box");
  await page.mouse.move(at.x + at.width / 4, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.move(at.x + (3 * at.width) / 4, at.y + at.height / 2, { steps: 4 });
  await expect.poll(image).toEqual([expect.any(Number), 0, 255]);
  expect((await image())[0]).toBeLessThan(width);
  await page.mouse.up();
  await expect.poll(image).toEqual([width, 0, 255]);
});

test("draws blurs alike in the editor, from disk and as its PNG, one keeping its edges opaque to the canvas's border", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/blurs.canvas.html`;
  await put(root, `${folder}/paper.png`, await solid("#ffffff", 80, 80));
  await put(root, `${folder}/red.png`, await solid("#ff0000", 20, 40));
  await put(root, `${folder}/blue.png`, await solid("#0000ff", 20, 40));
  const tile = (src: string, x: number, y: number): CanvasImageLayer => ({
    name: `${src} ${x}`,
    src,
    x,
    y,
    opacity: 1,
  });
  const pair = (name: string, y: number, blur: LayerBlur): CanvasLayer => ({
    kind: "group",
    name,
    opacity: 1,
    isolation: "isolate",
    blur,
    layers: [tile("red.png", 20, y), tile("blue.png", 40, y)],
  });
  const layers: CanvasLayer[] = [
    pair("Soft", 0, { radius: 4, edges: "soft" }),
    pair("Keep", 40, { radius: 4, edges: "keep" }),
    { name: "Paper", src: "paper.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 80, height: 80, layers }, canvasPath));
  // Past each pair's side, its corner on the canvas's border, and the seam
  // its two colors mix across.
  const at = (x: number, y: number) => [(x + 0.5) / 80, (y + 0.5) / 80] as const;
  const points = [at(18, 20), at(21, 0), at(39, 20), at(18, 60), at(20, 79), at(39, 60)];
  const png = await asPng(request, canvasPath, points);
  const [softSide, softCorner, , keepSide, keepCorner, keepSeam] = png;
  for (const faded of [softSide, softCorner]) {
    expect(faded[0]).toBe(255);
    expect(faded[1]).toBeGreaterThan(60);
    expect(faded[1]).toBeLessThan(230);
  }
  expect(keepSide).toEqual([255, 255, 255]);
  expectNear([keepCorner], [RED], "the PNG");
  expect(keepSeam[1]).toBe(0);
  expect(keepSeam[2]).toBeGreaterThan(80);
  await page.goto("/");
  await noteTabs(page);
  const agree = (seen: readonly Rgb[], where: string) => {
    const far = seen.filter((color, index) => color.some((channel, i) => Math.abs(channel - png[index][i]) > 6));
    expect(far, `${where} drew ${JSON.stringify(seen)} for ${JSON.stringify(png)}`).toEqual([]);
  };
  agree(await inEditor(page, canvasPath, points, layers.length), "the editor");
  agree(await fromDisk(page, path.join(root, ...canvasPath.split("/")), points), "the file from disk");
});

test("mixes a blur with its layer alike in the editor, from disk and as its PNG, whichever its edges and mode", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/mixes.canvas.html`;
  await put(root, `${folder}/paper.png`, await solid("#ffffff", 80, 160));
  await put(root, `${folder}/rust.png`, await solid("#a04020", 20, 40));
  await put(root, `${folder}/sea.png`, await solid("#2060a0", 20, 40));
  // Half see-through, which a kept blur has to leave as it is.
  await put(root, `${folder}/glass.png`, await solid("#2060a080", 20, 40));
  const tile = (src: string, x: number, y: number): CanvasImageLayer => ({
    name: `${src} ${y}`,
    src,
    x,
    y,
    opacity: 1,
  });
  const pair = (y: number, right: string, blur: LayerBlur): CanvasLayer => ({
    kind: "group",
    name: `Pair ${y}`,
    opacity: 1,
    isolation: "isolate",
    blur,
    layers: [tile("rust.png", 20, y), tile(right, 40, y)],
  });
  const layers: CanvasLayer[] = [
    pair(0, "sea.png", { radius: 4, edges: "soft", opacity: 0.5 }),
    pair(40, "sea.png", { radius: 4, edges: "soft", opacity: 0.6, blend: "screen" }),
    pair(80, "glass.png", { radius: 4, edges: "keep", opacity: 0.6, blend: "multiply" }),
    pair(120, "glass.png", { radius: 4, edges: "keep", opacity: 0.6, blend: "plus-lighter" }),
    { name: "Paper", src: "paper.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 80, height: 160, layers }, canvasPath));
  // Past each pair's side, inside it, by its seam and in its second color.
  const at = (x: number, y: number) => [(x + 0.5) / 80, (y + 0.5) / 160] as const;
  const points = [20, 60, 100, 140].flatMap((y) => [18, 30, 39, 52].map((x) => at(x, y)));
  const png = await asPng(request, canvasPath, points);
  const [fadedSide, fadedIn, , , screenSide, screenIn, , , multiplySide, multiplyIn] = png;
  for (const side of [fadedSide, screenSide]) expect(side[2]).toBeLessThan(250);
  expect(multiplySide).toEqual([255, 255, 255]);
  expectNear([fadedIn], [[160, 64, 32]], "the faded blur");
  expect(screenIn[0]).toBeGreaterThan(170);
  expect(multiplyIn[0]).toBeLessThan(150);
  await page.goto("/");
  await noteTabs(page);
  const agree = (seen: readonly Rgb[], where: string) => {
    const far = seen.filter((color, index) => color.some((channel, i) => Math.abs(channel - png[index][i]) > 6));
    expect(far, `${where} drew ${JSON.stringify(seen)} for ${JSON.stringify(png)}`).toEqual([]);
  };
  agree(await inEditor(page, canvasPath, points, layers.length), "the editor");
  agree(await fromDisk(page, path.join(root, ...canvasPath.split("/")), points), "the file from disk");
});

test("draws glows alike in the editor, from disk and as its PNG", async ({ page, request }) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/glows.canvas.html`;
  await put(root, `${folder}/paper.png`, await solid("#ffffff", 80, 40));
  await put(root, `${folder}/red.png`, await solid("#ff0000", 12, 12));
  const red = (x: number, fields: Partial<CanvasImageLayer>): CanvasImageLayer => ({
    name: `Red ${x}`,
    src: "red.png",
    x,
    y: 14,
    opacity: 1,
    ...fields,
  });
  const GREEN: Rgb = [0, 255, 0];
  // A full spread makes each glow a hard band, which every reader draws alike.
  const layers: CanvasLayer[] = [
    red(10, { outerGlow: { size: 4, spread: 100, color: "#0000ff", opacity: 1 } }),
    red(40, { innerGlow: { size: 3, spread: 100, color: "#00ff00", opacity: 1 } }),
    { name: "Paper", src: "paper.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 80, height: 40, layers }, canvasPath));
  const at = (x: number, y: number) => [(x + 0.5) / 80, (y + 0.5) / 40] as const;
  const points = [at(8, 20), at(16, 20), at(41, 20), at(46, 20)];
  const wanted: Rgb[] = [BLUE, RED, GREEN, RED];
  expectNear(await asPng(request, canvasPath, points), wanted, "the PNG");
  await page.goto("/");
  await noteTabs(page);
  expectNear(await inEditor(page, canvasPath, points, layers.length), wanted, "the editor");
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/")), points), wanted, "the file from disk");
});

test("draws a layer's own adjustments alike in the editor, from disk and as its PNG, before its effects", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/own.canvas.html`;
  await put(root, `${folder}/paper.png`, await solid("#ffffff", 160, 40));
  await put(root, `${folder}/red.png`, await solid("#ff0000", 12, 12));
  await put(root, `${folder}/warm.png`, await solid("#cc6633", 12, 12));
  const square = (src: string, x: number, adjustments: LayerAdjustment[], fields: Partial<CanvasImageLayer> = {}) =>
    ({ name: `${src} ${x}`, src, x, y: 14, opacity: 1, adjustments, ...fields }) as CanvasImageLayer;
  const flipRed: [number, number][] = [
    [0, 255],
    [255, 0],
  ];
  const grading = {
    ...DEFAULT_GRADING,
    global: { ...DEFAULT_GRADING.global, hue: 180, strength: 100, saturation: 0 },
  };
  const layers: CanvasLayer[] = [
    square("red.png", 10, [{ filter: "invert", amount: 100 }], {
      stroke: { width: 4, color: "#0000ff", position: "outside" },
    }),
    square("warm.png", 26, [
      { filter: "levels", levels: { rgb: { black: 51, gamma: 1, white: 204, outBlack: 225, outWhite: 15 } } },
    ]),
    square("warm.png", 40, [
      { filter: "grayscale", amount: 100 },
      { filter: "brightness-contrast", brightness: 150, contrast: 100 },
    ]),
    square("warm.png", 55, [{ filter: "solid-color", color: "#3366cc" }]),
    square("warm.png", 70, [{ filter: "curves", curves: { r: flipRed } }]),
    square("warm.png", 85, [{ filter: "hue-saturation", hue: 0, saturation: -100, lightness: 50 }]),
    square("warm.png", 100, [
      { filter: "lut", lut: "panchromatic" },
      { filter: "invert", amount: 100, hidden: true },
    ]),
    // Hard ovals: the picture's own box puts its middle point past a small
    // one, and the canvas the group's past a large one.
    square("warm.png", 115, [{ filter: "vignette", vignette: { color: "#287acd", amount: 50, size: 0, softness: 1 } }]),
    square("warm.png", 55, [{ filter: "color-grading", grading }], { y: 1, name: "Graded" }),
    {
      kind: "group",
      name: "Darkened",
      opacity: 1,
      isolation: "pass-through",
      adjustments: [{ filter: "vignette", vignette: { color: "#000000", amount: 50, size: 50, softness: 1 } }],
      layers: [square("red.png", 145, [])],
    },
    {
      kind: "group",
      name: "Inverted",
      opacity: 1,
      isolation: "pass-through",
      adjustments: [{ filter: "invert", amount: 100 }],
      layers: [square("red.png", 130, [])],
    },
    { name: "Paper", src: "paper.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 160, height: 40, layers }, canvasPath));
  // The inverted square leaves its stroke blue. Reversed output levels
  // map the warm square's brightest and darkest channels to 15 and 225.
  const at = (x: number, y: number) => [(x + 0.5) / 160, (y + 0.5) / 40] as const;
  const points = [8, 16, 32, 46, 61, 76, 91, 106, 121, 136, 143, 151].map((x) => at(x, 20));
  points.push(at(61, 7));
  const wanted: Rgb[] = [
    BLUE,
    [0, 255, 255],
    [15, 155, 225],
    [180, 180, 180],
    [51, 102, 204],
    [51, 102, 51],
    [188, 188, 188],
    [120, 120, 120],
    [122, 112, 128],
    [0, 255, 255],
    [255, 255, 255],
    [128, 0, 0],
    [44, 141, 141],
  ];
  expectNear(await asPng(request, canvasPath, points), wanted, "the PNG");
  await page.goto("/");
  await noteTabs(page);
  expectNear(await inEditor(page, canvasPath, points, layers.length), wanted, "the editor");
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/")), points), wanted, "the file from disk");

  const rows = await canvasPanels(page);
  await rows.locator(".canvas-layer-name", { hasText: "warm.png 115" }).click();
  const fields = page.locator("#inspector-controls .canvas-vignette-fields");
  expect(await iconFieldRows(fields)).toEqual([
    ["Amount", "Size"],
    ["Roundness", "Softness"],
  ]);
  await fields.locator('.field-mark[data-tooltip="Softness"]').dblclick();
  await expect(fields.getByRole("slider", { name: "Softness" })).toHaveValue("50");
  const amount = fields.getByRole("textbox", { name: "Amount" });
  await expect(amount).toHaveValue("50%");
  await fields.getByRole("button", { name: "Vignette color: #287acd" }).click();
  await page.getByRole("button", { name: "Purple", exact: true }).click();
  await expect.poll(fileText(root, canvasPath)).toContain("vignette(#9751d7 50 0 50)");
  await fields.locator('.field-mark[data-tooltip="Amount"]').dblclick();
  await expect(amount).toHaveValue("0%");
  await expect.poll(fileText(root, canvasPath)).toContain("vignette(#9751d7 0 0 50)");
});

test("draws every adjustment alike in the editor, from disk and as its PNG, as far as the nearest isolated group", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/adjusted.canvas.html`;
  await put(root, `${folder}/warm.png`, await solid("#cc6633", CELL, CELL));
  const adjust = (filter: AdjustmentFilter, amount: number, fields: Partial<CanvasAdjustmentLayer> = {}) =>
    ({ kind: "adjustment", name: filter, filter, amount, opacity: 1, ...fields }) as CanvasLayer;
  const pair = (brightness: number, contrast: number, fields: Partial<CanvasAdjustmentLayer> = {}) =>
    ({
      kind: "adjustment",
      name: `brightness ${brightness}, contrast ${contrast}`,
      filter: "brightness-contrast",
      brightness,
      contrast,
      opacity: 1,
      ...fields,
    }) as CanvasLayer;
  const tone = (hue: number, saturation: number, lightness: number) =>
    ({
      kind: "adjustment",
      name: `hue ${hue}, saturation ${saturation}, lightness ${lightness}`,
      filter: "hue-saturation",
      hue,
      saturation,
      lightness,
      opacity: 1,
    }) as CanvasLayer;
  const look = (lut: string, fields: Partial<CanvasAdjustmentLayer> = {}) =>
    ({ kind: "adjustment", name: lut, filter: "lut", lut, opacity: 1, ...fields }) as CanvasLayer;
  const mix = (mixer: ChannelMixer, fields: Partial<CanvasAdjustmentLayer> = {}) =>
    ({ kind: "adjustment", name: "Mixer", filter: "channel-mixer", mixer, opacity: 1, ...fields }) as CanvasLayer;
  // Each cell an isolated group, so what it holds changes its warm square alone.
  const cell = (index: number, ...above: CanvasLayer[]): CanvasLayer => ({
    kind: "group",
    name: `Cell ${index}`,
    opacity: 1,
    isolation: "isolate",
    layers: [...above, { name: "Warm", src: "warm.png", x: index * CELL, y: 0, opacity: 1 }],
  });
  const inner = (isolation: "isolate" | "pass-through"): CanvasLayer => ({
    kind: "group",
    name: isolation,
    opacity: 1,
    isolation,
    layers: [adjust("invert", 100)],
  });
  const curves: CanvasAdjustmentLayer = {
    kind: "adjustment",
    name: "Curves",
    filter: "curves",
    opacity: 1,
    curves: {
      rgb: [
        [0, 0],
        [64, 48],
        [192, 208],
        [255, 255],
      ],
      r: [
        [0, 255],
        [255, 0],
      ],
    },
  };
  const oval: CanvasAdjustmentLayer = {
    kind: "adjustment",
    name: "Vignette",
    filter: "vignette",
    vignette: { color: "#000000", amount: 100, size: 50, softness: 50 },
    opacity: 1,
  };
  const cells = [
    pair(150, 100),
    pair(100, 160),
    tone(0, -60, 0),
    tone(90, 0, 0),
    adjust("grayscale", 100),
    adjust("sepia", 60),
    adjust("invert", 100),
    pair(100, 200, { blend: "luminosity" }),
    adjust("invert", 100, { opacity: 0.5 }),
    adjust("invert", 100, { hidden: true }),
    inner("pass-through"),
    inner("isolate"),
    look("panchromatic"),
    look("orthochromatic", { blend: "multiply" }),
    curves,
    { ...curves, blend: "screen" as const, opacity: 0.5 },
    {
      kind: "adjustment",
      name: "Levels",
      filter: "levels",
      opacity: 1,
      levels: {
        rgb: { black: 38, gamma: 2, white: 182, outBlack: 10, outWhite: 190 },
        b: { black: 0, gamma: 1, white: 255, outBlack: 255, outWhite: 0 },
      },
    } satisfies CanvasAdjustmentLayer,
    pair(150, 50),
    tone(0, 100, -50),
    mix({ r: [0, 100, 0, 0], g: [0, 0, 100, 20], b: [100, 0, 0, 0] }),
    mix({ gray: [21, 72, 7, 0] }, { blend: "multiply", opacity: 0.5 }),
    oval,
    { ...oval, vignette: { ...oval.vignette, color: "#287acd" }, blend: "multiply" as const, opacity: 0.5 },
    { ...oval, vignette: { ...oval.vignette, size: 80, softness: 60, roundness: -60 } },
  ];
  const names = [
    ...cells.slice(0, 7).map((layer) => layer.name),
    "luminosity",
    "half opacity",
    "hidden",
    "passed through",
    "isolated",
    "panchromatic",
    "orthochromatic in multiply",
    "red and RGB curves",
    "curves in screen at half opacity",
    "blue and RGB levels",
    "brightness past white, then contrast",
    "saturation past white, then lightness",
    "channels traded",
    "monochrome in multiply at half opacity",
    "vignette of the canvas",
    "vignette in multiply at half opacity",
    "vignette squared off",
  ];
  const layers = cells.map((above, index) => cell(index, above));
  const width = CELL * cells.length;
  await put(root, canvasPath, newCanvasHtml({ width, height: CELL, layers }, canvasPath));
  // The middle of a pixel, since the editor magnifies the canvas and a vignette
  // changes within one.
  const points = cells.map((_, index) => [(index * CELL + CELL / 2 + 0.5) / width, (CELL / 2 + 0.5) / CELL] as const);

  const png = await asPng(request, canvasPath, points);
  const WARM: Rgb = [204, 102, 51];
  const INVERTED: Rgb = [51, 153, 204];
  expect(png[6]).toEqual(INVERTED);
  expect(png[9]).toEqual(WARM);
  expect(png[10]).toEqual(INVERTED);
  expect(png[11]).toEqual(WARM);
  expect(png[12]).toEqual([120, 120, 120]);
  expect(png[14]).toEqual([37, 92, 37]);
  expect(png[16]).toEqual([190, 130, 190]);
  // Held at white before contrast reads it: 217 otherwise.
  expect(png[17]).toEqual([191, 140, 102]);
  // Held at white before lightness reads it: 144 otherwise.
  expect(png[18]).toEqual([128, 42, 0]);
  expect(png[19]).toEqual([102, 102, 204]);
  expect(png[20].slice(0, 2)).toEqual([150, 75]);
  // Measured from the middle of the canvas, not of its group.
  expect(png[21]).toEqual([56, 28, 14]);
  // An oval's would be 154, 77, 39.
  expect(png[23]).toEqual([98, 49, 24]);
  await page.goto("/");
  await noteTabs(page);
  // The editor may draw an adjustment a screen pixel off, a quarter of this
  // small canvas's own, and a vignette changes that fast.
  const slack = names.map((name) => (name.startsWith("vignette") ? 8 : 3));
  const agree = (seen: readonly Rgb[], where: string) => {
    const far = seen.flatMap((color, index) =>
      color.some((channel, at) => Math.abs(channel - png[index][at]) > slack[index])
        ? [`${names[index]}: ${color.join(",")} for ${png[index].join(",")}`]
        : [],
    );
    expect(far, `${where} drew apart from the PNG`).toEqual([]);
  };
  agree(await inEditor(page, canvasPath, points, layers.length), "the editor");
  agree(await fromDisk(page, path.join(root, ...canvasPath.split("/")), points), "the file from disk");
});

// A 2-point cube whose each point is `change` of its own color, red running
// fastest, then green, then blue.
function cube(change: (color: Rgb) => Rgb): string {
  const rows: string[] = [];
  for (const b of [0, 1]) for (const g of [0, 1]) for (const r of [0, 1]) rows.push(change([r, g, b]).join(" "));
  return ["LUT_3D_SIZE 2", ...rows, ""].join("\n");
}

test("draws a LUT file's look alike in the editor and as its PNG, as far as the nearest isolated group", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/looked.canvas.html`;
  await put(root, `${folder}/warm.png`, await solid("#cc6633", CELL, CELL));
  await put(
    root,
    `${folder}/looks/invert.cube`,
    cube(([r, g, b]) => [1 - r, 1 - g, 1 - b]),
  );
  await put(
    root,
    `${folder}/looks/swap.cube`,
    cube(([r, g, b]) => [g, b, r]),
  );
  const look = (lut: string, fields: Partial<CanvasAdjustmentLayer> = {}) =>
    ({ kind: "adjustment", name: lut, filter: "lut", lut, opacity: 1, ...fields }) as CanvasLayer;
  const invert = (fields: Partial<CanvasAdjustmentLayer> = {}) => look("looks/invert.cube", fields);
  const group = (isolation: "isolate" | "pass-through", layers: CanvasLayer[]): CanvasLayer => ({
    kind: "group",
    name: isolation,
    opacity: 1,
    isolation,
    layers,
  });
  const cells: CanvasLayer[][] = [
    [invert()],
    [invert({ opacity: 0.5 })],
    [invert({ blend: "multiply" })],
    [invert(), look("panchromatic")],
    [look("looks/swap.cube"), invert()],
    [invert({ hidden: true })],
    [group("pass-through", [invert()])],
    [group("isolate", [invert()])],
  ];
  const names = [
    "file",
    "half opacity",
    "multiply",
    "over a look",
    "over a file",
    "hidden",
    "passed through",
    "isolated",
  ];
  const layers = cells.map(
    (above, index): CanvasLayer => ({
      ...group("isolate", [...above, { name: "Warm", src: "warm.png", x: index * CELL, y: 0, opacity: 1 }]),
      name: `Cell ${index}`,
    }),
  );
  await put(root, canvasPath, newCanvasHtml({ width: CELL * cells.length, height: CELL, layers }, canvasPath));
  const points = cells.map((_, index) => [(index + 0.5) / cells.length, 0.5] as const);

  const png = await asPng(request, canvasPath, points);
  const WARM: Rgb = [204, 102, 51];
  expect(png).toEqual([
    [51, 153, 204],
    [128, 128, 128],
    [41, 61, 41],
    [135, 135, 135],
    [153, 204, 51],
    WARM,
    [51, 153, 204],
    WARM,
  ]);
  await page.goto("/");
  await noteTabs(page);
  const far = (seen: readonly Rgb[]) =>
    seen.flatMap((color, index) =>
      color.some((channel, at) => Math.abs(channel - png[index][at]) > 3)
        ? [`${names[index]}: ${color.join(",")} for ${png[index].join(",")}`]
        : [],
    );
  await inEditor(page, canvasPath, points, layers.length);
  const box = page.locator(".editor-canvas .canvas-box");
  await expect.poll(async () => far(await sample(await box.screenshot(), points)), { timeout: 10_000 }).toEqual([]);
  // A browser opening the file draws no LUT file's look.
  expect((await fromDisk(page, path.join(root, ...canvasPath.split("/")), points))[0]).toEqual(WARM);
});

test("embeds a layer's LUT file, which draws the same without the file it came from", async ({ page, request }) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/kept.canvas.html`;
  const lut = cube(([r, g, b]) => [1 - r, 1 - g, 1 - b]);
  await put(root, `${folder}/warm.png`, await solid("#cc6633", CELL, CELL));
  await put(root, `${folder}/looks/invert.cube`, lut);
  const layers: CanvasLayer[] = [
    { kind: "adjustment", name: "Look", filter: "lut", lut: "looks/invert.cube", opacity: 1 },
    { name: "Warm", src: "warm.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: CELL, height: CELL, layers }, canvasPath));
  const middle = [[0.5, 0.5]] as const;
  const inverted: Rgb = [51, 153, 204];
  const own = path.join(root, folder, "kept.canvas");
  const kept = () => readFile(path.join(own, "invert.cube"), "utf8").catch(() => undefined);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath, middle, layers.length);
  const box = page.locator(".editor-canvas .canvas-box");
  const looks = async () => {
    const [seen] = await sample(await box.screenshot(), middle);
    return seen.every((channel, at) => Math.abs(channel - inverted[at]) <= 3);
  };
  await expect.poll(looks, { timeout: 10_000 }).toBe(true);
  const rows = await canvasPanels(page);
  const row = rows.first();
  const badge = row.locator(".canvas-layer-link");
  await expect(badge).toBeVisible();

  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Embed", exact: true }).click();
  await expect(badge).toHaveCount(0);
  await expect(rows.last().locator(".canvas-layer-link")).toBeVisible();
  expect(await kept()).toBe(lut);

  await row.click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(badge).toBeVisible();
  await expect.poll(kept).toBeUndefined();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(badge).toHaveCount(0);
  await expect.poll(kept).toBe(lut);

  await rm(path.join(root, folder, "looks"), { recursive: true });
  expect(await asPng(request, canvasPath, middle)).toEqual([inverted]);
  await page.reload();
  await expect(badge).toHaveCount(0);
  await expect.poll(looks, { timeout: 10_000 }).toBe(true);
});

test("draws stacked Films and a LUT file as their PNG, whichever copy a picture lands in last, and as the lowest changes", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const width = 256;
  const height = 192;
  const light = await solid("#ffffff", width / 2, height);
  const dark = await solid("#505050", width, height);
  const lit = (side: number) =>
    sharp(dark)
      .composite([{ input: light, left: side, top: 0 }])
      .png()
      .toBuffer();
  const pictures = { right: await lit(width / 2), left: await lit(0) };
  await put(root, `${folder}/half.png`, await solid("#ffffff", 8, 8));
  await put(
    root,
    `${folder}/swap.cube`,
    cube(([r, g, b]) => [b, r, g]),
  );
  const film = {
    kind: "adjustment",
    filter: "film",
    film: { ...DEFAULT_FILM, grainOff: true },
    opacity: 1,
  } as const;
  // The mask leaves the second Film its lower half.
  const mask = { src: "half.png", x: 0, y: height / 2, width, height: height / 2 };
  for (const [name, picture] of Object.entries(pictures)) {
    await put(root, `${folder}/${name}.png`, picture);
    const layers: CanvasLayer[] = [
      { ...film, name: "Top" },
      { kind: "adjustment", name: "Swap", filter: "lut", lut: "swap.cube", opacity: 1 },
      { ...film, name: "Masked", mask },
      { ...film, name: "Low" },
      { name: "Scene", src: `${name}.png`, x: 0, y: 0, opacity: 1 },
    ];
    const canvasPath = `${folder}/${name}.canvas.html`;
    await put(root, canvasPath, newCanvasHtml({ width, height, layers }, canvasPath));
  }
  // Ten pixels each side of the light's edge, above the mask and in it.
  const points = [48, 144].flatMap((y) => [118, 138].map((x) => [(x + 0.5) / width, (y + 0.5) / height] as const));
  const pngs = {
    right: await asPng(request, `${folder}/right.canvas.html`, points),
    left: await asPng(request, `${folder}/left.canvas.html`, points),
  };
  await keepLive(page);
  await page.goto("/");
  await noteTabs(page);
  const box = page.locator(".editor-canvas .canvas-box");
  const seen = async () => sample(await box.screenshot(), points);
  const far = (colors: readonly Rgb[], png: readonly Rgb[]) =>
    colors.filter((color, index) => color.some((channel, at) => Math.abs(channel - png[index][at]) > 4));
  for (const side of ["left", "right", "left", "right"] as const) {
    await openCanvas(page, `${folder}/${side}.canvas.html`);
    await expect
      .poll(async () => far(await seen(), pngs[side]), { message: `${side}, opened`, timeout: 10_000 })
      .toEqual([]);
  }

  // Each copy's picture swapped in place, all at once or a frame or two
  // apart, as one that is slow to load lands.
  const land = (picture: Buffer, last: "all" | "highest" | "lowest") =>
    page.evaluate(
      async ([url, last]) => {
        const copied = [...document.querySelectorAll<HTMLImageElement>(".canvas-box canvas img")];
        const stack = (img: HTMLImageElement) =>
          Number(getComputedStyle(img.closest(".canvas-box > li") as Element).zIndex);
        copied.sort((a, b) => (last === "lowest" ? stack(b) - stack(a) : stack(a) - stack(b)));
        const landed = async (images: HTMLImageElement[]) => {
          for (const img of images) img.src = url;
          await Promise.all(images.map((img) => img.decode()));
          for (let k = 0; k < 2; k++) await new Promise(requestAnimationFrame);
        };
        if (last === "all") await landed(copied);
        else for (const img of copied) await landed([img]);
        return copied.length;
      },
      [`data:image/png;base64,${picture.toString("base64")}`, last],
    );
  for (const last of ["all", "lowest", "highest"] as const) {
    for (const side of ["left", "right"] as const) {
      expect(await land(pictures[side], last)).toBeGreaterThan(1);
      await expect
        .poll(async () => far(await seen(), pngs[side]), { message: `${side}, the ${last} one last` })
        .toEqual([]);
    }
  }

  // Held at none, the lowest Film's halation shows through all above it.
  const rows = await canvasPanels(page);
  await rows.locator(".canvas-layer-name", { hasText: "Low" }).click();
  const slider = page.locator("#inspector-controls .canvas-film").getByRole("slider", { name: "Halation amount" });
  const track = await slider.boundingBox();
  if (!track) throw new Error("No halation slider");
  const text = fileText(root, `${folder}/right.canvas.html`);
  const before = await text();
  await page.mouse.move(track.x + track.width / 2, track.y + track.height / 2);
  await page.mouse.down();
  await page.mouse.move(track.x + 1, track.y + track.height / 2, { steps: 4 });
  await expect(slider).toHaveValue("0");
  const held = await seen();
  expect(await text()).toBe(before);
  await page.mouse.up();
  await expect.poll(text).toContain("halation(0 ");
  const changed = await asPng(request, `${folder}/right.canvas.html`, points);
  expect(far(changed, pngs.right)).not.toEqual([]);
  expect(far(held, changed)).toEqual([]);
  await expect.poll(async () => far(await seen(), changed)).toEqual([]);
});

test("draws images with their own Film whole under a LUT file and under a Film, away from the canvas's corner", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const width = 256;
  const height = 192;
  const side = { width: 90, height: 70 };
  await put(root, `${folder}/warm.png`, await solid("#cc6633", side.width, side.height));
  await put(root, `${folder}/dark.png`, await solid("#303030", width, height));
  await put(
    root,
    `${folder}/swap.cube`,
    cube(([r, g, b]) => [b, r, g]),
  );
  const film = { filter: "film", film: { ...DEFAULT_FILM, grainOff: true } } as const;
  const own = { src: "warm.png", ...side, opacity: 1, adjustments: [film] };
  const places = [
    { x: 20, y: 15 },
    { x: 150, y: 100 },
  ];
  const mask = { src: "warm.png", ...places[1], ...side };
  const above = { lut: { filter: "lut", lut: "swap.cube" }, film } as const;
  // Near each image's first corner, and near its last.
  const points = places.flatMap(({ x, y }) =>
    [0.15, 0.85].map((at) => [(x + side.width * at) / width, (y + side.height * at) / height] as const),
  );
  const far = (colors: readonly Rgb[], png: readonly Rgb[]) =>
    colors.filter((color, index) => color.some((channel, at) => Math.abs(channel - png[index][at]) > 4));
  await keepLive(page);
  await page.goto("/");
  await noteTabs(page);
  for (const [name, look] of Object.entries(above)) {
    const layers: CanvasLayer[] = [
      { kind: "adjustment", name: "Above", opacity: 1, ...look },
      { name: "Masked", ...own, ...places[1], mask },
      { name: "Plain", ...own, ...places[0] },
      { name: "Dark", src: "dark.png", x: 0, y: 0, opacity: 1 },
    ];
    const canvasPath = `${folder}/${name}.canvas.html`;
    await put(root, canvasPath, newCanvasHtml({ width, height, layers }, canvasPath));
    const png = await asPng(request, canvasPath, points);
    await openCanvas(page, canvasPath);
    const box = page.locator(".editor-canvas .canvas-box");
    await expect
      .poll(async () => far(await sample(await box.screenshot(), points), png), {
        message: `under a ${name}`,
        timeout: 10_000,
      })
      .toEqual([]);
  }
});

test("shows each emulsion pointed at in turn, on a Film under another and on the one above", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const width = 256;
  const height = 192;
  const light = await solid("#ffffff", width / 2, height);
  const scene = sharp(await solid("#505050", width, height)).composite([{ input: light, left: width / 2, top: 0 }]);
  await put(root, `${folder}/scene.png`, await scene.png().toBuffer());
  const film = { ...DEFAULT_FILM, grainOff: true };
  const make = async (name: string, looks: { Top?: LayerFilm; Low?: LayerFilm } = {}) => {
    const layers: CanvasLayer[] = [
      { kind: "adjustment", name: "Top", filter: "film", film: looks.Top ?? film, opacity: 1 },
      { kind: "adjustment", name: "Low", filter: "film", film: looks.Low ?? film, opacity: 1 },
      { name: "Scene", src: "scene.png", x: 0, y: 0, opacity: 1 },
    ];
    const canvasPath = `${folder}/${name}.canvas.html`;
    await put(root, canvasPath, newCanvasHtml({ width, height, layers }, canvasPath));
    return canvasPath;
  };
  // In the dark, beside the light's edge.
  const points = [100, 118].map((x) => [(x + 0.5) / width, 0.5] as const);
  const far = (colors: readonly Rgb[], png: readonly Rgb[]) =>
    colors.filter((color, index) => color.some((channel, at) => Math.abs(channel - png[index][at]) > 4));
  const canvasPath = await make("saved");
  const saved = await asPng(request, canvasPath, points);
  await keepLive(page);
  await page.goto("/");
  await noteTabs(page);
  await openCanvas(page, canvasPath);
  const seen = async () => sample(await page.locator(".editor-canvas .canvas-box").screenshot(), points);
  await expect.poll(async () => far(await seen(), saved), { timeout: 10_000 }).toEqual([]);

  const rows = await canvasPanels(page);
  for (const layer of ["Low", "Top"] as const) {
    await rows.locator(".canvas-layer-name", { hasText: layer }).click();
    await page.locator("#inspector-controls .canvas-film-emulsion button").first().click();
    for (const emulsion of ["fine", "fast", "silver"] as const) {
      const { name, params } = FILM_EMULSIONS[emulsion];
      const look = await make(`${layer}-${emulsion}`, { [layer]: { ...film, emulsion, ...params } });
      const png = await asPng(request, look, points);
      expect(far(png, saved)).not.toEqual([]);
      await page.locator(".context-menu button", { hasText: name }).hover();
      await expect.poll(async () => far(await seen(), png), { message: `${layer} as ${name}` }).toEqual([]);
    }
    await page.keyboard.press("Escape");
    await expect.poll(async () => far(await seen(), saved), { message: `${layer} as saved` }).toEqual([]);
  }
});

test("keeps a LUT file's look on the layers beneath it as one is dragged", async ({ page, request }) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/dragged.canvas.html`;
  await put(root, `${folder}/warm.png`, await solid("#cc6633", CELL, CELL));
  await put(
    root,
    `${folder}/invert.cube`,
    cube(([r, g, b]) => [1 - r, 1 - g, 1 - b]),
  );
  const layers: CanvasLayer[] = [
    { kind: "adjustment", name: "Invert", filter: "lut", lut: "invert.cube", opacity: 1 },
    { name: "Warm", src: "warm.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: CELL * 2, height: CELL, layers }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  const points = [[0.25, 0.5] as const, [0.75, 0.5] as const];
  const INVERTED: Rgb = [51, 153, 204];
  await inEditor(page, canvasPath, points);
  const box = page.locator(".editor-canvas .canvas-box");
  await expect
    .poll(async () => (await sample(await box.screenshot(), points))[0], { timeout: 10_000 })
    .toEqual(INVERTED);

  const at = await box.boundingBox();
  if (!at) throw new Error("no canvas box");
  const zoom = at.width / (CELL * 2);
  await page.mouse.move(at.x + (CELL / 2) * zoom, at.y + (CELL / 2) * zoom);
  await page.mouse.down();
  await page.mouse.move(at.x + CELL * 1.5 * zoom, at.y + (CELL / 2) * zoom, { steps: 8 });
  await expect
    .poll(async () => (await sample(await box.screenshot(), points))[1], { timeout: 5_000 })
    .toEqual(INVERTED);
  await page.mouse.up();
  await expect.poll(fileText(root, canvasPath), { timeout: 10_000 }).toMatch(/data-name="Warm"[^>]*data-x="6"/);
  await expect
    .poll(async () => (await sample(await box.screenshot(), points))[1], { timeout: 5_000 })
    .toEqual(INVERTED);
});

test("drags a filled adjustment label relatively and sets the value directly just below it", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  await canvasPanels(page);
  await page.locator(".canvas-view .canvas-layers-add").click();
  await page.locator(".context-menu .has-submenu", { hasText: "Adjustment" }).hover();
  await page.getByRole("menuitem", { name: "Hue/Saturation", exact: true }).click();
  const panel = page.locator("#inspector-controls .canvas-sliders");
  const slider = panel.getByRole("slider", { name: "Hue" });
  const label = panel.locator(".field-mark", { hasText: "Hue" });
  await expect(slider).toHaveValue("0");
  const mark = await label.boundingBox();
  const track = await slider.boundingBox();
  if (!mark || !track) throw new Error("Missing Hue field");
  const x = mark.x + mark.width / 2;
  const y = mark.y + mark.height / 2;
  await page.mouse.move(x, y);
  await expect(label).toHaveCSS("cursor", "ew-resize");
  await page.mouse.down();
  await expect(slider).toHaveValue("0");
  await page.mouse.move(x + 12, y, { steps: 3 });
  await expect(label).toHaveCSS("cursor", "none");
  await expect(slider).toHaveCSS("cursor", "none");
  await page.mouse.up();
  await expect(label).toHaveCSS("cursor", "ew-resize");
  await expect(slider).toHaveValue("6");
  await expect.poll(fileText(root, canvasPath)).toContain('data-settings="6 0 0"');
  await page.mouse.move(x, track.y + track.height - 2);
  await page.mouse.down();
  await expect(slider).toHaveCSS("cursor", "ew-resize");
  await page.mouse.up();
  expect(Number(await slider.inputValue())).toBeLessThan(-90);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(slider).toHaveValue("6");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(slider).toHaveValue("0");
});

test("previews Levels while preserving the input histogram and undoes the drag in one step", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const rows = await canvasPanels(page);
  const text = fileText(root, canvasPath);
  const box = page.locator(".editor-canvas .canvas-box");
  await page.locator(".canvas-view .canvas-layers-add").click();
  await page.locator(".context-menu .has-submenu", { hasText: "Adjustment" }).hover();
  await page.getByRole("menuitem", { name: "Levels", exact: true }).click();
  await expect(rows.locator(".canvas-layer-name")).toHaveText(["Levels", "Dot", "Side"]);
  const neutral = 'data-settings="rgb(0 1 255 0 255)"';
  await expect.poll(text).toContain(neutral);
  const editor = page.locator("#inspector-controls .canvas-levels");
  await editor.getByRole("button", { name: "R", exact: true }).click();
  const histogram = editor.locator(".canvas-levels-group > svg path");
  await expect(histogram).toHaveAttribute("d", /^M/);
  const before = await histogram.getAttribute("d");
  const handle = editor.getByRole("slider", { name: "Gamma", exact: true });
  await handle.hover();
  const track = await editor.locator(".canvas-levels-track").first().boundingBox();
  if (!track) throw new Error("no input levels");
  await page.mouse.down();
  await page.mouse.move(track.x + track.width * 0.75, track.y + 16, { steps: 5 });
  expect((await sample(await box.screenshot()))[1][0]).toBeLessThan(64);
  expect(await text()).toContain(neutral);
  await page.mouse.up();
  await expect.poll(text).toContain('data-settings="r(');
  await expect(histogram).toHaveAttribute("d", before ?? "");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toContain(neutral);
  await expect(handle).toHaveAttribute("aria-valuenow", "1");
  const gamma = editor.getByRole("textbox", { name: "Gamma" });
  await gamma.fill("2");
  await gamma.press("Enter");
  await expect.poll(text).toContain('data-settings="r(0 2 255 0 255)"');
  const adjusted = [RED, [181, 128, 0] as const, RED, BLUE];
  expectNear(await sample(await box.screenshot()), adjusted, "the editor");
  expectNear(await fromDisk(page, path.join(root, canvasPath)), adjusted, "the file from disk");
  expectNear(await asPng(request, canvasPath), adjusted, "the PNG");
  await editor.getByRole("button", { name: "Reset all channels" }).click();
  await expect.poll(text).toContain(neutral);
});

test("lists the space's canvases by last edit on the rail's Canvas app, folded under an open one, opens one from it, and offers a new one", async ({
  page,
  request,
}) => {
  const { canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await page.getByRole("button", { name: "New tab" }).first().click();
  await railApp(page).click();
  const view = page.locator(".canvas-view");
  const headings = view.locator(".section-title:visible");
  const rows = view.locator(".recent-file");
  await expect(headings).toHaveText(["Recent"]);
  await expect(rows.first()).toHaveAttribute("data-path", canvasPath);
  await expect
    .poll(() =>
      rows
        .first()
        .locator("img")
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBeGreaterThan(0);

  // Open, it has its layers first and the list folded last.
  await rows.first().click();
  await expect(headings).toHaveText(["Layers", "History", "Navigator", "Scopes", "Color", "Recent"]);
  await expect(view.locator(".canvas-layer-name")).toHaveText(["Dot", "Side"]);
  await expect(rows.first()).toBeHidden();
  await view.getByRole("button", { name: "Recent", exact: true }).click();
  await expect(view.locator(".recent-file[aria-current]")).toHaveAttribute("data-path", canvasPath);

  await page.getByRole("button", { name: "New tab" }).first().click();
  await expect(headings).toHaveText(["Recent"]);
  await view.getByRole("button", { name: "New Canvas" }).click();
  await expect(page.locator(".dialog-title")).toContainText("New Canvas");
});

test("Canvas History jumps across edits, follows Undo and Redo and branches from the selected step", async ({
  page,
  request,
}) => {
  const { canvasPath, root } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const layers = await canvasPanels(page);
  const view = page.locator(".canvas-view");
  const toggle = view.getByRole("button", { name: "History", exact: true });
  const steps = view.getByRole("group", { name: "Canvas history" }).getByRole("button");
  const current = view.locator('[aria-current="step"]');
  const hidden = view.locator(".canvas-layer-row.concealed .canvas-layer-name");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await layers.first().getByRole("button", { name: "Hide Dot" }).click();
  await toggle.click();
  await expect(steps).toHaveText(["Open", "Hide Layer"]);
  await layers.last().getByRole("button", { name: "Hide Side" }).click();
  await expect(steps).toHaveText(["Open", "Hide Layer", "Hide Layer"]);
  await expect(steps.last()).toHaveAttribute("aria-current", "step");
  await steps.first().click();
  await expect(hidden).toHaveCount(0);
  await expect(current).toHaveText("Open");
  await page.keyboard.press("End");
  await expect(steps.last()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(hidden).toHaveText(["Dot", "Side"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(hidden).toHaveText(["Dot"]);
  await expect(steps.nth(1)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(hidden).toHaveText(["Dot", "Side"]);
  await steps.nth(1).click();
  await layers.first().getByRole("button", { name: "Show Dot" }).click();
  await expect(steps).toHaveText(["Open", "Hide Layer", "Show Layer"]);
  await expect(current).toHaveText("Show Layer");
  await expect.poll(fileText(root, canvasPath)).not.toContain("data-visibility");
});

test("a click in Canvas History finishes typing and reaches the step pressed before the list grew", async ({
  page,
  request,
}) => {
  const { canvasPath, root } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const layers = await canvasPanels(page);
  const view = page.locator(".canvas-view");
  await view.getByRole("button", { name: "History", exact: true }).click();
  await view.locator(".canvas-layers-add").click();
  await page.getByRole("menuitem", { name: "Text", exact: true }).click();
  await expect(page.locator(".canvas-box li.editing")).toBeFocused();
  await page.keyboard.type("Sun");
  const steps = view.getByRole("group", { name: "Canvas history" }).getByRole("button");
  await expect(steps).toHaveText(["Open", "Add Text"]);
  await steps.first().click();
  await expect(steps).toHaveText(["Open", "Add Text", "Edit Text"]);
  await expect(steps.first()).toHaveAttribute("aria-current", "step");
  await expect(layers).toHaveCount(2);
  await steps.last().click();
  await expect(layers.first().locator(".canvas-layer-name")).toHaveText("Sun");
  await expect.poll(fileText(root, canvasPath)).toContain(">Sun</li>");
});

test("slides Layers and content-sized sections open and shut with their contents visible to the edge", async ({
  page,
  request,
}) => {
  const { canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await page.getByRole("button", { name: "New tab" }).first().click();
  await inEditor(page, canvasPath);
  const view = page.locator(".canvas-view");
  for (const name of ["Layers", "Scopes"]) {
    const toggle = view.getByRole("button", { name, exact: true });
    const open = (await toggle.getAttribute("aria-expanded")) === "true";
    for (const opening of [!open, open]) {
      const slide = await toggle.evaluate((button: HTMLButtonElement) => {
        const section = button.closest("section");
        const clip = section?.querySelector(".section-clip");
        const body = clip?.firstElementChild;
        if (!section || !clip || !body) throw new Error("missing section body");
        const before = section.getBoundingClientRect().height;
        button.click();
        // Seek all parts together within one frame, independent of machine speed.
        const moves = section.getAnimations({ subtree: true }).filter((move) => move instanceof CSSTransition);
        for (const move of moves) move.currentTime = Number(move.effect?.getTiming().duration) / 4;
        const { height, bottom } = section.getBoundingClientRect();
        const gap = bottom - clip.getBoundingClientRect().bottom;
        const visible = body.checkVisibility({ visibilityProperty: true });
        for (const move of moves) move.finish();
        return { before, height, gap, visible, after: section.getBoundingClientRect().height };
      });
      expect(slide.after > slide.before).toBe(opening);
      expect(slide.height).toBeGreaterThan(Math.min(slide.before, slide.after) + 1);
      expect(slide.height).toBeLessThan(Math.max(slide.before, slide.after) - 1);
      expect(Math.abs(slide.gap)).toBeLessThan(1);
      expect(slide.visible).toBe(true);
    }
  }
});

test("moves the rail to Canvas for a canvas made in the file tree, and leaves a closed sidebar closed", async ({
  page,
  request,
}) => {
  const { folder } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  const active = page.locator("#rail .active");
  const create = async (name: string) => {
    await page.locator(".size-dialog-name").fill(name);
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.locator(".editor-tab.active")).toContainText(name);
    await expect(page.locator(".editor-canvas .canvas-stage")).toBeFocused();
  };

  await (await treeRow(page, folder)).click({ button: "right" });
  await page.locator(".context-menu .has-submenu", { hasText: "New" }).hover();
  await page.locator(".context-menu [role^=menuitem]", { hasText: /^Canvas$/ }).click();
  await create("From the tree");
  await expect(active).toHaveAccessibleName("Canvas");
  await expect(page.locator(".canvas-view")).toBeVisible();
  await expect(page.locator("#tree")).toBeHidden();

  // Made with a canvas already on screen and the tree picked over it.
  await railSpace(page).click();
  await page.locator("#tree").getByText(folder, { exact: true }).click({ button: "right" });
  await page.locator(".context-menu .has-submenu", { hasText: "New" }).hover();
  await page.locator(".context-menu [role^=menuitem]", { hasText: /^Canvas$/ }).click();
  await create("Another");
  await expect(active).toHaveAccessibleName("Canvas");

  await page.locator("#header-sidebar-toggle").click();
  await page.getByRole("button", { name: "New tab" }).first().click();
  const top = `Rail ${Date.now()}`;
  try {
    await page.locator(".editor-empty").getByRole("button", { name: "New Canvas" }).click();
    await create(top);
    await expect(active).toHaveAccessibleName("Canvas");
    await expect(page.locator("#sidebar")).toBeHidden();
  } finally {
    await request.post("/api/space/delete", { data: { path: `${top}.canvas.html` } });
  }
});

test("moves the rail to Canvas while a canvas is on screen in either group, leaves a view picked over it, and gives the rail back", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  await put(root, `${folder}/plan.md`, "The plan.\n");
  const [second, third] = ["second", "third"].map((name) => canvasPath.replace("poster", name));
  for (const blank of [second, third]) await put(root, blank, newCanvasHtml({ ...SIZE, layers: [] }, blank));
  await page.goto("/");
  await noteTabs(page);
  const active = page.locator("#rail .active");
  const tab = (name: string) => page.locator(".editor-tab", { hasText: name });
  const canvases = page.locator(".editor-canvas:visible");

  await openFolder(page, folder);
  await openFolder(page, `${folder}/projects`);
  await (await treeRow(page, `${folder}/plan.md`)).click({ button: "middle" });
  await expect(tab("plan")).toHaveClass(/\bactive\b/);
  await expect(active).toHaveAccessibleName("Space");
  await (await treeRow(page, canvasPath)).click({ button: "middle" });
  await expect(active).toHaveAccessibleName("Canvas");
  await tab("plan").click();
  await expect(active).toHaveAccessibleName("Space");
  await expect(page.locator("#tree")).toBeVisible();
  await tab("poster").click();
  await expect(active).toHaveAccessibleName("Canvas");

  // The tree picked over it lists on, from one canvas to the next.
  await railSpace(page).click();
  await (await treeRow(page, second)).click({ button: "middle" });
  await expect(tab("second")).toHaveClass(/\bactive\b/);
  await expect(canvases).toHaveCount(1);
  await expect(active).toHaveAccessibleName("Space");

  // Beside a note, the rail stays while the note has the focus.
  await tab("plan").click();
  await (await treeRow(page, third)).click({ modifiers: ["ControlOrMeta", "Alt"] });
  await expect(page.locator(".editor-group")).toHaveCount(2);
  await expect(canvases).toHaveCount(1);
  await expect(active).toHaveAccessibleName("Canvas");
  await tab("plan").click();
  await expect(page.locator(".editor-group").first()).toContainText("The plan.");
  await expect(active).toHaveAccessibleName("Canvas");
  await page.locator("#header-tabs > .editor-group-tabs").nth(1).locator(".editor-tab-close").click();
  await expect(page.locator(".editor-group")).toHaveCount(1);
  await expect(active).toHaveAccessibleName("Space");
});

// Picks the tree's row at `path` up and holds it over the rail's Canvas icon.
async function carryToCanvasIcon(page: Page, path: string): Promise<void> {
  await (await treeRow(page, path)).hover();
  await page.mouse.down();
  await railApp(page).hover();
  await railApp(page).hover();
}

test("drops images from the tree on the Canvas icon, or rests there for Layers and drops them at a place in it, and gives the tree back from a drag that goes nowhere", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  for (const [name, color] of Object.entries({ red: "#ff0000", blue: "#0000ff" })) {
    await put(root, `${folder}/art/${name}.png`, await solid(color, 10, 10));
  }
  await page.goto("/");
  await noteTabs(page);
  await openFolder(page, folder);
  await openFolder(page, `${folder}/art`);
  await openFolder(page, `${folder}/projects`);
  await (await treeRow(page, canvasPath)).click();
  const layers = page.locator(".canvas-view .canvas-layer-name");
  await expect(layers).toHaveText(["Dot", "Side"]);
  const active = page.locator("#rail .active");
  const icon = railApp(page);

  // Let go at once, it lands above the selected layer and the tree stays.
  await carryToCanvasIcon(page, `${folder}/art/red.png`);
  await expect(icon).toHaveClass(/\bdrag-over\b/);
  await page.mouse.up();
  await expect.poll(fileText(root, canvasPath)).toContain('data-name="red"');
  await expect(active).toHaveAccessibleName("Space");
  await railApp(page).click();
  await expect(layers).toHaveText(["red", "Dot", "Side"]);

  // Two rows rest on the icon, then land under Dot, in the tree's order.
  await (await treeRow(page, `${folder}/art/blue.png`)).click({ modifiers: ["ControlOrMeta"] });
  await (await treeRow(page, `${folder}/art/red.png`)).click({ modifiers: ["ControlOrMeta"] });
  await carryToCanvasIcon(page, `${folder}/art/red.png`);
  await expect(active).toHaveAccessibleName("Canvas");
  const dot = page.locator(".canvas-view .canvas-layer-row", { hasText: "Dot" });
  await dot.hover();
  await dot.hover({ position: { x: 60, y: 36 } });
  await expect(page.locator(".canvas-layer-drop")).toBeVisible();
  await page.mouse.up();
  await expect(layers).toHaveText(["red", "Dot", "blue", "red", "Side"]);
  await expect(page.locator(".canvas-layer-drop")).toBeHidden();
  await expect(active).toHaveAccessibleName("Canvas");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(layers).toHaveText(["red", "Dot", "Side"]);

  // Escape, and a drop on something that takes none, bring the tree back.
  await carryToCanvasIcon(page, `${folder}/art/dot.png`);
  await expect(active).toHaveAccessibleName("Canvas");
  await page.keyboard.press("Escape");
  await expect(active).toHaveAccessibleName("Space");
  await page.mouse.up();
  await carryToCanvasIcon(page, `${folder}/art/dot.png`);
  await expect(active).toHaveAccessibleName("Canvas");
  await page.locator(".canvas-view .navigator").hover();
  await page.mouse.up();
  await expect(active).toHaveAccessibleName("Space");
  await expect(page.locator("#tree")).toBeVisible();

  // From the icon on to the canvas itself, the two rows still picked.
  await carryToCanvasIcon(page, `${folder}/art/blue.png`);
  await expect(active).toHaveAccessibleName("Canvas");
  await page.locator(".editor-canvas .canvas-stage").hover();
  await page.mouse.up();
  await expect(layers).toHaveText(["blue", "red", "red", "Dot", "Side"]);
  await expect(active).toHaveAccessibleName("Canvas");

  // A note lights nothing.
  await carryToCanvasIcon(page, `${folder}/projects/AGENTS.md`);
  await expect(icon).not.toHaveClass(/\bdrag-over\b/);
  await page.mouse.up();
  await expect(layers).toHaveCount(5);
});

test("makes a canvas for an image dropped on New Canvas with none open, and puts one dropped on a recent canvas on top of it", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  await put(root, `${folder}/art/red.png`, await solid("#ff0000", 60, 30));
  await page.goto("/");
  await noteTabs(page);
  await openFolder(page, folder);
  await openFolder(page, `${folder}/art`);
  await page.getByRole("button", { name: "New tab" }).first().click();
  const view = page.locator(".canvas-view");
  const layers = view.locator(".canvas-layer-name");
  const active = page.locator("#rail .active");
  const name = page.locator(".size-dialog-name");

  await carryToCanvasIcon(page, `${folder}/art/red.png`);
  await expect(active).toHaveAccessibleName("Canvas");
  const make = view.getByRole("button", { name: "New Canvas" });
  await make.hover();
  await make.hover();
  await expect(make).toHaveClass(/\bdrag-over\b/);
  await page.mouse.up();
  await expect(name).toHaveValue("red");
  await expect(page.getByLabel("Width", { exact: true })).toHaveValue("60");
  await expect(page.getByLabel("Height", { exact: true })).toHaveValue("30");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.locator(".editor-tab.active")).toContainText("red");
  await expect(layers).toHaveText(["red"]);
  await expect
    .poll(fileText(root, `${folder}/art/red.canvas.html`))
    .toMatch(/data-name="red" data-src="red\.png" data-src-digest="[0-9a-f]{64}" data-width="60" data-height="30"/);

  // Dropped on the icon itself, it asks too, over the tree. Escape shuts the
  // folder picker alone, and a canvas made in another folder finds the image.
  await page.getByRole("button", { name: "New tab" }).first().click();
  await carryToCanvasIcon(page, `${folder}/art/red.png`);
  await page.mouse.up();
  const picker = page.locator(".tree-picker");
  const place = page.getByRole("button", { name: /^Folder/ });
  await expect(place).toContainText("art");
  await place.click();
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(name).toBeVisible();
  await place.click();
  await picker.locator(`.node-label[data-path="${folder}"]`).click();
  await expect(place).not.toContainText("art");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(layers).toHaveText(["red"]);
  await expect.poll(fileText(root, `${folder}/red.canvas.html`)).toContain('data-name="red" data-src="art/red.png"');

  await page.getByRole("button", { name: "New tab" }).first().click();
  await carryToCanvasIcon(page, `${folder}/art/red.png`);
  await page.mouse.up();
  await expect(name).toHaveValue("red");
  await page.keyboard.press("Escape");
  await expect(name).toBeHidden();

  await carryToCanvasIcon(page, `${folder}/art/red.png`);
  await expect(active).toHaveAccessibleName("Canvas");
  const recent = view.locator(`.recent-file[data-path="${canvasPath}"]`);
  await recent.hover();
  await recent.hover();
  await expect(recent).toHaveClass(/\bdrag-over\b/);
  await page.mouse.up();
  await expect(page.locator(".editor-tab.active")).toContainText("poster");
  await expect(layers).toHaveText(["red", "Dot", "Side"]);
  await expect(active).toHaveAccessibleName("Canvas");
});

test("goes from the tree to a canvas's layers with nothing between, and starts on them after a reload", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  await put(root, `${folder}/plan.md`, "The plan.\n");
  await page.goto("/");
  await noteTabs(page);
  // What the sidebar shows, noted at each frame it changes.
  const watch = () => {
    const seen: string[] = [];
    (window as unknown as { seen: string[] }).seen = seen;
    const shows = (selector: string) => document.querySelector(selector)?.checkVisibility() === true;
    const look = () => {
      const now = shows("#tree-nodes .node-label")
        ? "tree"
        : shows(".canvas-view .canvas-layer-row")
          ? "layers"
          : shows(".canvas-view .recent-files, .canvas-view .sidebar-panel-empty")
            ? "recent"
            : "blank";
      if (seen.at(-1) !== now) seen.push(now);
      requestAnimationFrame(look);
    };
    look();
  };
  const seen = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen.splice(0));
  // Each file the canvas needs comes late, as from a slow disk.
  await page.route("**/api/file?**", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.continue();
  });
  const layers = page.locator(".canvas-view .canvas-layer-row").first();
  const tab = (name: string) => page.locator(".editor-tab", { hasText: name });

  await openFolder(page, folder);
  await openFolder(page, `${folder}/projects`);
  await (await treeRow(page, `${folder}/plan.md`)).click();
  await expect(tab("plan")).toHaveClass(/\bactive\b/);
  // Read once, the recent canvases are there to show.
  await railApp(page).click();
  await expect(page.locator(".canvas-view .recent-file").first()).toBeVisible();
  await railSpace(page).click();
  await page.evaluate(watch);
  await (await treeRow(page, canvasPath)).click({ button: "middle" });
  await expect(layers).toBeVisible();
  expect(await seen()).toEqual(["tree", "layers"]);

  await tab("plan").click();
  await expect(page.locator("#tree")).toBeVisible();
  await tab("poster").click();
  await expect(layers).toBeVisible();
  expect(await seen()).toEqual(["layers", "tree", "layers"]);

  await page.addInitScript(`addEventListener("DOMContentLoaded", ${watch});`);
  await page.reload();
  await expect(layers).toBeVisible();
  expect(await seen()).toEqual(["blank", "layers"]);
});

test("adds the Canvas app to the rail only while a canvas shows once its switch is off, reads the color pointed at in it, and takes both away with the canvas", async ({
  page,
  request,
}) => {
  const { canvasPath } = await made(request);
  await page.goto("/");
  await page.locator("#rail-settings").click();
  await page.locator("#settings-nav").getByRole("button", { name: "Appearance" }).click();
  await page.getByRole("switch", { name: "Canvas on the rail" }).click();
  await page.keyboard.press("Escape");
  await noteTabs(page);
  const icon = railApp(page);
  // An earlier test's tab may still be showing a canvas.
  await page.getByRole("button", { name: "New tab" }).first().click();
  await expect(icon).toHaveCount(0);
  await inEditor(page, canvasPath);
  await expect(icon).toHaveClass(/\bactive\b/);
  const view = page.locator(".canvas-view");
  await expect(view.locator(".canvas-layer-name")).toHaveText(["Dot", "Side"]);
  await view.getByRole("button", { name: "Scopes" }).click();
  await expect(view.locator(".canvas-scope:visible")).toHaveCount(1);
  await view.getByRole("button", { name: "Color" }).click();
  const box = page.locator(".editor-canvas .canvas-box");
  const size = await box.boundingBox();
  if (!size) throw new Error("no canvas");
  const point = (fx: number, fy: number) =>
    box.hover({ position: { x: size.width * fx, y: size.height * fy }, force: true });
  await point(0.5, 0.85);
  await expect(view.locator(".canvas-color-hex")).toHaveText(/^#[0-9A-F]{6}$/);
  const read = async (): Promise<Rgb> => {
    const hex = await view.locator(".canvas-color-hex").innerText();
    const at = (from: number) => Number.parseInt(hex.slice(from, from + 2), 16);
    return [at(1), at(3), at(5)];
  };
  expectNear([await read()], [BLUE], "the Canvas view");
  await point(0.5, 0.325);
  await expect.poll(async () => (await read())[1]).toBeGreaterThan(100);
  expectNear([await read()], [HALF_GREEN_ON_RED], "the Canvas view");

  await page.getByRole("button", { name: "New tab" }).first().click();
  await expect(icon).toHaveCount(0);
  await expect(view).toBeHidden();
  await expect(page.locator("#tree")).toBeVisible();
});

test("heads the settings with the layer picked and brings its row up, and works on the canvas from its list with a note focused beside it", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  await put(root, `${folder}/plan.md`, "The plan.\n");
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  if (!(await page.locator("#right-sidebar").isVisible())) await page.locator("#header-right-sidebar-toggle").click();
  const controls = page.getByRole("tabpanel", { name: "Controls" });
  const heading = controls.locator(".canvas-settings-name, .canvas-settings-type");
  await expect(heading).toHaveText(["Dot", "Image"]);
  await railSpace(page).click();
  await expect(page.locator("#tree")).toBeVisible();

  const show = controls.getByRole("button", { name: "Show in Layers" });
  await show.click();
  const list = page.locator(".canvas-view .canvas-layer-list");
  await expect(list).toBeFocused();
  await expect(show).toBeHidden();
  await page.keyboard.press("ArrowDown");
  await expect(heading).toHaveText(["Side", "Image"]);

  // The note takes the right sidebar, and a press in the list gives it back.
  await (await treeRow(page, `${folder}/plan.md`)).click({ modifiers: ["ControlOrMeta", "Alt"] });
  await expect(page.locator(".editor-group")).toHaveCount(2);
  await expect(controls).toBeHidden();
  await railApp(page).click();
  await list.locator(".canvas-layer-name", { hasText: "Dot" }).click();
  await expect(heading).toHaveText(["Dot", "Image"]);
  await list.locator(".canvas-layer-eye").first().click();
  await expect.poll(fileText(root, canvasPath)).toMatch(/data-name="Dot"[^>]*hidden/);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(fileText(root, canvasPath)).not.toMatch(/data-name="Dot"[^>]*hidden/);
  // Closing its last tab closes the group beside, which the next test must not find.
  await page.locator("#header-tabs > .editor-group-tabs").nth(1).locator(".editor-tab-close").click();
  await expect(page.locator(".editor-group")).toHaveCount(1);
});

test("sets a layer's adjustments and effects in sections under its settings, the one read headed at the tab's top", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/looks.canvas.html`;
  await put(root, `${folder}/red.png`, await solid("#c04030", CELL, CELL));
  await put(root, `${folder}/plan.md`, "The plan.\n");
  const shadow = { angle: 90, distance: 4, blur: 6, color: "#000000", opacity: 0.5 };
  const adjustments: LayerAdjustment[] = [
    { filter: "sepia", amount: 40 },
    {
      filter: "curves",
      curves: {
        rgb: [
          [0, 0],
          [255, 255],
        ],
      },
    },
    { filter: "film", film: DEFAULT_FILM },
  ];
  const layers: CanvasLayer[] = [
    { name: "Photo", src: "red.png", x: 0, y: 0, opacity: 1, adjustments, shadow },
    { name: "Plain", src: "red.png", x: 0, y: 0, opacity: 1, shadow },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: CELL, height: CELL, layers }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const rows = await canvasPanels(page);
  const tab = page.locator("#inspector-controls .canvas-controls");
  const section = (name: string) => tab.getByRole("group", { name, exact: true });
  const head = (name: string) => section(name).locator(".canvas-part-head");
  const fold = (name: string) => head(name).getByRole("button", { name, exact: true });
  const part = (name: string) => page.locator(".canvas-view .canvas-layer-part", { hasText: name }).first();
  // How far a section's heading lies below the layer's, which is at the tab's
  // top, and how far once it is pinned there.
  const PINNED = 8;
  const gap = async (name: string) => {
    const [own, above] = await Promise.all([
      head(name).boundingBox(),
      tab.locator(".canvas-layer-settings-head").boundingBox(),
    ]);
    return own && above ? Math.round(own.y - above.y - above.height) : Number.NaN;
  };
  await rows.locator(".canvas-layer-name", { hasText: "Photo" }).click();
  await expect(tab.locator(".canvas-part-name")).toHaveText(["Sepia", "Curves", "Film", "Shadow"]);
  await expect(tab.locator(".canvas-settings-type")).toHaveText("Image");
  expect(await gap("Film")).toBeGreaterThan(200);

  // Read on and folded, its heading stays where the pointer finds it.
  const scrolled = () => tab.evaluate((element) => Math.round(element.scrollTop));
  const readOn = async () => {
    const from = await scrolled();
    await tab.hover();
    await page.mouse.wheel(0, 120);
    await expect.poll(scrolled).toBe(from + 120);
  };
  await part("Curves").click();
  const tint = await section("Curves")
    .locator(".canvas-layer-settings-body")
    .evaluate((body) => {
      const style = getComputedStyle(body, "::before");
      return {
        animation: style.animation,
        opacity: Number(style.opacity),
        zIndex: Number(style.zIndex),
        pointerEvents: style.pointerEvents,
      };
    });
  expect(tint.opacity).toBeGreaterThan(0);
  expect(tint.opacity).toBeLessThan(1);
  expect(tint.zIndex).toBeGreaterThan(0);
  expect(tint.pointerEvents).toBe("none");
  await expect(head("Curves")).toHaveCSS("animation", tint.animation);
  await expect.poll(() => gap("Curves")).toBe(PINNED);
  await readOn();
  expect(await gap("Curves")).toBe(PINNED);
  await fold("Curves").click();
  await expect(fold("Curves")).toHaveAttribute("aria-expanded", "false");
  expect(await gap("Curves")).toBe(PINNED);
  await part("Film").click();
  await expect.poll(() => gap("Film")).toBe(PINNED);
  await readOn();

  // A note beside the canvas has the sidebar while it is focused.
  const read = await scrolled();
  await railSpace(page).click();
  await (await treeRow(page, `${folder}/plan.md`)).click({ modifiers: ["ControlOrMeta", "Alt"] });
  await expect(page.locator(".editor-group")).toHaveCount(2);
  await expect(tab).toHaveCount(0);
  const groups = page.locator("#header-tabs > .editor-group-tabs");
  await groups.first().locator(".editor-tab", { hasText: "looks" }).click();
  await expect.poll(scrolled).toBe(read);
  await groups.nth(1).locator(".editor-tab-close").click();
  await expect(page.locator(".editor-group")).toHaveCount(1);

  // Another layer is read from the top, what was folded on the last one folded.
  await railApp(page).click();
  await part("Shadow").click();
  await fold("Shadow").click();
  await rows.locator(".canvas-layer-name", { hasText: "Plain" }).click();
  await expect(tab.locator(".canvas-part-name")).toHaveText(["Shadow"]);
  await expect(fold("Shadow")).toHaveAttribute("aria-expanded", "false");
  expect(await scrolled()).toBe(0);

  const remove = page.getByRole("menuitem", { name: "Delete", exact: true });
  await fold("Shadow").press("Shift+F10");
  await expect(remove).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(fold("Shadow")).toBeFocused();
  await fold("Shadow").click({ button: "right" });
  await remove.click();
  await expect(section("Shadow")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(fold("Shadow")).toHaveAttribute("aria-expanded", "false");
});

test("picks the row of the section in use in the list of layers, past what folds it, and the layer's as that moves", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/looks.canvas.html`;
  await put(root, `${folder}/red.png`, await solid("#c04030", 200, 150));
  const adjustments: LayerAdjustment[] = [
    { filter: "sepia", amount: 40 },
    { filter: "lut", lut: "panchromatic" },
  ];
  // Enough of them to scroll the list.
  const layers = Array.from(
    { length: 30 },
    (_, index): CanvasLayer => ({ name: `Photo ${index}`, src: "red.png", x: 0, y: 0, opacity: 1, adjustments }),
  );
  await put(root, canvasPath, newCanvasHtml({ width: 200, height: 150, layers }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath, POINTS, layers.length);
  const rows = await canvasPanels(page);
  const tab = page.locator("#inspector-controls .canvas-controls");
  const section = (name: string) => tab.getByRole("group", { name, exact: true });
  const picked = page.locator('.canvas-view [aria-selected="true"]');
  await rows.first().locator(".canvas-layer-name").click();

  // The list comes to the row. The keyboard and the tab stay where they are.
  await rows.last().scrollIntoViewIfNeeded();
  await expect(picked).not.toBeInViewport();
  const sepia = section("Sepia").locator('input[type="range"]');
  await sepia.click();
  await expect(picked).toHaveText("Sepia");
  await expect(picked).toBeInViewport();
  await expect(sepia).toBeFocused();
  expect(await tab.evaluate((element) => element.scrollTop)).toBe(0);

  const fold = section("LUT").locator(".canvas-section-toggle");
  await fold.focus();
  for (const open of ["false", "true"]) {
    await page.keyboard.press("Enter");
    await expect(fold).toHaveAttribute("aria-expanded", open);
  }
  await page.keyboard.press("Tab");
  await expect(section("LUT").locator(".canvas-layer-eye")).toBeFocused();
  await expect(picked).toHaveText("Sepia");
  await page.keyboard.press("Tab");
  await expect(picked).toHaveText("LUT");

  // The first press on a picker opens it, its row picked by the same press.
  await sepia.click();
  await expect(picked).toHaveText("Sepia");
  await section("LUT").getByRole("button", { name: "Panchromatic" }).click();
  await expect(page.locator(".context-menu")).toBeVisible();
  await expect(picked).toHaveText("LUT");
  await page.keyboard.press("Escape");

  const box = await page.locator(".editor-canvas .canvas-box").boundingBox();
  if (!box) throw new Error("no canvas");
  await page.mouse.move(box.x + 60, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + 90, box.y + 80, { steps: 3 });
  await page.mouse.up();
  await expect(picked).toContainText("Photo 0");
  await page.keyboard.press("Delete");
  await expect(rows).toHaveCount(layers.length - 1);
});

test("samples a layer's own Levels after earlier adjustments, without the background", async ({ page, request }) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const rows = await canvasPanels(page);
  await rows.locator(".canvas-layer-name", { hasText: "Dot" }).click();
  for (const name of ["Invert", "Levels"]) {
    await rows.locator(".canvas-layer-name", { hasText: "Dot" }).click({ button: "right" });
    await page.locator(".context-menu .has-submenu", { hasText: "Add Adjustment" }).hover();
    await page.getByRole("menuitem", { name, exact: true }).click();
  }
  const editor = page.locator("#inspector-controls .canvas-levels");
  await editor.getByRole("button", { name: "R", exact: true }).click();
  // The green dot becomes magenta. Only red 255 reaches this input.
  const bars = editor.locator(".canvas-levels-group > svg path");
  await expect
    .poll(() =>
      bars.evaluate((path: SVGPathElement) => [
        path.isPointInFill(new DOMPoint(0.5, 90)),
        path.isPointInFill(new DOMPoint(255.5, 90)),
      ]),
    )
    .toEqual([false, true]);
  const white = editor.getByRole("textbox", { name: "Output white" });
  await white.fill("0");
  await white.press("Enter");
  await expect.poll(fileText(root, canvasPath)).toContain('data-adjust="invert(100%); levels(r(0 1 255 0 0))"');
  const adjusted = [RED, [128, 0, 128] as const, RED, BLUE];
  expectNear(await sample(await page.locator(".editor-canvas .canvas-box").screenshot()), adjusted, "the editor");
  expectNear(await asPng(request, canvasPath), adjusted, "the PNG");
});

test("samples a group's own Levels after the look of a LUT file inside it", async ({ page, request }) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/grouped.canvas.html`;
  await put(root, `${folder}/red.png`, await solid("#ff0000", CELL, CELL));
  await put(
    root,
    `${folder}/invert.cube`,
    cube(([r, g, b]) => [1 - r, 1 - g, 1 - b]),
  );
  const pair: CanvasLayer = {
    kind: "group",
    name: "Pair",
    opacity: 1,
    isolation: "isolate",
    layers: [
      { kind: "adjustment", name: "Invert", filter: "lut", lut: "invert.cube", opacity: 1 },
      { name: "Red", src: "red.png", x: 0, y: 0, opacity: 1 },
    ],
  };
  await put(root, canvasPath, newCanvasHtml({ width: CELL, height: CELL, layers: [pair] }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath, POINTS, 1);
  const rows = await canvasPanels(page);
  await rows.locator(".canvas-layer-name", { hasText: "Pair" }).click({ button: "right" });
  await page.locator(".context-menu .has-submenu", { hasText: "Add Adjustment" }).hover();
  await page.getByRole("menuitem", { name: "Levels", exact: true }).click();
  const editor = page.locator("#inspector-controls .canvas-levels");
  await editor.getByRole("button", { name: "R", exact: true }).click();
  // Red inverted holds no red at all.
  await expect
    .poll(() =>
      editor
        .locator(".canvas-levels-group > svg path")
        .evaluate((path: SVGPathElement) => [0.5, 255.5].map((x) => path.isPointInFill(new DOMPoint(x, 90)))),
    )
    .toEqual([true, false]);
});

test("previews a Curves preset, undoes one pick and reuses a personal curve on an image after reload", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const rows = await canvasPanels(page);
  const text = fileText(root, canvasPath);
  const box = page.locator(".editor-canvas .canvas-box");
  const blueInRed = async () => (await sample(await box.screenshot()))[0][2];
  await page.locator(".canvas-view .canvas-layers-add").click();
  await page.locator(".context-menu .has-submenu", { hasText: "Adjustment" }).hover();
  await page.getByRole("menuitem", { name: "Curves", exact: true }).click();
  const identity = 'data-settings="rgb(0 0, 255 255)"';
  await expect.poll(text).toContain(identity);
  const picker = page.locator(".canvas-layer-settings-head").getByRole("button", { name: /^Curves presets/ });
  await expect(picker).toHaveAccessibleName("Curves presets: Custom");
  await picker.press("ArrowDown");
  const presets = page.getByRole("menu", { name: "Curves presets", exact: true });
  const menu = await presets.boundingBox();
  const anchor = await picker.boundingBox();
  if (!menu || !anchor) throw new Error("Missing Curves preset menu or picker");
  const gap = menu.y - (anchor.y + anchor.height);
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(8);
  expect(Math.abs(menu.x + menu.width - (anchor.x + anchor.width))).toBeLessThanOrEqual(1);
  const overflow = (list: Locator) => list.evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(await overflow(presets.locator(".context-menu-items"))).toBeLessThanOrEqual(0);
  const faded = page.getByRole("menuitemradio", { name: "Faded blacks" });
  await faded.hover();
  await expect.poll(blueInRed).toBeGreaterThan(15);
  expect(await text()).toContain(identity);
  await page.keyboard.press("Escape");
  await expect.poll(blueInRed).toBeLessThan(5);
  await expect(picker).toHaveAccessibleName("Curves presets: Custom");

  await picker.click();
  await faded.click();
  const settings = 'data-settings="rgb(0 24, 64 60, 192 200, 255 244)"';
  await expect.poll(text).toContain(settings);
  await expect(picker).toHaveAccessibleName("Curves presets: Faded blacks");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toContain(identity);
  await expect(picker).toHaveAccessibleName("Curves presets: Custom");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(text).toContain(settings);
  await expect(picker).toHaveAccessibleName("Curves presets: Faded blacks");

  const editor = page.locator("#inspector-controls .canvas-curves");
  await editor.getByRole("button", { name: "Point 2, Input 64, Output 60" }).click();
  const output = editor.getByRole("textbox", { name: "Output" });
  await output.fill("85");
  await output.press("Enter");
  await expect(picker).toHaveAccessibleName("Curves presets: Custom");
  const personal = "rgb(0 24, 64 85, 192 200, 255 244)";
  await expect.poll(text).toContain(`data-settings="${personal}"`);
  const beforeSave = await text();
  await picker.click();
  const custom = page.getByRole("menuitemradio", { name: "Custom", exact: true });
  const save = page.getByRole("menuitem", { name: "Save preset…", exact: true });
  const check = custom.locator(".menu-item-check");
  await expect(custom).toBeChecked();
  await expect(check).toBeVisible();
  await expect(save).toBeVisible();
  const [row, tick, plus] = await Promise.all([
    page.locator(".context-menu-pair").filter({ has: custom }).boundingBox(),
    check.boundingBox(),
    save.boundingBox(),
  ]);
  if (!row || !tick || !plus) throw new Error("Missing Custom row, checkmark or save button");
  expect(plus.x).toBeGreaterThanOrEqual(tick.x + tick.width);
  const endGap = row.x + row.width - (plus.x + plus.width);
  expect(endGap).toBeGreaterThanOrEqual(0);
  expect(endGap).toBeLessThan(plus.width / 2);
  expect(plus.y + plus.height / 2).toBeCloseTo(row.y + row.height / 2, 0);
  await save.click();
  const dialog = page.getByRole("dialog", { name: "Save Curves preset" });
  const name = dialog.getByRole("textbox", { name: "Name" });
  await name.fill(folder);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(picker).toHaveAccessibleName(`Curves presets: ${folder}`);
  await picker.click();
  await expect(custom).not.toBeChecked();
  await custom.hover();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(name).toHaveValue(folder);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(picker).toHaveAccessibleName(`Curves presets: ${folder}`);
  expect(await text()).toBe(beforeSave);

  await page.reload();
  await rows.locator(".canvas-layer-name", { hasText: "Curves" }).click();
  await expect(picker).toHaveAccessibleName("Curves presets: Custom");
  const dot = rows.locator(".canvas-layer-name", { hasText: "Dot" });
  await dot.click();
  await dot.click({ button: "right" });
  await page.locator(".context-menu .has-submenu", { hasText: "Add Adjustment" }).hover();
  await page.getByRole("menuitem", { name: "Curves", exact: true }).click();
  const attached = page.locator(".canvas-part-head").getByRole("button", { name: /^Curves presets/ });
  await attached.click();
  await presets.getByPlaceholder("Search presets").fill("a");
  await expect(faded).toBeVisible();
  expect(await overflow(presets.locator(".context-menu-results"))).toBeLessThanOrEqual(0);
  await page.getByRole("menuitemradio", { name: folder }).click();
  await expect.poll(text).toContain(`data-adjust="curves(${personal})"`);
  await expect(attached).toHaveAccessibleName(`Curves presets: ${folder}`);
  await expect(page.locator(".canvas-part-head > .canvas-adjustment-preset + .canvas-layer-eye")).toBeVisible();
  await page.locator(".canvas-part-head .canvas-section-toggle").press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: "Delete", exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect.poll(text).not.toContain(`data-adjust="curves(${personal})"`);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toContain(`data-adjust="curves(${personal})"`);
});

test("groups Curves presets, previews a submenu choice and searches across groups", async ({ page, request }) => {
  const { root, canvasPath } = await made(request);
  const { pragma } = (await (await request.get("/api/presets/curves")).json()) as CurvePresetsResponse;
  const personal = [
    { name: "Faded shadows", settings: "rgb(0 40, 255 255)" },
    { name: "Lift", settings: "rgb(0 10, 255 255)" },
    { name: "Dim highlights and soften shadows in winter portraits", settings: "rgb(0 0, 255 220)" },
  ];
  await page.route("**/api/presets/curves", (route) => route.fulfill({ json: { personal, pragma } }));
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  await canvasPanels(page);
  await page.locator(".canvas-view .canvas-layers-add").click();
  await page.locator(".context-menu .has-submenu", { hasText: "Adjustment" }).hover();
  await page.getByRole("menuitem", { name: "Curves", exact: true }).click();
  const text = fileText(root, canvasPath);
  const identity = 'data-settings="rgb(0 0, 255 255)"';
  await expect.poll(text).toContain(identity);
  const picker = page.getByRole("button", { name: /^Curves presets/ });
  await picker.click();
  const presets = page.getByRole("menu", { name: "Curves presets", exact: true });
  const custom = presets.getByRole("menuitemradio", { name: "Custom", exact: true });
  const group = presets.getByRole("menuitemradio", { name: /^Personal/ });
  const shadows = presets.getByRole("menuitemradio", { name: "Faded shadows", exact: true });
  await expect(custom).toBeChecked();
  await expect(presets.getByRole("menuitem", { name: "Save preset…" })).toBeVisible();
  await expect(group.locator(".context-menu-detail")).toHaveText("3");
  await expect(presets.getByRole("menuitemradio", { name: /^Pragma/ }).locator(".context-menu-detail")).toHaveText(
    String(pragma.length),
  );
  await expect(shadows).toBeHidden();
  await group.hover();
  await shadows.hover();
  const box = page.locator(".editor-canvas .canvas-box");
  const blueInRed = async () => (await sample(await box.screenshot()))[0][2];
  await expect.poll(blueInRed).toBeGreaterThan(30);
  expect(await text()).toContain(identity);
  await group.hover();
  await expect.poll(blueInRed).toBeLessThan(5);
  await page.keyboard.press("Enter");
  await expect(shadows).toBeVisible();
  await expect(custom).toBeChecked();
  await custom.hover();
  await expect(shadows).toBeHidden();

  await group.hover();
  await shadows.click();
  await expect.poll(text).toContain(`data-settings="${personal[0].settings}"`);
  await expect(picker).toHaveAccessibleName("Curves presets: Faded shadows");
  await picker.click();
  await expect(group).toBeChecked();
  const search = presets.getByPlaceholder("Search presets");
  await search.press("ArrowRight");
  await expect(shadows).toBeChecked();
  await page.keyboard.press("ArrowLeft");
  await expect(search).toBeFocused();
  await expect(shadows).toBeHidden();
  const width = await presets.evaluate((menu) => menu.clientWidth);
  await search.press("ArrowRight");
  await page.keyboard.type("winter");
  await expect(presets.getByRole("menuitemradio", { name: personal[2].name })).toBeVisible();
  expect(await presets.evaluate((menu) => menu.clientWidth)).toBe(width);
  await search.fill("faded");
  await expect(group).toBeHidden();
  await expect(shadows).toBeVisible();
  await presets.getByRole("menuitemradio", { name: "Faded blacks", exact: true }).click();
  await expect(picker).toHaveAccessibleName("Curves presets: Faded blacks");
});

test("edits a Curves point live, drags it off the grid, undoes and resets a point or all channels", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const rows = await canvasPanels(page);
  const text = fileText(root, canvasPath);
  const box = page.locator(".editor-canvas .canvas-box");
  await page.locator(".canvas-view .canvas-layers-add").click();
  await page.locator(".context-menu .has-submenu", { hasText: "Adjustment" }).hover();
  await page.getByRole("menuitem", { name: "Curves", exact: true }).click();
  await expect(rows.locator(".canvas-layer-name")).toHaveText(["Curves", "Dot", "Side"]);
  await expect.poll(text).toContain('data-settings="rgb(0 0, 255 255)"');
  const editor = page.locator("#inspector-controls .canvas-curves");
  await expect(editor.getByRole("button", { name: /^(Add|Delete) point$/ })).toHaveCount(0);
  const resetAll = editor.getByRole("button", { name: "Reset all channels" });
  const reset = editor.getByRole("button", { name: "Reset point" });
  await expect(resetAll).toBeDisabled();
  await expect(reset).toBeDisabled();
  await editor.getByRole("button", { name: "R", exact: true }).click();
  const graph = editor.locator(".canvas-curves-graph");
  await graph.scrollIntoViewIfNeeded();
  const area = await graph.boundingBox();
  if (!area) throw new Error("the curve isn't laid out");
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width / 2, area.y + area.height * 0.85, { steps: 4 });
  const red = async () => (await sample(await box.screenshot()))[1][0];
  expect(await red()).toBeLessThan(50);
  expect(await text()).toContain('data-settings="rgb(0 0, 255 255)"');
  await page.mouse.up();
  const output = editor.getByRole("textbox", { name: "Output" });
  await output.fill("64");
  await output.press("Enter");
  await expect.poll(text).toMatch(/data-settings="r\(0 0, \d+ 64, 255 255\)"/);
  const adjusted = [RED, [64, 128, 0] as const, RED, BLUE];
  expectNear(await sample(await box.screenshot()), adjusted, "the editor");
  expectNear(await fromDisk(page, path.join(root, canvasPath)), adjusted, "the file from disk");
  expectNear(await asPng(request, canvasPath), adjusted, "the PNG");

  const points = graph.locator(".canvas-curves-point");
  await points.nth(1).hover();
  await page.mouse.down();
  await page.mouse.move(area.x - 40, area.y + area.height / 2, { steps: 4 });
  await expect(points.nth(1)).toHaveCSS("opacity", "0");
  expectNear(await sample(await box.screenshot()), DRAWN, "the deletion preview");
  expect(await text()).toContain('data-settings="r(');
  await page.mouse.up();
  await expect(points).toHaveCount(2);
  await expect.poll(text).toContain('data-settings="rgb(0 0, 255 255)"');
  await page.keyboard.press("ControlOrMeta+z");
  await expect(points).toHaveCount(3);
  expectNear(await sample(await box.screenshot()), adjusted, "the restored point");

  await points.nth(1).click();
  const input = await editor.getByRole("textbox", { name: "Input" }).inputValue();
  const remove = editor.getByRole("button", { name: "Delete point" });
  await output.fill(input);
  await reset.click();
  await expect(remove).toBeEnabled();
  await expect(points).toHaveCount(3);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(output).toHaveValue("64");

  await reset.click();
  await expect(output).toHaveValue(input);
  await expect.poll(text).toContain(`data-settings="r(0 0, ${input} ${input}, 255 255)"`);
  expectNear(await sample(await box.screenshot()), DRAWN, "the point on the diagonal");
  await remove.click();
  await expect(points).toHaveCount(2);
  await expect.poll(text).toContain('data-settings="rgb(0 0, 255 255)"');
  await page.keyboard.press("ControlOrMeta+z");
  await expect(points).toHaveCount(3);
  await points.nth(1).click();
  await expect(output).toHaveValue(input);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(output).toHaveValue("64");
  await expect(reset).toBeEnabled();
  await resetAll.click();
  await expect(output).toBeDisabled();
  await expect(reset).toBeDisabled();
  await expect(resetAll).toBeDisabled();
  await expect(points).toHaveCount(2);
  await expect.poll(text).toContain('data-settings="rgb(0 0, 255 255)"');
  expectNear(await sample(await box.screenshot()), DRAWN, "the reset curve");
});

test("adds an adjustment from the list of layers, its amount picked from its list, the canvas's clear parts left clear", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const rows = await canvasPanels(page);
  const text = fileText(root, canvasPath);
  const box = page.locator(".editor-canvas .canvas-box");

  await page.locator(".canvas-view .canvas-layers-add").click();
  await page.locator(".context-menu .has-submenu", { hasText: "Adjustment" }).hover();
  await page.getByRole("menuitem", { name: "Invert", exact: true }).click();
  await expect.poll(text, { timeout: 10_000 }).toContain('data-type="invert" data-name="Invert"');
  await expect(rows.locator(".canvas-layer-name")).toHaveText(["Invert", "Dot", "Side"]);
  const inverted: Rgb[] = [
    [0, 255, 255],
    [127, 127, 255],
    [0, 255, 255],
    [255, 255, 0],
  ];
  await expect(async () => expectNear(await sample(await box.screenshot()), inverted, "the editor")).toPass({
    timeout: 5_000,
  });
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/"))), inverted, "the file from disk");
  expectNear(await asPng(request, canvasPath), inverted, "the PNG");

  // Half inverted is a middle gray, whatever lay beneath.
  await page.getByRole("button", { name: "Show invert presets" }).click();
  await page.getByRole("menuitemradio", { name: "50%", exact: true }).click();
  await expect.poll(text, { timeout: 10_000 }).toContain('data-settings="50%"');
  const gray: Rgb[] = [
    [128, 128, 128],
    [128, 128, 128],
    [128, 128, 128],
    [128, 128, 128],
  ];
  expectNear(await sample(await box.screenshot()), gray, "the editor, half");
  expectNear(await asPng(request, canvasPath), gray, "the PNG, half");

  // Hidden, the Side layer leaves the canvas clear but for the Dot, and the
  // checker behind it shows as it does with no canvas drawn over it.
  await rows.nth(2).locator(".canvas-layer-eye").click();
  await expect.poll(text, { timeout: 10_000 }).toMatch(/data-name="Side"[^>]*data-visibility="hidden"/);
  const area = await box.boundingBox();
  if (!area) throw new Error("the canvas isn't laid out");
  const corners: readonly (readonly [number, number])[] = [
    [0.02, 0.02],
    [0.9, 0.02],
    [0.02, 0.95],
    [0.9, 0.95],
  ];
  const under = await sample(await page.screenshot({ clip: area }), corners);
  await box.evaluate((element) => {
    (element as HTMLElement).style.opacity = "0";
  });
  expectNear(await sample(await page.screenshot({ clip: area }), corners), under, "the checker");
});

test("sets a blend mode and wraps a layer in a group from the sidebars", async ({ page, request }) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const rows = await canvasPanels(page);
  const text = fileText(root, canvasPath);
  const box = page.locator(".editor-canvas .canvas-box");
  const strip = page.locator("#inspector-controls .canvas-layer-strip");

  // Green multiplied into red is black, at half opacity. Pointing at the
  // mode draws it, Escape puts the layer back, and only a pick saves.
  await rows.first().click();
  const blend = strip.locator('button.picker[aria-label^="Blend mode"]');
  const mode = (label: string) => page.locator(".context-menu button", { hasText: label });
  const multiplied: Rgb[] = [RED, [128, 0, 0], RED, BLUE];
  await blend.click();
  await mode("Multiply").hover();
  await expect(async () => expectNear(await sample(await box.screenshot()), multiplied, "the editor, pointed")).toPass({
    timeout: 5_000,
  });
  await page.keyboard.press("Escape");
  await expect(async () => expectNear(await sample(await box.screenshot()), DRAWN, "the editor, closed")).toPass({
    timeout: 5_000,
  });
  expect(await text()).not.toContain("data-blend");
  await blend.click();
  await mode("Multiply").click();
  await expect.poll(text, { timeout: 10_000 }).toMatch(/data-name="Dot"[^>]*data-blend="multiply"/);
  await expect(blend).toHaveAttribute("aria-label", "Blend mode: Multiply");
  await expect(rows.first().locator(".canvas-layer-opacity")).toHaveAttribute(
    "aria-label",
    "Blend mode: Multiply\nOpacity: 50%",
  );
  expectNear(await sample(await box.screenshot()), multiplied, "the editor");
  expectNear(await asPng(request, canvasPath), multiplied, "the PNG");

  await page.locator('.editor-toolbar-box button[aria-label="More options"]').click();
  await page.locator(".context-menu .has-submenu", { hasText: "Add layer" }).hover();
  await page.getByRole("menuitem", { name: "Group", exact: true }).click();
  await expect.poll(text, { timeout: 10_000 }).toContain('data-type="group" data-name="Group 1"');
  await expect(rows.locator(".canvas-layer-name")).toHaveText(["Group 1", "Dot", "Side"]);
  await expect(rows.nth(1)).toHaveAttribute("aria-level", "2");
  expectNear(await sample(await box.screenshot()), multiplied, "the editor, passed through");

  // Isolated, the Dot multiplies only what the group holds, which is nothing.
  await expect(blend).toHaveAttribute("aria-label", "Blend mode: Pass through");
  await blend.click();
  await mode("Normal").click();
  await expect.poll(text, { timeout: 10_000 }).toMatch(/data-type="group" data-name="Group 1" style="z-index: 2"/);
  expectNear(await sample(await box.screenshot()), DRAWN, "the editor, isolated");
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/"))), DRAWN, "the file from disk, isolated");
  expectNear(await asPng(request, canvasPath), DRAWN, "the PNG, isolated");
});

test("scales a portrait to the canvas before applying percentages in the editor, HTML and PNG", async ({
  page,
  request,
}, testInfo) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/poster.canvas.html`;
  const stripe =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 40"><rect width="20" height="40" fill="blue"/><rect width="20" height="20" fill="red"/></svg>';
  await put(root, `${folder}/stripe.svg`, stripe);
  await put(root, `${folder}/paper.png`, await solid("#00ff00", 80, 80));
  const layers: CanvasLayer[] = [
    { name: "Stripe", src: "stripe.svg", x: 0, y: 0, width: 20, height: 40, opacity: 1, replacementFit: "crop" },
    { name: "Paper", src: "paper.png", x: 0, y: 0, opacity: 1, width: 80, height: 80, replacementFit: "stretch" },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 80, height: 80, layers }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  await canvasPanels(page);
  const box = page.locator(".editor-canvas .canvas-box");
  const chooseFit = async (mode: string) => {
    await page.getByRole("button", { name: /^Scaling:/ }).click();
    await page.getByRole("menuitemradio", { name: mode, exact: true }).click();
    await expect
      .poll(fileText(root, canvasPath))
      .toMatch(new RegExp(`data-name="Stripe"[^>]*data-replacement-fit="${mode.toLowerCase()}"`));
  };
  const points = [
    [0.1, 0.2],
    [0.32, 0.15],
    [0.45, 0.35],
    [0.55, 0.65],
    [0.68, 0.85],
    [0.9, 0.8],
  ] as const;
  const green: Rgb = [0, 255, 0];
  const check = async (colors: Rgb[]) => {
    expectNear(await sample(await box.screenshot(), points), colors, "the editor");
    expectNear(await asPng(request, canvasPath, points), colors, "the PNG");
    expectNear(await fromDisk(page, path.join(root, canvasPath), points), colors, "the file from disk");
  };
  const cropped = [green, green, RED, BLUE, green, green];
  await expect(page.getByRole("button", { name: "Scaling: Crop" })).toBeVisible();
  await check(cropped);
  await chooseFit("Fit");
  await check([green, RED, RED, BLUE, BLUE, green]);
  await chooseFit("Fill");
  const grid = page.getByRole("group", { name: "Image alignment" });
  await expect(grid).toBeInViewport({ ratio: 1 });
  await expect(grid.getByRole("button", { name: "Align center" })).toHaveAttribute("aria-pressed", "true");
  await grid.getByRole("button", { name: "Align top right" }).click();
  await expect.poll(fileText(root, canvasPath)).toContain('data-replacement-align="top-right"');
  await check([RED, RED, RED, RED, RED, RED]);
  await chooseFit("Stretch");
  await check([RED, RED, RED, BLUE, BLUE, BLUE]);
  await chooseFit("Fit");
  const width = page.getByLabel("Layer width (%)", { exact: true });
  await expect(width).toHaveValue("100");
  await width.fill("50%");
  await width.press("Enter");
  await expect.poll(fileText(root, canvasPath)).toContain('data-scale-x="50" data-scale-y="50"');
  await check(cropped);
  await page.locator('.editor-toolbar-box button[aria-label="More options"]').click();
  await page.locator(".context-menu button", { hasText: "Canvas size…" }).click();
  const dialog = page.locator(".size-dialog-panel");
  await dialog.locator('button[aria-label="Keep the ratio"]').click();
  await dialog.getByLabel("Width", { exact: true }).fill("160");
  await dialog.getByLabel("Width", { exact: true }).press("Enter");
  await expect.poll(fileText(root, canvasPath)).toContain('data-width="160" data-height="160"');
  await expect(box.locator("img").first()).toHaveAttribute("width", "40");
  await expect(box.locator("img").first()).toHaveAttribute("height", "80");
  await check(cropped);
  const download = await request.get(`/api/file/download?path=${encodeURIComponent(canvasPath)}`);
  const file = testInfo.outputPath("cropped.canvas.html");
  await writeFile(file, await download.body());
  expectNear(await fromDisk(page, file, points), cropped, "the download");
});

test("scales a layer from a corner handle and its Size fields, and the editor, the file from disk and the PNG agree", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const text = fileText(root, canvasPath);

  // Dot, 10 × 10 at 5, 8 and selected, grows from its bottom right corner to
  // 15 × 15, its top left held.
  const corner = await page.locator(".editor-canvas .canvas-handle.bottom-right").boundingBox();
  const at = await page.locator(".editor-canvas .canvas-box").boundingBox();
  if (!corner || !at) throw new Error("no handle");
  const zoom = at.width / SIZE.width;
  const from = { x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 5 * zoom, from.y + 2 * zoom, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(text, { timeout: 10_000 })
    .toMatch(/data-name="Dot"[^>]*data-x="5" data-y="8"[^>]*data-width="15" data-height="15"/);

  const points: readonly (readonly [number, number])[] = [
    [0.9, 0.45],
    [0.9, 0.525],
    [0.1, 0.325],
    [0.5, 0.85],
  ];
  const drawn: Rgb[] = [HALF_GREEN_ON_RED, [0, 128, 128], RED, BLUE];
  const box = page.locator(".editor-canvas .canvas-box");
  expectNear(await sample(await box.screenshot(), points), drawn, "the editor");
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/")), points), drawn, "the file from disk");
  expectNear(await asPng(request, canvasPath, points), drawn, "the PNG");

  // Typed with the ratio locked, then drawn at its own size again.
  await canvasPanels(page);
  const width = page.locator('.canvas-layer-settings input[aria-label="Layer width (%)"]');
  await expect(width).toHaveValue("150");
  await width.fill("40%");
  await width.press("Enter");
  await expect.poll(text, { timeout: 10_000 }).toMatch(/data-name="Dot"[^>]*data-width="4" data-height="4"/);
  await page.locator(".canvas-place-fields .canvas-slider-reset").click();
  await expect.poll(text, { timeout: 10_000 }).toMatch(/data-name="Dot"[^>]*data-width="10" data-height="10"/);
  expectNear(await sample(await box.screenshot()), DRAWN, "the editor at its own size");
});

test("keeps each pixel of a 3 × 2 linked image exact at both quarter turns on disk and in the PNG", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/turn.canvas.html`;
  const stripe = await sharp(await solid("#0000ff", 3, 2))
    .composite([{ input: await solid("#ff0000", 3, 1), top: 0, left: 0 }])
    .png()
    .toBuffer();
  await put(root, `${folder}/stripe.png`, stripe);
  await put(root, `${folder}/paper.png`, await solid("#00ff00", 10, 5));
  const layers: CanvasLayer[] = [
    { name: "Right", src: "stripe.png", x: 1, y: 1, rotation: 90, opacity: 1 },
    { name: "Left", src: "stripe.png", x: 6, y: 1, rotation: 270, opacity: 1 },
    { name: "Paper", src: "paper.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 10, height: 5, layers }, canvasPath));
  const points = Array.from({ length: 50 }, (_, i) => [((i % 10) + 0.5) / 10, (Math.floor(i / 10) + 0.5) / 5] as const);
  const green: Rgb = [0, 255, 0];
  const blank = Array<Rgb>(10).fill(green);
  const row = [green, green, BLUE, RED, green, green, green, RED, BLUE, green];
  const expected = [...blank, ...row, ...row, ...row, ...blank];
  expect(await fromDisk(page, path.join(root, canvasPath), points)).toEqual(expected);
  expect(await asPng(request, canvasPath, points)).toEqual(expected);
});

test("rotates an oriented image from its handle, then resizes and picks it on its rotated axes", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/turn.canvas.html`;
  await put(root, `${folder}/side.jpg`, await sideways());
  await put(root, `${folder}/paper.png`, await solid("#00ff00", 100, 100));
  const layers: CanvasLayer[] = [
    { name: "Side", src: "side.jpg", x: 40, y: 30, opacity: 1 },
    { name: "Paper", src: "paper.png", x: 0, y: 0, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 100, height: 100, layers }, canvasPath));
  const text = fileText(root, canvasPath);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const rows = await canvasPanels(page);
  const angle = page.getByRole("textbox", { name: "Rotation", exact: true });
  const box = page.locator(".editor-canvas .canvas-box");
  const at = await box.boundingBox();
  const handle = await page.locator(".editor-canvas .canvas-handle.rotate").boundingBox();
  if (!at || !handle) throw new Error("no rotation handle");
  const zoom = at.width / 100;

  // Shift snaps a little past the horizontal to exactly 90°. The upright
  // red top and blue bottom become a red right half and a blue left half.
  const points = [
    [0.35, 0.5],
    [0.65, 0.5],
    [0.5, 0.35],
  ] as const;
  const wanted: Rgb[] = [BLUE, RED, [0, 255, 0]];
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.keyboard.down("Shift");
  await page.mouse.down();
  await page.mouse.move(at.x + 80 * zoom, at.y + 52 * zoom, { steps: 8 });
  expectNear(await sample(await box.screenshot(), points), wanted, "the drag");
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(angle).toHaveValue("90°");
  await expect.poll(text).toContain('data-rotation="90"');
  const proof = page.locator(".editor-canvas .canvas-proof");
  await page.getByRole("button", { name: "Pixel view" }).click();
  await expect(proof).toBeVisible();
  expectNear(await sample(await proof.screenshot(), points), wanted, "the editor");
  expectNear(await fromDisk(page, path.join(root, canvasPath), points), wanted, "the file from disk");
  expectNear(await asPng(request, canvasPath, points), wanted, "the PNG");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(angle).toHaveValue("0°");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(angle).toHaveValue("90°");
  await expect(proof).toBeVisible();

  // The bottom right handle is on the left. Grow 20 × 40 to 24 × 48 while
  // the opposite corner remains at canvas coordinates (70, 40).
  const corner = await page.locator(".editor-canvas .canvas-handle.bottom-right").boundingBox();
  if (!corner) throw new Error("no corner handle");
  const x = corner.x + corner.width / 2;
  const y = corner.y + corner.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 8 * zoom, y + 4 * zoom, { steps: 8 });
  await expect(proof).toBeHidden();
  await page.mouse.up();
  await expect.poll(text).toMatch(/data-x="34" data-y="28"[^>]*data-width="24" data-height="48"/);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByLabel("Layer width (%)", { exact: true })).toHaveValue("100");
  // Both ends are a half turn, but the field should stay at the end chosen.
  const rotation = page.getByRole("slider", { name: "Rotation", exact: true });
  await rotation.press("Home");
  await expect(rotation).toHaveValue("-180");
  await expect(angle).toHaveValue("-180°");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(rotation).toHaveValue("90");
  await expect(rotation).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(rotation).toHaveValue("-180");
  await rotation.press("End");
  await expect(rotation).toHaveValue("180");
  await expect(angle).toHaveValue("180°");
  await angle.fill("45.25");
  await angle.press("Enter");
  await expect.poll(text).toContain('data-rotation="45.25"');
  const diagonal = [
    [0.4, 0.6],
    [0.6, 0.4],
    [0.5, 0.31],
  ] as const;
  expectNear(await sample(await proof.screenshot(), diagonal), wanted, "the turned preview");
  expectNear(await fromDisk(page, path.join(root, canvasPath), diagonal), wanted, "the turned file from disk");
  expectNear(await asPng(request, canvasPath, diagonal), wanted, "the turned PNG");

  // One point in the original box but outside the rotated layer, one
  // inside the layer beyond the original right edge.
  await page.mouse.click(at.x + 42 * zoom, at.y + 34 * zoom);
  await expect(rows.last()).toHaveAttribute("aria-selected", "true");
  await page.mouse.click(at.x + 62 * zoom, at.y + 38 * zoom);
  await expect(rows.first()).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Reset rotation" }).click();
  await expect.poll(text).not.toContain("data-rotation");
});

test("picks an angle from a list under Rotation's chevron, which scrolls where the window is short", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  const text = fileText(root, canvasPath);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  await canvasPanels(page);
  const angle = page.getByRole("textbox", { name: "Rotation", exact: true });
  const chevron = page.getByRole("button", { name: "Show rotation presets" });
  const list = page.getByRole("menu", { name: "Rotation", exact: true });
  const edges = async (locator: Locator) => {
    const box = await locator.boundingBox();
    if (!box) throw new Error("not on screen");
    return { width: box.width, right: box.x + box.width, bottom: box.y + box.height };
  };

  await chevron.click();
  const field = await edges(page.locator(".canvas-rotation .number-box"));
  expect(await edges(list)).toMatchObject({ width: 120, right: field.right });
  await expect(list.locator(".menu-item-separated")).toHaveText(["0°", "30°"]);
  await list.getByRole("menuitemradio", { name: "-90°", exact: true }).click();
  await expect(angle).toHaveValue("-90°");
  await expect.poll(text).toContain('data-rotation="270"');
  // The pick builds an image's settings again, and their slider has the keys.
  await expect(page.getByRole("slider", { name: "Rotation", exact: true })).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(angle).toHaveValue("0°");
  await expect.poll(text).not.toContain("data-rotation");

  await page.setViewportSize({ width: 1280, height: 480 });
  await chevron.click();
  await page.keyboard.press("End");
  expect((await edges(list.locator(".highlighted"))).bottom).toBeLessThan((await edges(list)).bottom);
  await page.keyboard.press("Enter");
  await expect(angle).toHaveValue("180°");
  await expect.poll(text).toContain('data-rotation="180"');
});

test("undoes a pick from a setting's list with no press in between, and scrolls a list longer than its window", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/lists.canvas.html`;
  const layers: CanvasLayer[] = [
    { kind: "group", name: "Set", opacity: 1, isolation: "pass-through", layers: [] },
    { ...TEXT_DEFAULTS, kind: "text", name: "Words", text: "Words", x: 10, y: 10, size: 40, opacity: 1 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 200, height: 100, layers }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  await openCanvas(page, canvasPath);
  const rows = await canvasPanels(page);
  const text = fileText(root, canvasPath);
  const controls = page.getByRole("tabpanel", { name: "Controls" });
  const blend = controls.getByRole("button", { name: /^Blend mode:/ });
  const sizes = controls.getByRole("button", { name: "Show size presets" });
  const list = page.locator(".context-menu.picker-menu");
  const choice = (name: string) => list.getByRole("menuitemradio", { name, exact: true });

  // Blend is a new button after each of these.
  await rows.nth(1).click();
  await blend.click();
  await choice("Multiply").click();
  await expect(blend).toHaveAccessibleName("Blend mode: Multiply");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(blend).toHaveAccessibleName("Blend mode: Normal");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(blend).toHaveAccessibleName("Blend mode: Multiply");
  await page.keyboard.press("ControlOrMeta+z");
  const size = controls.getByRole("textbox", { name: "Size", exact: true });
  await sizes.click();
  await choice("72 px").click();
  await expect(size).toHaveValue("72 px");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(size).toHaveValue("40 px");
  await expect.poll(text).toMatch(/data-size="40"(?![^>]*data-blend)/);

  // How far the last row ends under the list's own edge.
  const spill = async () => {
    const [menu, last] = [await list.boundingBox(), await list.getByRole("menuitemradio").last().boundingBox()];
    if (!menu || !last) throw new Error("no list");
    return last.y + last.height - menu.y - menu.height;
  };
  const scrolls = () => list.evaluate((menu) => menu.scrollHeight > menu.clientHeight);
  await page.setViewportSize({ width: 1280, height: 480 });
  for (const button of [sizes, blend]) {
    await button.click();
    await page.keyboard.press("End");
    expect([await scrolls(), (await spill()) < 0]).toEqual([true, true]);
    await page.keyboard.press("Escape");
  }
  // A group has one mode more than a layer.
  await rows.first().click();
  await page.setViewportSize({ width: 1280, height: 900 });
  await blend.click();
  await expect(choice("Pass through")).toBeVisible();
  expect([await scrolls(), (await spill()) < 0]).toEqual([false, true]);
});

test("keeps Undo and Redo on the keyboard as a step or a press takes the control in use away", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/steps.canvas.html`;
  const words = { ...TEXT_DEFAULTS, kind: "text", x: 10, size: 40, opacity: 1 } as const;
  const layers: CanvasLayer[] = [
    { ...words, name: "Upper", text: "Upper", y: 10 },
    { ...words, name: "Lower", text: "Lower", y: 100 },
  ];
  await put(root, canvasPath, newCanvasHtml({ width: 400, height: 200, layers }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  await openCanvas(page, canvasPath);
  const rows = await canvasPanels(page);
  const controls = page.getByRole("tabpanel", { name: "Controls" });
  const drawn = page.locator(".editor-canvas .canvas-box > li");
  const turns = () => drawn.evaluateAll((all) => all.map((each) => (each as HTMLElement).style.transform).join());
  const step = async (keys: string, turned: string) => {
    await page.keyboard.press(`ControlOrMeta+${keys}`);
    await expect.poll(turns).toBe(turned);
  };
  const turn = async (index: number, value: string) => {
    await rows.nth(index).click();
    await controls.getByRole("button", { name: "Show rotation presets" }).click();
    await page.getByRole("menuitemradio", { name: value, exact: true }).click();
  };

  // On to the other layer's settings and back.
  const [none, first, both] = [",", "rotate(30deg),", "rotate(30deg),rotate(45deg)"];
  await turn(0, "30°");
  await turn(1, "45°");
  await step("z", first);
  await step("z", none);
  await step("Shift+z", first);
  await step("Shift+z", both);

  // Reset goes off as it is pressed, its slider going on with the keys.
  await controls.getByRole("button", { name: "Reset rotation" }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(turns).toBe(first);
  await expect(controls.getByRole("slider", { name: "Rotation", exact: true })).toBeFocused();
  await step("z", both);

  // A press on none of the controls.
  const tab = page.locator(".canvas-controls");
  const box = await tab.boundingBox();
  if (!box) throw new Error("no Controls tab");
  await tab.click({ position: { x: box.width / 2, y: box.height - 4 } });
  await step("z", first);
});

test("goes on from a number typed on an image by Tab, Shift+Tab or a press on the next control", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/typed.canvas.html`;
  await put(root, `${folder}/red.png`, await solid("#ff0000", 40, 40));
  const layers: CanvasLayer[] = [{ name: "Red", src: "red.png", x: 10, y: 10, opacity: 1 }];
  await put(root, canvasPath, newCanvasHtml({ width: 400, height: 200, layers }, canvasPath));
  await page.goto("/");
  await noteTabs(page);
  await openCanvas(page, canvasPath);
  const controls = page.getByRole("tabpanel", { name: "Controls" });
  const field = (name: string) => controls.getByRole("textbox", { name, exact: true });
  const button = (name: string | RegExp) => controls.getByRole("button", { name });
  const saved = async (row: RegExp) => expect.poll(fileText(root, canvasPath)).toMatch(row);

  // Tab selects the number it arrives at, for the next to be typed over it.
  await field("X").fill("20");
  await page.keyboard.press("Tab");
  await expect(field("Y")).toBeFocused();
  await page.keyboard.type("30");
  await page.keyboard.press("Tab");
  await expect(field("Layer width (%)")).toBeFocused();
  await page.keyboard.type("50");
  await page.keyboard.press("Shift+Tab");
  await expect(field("Y")).toBeFocused();
  await saved(/data-x="20" data-y="30" .*data-width="20" data-height="20"/);
  await field("Opacity").fill("60");
  await page.keyboard.press("Shift+Tab");
  await expect(button(/^Blend mode:/)).toBeFocused();

  await field("X").fill("25");
  await field("Y").click();
  await expect(field("Y")).toBeFocused();
  await field("X").fill("35");
  await button("Lock the ratio").click();
  await expect(button("Lock the ratio")).toHaveAttribute("aria-pressed", "false");
  await field("Opacity").fill("40");
  await button(/^Blend mode:/).click();
  await page.getByRole("menuitemradio", { name: "Multiply", exact: true }).click();
  await saved(/data-x="35" .*data-opacity="0.4" data-blend="multiply"/);
  await field("X").fill("45");
  await button("Align top left").click();
  await saved(/data-replacement-align="top-left"/);
});

test("adds an SVG from Add layer at its own size, and the editor, the file from disk and the PNG agree", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  // Sized only by its viewBox, which a browser alone would draw at 75 × 150.
  await put(
    root,
    `${folder}/art/mark.svg`,
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 20"><rect width="10" height="10" fill="#00f"/><rect y="10" width="10" height="10" fill="#ff0"/></svg>',
  );
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const text = fileText(root, canvasPath);

  await page.locator('.editor-toolbar-box button[aria-label="More options"]').click();
  await page.locator(".context-menu .has-submenu", { hasText: "Add layer" }).hover();
  await page.getByRole("menuitem", { name: "Image…", exact: true }).click();
  await page.locator(".tree-picker .context-menu-search").fill("mark");
  await page.getByRole("dialog", { name: "Choose an image to add" }).getByRole("treeitem", { name: "mark" }).click();
  await expect
    .poll(text, { timeout: 10_000 })
    .toMatch(
      /data-name="mark" data-src="[^"]*\/art\/mark\.svg" data-src-digest="[0-9a-f]{64}" data-width="10" data-height="20" data-replacement-fit="crop"[^>]*left: 5px; top: 10px/,
    );

  const points: readonly (readonly [number, number])[] = [
    [0.5, 0.375],
    [0.5, 0.625],
    [0.1, 0.325],
    [0.5, 0.85],
  ];
  const drawn: Rgb[] = [BLUE, [255, 255, 0], RED, BLUE];
  const box = page.locator(".editor-canvas .canvas-box");
  await expect(box.locator(":scope > li")).toHaveCount(3);
  await loaded(page, ".editor-canvas .canvas-box img");
  expectNear(await sample(await box.screenshot(), points), drawn, "the editor");
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/")), points), drawn, "the file from disk");
  expectNear(await asPng(request, canvasPath, points), drawn, "the PNG");
  await expect(page.locator(".editor-canvas .canvas-proof")).toBeHidden();
});

async function stripedCanvas(request: APIRequestContext, above: CanvasLayer[] = []) {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/zoom.canvas.html`;
  const width = 38;
  const height = 35;
  const png = sharp(Buffer.alloc(width * height, Buffer.from([192, 32])), { raw: { width, height, channels: 1 } });
  await put(root, `${folder}/stripes.png`, await png.png().toBuffer());
  const layers = [...above, { ...STRIPES, x: 1, y: 3 }];
  await put(root, canvasPath, newCanvasHtml({ width: 40, height: 40, layers }, canvasPath));
  return { root, folder, canvasPath };
}

const spot: CanvasShapeLayer = {
  kind: "shape",
  shape: "ellipse",
  name: "Dot",
  color: "#ffffff",
  x: 25,
  y: 4,
  width: 8,
  height: 8,
  opacity: 1,
};

for (const mixed of [false, true]) {
  test(`Pixel view leaves a native PNG ${mixed ? "under a shape" : "on its own"} unchanged at 150% display scaling`, async ({
    playwright,
    request,
    baseURL,
  }) => {
    const { canvasPath } = await stripedCanvas(request, mixed ? [spot] : []);
    const scaled = await playwright.chromium.launch({
      args: ["--force-device-scale-factor=1.5", "--window-size=1500,940"],
    });
    try {
      const page = await scaled.newPage({ baseURL, viewport: null });
      await page.clock.install();
      const pictures: string[] = [];
      page.on("request", (req) => {
        if (req.url().includes(pictureUrl(canvasPath)) && !new URL(req.url()).searchParams.has("copy"))
          pictures.push(req.url());
      });
      await page.goto("/");
      await noteTabs(page);
      await inEditor(page, canvasPath, POINTS, mixed ? 2 : 1);
      const box = page.locator(".editor-canvas .canvas-box");
      const field = page.locator(".editor-canvas").getByRole("textbox", { name: "Zoom", exact: true });
      const toggle = page.getByRole("button", { name: "Pixel view" });
      const points = Array.from({ length: 120 }, (_, i) => [0.25 + i / 240, 0.5] as const);
      const row = async () => (await sample(await box.screenshot(), points)).map(([red]) => red);
      for (const percent of [100, 150, 400]) {
        await field.fill(String(percent));
        await field.press("Enter");
        await expect(page.locator(".editor-canvas .canvas-viewport")).toHaveCSS("--canvas-zoom", String(percent / 100));
        const before = await row();
        if (percent === 100) expect(new Set(before).size).toBeGreaterThan(2);
        else expect(new Set(before)).toEqual(new Set([32, 192]));
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-pressed", "true");
        await page.clock.runFor(400);
        if (mixed) await expect(page.locator(".editor-canvas .canvas-proof")).toBeVisible();
        else expect(pictures).toEqual([]);
        expect(await row()).toEqual(before);
        await toggle.click();
      }
    } finally {
      await scaled.close();
    }
  });
}

test("Pixel view rasterizes an SVG edge while the PNG beneath stays sharp in both views", async ({ page, request }) => {
  const { root, folder, canvasPath } = await stripedCanvas(request, [
    { name: "Mark", src: "mark.svg", x: 20, y: 0, width: 20, height: 40, opacity: 1 },
  ]);
  // At 800% the two halves of one canvas pixel fall either side of the
  // live edge. In the saved picture the whole pixel is gray.
  await put(
    root,
    `${folder}/mark.svg`,
    '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="40"><rect width="20" height="40"/><rect width="10.5" height="40" fill="white"/></svg>',
  );
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const box = page.locator(".editor-canvas .canvas-box");
  const field = page.locator(".editor-canvas").getByRole("textbox", { name: "Zoom", exact: true });
  await field.fill("800");
  await field.press("Enter");
  await expect(page.locator(".editor-canvas .canvas-viewport")).toHaveCSS("--canvas-zoom", "8");
  const points = [5.25, 5.75, 6.25, 6.75, 30.25, 30.75].map((x) => [x / 40, 0.5] as const);
  const row = async () => (await sample(await box.screenshot(), points)).map(([red]) => red);
  expect(await row()).toEqual([192, 192, 32, 32, 255, 0]);
  await page.getByRole("button", { name: "Pixel view" }).click();
  await expect(page.locator(".editor-canvas .canvas-proof")).toBeVisible();
  const seen = await row();
  expect(seen.slice(0, 4)).toEqual([192, 192, 32, 32]);
  expect(seen[4]).toBe(seen[5]);
  expect(Math.abs(seen[4] - 128)).toBeLessThan(3);
});

test("magnifies the resized PNG's pixels beside native stripes and a live shape", async ({ page, request }) => {
  const { canvasPath } = await stripedCanvas(request, [
    spot,
    { ...STRIPES, name: "Half width", x: 1, y: 3, width: 19, height: 35 },
  ]);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath, POINTS, 3);
  const box = page.locator(".editor-canvas .canvas-box");
  const field = page.locator(".editor-canvas").getByRole("textbox", { name: "Zoom", exact: true });
  await field.fill("800");
  await field.press("Enter");
  await expect(page.locator(".editor-canvas .canvas-viewport")).toHaveCSS("--canvas-zoom", "8");
  // The first pair covers a single pixel made from two stripes. Magnifying
  // the source instead would reveal both stripes inside it.
  const points = [10.25, 10.75, 23.25, 23.75, 24.25, 24.75].map((x) => [x / 40, 0.5] as const);
  const row = async () => (await sample(await box.screenshot(), points)).map(([red]) => red);
  const wanted = [112, 112, 192, 192, 32, 32];
  await expect.poll(row).toEqual(wanted);
  await page.getByRole("button", { name: "Pixel view" }).click();
  await expect(page.locator(".editor-canvas .canvas-proof")).toBeVisible();
  expect(await row()).toEqual(wanted);
});

test("keeps an SVG's colors in the canvas, Layers and Pixel view when the editor theme changes", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  const canvasPath = `${folder}/mark.canvas.html`;
  await put(
    root,
    `${folder}/mark.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40">
      <style>@media (prefers-color-scheme: dark) { .wordmark { fill: #ccc; } }</style>
      <rect class="wordmark" fill="#1c1c1a" width="40" height="40"/>
    </svg>`,
  );
  const layers: CanvasLayer[] = [{ name: "Mark", src: "mark.svg", x: 0, y: 0, width: 40, height: 40, opacity: 1 }];
  await put(root, canvasPath, newCanvasHtml({ width: 40, height: 40, layers }, canvasPath));
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await noteTabs(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const center = [[0.5, 0.5]] as const;
  const png = await asPng(request, canvasPath, center);
  expect(png).toEqual([[28, 28, 26]]);
  expect(await inEditor(page, canvasPath, center, 1)).toEqual(png);
  const thumb = (await canvasPanels(page)).locator(".canvas-layer-thumb img");
  expect(await sample(await thumb.screenshot(), center)).toEqual(png);
  const pixelView = page.getByRole("button", { name: "Pixel view" });
  await pixelView.click();
  expect(await sample(await page.locator(".editor-canvas .canvas-proof").screenshot(), center)).toEqual(png);
  await pixelView.click();
  const box = page.locator(".editor-canvas .canvas-box");
  expect(await sample(await box.screenshot(), center)).toEqual(png);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(await sample(await box.screenshot(), center)).toEqual(png);
  expect(await sample(await thumb.screenshot(), center)).toEqual(png);
});

test("draws an SVG sized by its CSS as one sized by its attributes, unstretched, alike in the editor, from disk and as its PNG", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  await put(root, `${folder}/white.png`, await solid("#ffffff", 40, 20));
  const square = (sized: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" ${sized}><rect width="10" height="10" fill="#00f"/></svg>`;
  const svgs = { css: square('style="width: 100%; height: 100%"'), attributes: square('width="10" height="10"') };
  // A square drawn in a box twice as wide sits in its middle half.
  const points: readonly (readonly [number, number])[] = [
    [0.1, 0.5],
    [0.5, 0.5],
    [0.9, 0.5],
  ];
  const drawn: Rgb[] = [[255, 255, 255], BLUE, [255, 255, 255]];
  await page.goto("/");
  await noteTabs(page);
  for (const [name, svg] of Object.entries(svgs)) {
    await put(root, `${folder}/${name}.svg`, svg);
    const canvasPath = `${folder}/${name}.canvas.html`;
    const layers: CanvasLayer[] = [
      { name: "Mark", src: `${name}.svg`, x: 0, y: 0, width: 40, height: 20, opacity: 1 },
      { name: "White", src: "white.png", x: 0, y: 0, opacity: 1 },
    ];
    await put(root, canvasPath, newCanvasHtml({ width: 40, height: 20, layers }, canvasPath));
    expectNear(await inEditor(page, canvasPath, points), drawn, `${name}: the editor`);
    expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/")), points), drawn, `${name}: from disk`);
    expectNear(await asPng(request, canvasPath, points), drawn, `${name}: the PNG`);
  }
});

test("keeps an adjustment, a LUT file's look among them, on a layer dragged past an infinite canvas's edge", async ({
  page,
  request,
}) => {
  const root = await spaceRoot(request);
  const folder = `canvas-${Date.now()}`;
  left = { folder };
  await put(root, `${folder}/warm.png`, await solid("#cc6633", CELL, CELL));
  await put(
    root,
    `${folder}/invert.cube`,
    cube(([r, g, b]) => [1 - r, 1 - g, 1 - b]),
  );
  const INVERTED: Rgb = [51, 153, 204];
  const inverted = ([r, g, b]: Rgb) => r === INVERTED[0] && g === INVERTED[1] && b === INVERTED[2];
  const gray = ([r, g, b]: Rgb) => r === g && g === b;
  const look: CanvasLayer = { kind: "adjustment", name: "Invert", filter: "lut", lut: "invert.cube", opacity: 1 };
  // The look's copy of the layers below holds the Panchromatic filter, whose
  // reference the drag's restyling rewrites.
  const adjustments: [string, CanvasLayer[], (shown: Rgb) => boolean][] = [
    ["filter", [{ kind: "adjustment", name: "Invert", filter: "invert", amount: 100, opacity: 1 }], inverted],
    ["look", [look], inverted],
    ["stacked", [look, { kind: "adjustment", name: "Pan", filter: "lut", lut: "panchromatic", opacity: 1 }], gray],
  ];
  await page.goto("/");
  await noteTabs(page);
  for (const [name, above, drawn] of adjustments) {
    const canvasPath = `${folder}/${name}.canvas.html`;
    const layers: CanvasLayer[] = [
      ...above,
      { name: "Warm", src: "warm.png", x: 0, y: 0, opacity: 1 },
      { name: "Base", src: "warm.png", x: 0, y: CELL, opacity: 1 },
    ];
    const content = newCanvasHtml({ width: CELL, height: CELL * 2, infinite: true, layers }, canvasPath);
    await put(root, canvasPath, content);
    await inEditor(page, canvasPath, [[0.5, 0.25]], layers.length);
    const box = page.locator(".editor-canvas .canvas-box");
    const shownNow = async () => (await sample(await box.screenshot(), [[0.5, 0.25]]))[0];
    await expect.poll(async () => drawn(await shownNow()), { timeout: 10_000 }).toBe(true);
    const shown = await shownNow();

    // Warm goes half its width past the left edge, held there; let go, the
    // canvas grows to it.
    const at = await box.boundingBox();
    if (!at) throw new Error("no canvas box");
    const zoom = at.width / CELL;
    await page.mouse.move(at.x + (CELL / 2) * zoom, at.y + (CELL / 2) * zoom);
    await page.mouse.down();
    await page.mouse.move(at.x, at.y + (CELL / 2) * zoom, { steps: 8 });
    const past = { x: at.x - (CELL / 2) * zoom, y: at.y, width: (CELL / 2) * zoom, height: CELL * zoom };
    await expect
      .poll(async () => (await sample(await page.screenshot({ clip: past }), [[0.5, 0.5]]))[0], { timeout: 5_000 })
      .toEqual(shown);
    await page.mouse.up();
    await expect.poll(fileText(root, canvasPath), { timeout: 10_000 }).toContain(`data-width="${CELL * 1.5}"`);
  }
});

test("switches to Infinite in Canvas Size, grows as a layer is dragged past its edge, the view kept, and the editor, the file from disk and the PNG agree", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const text = fileText(root, canvasPath);
  await page.locator('.editor-toolbar-box button[aria-label="More options"]').click();
  await page.locator(".context-menu button", { hasText: "Canvas size…" }).click();
  const sizeDialog = page.locator(".size-dialog-panel");
  const infinite = sizeDialog.locator(".size-dialog-mode button", { hasText: "Infinite" });
  await expect(infinite).toHaveAttribute("aria-pressed", "false");
  await infinite.click();
  await sizeDialog.locator("button", { hasText: "Make Infinite" }).click();
  await expect(sizeDialog).toHaveCount(0);
  await expect.poll(text, { timeout: 10_000 }).toContain('data-width="20" data-height="40" data-extent="infinite"');
  const readout = page.locator(".editor-statusbar-readout");
  await expect(readout).toHaveText("2 layers · 20 × 40");

  // Dot, 10 × 10 at 5, 8, goes 20 left, 15 past the edge: the canvas grows
  // to 35 × 40 and every layer moves 15 right, Side drawn where it was.
  const box = page.locator(".editor-canvas .canvas-box");
  const side = box.locator(':scope > li[data-name="Side"]');
  const before = await side.boundingBox();
  const at = await box.boundingBox();
  if (!before || !at) throw new Error("no canvas box");
  const zoom = at.width / SIZE.width;
  await page.mouse.move(at.x + 10 * zoom, at.y + 13 * zoom);
  await page.mouse.down();
  await page.mouse.move(at.x - 10 * zoom, at.y + 13 * zoom, { steps: 8 });
  await page.mouse.up();
  await expect.poll(text, { timeout: 10_000 }).toContain('data-width="35" data-height="40" data-extent="infinite"');
  expect(await text()).toMatch(/data-name="Side"[^>]*data-x="15"/);
  expect(await text()).toMatch(/data-name="Dot"[^>]*data-x="0" data-y="8"/);
  const after = await side.boundingBox();
  expect(Math.abs((after?.x ?? 0) - before.x)).toBeLessThan(1);
  expect(Math.abs((after?.y ?? 0) - before.y)).toBeLessThan(1);

  // Side's red top and blue bottom, 15 in from the left now.
  const points: readonly (readonly [number, number])[] = [
    [25 / 35, 0.25],
    [25 / 35, 0.75],
  ];
  const drawn: Rgb[] = [RED, BLUE];
  expectNear(await sample(await box.screenshot(), points), drawn, "the editor");
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/")), points), drawn, "the file from disk");
  const picture = await (await request.get(pictureUrl(canvasPath))).body();
  expect(await sharp(picture).metadata()).toMatchObject({ width: 35, height: 40 });
  expectNear(await sample(picture, points), drawn, "the PNG");

  await expect(readout).toHaveText("2 layers · 35 × 40");
  await readout.click();
  await expect(infinite).toHaveAttribute("aria-pressed", "true");
  await sizeDialog.locator(".size-dialog-mode button", { hasText: "Fixed" }).click();
  await expect(sizeDialog.locator('input[aria-label="Width"]')).toHaveValue("35");
  await sizeDialog.locator("button", { hasText: "Resize" }).click();
  await expect.poll(text, { timeout: 10_000 }).not.toContain("data-extent");
  expect(await text()).toContain('data-width="35" data-height="40"');
});

test("lists a canvas's linked files and the notes naming it, reveals a file's layer and opens a note at its link or embed", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  await put(root, `${folder}/notes/plan.md`, `# Plan\n\nThe [[/${canvasPath}|poster]] is due.\n`);
  await put(root, `${folder}/notes/wall.md`, `# Wall\n\n![](../art/dot.png)\n\nUp now:\n\n![Poster](/${canvasPath})\n`);
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  await page.locator("#inspector-tab-links").click();
  const links = page.locator("#inspector-links");
  const names = links.locator(".inspector-link-name");
  await expect(names).toHaveText(["dot", "side", "plan", "wall"]);
  await expect(links.locator(".inspector-link-place")).toHaveText([
    `/${folder}/art/`,
    `/${folder}/art/`,
    `/${folder}/notes/`,
    `/${folder}/notes/`,
  ]);

  await names.filter({ hasText: "side" }).click({ button: "right" });
  await page.getByText("Reveal in canvas", { exact: true }).click();
  await expect(page.locator(".canvas-layer-row[aria-selected='true'] .canvas-layer-name")).toHaveText("Side");
  await expect(page.locator(".editor-canvas .canvas-stage")).toBeFocused();
  await expect(links).toBeVisible();

  const reveal = page.getByText("Reveal in editor", { exact: true });
  await names.filter({ hasText: "plan" }).click({ button: "right" });
  await reveal.click();
  await expect(page.locator(".editor-group-tabs .editor-tab.active")).toContainText("plan");
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toContain("poster");

  await (await treeRow(page, canvasPath)).click();
  await page.locator("#inspector-tab-links").click();
  await names.filter({ hasText: "wall" }).click({ button: "right" });
  await reveal.click();
  await expect(page.locator(".editor-group-tabs .editor-tab.active")).toContainText("wall");
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toContain("poster.canvas.html");
  await expect(links.locator(".inspector-link-name:visible")).toHaveText(["dot", "poster"]);
});

const FILL_MODELS = {
  models: [{ id: "studio/painter", label: "Studio · Painter", provider: "studio", model: "Painter", fills: true }],
  providers: [{ id: "studio", label: "Studio" }],
  defaultModel: "studio/painter",
  failures: [],
};

// Only the model's answer is made up: the layer it lands as goes through the
// host, as the file and the PNG then show.
test("a generative fill lands as a layer of its own over the selected area", async ({ page, request }) => {
  const { root, canvasPath } = await made(request);
  await page.route("**/api/image-models", (route) => route.fulfill({ json: FILL_MODELS }));
  const asked: Record<string, unknown>[] = [];
  const answer = Promise.withResolvers<void>();
  await page.route("**/api/canvas/fill", async (route) => {
    asked.push(route.request().postDataJSON());
    await answer.promise;
    const data = (await solid("#0000ff", 10, 10)).toString("base64");
    await route.fulfill({ json: { data, place: { x: 5, y: 8, width: 10, height: 10 }, warnings: [] } });
  });
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);

  await page.locator(".editor-canvas .canvas-stage").focus();
  await page.keyboard.press("m");
  const box = page.locator(".editor-canvas .canvas-box");
  const at = await box.boundingBox();
  if (!at) throw new Error("no canvas box");
  await page.mouse.move(at.x + at.width * 0.25, at.y + at.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(at.x + at.width * 0.75, at.y + at.height * 0.45, { steps: 4 });
  await page.mouse.up();
  await page.locator(".canvas-fill-button").click();
  await page.keyboard.type("A blue door");
  await page.keyboard.press("Enter");
  await expect(page.locator(".canvas-fill-mark")).toHaveCount(1);
  await expect(page.locator(".canvas-fill-stop")).toBeVisible();
  expect(asked).toMatchObject([{ path: canvasPath, prompt: "A blue door", model: FILL_MODELS.defaultModel }]);

  answer.resolve();
  await expect(box.locator(":scope > li")).toHaveCount(3);
  await expect(page.locator(".canvas-fill-ask")).toHaveText("Try again");
  await expect(page.locator(".canvas-fill-mark")).toHaveCount(0);
  await page.locator(".canvas-fill-close").click();
  const html = await fileText(root, canvasPath)();
  expect(parseCanvasFile(html)?.layers.map(({ name }) => name)).toEqual(["A blue door", "Dot", "Side"]);
  importedSrc(html);
  expectNear(await asPng(request, canvasPath), [RED, BLUE, RED, BLUE], "the PNG");
});

test("a generative fill lands with the mask of what changed, which Undo and Redo take away and bring back with it", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  await page.route("**/api/image-models", (route) => route.fulfill({ json: FILL_MODELS }));
  await page.route("**/api/canvas/fill", async (route) => {
    const mask = await sharp(await solid("#000000", 10, 10))
      .composite([{ input: await solid("#ffffff", 5, 10), left: 0, top: 0 }])
      .toColourspace("b-w")
      .png()
      .toBuffer();
    const data = (await solid("#00ff00", 10, 10)).toString("base64");
    const place = { x: 5, y: 28, width: 10, height: 10 };
    await route.fulfill({ json: { data, mask: mask.toString("base64"), place, warnings: [] } });
  });
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const rows = await canvasPanels(page);
  const text = fileText(root, canvasPath);
  const written = await text();
  const files = async () => (await readdir(path.join(root, folder, "projects/poster.canvas")).catch(() => [])).sort();
  const points = [
    [7.5 / 20, 33.5 / 40],
    [12.5 / 20, 33.5 / 40],
  ] as const;
  const [, ground] = await asPng(request, canvasPath, points);

  await page.locator(".editor-canvas .canvas-stage").focus();
  await page.keyboard.press("m");
  const at = await page.locator(".editor-canvas .canvas-box").boundingBox();
  if (!at) throw new Error("no canvas box");
  await page.mouse.move(at.x + at.width * 0.25, at.y + at.height * 0.7);
  await page.mouse.down();
  await page.mouse.move(at.x + at.width * 0.75, at.y + at.height * 0.95, { steps: 4 });
  await page.mouse.up();
  await page.locator(".canvas-fill-button").click();
  await page.keyboard.type("A green door");
  await page.keyboard.press("Enter");
  await expect(rows.first().locator(".canvas-layer-mask")).toBeVisible();
  await page.locator(".canvas-fill-close").click();
  await expect.poll(text).toContain("data-mask=");
  const landed = await text();
  const [layer] = parseCanvasFile(landed)?.layers ?? [];
  const both = ["_manifest.json", importedSrc(landed), layer.mask?.src ?? ""].map((each) => path.basename(each)).sort();
  expect(await files()).toEqual(both);
  const wanted: Rgb[] = [[0, 255, 0], ground];
  expectNear(await asPng(request, canvasPath, points), wanted, "the PNG");
  expectNear(await fromDisk(page, path.join(root, ...canvasPath.split("/")), points), wanted, "the file from disk");

  await page.locator(".editor-canvas .canvas-stage").focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toBe(written);
  await expect.poll(files).toEqual([]);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(text).toBe(landed);
  await expect.poll(files).toEqual(both);
  await page.keyboard.press("v");
  await page.mouse.move(at.x - 60, at.y);
  await page.reload();
  expectNear(await inEditor(page, canvasPath, points, 3), wanted, "the reopened editor");
});

// The fill is asked for right after the stroke, whose image is still on its
// way: the host has to draw the stroke for the model all the same.
test("a generative fill covers a stroke just painted, takes a stroke itself, and Undo takes each back", async ({
  page,
  request,
}) => {
  const { root, folder, canvasPath } = await made(request);
  await page.addInitScript(() =>
    localStorage.setItem(
      "pragma:canvas-brush",
      JSON.stringify({ size: 8, hardness: 100, opacity: 100, color: "#ffff00", pressure: true }),
    ),
  );
  const stroke = [[10.5 / 20, 20.5 / 40]] as const;
  const sent: Rgb[][] = [];
  await page.route("**/api/image-models", (route) => route.fulfill({ json: FILL_MODELS }));
  await page.route("**/api/canvas/fill", async (route) => {
    sent.push(await asPng(request, canvasPath, stroke));
    const data = (await solid("#0000ff", 10, 10)).toString("base64");
    await route.fulfill({ json: { data, place: { x: 5, y: 15, width: 10, height: 10 }, warnings: [] } });
  });
  await page.goto("/");
  await noteTabs(page);
  await inEditor(page, canvasPath);
  const names = (await canvasPanels(page)).locator(".canvas-layer-name");
  const text = fileText(root, canvasPath);
  const written = await text();
  const files = async () =>
    (await readdir(path.join(root, folder, "projects/poster.canvas")).catch(() => []))
      .filter((name) => name !== "_manifest.json")
      .sort();
  const stage = page.locator(".editor-canvas .canvas-stage");
  const at = await page.locator(".editor-canvas .canvas-box").boundingBox();
  if (!at) throw new Error("no canvas box");
  const drag = async (key: string, [left, top]: [number, number], [right, bottom]: [number, number]) => {
    const zoom = at.width / SIZE.width;
    await stage.focus();
    await page.keyboard.press(key);
    await page.mouse.move(at.x + left * zoom, at.y + top * zoom);
    await page.mouse.down();
    await page.mouse.move(at.x + right * zoom, at.y + bottom * zoom, { steps: 5 });
    await page.mouse.up();
  };

  await drag("b", [4, 20], [16, 20]);
  await drag("m", [5, 15], [15, 25]);
  await page.locator(".canvas-fill-button").click();
  await page.keyboard.type("A blue door");
  await page.keyboard.press("Enter");
  await expect(names).toHaveText(["A blue door", "Paint", "Dot", "Side"]);
  expectNear(sent[0], [[255, 255, 0]], "the picture beneath the fill");
  await page.locator(".canvas-fill-close").click();
  await expect.poll(text).toContain('data-name="A blue door"');
  const filled = importedSrc(await text());
  const paint = importedSrc(await text(), 1);
  expect(await files()).toEqual([filled, paint].map((src) => path.basename(src)).sort());
  expectNear(await asPng(request, canvasPath, stroke), [BLUE], "the filled PNG");

  await drag("b", [8, 20], [13, 20]);
  await expect.poll(text).not.toContain(filled);
  await expect(names).toHaveText(["A blue door", "Paint", "Dot", "Side"]);
  expectNear(await asPng(request, canvasPath, stroke), [[255, 255, 0]], "the PNG painted on");

  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toContain(filled);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(names).toHaveText(["Paint", "Dot", "Side"]);
  await expect.poll(files).toEqual([path.basename(paint)]);
  // The area it was asked for is back with it, and takes a step of its own.
  const ants = page.locator(".editor-canvas .canvas-area-ants");
  await expect(ants).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(ants).toBeHidden();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(text).toBe(written);
  await expect.poll(files).toEqual([]);
});

test("Compare splits the canvas at a line: without the selected layer before it, with it after", async ({
  page,
  request,
}) => {
  const { root, canvasPath } = await made(request);
  await page.goto("/");
  await noteTabs(page);
  // Either side of the middle, both on the green square.
  const sides = [
    [0.35, 0.325],
    [0.65, 0.325],
  ] as const;
  await inEditor(page, canvasPath, sides);
  const written = await fileText(root, canvasPath)();
  await canvasPanels(page);
  const box = page.locator(".canvas-side:not(.canvas-original) > .canvas-box");
  const shown = async () => sample(await box.screenshot(), sides);
  const compare = page.getByRole("button", { name: "Compare", exact: true });

  await compare.click();
  await loaded(page, ".canvas-original img");
  expectNear(await shown(), [RED, HALF_GREEN_ON_RED], "the split canvas");

  // Past the square, all of it is on the side without it.
  const grip = await page.locator(".canvas-compare-grip").boundingBox();
  const drawn = await box.boundingBox();
  if (!grip || !drawn) throw new Error("no line");
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(drawn.x + drawn.width * 0.9, grip.y, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByRole("slider", { name: "Compare line" })).toHaveAttribute("aria-valuenow", "90");
  expectNear(await shown(), [RED, RED], "the original");

  await compare.click();
  expectNear(await shown(), [HALF_GREEN_ON_RED, HALF_GREEN_ON_RED], "the canvas after");
  expect(await fileText(root, canvasPath)()).toBe(written);
});
