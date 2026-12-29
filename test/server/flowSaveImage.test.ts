import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import type { FlowSaveImageRequestBody } from "../../src/protocol/api.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { adjustMedia } from "../../src/protocol/mediaSteps.ts";
import { fileMedia, inlineMedia, type Media, type MediaGraph } from "../../src/protocol/mediaValue.ts";
import type { FlowGraph } from "../../src/protocol/types.ts";
import {
  type FlowDocument,
  FlowRequestError,
  performFlowSaveImage,
  readFlowDocument,
} from "../../src/server/flowAccess.ts";
import { grantCapability, revokeCapability } from "../../src/server/grants.ts";
import { installImageProcessor } from "../../src/server/imageProcessor.ts";
import { PathAccessError } from "../../src/server/rootedFiles.ts";
import { createSpaceApiRoutes } from "../../src/server/routes.ts";
import { createSharpImageProcessor } from "../../src/server/sharpImageProcessor.ts";
import { avif, decoded } from "../support/avif.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";

// The host's half of Save Image: the permission, the name a folder leaves it,
// and the bytes.

const FLOW = "a.flow.html";
const WRITE = "writeDocument:space:out";
let space: string;
let doc: FlowDocument;
let photo: Buffer;

const at = (...names: string[]) => path.join(space, ...names);
const put = (name: string, content: Uint8Array | string = "old") => writeFileSync(at(name), content);
const listed = (folder = "out") => readdirSync(at(folder)).sort();
const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const fileImage = (name: string, mediaType = "image/png"): Media =>
  fileMedia(`space:${name}`, sha256(readFileSync(at(name))), mediaType);
const sent = ({ id, parts, files }: MediaGraph): MediaGraph => ({ id, parts, files });
const graphOf = (config: Record<string, unknown> = {}): FlowGraph => ({
  nodes: [
    ...["photo.png", "photo.jpg", "frame.avif"].map((imagePath) => ({
      id: imagePath,
      type: "loadImage",
      config: { imagePath },
    })),
    { id: "save", type: "saveImage", config: { folderPath: "out", name: "image", ...config } },
  ].map((node) => ({ ...node, position: { x: 0, y: 0 } })),
  edges: [],
});

type Asked = Omit<FlowSaveImageRequestBody, "kind" | "path">;
const save = (fields: Partial<Asked> = {}, flow = doc) =>
  performFlowSaveImage(space, flow, {
    targetPath: "space:out/image.png",
    image: sent(fileImage("photo.png")),
    type: "png",
    ifNameTaken: "increment",
    ...fields,
  });

async function refusal(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(error instanceof FlowRequestError || error instanceof PathAccessError))
    throw error ?? new Error("It was allowed");
  return `${error.status}: ${error.message}`;
}

beforeEach(async () => {
  isolateConfig();
  space = tempSpace("pragma-save-image-");
  const image = sharp({
    create: { width: 6, height: 4, channels: 4, background: { r: 200, g: 40, b: 90, alpha: 0.5 } },
  });
  photo = await image.clone().png().toBuffer();
  put("photo.png", photo);
  put("photo.jpg", await image.clone().jpeg({ quality: 100 }).toBuffer());
  put("frame.avif", await avif());
  mkdirSync(at("out"));
  put(FLOW, serializeFlowFile({ version: "1.0", name: "Saves", graph: graphOf() }));
  doc = await readFlowDocument(space, "flow", FLOW);
  for (const { key } of doc.capabilities) await grantCapability(space, doc.subject, key);
});

