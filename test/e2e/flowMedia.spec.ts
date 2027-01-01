import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import sharp from "sharp";
import {
  type AdjustmentLayerLook,
  type CanvasLayer,
  newCanvasHtml,
  parseCanvasFile,
} from "../../src/protocol/canvasFile.ts";
import { DEFAULT_FILM, FILM_EMULSIONS } from "../../src/protocol/canvasFilm.ts";
import { parseMixer } from "../../src/protocol/channelMixer.ts";
import { DEFAULT_GRADING } from "../../src/protocol/colorGrading.ts";
import { parseCurves } from "../../src/protocol/curves.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { parseLevels } from "../../src/protocol/levels.ts";
import { canvasPinId, canvasPinLayers } from "../../src/protocol/loadCanvasNode.ts";
import { readLutFile } from "../../src/protocol/lutFile.ts";
import { adjustMedia, throughLutFile } from "../../src/protocol/mediaSteps.ts";
import { fileMedia, inlineMedia, type Media } from "../../src/protocol/mediaValue.ts";
import type { FlowGraph } from "../../src/protocol/types.ts";
import { mediaPicture } from "../../src/server/mediaPicture.ts";
import type { createMediaRenderer } from "../../web/lib/mediaRenderer.ts";
import { EXTRUSION } from "../support/extrusion.ts";
import { playableWebm } from "../support/videoFixtures.ts";
import { wavBytes } from "../support/wavFile.ts";
import { expect, test } from "./fixtures.ts";
import { treeRow } from "./tree.ts";

const LOOKS: Record<AdjustmentLayerLook["filter"], AdjustmentLayerLook> = {
  "brightness-contrast": { filter: "brightness-contrast", brightness: 130, contrast: 120 },
  "hue-saturation": { filter: "hue-saturation", hue: 40, saturation: 30, lightness: -10 },
  grayscale: { filter: "grayscale", amount: 80 },
  sepia: { filter: "sepia", amount: 80 },
  invert: { filter: "invert", amount: 100 },
  levels: { filter: "levels", levels: parseLevels("rgb(20 1.4 230 0 255) b(0 1 255 30 220)") ?? {} },
  curves: { filter: "curves", curves: parseCurves("rgb(0 0, 64 40, 192 215, 255 255) r(0 20, 255 235)") ?? {} },
  "channel-mixer": { filter: "channel-mixer", mixer: parseMixer("r(60 -40 90 5) b(0 130 -30 0)") ?? {} },
  "color-grading": {
    filter: "color-grading",
    grading: {
      ...DEFAULT_GRADING,
      shadows: { hue: 200, strength: 25, saturation: 130, luminance: -5 },
      highlights: { hue: 32, strength: 35, saturation: 80, luminance: 5 },
      rotation: 23,
      balance: -10,
      tint: 5,
      contrast: 1.08,
      detail: 85,
    },
  },
  lut: { filter: "lut", lut: "panchromatic" },
  vignette: { filter: "vignette", vignette: { color: "#2080e0", amount: 80, size: 60, softness: 40, roundness: 50 } },
  film: { filter: "film", film: DEFAULT_FILM },
};
const GENTLE: AdjustmentLayerLook[] = [
  { filter: "levels", levels: parseLevels("rgb(6 1.05 248 0 255)") ?? {} },
  { filter: "brightness-contrast", brightness: 104, contrast: 96 },
  { filter: "hue-saturation", hue: 6, saturation: 8, lightness: 0 },
  { filter: "curves", curves: parseCurves("rgb(0 0, 64 60, 192 198, 255 255)") ?? {} },
  { filter: "grayscale", amount: 12 },
  { filter: "sepia", amount: 10 },
  { filter: "hue-saturation", hue: -8, saturation: -6, lightness: 3 },
  { filter: "vignette", vignette: { color: "#000000", amount: 25, size: 60, softness: 40 } },
  { filter: "film", film: { emulsion: "fine", format: 35, seed: 47, ...FILM_EMULSIONS.fine.params } },
  { filter: "brightness-contrast", brightness: 98, contrast: 103 },
];

// A cube of 5 points a side that swaps two channels and bends the third.
const CUBE = [
  "LUT_3D_SIZE 5",
  ...Array.from({ length: 125 }, (_, i) => {
    const [r, g, b] = [i % 5, Math.floor(i / 5) % 5, Math.floor(i / 25)].map((at) => at / 4);
    return [g, r * 0.8 + 0.1, b ** 1.6].map((value) => value.toFixed(6)).join(" ");
  }),
].join("\n");

// A noisy ramp with bright bars, where rounding and a wrong blur both show.
async function photo(width: number, height: number): Promise<Media> {
  const raw = Buffer.alloc(width * height * 3);
  let seed = 7;
  const noise = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return ((seed >> 16) % 256) * 0.2;
  };
  for (let at = 0; at < raw.length; at++) {
    const x = Math.floor(at / 3) % width;
    const y = Math.floor(at / 3 / width);
    const ramp = [x / width, y / height, (x + y) / (width + height)][at % 3] * 204;
    raw[at] = Math.min(255, ramp + noise() + (y % 97 < 9 ? 120 : 0));
  }
  const png = await sharp(raw, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
  return inlineMedia("image/png", png.toString("base64"), { width, height });
}

