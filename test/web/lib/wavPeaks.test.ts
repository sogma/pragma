import { describe, expect, it } from "vitest";
import { readWavLayout, wavPeaks } from "../../../web/lib/wavPeaks.ts";

interface Options {
  code?: number;
  bits?: number;
  channels?: number;
  rate?: number;
  /** A chunk ahead of `fmt `, of an odd size so its padding byte counts. */
  extra?: number;
  /** Writes the data size as the open value a streaming recorder leaves. */
  openSize?: boolean;
}

// A WAV whose samples, interleaved, are `samples`, each written by `write`.
function wav(samples: number[], write: (view: DataView, at: number, sample: number) => void, options: Options = {}) {
  const { code = 1, bits = 16, channels = 1, rate = 8000, extra, openSize = false } = options;
  const extensible = code === 0xfffe;
  const fmtSize = extensible ? 40 : 16;
  const extraBytes = extra === undefined ? 0 : 8 + extra + (extra % 2);
  const dataBytes = samples.length * (bits / 8);
  const bytes = new Uint8Array(12 + extraBytes + 8 + fmtSize + 8 + dataBytes);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => {
    for (let index = 0; index < 4; index++) bytes[at + index] = value.charCodeAt(index);
  };
  text(0, "RIFF");
  view.setUint32(4, bytes.byteLength - 8, true);
  text(8, "WAVE");
  let at = 12;
  if (extra !== undefined) {
    text(at, "LIST");
    view.setUint32(at + 4, extra, true);
    at += extraBytes;
  }
  text(at, "fmt ");
  view.setUint32(at + 4, fmtSize, true);
  view.setUint16(at + 8, code, true);
  view.setUint16(at + 10, channels, true);
  view.setUint32(at + 12, rate, true);
  view.setUint32(at + 16, rate * channels * (bits / 8), true);
  view.setUint16(at + 20, channels * (bits / 8), true);
  view.setUint16(at + 22, bits, true);
  if (extensible) view.setUint16(at + 32, 3, true);
  at += 8 + fmtSize;
  text(at, "data");
  view.setUint32(at + 4, openSize ? 0xffffffff : dataBytes, true);
  at += 8;
  for (const [index, sample] of samples.entries()) write(view, at + index * (bits / 8), sample);
  return bytes;
}

const int16 = (view: DataView, at: number, sample: number) => view.setInt16(at, Math.round(sample * 32767), true);

async function* chunksOf(bytes: Uint8Array, size: number) {
  for (let at = 0; at < bytes.byteLength; at += size) yield bytes.subarray(at, at + size);
}

const stored = (sample: number) => Math.round(sample * 32767);

describe("readWavLayout", () => {
  it("reads the format and where the samples start, past a padded chunk", () => {
    const bytes = wav([0, 0], int16, { channels: 2, rate: 44_100, extra: 3 });
    expect(readWavLayout(bytes)).toEqual({
      float: false,
      bits: 16,
      channels: 2,
      sampleRate: 44_100,
      dataOffset: 12 + 12 + 24 + 8,
      dataBytes: 4,
    });
  });

  it("asks for more bytes until the samples' chunk is reached", () => {
    const bytes = wav([0], int16);
    expect(readWavLayout(bytes.subarray(0, 8))).toBeUndefined();
    expect(readWavLayout(bytes.subarray(0, 30))).toBeUndefined();
    expect(readWavLayout(bytes)).not.toBeNull();
  });

  it("leaves the data size open where a recorder never wrote it", () => {
    expect(readWavLayout(wav([0], int16, { openSize: true }))?.dataBytes).toBeUndefined();
  });

  it("reads the float encoding an extensible header names", () => {
    const bytes = wav([0], (view, at, sample) => view.setFloat32(at, sample, true), { code: 0xfffe, bits: 32 });
    expect(readWavLayout(bytes)).toMatchObject({ float: true, bits: 32 });
  });

  it("refuses what it can't read, for the browser's decoder to try", () => {
    const adpcm = wav([0], int16, { code: 2 });
    expect(readWavLayout(adpcm)).toBeNull();
    const notRiff = wav([0], int16);
    notRiff[0] = 0;
    expect(readWavLayout(notRiff)).toBeNull();
    expect(readWavLayout(wav([0], int16, { bits: 16, code: 3 }))).toBeNull();
  });
});

describe("wavPeaks", () => {
  it("folds a 16-bit stereo file's samples into each channel's peaks, a byte at a time", async () => {
    // Interleaved: left then right, frame by frame.
    const bytes = wav([0.5, -0.25, -0.75, 0.125], int16, { channels: 2 });
    const waveform = await wavPeaks(chunksOf(bytes, 1), bytes.byteLength);
    expect(waveform).toMatchObject({ sampleRate: 8000, channels: 2, samplesPerBlock: 1, length: 2 });
    const data = [...(waveform?.data ?? [])];
    expect(data[0]).toBeCloseTo(stored(0.5), -1);
    expect(data[2]).toBeCloseTo(stored(-0.25), -1);
    expect(data[4]).toBeCloseTo(stored(-0.75), -1);
    expect(data[6]).toBeCloseTo(stored(0.125), -1);
  });

  it("reads 8-bit, 24-bit and 64-bit float samples at their own scale", async () => {
    const eight = wav([0.5], (view, at, sample) => view.setUint8(at, 128 + sample * 128), { bits: 8 });
    const deep = wav(
      [-0.5],
      (view, at, sample) => {
        const value = Math.round(sample * 8388607);
        view.setUint16(at, value & 0xffff, true);
        view.setInt8(at + 2, value >> 16);
      },
      { bits: 24 },
    );
    const double = wav([0.25], (view, at, sample) => view.setFloat64(at, sample, true), { code: 3, bits: 64 });
    for (const [bytes, sample] of [
      [eight, 0.5],
      [deep, -0.5],
      [double, 0.25],
    ] as const) {
      const waveform = await wavPeaks(chunksOf(bytes, 4096), bytes.byteLength);
      expect(waveform?.data[sample < 0 ? 0 : 1]).toBeCloseTo(stored(sample), -1);
    }
  });

  it("takes an open data size from the file's", async () => {
    const bytes = wav([0.5, 0.5, 0.5], int16, { openSize: true });
    expect((await wavPeaks(chunksOf(bytes, 5), bytes.byteLength))?.length).toBe(3);
  });

  it("answers null for a file it can't read", async () => {
    const bytes = wav([0], int16, { code: 2 });
    expect(await wavPeaks(chunksOf(bytes, 64), bytes.byteLength)).toBeNull();
    expect(await wavPeaks(chunksOf(bytes.subarray(0, 20), 64), 20)).toBeNull();
  });
});
