import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { MockImageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadGlobalConfig } from "../../src/config/loadConfig.ts";
import type { GenerateImageRequestBody } from "../../src/protocol/api.ts";
import type { ImageCallOptions, ProviderImageJobs } from "../../src/protocol/imageGeneration.ts";
import { grantCapability } from "../../src/server/grants.ts";
import { createJobRunner } from "../../src/server/jobRunner.ts";
import type { JobRecord } from "../../src/server/jobs.ts";
import type { ResolvedImageModel } from "../../src/server/mediaModels.ts";
import {
  performSandboxGenerateImage,
  readSandboxDocument,
  type SandboxDocument,
  SandboxRequestError,
  startSandboxGenerateImage,
} from "../../src/server/sandbox.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";
import { memoryJobStore } from "../support/memoryJobStore.ts";

// The server half of a Generate Image node: the grant, the folder, and reuse
// by input digest and take. A mock model stands in for the configured
// providers.

const FLOW = `<!DOCTYPE html><html data-format="flow" data-format-version="1.0" data-id="flow_g"><head><script type="application/json" data-role="graph">${JSON.stringify(
  {
    nodes: [{ id: "n1", type: "generateImage", position: { x: 0, y: 0 }, config: { outputFolderPath: "art" } }],
    edges: [],
  },
)}</script></head><body></body></html>`;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

let space: string;
let configDir: string;
let flow: SandboxDocument;
let calls: ImageCallOptions[];

const resolve = (): ResolvedImageModel => ({
  model: new MockImageModelV4({
    doGenerate: async (options) => {
      calls.push(options);
      return {
        images: [PNG],
        warnings: [{ type: "other", message: "aspect_ratio: asked for 16:10, used 3:2" }],
        providerMetadata: { test: { images: [{ cost: { amount: 0.12, unit: "credits" } }] } },
        response: { timestamp: new Date(), modelId: "m", headers: undefined },
      };
    },
  }),
  providerId: "test",
  modelId: "m",
});

const body = (fields: Partial<GenerateImageRequestBody> = {}): GenerateImageRequestBody => ({
  folder: "art",
  prompt: "A neon city at dusk, rain on the glass",
  references: [],
  aspectRatio: "16:10",
  take: "newest",
  ...fields,
});

async function statusOf(promise: Promise<unknown>): Promise<number | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error instanceof SandboxRequestError ? error.status : undefined;
  }
}

beforeEach(async () => {
  configDir = isolateConfig();
  space = tempSpace("pragma-generate-image-");
  writeFileSync(path.join(space, "g.flow.html"), FLOW);
  mkdirSync(path.join(space, "art"));
  flow = await readSandboxDocument(space, "flow", "g.flow.html");
  calls = [];
});