// One definition of each step is drawn twice, by the page and by the server.
test("a live picture is the one the server draws, to 2 of 255", async ({ page }) => {
  const base = await photo(480, 360);
  const chains: Record<string, Media> = { "ten in a row": GENTLE.reduce(adjustMedia, base) };
  for (const [name, look] of Object.entries(LOOKS)) chains[name] = adjustMedia(base, look);
  chains["a LUT file"] = throughLutFile(base, fileMedia("space:swap.cube", "c".repeat(64), "text/plain"));
  const read = readLutFile(CUBE);
  if ("problem" in read) throw new Error(read.problem);
  const lut = { ...read.lut, table: [...read.lut.table] };
  const jobs = await Promise.all(
    Object.entries(chains).map(async ([name, media]) => {
      const drawn = await mediaPicture(media, async () => Buffer.from(CUBE));
      return { name, media, png: Buffer.from((await drawn.whole()).data).toString("base64") };
    }),
  );

  await page.goto("/");
  const apart = await page.evaluate(
    async ({ jobs, lut }) => {
      const load = async (url: string) => {
        const image = new Image();
        image.src = url;
        await image.decode();
        return image;
      };
      const pixels = (source: CanvasImageSource) => {
        const context = Object.assign(document.createElement("canvas"), { width: 480, height: 360 }).getContext("2d");
        context?.drawImage(source, 0, 0);
        return context?.getImageData(0, 0, 480, 360).data ?? [];
      };
      // Vite serves the page's own modules by their paths under web/.
      const path = "/lib/mediaRenderer.ts";
      const { createMediaRenderer: create }: { createMediaRenderer: typeof createMediaRenderer } = await import(path);
      const files = {
        picture: async ({ parts }: Media, id: string) => {
          const part = parts[id] as { mediaType: string; data: string };
          return { image: await load(`data:${part.mediaType};base64,${part.data}`), width: 480, height: 360 };
        },
        lut: async () => ({ ...lut, table: new Float32Array(lut.table) }),
      };
      const drawers = { gpu: create(files), processor: create(files, () => undefined) };
      const apart: Record<string, number> = {};
      for (const { name, media, png } of jobs) {
        const wanted = pixels(await load(`data:image/png;base64,${png}`));
        for (const [drawer, renderer] of Object.entries(drawers)) {
          let settle: (problem?: string) => void = () => {};
          const settled = new Promise<string | undefined>((resolve) => {
            settle = resolve;
          });
          const picture = renderer.livePicture((problem) => settle(problem));
          Object.assign(picture.el.style, { position: "fixed", inset: "0", width: "480px", height: "360px" });
          document.body.append(picture.el);
          picture.show(media);
          const problem = await settled;
          if (problem) throw new Error(`${name}: ${problem}`);
          if (picture.el.width !== 480) throw new Error(`${name} was drawn ${picture.el.width} pixels wide`);
          const drawn = pixels(picture.el);
          let most = 0;
          for (let at = 0; at < wanted.length; at++) most = Math.max(most, Math.abs(wanted[at] - drawn[at]));
          apart[`${name}, ${drawer}`] = most;
          picture.el.remove();
        }
      }
      return apart;
    },
    { jobs, lut },
  );
  expect(Object.keys(apart)).toHaveLength(Object.keys(chains).length * 2);
  expect(Object.entries(apart).filter(([, most]) => most > 2)).toEqual([]);
});

const cardOf = (page: Page, id: string) => page.locator(`.flow-node[data-node-id="${id}"]:visible`);

// The center pixel in tens, allowing for rounding and video compression.
const middle = (picture: Locator) =>
  picture.evaluate((canvas: HTMLCanvasElement) => {
    const pixel = canvas.getContext("2d")?.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data ?? [];
    return [...pixel].slice(0, 3).map((value) => Math.round(value / 10));
  });

// Opens a Flow over a file it reads, and allows the read it asks for.
async function openOver(page: Page, request: APIRequestContext, name: string, bytes: Buffer, graph: FlowGraph) {
  const flow = `${name}.flow.html`;
  expect((await request.post(`/api/space/upload?dir=&name=${name}`, { data: bytes })).ok()).toBe(true);
  const content = serializeFlowFile({ version: "1.0", name, graph });
  const data = { parentPath: "", name: flow, type: "file", content };
  expect((await request.post("/api/space/create", { data })).ok()).toBe(true);
  await page.goto("/");
  await (await treeRow(page, flow)).click();
  await page.getByRole("dialog", { name: "Flow permissions" }).getByRole("button", { name: "Allow" }).click();
}

