import { describe, expect, it, vi } from "vitest";
import type { AudioFormatResponse } from "../../../src/protocol/api.ts";
import { encodeWaveform, type Waveform } from "../../../src/protocol/waveform.ts";
import type { HeldWaveform } from "../../../web/core/apiClient.ts";
import { createWaveforms, DECODE_CAP_SECONDS, pastDecodeCap } from "../../../web/services/waveforms.ts";

const format: AudioFormatResponse = {
  codec: "MP3",
  duration: 180,
  sampleRate: 44_100,
  bitDepth: null,
  channels: 2,
  bitrate: 320_000,
};

const waveform = (peak: number): Waveform => ({
  sampleRate: 44_100,
  samplesPerBlock: 1,
  channels: 1,
  length: 1,
  data: Int16Array.from([-peak, peak]),
});

function setup(held: () => HeldWaveform) {
  const deps = {
    fetchWaveform: vi.fn(async () => held()),
    putWaveform: vi.fn(async () => undefined),
    audioFormat: vi.fn(async () => format),
    make: vi.fn(async (): Promise<Waveform | undefined> => waveform(100)),
  };
  return { deps, waveforms: createWaveforms(deps) };
}

describe("createWaveforms", () => {
  it("draws the host's waveform, kept by the version its tag names", async () => {
    const { deps, waveforms } = setup(() => ({
      state: "held",
      bytes: encodeWaveform(waveform(7)),
      version: "1-1",
    }));
    expect(await waveforms.load("a.mp3")).toEqual(waveform(7));
    expect(waveforms.peek("a.mp3", "1-1")).toEqual(waveform(7));
    // Known by its version, it answers from memory.
    await waveforms.load("a.mp3", "1-1");
    expect(deps.fetchWaveform).toHaveBeenCalledTimes(1);
    expect(deps.make).not.toHaveBeenCalled();
  });

  it("makes one the host lacks from the file's header, and hands it to the host", async () => {
    const { deps, waveforms } = setup(() => ({ state: "absent", version: "1-2" }));
    expect(await waveforms.load("a.mp3")).toEqual(waveform(100));
    expect(deps.make).toHaveBeenCalledWith("a.mp3", format);
    expect(deps.putWaveform).toHaveBeenCalledWith("a.mp3", "1-2", encodeWaveform(waveform(100)));
  });

  it("tells the host when none can be made, and draws none", async () => {
    const { deps, waveforms } = setup(() => ({ state: "absent", version: "1-2" }));
    deps.make.mockResolvedValue(undefined);
    expect(await waveforms.load("long.mp3")).toBeUndefined();
    expect(deps.putWaveform).toHaveBeenCalledWith("long.mp3", "1-2", null);
  });

  it("makes nothing for a file the host marked as having none", async () => {
    const { deps, waveforms } = setup(() => ({ state: "none" }));
    expect(await waveforms.load("long.mp3")).toBeUndefined();
    expect(deps.make).not.toHaveBeenCalled();
  });

  it("asks once for a file asked for twice at once", async () => {
    const { deps, waveforms } = setup(() => ({ state: "absent", version: "1-2" }));
    await Promise.all([waveforms.load("a.mp3"), waveforms.load("a.mp3")]);
    expect(deps.fetchWaveform).toHaveBeenCalledTimes(1);
    expect(deps.make).toHaveBeenCalledTimes(1);
  });

  // Each decode holds a whole file's samples.
  it("decodes one file at a time", async () => {
    const { deps, waveforms } = setup(() => ({ state: "absent", version: "1-2" }));
    let running = 0;
    let most = 0;
    deps.make.mockImplementation(async () => {
      running++;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return waveform(1);
    });
    await Promise.all(["a.mp3", "b.mp3", "c.mp3"].map((path) => waveforms.load(path)));
    expect(deps.make).toHaveBeenCalledTimes(3);
    expect(most).toBe(1);
  });

  it("draws none for a file it couldn't decode or a host it couldn't reach", async () => {
    const { deps, waveforms } = setup(() => ({ state: "absent", version: "1-2" }));
    deps.make.mockRejectedValueOnce(new Error("Unable to decode audio data"));
    expect(await waveforms.load("a.mp3")).toBeUndefined();
    expect(deps.putWaveform).toHaveBeenCalledWith("a.mp3", "1-2", null);
    deps.fetchWaveform.mockRejectedValueOnce(new Error("offline"));
    expect(await waveforms.load("b.mp3")).toBeUndefined();
  });
});

describe("pastDecodeCap", () => {
  it("reads the header's length, else the file's size", () => {
    expect(pastDecodeCap({ ...format, duration: DECODE_CAP_SECONDS }, undefined)).toBe(false);
    expect(pastDecodeCap({ ...format, duration: DECODE_CAP_SECONDS + 1 }, 1)).toBe(true);
    expect(pastDecodeCap({ ...format, duration: null }, 50 * 1024 * 1024)).toBe(false);
    expect(pastDecodeCap({ ...format, duration: null }, 200 * 1024 * 1024)).toBe(true);
    expect(pastDecodeCap({ ...format, duration: null }, undefined)).toBe(false);
  });
});