describe("the name a saved image gets", () => {
  it("is the one asked for, then one past the highest number, whatever the image's type", async () => {
    expect(await save()).toEqual({ path: "out/image.png", kept: false });
    expect(await save()).toEqual({ path: "out/image_001.png", kept: false });
    // A tree shows no extension, so another type's name counts too.
    put("out/Image_007.webp");
    expect(await save()).toEqual({ path: "out/image_008.png", kept: false });
    expect(await save({ type: "jpeg", targetPath: "space:out/image.jpg" })).toMatchObject({
      path: "out/image_009.jpg",
    });
    // Neither a note nor a table by that name is an image.
    put("out/image_500.md");
    expect(await save()).toMatchObject({ path: "out/image_010.png" });
  });

  it("is a different one for saves at the same moment", async () => {
    const answers = await Promise.all([save(), save(), save(), save()]);
    expect(answers.map(({ path }) => path).sort()).toEqual(listed().map((name) => `out/${name}`));
    expect(listed()).toEqual(["image.png", "image_001.png", "image_002.png", "image_003.png"]);
  });

  it("is the old file's when overwriting, which goes to the Trash first", async () => {
    put("out/Image.PNG", "old");
    expect(await save({ ifNameTaken: "overwrite" })).toEqual({ path: "out/Image.PNG", kept: false });
    expect(readFileSync(at("out/Image.PNG"))).toEqual(photo);
    expect(listed()).toEqual(["Image.PNG"]);
    expect(readFileSync(at(".trash/Image.PNG"), "utf8")).toBe("old");
    expect(await save({ ifNameTaken: "overwrite", targetPath: "space:out/new.png" })).toMatchObject({
      path: "out/new.png",
    });
  });

  it("follows the Move to trash setting when overwriting", async () => {
    saveGlobalConfig({ ...loadGlobalConfig(), moveToTrash: false });
    put("out/image.png", "old");
    await save({ ifNameTaken: "overwrite" });
    expect(readFileSync(at("out/image.png"))).toEqual(photo);
    expect(existsSync(at(".trash"))).toBe(false);
  });

  it("is the existing file's when skipping, with nothing drawn and nothing written", async () => {
    const flatten = vi.fn();
    installImageProcessor({ ...createSharpImageProcessor(), flatten });
    onTestFinished(() => installImageProcessor(createSharpImageProcessor()));
    put("out/image.png", "old");
    const image = sent(adjustMedia(fileImage("photo.png"), { filter: "sepia", amount: 100 }));
    expect(await save({ ifNameTaken: "skip", image })).toEqual({ path: "out/image.png", kept: true });
    expect(readFileSync(at("out/image.png"), "utf8")).toBe("old");
    expect(flatten).not.toHaveBeenCalled();
  });

  it("is refused where it must be new, before anything is drawn", async () => {
    put("out/IMAGE.png", "old");
    expect(await refusal(save({ ifNameTaken: "error" }))).toBe('400: There is already a file named "IMAGE.png"');
    expect(await save({ ifNameTaken: "error", targetPath: "space:out/other.png" })).toMatchObject({ kept: false });
    expect(readFileSync(at("out/IMAGE.png"), "utf8")).toBe("old");
  });

  it("never replaces, keeps or follows what isn't a file", async () => {
    mkdirSync(at("out/image.png"));
    for (const ifNameTaken of ["overwrite", "skip", "error"] as const) {
      expect(await refusal(save({ ifNameTaken }))).toBe('400: "image.png" is a folder');
    }
    expect(await save()).toMatchObject({ path: "out/image_001.png" });
    symlinkSync(at("photo.png"), at("out/link.png"));
    for (const ifNameTaken of ["overwrite", "skip"] as const) {
      expect(await refusal(save({ ifNameTaken, targetPath: "space:out/link.png" }))).toContain("is a symbolic link");
    }
    expect(readFileSync(at("photo.png"))).toEqual(photo);
  });
});

describe("a saved image", () => {
  it("is a PNG byte for byte where it was one, and an edited one drawn in full", async () => {
    await save();
    expect(readFileSync(at("out/image.png"))).toEqual(photo);
    await save({ image: sent(adjustMedia(fileImage("photo.png"), { filter: "invert", amount: 100 })) });
    const { data, info } = await sharp(at("out/image_001.png")).raw().toBuffer({ resolveWithObject: true });
    expect(info).toMatchObject({ width: 6, height: 4, channels: 4 });
    expect([...data.subarray(0, 4)]).toEqual([55, 215, 165, 128]);
  });

  it("is encoded as the type asked for, at its quality, its clear parts white in a JPEG", async () => {
    const noisy = sharp(Buffer.from(Array.from({ length: 64 * 64 * 3 }, (_, i) => (i * 7919) % 256)), {
      raw: { width: 64, height: 64, channels: 3 },
    });
    const image = sent(inlineMedia("image/png", (await noisy.png().toBuffer()).toString("base64")));
    const size = async (type: "jpeg" | "webp", quality: number) => {
      const targetPath = `space:out/${type}${quality}.${type === "jpeg" ? "jpg" : "webp"}`;
      const { path: saved } = await save({ image, type, quality, targetPath });
      const data = readFileSync(at(saved));
      expect((await decoded(data)).format).toBe(type);
      return data.byteLength;
    };
    for (const type of ["jpeg", "webp"] as const) expect(await size(type, 20)).toBeLessThan(await size(type, 95));

    await save({ type: "jpeg", quality: 100, targetPath: "space:out/photo.jpg" });
    const [red, green, blue] = await sharp(at("out/photo.jpg")).raw().toBuffer();
    // Half of 200, 40, 90 over white.
    for (const [value, expected] of [
      [red, 228],
      [green, 148],
      [blue, 173],
    ]) {
      expect(Math.abs(value - expected)).toBeLessThan(4);
    }
  });

  it("comes from any image the Flow reads, an AVIF included", async () => {
    await save({ image: sent(fileImage("frame.avif", "image/avif")), targetPath: "space:out/frame.png" });
    expect(await decoded(readFileSync(at("out/frame.png")))).toEqual({ format: "png", width: 40, height: 30 });
  });

  it("is refused at a size its type can't hold, saying which can", async () => {
    const long = sharp({ create: { width: 20_000, height: 1, channels: 3, background: "#123456" } });
    const image = sent(inlineMedia("image/png", (await long.png().toBuffer()).toString("base64")));
    expect(await refusal(save({ image, type: "webp", targetPath: "space:out/long.webp" }))).toBe(
      "400: A side of a WebP image can't be over 16,383 pixels, and this image is 20000 × 1. Save it as a PNG instead.",
    );
    expect(await save({ image, targetPath: "space:out/long.png" })).toMatchObject({ path: "out/long.png" });
    expect(listed()).toEqual(["long.png"]);
  });

  it("is never made from a file that changed since the Flow read it, or that it may not read now", async () => {
    const image = sent(adjustMedia(fileImage("photo.png"), { filter: "sepia", amount: 100 }));
    await revokeCapability(space, doc.subject, "readFile:space:photo.png");
    expect(await refusal(save({ image }))).toContain("403:");
    await grantCapability(space, doc.subject, "readFile:space:photo.png");
    put("photo.png", readFileSync(at("photo.jpg")));
    expect(await refusal(save({ image }))).toBe(
      '400: "/photo.png" changed after the Flow read it. Run again to use the new version',
    );
    expect(listed()).toEqual([]);
  });
});

