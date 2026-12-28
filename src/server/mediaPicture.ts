// The picture an image pin stands for, made when something outside the run
// needs it: a model, an Applet, a caller. The value comes from the editor, so
// it is taken as a request (protocol/mediaValue.ts), and who opens its files
// checks the permission for each.
import { createHash } from "node:crypto";
import { MAX_CANVAS_PIXELS } from "../protocol/canvasCompile.ts";
import type { Lut } from "../protocol/lutFile.ts";
import { stepChange, stepsOf } from "../protocol/mediaSteps.ts";
import { isMediaStep, type MediaFile, type MediaGraph, readMedia } from "../protocol/mediaValue.ts";
import type { ColorChange } from "../protocol/pictureStack.ts";
import { formatRootPath } from "../protocol/relativeReference.ts";
import { parseRootedPath } from "../protocol/rootedPath.ts";
import { isInlineImageMediaType, notARasterImage, rasterImageMediaTypeForPath } from "../protocol/types.ts";
import {
  type ImageProcessor,
  type InlinePicture,
  imageProcessor,
  inlinePicture,
  type Picture,
  shownSize,
} from "./imageProcessor.ts";
import { keptType } from "./keptType.ts";
import { lutTable } from "./lutTables.ts";

export interface MediaPicture {
  /** What a paid result's name counts it by: the digest of the bytes a model
   * is sent, or its id once steps changed it. A drawing that rounds one pixel
   * another way must not cost a generation. */
  digest: string;
  /** As a model, an Applet or a caller gets it. */
  sent(): Promise<InlinePicture>;
  /** Without loss, to be drawn on or saved. */
  whole(): Promise<Picture>;
}

export const digestOf = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");

/** A value as a request carries it, its ids worked out again; undefined for
 * anything else. */
export const receivedMedia = (raw: unknown): MediaGraph | undefined =>
  readMedia(raw, (data) => digestOf(Buffer.from(data, "base64")));

/** `open` gives a file's bytes, refusing one the Flow may not read or that
 * changed since. It is asked for every file, two holding the same bytes
 * included: each is a permission of its own. What steps change is drawn the
 * first time either picture is asked for. */
export async function mediaPicture(
  media: MediaGraph,
  open: (file: MediaFile) => Promise<Uint8Array>,
): Promise<MediaPicture> {
  const opened = new Map<string, { file: string; data: Uint8Array }>();
  for (const file of media.files) opened.set(file.id, { file: file.path, data: await open(file) });
  const { source, steps } = stepsOf(media);
  const file = opened.get(source);
  const picture = file ? filePicture(file) : ownPicture(media, source);
  if (!steps.length) {
    const sent = await naming(file?.file, () => inlinePicture(picture));
    return { digest: digestOf(sent.data), sent: async () => sent, whole: async () => picture };
  }
  const changes = steps.map((step) =>
    stepChange(step, (id) => {
      const lut = opened.get(id);
      if (!lut) throw new Error("A LUT step takes a LUT file");
      return lutIn(id, lut);
    }),
  );
  const whole = () => naming(file?.file, () => drawnOnce(media.id, () => draw(picture, changes)));
  // A PNG of a photo is several times its size, and a model takes only so
  // many bytes.
  const type = keptType(picture.mediaType);
  const sent = async (): Promise<InlinePicture> =>
    type === "image/png" ? whole() : imageProcessor().convert(await whole(), type);
  return { digest: media.id, sent, whole };
}

async function draw(picture: Picture, changes: readonly ColorChange[]): Promise<Picture<"image/png">> {
  const size = await shownSize(picture);
  if (!size) throw new Error("Could not read the image's dimensions");
  const { width, height } = size;
  if (width * height > MAX_CANVAS_PIXELS) throw new Error(`At ${width} × ${height} pixels it is too large to change`);
  return imageProcessor().flatten({ width, height, layers: [{ picture, x: 0, y: 0, opacity: 1, changes }] });
}

// The branches of a Flow, and every item of a zone, can ask for the same
// picture within moments of each other. Who asks has had its files checked.
const KEPT_BYTES = 128 * 1024 ** 2;
const KEPT_MS = 60_000;

type Drawn = Promise<Picture<"image/png">>;
type Drawings = Map<string, { drawn: Drawn; bytes: number }>;
// What one processor drew isn't what another would.
const drawings = new WeakMap<ImageProcessor, Drawings>();

function drawnOnce(id: string, draw: () => Drawn): Drawn {
  const processor = imageProcessor();
  const kept: Drawings = drawings.get(processor) ?? new Map();
  drawings.set(processor, kept);
  const known = kept.get(id);
  if (known) return known.drawn;
  const made = { drawn: draw(), bytes: 0 };
  kept.set(id, made);
  const drop = () => {
    if (kept.get(id) === made) kept.delete(id);
  };
  made.drawn.then(({ data }) => {
    made.bytes = data.byteLength;
    let total = 0;
    for (const { bytes } of kept.values()) total += bytes;
    for (const [oldest, { bytes }] of kept) {
      if (total <= KEPT_BYTES) break;
      kept.delete(oldest);
      total -= bytes;
    }
    setTimeout(drop, KEPT_MS).unref();
  }, drop);
  return made.drawn;
}

// What went wrong with a file's picture, naming the file.
async function naming<T>(file: string | undefined, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (file === undefined) throw error;
    throw new Error(`"${shownPath(file)}": ${error instanceof Error ? error.message : String(error)}`);
  }
}

const shownPath = (address: string): string => formatRootPath(parseRootedPath(address));

function filePicture({ file, data }: { file: string; data: Uint8Array }): Picture {
  const mediaType = rasterImageMediaTypeForPath(file);
  if (!mediaType) throw new Error(notARasterImage(shownPath(file)));
  return { mediaType, data };
}

function ownPicture(media: MediaGraph, id: string): Picture {
  const part = media.parts[id];
  if (isMediaStep(part) || part.data === undefined || !isInlineImageMediaType(part.mediaType)) {
    throw new Error("An image in a run must be a JPEG, PNG, GIF or WebP as base64");
  }
  return { mediaType: part.mediaType, data: Buffer.from(part.data, "base64") };
}

function lutIn(id: string, { file, data }: { file: string; data: Uint8Array }): Lut {
  const read = lutTable(id, data);
  if ("problem" in read) throw new Error(`"${shownPath(file)}": ${read.problem}`);
  return read.lut;
}
