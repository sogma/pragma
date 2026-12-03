// A chat image card's Generate: one image made on the model the card names
// and kept with its chat, never in the space, so it asks for no permission.
// A model whose provider makes images as jobs has its job recorded and
// followed as a Flow's is (docs/architecture.md, Space identity and state
// ownership), so an image started before Pragma closes still reaches its chat.
import { randomBytes } from "node:crypto";
import type { ChatImageRequestBody, ChatImageResponse } from "../protocol/api.ts";
import { callImageModel, type ImageResult } from "../protocol/imageGeneration.ts";
import { SetupError } from "../protocol/setupNeed.ts";
import { jobSettings } from "../protocol/videoGeneration.ts";
import { chatStore } from "./chatStore.ts";
import { chatImageStem, keepChatImage, registeredSpaceId } from "./chats.ts";
import { type JobOutcome, type JobRunner, jobRunner } from "./jobRunner.ts";
import { type JobRecord, type JobStore, jobStore, jobSummary } from "./jobs.ts";
import { type ResolvedImageModel, resolveImageModel } from "./mediaModels.ts";

/** Why no image came, with the status that says what to fix: 404 for a
 * chat that's gone, 400 for the request or the model's ref, 502 for the
 * provider. */
export class ChatImageError extends Error {
  readonly status: 400 | 404 | 502;

  constructor(message: string, status: 400 | 404 | 502) {
    super(message);
    this.name = "ChatImageError";
    this.status = status;
  }
}

/** What tests stand in for the configured models and the job runner. */
export interface ChatImageSeams {
  resolve?: (ref: string | undefined) => ResolvedImageModel;
  runner?: JobRunner;
  jobs?: JobStore;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

// A setting to fix goes through as it is, its link to Settings with it.
function failed(error: unknown, status: 400 | 502): never {
  if (error instanceof SetupError) throw error;
  throw new ChatImageError(messageOf(error), status);
}

/** Makes one image from a chat's card and keeps it with the chat. */
export async function makeChatImage(
  spaceRoot: string,
  { id: chat, card, prompt, model: ref, aspectRatio }: ChatImageRequestBody,
  signal?: AbortSignal,
  { resolve = resolveImageModel, runner = jobRunner(), jobs = jobStore() }: ChatImageSeams = {},
): Promise<ChatImageResponse> {
  const spaceId = registeredSpaceId(spaceRoot);
  // Asked before anything is paid for.
  if ((await chatStore().read(spaceId, chat)) === undefined) throw new ChatImageError("No such chat", 404);
  let resolved: ResolvedImageModel;
  try {
    resolved = resolve(ref);
  } catch (error) {
    failed(error, 400);
  }
  const model = `${resolved.providerId}/${resolved.modelId}`;
  const ratio = aspectRatio as `${number}:${number}` | undefined;

  const maker = resolved.jobs;
  if (maker) {
    let job: JobRecord;
    try {
      ({ job } = await runner.begin(
        {
          kind: "image",
          // Each click makes a new image, so no two jobs share inputs to join.
          digest: randomBytes(32).toString("hex"),
          take: 1,
          spaceId,
          document: "",
          folder: "",
          folderName: "",
          stem: chatImageStem(prompt),
          prefix: "",
          model,
          summary: jobSummary(prompt),
          settings: jobSettings({ aspectRatio }),
          chat: { id: chat, card, prompt },
        },
        () => maker.start({ prompt, references: [], aspectRatio: ratio }),
      ));
    } catch (error) {
      failed(error, 502);
    }
    runner.follow(job);
    let outcome: JobOutcome;
    try {
      outcome = await runner.collect(job, signal);
    } catch (error) {
      if (!signal?.aborted) failed(error, 502);
      throw new ChatImageError(
        "Stopped waiting for the image. It is still being made, and Pragma keeps it with this chat when it's done.",
        502,
      );
    }
    // This request had the outcome, and no list shows a chat's job.
    await jobs.remove(job.id);
    if (outcome.file === undefined) throw new ChatImageError(outcome.error, 502);
    return { image: { name: outcome.file, model, prompt }, warnings: job.provider?.warnings ?? [] };
  }

  let result: ImageResult;
  try {
    result = await callImageModel(resolved.model, { prompt, references: [], aspectRatio: ratio, signal });
  } catch (error) {
    failed(error, 502);
  }
  const image = await keepChatImage(
    spaceId,
    chat,
    { card, model, prompt },
    { mediaType: result.mediaType, data: result.data },
  );
  if (!image) throw new ChatImageError("No such chat", 404);
  return { image, warnings: result.warnings };
}
