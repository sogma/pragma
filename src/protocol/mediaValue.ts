// What an `image`, a `video` or an `audio` pin carries: where the media comes
// from and the steps applied to it, so a chain is drawn once, when something
// needs its pixels or its sound. Isomorphic: the editor builds a value and
// draws it on a card, and the server reads the same value back, checks it and
// draws it in full.

import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { base64ToBytes } from "./base64.ts";
import { isBase64 } from "./types.ts";

/** Media nothing was done to. */
export interface MediaSource {
  mediaType: string;
  /** Its bytes in base64, for media no file the Flow reads holds. Without
   * them it is a file, and `files` says where. */
  data?: string;
}

/** One change made to media, and the parts it is made from. */
export interface MediaStep {
  step: string;
  settings: string;
  /** The ids of the parts it takes, in order. */
  of: readonly string[];
}

export type MediaPart = MediaSource | MediaStep;

/** A file media was read from, by its address from the root (`space:…` or
 * `lib:…`), and the digest it had. */
export interface MediaFile {
  path: string;
  id: string;
}

/** Media as a graph of parts. An id is a digest: a source's of its bytes, a
 * step's of its name, its settings and the ids it takes, so it names what a
 * part looks like wherever it is drawn, and whatever compares media compares
 * ids. */
export interface MediaGraph {
  /** The part this media is: its last step, or a source nothing was done to. */
  id: string;
  /** That part and everything it is made from, each held once, by its id. */
  parts: Readonly<Record<string, MediaPart>>;
  /** Every file it was read from. Apart from the parts, since two files can
   * hold the same bytes: one part, but two reads to allow. */
  files: readonly MediaFile[];
}

/** What a node can say of media without drawing it: its size and its length
 * after its steps, and what it came from. One the file doesn't give is left
 * out. */
export interface MediaFacts {
  width?: number;
  height?: number;
  /** In seconds. */
  duration?: number;
  frameRate?: number;
  /** Set where that rate is only an average. */
  variableFrameRate?: true;
  /** The files it was generated or drawn from, by their addresses, beside those
   * in `files`. Its bytes are its own, so nothing here is read or allowed. */
  from?: readonly string[];
}

export interface Media extends MediaGraph, MediaFacts {}

/** More parts than any Flow a user would draw makes, and few enough to check. */
export const MAX_MEDIA_PARTS = 512;

const MEDIA_ID = /^[0-9a-f]{64}$/;

export const isMediaStep = (part: MediaPart): part is MediaStep => "step" in part;

const sourceId = (data: string): string => bytesToHex(sha256(base64ToBytes(data)));

const stepId = (step: string, settings: string, of: readonly string[]): string =>
  bytesToHex(sha256(utf8ToBytes(JSON.stringify([step, settings, ...of]))));

/** Media that is its own bytes, in base64. */
export function inlineMedia(mediaType: string, data: string, { from, ...facts }: MediaFacts = {}): Media {
  const id = sourceId(data);
  return { ...facts, ...(from?.length ? { from } : {}), id, parts: { [id]: { mediaType, data } }, files: [] };
}

/** Media in a file, by its address from the root and the digest it was read
 * with. */
export function fileMedia(path: string, id: string, mediaType: string, facts: MediaFacts = {}): Media {
  return { ...facts, id, parts: { [id]: { mediaType } }, files: [{ path, id }] };
}

type SizeAndLength = Omit<MediaFacts, "from">;

/** The size and the length `facts` gives, one it doesn't know left out. */
export const sizeAndLength = ({
  width,
  height,
  duration,
  frameRate,
  variableFrameRate,
}: { [Fact in keyof SizeAndLength]: SizeAndLength[Fact] | null | false }): SizeAndLength =>
  Object.fromEntries(
    Object.entries({ width, height, duration, frameRate, variableFrameRate }).filter(
      ([, fact]) => fact !== undefined && fact !== null && fact !== false,
    ),
  );

/** What `step` makes of the first of `media` and whatever else it takes, as
 * large and as long as that first one. */
