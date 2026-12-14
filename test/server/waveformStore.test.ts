import { existsSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
  createDiskWaveformStore,
  parseAudioFormat,
  parseWaveformFacts,
  waveformKey,
} from "../../src/server/waveformStore.ts";
import { tempDir } from "../support/isolation.ts";

const audio = { codec: "MP3", duration: 222.4, sampleRate: 44_100, bitDepth: null, channels: 2, bitrate: 320_000 };

describe("disk waveform store", () => {
  let dir: string;

  beforeEach(() => {
    dir = tempDir("pragma-waveforms-");
  });

  const key = (version: string) => ({ root: "/space", file: "/space/sounds/a.mp3", version });

  it("answers a waveform only for the version it was made from", async () => {
    const store = createDiskWaveformStore(dir);
    await store.write(key("1-1"), new Uint8Array([1, 2, 3]), { audio });
    expect(await store.facts(key("1-1"))).toEqual({ audio });
    expect([...((await store.read(key("1-1"))) ?? [])]).toEqual([1, 2, 3]);
    expect(await store.facts(key("1-2"))).toBeUndefined();
    expect(await store.read(key("1-2"))).toBeUndefined();
  });

  it("keeps word that none can be made, with the header's facts and no bytes", async () => {
    const store = createDiskWaveformStore(dir);
    await store.write(key("1-1"), null, { audio, waveform: false });
    expect(await store.facts(key("1-1"))).toEqual({ audio, waveform: false });
    expect(await store.read(key("1-1"))).toBeUndefined();
  });

  it("measures what it holds and clears it", async () => {
    const store = createDiskWaveformStore(dir);
    await store.write(key("1-1"), new Uint8Array(100), { audio });
    expect((await store.usage()).count).toBe(1);
    await store.clear();
    expect(await store.usage()).toEqual({ bytes: 0, count: 0 });
    expect(existsSync(dir)).toBe(false);
  });

  // A stored file of an older shape is never read as this one.
  it("keys every waveform by the stored format's version too", () => {
    expect(waveformKey(key("1-1")).version).toBe("w1-1-1");
  });
});

describe("parseAudioFormat", () => {
  it("reads a header's facts, each one known or null", () => {
    expect(parseAudioFormat(audio)).toEqual(audio);
    const none = { codec: null, duration: null, sampleRate: null, bitDepth: null, channels: null, bitrate: null };
    expect(parseAudioFormat(none)).toEqual(none);
  });

  it("refuses facts that don't read", () => {
    expect(parseAudioFormat(null)).toBeUndefined();
    expect(parseAudioFormat({ ...audio, duration: -1 })).toBeUndefined();
    expect(parseAudioFormat({ ...audio, channels: "2" })).toBeUndefined();
    expect(parseAudioFormat({ ...audio, codec: "x".repeat(65) })).toBeUndefined();
    expect(parseAudioFormat({ ...audio, bitrate: undefined })).toBeUndefined();
  });
});

describe("parseWaveformFacts", () => {
  it("reads facts with a waveform or with word that none can be made", () => {
    expect(parseWaveformFacts({ audio })).toEqual({ audio });
    expect(parseWaveformFacts({ audio, waveform: false })).toEqual({ audio, waveform: false });
  });

  it("refuses any other mark, and facts without a header's", () => {
    expect(parseWaveformFacts({ audio, waveform: true })).toBeUndefined();
    expect(parseWaveformFacts({ waveform: false })).toBeUndefined();
    expect(parseWaveformFacts("audio")).toBeUndefined();
  });
});
