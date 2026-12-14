// An audio file's waveform, as the host keeps it and every surface draws it:
// a binary layout, version 2, of 16-bit little-endian values. A 24-byte
// header (version, flags, sample rate, samples per block, block count,
// channels), then a minimum and a maximum per channel for each block.
//
// One fixed count of blocks per file, so one decode serves a tile, a preview
// and a tab's full view alike, at any length.

/** How many blocks a file's waveform holds: fewer only for a file of fewer
 * samples, one block a sample. */
export const WAVEFORM_BLOCKS = 1024;

export const WAVEFORM_HEADER_BYTES = 24;

// Past this, a claimed channel count is garbage rather than a recording.
export const WAVEFORM_MAX_CHANNELS = 32;

/** The most a stored waveform weighs. */
export const MAX_WAVEFORM_BYTES = WAVEFORM_HEADER_BYTES + WAVEFORM_BLOCKS * WAVEFORM_MAX_CHANNELS * 4;

export interface Waveform {
  /** The rate the file was decoded at, in Hz. */
  sampleRate: number;
  samplesPerBlock: number;
  channels: number;
  /** Blocks. */
  length: number;
  /** Per block, per channel: its minimum, then its maximum, at full scale ±32767. */
  data: Int16Array;
}

/** The samples a block of a file of `frames` holds. Rounded up, so a file
 * never takes more than its fixed count of blocks. */
export function samplesPerBlock(frames: number): number {
  return Math.max(1, Math.ceil(frames / WAVEFORM_BLOCKS));
}

export function encodeWaveform(waveform: Waveform): Uint8Array {
  const bytes = new Uint8Array(WAVEFORM_HEADER_BYTES + waveform.data.length * 2);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, 2, true);
  view.setUint32(4, 0, true);
  view.setInt32(8, waveform.sampleRate, true);
  view.setInt32(12, waveform.samplesPerBlock, true);
  view.setUint32(16, waveform.length, true);
  view.setInt32(20, waveform.channels, true);
  waveform.data.forEach((value, index) => {
    view.setInt16(WAVEFORM_HEADER_BYTES + index * 2, value, true);
  });
  return bytes;
}

/** A stored or uploaded waveform, or undefined for bytes that aren't a
 * version 2, 16-bit file of at most the fixed count of blocks whose size is
 * exactly what its header says. Whatever passes is served to every device. */
export function decodeWaveform(bytes: Uint8Array): Waveform | undefined {
  if (bytes.byteLength < WAVEFORM_HEADER_BYTES || bytes.byteLength > MAX_WAVEFORM_BYTES) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getInt32(0, true);
  const flags = view.getUint32(4, true);
  const sampleRate = view.getInt32(8, true);
  const perBlock = view.getInt32(12, true);
  const length = view.getUint32(16, true);
  const channels = view.getInt32(20, true);
  if (version !== 2 || flags !== 0 || sampleRate < 1 || perBlock < 1) return undefined;
  if (length > WAVEFORM_BLOCKS || channels < 1 || channels > WAVEFORM_MAX_CHANNELS) return undefined;
  const count = length * channels * 2;
  if (bytes.byteLength !== WAVEFORM_HEADER_BYTES + count * 2) return undefined;
  const data = new Int16Array(count);
  for (let index = 0; index < count; index++) data[index] = view.getInt16(WAVEFORM_HEADER_BYTES + index * 2, true);
  return { sampleRate, samplesPerBlock: perBlock, channels, length, data };
}

/** A sample at full scale ±1 as the format stores it. A decode can overshoot
 * full scale, which is clipped here: drawn at true level, it fills the height. */
function toStored(sample: number): number {
  return Math.max(-32767, Math.min(32767, Math.round(sample * 32767)));
}

export interface PeakBuilder {
  /** `count` frames, planar: one array per channel, each read from `offset`. */
  add(planar: readonly ArrayLike<number>[], count: number, offset?: number): void;
  finish(): Waveform;
}

/** Folds `frames` frames of `channels` channels, given in order in any number
 * of runs, into a waveform. Frames past `frames` are ignored, and blocks no
 * frame reached read as silence. */
export function createPeakBuilder(channels: number, frames: number, sampleRate: number): PeakBuilder {
  const perBlock = samplesPerBlock(frames);
  const length = frames > 0 ? Math.ceil(frames / perBlock) : 0;
  const mins = new Float32Array(length * channels).fill(Number.POSITIVE_INFINITY);
  const maxes = new Float32Array(length * channels).fill(Number.NEGATIVE_INFINITY);
  let frame = 0;
  return {
    add(planar, count, offset = 0) {
      let index = 0;
      while (index < count && frame < frames) {
        const block = Math.floor(frame / perBlock);
        const run = Math.min(count - index, (block + 1) * perBlock - frame, frames - frame);
        for (let channel = 0; channel < channels; channel++) {
          const samples = planar[channel] ?? planar[0];
          if (!samples) continue;
          let low = mins[block * channels + channel] ?? 0;
          let high = maxes[block * channels + channel] ?? 0;
          for (let at = offset + index, end = offset + index + run; at < end; at++) {
            const sample = samples[at] ?? 0;
            if (sample < low) low = sample;
            if (sample > high) high = sample;
          }
          mins[block * channels + channel] = low;
          maxes[block * channels + channel] = high;
        }
        index += run;
        frame += run;
      }
    },
    finish() {
      const data = new Int16Array(length * channels * 2);
      for (let slot = 0; slot < length * channels; slot++) {
        const low = mins[slot] ?? 0;
        const high = maxes[slot] ?? 0;
        data[slot * 2] = Number.isFinite(low) ? toStored(low) : 0;
        data[slot * 2 + 1] = Number.isFinite(high) ? toStored(high) : 0;
      }
      return { sampleRate, samplesPerBlock: perBlock, channels, length, data };
    },
  };
}

/** The lowest and highest of blocks `from` to `to` (exclusive), every channel
 * merged or only `channel`, at full scale ±1: what one column of a drawing
 * covers. Silence where the range holds no block. */
export function peakRange(waveform: Waveform, from: number, to: number, channel?: number): [number, number] {
  const { channels, data } = waveform;
  const first = Math.max(0, Math.floor(from));
  const last = Math.min(waveform.length, Math.max(first + 1, Math.ceil(to)));
  let low = 0;
  let high = 0;
  for (let block = first; block < last; block++) {
    for (let c = channel ?? 0; c < (channel === undefined ? channels : channel + 1); c++) {
      const slot = (block * channels + c) * 2;
      low = Math.min(low, data[slot] ?? 0);
      high = Math.max(high, data[slot + 1] ?? 0);
    }
  }
  return [low / 32767, high / 32767];
}
