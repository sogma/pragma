import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { credentialStore } from "../../src/config/credentials.ts";
import type { ResolvedMcpServer } from "../../src/config/loadConfig.ts";
import { callImageModel } from "../../src/protocol/imageGeneration.ts";
import {
  checkVideoJob,
  offeredSettings,
  startVideoJob,
  type VideoCallOptions,
} from "../../src/protocol/videoGeneration.ts";
import {
  catalogSettings,
  higgsfieldImageJobs,
  higgsfieldImageModel,
  higgsfieldModels,
  higgsfieldVideoInputs,
  higgsfieldVideoModel,
  type MediaCache,
  wholeRatio,
} from "../../src/server/higgsfieldMcp.ts";
import {
  type HiggsfieldStandIn,
  RESULT_PNG,
  startHiggsfieldStandIn,
  VIDEO_JOB_ID,
} from "../support/higgsfieldStandIn.ts";
import { isolateConfig } from "../support/isolation.ts";

// The Higgsfield adapter against its recorded MCP server, through the SDK's
// own image call where the result matters and straight to the model where an
// error's own words do.

const REFERENCE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9]);
const DIGEST = createHash("sha256").update(REFERENCE).digest("hex");
const MEDIA_ID = "75e4ac19-3b0b-4b2a-8241-954298598ee9";
const JOB_ID = "71db41af-5b54-46b5-a88d-0eb4167ee799";

let standIn: HiggsfieldStandIn;
let server: ResolvedMcpServer;
let cache: Map<string, string>;

function memoryCache(): MediaCache {
  return {
    get: async (digest) => cache.get(digest),
    set: async (digest, mediaId) => void cache.set(digest, mediaId),
    drop: async (digest) => void cache.delete(digest),
  };
}

const download = async (url: string) => {
  const response = await fetch(url);
  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    mediaType: response.headers.get("content-type") ?? "",
    url,
  };
};

const model = (modelId = "soul_2") => higgsfieldImageModel(server, modelId, { mediaCache: memoryCache(), download });

beforeEach(async () => {
  standIn = await startHiggsfieldStandIn();
  // The adapter looks for a sign-in first, and sign-ins rest in the global
  // config, so it points at a throwaway directory.
  isolateConfig();
  server = { id: "higgsfield", label: "Higgsfield", url: standIn.url, assistant: false, flows: true };
  await credentialStore().set(
    { kind: "mcp-tokens", id: "higgsfield" },
    { absent: true },
    { endpoint: standIn.url, secrets: { key: "test-key" } },
  );
  cache = new Map();
});

afterEach(async () => {
  await standIn.close();
});

function expectPricedOnceThenSubmitted() {
  const [submitted] = standIn.generateCalls;
  expect(standIn.generationRequests).toEqual([{ ...submitted, get_cost: true }, submitted]);
}

