import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MockImageModelV4, MockVideoModelV4 } from "ai/test";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import type { GenerateImageRequestBody, GenerateVideoRequestBody } from "../../src/protocol/api.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { fileMedia, inlineMedia, type Media } from "../../src/protocol/mediaValue.ts";
import {
  type FlowDocument,
  performFlowFindImage,
  performFlowFindVideo,
  performFlowGenerateImage,
  performFlowGenerateVideo,
  readFlowDocument,
} from "../../src/server/flowAccess.ts";
import { grantCapability } from "../../src/server/grants.ts";
import { inlinePicture } from "../../src/server/imageProcessor.ts";
import { createJobRunner, type JobRunner } from "../../src/server/jobRunner.ts";
import { avif } from "../support/avif.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";
import { memoryJobStore } from "../support/memoryJobStore.ts";

// A result is found again by its name, and the name counts a picture by the
// digest of the bytes the model was sent. The names here are worked out by
// that rule alone, never asked of the code under test: one counted another
// way would leave every result already paid for unfound, and pay again.

const PROMPT = "A kite over the bay";
const IMAGE_FOLDER = "art";
const CLIP_FOLDER = "clips";
const PNG = await sharp({ create: { width: 24, height: 16, channels: 3, background: "#e3ff39" } })
  .png()
  .toBuffer();
const AVIF = await avif();
const MP4 = Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);

const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const named = (inputs: Record<string, unknown>) => sha256(JSON.stringify(inputs)).slice(0, 12);

let space: string;
let flow: FlowDocument;
let runner: JobRunner;
let paidFor: number;

const pay = (): never => {
  paidFor++;
  throw new Error("The model was called");
};
const imageModel = () => ({
  model: new MockImageModelV4({ doGenerate: async () => pay() }),
  providerId: "test",
  modelId: "m",
});

beforeEach(async () => {
  isolateConfig();
  space = tempSpace("pragma-paid-results-");
  paidFor = 0;
  for (const folder of [IMAGE_FOLDER, CLIP_FOLDER]) mkdirSync(path.join(space, folder));
  writeFileSync(path.join(space, "photo.png"), PNG);
  writeFileSync(path.join(space, "photo.avif"), AVIF);
  const nodes = [
    { id: "png", type: "loadImage", config: { imagePath: "photo.png" } },
    { id: "avif", type: "loadImage", config: { imagePath: "photo.avif" } },
    { id: "still", type: "generateImage", config: { outputFolderPath: IMAGE_FOLDER } },
    { id: "clip", type: "generateVideo", config: { outputFolderPath: CLIP_FOLDER } },
  ].map((node) => ({ ...node, position: { x: 0, y: 0 } }));
  const file = serializeFlowFile({ version: "1.0", name: "Paid", graph: { nodes, edges: [] } });
  writeFileSync(path.join(space, "paid.flow.html"), file);
  flow = await readFlowDocument(space, "flow", "paid.flow.html");
  for (const { key } of flow.capabilities) await grantCapability(space, flow.subject, key);
  runner = createJobRunner({
    store: () => memoryJobStore(new Map()),
    resolve: () => ({
      model: new MockVideoModelV4({ doStart: async () => pay(), doStatus: async () => pay() }),
      providerId: "test",
      modelId: "m",
    }),
    resolveImage: imageModel,
    sleep: async () => {},
    now: Date.now,
    spaceRoot: () => space,
    keepChatImage: async () => pay(),
  });
});

const ofFile = (name: string, mediaType: string, data: Uint8Array): Media =>
  fileMedia(`space:${name}`, sha256(data), mediaType);

// Each picture as a run passes it on, and the bytes the model was sent of it.
const PICTURES: [string, Media, () => Promise<Uint8Array>][] = [
  ["a PNG", ofFile("photo.png", "image/png", PNG), async () => PNG],
  [
    "an AVIF",
    ofFile("photo.avif", "image/avif", AVIF),
    async () => (await inlinePicture({ mediaType: "image/avif", data: AVIF })).data,
  ],
  ["a picked picture", inlineMedia("image/png", PNG.toString("base64")), async () => PNG],
];

describe.each(PICTURES)("a result made of %s", (_name, picture, sentBytes) => {
  let sent: string;
  beforeEach(async () => {
    sent = sha256(await sentBytes());
  });

  it("is found again with it as an image's reference", async () => {
    const digest = named({ model: "test/m", prompt: PROMPT, references: [sent], aspectRatio: "", seed: "" });
    const result = `${IMAGE_FOLDER}/kite_${digest}_0001.png`;
    writeFileSync(path.join(space, result), PNG);
    const body: GenerateImageRequestBody = {
      folder: IMAGE_FOLDER,
      prompt: PROMPT,
      references: [{ pin: 1, image: picture }],
      take: "newest",
    };
    const found = { path: result, take: 1, reused: true };
    expect(await performFlowGenerateImage(space, flow, body, undefined, imageModel)).toMatchObject(found);
    expect(await performFlowFindImage(space, flow, body, imageModel)).toMatchObject(found);
    expect(paidFor).toBe(0);
    expect(readdirSync(path.join(space, IMAGE_FOLDER))).toEqual([path.basename(result)]);
  });

  it.each<[string, Partial<GenerateVideoRequestBody>, (sent: string) => Record<string, unknown>]>([
    [
      "a clip's reference",
      { references: [{ pin: 1, image: picture }] },
      (digest) => ({ startFrame: "", endFrame: "", references: [digest] }),
    ],
    ["its start frame", { startFrame: picture }, (digest) => ({ startFrame: digest, endFrame: "" })],
    ["its end frame", { endFrame: picture }, (digest) => ({ startFrame: "", endFrame: digest })],
  ])("is found again with it as %s", async (_use, given, counted) => {
    const digest = named({ model: "test/m", prompt: PROMPT, ...counted(sent), aspectRatio: "", duration: "" });
    const result = `${CLIP_FOLDER}/kite_${digest}_0001.mp4`;
    writeFileSync(path.join(space, result), MP4);
    const body: GenerateVideoRequestBody = { folder: CLIP_FOLDER, prompt: PROMPT, take: "newest", ...given };
    const found = { path: result, take: 1, reused: true };
    expect(await performFlowGenerateVideo(space, flow, body, undefined, runner)).toMatchObject(found);
    expect(await performFlowFindVideo(space, flow, body, runner)).toMatchObject(found);
    expect(paidFor).toBe(0);
    expect(readdirSync(path.join(space, CLIP_FOLDER))).toEqual([path.basename(result)]);
  });
});

// The pictures above are what they say.
it("sends an AVIF on as a WebP and a PNG as it is", async () => {
  const [, , webp] = PICTURES[1];
  expect((await sharp(await webp()).metadata()).format).toBe("webp");
  expect(readFileSync(path.join(space, "photo.png"))).toEqual(PNG);
});
