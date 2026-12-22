import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MockImageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it } from "vitest";
import { loadGlobalConfig } from "../../src/config/loadConfig.ts";
import type { ImageCallOptions, ImageCheck, ProviderImageJobs } from "../../src/protocol/imageGeneration.ts";
import { SetupError } from "../../src/protocol/setupNeed.ts";
import { ChatImageError, makeChatImage } from "../../src/server/chatImages.ts";
import { createJobRunner } from "../../src/server/jobRunner.ts";
import type { JobRecord } from "../../src/server/jobs.ts";
import type { ResolvedImageModel } from "../../src/server/mediaModels.ts";
import { keepChatImage, openThread, runChatTurn } from "../../src/server/threads.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";
import { memoryJobStore } from "../support/memoryJobStore.ts";

// A chat card's Generate: one image on the model it names, kept with the
// thread. Mock models stand in for the configured providers, and a runner over
// a store the test holds for the jobs one makes its images as.

const A = "a".repeat(32);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let space: string;
let calls: ImageCallOptions[];

beforeEach(async () => {
  isolateConfig();
  space = tempSpace("pragma-chat-images-");
  calls = [];
  await runChatTurn(space, { thread: A, scope: "", message: "a fox?" }, async () => ({ reply: "Here's a card." }), {
    title: async () => undefined,
  });
});

const direct = (generate?: () => Promise<never>): ResolvedImageModel => ({
  model: new MockImageModelV4({
    doGenerate: async (options) => {
      calls.push(options);
      if (generate) return generate();
      return {
        images: [PNG],
        warnings: [{ type: "other", message: "aspect_ratio: asked for 16:9, used 3:2" }],
        response: { timestamp: new Date(), modelId: "m", headers: undefined },
      };
    },
  }),
  providerId: "test",
  modelId: "m",
});

const request = { id: A, card: "c1", prompt: "a red fox, in snow at dusk", model: "test/m", aspectRatio: "16:9" };

// What `promise` was refused with: its status and message, or the error
// itself when it isn't the request's own.
async function refusal(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error instanceof ChatImageError ? [error.status, error.message] : error;
  }
}

// A provider whose images are jobs, done once `ready` says so, with a runner
// that keeps them with the thread as the host's does.
function jobProvider(check: () => Promise<ImageCheck>) {
  const records = new Map<string, JobRecord>();
  const store = memoryJobStore(records);
  const starts: unknown[] = [];
  const jobs: ProviderImageJobs = {
    start: async (started) => {
      starts.push(started);
      return { operation: { jobId: "img-1" }, warnings: ["quality: used 2k"], notes: [] };
    },
    check,
  };
  const resolve = (): ResolvedImageModel => ({ ...direct(), jobs });
  const runner = createJobRunner({
    store: () => store,
    resolve: () => {
      throw new Error("no video models here");
    },
    resolveImage: resolve,
    sleep: () => new Promise((wake) => setTimeout(wake, 1)),
    now: Date.now,
    spaceRoot: (spaceId) => loadGlobalConfig().spaces?.[spaceId]?.path,
    keepChatImage: async ({ spaceId, model, thread }, image) =>
      (
        await keepChatImage(
          spaceId,
          thread.id,
          { card: thread.card, model, prompt: thread.prompt, references: thread.references },
          image,
        )
      )?.name,
  });
  return { records, starts, seams: { resolve, runner, jobs: store } };
}

const made = async (): Promise<ImageCheck> => ({
  status: "completed",
  image: { type: "base64", data: Buffer.from(PNG).toString("base64"), mediaType: "image/png" },
});

async function cardImages(): Promise<unknown> {
  const entries = (await openThread(space, A))?.entries ?? [];
  return entries.flatMap((entry) => (entry.kind === "card" ? (entry.images ?? []) : []));
}

