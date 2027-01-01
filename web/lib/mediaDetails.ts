// What a media file's header says beyond its size and length, worded once:
// the Info rows of the media tabs and a gallery's selection.
// A fact the header doesn't give gets no row.
import type { AudioFormatResponse, ClipDetails, PictureDetails, PixelFormat } from "../../src/protocol/api.ts";
import { fileKindForPath } from "../../src/protocol/types.ts";
import { countText, formatFrameRate } from "./dom.ts";

export interface DetailRow {
  label: string;
  value: string;
}

/** `8 bits per channel`; a palette's depth is its index's, one per pixel. */
export function bitDepthText(bitDepth: number, per: "channel" | "pixel" = "channel"): string {
  return `${countText(bitDepth, "bit")} per ${per}`;
}

const COLOR_MODEL_NAMES: Record<PixelFormat["colorModel"], string> = {
  grayscale: "Grayscale",
  rgb: "RGB",
  cmyk: "CMYK",
  indexed: "Indexed",
};

/** The name an image editor's Mode menu gives it: `RGB`, `RGBA`,
 * `Grayscale + alpha`. */
function colorModeName({ colorModel, alpha }: PixelFormat): string {
  if (!alpha) return COLOR_MODEL_NAMES[colorModel];
  return colorModel === "rgb" ? "RGBA" : `${COLOR_MODEL_NAMES[colorModel]} + alpha`;
}

/** The mode with its depth in one, as a bar shows it: `RGBA 8-bit`. */
export function pixelFormatText(pixels: PixelFormat): string {
  return `${colorModeName(pixels)} ${pixels.bitDepth}-bit`;
}

/** A raster still's Color mode and Bit depth rows. Without a pixel format
 * both read `unknown`: Unknown where its header gave none, or a stand-in
 * while it is read. */
export function pixelFormatRows(pixels: PixelFormat | null, unknown = "Unknown"): DetailRow[] {
  const per = pixels?.colorModel === "indexed" ? "pixel" : "channel";
  return [
    { label: "Color mode", value: pixels ? colorModeName(pixels) : unknown },
    { label: "Bit depth", value: pixels ? bitDepthText(pixels.bitDepth, per) : unknown },
  ];
}

const DYNAMIC_RANGES = { pq: "HDR (PQ)", hlg: "HDR (HLG)" } as const;

// The IPTC digital source types in plain words. A code not listed shows as
// itself, the standard's own name for it.
const SOURCE_TYPES: Record<string, string> = {
  trainedAlgorithmicMedia: "Made by AI",
  compositeWithTrainedAlgorithmicMedia: "Edited with AI",
  algorithmicMedia: "Made by an algorithm",
  algorithmicallyEnhanced: "Enhanced by an algorithm",
  digitalCapture: "Camera",
  computationalCapture: "Camera, computational",
  negativeFilm: "Scanned film negative",
  positiveFilm: "Scanned film",
  print: "Scanned print",
  digitalCreation: "Digital art",
  digitalArt: "Digital art",
  screenCapture: "Screenshot",
  virtualRecording: "Virtual recording",
  composite: "Composite",
  compositeCapture: "Composite of captures",
  compositeSynthetic: "Composite with synthetic parts",
  dataDrivenMedia: "Data-driven media",
  humanEdits: "Edited by hand",
  minorHumanEdits: "Lightly edited by hand",
};

export function sourceTypeText(sourceType: string): string {
  return SOURCE_TYPES[sourceType] ?? sourceType;
}

function audioText(audio: NonNullable<ClipDetails["audio"]>): string {
  if (audio.channels === null) return audio.codec;
  return `${audio.codec}, ${countText(audio.channels, "channel")}`;
}

/** A clip's rows past its frame rate and codec, which its surfaces show beside its size. */
export function clipDetailRows(clip: ClipDetails): DetailRow[] {
  const rows: DetailRow[] = [];
  if (clip.bitDepth !== null) rows.push({ label: "Bit depth", value: bitDepthText(clip.bitDepth) });
  rows.push({ label: "Dynamic range", value: clip.hdr ? DYNAMIC_RANGES[clip.hdr] : "SDR" });
  if (clip.alpha) rows.push({ label: "Alpha", value: "Yes" });
  rows.push({ label: "Audio", value: clip.audio ? audioText(clip.audio) : "None" });
  if (clip.startTimecode !== null) rows.push({ label: "Start timecode", value: clip.startTimecode });
  return rows;
}

/** A clip's picture in one, as a bar shows it: `24 fps · H.264 · 10-bit`,
 * then its HDR transfer and alpha where it has them. SDR, the usual case,
 * goes unsaid, and a fact the header doesn't give is left out. */
export function clipFormatText(clip: ClipDetails): string {
  return [
    formatFrameRate(clip),
    clip.codec,
    clip.bitDepth === null ? undefined : `${clip.bitDepth}-bit`,
    clip.hdr ? DYNAMIC_RANGES[clip.hdr] : undefined,
    clip.alpha ? "Alpha" : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function pictureDetailRows(picture: Pick<PictureDetails, "sourceType">): DetailRow[] {
  return picture.sourceType === null ? [] : [{ label: "Source", value: sourceTypeText(picture.sourceType) }];
}

/** `Mono`, `Stereo`, or how many channels. */
export function channelsText(channels: number): string {
  return channels === 1 ? "Mono" : channels === 2 ? "Stereo" : countText(channels, "channel");
}

/** An audio file's header in one line, as a bar shows it:
 * `MP3 · 44.1 kHz · Stereo · 320 kbps`, a fact the header lacks left out. */
export function audioFormatText(format: AudioFormatResponse): string {
  return [
    format.codec,
    format.sampleRate && `${format.sampleRate / 1000} kHz`,
    format.bitDepth && `${format.bitDepth}-bit`,
    format.channels && channelsText(format.channels),
    format.bitrate && `${Math.round(format.bitrate / 1000)} kbps`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** An audio file's Info rows past its length; Unknown where the header gave none.
 * Bit depth is left out instead: a lossy codec stores no sample depth, so a
 * missing one is a fact of the format, not a gap in the reading. */
export function audioDetailRows(format: AudioFormatResponse | undefined, unknown = "Unknown"): DetailRow[] {
  return [
    { label: "Codec", value: format?.codec ?? unknown },
    { label: "Sample rate", value: format?.sampleRate ? `${format.sampleRate / 1000} kHz` : unknown },
    ...(format?.bitDepth ? [{ label: "Bit depth", value: countText(format.bitDepth, "bit") }] : []),
    { label: "Channels", value: format?.channels ? channelsText(format.channels) : unknown },
    { label: "Bitrate", value: format?.bitrate ? `${Math.round(format.bitrate / 1000)} kbps` : unknown },
  ];
}

/** Why a file that is there doesn't show. A container names no codec, so
 * ProRes in a `.mov` is the ordinary case, and `codec`, once its header is
 * read, is the reason. Every image type listed decodes, so a failed one is
 * damaged or misnamed. */
export function undecodableText(path: string, codec?: string | null): string {
  const kind = fileKindForPath(path);
  return kind === "video" || kind === "audio"
    ? `This browser can't play ${codec ? `${codec} ${kind}` : `this ${kind}'s format`}. The file itself is untouched.`
    : "This browser can't show this image. The file may be damaged, or not the format its name says.";
}