describe("a cached Higgsfield reference", () => {
  it.each(["image", "video"])("never resubmits after losing the reply to a paid %s request", async (kind) => {
    cache.set(DIGEST, MEDIA_ID);
    standIn.dropNextReply = "submission";
    const mediaCache = memoryCache();
    const prompt = "a red cup";
    const started =
      kind === "image"
        ? higgsfieldImageJobs(server, "soul_2", { mediaCache }).start({
            prompt,
            references: [{ mediaType: "image/png", data: REFERENCE }],
          })
        : startVideoJob(higgsfieldVideoModel(server, "seedance1_5", { mediaCache }), { prompt, startFrame: REFERENCE });

    await expect(started).rejects.toThrow(/may have accepted the job/);
    expectPricedOnceThenSubmitted();
    expect(standIn.uploads).toHaveLength(0);
    expect(cache.get(DIGEST)).toBe(MEDIA_ID);
  });

  it("leaves the reference alone and submits nothing when the price reply is lost", async () => {
    cache.set(DIGEST, MEDIA_ID);
    standIn.dropNextReply = "quote";
    const jobs = higgsfieldImageJobs(server, "soul_2", { mediaCache: memoryCache() });
    await expect(
      jobs.start({ prompt: "a red cup", references: [{ mediaType: "image/png", data: REFERENCE }] }),
    ).rejects.toThrow();
    expect(standIn.generationRequests).toMatchObject([{ get_cost: true }]);
    expect(standIn.uploads).toHaveLength(0);
    expect(cache.get(DIGEST)).toBe(MEDIA_ID);
  });

  it("uploads afresh once when the price check refuses a cached media id", async () => {
    cache.set(DIGEST, "stale-id");
    standIn.refuseMedia = { id: "stale-id", at: "quote" };
    await callImageModel(model(), { prompt: "a red cup", references: [{ mediaType: "image/png", data: REFERENCE }] });

    expect(standIn.generationRequests).toMatchObject([
      { get_cost: true, medias: [{ value: "stale-id" }] },
      { get_cost: true, medias: [{ value: MEDIA_ID }] },
      { medias: [{ value: MEDIA_ID }] },
    ]);
    expect(standIn.generateCalls).toHaveLength(1);
    expect(standIn.uploads).toHaveLength(1);
    expect(cache.get(DIGEST)).toBe(MEDIA_ID);
  });

  it("leaves a fresh upload to the next request when only the submission refuses the reference", async () => {
    cache.set(DIGEST, "stale-id");
    standIn.refuseMedia = { id: "stale-id", at: "submission" };
    const jobs = higgsfieldImageJobs(server, "soul_2", { mediaCache: memoryCache() });
    const request = { prompt: "a red cup", references: [{ mediaType: "image/png", data: REFERENCE }] };
    await expect(jobs.start(request)).rejects.toThrow("Media not found");
    expectPricedOnceThenSubmitted();
    expect(standIn.uploads).toHaveLength(0);

    await jobs.start(request);
    expect(standIn.uploads).toHaveLength(1);
    expect(standIn.generateCalls[1].medias).toEqual([{ value: MEDIA_ID, role: "image" }]);
  });
});

describe("higgsfieldImageModel", () => {
  it("uploads the reference, submits on credits, waits, and downloads the result, keeping the server's own picks as notes", async () => {
    standIn.adjustments = {
      aspect_ratio: { requested: "16:10", used: "3:2", reason: "closest match by log-ratio distance" },
      "params.quality": { requested: "(unset)", used: "2k", reason: "default for model" },
    };

    const result = await callImageModel(model(), {
      prompt: "a red cup",
      references: [{ mediaType: "image/png", data: REFERENCE }],
      aspectRatio: "16:10",
    });

    expect(result.data).toEqual(RESULT_PNG);
    expect(result.mediaType).toBe("image/png");
    expect(result.warnings).toEqual(["aspect_ratio: asked for 16:10, used 3:2 (closest match by log-ratio distance)"]);
    // A default the server filled in changed nothing the node asked for.
    expect(result.notes).toEqual(["quality: used 2k (default for model)"]);
    expect(result.providerMetadata?.higgsfield).toEqual({
      images: [{ jobId: JOB_ID, cost: { amount: 0.12, unit: "credits" }, notes: result.notes }],
    });
    expect(result.cost).toEqual({ amount: 0.12, unit: "credits" });
    expectPricedOnceThenSubmitted();
    expect(standIn.uploads).toEqual([{ contentType: "image/png", bytes: REFERENCE.length }]);
    expect(standIn.generateCalls[0]).toEqual({
      model: "soul_2",
      prompt: "a red cup",
      count: 1,
      use_unlim: false,
      aspect_ratio: "16:10",
      medias: [{ value: MEDIA_ID, role: "image" }],
    });
    expect(standIn.authorizations.every((header) => header === "Bearer test-key")).toBe(true);
  });

  it("uploads a reference image once, and reuses its media id", async () => {
    const request = { prompt: "a red cup", references: [{ mediaType: "image/png", data: REFERENCE }] };
    await callImageModel(model(), request);
    await callImageModel(model(), request);

    expect(standIn.uploads).toHaveLength(1);
    expect(standIn.generateCalls.map((params) => params.medias)).toEqual([
      [{ value: MEDIA_ID, role: "image" }],
      [{ value: MEDIA_ID, role: "image" }],
    ]);
  });

  it("warns about a size, which Higgsfield doesn't take", async () => {
    const result = await model().doGenerate({
      prompt: "a red cup",
      n: 1,
      size: "1024x1024",
      aspectRatio: undefined,
      seed: undefined,
      files: undefined,
      mask: undefined,
      providerOptions: {},
    });
    expect(result.warnings).toEqual([
      { type: "unsupported", feature: "size", details: "Higgsfield takes an aspect ratio." },
    ]);
  });

  it("fails loudly on an answer its tool's schema doesn't allow", async () => {
    standIn.offSchema = true;
    await expect(
      model().doGenerate({
        prompt: "a red cup",
        n: 1,
        size: undefined,
        aspectRatio: undefined,
        seed: undefined,
        files: undefined,
        mask: undefined,
        providerOptions: {},
      }),
    ).rejects.toThrow(/structured content/i);
  });

  it("stops waiting when aborted between polls, and says the job still bills", async () => {
    standIn.jobRunning = true;
    standIn.pollAfterSeconds = 5;
    const controller = new AbortController();
    standIn.onJobsWait = () => setTimeout(() => controller.abort(), 50);

    await expect(
      model().doGenerate({
        prompt: "a red cup",
        n: 1,
        size: undefined,
        aspectRatio: undefined,
        seed: undefined,
        files: undefined,
        mask: undefined,
        providerOptions: {},
        abortSignal: controller.signal,
      }),
    ).rejects.toThrow(/will still finish, and be billed/);
  });

  it("says the job still bills when aborted in the middle of a poll", async () => {
    standIn.jobRunning = true;
    standIn.pollDelayMs = 2000;
    const controller = new AbortController();
    standIn.onJobsWait = () => controller.abort();

    await expect(
      model().doGenerate({
        prompt: "a red cup",
        n: 1,
        size: undefined,
        aspectRatio: undefined,
        seed: undefined,
        files: undefined,
        mask: undefined,
        providerOptions: {},
        abortSignal: controller.signal,
      }),
    ).rejects.toThrow(/will still finish, and be billed/);
  });
});