describe("makeChatImage", () => {
  it("makes one image on the model the card names, at its ratio, and keeps it with the thread", async () => {
    const refs: (string | undefined)[] = [];
    const result = await makeChatImage(space, request, undefined, {
      resolve: (ref) => {
        refs.push(ref);
        return direct();
      },
    });
    expect(result).toEqual({
      image: { name: "a red fox 1.png", model: "test/m", prompt: request.prompt },
      warnings: ["aspect_ratio: asked for 16:9, used 3:2"],
    });
    expect(refs).toEqual(["test/m"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ prompt: request.prompt, aspectRatio: "16:9", n: 1 });
    expect(await cardImages()).toEqual([result.image]);
    expect(readdirSync(space)).toEqual([]);
  });

  it("follows a job model's image to the thread, and drops the job once it has the image", async () => {
    const { records, starts, seams } = jobProvider(made);
    const result = await makeChatImage(space, request, undefined, seams);
    expect(result).toEqual({
      image: { name: "a red fox 1.png", model: "test/m", prompt: request.prompt },
      warnings: ["quality: used 2k"],
    });
    expect(starts).toEqual([{ prompt: request.prompt, references: [], aspectRatio: "16:9" }]);
    expect(await cardImages()).toEqual([result.image]);
    expect(records.size).toBe(0);
    expect(readdirSync(space)).toEqual([]);
  });

  it("sends the card's size to a job model, and refuses one that isn't a size name before anything is paid for", async () => {
    const { starts, seams } = jobProvider(made);
    await makeChatImage(space, { ...request, resolution: "2k" }, undefined, seams);
    expect(starts).toEqual([{ prompt: request.prompt, references: [], aspectRatio: "16:9", resolution: "2k" }]);
    expect(await refusal(makeChatImage(space, { ...request, resolution: "2 k" }, undefined, seams))).toEqual([
      400,
      `Resolution "2 k" isn't a size name, such as 2k`,
    ]);
    expect(starts).toHaveLength(1);
  });

  it("says why a job ended without its image", async () => {
    const { records, seams } = jobProvider(async () => ({ status: "failed", error: "Content flagged." }));
    expect(await refusal(makeChatImage(space, request, undefined, seams))).toEqual([502, "Content flagged."]);
    expect(records.size).toBe(0);
    expect(await cardImages()).toEqual([]);
  });

  it("keeps a job's image with the thread after the request stops waiting", async () => {
    let ready = false;
    const { records, seams } = jobProvider(async () => (ready ? made() : { status: "running" }));
    const stop = new AbortController();
    const waiting = makeChatImage(space, request, stop.signal, seams);
    await expect.poll(() => records.size).toBe(1);
    stop.abort();
    expect(await refusal(waiting)).toEqual([
      502,
      "Stopped waiting for the image. It is still being made, and Pragma keeps it with this thread when it's done.",
    ]);
    ready = true;
    await expect.poll(cardImages).toEqual([{ name: "a red fox 1.png", model: "test/m", prompt: request.prompt }]);
  });

  it("asks for no image for a thread that's gone", async () => {
    const other = { ...request, id: "b".repeat(32) };
    expect(await refusal(makeChatImage(space, other, undefined, { resolve: () => direct() }))).toEqual([
      404,
      "No such thread",
    ]);
    expect(calls).toEqual([]);
  });

  it("passes a setting to fix through with its link, and refuses a model it can't resolve", async () => {
    const setup = new SetupError("No image model selected.", { kind: "defaultModel", output: "image" });
    const unset = () => {
      throw setup;
    };
    expect(await refusal(makeChatImage(space, request, undefined, { resolve: unset }))).toBe(setup);
    const unknown = () => {
      throw new Error('Unknown image model "test/x".');
    };
    expect(await refusal(makeChatImage(space, request, undefined, { resolve: unknown }))).toEqual([
      400,
      'Unknown image model "test/x".',
    ]);
  });

  const resolveAs = (modelId: string) => (): ResolvedImageModel => ({ ...direct(), modelId });

  // A space's image, and one made in the thread first.
  async function twoReferences() {
    mkdirSync(path.join(space, "art"));
    writeFileSync(path.join(space, "art", "fox.png"), PNG);
    await makeChatImage(space, request, undefined, { resolve: () => direct() });
    calls = [];
    return [
      { pin: 1, path: "art/fox.png" },
      { pin: 3, image: "a red fox 1.png" },
    ];
  }

  it("sends a card's references, a space's image and the thread's own, naming them in the model's words", async () => {
    const references = await twoReferences();
    const prompt = "The fox of @image_1 under the sky of @image_3";
    // OpenAI's prompting guide names each input "image 1" and on.
    const result = await makeChatImage(space, { ...request, prompt, references }, undefined, {
      resolve: resolveAs("gpt-image-1"),
    });

    expect(calls[0].prompt).toBe("The fox of image 1 under the sky of image 2");
    expect(calls[0].files).toHaveLength(2);
    // Kept as the user wrote it, its file named without the mentions.
    expect(result.image).toEqual({ name: "The fox of under the 1.png", model: "test/gpt-image-1", prompt, references });
    expect(await cardImages()).toContainEqual(result.image);
  });

  it("leaves out references past the model's count, keeping only those sent, and refuses a prompt naming one", async () => {
    const references = await twoReferences();
    const one = [...references, { pin: 4, path: "art/fox.png" }, { pin: 5, path: "art/fox.png" }];
    const result = await makeChatImage(space, { ...request, references: one }, undefined, {
      resolve: resolveAs("gemini-2.5-flash-image"),
    });
    expect(calls[0].files).toHaveLength(3);
    expect(result.warnings[0]).toBe("test/gemini-2.5-flash-image takes 3 reference images, so image_5 was left out");
    expect(result.image.references).toEqual(one.slice(0, 3));

    const naming = { ...request, prompt: "Use @image_5", references: one };
    expect(
      await refusal(makeChatImage(space, naming, undefined, { resolve: resolveAs("gemini-2.5-flash-image") })),
    ).toEqual([
      400,
      "The prompt names @image_5, but test/gemini-2.5-flash-image takes 3 reference images, so image_5 was left out",
    ]);
    const unsent = { ...request, prompt: "Use @image_2", references };
    expect(await refusal(makeChatImage(space, unsent, undefined, { resolve: () => direct() }))).toEqual([
      400,
      "The prompt names @image_2, but no image is sent for it",
    ]);
    expect(calls).toHaveLength(1);
  });

  it("refuses a reference it can't read before anything is paid for", async () => {
    const gone = { ...request, references: [{ pin: 1, path: "art/gone.png" }] };
    expect(await refusal(makeChatImage(space, gone, undefined, { resolve: () => direct() }))).toEqual([
      400,
      "@image_1: no image at `art/gone.png`.",
    ]);
    const other = { ...request, references: [{ pin: 2, image: "not made here 1.png" }] };
    expect(await refusal(makeChatImage(space, other, undefined, { resolve: () => direct() }))).toEqual([
      400,
      '@image_2: this thread keeps no image named "not made here 1.png".',
    ]);
    expect(calls).toEqual([]);
  });

  it("records a job model's references with the image it keeps", async () => {
    const references = await twoReferences();
    const { starts, seams } = jobProvider(made);
    const result = await makeChatImage(space, { ...request, references }, undefined, seams);
    expect(starts).toEqual([expect.objectContaining({ references: [expect.anything(), expect.anything()] })]);
    expect(result.image.references).toEqual(references);
    expect(await cardImages()).toContainEqual({ ...result.image });
  });

  it("says a provider's failure in its own words, keeping nothing", async () => {
    const failing = () =>
      direct(async () => {
        throw new Error("Quota exceeded.");
      });
    expect(await refusal(makeChatImage(space, request, undefined, { resolve: failing }))).toEqual([
      502,
      "Quota exceeded.",
    ]);
    expect(await cardImages()).toEqual([]);
  });
});