test("a wired canvas draws a small card and keeps the full picture for previews and Save", async ({
  page,
  request,
}) => {
  const stamp = Date.now();
  const canvasPath = `poster-${stamp}.canvas.html`;
  const folder = `prints-${stamp}`;
  const imagePath = `blue-${stamp}.png`;
  const sky = "projects/getting-started/images/sky.jpg";
  const content = newCanvasHtml(
    {
      width: 960,
      height: 540,
      layers: [{ name: "Sky", src: sky, width: 480, height: 320, x: 0, y: 0, opacity: 1, replacementFit: "fill" }],
    },
    canvasPath,
  );
  const layers = canvasPinLayers(parseCanvasFile(content)?.layers ?? []);
  for (const data of [
    { parentPath: "", name: folder, type: "directory" },
    { parentPath: "", name: canvasPath, type: "file", content },
  ]) {
    expect((await request.post("/api/space/create", { data })).ok()).toBe(true);
  }
  const blue = await sharp({ create: { width: 320, height: 180, channels: 3, background: "#2080e0" } })
    .png()
    .toBuffer();
  await openOver(page, request, imagePath, blue, {
    nodes: [
      { id: "load", type: "loadImage", position: { x: 0, y: 0 }, config: { imagePath } },
      { id: "canvas", type: "loadCanvas", position: { x: 270, y: 0 }, config: { canvasPath, layers } },
      { id: "invert", type: "invert", position: { x: 540, y: 0 }, config: {} },
      { id: "save", type: "saveImage", position: { x: 810, y: 0 }, config: { folderPath: folder, name: "print" } },
    ],
    edges: [
      { id: "e1", source: "canvas", sourcePort: "image", target: "invert", targetPort: "media" },
      { id: "e2", source: "invert", sourcePort: "media", target: "save", targetPort: "image" },
    ],
    viewport: { x: 50, y: 80, zoom: 0.7 },
  });
  const permissions = page.getByRole("dialog", { name: "Flow permissions" });
  const allow = permissions.getByRole("button", { name: "Allow" });
  await allow.click();
  const canvas = cardOf(page, "canvas");
  const card = canvas.locator(".flow-dropzone img");
  await expect(card).toHaveJSProperty("naturalWidth", 960);
  const source = cardOf(page, "load").locator('.handle.source[data-handleid="image"]');
  const target = canvas.locator(`.handle.target[data-handleid="${canvasPinId(layers[0])}"]`);
  await source.dragTo(target, { steps: 8 });
  await expect(card).toHaveJSProperty("naturalWidth", 480);
  await expect(card).toHaveJSProperty("naturalHeight", 270);
  await expect(canvas.locator(".flow-picture-facts")).toContainText("960 × 540");

  await card.click();
  const original = page.locator(".file-preview:visible .file-preview-frame > img");
  await expect(original).toHaveJSProperty("naturalWidth", 960);
  await expect(original).toHaveJSProperty("naturalHeight", 540);
  expect(
    await original.evaluate((image: HTMLImageElement) => {
      const context = document.createElement("canvas").getContext("2d");
      if (!context) throw new Error("Missing 2D context");
      context.drawImage(image, 0, 0);
      return [...context.getImageData(0, 0, 1, 1).data];
    }),
  ).toEqual([32, 128, 224, 255]);
  await page.keyboard.press("Escape");
  await expect(original).toBeHidden();

  const preview = async (opener: Locator, color: number[]) => {
    const full = Promise.withResolvers<void>();
    await page.route(
      "**/api/flow/canvas-picture",
      async (route) => {
        await full.promise;
        await route.continue();
      },
      { times: 1 },
    );
    const frame = page.locator(".file-preview:visible .file-preview-frame");
    const picture = frame.locator(":scope > canvas");
    const soft = frame.locator(".picture-soft");
    const progress = frame.getByRole("progressbar", { name: "Loading preview" });
    try {
      await opener.click();
      await expect(soft).toBeVisible();
      await expect(soft).toHaveCSS("backdrop-filter", /blur\(/);
      await expect(progress).toHaveCSS("opacity", "1");
      await expect(progress).toHaveAttribute("aria-valuetext", "Thumbnail ready");
      await expect(progress).toHaveCSS("height", "2px");
      await expect(picture).toHaveJSProperty("width", 480);
      await expect.poll(() => middle(picture)).toEqual(color);
    } finally {
      full.resolve();
    }
    await expect(picture).toHaveJSProperty("width", 960);
    await expect(picture).toHaveJSProperty("height", 540);
    await expect.poll(() => middle(picture)).toEqual(color);
    await expect(soft).toHaveCount(0);
    await expect(progress).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(picture).toBeHidden();
  };
  const save = cardOf(page, "save");
  const inverted = [22, 13, 3];
  await expect.poll(() => middle(save.locator(".flow-card-picture"))).toEqual(inverted);
  await preview(cardOf(page, "invert").locator(".flow-card-picture"), inverted);
  await preview(save.locator(".flow-card-picture"), inverted);

  await save.getByRole("button", { name: "Save", exact: true }).click();
  await expect(permissions).toContainText(folder);
  await allow.click();
  await expect(save).toContainText("Saved as print.png.");
  const file = await request.get(`/api/file/raw?path=${encodeURIComponent(`${folder}/print.png`)}`);
  const saved = sharp(await file.body());
  expect(await saved.metadata()).toMatchObject({ width: 960, height: 540 });
  const { channels } = await saved.stats();
  expect(channels.slice(0, 3).map(({ mean }) => Math.round(mean / 10))).toEqual(inverted);
  await page.locator(".editor-tab.active .editor-tab-close").click();
});

test("Load Canvas draws a wired 3D tag line and cutout like a separate canvas with those edits", async ({
  page,
  request,
}) => {
  const { path: root } = (await (await request.get("/api/space/info")).json()) as { path: string };
  const at = (file: string) => path.join(root, file);
  const stamp = Date.now();
  const companion = `poster-${stamp}.canvas`;
  const canvasPath = `${companion}.html`;
  const copy = `copy-${stamp}.canvas.html`;
  const folder = `prints-${stamp}`;
  const imagePath = `disc-${stamp}.png`;
  const snapshot = `${companion}/${"a".repeat(32)}.png`;
  const old = await sharp({ create: { width: 24, height: 24, channels: 3, background: "#0000ff" } })
    .png()
    .toBuffer();
  const disc = await sharp(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><circle cx="48" cy="48" r="44" fill="#10cf20"/></svg>',
    ),
  )
    .png()
    .toBuffer();
  const extrusion = {
    ...EXTRUSION,
    snapshot,
    depth: 12,
    bevel: 2,
    depthColor: "#ef7020",
    box: { left: 0, top: 0, width: 24, height: 24 },
  };
  const words = "THIS IS IT!";
  const layers = (changed: boolean): CanvasLayer[] => [
    {
      kind: "text",
      name: "tag line",
      text: changed ? words : "Just Do It!",
      x: 36,
      y: 28,
      width: 156,
      weight: 700,
      thicken: 1,
      size: 52,
      lineHeight: 1,
      color: "#db1111",
      align: "center",
      opacity: 1,
      rotation: 5,
      stroke: { width: 3, color: "#111111", position: "outside" },
      extrusion,
    },
    {
      name: "Badge",
      src: changed ? imagePath : snapshot,
      width: changed ? 96 : 24,
      height: changed ? 96 : 24,
      x: 330,
      y: 52,
      opacity: 1,
      extrusion: { ...extrusion, unlit: true },
    },
  ];
  const size = { width: 640, height: 220 };
  const art: CanvasLayer = { kind: "group", name: "Art", isolation: "pass-through", opacity: 1, layers: layers(false) };
  const content = newCanvasHtml({ ...size, layers: [art] }, canvasPath);
  await mkdir(at(folder));
  await mkdir(at(companion));
  await writeFile(at(snapshot), old);
  await writeFile(at(canvasPath), content);
  await writeFile(at(copy), newCanvasHtml({ ...size, layers: layers(true) }, copy));
  const [tag, badge] = canvasPinLayers(parseCanvasFile(content)?.layers ?? []);
  await openOver(page, request, imagePath, disc, {
    nodes: [
      { id: "words", type: "text", position: { x: 0, y: 0 }, config: { text: words } },
      { id: "load", type: "loadImage", position: { x: 0, y: 230 }, config: { imagePath } },
      {
        id: "canvas",
        type: "loadCanvas",
        position: { x: 370, y: 0 },
        config: { canvasPath, layers: [badge, { ...tag, gone: true }] },
      },
      { id: "save", type: "saveImage", position: { x: 700, y: 0 }, config: { folderPath: folder, name: "print" } },
    ],
    edges: [
      { id: "e1", source: "load", sourcePort: "image", target: "canvas", targetPort: canvasPinId(badge) },
      { id: "e2", source: "canvas", sourcePort: "image", target: "save", targetPort: "image" },
    ],
    viewport: { x: 50, y: 80, zoom: 0.7 },
  });
  const allow = page.getByRole("dialog", { name: "Flow permissions" }).getByRole("button", { name: "Allow" });
  await allow.click();
  const canvas = cardOf(page, "canvas");
  const card = canvas.locator(".flow-dropzone img");
  const colors = () =>
    card.evaluate((image: HTMLImageElement) => {
      const context = Object.assign(document.createElement("canvas"), { width: 640, height: 220 }).getContext("2d");
      if (!context) throw new Error("Missing 2D context");
      context.drawImage(image, 0, 0, 640, 220);
      const text = context.getImageData(0, 0, 300, 220).data;
      let red = 0;
      for (let i = 0; i < text.length; i += 4) if (text[i] > 90 && text[i + 3] > 160) red++;
      const blue = context.getImageData(48, 40, 1, 1).data[2] > 160;
      const green = context.getImageData(378, 100, 1, 1).data[1] > 90;
      return { tag: red > 200 ? "wired" : blue ? "saved" : "empty", green };
    });
  await expect.poll(colors, { timeout: 15_000 }).toEqual({ tag: "saved", green: true });
  const source = cardOf(page, "words").locator('.handle.source[data-handleid="text"]');
  const target = canvas.locator(`.handle.target[data-handleid="${canvasPinId(tag)}"]`);
  await source.dragTo(target, { steps: 8 });
  await expect.poll(colors).toEqual({ tag: "wired", green: true });
  await cardOf(page, "words").locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await expect.poll(colors).toEqual({ tag: "empty", green: true });
  await page.keyboard.type(words);
  await expect.poll(colors).toEqual({ tag: "wired", green: true });
  await page.locator(".flow-run-button:visible").first().click();
  await allow.click();
  const output = at(`${folder}/print.png`);
  await expect.poll(() => readdir(at(folder))).toEqual(["print.png"]);
  const saved = await sharp(output).ensureAlpha().raw().toBuffer();
  const badgeCenter = (100 * size.width + 378) * 4;
  expect([...saved.subarray(badgeCenter, badgeCenter + 4)]).toEqual([16, 207, 32, 255]);
  expect(await readFile(at(canvasPath), "utf8")).toBe(content);
  expect(await readdir(at(companion))).toEqual([path.basename(snapshot)]);
  expect((await readFile(at(snapshot))).equals(old)).toBe(true);
  await page.locator(".editor-tab.active .editor-tab-close").click();

  // The reference starts with the same stale pictures. Redraw replaces both.
  await (await treeRow(page, copy)).click();
  await expect(page.locator(".editor-canvas .canvas-box > li")).toHaveCount(2);
  if (!(await page.locator(".canvas-view").isVisible()))
    await page.locator("#rail").getByRole("button", { name: "Canvas", exact: true }).click();
  await page.locator(".canvas-view .canvas-layer-name").getByText("tag line", { exact: true }).click();
  await page.getByRole("button", { name: "Redraw" }).click();
  await expect.poll(() => readFile(at(copy), "utf8")).not.toContain(snapshot);
  const reference = await request.get(`/api/canvas/picture?path=${copy}`);
  expect(reference.ok()).toBe(true);
  expect(
    saved.equals(
      await sharp(await reference.body())
        .ensureAlpha()
        .raw()
        .toBuffer(),
    ),
  ).toBe(true);
  await page.locator(".editor-tab.active .editor-tab-close").click();
});