describe("higgsfieldVideoModel", () => {
  const START = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 1, 1]);
  const END = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 2, 2, 2]);
  const videoModel = (modelId = "seedance1_5") =>
    higgsfieldVideoModel(server, modelId, { mediaCache: memoryCache(), videoCheckMs: 50 });
  const startOptions = (fields: Partial<VideoCallOptions> = {}): VideoCallOptions => ({
    prompt: "steam rises from the cup",
    n: 1,
    aspectRatio: undefined,
    resolution: undefined,
    duration: undefined,
    fps: undefined,
    seed: undefined,
    image: undefined,
    frameImages: undefined,
    inputReferences: undefined,
    generateAudio: undefined,
    providerOptions: {},
    ...fields,
  });

  it("starts a job with each frame in its role, priced first, and names the job as its operation", async () => {
    standIn.creditsExact = 2.4;
    standIn.adjustments = { duration: { requested: 7, used: 8, reason: "nearest allowed value in [4, 8, 12]" } };

    const job = await startVideoJob(videoModel(), {
      prompt: "steam rises from the cup",
      startFrame: START,
      endFrame: END,
      aspectRatio: "1:1",
      resolution: "1920x1080",
      duration: 7,
    });

    expect(job).toEqual({
      operation: { jobId: VIDEO_JOB_ID },
      warnings: ["duration: asked for 7, used 8 (nearest allowed value in [4, 8, 12])"],
      notes: [],
      quote: { amount: 2.4, unit: "credits" },
      settings: { aspectRatio: "1:1", resolution: "1080p", duration: 8 },
    });
    expect(standIn.uploads).toEqual([
      { contentType: "image/png", bytes: START.length },
      { contentType: "image/png", bytes: END.length },
    ]);
    expect(standIn.generateCalls).toEqual([
      {
        model: "seedance1_5",
        prompt: "steam rises from the cup",
        count: 1,
        use_unlim: false,
        aspect_ratio: "1:1",
        resolution: "1080p",
        duration: 7,
        medias: [
          { value: MEDIA_ID, role: "start_image" },
          { value: MEDIA_ID, role: "end_image" },
        ],
      },
    ]);
    expectPricedOnceThenSubmitted();
  });

  // Seedance 2.5 starts in a prompt-only mode, and moves to one that takes
  // images when a frame comes: the node never sent a mode, so asked for none.
  it("keeps a setting the server picked on its own out of the warnings, as a note", async () => {
    standIn.adjustments = {
      "params.mode": {
        requested: "t2v",
        used: "omni_reference",
        reason: "mode was omitted and reference media was provided; t2v accepts no references",
      },
    };
    const job = await startVideoJob(videoModel("seedance_2_5"), { prompt: "the cup turns", startFrame: START });
    expect(job.warnings).toEqual([]);
    expect(job.notes).toEqual([
      "mode: used omni_reference (mode was omitted and reference media was provided; t2v accepts no references)",
    ]);
  });

  it("leaves out a frame the model takes no role for, and says so", async () => {
    standIn.videoRoles = ["start_image"];
    const job = await startVideoJob(videoModel("grok_video_v15_lite"), {
      prompt: "the cup turns",
      startFrame: START,
      endFrame: END,
    });
    expect(job.warnings).toEqual(["end_frame: grok_video_v15_lite takes none, so it was left out"]);
    expect(standIn.uploads).toHaveLength(1);
    expect(standIn.generateCalls[0].medias).toEqual([{ value: MEDIA_ID, role: "start_image" }]);
  });

  it("uploads each reference in the role its kind takes, after any frame", async () => {
    standIn.videoRoles = ["start_image", "end_image", "image_references"];
    const job = await startVideoJob(videoModel("seedance_2_5"), {
      prompt: "Image 2 walks past Image 1",
      references: [
        { mediaType: "image/png", data: START },
        { mediaType: "image/png", data: END },
      ],
    });
    expect(job.warnings).toEqual([]);
    expect(standIn.generateCalls[0].medias).toEqual([
      { value: MEDIA_ID, role: "image_references" },
      { value: MEDIA_ID, role: "image_references" },
    ]);
  });

  // One model's mode stays text-to-video unless sent, and then refuses the
  // references; another requires a mode.
  it("sends the mode its placed inputs ask for, in the model's own words", async () => {
    standIn.videoRoles = ["start_image", "image_references", "video_references"];
    standIn.videoModes = ["text-to-video", "image-to-video", "reference-to-video", "video-edit"];
    await startVideoJob(videoModel("kling_4_0_flash"), {
      prompt: "pixel art as in Video 1",
      references: [{ mediaType: "video/mp4", data: START }],
    });
    await startVideoJob(videoModel("kling_4_0_flash"), { prompt: "the cup turns", startFrame: START });
    await startVideoJob(videoModel("kling_4_0_flash"), { prompt: "the cup turns" });
    standIn.videoModes = ["std", "pro", "4k"];
    await startVideoJob(videoModel("kling3_0"), { prompt: "the cup turns" });
    expect(standIn.generateCalls.map((call) => call.mode)).toEqual([
      "reference-to-video",
      "image-to-video",
      "text-to-video",
      undefined,
    ]);
  });

  it("sends a node's own mode over the inputs' pick, with its other settings, leaving out one it doesn't take", async () => {
    standIn.videoRoles = ["start_image", "video_references"];
    standIn.videoModes = ["text-to-video", "reference-to-video", "video-edit"];
    const job = await startVideoJob(videoModel("kling_4_0_flash"), {
      prompt: "pixel art as in Video 1",
      references: [{ mediaType: "video/mp4", data: START }],
      modelSettings: { mode: "video-edit", genre: "noir" },
    });
    expect(standIn.generateCalls[0]).toMatchObject({ mode: "video-edit" });
    expect(standIn.generateCalls[0]).not.toHaveProperty("genre");
    expect(job.warnings).toEqual(["genre: kling_4_0_flash takes none, so it was left out"]);
  });

  // media_upload tells a file's kind by its name, and media_confirm is told
  // it, so a clip that went up as an image would never be a video reference.
  it("uploads a clip named by its own extension, confirms it as video, and places it as a video reference", async () => {
    standIn.videoRoles = ["image_references", "video_references"];
    const job = await startVideoJob(videoModel("seedance_2_5"), {
      prompt: "move as in Video 1 and Video 2",
      references: [
        { mediaType: "video/mp4", data: new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 1]) },
        { mediaType: "video/quicktime", data: new Uint8Array([0, 0, 0, 0x14, 0x66, 0x74, 0x79, 0x70, 2]) },
      ],
    });
    expect(job.warnings).toEqual([]);
    expect(standIn.uploadNames).toEqual(["reference.mp4", "reference.mov"]);
    expect(standIn.confirmTypes).toEqual(["video", "video"]);
    expect(standIn.uploads.map((upload) => upload.contentType)).toEqual(["video/mp4", "video/quicktime"]);
    expect(standIn.generateCalls[0].medias).toEqual([
      { value: MEDIA_ID, role: "video_references" },
      { value: MEDIA_ID, role: "video_references" },
    ]);
  });

  it("still names and confirms a picture as an image", async () => {
    standIn.videoRoles = ["image_references"];
    await startVideoJob(videoModel("seedance_2_5"), {
      prompt: "Image 1 turns",
      references: [{ mediaType: "image/jpeg", data: START }],
    });
    expect(standIn.uploadNames).toEqual(["reference.jpg"]);
    expect(standIn.confirmTypes).toEqual(["image"]);
  });

  it("leaves out references the model takes no role for, and says so once", async () => {
    standIn.videoRoles = ["start_image"];
    const job = await startVideoJob(videoModel("grok_video_v15_lite"), {
      prompt: "the cup turns",
      references: [
        { mediaType: "image/png", data: START },
        { mediaType: "image/png", data: END },
      ],
    });
    expect(job.warnings).toEqual(["image references: grok_video_v15_lite takes none, so it was left out"]);
    expect(standIn.uploads).toHaveLength(0);
  });

  it("sends the nearest resolution the model lists, by its own name, and says when it isn't the size asked", async () => {
    standIn.resolutions = ["512", "768", "1080"];
    const snapped = await startVideoJob(videoModel("minimax_hailuo"), {
      prompt: "the cup turns",
      resolution: "1280x720",
    });
    expect(snapped.warnings).toEqual(["resolution: asked for 720p, used 768 (closest supported resolution)"]);
    expect(snapped.settings).toEqual({ resolution: "768p" });
    const same = await startVideoJob(videoModel("minimax_hailuo"), {
      prompt: "the cup turns",
      resolution: "1920x1080",
    });
    expect(same.warnings).toEqual([]);
    expect(standIn.generateCalls.map((call) => call.resolution)).toEqual(["768", "1080"]);
  });

  // Kling 3.0 has a mode instead and Veo 3.1 a quality; neither is a size.
  it("leaves out a resolution for a model that lists none, and says so", async () => {
    standIn.resolutions = [];
    const job = await startVideoJob(videoModel("kling3_0"), { prompt: "the cup turns", resolution: "1920x1080" });
    expect(job.warnings).toEqual(["resolution: kling3_0 takes none, so it was left out"]);
    expect(standIn.generateCalls[0]).not.toHaveProperty("resolution");
    expect(job.settings).toEqual({});
  });

  it("says a job makes the settings the server filled in, as it used them", async () => {
    standIn.adjustments = {
      "params.resolution": { requested: "(unset)", used: "720p", reason: "default for model" },
      "params.duration": { requested: "(unset)", used: 5, reason: "default for model" },
      "params.mode": { requested: "t2v", used: "omni_reference", reason: "reference media was provided" },
    };
    const job = await startVideoJob(videoModel("seedance_2_5"), { prompt: "the cup turns", aspectRatio: "16:9" });
    expect(job.settings).toEqual({ aspectRatio: "16:9", resolution: "720p", duration: 5 });
  });

  // A model may refuse a whole job over a seed, after its quote passed.
  it("never sends a seed, or a setting Higgsfield's video models don't take, and says so", async () => {
    const started = await videoModel().doStart?.(startOptions({ seed: 42, fps: 24 }));
    expect(started?.warnings).toEqual([
      { type: "unsupported", feature: "fps" },
      { type: "unsupported", feature: "seed" },
    ]);
    expect(standIn.generateCalls[0]).not.toHaveProperty("seed");
    expect(standIn.generateCalls[0]).not.toHaveProperty("medias");
  });

  it("checks a job from a fresh connection: still running, then its clip", async () => {
    const model = videoModel();
    standIn.jobRunning = true;
    expect(await model.doStatus?.({ operation: { jobId: VIDEO_JOB_ID } })).toMatchObject({ status: "pending" });
    standIn.jobRunning = false;
    expect(await checkVideoJob(model, { jobId: VIDEO_JOB_ID })).toEqual({
      status: "completed",
      video: { type: "url", url: `${new URL(standIn.url).origin}/result.mp4`, mediaType: "video/mp4" },
    });
  });

  it("ends a job the server won't name, or an operation that names none", async () => {
    standIn.refusedJobId = VIDEO_JOB_ID;
    expect(await videoModel().doStatus?.({ operation: { jobId: VIDEO_JOB_ID } })).toMatchObject({
      status: "error",
      error: "Higgsfield refused jobs_wait: Job not found",
    });
    expect(await videoModel().doStatus?.({ operation: {} })).toMatchObject({
      status: "error",
      error: "This job names no Higgsfield job id.",
    });
  });
});

