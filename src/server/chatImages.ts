// A chat image card's Generate: one image made on the model the card names
// and kept with its thread, never in the space, so it asks for no permission.
// An image a provider makes as a job is recorded and followed as a Flow's is
// (docs/architecture.md, Space identity and state ownership), so one started
// before Pragma closes still reaches its thread.
import { randomBytes } from "node:crypto";
import type { ChatImageReference, ChatImageRequestBody, ChatImageResponse } from "../protocol/api.ts";
import { callImageModel, type ImageResult } from "../protocol/imageGeneration.ts";
import { isImageResolution } from "../protocol/imageResolution.ts";
import { SetupError } from "../protocol/setupNeed.ts";
import { imageJobSettings } from "../protocol/videoGeneration.ts";
import { type CallFacts, recordCall } from "./generationLog.ts";
import { type JobOutcome, type JobRunner, jobRunner } from "./jobRunner.ts";
import { type JobRecord, type JobStore, jobStore, jobSummary } from "./jobs.ts";
import { type ResolvedImageModel, resolveImageModel } from "./mediaModels.ts";
import { modelSupport } from "./modelSupport.ts";
import { keptReferences, ReferencesRefused } from "./referenceImages.ts";
import { readRasterImage } from "./spaceFiles.ts";
import { threadScope } from "./threadLog.ts";
import { threadStore } from "./threadStore.ts";
import { chatImageStem, keepChatImage, readChatPicture, registeredSpaceId, requireThreadView } from "./threads.ts";