test("an adjustment previews the chain at a larger size without file actions", async ({ page, request }) => {
  const image = await sharp({ create: { width: 1600, height: 900, channels: 3, background: "#2080e0" } })
    .png()
    .toBuffer();
  const name = `colors-${Date.now()}.png`;
  await openOver(page, request, name, image, {
    nodes: [
      { id: "load", type: "loadImage", position: { x: 0, y: 0 }, config: { imagePath: name } },
      {
        id: "dim",
        type: "brightnessContrast",
        position: { x: 270, y: 0 },
        config: { adjust: "brightness(50%) contrast(100%)" },
      },
      { id: "invert", type: "invert", position: { x: 540, y: 0 }, config: {} },
    ],
    edges: [
      { id: "e1", source: "load", sourcePort: "image", target: "dim", targetPort: "media" },
      { id: "e2", source: "dim", sourcePort: "media", target: "invert", targetPort: "media" },
    ],
    viewport: { x: 60, y: 90, zoom: 0.7 },
  });
  const card = cardOf(page, "invert").locator(".flow-card-picture");
  const preview = page.locator(".file-preview:visible");
  const picture = preview.locator(".file-preview-frame > canvas");
  const pixels = (locator: Locator) => locator.evaluate((canvas: HTMLCanvasElement) => canvas.width);
  await expect.poll(() => middle(card)).toEqual([24, 19, 14]);
  const width = await pixels(card);
  await card.click();
  await expect(picture).toBeVisible();
  await expect.poll(() => middle(picture)).toEqual([24, 19, 14]);
  await expect.poll(() => pixels(picture)).toBeGreaterThan(width);
  const percent = await picture.evaluate((canvas) => Math.round((canvas.clientWidth / 1600) * 100));
  await expect(preview.locator(".media-hud-bar").first()).toContainText(`${percent}%`);
  await expect(preview.locator(".media-hud-more")).toHaveCount(0);
  await preview.locator(".file-preview-frame.is-zoomable > canvas").click();
  await expect(picture).toHaveCSS("width", "1600px");
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  await card.press("Enter");
  await expect(picture).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  await expect(card).toBeFocused();
  await page.locator(".editor-tab.active .editor-tab-close").click();
});