describe("catalogSettings", () => {
  it("offers choices, switches and bounded numbers beyond the node's own inputs, and nothing else", () => {
    const entry = {
      parameters: [
        { name: "duration", type: "number", min: 3, max: 15 },
        { name: "mode", required: "required", type: "string", options: ["text-to-video", "edit"] },
        { name: "genre", type: "string", options: ["auto", "noir"], default: "auto", description: "The film's genre." },
        { name: "generate_audio", type: "bool", default: false },
        { name: "cfg_scale", type: "number", min: 0, max: 1, default: 0.5 },
        { name: "width", type: "number" },
        { name: "preset_id", type: "string" },
        { name: "batch_size", type: "number", min: 1, max: 4 },
        { name: "multi_prompt", type: "object_array" },
      ],
    };
    expect(catalogSettings(entry)).toEqual([
      { name: "mode", required: true, kind: "choice", options: ["text-to-video", "edit"] },
      { name: "genre", description: "The film's genre.", kind: "choice", options: ["auto", "noir"], default: "auto" },
      { name: "generate_audio", kind: "switch", default: false },
      { name: "cfg_scale", kind: "number", min: 0, max: 1, default: 0.5 },
    ]);
  });
});

describe("offeredSettings", () => {
  const offered = catalogSettings({
    parameters: [
      { name: "mode", type: "string", options: ["text-to-video", "edit"] },
      { name: "generate_audio", type: "bool" },
    ],
  });
  it("keeps what the model offers with a value of its kind, and says what it left out", () => {
    expect(offeredSettings({ mode: "edit", generate_audio: "yes", genre: "noir" }, offered, "m")).toEqual({
      settings: { mode: "edit" },
      leftOut: ["generate_audio: m takes none, so it was left out", "genre: m takes none, so it was left out"],
    });
    expect(offeredSettings(undefined, offered, "m")).toEqual({ settings: {}, leftOut: [] });
  });
});

