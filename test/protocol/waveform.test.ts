import { describe, expect, it } from "vitest";
import {
  createPeakBuilder,
  decodeWaveform,
  encodeWaveform,
  MAX_WAVEFORM_BYTES,
  peakRange,
  samplesPerBlock,
  WAVEFORM_BLOCKS,
  WAVEFORM_HEADER_BYTES,
  type Waveform,
} from "../../src/protocol/waveform.ts";

const stereo: Waveform = {
  sampleRate: 44_100,
  samplesPerBlock: 10,
  channels: 2,
  length: 3,
  data: Int16Array.from([-10, 20, -30, 40, -50, 60, -70, 80, -32767, 32767, 0, 0]),
};

describe("the stored waveform", () => {
  it("reads back exactly what it wrote", () => {
    expect(decodeWaveform(encodeWaveform(stereo))).toEqual(stereo);
  });

  // The format's own header, so a file from any tool that writes it reads here.
  it("writes version 2, 16-bit, little-endian, in the format's field order", () => {
    const bytes = encodeWaveform(stereo);
    const view = new DataView(bytes.buffer);
    expect(bytes.byteLength).toBe(WAVEFORM_HEADER_BYTES + 12 * 2);
    expect([0, 4, 8, 12, 16, 20].map((at) => view.getInt32(at, true))).toEqual([2, 0, 44_100, 10, 3, 2]);
    expect(view.getInt16(WAVEFORM_HEADER_BYTES, true)).toBe(-10);
  });

  it("reads one from inside a larger buffer", () => {
    const bytes = encodeWaveform(stereo);
    const padded = new Uint8Array(bytes.byteLength + 7);
    padded.set(bytes, 3);
    expect(decodeWaveform(padded.subarray(3, 3 + bytes.byteLength))).toEqual(stereo);
  });

  it("refuses bytes that aren't a waveform it serves", () => {
    const tamper = (at: number, value: number) => {
      const bytes = encodeWaveform(stereo);
      new DataView(bytes.buffer).setInt32(at, value, true);
      return decodeWaveform(bytes);
    };
    expect(tamper(0, 1)).toBeUndefined();
    expect(tamper(4, 1)).toBeUndefined();
    expect(tamper(8, 0)).toBeUndefined();
    expect(tamper(12, 0)).toBeUndefined();
    expect(tamper(16, WAVEFORM_BLOCKS + 1)).toBeUndefined();
    expect(tamper(20, 0)).toBeUndefined();
    expect(tamper(20, 33)).toBeUndefined();
    expect(decodeWaveform(encodeWaveform(stereo).subarray(0, 30))).toBeUndefined();
    expect(decodeWaveform(new Uint8Array(10))).toBeUndefined();
    expect(decodeWaveform(new Uint8Array(MAX_WAVEFORM_BYTES + 4))).toBeUndefined();
  });
});

describe("samplesPerBlock", () => {
  it("rounds up so a file never takes more than the fixed count of blocks", () => {
    expect(samplesPerBlock(WAVEFORM_BLOCKS * 100)).toBe(100);
    expect(samplesPerBlock(WAVEFORM_BLOCKS * 100 + 1)).toBe(101);
    expect(samplesPerBlock(10)).toBe(1);
    expect(samplesPerBlock(0)).toBe(1);
  });
});

describe("createPeakBuilder", () => {
  it("keeps each block's lowest and highest per channel, across runs of any length", () => {
    const frames = WAVEFORM_BLOCKS * 2;
    const builder = createPeakBuilder(2, frames, 48_000);
    const left = Float32Array.from({ length: frames }, (_, at) => (at === 3 ? 0.5 : at === 2 ? -0.25 : 0));
    const right = Float32Array.from({ length: frames }, (_, at) => (at === frames - 1 ? -1 : 0));
    // Split mid-block, the second run read from an offset.
    builder.add([left, right], 3);
    builder.add([left, right], frames - 3, 3);
    const waveform = builder.finish();
    expect(waveform).toMatchObject({ sampleRate: 48_000, samplesPerBlock: 2, channels: 2, length: WAVEFORM_BLOCKS });
    expect([...waveform.data.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
    expect([...waveform.data.subarray(4, 8)]).toEqual([Math.round(-0.25 * 32767), Math.round(0.5 * 32767), 0, 0]);
    expect([...waveform.data.subarray(-4)]).toEqual([0, 0, -32767, 0]);
  });

  it("clips a decode's overshoot to full scale and reads blocks no frame reached as silence", () => {
    const builder = createPeakBuilder(1, 4, 8000);
    builder.add([Float32Array.from([1.4, -2])], 2);
    const waveform = builder.finish();
    expect(waveform.length).toBe(4);
    expect([...waveform.data]).toEqual([32767, 32767, -32767, -32767, 0, 0, 0, 0]);
  });

  it("ignores frames past the count it was given", () => {
    const builder = createPeakBuilder(1, 2, 8000);
    builder.add([Float32Array.from([0.5, 0.5, 1])], 3);
    expect(Math.max(...builder.finish().data)).toBe(Math.round(0.5 * 32767));
  });

  it("makes an empty waveform of an empty file", () => {
    expect(createPeakBuilder(2, 0, 8000).finish()).toMatchObject({ length: 0, data: new Int16Array(0) });
  });
});

describe("peakRange", () => {
  it("merges every channel over the blocks a column covers, at full scale ±1", () => {
    const [low, high] = peakRange(stereo, 0, 2);
    expect(low).toBeCloseTo(-70 / 32767);
    expect(high).toBeCloseTo(80 / 32767);
  });

  it("reads one channel alone", () => {
    expect(peakRange(stereo, 0, 2, 0)).toEqual([-50 / 32767, 60 / 32767]);
    expect(peakRange(stereo, 2, 3, 1)).toEqual([0, 0]);
  });

  // A column narrower than a block still reads the block it falls in.
  it("covers at least one block, and reads silence past the end", () => {
    expect(peakRange(stereo, 2.2, 2.4, 0)).toEqual([-1, 1]);
    expect(peakRange(stereo, 5, 6)).toEqual([0, 0]);
  });
});
