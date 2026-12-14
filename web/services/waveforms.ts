// Audio waveforms: the host's when it keeps one made from the file as it is,
// else made here, the browser being the decoder of record, and handed to the
// host to keep for every view and device after. One decode at a time.
import type { AudioFormatResponse } from "../../src/protocol/api.ts";
import { audioMediaTypeForPath } from "../../src/protocol/types.ts";
import { createPeakBuilder, decodeWaveform, encodeWaveform, type Waveform } from "../../src/protocol/waveform.ts";
import { fetchWaveform, getAudioFormat, putWaveform, rawFileUrl } from "../core/apiClient.ts";
import { wavPeaks } from "../lib/wavPeaks.ts";

/** Past this length a compressed file gets no waveform: its decode holds
 * every sample in memory at once. A WAV is read as it streams, at any length. */
export const DECODE_CAP_SECONDS = 15 * 60;

// A compressed file whose header gives no length is judged by its size: past
// this, it is likely past the cap.
const UNKNOWN_LENGTH_CAP_BYTES = 100 * 1024 * 1024;

// The rates a decode may run at. A header naming one outside them decodes at
// a common rate instead, which only softens the tallest peaks.
const MIN_DECODE_RATE = 8000;
const MAX_DECODE_RATE = 384_000;
const FALLBACK_DECODE_RATE = 48_000;

/** Whether a compressed file is past the decode cap, by its header. */
export function pastDecodeCap(format: AudioFormatResponse, size: number | undefined): boolean {
  if (format.duration !== null) return format.duration > DECODE_CAP_SECONDS;
  return size !== undefined && size > UNKNOWN_LENGTH_CAP_BYTES;
}

export interface Waveforms {
  /** `path`'s waveform, once it has loaded, by the version it was made from. */
  peek(path: string, version: string): Waveform | undefined;
  /** `path`'s waveform; undefined for a file with none to show: past the
   * cap, gone, or one this browser can't decode. `version`, where the caller
   * knows it, answers from memory without asking the host. */
  load(path: string, version?: string): Promise<Waveform | undefined>;
}

export interface WaveformsDeps {
  fetchWaveform: typeof fetchWaveform;
  putWaveform: typeof putWaveform;
  audioFormat(path: string): Promise<AudioFormatResponse>;
  /** Makes the waveform of the file at `path`, or undefined where none can be. */
  make(path: string, format: AudioFormatResponse): Promise<Waveform | undefined>;
}

const NO_FORMAT: AudioFormatResponse = {
  codec: null,
  duration: null,
  sampleRate: null,
  bitDepth: null,
  channels: null,
  bitrate: null,
};

// Kept for the window's life by path and version, so a gallery drawing its
// tiles again finds each at once, and a file that changes is asked anew.
export function createWaveforms(deps: WaveformsDeps = defaultDeps()): Waveforms {
  const loaded = new Map<string, Waveform>();
  const asked = new Map<string, Promise<Waveform | undefined>>();
  let lane: Promise<unknown> = Promise.resolve();
  const keyOf = (path: string, version: string) => `${version}\n${path}`;

  // One decode at a time: each holds a whole file's samples.
  function queued<T>(run: () => Promise<T>): Promise<T> {
    const result = lane.then(run, run);
    lane = result.catch(() => undefined);
    return result;
  }

  async function fetchOrMake(path: string): Promise<{ waveform?: Waveform; version?: string }> {
    const held = await deps.fetchWaveform(path);
    if (held.state === "none") return {};
    if (held.state === "held") return { waveform: decodeWaveform(held.bytes), version: held.version };
    const { version } = held;
    const known = loaded.get(keyOf(path, version));
    if (known) return { waveform: known, version };
    const made = await queued(async () => {
      const format = await deps.audioFormat(path).catch(() => NO_FORMAT);
      return deps.make(path, format).catch(() => undefined);
    });
    await deps.putWaveform(path, version, made ? encodeWaveform(made) : null).catch(() => undefined);
    return { waveform: made, version };
  }

  return {
    peek: (path, version) => loaded.get(keyOf(path, version)),
    load(path, version) {
      const known = version === undefined ? undefined : loaded.get(keyOf(path, version));
      if (known) return Promise.resolve(known);
      const askedKey = keyOf(path, version ?? "");
      let answer = asked.get(askedKey);
      if (!answer) {
        answer = fetchOrMake(path).then(
          ({ waveform, version: madeFrom }) => {
            if (waveform && madeFrom) loaded.set(keyOf(path, madeFrom), waveform);
            return waveform;
          },
          () => undefined,
        );
        asked.set(askedKey, answer);
        // Asked again on the next load, so an open tab sees a file that changed.
        void answer.finally(() => asked.delete(askedKey));
      }
      return answer;
    },
  };
}

function defaultDeps(): WaveformsDeps {
  return {
    fetchWaveform,
    putWaveform,
    audioFormat: getAudioFormat,
    make: (path, format) => makeWaveform(rawFileUrl(path), path, format),
  };
}

/** The waveform of the audio file served at `url`: a WAV read as it streams,
 * anything else decoded whole at the file's own rate, so no peak is lost to
 * resampling. Undefined for a compressed file past the cap. */
export async function makeWaveform(
  url: string,
  path: string,
  format: AudioFormatResponse,
): Promise<Waveform | undefined> {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`Couldn't read "${path}"`);
  const size = Number(response.headers.get("content-length")) || undefined;
  // A WAV this can't stream, say compressed inside, is read again whole for
  // the decoder, under the cap: holding a second copy as it streams would
  // keep the whole file in memory.
  if (audioMediaTypeForPath(path) === "audio/wav") {
    const peaks = await wavPeaks(chunksOf(response.body), size ?? 0);
    if (peaks) return peaks;
    if (pastDecodeCap(format, size)) return undefined;
    const again = await fetch(url);
    if (!again.ok) throw new Error(`Couldn't read "${path}"`);
    return decode(await again.arrayBuffer(), format);
  }
  if (pastDecodeCap(format, size)) {
    void response.body.cancel();
    return undefined;
  }
  return decode(await response.arrayBuffer(), format);
}

async function decode(bytes: ArrayBuffer, format: AudioFormatResponse): Promise<Waveform> {
  const wanted = format.sampleRate ?? FALLBACK_DECODE_RATE;
  const rate = wanted >= MIN_DECODE_RATE && wanted <= MAX_DECODE_RATE ? wanted : FALLBACK_DECODE_RATE;
  const audio = await new OfflineAudioContext(1, 1, rate).decodeAudioData(bytes);
  const planar = Array.from({ length: audio.numberOfChannels }, (_, channel) => audio.getChannelData(channel));
  const builder = createPeakBuilder(audio.numberOfChannels, audio.length, audio.sampleRate);
  builder.add(planar, audio.length);
  return builder.finish();
}

async function* chunksOf(stream: ReadableStream<Uint8Array>): AsyncIterable<Uint8Array> {
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

let waveforms: Waveforms | undefined;

/** This window's waveforms. */
export function audioWaveforms(): Waveforms {
  waveforms ??= createWaveforms();
  return waveforms;
}
