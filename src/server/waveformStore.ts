// Audio waveforms as host state, beside the thumbnails and under the same
// rules (thumbnailStore.ts): a rebuildable cache outside every root, keyed by
// the file and the version it was made from, never written into the root.
import path from "node:path";
import { globalCacheDir } from "../config/loadConfig.ts";
import type { AudioFormatResponse } from "../protocol/api.ts";
import { createDiskStore, type DerivedStore, type ThumbnailKey } from "./thumbnailStore.ts";

/** What the host read of an audio file's header when its waveform was kept.
 * `waveform: false` marks facts kept with no waveform: a compressed file past
 * the decode cap, or one the browser couldn't decode, so no gallery decodes
 * it again until the file changes. */
export interface WaveformFacts {
  audio: AudioFormatResponse;
  waveform?: false;
}

export type WaveformStore = DerivedStore<WaveformFacts>;

// Bumped when the stored file's shape changes: every entry then misses and
// is made again, a cache rebuilt rather than read in an old shape.
const WAVEFORM_FORMAT = 1;

/** A key in the stored format's own space, so a file kept in an older shape
 * is never served as this one, and is replaced by the first new write. */
export function waveformKey(key: ThumbnailKey): ThumbnailKey {
  return { ...key, version: `w${WAVEFORM_FORMAT}-${key.version}` };
}

export function createDiskWaveformStore(dir = path.join(globalCacheDir(), "waveforms")): WaveformStore {
  const store = createDiskStore(dir, parseWaveformFacts);
  return {
    facts: (key) => store.facts(waveformKey(key)),
    read: (key) => store.read(waveformKey(key)),
    write: (key, bytes, facts) => store.write(waveformKey(key), bytes, facts),
    usage: () => store.usage(),
    clear: () => store.clear(),
  };
}

const isText = (value: unknown): value is string => typeof value === "string" && value.length <= 64;
const isPositive = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;
const orNull = <T>(value: unknown, check: (value: unknown) => value is T): value is T | null =>
  value === null || check(value);

/** An audio header's facts as kept or read, or undefined for any that don't read. */
export function parseAudioFormat(value: unknown): AudioFormatResponse | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { codec, duration, sampleRate, bitDepth, channels, bitrate } = value as Record<string, unknown>;
  if (
    !orNull(codec, isText) ||
    !orNull(duration, isPositive) ||
    !orNull(sampleRate, isPositive) ||
    !orNull(bitDepth, isPositive) ||
    !orNull(channels, isPositive) ||
    !orNull(bitrate, isPositive)
  ) {
    return undefined;
  }
  return { codec, duration, sampleRate, bitDepth, channels, bitrate };
}

export function parseWaveformFacts(value: unknown): WaveformFacts | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { audio, waveform } = value as Record<string, unknown>;
  const read = parseAudioFormat(audio);
  if (!read || (waveform !== undefined && waveform !== false)) return undefined;
  return waveform === false ? { audio: read, waveform } : { audio: read };
}