describe("higgsfieldImageJobs", () => {
  it("starts an image job priced first, names the job as its operation, and checks it from a fresh connection", async () => {
    standIn.adjustments = {
      aspect_ratio: { requested: "16:10", used: "3:2", reason: "closest match by log-ratio distance" },
      "params.quality": { requested: "(unset)", used: "2k", reason: "default for model" },
    };
    const jobs = higgsfieldImageJobs(server, "soul_2", { mediaCache: memoryCache(), videoCheckMs: 50 });
    const started = await jobs.start({
      prompt: "a red cup",
      references: [{ mediaType: "image/png", data: REFERENCE }],
      aspectRatio: "16:10",
    });
    expect(started).toEqual({
      operation: { jobId: JOB_ID },
      warnings: ["aspect_ratio: asked for 16:10, used 3:2 (closest match by log-ratio distance)"],
      notes: ["quality: used 2k (default for model)"],
      quote: { amount: 0.12, unit: "credits" },
      settings: { aspectRatio: "3:2" },
    });
    expectPricedOnceThenSubmitted();
    expect(standIn.generateCalls[0]).toMatchObject({ model: "soul_2", prompt: "a red cup", aspect_ratio: "16:10" });

    standIn.jobRunning = true;
    expect(await jobs.check({ jobId: JOB_ID })).toEqual({ status: "running" });
    standIn.jobRunning = false;
    expect(await jobs.check({ jobId: JOB_ID })).toEqual({
      status: "completed",
      image: { type: "url", url: `${new URL(standIn.url).origin}/result.png`, mediaType: "image/png" },
    });
    expect(await jobs.check({})).toEqual({ status: "failed", error: "This job names no Higgsfield job id." });
  });

  it("sends a size the model lists by its own name, and says what it made", async () => {
    standIn.resolutions = ["1k", "2k", "4k"];
    standIn.adjustments = { "params.quality": { requested: "(unset)", used: "high", reason: "default for model" } };
    const jobs = higgsfieldImageJobs(server, "nano_banana_2", { mediaCache: memoryCache() });
    const started = await jobs.start({ prompt: "a red cup", references: [], aspectRatio: "1:1", resolution: "2k" });
    expect(standIn.generateCalls[0]).toMatchObject({ model: "nano_banana_2", resolution: "2k" });
    expect(started.warnings).toEqual([]);
    expect(started.settings).toEqual({ aspectRatio: "1:1", resolution: "2k" });
  });

  // Sizes are names that don't compare as a clip's do, so none stands in.
  it("leaves out a size the model doesn't list, and says so", async () => {
    standIn.resolutions = ["1k"];
    const jobs = higgsfieldImageJobs(server, "nano_banana_2_lite", { mediaCache: memoryCache() });
    const started = await jobs.start({ prompt: "a red cup", references: [], resolution: "4k" });
    expect(standIn.generateCalls[0]).not.toHaveProperty("resolution");
    expect(started.warnings).toEqual(["resolution: nano_banana_2_lite makes no 4k image, so it was left out"]);
  });

  it("reads no catalog entry when no size is asked", async () => {
    const jobs = higgsfieldImageJobs(server, "soul_2", { mediaCache: memoryCache() });
    await jobs.start({ prompt: "a red cup", references: [] });
    expect(standIn.explores).toBe(0);
  });

  // A result's type is read from its file name as a space file's is, so the
  // file it is saved as keeps its own format.
  it("takes a GIF result for a GIF", async () => {
    standIn.resultImageName = "result.gif";
    const jobs = higgsfieldImageJobs(server, "soul_2", { mediaCache: memoryCache(), videoCheckMs: 50 });
    expect(await jobs.check({ jobId: JOB_ID })).toEqual({
      status: "completed",
      image: { type: "url", url: `${new URL(standIn.url).origin}/result.gif`, mediaType: "image/gif" },
    });
  });
});

