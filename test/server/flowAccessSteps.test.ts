import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MockImageModelV4 } from "ai/test";
import sharp from "sharp";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import type { AdjustmentLayerLook } from "../../src/protocol/canvasFile.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { adjustMedia, throughLutFile } from "../../src/protocol/mediaSteps.ts";
import { fileMedia, inlineMedia, type Media } from "../../src/protocol/mediaValue.ts";
import type { FlowNodeInstance } from "../../src/protocol/types.ts";
import {
  type FlowDocument,
  FlowRequestError,
  performFlowGenerateImage,
  performFlowImage,
  readFlowDocument,
} from "../../src/server/flowAccess.ts";
import { grantCapability, revokeCapability } from "../../src/server/grants.ts";
import { type ImageProcessor, installImageProcessor, type PictureStack } from "../../src/server/imageProcessor.ts";
import { createSharpImageProcessor } from "../../src/server/sharpImageProcessor.ts";
import { avif } from "../support/avif.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";

// An image a run passes on with the steps nodes gave it: drawn in full, in
// one go, when something needs its pixels.

const WIDTH = 24;
const HEIGHT = 16;
const INVERT: AdjustmentLayerLook = { filter: "invert", amount: 100 };
const DARKEN: AdjustmentLayerLook = { filter: "brightness-contrast", brightness: 50, contrast: 100 };

const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const base64 = (data: Uint8Array) => Buffer.from(data).toString("base64");

let space: string;
let doc: FlowDocument;
// Colors that repeat nowhere, half of them see-through.
let colors: Buffer;
let photo: Buffer;

const put = (name: string, content: Uint8Array | string) => writeFileSync(path.join(space, name), content);
const file = (name: string, mediaType = "image/png"): Media =>
  fileMedia(`space:${name}`, sha256(readFileSync(path.join(space, name))), mediaType, { width: WIDTH, height: HEIGHT });
const through = (media: Media, ...looks: AdjustmentLayerLook[]) => looks.reduce(adjustMedia, media);
const pixels = (data: string) => sharp(Buffer.from(data, "base64")).ensureAlpha().raw().toBuffer();
// Each color but the alpha through `change`, halves up as a finished picture is.
const changed = (change: (value: number) => number) =>
  Buffer.from(colors.map((value, at) => (at % 4 === 3 ? value : Math.round(change(value)))));

async function refusal(promise: Promise<unknown>): Promise<{ status: number; message: string }> {
  const error = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (error instanceof FlowRequestError) return { status: error.status, message: error.message };
  throw error ?? new Error("It was allowed");
}

// Stands a processor in that lists what it is asked to draw.
function watchDrawing(over: Partial<ImageProcessor> = {}): PictureStack[] {
  const drawn: PictureStack[] = [];
  const real = createSharpImageProcessor();
  installImageProcessor({
    ...real,
    flatten: (stack, asked) => {
      drawn.push(stack);
      return real.flatten(stack, asked);
    },
    ...over,
  });
  onTestFinished(() => installImageProcessor(createSharpImageProcessor()));
  return drawn;
}

const LUT = ["LUT_3D_SIZE 2", "1 1 1", "0 1 1", "1 0 1", "0 0 1", "1 1 0", "0 1 0", "1 0 0", "0 0 0"].join("\n");

beforeEach(async () => {
  isolateConfig();
  space = tempSpace("pragma-access-steps-");
  colors = Buffer.from(
    Array.from({ length: WIDTH * HEIGHT * 4 }, (_, i) => (i % 4 === 3 ? (i % 8 === 3 ? 255 : 140) : (i * 37) % 256)),
  );
  const image = sharp(colors, { raw: { width: WIDTH, height: HEIGHT, channels: 4 } });
  photo = await image.clone().png().toBuffer();
  put("photo.png", photo);
  put("photo.jpg", await image.clone().jpeg().toBuffer());
  put("photo.webp", await image.clone().webp({ lossless: true }).toBuffer());
  put("frame.avif", await avif());
  put("invert.cube", LUT);
  put("curve.cube", "LUT_1D_SIZE 2\n0 0 0\n1 1 1\n");
  mkdirSync(path.join(space, "out"));
  const images = ["photo.png", "photo.jpg", "photo.webp", "frame.avif"];
  const luts = ["invert.cube", "curve.cube"];
  const nodes: FlowNodeInstance[] = [
    ...images.map((imagePath) => ({ id: imagePath, type: "loadImage", config: { imagePath } })),
    ...luts.map((lutPath) => ({ id: lutPath, type: "lut", config: { lutPath } })),
    { id: "still", type: "generateImage", config: { outputFolderPath: "out" } },
  ].map((node) => ({ ...node, position: { x: 0, y: 0 } }));
  put("a.flow.html", serializeFlowFile({ version: "1.0", name: "Steps", graph: { nodes, edges: [] } }));
  doc = await readFlowDocument(space, "flow", "a.flow.html");
  for (const { key } of doc.capabilities) await grantCapability(space, doc.subject, key);
});