/** Why no image came, with the status that says what to fix: 404 for a
 * thread that's gone, 400 for the request or the model's ref, 502 for the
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

type ReadReference = ChatImageReference & { mediaType: string; data: Uint8Array };

// A card's references as sent: a space's image read as the assistant reads
// one, a thread's image only from this thread.
async function readReferences(
  spaceRoot: string,
  spaceId: string,
  thread: string,
  references: readonly ChatImageReference[],
): Promise<ReadReference[]> {
  return Promise.all(
    references.map(async (reference) => {
      const named = `@image_${reference.pin}`;
      if ("image" in reference) {
        const image = await readChatPicture(spaceId, thread, reference.image).catch((error: Error) => {
          throw new ChatImageError(`${named}: ${error.message}.`, 400);
        });
        if (!image) throw new ChatImageError(`${named}: this thread keeps no image named "${reference.image}".`, 400);
        return { ...reference, ...image };
      }
      try {
        return { ...reference, ...(await readRasterImage(spaceRoot, reference.path)) };
      } catch (error) {
        const gone = (error as NodeJS.ErrnoException).code === "ENOENT";
        throw new ChatImageError(`${named}: ${gone ? `no image at \`${reference.path}\`` : messageOf(error)}.`, 400);
      }
    }),
  );
}

/** Makes one image from a thread's card and keeps it with the thread. */
export async function makeChatImage(
  spaceRoot: string,
  {
    id: thread,
    card,
    prompt: asked,
    model: ref,
    aspectRatio,
    resolution,
    references: given = [],
  }: ChatImageRequestBody,
  signal?: AbortSignal,
  {
    resolve = resolveImageModel,
    runner = jobRunner(),
    jobs = jobStore(),
    sandboxId,
  }: ChatImageSeams & { sandboxId?: string } = {},
): Promise<ChatImageResponse> {
  const spaceId = registeredSpaceId(spaceRoot);
  // Asked before anything is paid for.
  const events = await threadStore().read(spaceId, thread);
  if (events === undefined) throw new ChatImageError("No such thread", 404);
  requireThreadView(events, sandboxId);
  if (sandboxId && given.length) throw new ChatImageError("A sandbox image uses its confirmed prompt only.", 400);
  if (resolution !== undefined && !isImageResolution(resolution)) {
    throw new ChatImageError(`Resolution "${resolution}" isn't a size name, such as 2k`, 400);
  }
  let resolved: ResolvedImageModel;
  try {
    resolved = resolve(ref);
  } catch (error) {
    failed(error, 400);
  }
  const model = `${resolved.providerId}/${resolved.modelId}`;
  const ratio = aspectRatio as `${number}:${number}` | undefined;
  const read = await readReferences(spaceRoot, spaceId, thread, given);
  const support = modelSupport(resolved.modelId, resolved.host);
  let sent: ReturnType<typeof keptReferences<ReadReference>>;
  try {
    sent = keptReferences(asked, "image", read, support.references.image, support.mention.image, model);
  } catch (error) {
    if (error instanceof ReferencesRefused) throw new ChatImageError(error.message, 400);
    throw error;
  }
  const { prompt } = sent;
  const references = sent.kept.map(({ mediaType, data }) => ({ mediaType, data }));
  // Recorded as the user named them, the bytes left to where they are kept.
  const madeFrom = given.filter((reference) => sent.kept.some((kept) => kept.pin === reference.pin));
  const calledAt = Date.now();
  const logged = (facts: Pick<CallFacts, "outcome"> & Partial<CallFacts>) =>
    recordCall(spaceId, {
      media: "image",
      thread,
      scope: threadScope(events),
      model,
      prompt,
      settings: {
        ...(aspectRatio ? { aspectRatio } : {}),
        ...(resolution ? { resolution } : {}),
        ...(references.length ? { references: references.length } : {}),
      },
      files: madeFrom.flatMap((reference) => ("path" in reference ? [reference.path] : [])),
      ms: Date.now() - calledAt,
      ...facts,
    });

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
          stem: chatImageStem(asked),
          prefix: "",
          model,
          summary: jobSummary(asked),
          settings: imageJobSettings(aspectRatio, resolution),
          thread: { id: thread, card, prompt: asked, ...(madeFrom.length && { references: madeFrom }) },
        },
        () => maker.start({ prompt, references, aspectRatio: ratio, resolution }),
      ));
    } catch (error) {
      await logged({ outcome: "failed", error: messageOf(error) });
      failed(error, 502);
    }
    const quote = job.provider?.quote;
    await logged({
      outcome: "started",
      job: job.id,
      warnings: [...sent.warnings, ...(job.provider?.warnings ?? [])],
      notes: job.provider?.notes,
      ...(quote ? { cost: quote } : {}),
    });
    runner.follow(job);
    let outcome: JobOutcome;
    try {
      outcome = await runner.collect(job, signal);
    } catch (error) {
      if (!signal?.aborted) failed(error, 502);
      throw new ChatImageError(
        "Stopped waiting for the image. It is still being made, and Pragma keeps it with this thread when it's done.",
        502,
      );
    }
    // This request had the outcome, and no list shows a thread's job.
    await jobs.remove(job.id);
    if (outcome.file === undefined) throw new ChatImageError(outcome.error, 502);
    return {
      image: { name: outcome.file, model, prompt: asked, ...(madeFrom.length && { references: madeFrom }) },
      warnings: [...sent.warnings, ...(job.provider?.warnings ?? [])],
    };
  }

  let result: ImageResult;
  try {
    result = await callImageModel(resolved.model, { prompt, references, aspectRatio: ratio, resolution, signal });
  } catch (error) {
    await logged({ outcome: "failed", error: messageOf(error) });
    failed(error, 502);
  }
  const image = await keepChatImage(
    spaceId,
    thread,
    { card, model, prompt: asked, references: madeFrom },
    { mediaType: result.mediaType, data: result.data },
  );
  if (!image) throw new ChatImageError("No such thread", 404);
  await logged({
    outcome: "answered",
    outputs: [image.name],
    warnings: [...sent.warnings, ...result.warnings],
    notes: result.notes,
    ...(result.cost ? { cost: result.cost } : {}),
  });
  return { image, warnings: [...sent.warnings, ...result.warnings] };
}
