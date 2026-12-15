// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { Waveform } from "../../../src/protocol/waveform.ts";
import {
  createWaveformView,
  decibelMarks,
  decibelText,
  timeMarks,
  waveformPath,
} from "../../../web/lib/waveformView.ts";

// jsdom lays nothing out, so there is no resize to observe.
globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

// Two blocks of a stereo file: left at half scale then silent, right at
// full scale throughout.
const stereo: Waveform = {
  sampleRate: 48_000,
  samplesPerBlock: 100,
  channels: 2,
  length: 2,
  data: new Int16Array([-16384, 16384, -32767, 32767, 0, 0, -32767, 32767]),
};

describe("waveformPath", () => {
  it("draws a column per unit, from the merged peak at true level, full scale short of the edge", () => {
    expect(waveformPath(stereo, 2, 100)).toBe("M0 3h1v94h-1zM1 3h1v94h-1z");
  });

  it("gives each channel its own lane, a silent column still a line", () => {
    const left = "M0 26.5h1v47h-1zM1 50h1v1h-1z";
    const right = "M0 103h1v94h-1zM1 103h1v94h-1z";
    expect(waveformPath(stereo, 2, 200, true)).toBe(left + right);
  });

  it("keeps a silent column at least the thinnest line it is given", () => {
    const silent: Waveform = { ...stereo, channels: 1, length: 1, data: new Int16Array([0, 0]) };
    expect(waveformPath(silent, 1, 10, false, 2)).toBe("M0 5h1v2h-1z");
  });
});

describe("decibelMarks", () => {
  it("keeps the marks a lane has room for, loudest first", () => {
    expect(decibelMarks(177)).toEqual([0, -3, -6, -12, -18]);
    expect(decibelMarks(87)).toEqual([0, -3, -6, -12]);
  });

  it("has none where even full scale crowds the middle", () => {
    expect(decibelMarks(10)).toEqual([]);
  });

  it("prints a typographic minus", () => {
    expect(decibelMarks(177).map(decibelText)).toEqual(["0", "−3", "−6", "−12", "−18"]);
  });
});

describe("timeMarks", () => {
  it("labels the first step that leaves room, with ticks between", () => {
    const marks = timeMarks(222.4, 1000);
    expect(marks.filter((mark) => mark.label).map((mark) => mark.label)).toEqual([
      "0:00",
      "0:30",
      "1:00",
      "1:30",
      "2:00",
      "2:30",
      "3:00",
      "3:30",
    ]);
    expect(marks.length).toBe(45);
    expect(marks[1]).toEqual({ seconds: 5 });
  });

  it("reads hours", () => {
    const labels = timeMarks(3730, 1000).flatMap((mark) => mark.label ?? []);
    expect(labels.slice(0, 3)).toEqual(["0:00", "5:00", "10:00"]);
    expect(labels.at(-1)).toBe("1:00:00");
  });

  it("drops the ticks where even its widest step crowds them", () => {
    const marks = timeMarks(36_000, 100);
    expect(marks.every((mark) => mark.label !== undefined)).toBe(true);
    expect(marks.at(-1)?.label).toBe("10:00:00");
  });

  it("reads a short file to the hundredth", () => {
    expect(
      timeMarks(0.1, 1000)
        .filter((mark) => mark.label)
        .map((mark) => mark.label),
    ).toEqual(["0:00.00", "0:00.10"]);
  });

  it("has none without a length or a width", () => {
    expect(timeMarks(0, 1000)).toEqual([]);
    expect(timeMarks(10, 0)).toEqual([]);
  });
});

describe("createWaveformView", () => {
  const lanes = { get: () => false, subscribe: () => () => undefined };
  const view = (rulers?: boolean) =>
    createWaveformView({ media: document.createElement("audio"), seek: () => undefined, lanes, rulers });

  it("puts the rulers beside the waveform only when asked", () => {
    const plain = view().element;
    expect(plain.classList.contains("has-rulers")).toBe(false);
    expect(plain.querySelector(".audio-ruler-time")).toBeNull();
    const ruled = view(true).element;
    expect(ruled.classList.contains("has-rulers")).toBe(true);
    expect(ruled.querySelector(".audio-ruler-corner")?.textContent).toBe("dB");
    expect(ruled.querySelector(".audio-ruler-level")).not.toBeNull();
  });

  it("lays the played ground and lane lines under the waveform and the names over it", () => {
    const wave = view(true).element.querySelector(".audio-wave");
    const order = [...(wave?.children ?? [])].map((child) => child.getAttribute("class"));
    expect(order.slice(0, 5)).toEqual([
      "audio-wave-ground",
      "audio-wave-lanes",
      "audio-wave-svg",
      "audio-wave-played",
      "audio-wave-names",
    ]);
  });

  it("names the lanes only when each channel has its own", () => {
    let split = false;
    const listeners: ((on: boolean) => void)[] = [];
    const shown = createWaveformView({
      media: document.createElement("audio"),
      seek: () => undefined,
      lanes: {
        get: () => split,
        subscribe: (listener) => {
          listeners.push(listener);
          return () => undefined;
        },
      },
      rulers: true,
    });
    shown.show(stereo);
    const names = () => [...shown.element.querySelectorAll(".audio-wave-name")].map((name) => name.textContent);
    expect(names()).toEqual([""]);
    expect(shown.element.querySelector(".audio-wave-lanes")?.classList.contains("is-merged")).toBe(true);
    split = true;
    for (const listener of listeners) listener(true);
    expect(names()).toEqual(["L", "R"]);
  });
});