test("wiring Load Video to Curves and on to Invert keeps both previews after reopening", async ({ page, request }) => {
  const size = { width: 96, height: 54 };
  const red = await sharp({ create: { ...size, channels: 3, background: "#c82828" } })
    .webp({ quality: 95 })
    .toBuffer();
  const name = `curves-${Date.now()}.webm`;
  await openOver(page, request, name, playableWebm(Array(10).fill(red), size), {
    nodes: [
      { id: "load", type: "loadVideo", position: { x: 0, y: 0 }, config: { videoPath: name } },
      { id: "curves", type: "curves", position: { x: 320, y: 0 }, config: { adjust: "curves(rgb(0 255, 255 0))" } },
      { id: "invert", type: "invert", position: { x: 640, y: 0 }, config: {} },
    ],
    edges: [],
    viewport: { x: 50, y: 70, zoom: 0.8 },
  });

  const curves = cardOf(page, "curves");
  const invert = cardOf(page, "invert");
  const video = cardOf(page, "load").locator('.handle.source[data-handleid="video"]');
  await video.dragTo(curves.locator(".handle.target"), { steps: 8 });
  await expect.poll(() => middle(curves.locator(".flow-card-picture"))).toEqual([6, 22, 22]);
  await curves.locator(".handle.source").dragTo(invert.locator(".handle.target"), { steps: 8 });
  await expect.poll(() => middle(invert.locator(".flow-card-picture"))).toEqual([20, 4, 4]);

  await page.locator(".editor-tab.active .editor-tab-close").click();
  await (await treeRow(page, `${name}.flow.html`)).click();
  await expect.poll(() => middle(curves.locator(".flow-card-picture"))).toEqual([6, 22, 22]);
  await expect.poll(() => middle(invert.locator(".flow-card-picture"))).toEqual([20, 4, 4]);
  await page.locator(".editor-tab.active .editor-tab-close").click();
});

