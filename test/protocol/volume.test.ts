import { describe, expect, it } from "vitest";
import { fileMedia, isMediaStep, type MediaStep } from "../../src/protocol/mediaValue.ts";
import { changeVolume, volumeAt, volumeOf, volumeSettings } from "../../src/protocol/volume.ts";

const voice = fileMedia("space:voice.wav", "a".repeat(64), "audio/wav", { duration: 12 });
const stepOf = (media: typeof voice): MediaStep => {
  const part = media.parts[media.id];
  if (!isMediaStep(part)) throw new Error("No step");
  return part;
};

describe("a Volume node's settings", () => {
  it("leave the sound as it is where they say nothing", () => {
    const unchanged = { gain: 0, fadeIn: 0, fadeOut: 0 };
    expect(volumeSettings({})).toEqual(unchanged);
    expect(volumeSettings({ gain: "", fadeIn: "0", fadeOut: "0.0" })).toEqual(unchanged);
  });

  it("read a number written as text, no finer than a thousandth", () => {
    expect(volumeSettings({ gain: "-6.5", fadeIn: "0.25", fadeOut: "1.23456" })).toEqual({
      gain: -6.5,
      fadeIn: 0.25,
      fadeOut: 1.235,
    });
  });

  it.each([
    ["gain", "loud", `"gain" holds "loud"; it holds a number from -60 to 24 written as text.`],
    ["gain", "24.1", `"gain" holds "24.1"; it holds a number from -60 to 24 written as text.`],
    ["gain", -6, `"gain" holds -6; it holds a number from -60 to 24 written as text.`],
    ["fadeIn", "-1", `"fadeIn" holds "-1"; it holds a number from 0 to 30 written as text.`],
    ["fadeOut", "1e1", `"fadeOut" holds "1e1"; it holds a number from 0 to 30 written as text.`],
  ])("aren't guessed at: %s %j", (field, value, message) => {
    expect(volumeSettings({ [field]: value })).toEqual({ field, message });
  });
});

describe("a volume step", () => {
  it("writes only what changes the sound, and reads back", () => {
    const settings = { gain: -6, fadeIn: 0.5, fadeOut: 1 };
    const quiet = changeVolume(voice, settings);
    expect(stepOf(quiet)).toEqual({
      step: "volume",
      settings: "gain(-6dB) fade-in(0.5s) fade-out(1s)",
      of: [voice.id],
    });
    expect(volumeOf(stepOf(quiet))).toEqual(settings);
    const faded = changeVolume(voice, { gain: 0, fadeIn: 0, fadeOut: 2 });
    expect(stepOf(faded).settings).toBe("fade-out(2s)");
    expect(volumeOf(stepOf(faded))).toEqual({ gain: 0, fadeIn: 0, fadeOut: 2 });
    expect(quiet.duration).toBe(12);
  });

  it("isn't added where nothing changes", () => {
    expect(changeVolume(voice, { gain: 0, fadeIn: 0, fadeOut: 0 })).toBe(voice);
    expect(changeVolume(voice, { gain: -0, fadeIn: 0, fadeOut: 0 })).toBe(voice);
  });

  it.each([
    ["another step", { step: "levels", settings: "gain(-6dB)", of: ["a"] }],
    ["nothing", { step: "volume", settings: "", of: ["a"] }],
    ["a word this version doesn't know", { step: "volume", settings: "gain(-6dB) pan(-1x)", of: ["a"] }],
    ["another spelling of the same", { step: "volume", settings: "gain(-6.0dB)", of: ["a"] }],
    ["more than it takes", { step: "volume", settings: "gain(-600dB)", of: ["a"] }],
    ["two sounds", { step: "volume", settings: "gain(-6dB)", of: ["a", "b"] }],
  ])("isn't read from %s", (_what, step) => {
    expect(volumeOf(step)).toBeUndefined();
  });

  it("multiplies the sound by its gain, with each fade a straight line", () => {
    const at = (time: number, settings = {}) => volumeAt({ gain: 0, fadeIn: 0, fadeOut: 0, ...settings }, time, 12);
    expect(at(6, { gain: -20 })).toBeCloseTo(0.1, 12);
    expect(at(6, { gain: 6 })).toBeCloseTo(1.9953, 4);
    expect([0, 1, 2, 3].map((time) => at(time, { fadeIn: 2 }))).toEqual([0, 0.5, 1, 1]);
    expect([8, 10, 11, 12].map((time) => at(time, { fadeOut: 2 }))).toEqual([1, 1, 0.5, 0]);
    // Two that meet multiply, as one after the other would.
    expect(at(6, { fadeIn: 12, fadeOut: 12 })).toBe(0.25);
  });
});