describe("higgsfieldModels", () => {
  it("lists a video model only if it takes a start frame, which an edit tool doesn't", async () => {
    expect(await higgsfieldModels(server, "video")).toEqual([
      {
        id: "grok_video_v15_lite",
        label: "Grok Imagine Video 1.5 Lite",
        takes: { references: [], frames: ["start"] },
        resolutions: ["480p", "720p", "1080p"],
        settings: [],
      },
      {
        id: "seedance1_5",
        label: "Seedance 1.5 Pro",
        takes: { references: [], frames: ["start", "end"] },
        resolutions: ["480p", "720p", "1080p"],
        settings: [
          {
            name: "generate_audio",
            description: "Generate native audio for the video. Set false for a silent video.",
            kind: "switch",
            default: true,
          },
        ],
      },
    ]);
  });

  it("lists each image model with the sizes it names", async () => {
    standIn.imageModels = [
      {
        id: "flux_2",
        name: "FLUX.2",
        output_type: "image",
        parameters: [{ name: "resolution", type: "string", options: ["1k", "2k"], default: "1k" }],
      },
      { id: "soul_2", name: "Soul 2", output_type: "image", parameters: [] },
    ];
    expect(await higgsfieldModels(server, "image")).toEqual([
      { id: "flux_2", label: "FLUX.2", resolutions: ["1k", "2k"] },
      { id: "soul_2", label: "Soul 2", resolutions: [] },
    ]);
  });

  it("lists a video model taking only reference images, as Kling 3.0 Omni does", async () => {
    standIn.extraVideoModels = [
      {
        id: "kling_o3_image_reference",
        name: "Kling 3.0 Omni",
        output_type: "video",
        medias: [{ name: "medias", type: "image", roles: ["image_references"] }],
      },
    ];
    expect(await higgsfieldModels(server, "video")).toContainEqual({
      id: "kling_o3_image_reference",
      label: "Kling 3.0 Omni",
      takes: { references: ["image"], frames: [] },
      resolutions: [],
      settings: [],
    });
  });
});

describe("higgsfieldVideoInputs", () => {
  it("reads what a model takes from its catalog entry's roles, and asks once a while", async () => {
    standIn.videoRoles = ["start_image", "image_references", "video_references"];
    const inputs = higgsfieldVideoInputs(server, "inputs_probe_model", { mediaCache: memoryCache() });
    expect(await inputs()).toEqual({ references: ["image", "video"], frames: ["start"] });
    expect(await inputs()).toEqual({ references: ["image", "video"], frames: ["start"] });
    expect(standIn.explores).toBe(1);
  });
});

describe("wholeRatio", () => {
  it("writes a decimal ratio in whole terms and leaves a whole one alone", () => {
    expect(wholeRatio("1.85:1")).toBe("37:20");
    expect(wholeRatio("1:2.39")).toBe("100:239");
    expect(wholeRatio("1.90:1")).toBe("19:10");
    expect(wholeRatio("16:9")).toBe("16:9");
  });
});