// Every card of a chain is one clip: played, paused and sought anywhere, all
// of them show its frame, each through the steps before it.
test("a clip's cards show one frame, each through its own steps", async ({ page, request }) => {
  const [width, height] = [96, 54];
  const [red, blue] = await Promise.all(
    [
      { r: 200, g: 40, b: 40 },
      { r: 40, g: 60, b: 200 },
    ].map((background) =>
      sharp({ create: { width, height, channels: 3, background } })
        .webp({ quality: 95 })
        .toBuffer(),
    ),
  );
  const clip = playableWebm([...Array(10).fill(red), ...Array(100).fill(blue)], { width, height });
  const name = `clip-${Date.now()}.webm`;
  await openOver(page, request, name, clip, {
    nodes: [
      { id: "load", type: "loadVideo", position: { x: 0, y: 0 }, config: { videoPath: name } },
      { id: "invert", type: "invert", position: { x: 270, y: 0 }, config: { mediaKind: "video" } },
      { id: "volume", type: "volume", position: { x: 540, y: 0 }, config: { mediaKind: "video" } },
      { id: "gray", type: "grayscale", position: { x: 810, y: 0 }, config: { mediaKind: "video" } },
    ],
    edges: [
      { id: "e1", source: "load", sourcePort: "video", target: "invert", targetPort: "media" },
      { id: "e2", source: "invert", sourcePort: "media", target: "volume", targetPort: "media" },
      { id: "e3", source: "load", sourcePort: "video", target: "gray", targetPort: "media" },
    ],
    // Every card in view: one out of it isn't drawn.
    viewport: { x: 60, y: 90, zoom: 0.6 },
  });

  const picture = (id: string) => cardOf(page, id).locator(".flow-card-picture");
  const shown = () => Promise.all(["invert", "volume", "gray"].map((id) => middle(picture(id))));
  const ofRed = [
    [6, 22, 22],
    [6, 22, 22],
    [7, 7, 7],
  ];
  const ofBlue = [
    [22, 20, 6],
    [22, 20, 6],
    [7, 7, 7],
  ];
  await expect.poll(shown).toEqual(ofRed);

  const clipOf = page.locator(".flow-node video");
  await expect(clipOf).toHaveCount(1);
  const play = (id: string) => cardOf(page, id).locator(".video-player-play");
  await cardOf(page, "gray").hover();
  await play("gray").click();
  await expect(play("gray")).toHaveAccessibleName("Pause");
  await expect.poll(shown).toEqual(ofBlue);
  await play("gray").click();
  await expect(play("gray")).toHaveAccessibleName("Play");
  expect(await clipOf.evaluate((video: HTMLVideoElement) => video.paused)).toBe(true);

  await cardOf(page, "volume")
    .getByRole("slider", { name: "Seek" })
    .click({ position: { x: 1, y: 2 } });
  await expect.poll(shown).toEqual(ofRed);

  await picture("invert").click({ position: { x: 12, y: 12 } });
  const preview = page.locator(".file-preview:visible");
  const frame = preview.locator(".file-preview-frame > canvas");
  await expect(frame).toBeVisible();
  await expect.poll(() => middle(frame)).toEqual(ofRed[0]);
  await expect(preview.locator(".video-player-more")).toHaveCount(0);
  await preview.locator(".video-player-play").click();
  await expect(play("invert")).toHaveAccessibleName("Pause");
  await expect.poll(() => middle(frame)).toEqual(ofBlue[0]);
  await expect.poll(shown).toEqual(ofBlue);
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  await expect(clipOf).toHaveJSProperty("paused", true);
  await page.locator(".editor-tab.active .editor-tab-close").click();
});

// The graph the page plays through is measured where it reaches the speakers.
test("a sound is heard as the card last played gives it", async ({ page, request }) => {
  await page.addInitScript(() => {
    const connect = AudioNode.prototype.connect as (this: AudioNode, ...to: unknown[]) => AudioNode;
    const meters: AnalyserNode[] = [];
    Object.assign(window, {
      heard: () =>
        Math.max(
          0,
          ...meters.map((meter) => {
            const samples = new Float32Array(meter.fftSize);
            meter.getFloatTimeDomainData(samples);
            return Math.max(...samples);
          }),
        ),
    });
    AudioNode.prototype.connect = function (this: AudioNode, ...to: unknown[]) {
      if (to[0] instanceof AudioDestinationNode) {
        const meter = this.context.createAnalyser();
        connect.call(this, meter);
        meters.push(meter);
      }
      return connect.apply(this, to);
    } as typeof AudioNode.prototype.connect;
  });
  const name = `tone-${Date.now()}.wav`;
  const tone = wavBytes(8000, 1, 8000 * 20, (time) => 0.8 * Math.sin(2 * Math.PI * 440 * time));
  await openOver(page, request, name, tone, {
    nodes: [
      { id: "load", type: "loadAudio", position: { x: 0, y: 0 }, config: { audioPath: name } },
      { id: "soft", type: "volume", position: { x: 270, y: 0 }, config: { gain: "-6" } },
      { id: "softer", type: "volume", position: { x: 540, y: 0 }, config: { gain: "-6" } },
    ],
    edges: [
      { id: "e1", source: "load", sourcePort: "audio", target: "soft", targetPort: "media" },
      { id: "e2", source: "soft", sourcePort: "media", target: "softer", targetPort: "media" },
    ],
    viewport: { x: 60, y: 90, zoom: 1 },
  });
  const play = (id: string) => cardOf(page, id).locator(".video-player-play");
  const heard = () => page.evaluate(() => (window as unknown as { heard(): number }).heard());
  const hears = (level: number) =>
    expect.poll(async () => Math.abs((await heard()) - level), { message: `a level of ${level}` }).toBeLessThan(0.02);

  await play("softer").click();
  await hears(0.8 * 0.251);
  await play("soft").click();
  await hears(0.8 * 0.501);
  await expect(play("soft")).toHaveAccessibleName("Pause");
  await expect(play("softer")).toHaveAccessibleName("Play");
  // The file itself, and a gain changed under a sound that plays on.
  await play("load").click();
  await hears(0.8);
  await play("softer").click();
  const gain = cardOf(page, "soft").getByRole("textbox", { name: "Gain" });
  await gain.fill("0");
  await gain.press("Enter");
  await hears(0.8 * 0.501);
  await play("softer").click();
  await expect(play("softer")).toHaveAccessibleName("Play");
  await page.locator(".editor-tab.active .editor-tab-close").click();
});

