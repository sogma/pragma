// Generative fill: the selected area of a canvas painted anew by a model that
// takes a mask, for a layer of its own. The model is sent what lies beneath
// that layer and nothing above it, so a grade over the whole canvas isn't
// drawn into the picture it then changes again. Nothing is written here: the
// editor places the layer, as it does an imported image.
//
// The canvas leaves this machine for a provider, so its text is read through
// the doorway that refuses a private document (docs/architecture.md).
import type { CanvasFillRequestBody, CanvasFillResponse } from "../protocol/api.ts";
import { type AreaBox, areaBox } from "../protocol/canvasArea.ts";
import { UndrawableCanvas } from "../protocol/canvasCompile.ts";
import { callImageModel, type ImageResult } from "../protocol/imageGeneration.ts";
import { SetupError } from "../protocol/setupNeed.ts";
import { RASTER_IMAGE_MEDIA_TYPES, type RasterImageMediaType } from "../protocol/types.ts";
import { type FoundCanvas, findCanvasInText, pictureBeneath } from "./canvasPicture.ts";
import {
  areaCoverage,
  cutLayer,
  type FillWindow,
  fillGround,
  fillWindow,
  layerAlpha,
  maskPixels,
  sentPixels,
} from "./fillArea.ts";
import { changedPixels } from "./fillMask.ts";
import { type CallFacts, recordCall, spaceIdOf } from "./generationLog.ts";
import { type ImageProcessor, imageProcessor } from "./imageProcessor.ts";
import { type ResolvedImageModel, resolveImageModel } from "./mediaModels.ts";
import { modelSupport } from "./modelSupport.ts";
import { formatWithinRoot, resolveRootedPath } from "./rootedFiles.ts";
import { PrivateDocumentError, readRasterImage, readRootedFile, revisionOf } from "./spaceFiles.ts";

/** Why an area wasn't filled, with the status that says what to fix: 409 for
 * a canvas that changed, 403 for a private one, 400 for the rest of the
 * request, 422 for a canvas that can't be drawn, 502 for the provider. */
export class CanvasFillError extends Error {
  readonly status: 400 | 403 | 409 | 422 | 502;

  constructor(message: string, status: CanvasFillError["status"]) {
    super(message);
    this.name = "CanvasFillError";
    this.status = status;
  }
}

