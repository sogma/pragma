import type { GenerateObjectsRequestBody, GenerateOptionsRequestBody, GenerateRequestBody } from "../protocol/api.ts";
import {
  dispatchGenerate,
  dispatchGenerateObjects,
  dispatchGenerateOptions,
  type GenerationLook,
} from "../protocol/textGeneration.ts";
import type {
  ContextFile,
  GenerateEnvelope,
  GenerateImageInput,
  GenerateResult,
  ObjectsResult,
  OptionsResult,
} from "../protocol/types.ts";

// What every generation request sends, as the dispatch takes it.
function envelopeOf(body: GenerateRequestBody, context?: ContextFile[]): GenerateEnvelope {
  const images: Record<string, GenerateImageInput> = {};
  for (const [key, image] of Object.entries(body.images ?? {})) {
    images[key] = { mediaType: image.mediaType as GenerateImageInput["mediaType"], data: image.data };
  }
  return { instruction: body.instruction, values: body.values ?? {}, images, context };
}

/** The "run a generation" dispatch — the capability/grant check (does this
 * Flow declare, and currently hold, the "generateText" capability) happens in
 * flowAccess.ts before this is ever called, the same "check there, dispatch
 * here" split /api/flow/read follows for its own capability. */
export async function runGenerate(
  body: GenerateRequestBody,
  signal?: AbortSignal,
  context?: ContextFile[],
  look?: GenerationLook,
): Promise<GenerateResult> {
  return dispatchGenerate(envelopeOf(body, context), body.model, signal, look, body.effort);
}

/** The generateOptions counterpart to the generation dispatch above — same
 * check/dispatch split (the capability/grant check happens in flowAccess.ts
 * before this runs). */
export async function runGenerateOptions(
  body: GenerateOptionsRequestBody,
  signal?: AbortSignal,
  context?: ContextFile[],
  look?: GenerationLook,
): Promise<OptionsResult> {
  const envelope = { ...envelopeOf(body, context), numOptions: body.numOptions };
  return dispatchGenerateOptions(envelope, body.model, signal, look, body.effort);
}

/** The generateObjects counterpart, under the same split. */
export async function runGenerateObjects(
  body: GenerateObjectsRequestBody,
  signal?: AbortSignal,
  context?: ContextFile[],
  look?: GenerationLook,
): Promise<ObjectsResult> {
  const count = body.numObjects;
  const envelope = { ...envelopeOf(body, context), ...(count === undefined ? {} : { numObjects: count }) };
  return dispatchGenerateObjects(envelope, body.model, signal, look, body.effort);
}
