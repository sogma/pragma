// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  barLevel,
  createLevelMeter,
  heldPeak,
  meterShare,
  peakDecibels,
  peakText,
} from "../../../web/lib/levelMeter.ts";

describe("meterShare", () => {
  it("reaches up the bar evenly in dB from −48, held to its ends", () => {
    expect(meterShare(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(meterShare(-60)).toBe(0);
    expect(meterShare(-24)).toBe(0.5);
    expect(meterShare(-6)).toBe(0.875);
    expect(meterShare(3)).toBe(1);
  });
});

describe("peakDecibels", () => {
  it("reads the loudest sample, either sign", () => {
    expect(peakDecibels(new Float32Array([0, -0.5, 0.25]))).toBeCloseTo(-6.02, 2);
  });

  it("reads silence as nothing", () => {
    expect(peakDecibels(new Float32Array(4))).toBe(Number.NEGATIVE_INFINITY);
  });
});

describe("barLevel", () => {
  it("rises at once and falls 30 dB a second, never under the sound", () => {
    expect(barLevel(-30, -6, 0.1)).toBe(-6);
    expect(barLevel(-10, -40, 0.1)).toBeCloseTo(-13);
    expect(barLevel(-10, -11, 0.1)).toBe(-11);
  });

  it("drops out once it falls past the bottom", () => {
    expect(barLevel(-47, Number.NEGATIVE_INFINITY, 0.1)).toBe(Number.NEGATIVE_INFINITY);
  });
});

describe("heldPeak", () => {
  it("holds a peak a second, then falls", () => {
    const held = heldPeak({ db: -20, since: 0 }, -6, 100, 0.016);
    expect(held).toEqual({ db: -6, since: 100 });
    expect(heldPeak(held, -30, 900, 0.1)).toBe(held);
    expect(heldPeak(held, -30, 1200, 0.1).db).toBeCloseTo(-9);
  });

  it("falls with a bar it has met rather than holding again", () => {
    const met = heldPeak({ db: -6, since: 0 }, -12, 2000, 0.2);
    expect(met).toEqual({ db: -12, since: 0 });
    expect(heldPeak(met, -13, 2100, 0.1).db).toBe(-13);
  });
});

describe("peakText", () => {
  it("prints a tenth of a dB with a typographic minus, a plus past full scale", () => {
    expect(peakText(Number.NEGATIVE_INFINITY)).toBe("−∞");
    expect(peakText(-3.14)).toBe("−3.1");
    expect(peakText(0.42)).toBe("+0.4");
    expect(peakText(-0.01)).toBe("0.0");
  });
});

class FakeNode {
  readonly connections: [unknown, number | undefined][] = [];
  connect<T>(target: T, output?: number): T {
    this.connections.push([target, output]);
    return target;
  }
  disconnect(): void {}
}

class FakeAnalyser extends FakeNode {
  fftSize = 0;
  level = 0;
  getFloatTimeDomainData(out: Float32Array): void {
    out.fill(0);
    out[0] = this.level;
  }
}

class FakeGraph {
  state = "suspended";
  readonly destination = new FakeNode();
  readonly gain = Object.assign(new FakeNode(), { gain: { value: 1 } });
  readonly analysers: FakeAnalyser[] = [];
  splitterOutputs = 0;
  readonly startable: boolean;
  constructor(startable = true) {
    this.startable = startable;
  }
  resume = vi.fn(async () => {
    if (this.startable) this.state = "running";
  });
  close = vi.fn(async () => {
    this.state = "closed";
  });
  createMediaElementSource = vi.fn(() => new FakeNode());
  createGain = () => this.gain;
  createChannelSplitter(outputs: number) {
    this.splitterOutputs = outputs;
    return new FakeNode();
  }
  createAnalyser() {
    const analyser = new FakeAnalyser();
    this.analysers.push(analyser);
    return analyser;
  }
}

describe("createLevelMeter", () => {
  let frames: FrameRequestCallback[] = [];
  const flushFrame = (now: number) => {
    const due = frames;
    frames = [];
    for (const callback of due) callback(now);
  };

  beforeEach(() => {
    frames = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
  });
  afterEach(() => vi.unstubAllGlobals());

  const playing = (media: HTMLMediaElement) => {
    Object.defineProperty(media, "paused", { value: false, configurable: true });
    media.dispatchEvent(new Event("play"));
  };
  const levels = (meter: { element: HTMLElement }) =>
    [...meter.element.querySelectorAll<HTMLElement>(".level-meter-bar")].map((bar) =>
      Number(bar.style.getPropertyValue("--level")),
    );
  const peak = (meter: { element: HTMLElement }) => meter.element.querySelector(".level-meter-peak");

  it("draws a solid bar per channel, named L and R, with its scale", () => {
    const meter = createLevelMeter({ media: document.createElement("audio") });
    const names = [...meter.element.querySelectorAll(".level-meter-name")].map((name) => name.textContent);
    expect(names).toEqual(["L", "R"]);
    const parts = [...meter.element.querySelectorAll(".level-meter-bar")[0].children].map((part) => part.className);
    expect(parts).toEqual(["level-meter-fill", "level-meter-hold"]);
    const marks = [...meter.element.querySelectorAll(".level-meter-mark")].map((mark) => mark.textContent);
    expect(marks).toEqual(["0", "−6", "−12", "−18", "−24", "−36", "−48"]);
    expect(peak(meter)?.textContent).toBe("−∞");
    meter.setChannels(1);
    expect(meter.element.querySelectorAll(".level-meter-channel")).toHaveLength(1);
    expect(meter.element.querySelector(".level-meter-name")?.textContent).toBe("");
  });

  it("leaves the volume on the element without a graph", () => {
    const media = document.createElement("audio");
    const meter = createLevelMeter({ media });
    meter.applyVolume({ level: 0.4, muted: true });
    playing(media);
    expect(media.volume).toBe(0.4);
    expect(media.muted).toBe(true);
    expect(frames).toEqual([]);
  });

  it("taps a playing sound, the volume on a gain after the tap, the element at full", async () => {
    const media = document.createElement("audio");
    const graph = new FakeGraph();
    const meter = createLevelMeter({ media, graph: () => graph as unknown as AudioContext });
    meter.applyVolume({ level: 0.4, muted: false });
    playing(media);
    await vi.waitFor(() => expect(graph.createMediaElementSource).toHaveBeenCalledWith(media));
    expect(media.volume).toBe(1);
    expect(media.muted).toBe(false);
    expect(graph.gain.gain.value).toBe(0.4);
    expect(graph.gain.connections).toEqual([[graph.destination, undefined]]);
    meter.applyVolume({ level: 0.4, muted: true });
    expect(graph.gain.gain.value).toBe(0);
    expect(media.volume).toBe(1);

    expect(graph.splitterOutputs).toBe(2);
    graph.analysers[0].level = 0.5;
    graph.analysers[1].level = 1;
    flushFrame(0);
    expect(levels(meter)).toEqual([0.875, 1]);
    expect(peak(meter)?.textContent).toBe("0.0");
    expect(peak(meter)?.classList.contains("is-hot")).toBe(true);

    peak(meter)?.dispatchEvent(new MouseEvent("click"));
    expect(peak(meter)?.textContent).toBe("−∞");
    meter.dispose();
    expect(graph.close).toHaveBeenCalled();
  });

  it("taps a mono sound through one bar once its channels are known", async () => {
    const media = document.createElement("audio");
    const graph = new FakeGraph();
    const meter = createLevelMeter({ media, graph: () => graph as unknown as AudioContext });
    playing(media);
    await vi.waitFor(() => expect(graph.splitterOutputs).toBe(2));
    meter.setChannels(1);
    expect(graph.splitterOutputs).toBe(1);
    graph.analysers[graph.analysers.length - 1].level = 0.25;
    flushFrame(0);
    expect(levels(meter)).toEqual([0.749]);
    // Gone quiet, the bar falls 30 dB a second while its peak's line holds.
    graph.analysers[graph.analysers.length - 1].level = 0;
    flushFrame(500);
    expect(levels(meter)).toEqual([0.437]);
    const bar = meter.element.querySelector<HTMLElement>(".level-meter-bar");
    expect(bar?.style.getPropertyValue("--held")).toBe("0.749");
  });

  it("never taps a graph that cannot start, so the sound still plays", async () => {
    const media = document.createElement("audio");
    const graph = new FakeGraph(false);
    const meter = createLevelMeter({ media, graph: () => graph as unknown as AudioContext });
    meter.applyVolume({ level: 0.6, muted: false });
    playing(media);
    await vi.waitFor(() => expect(graph.resume).toHaveBeenCalled());
    await Promise.resolve();
    expect(graph.createMediaElementSource).not.toHaveBeenCalled();
    expect(media.volume).toBe(0.6);
    meter.dispose();
    expect(graph.close).toHaveBeenCalled();
  });
});
