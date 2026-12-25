import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import type { CanvasFillRequestBody, CanvasFillResponse, ErrorBody } from "../../src/protocol/api.ts";
import { type CanvasImageLayer, type CanvasLayer, newCanvasHtml } from "../../src/protocol/canvasFile.ts";
import { spaceIdOf } from "../../src/server/generationLog.ts";
import { generationStore } from "../../src/server/generationStore.ts";
import { listImageModels } from "../../src/server/mediaModels.ts";
import { createSpaceApiRoutes, type SpaceApp } from "../../src/server/routes.ts";
import { revisionOf } from "../../src/server/spaceFiles.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";

// Generative fill through its route: what leaves for the model and what comes
// back for the layer. The provider's API is a stand-in, so the whole request
// is read as it would be sent.

const PATH = "poster.canvas.html";
const SIZE = { width: 800, height: 600 };
const RED = [220, 30, 30, 255];

interface SentPart {
  type: string;
  data?: string;
  text?: string;
  annotations?: { reference_type?: string }[];
}

let space: string;
let app: SpaceApp;
let calls: { url: string; content: SentPart[]; body: Record<string, unknown> }[];
let answer: (base: Buffer) => Promise<Response>;

const put = async (relative: string, content: string | Buffer) => {
  const absolute = path.join(space, ...relative.split("/"));
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
};

const solid = (background: string, size = SIZE) =>
  sharp({ create: { ...size, channels: 4, background } })
    .png()
    .toBuffer();

const image = (src: string, fields: Partial<CanvasImageLayer> = {}): CanvasImageLayer => ({
  name: src,
  src,
  x: 0,
  y: 0,
  opacity: 1,
  ...fields,
});

async function canvas(layers: CanvasLayer[], extra: { visibility?: string } = {}): Promise<string> {
  const metadata = extra.visibility ? [{ key: "visibility", values: [extra.visibility] }] : [];
  const html = newCanvasHtml({ ...SIZE, layers, metadata }, PATH);
  await put(PATH, html);
  return revisionOf(html);
}

const fill = (body: Partial<CanvasFillRequestBody> & { revision: string }) =>
  app.request("/api/canvas/fill", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      path: PATH,
      area: { kind: "rectangle", x: 300, y: 200, width: 100, height: 80 },
      above: [0],
      prompt: "a red door",
      ...body,
    }),
  });

const made = (data: Buffer) =>
  Response.json({
    status: "completed",
    steps: [
      { type: "model_output", content: [{ type: "image", mime_type: "image/png", data: data.toString("base64") }] },
    ],
  });

const bytes = (part: SentPart | undefined) => Buffer.from(part?.data ?? "", "base64");
const partOf = (role: string) =>
  calls[0].content.find((part) => part.annotations?.some((each) => each.reference_type === role));

async function pixelOf(picture: Buffer, x: number, y: number): Promise<number[]> {
  const { data, info } = await sharp(picture)
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const at = (y * info.width + x) * 4;
  return [...data.subarray(at, at + 4)];
}