describe("performSandboxGenerateImage", () => {
  it("declares generateImage for the node's folder", async () => {
    expect(flow.capabilities.map((capability) => capability.key)).toEqual(["generateImage:space:art"]);
  });

  it("needs the folder declared and granted", async () => {
    expect(
      await statusOf(performSandboxGenerateImage(space, flow, body({ folder: "elsewhere" }), undefined, resolve)),
    ).toBe(400);
    expect(await statusOf(performSandboxGenerateImage(space, flow, body(), undefined, resolve))).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("generates into the folder, named by a digest of the inputs and take 1", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const result = await performSandboxGenerateImage(space, flow, body(), undefined, resolve);

    expect(result).toMatchObject({ reused: false, take: 1 });
    expect(result.path).toMatch(/^art\/_[0-9a-f]{12}_0001\.png$/);
    expect(result.image).toEqual({ mediaType: "image/png", data: Buffer.from(PNG).toString("base64") });
    expect(result.warnings).toEqual(["aspect_ratio: asked for 16:10, used 3:2"]);
    expect(result.model).toBe("test/m");
    expect(result.cost).toEqual({ amount: 0.12, unit: "credits" });
    expect(readdirSync(path.join(space, "art"))).toEqual([path.basename(result.path)]);
    expect(calls[0]).toMatchObject({ prompt: "A neon city at dusk, rain on the glass", aspectRatio: "16:10" });
    expect(calls[0].seed).toBeUndefined();
  });

  it("hands back the result already there for the same inputs, without a call", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const first = await performSandboxGenerateImage(space, flow, body(), undefined, resolve);
    const again = await performSandboxGenerateImage(space, flow, body(), undefined, resolve);

    expect(again).toMatchObject({ reused: true, path: first.path, model: "test/m", warnings: [] });
    expect(again.cost).toBeUndefined();
    expect(again.image).toEqual(first.image);
    expect(calls).toHaveLength(1);
  });

  // Runs go side by side, so a second Run can ask while the first is still
  // being made; a new prefix on the same inputs is the same image too.
  it("makes the image once for concurrent requests with the same inputs across prefixes", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    let open = () => {};
    const gate = new Promise<void>((resolveGate) => {
      open = resolveGate;
    });
    const slow = (): ResolvedImageModel => ({
      ...resolve(),
      model: new MockImageModelV4({
        doGenerate: async (options) => {
          calls.push(options);
          await gate;
          return { images: [PNG], warnings: [], response: { timestamp: new Date(), modelId: "m", headers: undefined } };
        },
      }),
    });
    const all = Promise.all(
      ["hero", "hero", "poster"].map((prefix) =>
        performSandboxGenerateImage(space, flow, body({ prefix }), undefined, slow),
      ),
    );
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    open();
    const [first, second, poster] = await all;
    expect(calls).toHaveLength(1);
    expect([first.reused, second.reused, poster.reused].sort()).toEqual([false, true, true]);
    expect(first.path).toMatch(/^art\/hero_[0-9a-f]{12}_0001\.png$/);
    expect(second.path).toBe(first.path);
    expect(poster.path).toBe(first.path.replace("art/hero_", "art/poster_"));
    expect(second.image).toEqual(first.image);
    expect(poster.image).toEqual(first.image);
  });

  it("makes a new file when the seed changes, keeping the old one", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const first = await performSandboxGenerateImage(space, flow, body(), undefined, resolve);
    const second = await performSandboxGenerateImage(space, flow, body({ seed: "42" }), undefined, resolve);

    expect(second.reused).toBe(false);
    expect(second.path).not.toBe(first.path);
    expect(readdirSync(path.join(space, "art")).sort()).toEqual(
      [path.basename(first.path), path.basename(second.path)].sort(),
    );
    expect(calls[1].seed).toBe(42);
  });

  // A Flow saved before sizes keeps finding its images: a size only enters
  // the digest once one is asked.
  it("names an image at the model's own size as before, and one at an asked size apart", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const own = await performSandboxGenerateImage(space, flow, body(), undefined, resolve);
    const digest = createHash("sha256")
      .update(
        JSON.stringify({
          model: "test/m",
          prompt: "A neon city at dusk, rain on the glass",
          references: [],
          aspectRatio: "16:10",
          seed: "",
        }),
      )
      .digest("hex")
      .slice(0, 12);
    expect(own.path).toBe(`art/_${digest}_0001.png`);

    const sized = await performSandboxGenerateImage(space, flow, body({ resolution: "2k" }), undefined, resolve);
    expect(sized).toMatchObject({ reused: false });
    expect(sized.path).not.toBe(own.path);
    // A model the SDK calls takes no size name, so it says it made its own.
    expect(sized.warnings).toContainEqual(expect.stringMatching(/^resolution: .+ takes no size, so it made its own$/));
  });

  it("refuses a size that isn't a size name, before calling the model", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const asked = performSandboxGenerateImage(space, flow, body({ resolution: "2k/../x" }), undefined, resolve);
    expect(await statusOf(asked)).toBe(400);
    expect(calls).toHaveLength(0);
  });

  // Take N sends the node's seed plus N - 1, so a model that follows a seed
  // makes each take differently, and each take is its own file.
  it("makes take 2 a file of its own with the next seed, and finds the newest again", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const one = await performSandboxGenerateImage(space, flow, body({ seed: "40" }), undefined, resolve);
    const two = await performSandboxGenerateImage(space, flow, body({ seed: "40", take: "new" }), undefined, resolve);

    expect([one.take, two.take]).toEqual([1, 2]);
    expect(two.path).toBe(one.path.replace(/_0001\.png$/, "_0002.png"));
    expect(calls.map((call) => call.seed)).toEqual([40, 41]);
    const again = await performSandboxGenerateImage(space, flow, body({ seed: "40" }), undefined, resolve);
    expect(again).toMatchObject({ reused: true, take: 2, path: two.path });
    expect(calls).toHaveLength(2);
  });

  // Takes are read from the numbers in the names, never counted: with take 2
  // gone, the newest is still 3 and a new take is 4, not a repeat of 3.
  it("reads the newest and the next take from the highest number in the folder", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const seeded = (fields: Partial<GenerateImageRequestBody>) =>
      performSandboxGenerateImage(space, flow, body({ seed: "10", ...fields }), undefined, resolve);
    const one = await seeded({});
    const three = path.join(space, one.path.replace(/_0001\.png$/, "_0003.png"));
    copyFileSync(path.join(space, one.path), three);

    expect(await seeded({})).toMatchObject({ reused: true, take: 3 });
    const next = await seeded({ take: "new" });
    expect(next).toMatchObject({ reused: false, take: 4 });
    expect(next.path).toBe(one.path.replace(/_0001\.png$/, "_0004.png"));
    expect(calls.map((call) => call.seed)).toEqual([10, 13]);
  });

  // A blank seed sends none: the provider picks its own each time, so each
  // take is still a new image, and a model that takes no seed says nothing.
  it("sends no seed for a node without one, take after take", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const one = await performSandboxGenerateImage(space, flow, body(), undefined, resolve);
    const two = await performSandboxGenerateImage(space, flow, body({ take: "new" }), undefined, resolve);
    expect(two.path).toBe(one.path.replace(/_0001\.png$/, "_0002.png"));
    expect(calls.map((call) => call.seed)).toEqual([undefined, undefined]);
  });

  it("gives new takes asked for at once different numbers", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const takes = await Promise.all(
      [1, 2, 3].map(() => performSandboxGenerateImage(space, flow, body({ take: "new" }), undefined, resolve)),
    );
    expect(takes.map((result) => result.take).sort()).toEqual([1, 2, 3]);
    expect(readdirSync(path.join(space, "art"))).toHaveLength(3);
    expect(calls).toHaveLength(3);
  });

  it("leads a result's name with its prefix, keeping the digest and take", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const result = await performSandboxGenerateImage(space, flow, body({ prefix: "shot-12" }), undefined, resolve);
    expect(result.path).toMatch(/^art\/shot-12_[0-9a-f]{12}_0001\.png$/);
    expect(readdirSync(path.join(space, "art"))).toEqual([path.basename(result.path)]);
  });

  it("repairs a prefix into one file name inside the folder", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const titled = await performSandboxGenerateImage(
      space,
      flow,
      body({ prefix: "Scene 12: Rooftop" }),
      undefined,
      resolve,
    );
    expect(titled.path).toMatch(/^art\/Scene 12 - Rooftop_[0-9a-f]{12}_0001\.png$/);
    const climbing = await performSandboxGenerateImage(
      space,
      flow,
      body({ prefix: "../../etc/passwd.png", seed: "2" }),
      undefined,
      resolve,
    );
    expect(climbing.path).toMatch(/^art\/etc-passwd_[0-9a-f]{12}_0001\.png$/);
    expect(readdirSync(path.join(space, "art"))).toHaveLength(2);
  });

  it("copies the image to a new prefix on the same inputs, without a call", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const first = await performSandboxGenerateImage(space, flow, body({ prefix: "hero" }), undefined, resolve);
    const renamed = await performSandboxGenerateImage(space, flow, body({ prefix: "poster" }), undefined, resolve);

    expect(calls).toHaveLength(1);
    expect(renamed).toMatchObject({ reused: true, warnings: [] });
    expect(renamed.path).toBe(first.path.replace("art/hero_", "art/poster_"));
    expect(renamed.image).toEqual(first.image);
    expect(readdirSync(path.join(space, "art")).sort()).toEqual(
      [path.basename(first.path), path.basename(renamed.path)].sort(),
    );
  });

  it("takes a prefix differing only in case as the same file", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const first = await performSandboxGenerateImage(space, flow, body({ prefix: "Hero" }), undefined, resolve);
    const again = await performSandboxGenerateImage(space, flow, body({ prefix: "hero" }), undefined, resolve);
    expect(again).toMatchObject({ reused: true, path: first.path });
    expect(readdirSync(path.join(space, "art"))).toHaveLength(1);
  });

  // The run fills the date; a run on another day finds what an earlier one
  // made rather than copying it.
  it("finds a result made on another day without copying it", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const prefixTyped = "shot_{{$date:%y%m%d}}";
    const shot = (fields: Partial<GenerateImageRequestBody>) =>
      performSandboxGenerateImage(space, flow, body({ prefixTyped, ...fields }), undefined, resolve);
    const first = await shot({ prefix: "shot_261121" });
    expect(first.path).toMatch(/^art\/shot_261121_[0-9a-f]{12}_0001\.png$/);
    expect(await shot({ prefix: "shot_261122" })).toMatchObject({ reused: true, path: first.path });
    expect(readdirSync(path.join(space, "art"))).toHaveLength(1);
  });

  // A result is matched by the digest and take ending its name, in any case,
  // so a Run on the same inputs pays nothing whatever its name begins with.
  it("finds a result whatever its name begins with, its digest in any case", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const first = await performSandboxGenerateImage(space, flow, body(), undefined, resolve);
    const digest = /_([0-9a-f]{12})_0001\.png$/.exec(first.path)?.[1] ?? "";
    const renamed = `art/a-neon-city-at-dusk-rain_${digest.toUpperCase()}_0001.png`;
    renameSync(path.join(space, first.path), path.join(space, renamed));
    const again = await performSandboxGenerateImage(space, flow, body(), undefined, resolve);
    expect(again).toMatchObject({ reused: true, path: renamed });
    expect(calls).toHaveLength(1);
  });

  // Only `_` comes before a digest: a result whose digest follows a hyphen
  // is not found, and its inputs are generated again.
  it("doesn't find a result whose digest follows a hyphen", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const first = await performSandboxGenerateImage(space, flow, body(), undefined, resolve);
    renameSync(path.join(space, first.path), path.join(space, first.path.replace("art/_", "art/image-")));
    const again = await performSandboxGenerateImage(space, flow, body(), undefined, resolve);
    expect(again).toMatchObject({ reused: false, path: first.path });
    expect(calls).toHaveLength(2);
  });

  // A result is found by its name alone, and a cloned or synced space can
  // carry a link under one (docs/protocol.md, Symbolic links).
  const linkOut = (result: string) => {
    const secret = path.join(configDir, "secret.txt");
    writeFileSync(secret, "SECRET");
    rmSync(path.join(space, result));
    symlinkSync(secret, path.join(space, result));
  };

  it("refuses a link holding the result's own name, before calling the model", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const first = await performSandboxGenerateImage(space, flow, body(), undefined, resolve);
    linkOut(first.path);

    await expect(performSandboxGenerateImage(space, flow, body(), undefined, resolve)).rejects.toMatchObject({
      status: 403,
      message: `"${path.basename(first.path)}" is a symbolic link, and Pragma follows none inside a space or library`,
    });
    expect(calls).toHaveLength(1);
    expect(lstatSync(path.join(space, first.path)).isSymbolicLink()).toBe(true);
  });

  it("never reads or copies a result through a link under another prefix", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const first = await performSandboxGenerateImage(space, flow, body(), undefined, resolve);
    linkOut(first.path);

    const poster = await performSandboxGenerateImage(space, flow, body({ prefix: "poster" }), undefined, resolve);
    expect(poster.reused).toBe(false);
    expect(poster.image.data).toBe(Buffer.from(PNG).toString("base64"));
    expect([...readFileSync(path.join(space, poster.path))]).toEqual([...PNG]);
    expect(calls).toHaveLength(2);
  });

  const reference = (pin: number) => ({ pin, mediaType: "image/png", data: Buffer.from(PNG).toString("base64") });
  const resolveAs = (modelId: string) => (): ResolvedImageModel => ({ ...resolve(), modelId });

  it("sends each mention as its image's place, in the model's own words, else the default ones", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const pinned = body({ prompt: "Light @image_3 like @image_1", references: [reference(1), reference(3)] });
    await performSandboxGenerateImage(space, flow, pinned, undefined, resolve);
    // OpenAI's prompting guide names each input "image 1" and on.
    await performSandboxGenerateImage(space, flow, pinned, undefined, resolveAs("gpt-image-1"));

    expect(calls.map((call) => call.prompt)).toEqual([
      "Light reference image 2 like reference image 1",
      "Light image 2 like image 1",
    ]);
    expect(calls[0].files).toHaveLength(2);
  });

  it("finds a result made when the node sent its prompt already spelled", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const references = [reference(1), reference(3)];
    const spelled = body({ prompt: "Light reference image 2 like reference image 1", references });
    const first = await performSandboxGenerateImage(space, flow, spelled, undefined, resolve);
    const again = await performSandboxGenerateImage(
      space,
      flow,
      body({ prompt: "Light @image_3 like @image_1", references }),
      undefined,
      resolve,
    );

    expect(again).toMatchObject({ reused: true, path: first.path });
    expect(calls).toHaveLength(1);
  });

  it("leaves out references past the number the model takes, and refuses a prompt naming one", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const references = [reference(1), reference(2), reference(5), reference(6)];
    const nanoBanana = resolveAs("gemini-2.5-flash-image");
    const result = await performSandboxGenerateImage(
      space,
      flow,
      body({ prompt: "@image_5 in the style of @image_1", references }),
      undefined,
      nanoBanana,
    );

    expect(calls[0].files).toHaveLength(3);
    expect(result.warnings[0]).toBe("test/gemini-2.5-flash-image takes 3 reference images, so image_6 was left out");
    await expect(
      performSandboxGenerateImage(space, flow, body({ prompt: "Use @image_6", references }), undefined, nanoBanana),
    ).rejects.toThrow("The prompt names @image_6, but test/gemini-2.5-flash-image takes 3 reference images");
  });

  it("refuses a folder that isn't there", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    rmSync(path.join(space, "art"), { recursive: true });
    expect(await statusOf(performSandboxGenerateImage(space, flow, body(), undefined, resolve))).toBe(400);
  });
});