/** What tests stand in for the configured models. */
export interface CanvasFillSeams {
  resolve?: (ref: string | undefined) => ResolvedImageModel;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function failed(error: unknown, status: 400 | 502): never {
  if (error instanceof SetupError) throw error;
  throw new CanvasFillError(messageOf(error), status);
}

/** Fills the area and answers with its layer's picture and place. */
export async function fillCanvas(
  spaceRoot: string,
  { path, revision, area, above, prompt, model: ref, references: paths = [] }: CanvasFillRequestBody,
  signal?: AbortSignal,
  { resolve = resolveImageModel }: CanvasFillSeams = {},
): Promise<CanvasFillResponse> {
  const found = await readCanvas(spaceRoot, path, revision);
  let resolved: ResolvedImageModel;
  try {
    resolved = resolve(ref);
  } catch (error) {
    failed(error, 400);
  }
  const model = `${resolved.providerId}/${resolved.modelId}`;
  if (!resolved.fill) throw new CanvasFillError(`${resolved.modelId} can't fill part of a picture.`, 400);
  // The canvas and its mask go as two of the pictures the model counts.
  const limit = modelSupport(resolved.modelId, resolved.host).references.image;
  if (limit !== undefined && paths.length > limit - 2) {
    throw new CanvasFillError(`${resolved.modelId} takes ${limit - 2} reference images here.`, 400);
  }
  const references = await Promise.all(
    paths.map((each) =>
      readRasterImage(spaceRoot, each).catch((error: NodeJS.ErrnoException) => {
        const why = error.code === "ENOENT" ? `There is no image at \`${each}\`.` : messageOf(error);
        throw new CanvasFillError(why, 400);
      }),
    ),
  );

  const window = fillWindow(fillGround(found.canvas, area), areaBox(area), resolved.fill);
  const covered = areaCoverage(area, window);
  if (!covered.some((share) => share > 0)) throw new CanvasFillError("The selection is outside the canvas.", 400);
  const processor = imageProcessor();
  const drawn = await drawnBeneath(found, above, window, processor);
  const { opaque, alpha: beneath } = sentPixels(window.sent, drawn);
  const base = await processor.writePng(opaque, "opaque");
  const mask = await processor.writePng(maskPixels(covered, window.sent), "mask");

  const calledAt = Date.now();
  const logged = (facts: Pick<CallFacts, "outcome"> & Partial<CallFacts>) =>
    recordCall(spaceIdOf(spaceRoot), {
      media: "image",
      model,
      prompt,
      settings: { fill: true, ...(references.length ? { references: references.length } : {}) },
      files: [path, ...paths],
      ms: Date.now() - calledAt,
      ...facts,
    });
  let result: ImageResult;
  try {
    result = await callImageModel(resolved.model, {
      prompt: maskedPrompt(prompt),
      references: [base, ...references],
      mask: mask.data,
      signal,
    });
  } catch (error) {
    await logged({ outcome: "failed", error: messageOf(error) });
    failed(error, 502);
  }
  await logged({
    outcome: "answered",
    warnings: result.warnings,
    notes: result.notes,
    ...(result.cost ? { cost: result.cost } : {}),
  });

  const { mediaType, data } = result;
  if (!(RASTER_IMAGE_MEDIA_TYPES as readonly string[]).includes(mediaType)) {
    throw new CanvasFillError(`The model answered with ${mediaType}, which Pragma can't draw.`, 502);
  }
  const made = await processor
    .readPixels({ mediaType: mediaType as RasterImageMediaType, data }, { size: window.sent })
    .catch((error: unknown) => failed(error, 502));
  const alpha = layerAlpha(covered, beneath, window);
  const layer = cutLayer(made, alpha, window, changedPixels({ sent: opaque, made, covered, alpha }));
  if (!layer) throw new CanvasFillError("The selection is too small to fill.", 400);
  const inBase64 = async (...png: Parameters<ImageProcessor["writePng"]>) =>
    Buffer.from((await processor.writePng(...png)).data).toString("base64");
  return {
    data: await inBase64(layer.pixels),
    ...(layer.mask && { mask: await inBase64(layer.mask, "mask") }),
    place: layer.place,
    warnings: result.warnings,
  };
}

// A mask only guides a model. A prompt that never names the masked area can
// be drawn over the whole picture, and the layer's edge then cuts it off.
function maskedPrompt(prompt: string): string {
  return `${prompt}\n\nMake this edit inside the masked area, fitting it wholly within, and leave the rest of the picture as it is.`;
}

async function readCanvas(spaceRoot: string, path: string, revision: string): Promise<FoundCanvas> {
  const target = resolveRootedPath(spaceRoot, path, "write");
  let text: string;
  try {
    text = await readRootedFile(spaceRoot, path);
  } catch (error) {
    if (!(error instanceof PrivateDocumentError)) throw error;
    throw new CanvasFillError("This canvas is private, so Pragma doesn't send it to a model.", 403);
  }
  if (revisionOf(text) !== revision) throw new CanvasFillError("The canvas changed. Try again.", 409);
  const found = await findCanvasInText(spaceRoot, formatWithinRoot(target, target.filePath), text);
  if (!found || found.canvas.readOnly) throw new CanvasFillError("Pragma can't change this canvas.", 400);
  return found;
}

// What the window shows of the canvas beneath the new layer, at the size it
// is sent, and where it lies in the window: nothing past the canvas's edges.
async function drawnBeneath(
  found: FoundCanvas,
  above: readonly number[],
  window: FillWindow,
  processor: ImageProcessor,
) {
  const { width, height } = found.canvas;
  const left = Math.max(0, window.x);
  const top = Math.max(0, window.y);
  const right = Math.min(width, window.x + window.width);
  const bottom = Math.min(height, window.y + window.height);
  if (right <= left || bottom <= top) return undefined;
  let data: Uint8Array | undefined;
  try {
    data = await pictureBeneath(found, above);
  } catch (error) {
    if (error instanceof UndrawableCanvas) throw new CanvasFillError(error.message, 422);
    throw error;
  }
  if (!data) throw new CanvasFillError("The canvas changed. Try again.", 409);
  const across = window.sent.width / window.width;
  const down = window.sent.height / window.height;
  const box: AreaBox = {
    x: Math.round((left - window.x) * across),
    y: Math.round((top - window.y) * down),
    width: 0,
    height: 0,
  };
  box.width = Math.max(1, Math.round((right - window.x) * across) - box.x);
  box.height = Math.max(1, Math.round((bottom - window.y) * down) - box.y);
  const pixels = await processor.readPixels(
    { mediaType: "image/png", data },
    {
      window: { left, top, width: right - left, height: bottom - top },
      size: { width: box.width, height: box.height },
    },
  );
  return { pixels, x: box.x, y: box.y };
}