// A photo through a LUT node to a saved file, open and allowed to read the
// photo, once its cards show it.
async function openLutFlow(page: Page, request: APIRequestContext) {
  const stamp = Date.now();
  const [folder, flow] = [`graded-${stamp}`, `lut-${stamp}.flow.html`];
  const photo = "projects/getting-started/images/sky.jpg";
  const graph = {
    nodes: [
      { id: "load", type: "loadImage", position: { x: 0, y: 0 }, config: { imagePath: photo } },
      { id: "lut", type: "lut", position: { x: 270, y: 0 }, config: {} },
      { id: "save", type: "saveImage", position: { x: 540, y: 0 }, config: { folderPath: folder, name: "sky" } },
    ],
    edges: [
      { id: "e1", source: "load", sourcePort: "image", target: "lut", targetPort: "media" },
      { id: "e2", source: "lut", sourcePort: "media", target: "save", targetPort: "image" },
    ],
    viewport: { x: 60, y: 90, zoom: 1 },
  };
  for (const data of [
    { parentPath: "", name: folder, type: "directory" },
    { parentPath: "", name: flow, type: "file", content: serializeFlowFile({ version: "1.0", name: "LUT", graph }) },
  ]) {
    expect((await request.post("/api/space/create", { data })).ok()).toBe(true);
  }
  await page.goto("/");
  await (await treeRow(page, flow)).click();
  const [lut, save] = [cardOf(page, "lut"), cardOf(page, "save")];
  const permissions = page.getByRole("dialog", { name: "Flow permissions" });
  await permissions.getByRole("button", { name: "Allow" }).click();
  await expect(save.locator(".flow-card-picture")).toBeVisible();
  // The colors a card's picture has in all.
  const colors = (card: Locator) =>
    card.locator(".flow-card-picture").evaluate((el: HTMLCanvasElement) => {
      const { data } = el.getContext("2d")?.getImageData(0, 0, el.width, el.height) ?? { data: [] };
      const sums = [0, 0, 0, 0];
      for (const [at, value] of data.entries()) sums[at % 4] += value;
      return sums.map((sum) => Math.round((sum * 4) / data.length));
    });
  await expect.poll(async () => (await colors(save))[3]).toBe(255);
  return { folder, flow, lut, save, permissions, colors };
}

// Its row comes from the server's listing, and the pick is all the Flow needs
// to read it.
test("a LUT picked from a preset folder is drawn live and saved, with no question asked", async ({ page, request }) => {
  const looks = `looks-${Date.now()}`;
  const create = { parentPath: "", name: looks, type: "directory" };
  expect((await request.post("/api/space/create", { data: create })).ok()).toBe(true);
  const upload = `/api/space/upload?dir=${looks}&name=swap.cube`;
  expect((await request.post(upload, { data: Buffer.from(CUBE) })).ok()).toBe(true);
  expect((await request.post("/api/space/presets", { data: { add: "luts", folder: looks } })).ok()).toBe(true);
  const { folder, lut, save, permissions, colors } = await openLutFlow(page, request);
  // The cube swaps these two.
  const [red, green] = await colors(save);
  expect(Math.abs(red - green)).toBeGreaterThan(8);

  await lut.locator(".canvas-lut-picker").click();
  const row = page.getByRole("menuitemradio", { name: "swap" });
  await row.hover();
  await expect.poll(async () => Math.abs((await colors(save))[0] - green)).toBeLessThanOrEqual(2);
  await page.keyboard.press("Escape");
  await expect.poll(async () => Math.abs((await colors(save))[0] - red)).toBeLessThanOrEqual(2);
  await lut.locator(".canvas-lut-picker").click();
  await row.click();
  await expect(lut.locator(".flow-space-drop")).toContainText("swap.cube");
  await expect.poll(async () => Math.abs((await colors(save))[0] - green)).toBeLessThanOrEqual(2);

  await save.getByRole("button", { name: "Save", exact: true }).click();
  await expect(permissions).toContainText(folder);
  await expect(permissions).not.toContainText("swap.cube");
  await permissions.getByRole("button", { name: "Allow" }).click();
  await expect(save).toContainText("Saved as sky.png.");
  const file = await request.get(`/api/file/raw?path=${encodeURIComponent(`${folder}/sky.png`)}`);
  const { channels } = await sharp(await file.body()).stats();
  expect(Math.abs(channels[0].mean - green)).toBeLessThanOrEqual(2);
  await page.locator(".editor-tab.active .editor-tab-close").click();
});

