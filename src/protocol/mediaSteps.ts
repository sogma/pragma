// What a step changes in a picture: one definition for the card that draws a
// chain live and the server that draws it in full. Each step is an adjustment
// a canvas has too, kept in the same text. A step that changes only sound
// (volume.ts) can stand among a clip's, and its picture passes it by.
import { type AdjustmentLayerLook, adjustmentChange, adjustValue, parseAdjustments } from "./canvasFile.ts";
import type { Lut } from "./lutFile.ts";
import type { MediaKind } from "./mediaPins.ts";
import { isMediaStep, type Media, type MediaGraph, type MediaStep, mediaAfter } from "./mediaValue.ts";
import type { ColorChange } from "./pictureStack.ts";
import { VOLUME_STEP } from "./volume.ts";

/** `media` through one adjustment, or as it came where that changes nothing.
 *
 * The text a step keeps is part of what a paid result is named by, so another
 * spelling of the same settings would make people pay again. */
export function adjustMedia(media: Media, look: AdjustmentLayerLook): Media {
  return changesColors(look) ? mediaAfter(look.filter, adjustValue([look]), [media]) : media;
}

function changesColors(look: AdjustmentLayerLook): boolean {
  const change = adjustmentChange(look);
  if (!change || !("matrices" in change)) return change !== undefined;
  // Working one out can leave a value a few ulps off.
  const kept = (value: number, row: number, column: number) => Math.abs(value - (row === column ? 1 : 0)) < 1e-9;
  return !change.matrices.every((rows) => rows.every((row, y) => row.every((value, x) => kept(value, y, x))));
}

/** `media` through the LUT in a file, which the step takes as a second
 * source: its digest counts, and its read is checked as a picture's is. */
export const throughLutFile = (media: Media, file: Media): Media => mediaAfter("lut", "", [media, file]);

/** The LUT files a picture's steps take, by their ids. */
export const lutFilesOf = (steps: readonly MediaStep[]): string[] =>
  steps.flatMap(({ step, of }) => (step === "lut" ? of.slice(1) : []));

/** What a step does to each pixel, `lutOf` giving the table in a LUT file.
 * Throws for one this version can't draw. */
export function stepChange({ step, settings, of }: MediaStep, lutOf: (id: string) => Lut): ColorChange {
  if (step === "lut" && settings === "" && of.length === 2) return { lut: lutOf(of[1]) };
  const looks = (of.length === 1 && parseAdjustments(settings)) || [];
  const [look] = looks;
  const known = looks.length === 1 && look.filter === step && step !== "solid-color";
  const change = known ? adjustmentChange(look) : undefined;
  if (!change) throw new Error(`This version of Pragma can't draw the step "${settings || step}"`);
  return change;
}

/** One step of a chain, with its id. */
export interface ChainStep extends MediaStep {
  id: string;
}

/** The steps media was given, in the order they apply, and the source they
 * start from. */
export function stepsOf(media: MediaGraph): { source: string; steps: ChainStep[] } {
  const steps: ChainStep[] = [];
  let source = media.id;
  for (let part = media.parts[source]; isMediaStep(part); part = media.parts[source]) {
    steps.unshift({ ...part, id: source });
    source = part.of[0];
  }
  return { source, steps };
}

/** What media is, by the source it starts from. */
export function kindOf(media: MediaGraph): MediaKind {
  const source = media.parts[stepsOf(media).source];
  const type = isMediaStep(source) ? "" : source.mediaType;
  return type.startsWith("video/") ? "video" : type.startsWith("audio/") ? "audio" : "image";
}

/** Of a clip's steps, those its picture goes through, and those its sound
 * does. */
export const pictureSteps = (steps: readonly ChainStep[]): ChainStep[] => steps.filter((step) => !changesSound(step));
export const soundSteps = (steps: readonly ChainStep[]): ChainStep[] => steps.filter(changesSound);

const changesSound = ({ step }: MediaStep): boolean => step === VOLUME_STEP;