describe("an image with steps", () => {
  it("is its source with each step applied in turn, its clear parts kept", async () => {
    const drawn = async (...looks: AdjustmentLayerLook[]) =>
      pixels((await performFlowImage(space, doc, through(file("photo.png"), ...looks))).data);
    expect(await drawn(INVERT)).toEqual(changed((value) => 255 - value));
    expect(await drawn(DARKEN, INVERT)).toEqual(changed((value) => 255 - value / 2));
    expect(await drawn(INVERT, DARKEN)).toEqual(changed((value) => (255 - value) / 2));
  });

  it("takes a picture no file holds the same way", async () => {
    const image = through(inlineMedia("image/png", base64(photo)), INVERT);
    expect(await pixels((await performFlowImage(space, doc, image)).data)).toEqual(changed((value) => 255 - value));
  });

  it.each([
    ["photo.png", "image/png", "image/png"],
    ["photo.jpg", "image/jpeg", "image/jpeg"],
    ["photo.webp", "image/webp", "image/webp"],
    ["frame.avif", "image/avif", "image/webp"],
  ])("goes on from %s as a file of its kind", async (name, mediaType, sent) => {
    const image = await performFlowImage(space, doc, through(file(name, mediaType), INVERT));
    expect(image.mediaType).toBe(sent);
    expect((await sharp(Buffer.from(image.data, "base64")).metadata()).format).toBe(sent.replace("image/", ""));
  });

  it("is drawn once however many steps it has, and once for all who ask for it", async () => {
    const drawn = watchDrawing();
    const ten = Array.from({ length: 5 }, () => [DARKEN, INVERT]).flat();
    const image = through(file("photo.png"), ...ten);
    await Promise.all([performFlowImage(space, doc, image), performFlowImage(space, doc, image)]);
    await performFlowImage(space, doc, image);
    expect(drawn).toHaveLength(1);
    expect(drawn[0].layers).toMatchObject([{ changes: { length: 10 } }]);
    await performFlowImage(space, doc, through(image, INVERT));
    expect(drawn).toHaveLength(2);
  });

  it("is tried again after a drawing that failed", async () => {
    let calls = 0;
    const real = createSharpImageProcessor();
    watchDrawing({
      flatten: (stack) => {
        calls++;
        return calls === 1 ? Promise.reject(new Error("It takes about 9 GB of memory to draw")) : real.flatten(stack);
      },
    });
    const image = through(file("photo.png"), INVERT);
    expect(await refusal(performFlowImage(space, doc, image))).toEqual({
      status: 400,
      message: '"/photo.png": It takes about 9 GB of memory to draw',
    });
    expect((await performFlowImage(space, doc, image)).mediaType).toBe("image/png");
  });

  it("is refused at more pixels than a canvas may have, naming its file", async () => {
    const drawn = watchDrawing({ measure: async () => ({ width: 20_000, height: 20_000 }) });
    expect(await refusal(performFlowImage(space, doc, through(file("photo.png"), INVERT)))).toEqual({
      status: 400,
      message: '"/photo.png": At 20000 × 20000 pixels it is too large to change',
    });
    expect(drawn).toEqual([]);
  });

  // Whoever drew it before may have had a permission this Flow has lost.
  it("still needs the permission for its file once drawn", async () => {
    const image = through(file("photo.png"), INVERT);
    await performFlowImage(space, doc, image);
    await revokeCapability(space, doc.subject, "readFile:space:photo.png");
    expect((await refusal(performFlowImage(space, doc, image))).status).toBe(403);
  });
});

describe("an image through a LUT file", () => {
  const cube = (name: string) => file(name, "text/plain");

  it("is looked up in the file's table", async () => {
    const image = throughLutFile(file("photo.png"), cube("invert.cube"));
    expect(await pixels((await performFlowImage(space, doc, image)).data)).toEqual(changed((value) => 255 - value));
  });

  it("needs the file as it was read, and the permission to read it", async () => {
    const image = throughLutFile(file("photo.png"), cube("invert.cube"));
    put("invert.cube", `# warmer\n${LUT}`);
    expect((await refusal(performFlowImage(space, doc, image))).message).toBe(
      '"/invert.cube" changed after the Flow read it. Run again to use the new version',
    );
    put("invert.cube", LUT);
    await revokeCapability(space, doc.subject, "readFile:space:invert.cube");
    expect((await refusal(performFlowImage(space, doc, image))).status).toBe(403);
  });

  it("says which file isn't a LUT it can apply", async () => {
    const curve = await refusal(performFlowImage(space, doc, throughLutFile(file("photo.png"), cube("curve.cube"))));
    expect(curve).toEqual({
      status: 400,
      message: `"/curve.cube": This is a 1D LUT, which Pragma can't apply yet.`,
    });
    const swapped = throughLutFile(cube("invert.cube"), file("photo.png"));
    expect((await refusal(performFlowImage(space, doc, swapped))).message).toContain('"/invert.cube"');
  });
});

describe("a paid result made from an image with steps", () => {
  const response = { timestamp: new Date(), modelId: "m", headers: undefined };

  it("is named by the image's id, and found again with nothing drawn", async () => {
    const made = new Uint8Array(await sharp(photo).resize(1, 1).png().toBuffer());
    const sent: unknown[] = [];
    const generate = (image: Media) =>
      performFlowGenerateImage(
        space,
        doc,
        { folder: "out", prompt: "The same, at dusk", references: [{ pin: 1, image }], take: "newest" },
        undefined,
        () => ({
          model: new MockImageModelV4({
            doGenerate: async ({ files }) => {
              sent.push(files);
              return { images: [made], warnings: [], response };
            },
          }),
          providerId: "test",
          modelId: "m",
        }),
      );
    const image = through(file("photo.jpg", "image/jpeg"), INVERT);
    const drawn = watchDrawing();
    const first = await generate(image);
    const covers = { model: "test/m", prompt: "The same, at dusk", references: [image.id], aspectRatio: "", seed: "" };
    expect(first.path).toBe(`out/_${sha256(JSON.stringify(covers)).slice(0, 12)}_0001.png`);
    expect(sent).toMatchObject([[{ mediaType: "image/jpeg" }]]);
    expect(drawn).toHaveLength(1);

    const again = watchDrawing();
    expect(await generate(image)).toMatchObject({ path: first.path, reused: true });
    expect([sent.length, again.length]).toEqual([1, 0]);
  });
});