export function mediaAfter(step: string, settings: string, media: readonly [Media, ...Media[]]): Media {
  const of = media.map((each) => each.id);
  const id = stepId(step, settings, of);
  const files = media.flatMap((each) => each.files);
  const from = [...new Set(media.flatMap((each) => each.from ?? []))];
  return {
    ...sizeAndLength(media[0]),
    ...(from.length ? { from } : {}),
    id,
    parts: { ...Object.assign({}, ...media.map((each) => each.parts)), [id]: { step, settings, of } },
    files: files.filter((file, at) => files.findIndex(({ path, id }) => path === file.path && id === file.id) === at),
  };
}

/** Only the graph of a value that says more: what a request sends. */
export const mediaGraph = ({ id, parts, files }: MediaGraph): MediaGraph => ({ id, parts, files });

/** The bytes media carries, when it is nothing but bytes of its own. */
export function ownBytes(media: MediaGraph): { mediaType: string; data: string } | undefined {
  const part = media.parts[media.id];
  if (isMediaStep(part) || part.data === undefined) return undefined;
  return { mediaType: part.mediaType, data: part.data };
}

/** The file media is, by its address and its bytes' digest, when nothing was
 * done to it. */
export function ownFile(media: MediaGraph): { path: string; mediaType: string; digest: string } | undefined {
  const part = media.parts[media.id];
  const file = media.files.find(({ id }) => id === media.id);
  if (isMediaStep(part) || part.data !== undefined || !file) return undefined;
  return { path: file.path, mediaType: part.mediaType, digest: media.id };
}

/** Every file media was made from, by its address: those it reads, and those a
 * model or a canvas made it from. */
export const madeFrom = ({ files, from = [] }: Pick<Media, "files" | "from">): string[] => [
  ...new Set([...files.map(({ path }) => path), ...from]),
];

/** The media a request carries, read as a claim: every id is worked out again
 * from what it names, and only what the media is made from is kept. Undefined
 * for anything else, a file no entry names and a part nothing uses included.
 * `digest` gives the id of a source's base64. */
export function readMedia(raw: unknown, digest: (data: string) => string = sourceId): MediaGraph | undefined {
  if (!isRecord(raw) || typeof raw.id !== "string" || !isRecord(raw.parts) || !Array.isArray(raw.files)) return;
  const { id, parts: given } = raw;
  const count = Object.keys(given).length;
  if (count > MAX_MEDIA_PARTS || raw.files.length > MAX_MEDIA_PARTS) return;
  const files: MediaFile[] = [];
  for (const file of raw.files) {
    if (!isRecord(file) || typeof file.path !== "string" || typeof file.id !== "string") return;
    files.push({ path: file.path, id: file.id });
  }
  const parts: Record<string, MediaPart> = {};
  // A part under its own id takes only parts with other ids, so a loop can't
  // be written down: `open` only keeps a forged one from running on.
  const open = new Set<string>();
  const read = (partId: string): boolean => {
    if (Object.hasOwn(parts, partId)) return true;
    if (!MEDIA_ID.test(partId) || !Object.hasOwn(given, partId) || open.has(partId)) return false;
    open.add(partId);
    const part = readPart(given[partId]);
    if (!part) return false;
    if (isMediaStep(part)) {
      if (!part.of.every(read) || stepId(part.step, part.settings, part.of) !== partId) return false;
    } else if (part.data === undefined ? !files.some((file) => file.id === partId) : digest(part.data) !== partId) {
      return false;
    }
    parts[partId] = part;
    return true;
  };
  if (!read(id) || Object.keys(parts).length !== count) return;
  if (files.some((file) => !Object.hasOwn(parts, file.id) || isMediaStep(parts[file.id]))) return;
  return { id, parts, files };
}

function readPart(raw: unknown): MediaPart | undefined {
  if (!isRecord(raw)) return undefined;
  if (typeof raw.step === "string") {
    const { step, settings, of } = raw;
    if (typeof settings !== "string" || !Array.isArray(of) || of.length === 0) return undefined;
    return of.every((id) => typeof id === "string") ? { step, settings, of: of as string[] } : undefined;
  }
  const { mediaType, data } = raw;
  if (typeof mediaType !== "string") return undefined;
  if (data === undefined) return { mediaType };
  return typeof data === "string" && isBase64(data) ? { mediaType, data } : undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
