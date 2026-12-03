import { readdirSync } from "node:fs";
import { MockImageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it } from "vitest";
import { loadGlobalConfig } from "../../src/config/loadConfig.ts";
import type { ImageCallOptions, ImageCheck, ProviderImageJobs } from "../../src/protocol/imageGeneration.ts";
import { SetupError } from "../../src/protocol/setupNeed.ts";
import { ChatImageError, makeChatImage } from "../../src/server/chatImages.ts";
import { keepChatImage, openChat, runChatTurn } from "../../src/server/chats.ts";
import { createJobRunner } from "../../src/server/jobRunner.ts";
import type { JobRecord } from "../../src/server/jobs.ts";
import type { ResolvedImageModel } from "../../src/server/mediaModels.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";
import { memoryJobStore } from "../support/memoryJobStore.ts";

// A chat card's Generate: one image on the model it names, kept with the
// chat. Mock models stand in for the configured providers, and a runner over
// a store the test holds for the jobs one makes its images as.

const A = "a".repeat(32);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let space: string;
let calls: ImageCallOptions[];

beforeEach(async () => {
  isolateConfig();
  space = tempSpace("pragma-chat-images-");
  calls = [];
  await runChatTurn(space, { chat: A, scope: "", message: "a fox?" }, async () => ({ reply: "Here's a card." }), {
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
// that keeps them with the chat as the host's does.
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
    keepChatImage: async ({ spaceId, model, chat }, image) =>
      (await keepChatImage(spaceId, chat.id, { card: chat.card, model, prompt: chat.prompt }, image))?.name,
  });
  return { records, starts, seams: { resolve, runner, jobs: store } };
}

const made = async (): Promise<ImageCheck> => ({
  status: "completed",
  image: { type: "base64", data: Buffer.from(PNG).toString("base64"), mediaType: "image/png" },
});

async function cardImages(): Promise<unknown> {
  const entries = (await openChat(space, A))?.entries ?? [];
  return entries.flatMap((entry) => (entry.kind === "card" ? (entry.images ?? []) : []));
}

describe("makeChatImage", () => {
  it("makes one image on the model the card names, at its ratio, and keeps it with the chat", async () => {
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

  it("follows a job model's image to the chat, and drops the job once it has the image", async () => {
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

  it("says why a job ended without its image", async () => {
    const { records, seams } = jobProvider(async () => ({ status: "failed", error: "Content flagged." }));
    expect(await refusal(makeChatImage(space, request, undefined, seams))).toEqual([502, "Content flagged."]);
    expect(records.size).toBe(0);
    expect(await cardImages()).toEqual([]);
  });

  it("keeps a job's image with the chat after the request stops waiting", async () => {
    let ready = false;
    const { records, seams } = jobProvider(async () => (ready ? made() : { status: "running" }));
    const stop = new AbortController();
    const waiting = makeChatImage(space, request, stop.signal, seams);
    await expect.poll(() => records.size).toBe(1);
    stop.abort();
    expect(await refusal(waiting)).toEqual([
      502,
      "Stopped waiting for the image. It is still being made, and Pragma keeps it with this chat when it's done.",
    ]);
    ready = true;
    await expect.poll(cardImages).toEqual([{ name: "a red fox 1.png", model: "test/m", prompt: request.prompt }]);
  });

  it("asks for no image for a chat that's gone", async () => {
    const other = { ...request, id: "b".repeat(32) };
    expect(await refusal(makeChatImage(space, other, undefined, { resolve: () => direct() }))).toEqual([
      404,
      "No such chat",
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