describe("a results folder a wire brings", () => {
  const WIRED = `<!DOCTYPE html><html data-format="flow" data-format-version="1.0" data-id="flow_w"><head><script type="application/json" data-role="graph">${JSON.stringify(
    {
      nodes: [
        { id: "where", type: "resolvePath", position: { x: 0, y: 0 }, config: { path: "./" } },
        { id: "n1", type: "generateImage", position: { x: 0, y: 0 }, config: {} },
      ],
      edges: [{ id: "e1", source: "where", sourcePort: "path", target: "n1", targetPort: "folder" }],
    },
  )}</script></head><body></body></html>`;
  let wired: SandboxDocument;

  beforeEach(async () => {
    writeFileSync(path.join(space, "w.flow.html"), WIRED);
    mkdirSync(path.join(space, "characters", "lina"), { recursive: true });
    wired = await readSandboxDocument(space, "flow", "w.flow.html");
  });

  it("generates into the folder only once its own generation is granted, which a write grant isn't", async () => {
    const into = body({ folder: "space:characters/lina" });
    expect(wired.capabilities).toEqual([]);
    expect(await statusOf(performSandboxGenerateImage(space, wired, into, undefined, resolve))).toBe(403);
    await grantCapability(space, wired.subject, "writeDocument:space:characters/lina");
    expect(await statusOf(performSandboxGenerateImage(space, wired, into, undefined, resolve))).toBe(403);
    expect(calls).toHaveLength(0);

    await grantCapability(space, wired.subject, "generateImage:space:characters/lina");
    const result = await performSandboxGenerateImage(space, wired, into, undefined, resolve);
    expect(result.path).toMatch(/^space:characters\/lina\/_[0-9a-f]{12}_0001\.png$/);
    expect(readdirSync(path.join(space, "characters", "lina"))).toEqual([path.basename(result.path)]);
  });

  it("refuses a folder no wire may name, and generates into nothing for a Flow that wires no folder", async () => {
    expect(
      await statusOf(performSandboxGenerateImage(space, wired, body({ folder: "space:.git" }), undefined, resolve)),
    ).toBe(400);
    expect(
      await statusOf(
        performSandboxGenerateImage(space, flow, body({ folder: "space:characters/lina" }), undefined, resolve),
      ),
    ).toBe(400);
  });
});