beforeEach(() => {
  isolateConfig();
  space = tempSpace("pragma-canvas-fill-");
  saveGlobalConfig({
    ...loadGlobalConfig(),
    modelProviders: [
      {
        id: "gemini",
        kind: "google",
        label: "Gemini",
        imageModels: ["gemini-nano-banana-3", "gemini-2.5-flash-image"],
      },
      { id: "router", kind: "openai", baseURL: "http://127.0.0.1:9/v1", imageModels: ["gemini-nano-banana-3"] },
    ],
    defaultImageModel: "gemini/gemini-nano-banana-3",
  });
  vi.stubEnv("GEMINI_API_KEY", "test-key");
  app = createSpaceApiRoutes(space, undefined, { ownMachine: true });
  calls = [];
  answer = async (base) => {
    const { width = 0, height = 0 } = await sharp(base).metadata();
    return made(await solid(`rgb(${RED.slice(0, 3).join(",")})`, { width, height }));
  };
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const [turn] = body.input as { content: SentPart[] }[];
    calls.push({ url: String(url), content: turn.content, body });
    return answer(bytes(partOf("base_image")));
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("a canvas fill", () => {
  it("sends the picture beneath and a mask of its size, and answers with a layer's picture", async () => {
    await put("blue.png", await solid("blue"));
    const response = await fill({ revision: await canvas([image("blue.png")]) });
    expect(response.status).toBe(200);
    const { data, mask: shown, place, warnings } = (await response.json()) as CanvasFillResponse;

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
    expect(calls[0].body).toMatchObject({ model: "gemini-nano-banana-3", store: false });
    // The mask is named in the words too, which a model may need to heed it.
    const text = calls[0].content.find((part) => part.type === "text")?.text;
    expect(text).toMatch(/^a red door\n\n.*masked area/);
    const [base, mask] = [bytes(partOf("base_image")), bytes(partOf("mask"))];
    expect(await sharp(base).metadata()).toMatchObject({ ...SIZE, format: "png", channels: 3 });
    expect(await sharp(mask).metadata()).toMatchObject({ ...SIZE, format: "png", channels: 1 });
    expect(await pixelOf(base, 350, 240)).toEqual([0, 0, 255, 255]);
    expect(await pixelOf(mask, 350, 240)).toEqual([255, 255, 255, 255]);
    expect(await pixelOf(mask, 290, 240)).toEqual([0, 0, 0, 255]);

    const layer = Buffer.from(data, "base64");
    expect(await sharp(layer).metadata()).toMatchObject({ width: place.width, height: place.height });
    expect(place.x).toBeLessThan(300);
    expect(place.x + place.width).toBeGreaterThan(400);
    expect(await pixelOf(layer, 350 - place.x, 240 - place.y)).toEqual(RED);
    expect((await pixelOf(layer, 0, Math.floor(place.height / 2)))[3]).toBeLessThan(10);
    expect(warnings).toEqual([]);
    // All of the area is new, so the layer needs no mask.
    expect(shown).toBeUndefined();
  });

  it("answers with a mask of the layer's size that shows only what the model changed", async () => {
    await put("blue.png", await solid("blue"));
    const door = { left: 330, top: 220, width: 40, height: 40 };
    answer = async (base) => {
      const [input, ground] = [await solid(`rgb(${RED.slice(0, 3).join(",")})`, door), await sharp(base).toBuffer()];
      return made(
        await sharp(ground)
          .composite([{ input, ...door }])
          .png()
          .toBuffer(),
      );
    };
    const response = await fill({ revision: await canvas([image("blue.png")]) });
    const { data, mask, place } = (await response.json()) as CanvasFillResponse;
    const picture = Buffer.from(mask ?? "", "base64");
    const { width, height } = await sharp(Buffer.from(data, "base64")).metadata();
    expect(await sharp(picture).metadata()).toMatchObject({ width, height, format: "png", channels: 1 });
    const shownAt = async (x: number, y: number) => (await pixelOf(picture, x - place.x, y - place.y))[0];
    expect(await shownAt(350, 240)).toBe(255);
    expect(await shownAt(310, 210)).toBe(0);
    // The layer keeps all of what was made, for the mask to be changed later.
    expect(await pixelOf(Buffer.from(data, "base64"), 310 - place.x, 210 - place.y)).toEqual([0, 0, 255, 255]);
  });

  it("sends only what lies beneath the new layer, without its group's own look", async () => {
    await put("blue.png", await solid("blue"));
    await put("green.png", await solid("lime"));
    const layers: CanvasLayer[] = [
      { kind: "adjustment", name: "Grade", opacity: 1, filter: "invert", amount: 100 },
      {
        kind: "group",
        name: "Inside",
        opacity: 0.5,
        isolation: "isolate",
        layers: [image("green.png"), image("blue.png")],
      },
    ];
    const revision = await canvas(layers);
    await fill({ revision, above: [1, 0] });
    expect(await pixelOf(bytes(partOf("base_image")), 10, 10)).toEqual([0, 255, 0, 255]);
    calls = [];
    await fill({ revision, above: [1, 1] });
    expect(await pixelOf(bytes(partOf("base_image")), 10, 10)).toEqual([0, 0, 255, 255]);
    calls = [];
    expect((await fill({ revision, above: [0, 1] })).status).toBe(409);
    expect(calls).toHaveLength(0);
  });

  it("sends gray for a clear canvas and brings none of it back", async () => {
    const response = await fill({ revision: await canvas([]) });
    expect(await pixelOf(bytes(partOf("base_image")), 10, 10)).toEqual([128, 128, 128, 255]);
    const { place } = (await response.json()) as CanvasFillResponse;
    expect(place).toEqual({ x: 300, y: 200, width: 100, height: 80 });
  });

  it("sends reference images after the picture and its mask, unmarked", async () => {
    await put("door.png", await solid("orange", { width: 20, height: 20 }));
    const revision = await canvas([]);
    await fill({ revision, references: ["door.png"] });
    const pictures = calls[0].content.filter((part) => part.type === "image");
    expect(pictures.map((part) => part.annotations?.[0]?.reference_type)).toEqual(["base_image", "mask", undefined]);
    const missing = await fill({ revision, references: ["gone.png"] });
    expect(missing.status).toBe(400);
    expect(await missing.text()).toBe("There is no image at `gone.png`.");
  });

  it("refuses a private canvas, one that changed and an area off it, sending nothing", async () => {
    const revision = await canvas([]);
    const changed = await fill({ revision: "another" });
    expect([changed.status, await changed.text()]).toEqual([409, "The canvas changed. Try again."]);
    const off = await fill({ revision, area: { kind: "rectangle", x: 900, y: 0, width: 50, height: 50 } });
    expect([off.status, await off.text()]).toEqual([400, "The selection is outside the canvas."]);
    const priv = await fill({ revision: await canvas([], { visibility: "private" }) });
    expect(priv.status).toBe(403);
    expect(await priv.text()).toContain("private");
    expect(calls).toHaveLength(0);
  });

  it("refuses a model that takes no mask, or one its provider can't be sent a mask for", async () => {
    const revision = await canvas([]);
    for (const model of ["gemini/gemini-2.5-flash-image", "router/gemini-nano-banana-3"]) {
      const response = await fill({ revision, model });
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("can't fill part of a picture");
    }
    expect(calls).toHaveLength(0);
    const { models } = await listImageModels();
    expect(models.filter((model) => model.fills).map((model) => model.id)).toEqual(["gemini/gemini-nano-banana-3"]);
  });

  it("passes on the model's own words when it makes no picture, and logs the call", async () => {
    answer = async () =>
      Response.json({
        status: "completed",
        steps: [{ type: "model_output", content: [{ type: "text", text: "I can't help with that." }] }],
      });
    const response = await fill({ revision: await canvas([]) });
    expect([response.status, await response.text()]).toEqual([
      502,
      "The model returned no picture: I can't help with that.",
    ]);
    const lines = await generationStore().read(spaceIdOf(space) ?? "", 0);
    expect(lines.at(-1)).toMatchObject({
      media: "image",
      model: "gemini/gemini-nano-banana-3",
      prompt: "a red door",
      files: [PATH],
      outcome: "failed",
    });
  });

  it("asks for a setting when no key is set", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    const response = await fill({ revision: await canvas([]) });
    expect(((await response.json()) as ErrorBody).need).toEqual({ kind: "providerKey", provider: "gemini" });
    expect(calls).toHaveLength(0);
  });
});