// Pragma's own file is only looked through: no Flow can name it.
test("a LUT Pragma ships is drawn live, and a pick links the space's copy of it", async ({ page, request }) => {
  const { flow, lut, save, colors } = await openLutFlow(page, request);
  const lutPath = async () => {
    const { graph } = (await (await request.get(`/api/file?path=${flow}`)).json()) as { graph: FlowGraph };
    return graph.nodes.find(({ id }) => id === "lut")?.config.lutPath as string | undefined;
  };
  const plain = await colors(save);
  // The one row it has, in Pragma's group, whether or not the space holds a copy.
  const pointAtIt = async () => {
    await lut.locator(".canvas-lut-picker").click();
    const photo = page.locator(".context-menu-item.has-submenu").filter({ hasText: "Photo" });
    await expect(photo).toHaveCount(1);
    await photo.hover();
    const row = photo.getByRole("menuitemradio").first();
    await row.hover();
    return row;
  };
  await pointAtIt();
  await expect.poll(() => colors(save)).not.toEqual(plain);
  const through = await colors(save);
  await page.keyboard.press("Escape");
  await expect.poll(() => colors(save)).toEqual(plain);
  expect(await lutPath()).toBeUndefined();

  await (await pointAtIt()).click();
  await expect.poll(lutPath).toMatch(/\/Photo\/[^/]+\.cube$/);
  await expect.poll(() => colors(save)).toEqual(through);
  const copy = await request.get(`/api/file/raw?path=${await lutPath()}`);
  expect("lut" in readLutFile(await copy.text())).toBe(true);

  // Lit once the page has listed the copy, still as Pragma's.
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(await pointAtIt()).toHaveAttribute("aria-checked", "true", { timeout: 500 });
  }).toPass();
  await page.keyboard.press("Escape");
  await page.locator(".editor-tab.active .editor-tab-close").click();
});

// The one card whose picture ends up on disk, drawn there from the original.
test("Save writes the picture its card shows, in full, under the next free name", async ({ page, request }) => {
  const [flow, folder] = [`save-${Date.now()}.flow.html`, `saved-${Date.now()}`];
  const photo = "projects/getting-started/images/sky.jpg";
  const graph = {
    nodes: [
      { id: "load", type: "loadImage", position: { x: 0, y: 0 }, config: { imagePath: photo } },
      { id: "invert", type: "invert", position: { x: 270, y: 0 }, config: {} },
      { id: "save", type: "saveImage", position: { x: 540, y: 0 }, config: { folderPath: folder, name: "sky" } },
    ],
    edges: [
      { id: "e1", source: "load", sourcePort: "image", target: "invert", targetPort: "media" },
      { id: "e2", source: "invert", sourcePort: "media", target: "save", targetPort: "image" },
    ],
    viewport: { x: 60, y: 90, zoom: 1 },
  };
  for (const data of [
    { parentPath: "", name: folder, type: "directory" },
    { parentPath: "", name: flow, type: "file", content: serializeFlowFile({ version: "1.0", name: "Save", graph }) },
  ]) {
    expect((await request.post("/api/space/create", { data })).ok()).toBe(true);
  }
  await page.goto("/");
  await (await treeRow(page, flow)).click();
  const card = cardOf(page, "save");
  const permissions = page.getByRole("dialog", { name: "Flow permissions" });
  const allow = () => permissions.getByRole("button", { name: "Allow" }).click();
  // Load Image asks for the photo as the Flow opens, and Save for its folder.
  await allow();
  const read = async (path: string) => {
    const file = await request.get(`/api/file/raw?path=${encodeURIComponent(path)}`);
    expect(file.ok()).toBe(true);
    return sharp(await file.body())
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
  };
  const source = await read(photo);
  const { width, height, channels } = source.info;
  const red = source.data[(Math.floor(height / 2) * width + Math.floor(width / 2)) * channels];
  const preview = async (expectedRed: number) => {
    await card.locator(".flow-card-picture").click();
    const picture = page.locator(".file-preview:visible .file-preview-frame > canvas");
    await expect(picture).toBeVisible();
    await expect.poll(async () => Math.abs((await middle(picture))[0] * 10 - expectedRed)).toBeLessThanOrEqual(6);
    await expect(permissions).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(picture).toBeHidden();
    await expect(card).not.toContainText("Saved as");
  };
  await preview(255 - red);
  await card.getByRole("button", { name: "Save", exact: true }).click();
  await expect(permissions).toContainText(folder);
  await allow();
  await expect(card).toContainText("Saved as sky.png.");
  // How far the file is from the photo, `inverted` or not, at its worst pixel.
  const apart = async (name: string, inverted: boolean) => {
    const { data, info } = await read(`${folder}/${name}`);
    expect([info.width, info.height]).toEqual([source.info.width, source.info.height]);
    let most = 0;
    for (const [at, value] of source.data.entries()) {
      most = Math.max(most, Math.abs(data[at] - (inverted ? 255 - value : value)));
    }
    return most;
  };
  expect(await apart("sky.png", true)).toBeLessThanOrEqual(1);

  // A setting reaches the card after it at once, and the next file.
  const invert = cardOf(page, "invert").getByRole("textbox", { name: "Invert" });
  await invert.fill("0");
  await invert.press("Enter");
  await expect(card).not.toContainText("Saved as");
  await preview(red);
  await card.getByRole("button", { name: "Save", exact: true }).click();
  await expect(card).toContainText("Saved as sky_001.png.");
  expect(await apart("sky_001.png", false)).toBeLessThanOrEqual(1);
  await page.locator(".editor-tab.active .editor-tab-close").click();
});