describe("an image a provider makes as a job", () => {
  // A provider whose images are jobs: started at once, done once `ready`
  // says so, at the second check unless a test says otherwise.
  function jobProvider(ready: (checks: number) => boolean = (checks) => checks >= 2) {
    const records = new Map<string, JobRecord>();
    const store = memoryJobStore(records);
    const starts: unknown[] = [];
    let checks = 0;
    const jobs: ProviderImageJobs = {
      start: async (request) => {
        starts.push(request);
        return {
          operation: { jobId: "img-1" },
          warnings: ["aspect_ratio: asked for 16:10, used 3:2"],
          notes: ["quality: used 2k (default for model)"],
          quote: { amount: 2, unit: "credits" },
          settings: { aspectRatio: "3:2" },
        };
      },
      check: async () =>
        !ready(++checks)
          ? { status: "running" }
          : {
              status: "completed",
              image: { type: "base64", data: Buffer.from(PNG).toString("base64"), mediaType: "image/png" },
            },
    };
    const resolveJobs = (): ResolvedImageModel => ({ ...resolve(), jobs });
    const runner = createJobRunner({
      store: () => store,
      resolve: () => {
        throw new Error("no video models here");
      },
      resolveImage: resolveJobs,
      sleep: () => new Promise((wake) => setTimeout(wake, 1)),
      now: Date.now,
      spaceRoot: (spaceId) => loadGlobalConfig().spaces?.[spaceId]?.path,
      keepChatImage: async () => {
        throw new Error("no threads here");
      },
    });
    return { records, starts, resolveJobs, runner, checks: () => checks };
  }

  it("records the job and saves its image with nobody waiting, never making it within the request", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const { records, starts, resolveJobs, runner } = jobProvider();
    const started = await startSandboxGenerateImage(space, flow, body(), undefined, resolveJobs, runner);
    if ("found" in started) throw new Error("expected a job");
    expect(started.job).toMatchObject({
      kind: "image",
      stage: "running",
      model: "test/m",
      folderName: "art",
      settings: { aspectRatio: "3:2" },
    });
    expect(starts).toEqual([
      { prompt: "A neon city at dusk, rain on the glass", references: [], aspectRatio: "16:10", seed: undefined },
    ]);
    expect(calls).toEqual([]);
    await vi.waitFor(() => expect([...records.values()][0]?.stage).toBe("saved"));
    expect(readdirSync(path.join(space, "art"))).toEqual([expect.stringMatching(/^_[0-9a-f]{12}_0001\.png$/)]);

    // The same inputs again find the saved image, paying nothing.
    const again = await performSandboxGenerateImage(space, flow, body(), undefined, resolveJobs, runner);
    expect(again).toMatchObject({ reused: true });
    expect(starts).toHaveLength(1);
  });

  it("sends an asked size to the job, whose record keeps what the provider says it used", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const { starts, resolveJobs, runner, records } = jobProvider(() => false);
    const started = await startSandboxGenerateImage(
      space,
      flow,
      body({ resolution: "2k" }),
      undefined,
      resolveJobs,
      runner,
    );
    if ("found" in started) throw new Error("expected a job");
    expect(starts).toEqual([expect.objectContaining({ resolution: "2k" })]);
    expect([...records.values()][0]?.settings).toEqual({ aspectRatio: "3:2" });
  });

  it("records the id the start was sent with on its job", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const { resolveJobs, runner } = jobProvider();
    const started = await startSandboxGenerateImage(
      space,
      flow,
      body({ startId: "start-1" }),
      undefined,
      resolveJobs,
      runner,
    );
    if ("found" in started) throw new Error("expected a job");
    expect(started.job.startId).toBe("start-1");
  });

  it("waits on the job in-process for a headless run, and hands back the image and what it cost", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const { resolveJobs, runner } = jobProvider();
    const result = await performSandboxGenerateImage(space, flow, body(), undefined, resolveJobs, runner);
    expect(result).toMatchObject({
      image: { mediaType: "image/png", data: Buffer.from(PNG).toString("base64") },
      model: "test/m",
      reused: false,
      warnings: ["aspect_ratio: asked for 16:10, used 3:2"],
      notes: ["quality: used 2k (default for model)"],
      cost: { amount: 2, unit: "credits" },
      take: 1,
    });
    expect(result.path).toMatch(/^art\/_[0-9a-f]{12}_0001\.png$/);
  });

  // A job still being made holds its take: the next new take passes it, and
  // the newest is that job, waited on rather than an older file.
  it("counts a take still being made as a job, for a new take and the newest", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    const { resolveJobs, runner } = jobProvider(() => false);
    const start = (take: "new" | "newest") =>
      startSandboxGenerateImage(space, flow, body({ take }), undefined, resolveJobs, runner);
    const first = await start("new");
    const second = await start("new");
    const newest = await start("newest");
    if ("found" in first || "found" in second || "found" in newest) throw new Error("expected jobs");
    expect([first.take, second.take, newest.take]).toEqual([1, 2, 2]);
    expect([first.job.take, second.job.take]).toEqual([1, 2]);
    expect(second.job.id).not.toBe(first.job.id);
    expect(newest.job.id).toBe(second.job.id);
    await Promise.all([runner.cancel(first.job.id), runner.cancel(second.job.id)]);
  });

  it("makes the same inputs asked for at once in two folders as a job for each, saved where each path says", async () => {
    const graph = {
      nodes: ["art", "frames"].map((folder) => ({
        id: folder,
        type: "generateImage",
        position: { x: 0, y: 0 },
        config: { outputFolderPath: folder },
      })),
      edges: [],
    };
    writeFileSync(
      path.join(space, "two.flow.html"),
      `<!DOCTYPE html><html data-format="flow" data-format-version="1.0" data-id="flow_two"><head><script type="application/json" data-role="graph">${JSON.stringify(graph)}</script></head><body></body></html>`,
    );
    mkdirSync(path.join(space, "frames"));
    const two = await readSandboxDocument(space, "flow", "two.flow.html");
    await grantCapability(space, two.subject, "generateImage:space:art");
    await grantCapability(space, two.subject, "generateImage:space:frames");
    const { starts, resolveJobs, runner } = jobProvider();
    const results = await Promise.all(
      ["art", "frames"].map((folder) =>
        performSandboxGenerateImage(space, two, body({ folder }), undefined, resolveJobs, runner),
      ),
    );
    expect(starts).toHaveLength(2);
    expect(results.map((result) => result.path.split("/")[0])).toEqual(["art", "frames"]);
    for (const result of results) expect(existsSync(path.join(space, result.path))).toBe(true);
  });

  it("saves the image of a headless run that stopped waiting, with no request left", async () => {
    await grantCapability(space, flow.subject, "generateImage:space:art");
    let finished = false;
    const { records, resolveJobs, runner, checks } = jobProvider(() => finished);
    const stop = new AbortController();
    const waiting = performSandboxGenerateImage(space, flow, body(), stop.signal, resolveJobs, runner);
    await vi.waitFor(() => expect(checks()).toBeGreaterThan(0));
    stop.abort(new Error("the run passed its 5m time limit"));
    await expect(waiting).rejects.toThrow(
      "Stopped waiting for the image: the run passed its 5m time limit. It is still being made, and Pragma saves it into art/ when it's done.",
    );

    finished = true;
    await vi.waitFor(() => expect([...records.values()][0]?.stage).toBe("saved"));
  });
});