describe("where an image is saved", () => {
  it("is a folder the Flow declares and may write in", async () => {
    expect(await refusal(save({ targetPath: "space:elsewhere/image.png" }))).toContain(
      "400: This flow doesn't declare",
    );
    await revokeCapability(space, doc.subject, WRITE);
    expect(await refusal(save())).toContain("403:");
    expect(listed()).toEqual([]);
  });

  it("is never made: a folder that is gone is said to be", async () => {
    renameSync(at("out"), at("away"));
    expect(await refusal(save())).toBe(`400: "/out/" isn't a folder`);
    expect(existsSync(at("out"))).toBe(false);
  });

  it("is under a name the type owns", async () => {
    expect(await refusal(save({ targetPath: "space:out/notes.md" }))).toContain("isn't a name for a .png file");
    expect(await refusal(save({ type: "jpeg", targetPath: "space:out/image.png" }))).toContain("a .jpg file");
  });

  it("may be the space's own folder", async () => {
    put("b.flow.html", serializeFlowFile({ version: "1.0", name: "Root", graph: graphOf({ folderPath: "/" }) }));
    const root = await readFlowDocument(space, "flow", "b.flow.html");
    for (const { key } of root.capabilities) await grantCapability(space, root.subject, key);
    expect(await save({ targetPath: "space:image.png" }, root)).toEqual({ path: "image.png", kept: false });
    expect(await save({ targetPath: "space:photo.png" }, root)).toEqual({ path: "photo_001.png", kept: false });
  });
});

describe("saving over HTTP", () => {
  const post = (route: string, fields: Record<string, unknown>) =>
    createSpaceApiRoutes(space, undefined, { ownMachine: true }).request(`/api/flow/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "flow", path: FLOW, ...fields }),
    });
  const asked = () => ({
    targetPath: "space:out/image.jpg",
    image: sent(fileImage("photo.png")),
    type: "jpeg",
    quality: 80,
    ifNameTaken: "increment",
  });

  it("answers where the image is, and says what it wrote", async () => {
    const response = await post("save-image", asked());
    expect(await response.json()).toEqual({ path: "out/image.jpg", kept: false });
    expect(JSON.parse(decodeURIComponent(response.headers.get("X-Pragma-Written") ?? ""))).toEqual(["out/image.jpg"]);
  });

  it.each([
    ["type", { type: "tiff" }],
    ["type", { type: "exr", quality: undefined, targetPath: "space:out/image.exr" }],
    ["quality", { quality: 0 }],
    ["quality", { quality: "80" }],
    ["quality", { type: "png", targetPath: "space:out/image.png" }],
    ["ifNameTaken", { ifNameTaken: "ask" }],
    ["targetPath", { targetPath: 3 }],
    ["isn't an image", { image: { id: "x", parts: {}, files: [] } }],
  ])("refuses a request with a wrong %s", async (word, fields) => {
    const response = await post("save-image", { ...asked(), ...fields });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain(word);
    expect(listed()).toEqual([]);
  });

  it("checks a typed name that must be new with the run's dependencies, dated by the run's clock", async () => {
    // A Flow changed outside Pragma asks for its permissions again.
    const rewrite = async (ifNameTaken: string) => {
      const graph = graphOf({ name: "shot {{$date}}", ifNameTaken });
      put(FLOW, serializeFlowFile({ version: "1.0", name: "Saves", graph }));
      expect((await post("grant", { capabilityKey: WRITE })).status).toBe(204);
    };
    await rewrite("error");
    const problems = async (fields: Record<string, unknown>) =>
      (await post("dependencies", { nodeIds: ["save"], ...fields })).json();
    const now = "2026-12-28T09:05:00+01:00";
    expect(await problems({ now })).toEqual([]);
    put("out/Shot 2026-12-28.png");
    const taken = [{ nodeId: "save", message: 'There is already a file named "Shot 2026-12-28.png"' }];
    expect(await problems({ now })).toEqual(taken);
    expect(await problems({ now: "2026-12-29T00:00:01+01:00" })).toEqual([]);
    expect((await post("dependencies", { nodeIds: ["save"], now: "today" })).status).toBe(400);

    // The other choices have something to do with a taken name.
    await rewrite("skip");
    expect(await problems({ now })).toEqual([]);
  });
});
