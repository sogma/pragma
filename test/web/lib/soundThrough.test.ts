// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Waveform } from "../../../src/protocol/waveform.ts";
import type { playThrough as PlayThrough } from "../../../web/lib/soundThrough.ts";
import { levelLine, levelThrough, waveformThrough } from "../../../web/lib/soundThrough.ts";

const FADES = { gain: -6, fadeIn: 2, fadeOut: 3 };

/** The level a line drawn through the points gives at a time. */
function along(from: { time: number; level: number }, line: { time: number; level: number }[], time: number): number {
  const points = [from, ...line];
  const next = points.findIndex((point) => point.time >= time);
  if (next <= 0) return points[0].level;
  const [a, b] = [points[next - 1], points[next]];
  return a.level + ((b.level - a.level) * (time - a.time)) / (b.time - a.time);
}

/** How far the line runs from the steps' own level, at worst. */
function strays(steps: (typeof FADES)[], from: number, duration: number): number {
  const line = levelLine(steps, from, duration);
  const start = { time: from, level: levelThrough(steps, from, duration) };
  const times = Array.from({ length: 1000 }, (_, i) => from + ((duration - from) * i) / 999);
  return Math.max(...times.map((time) => Math.abs(along(start, line, time) - levelThrough(steps, time, duration))));
}

describe("the line a sound's level follows", () => {
  it("turns where a fade ends or begins, and no more often", () => {
    const line = levelLine([FADES], 0, 12);
    expect(line.map(({ time }) => time)).toEqual([2, 9, 12]);
    expect(line[0].level).toBeCloseTo(0.501, 3);
    expect(line[2].level).toBe(0);
  });

  it("starts from the middle of a fade", () => {
    expect(levelLine([FADES], 1, 12).map(({ time }) => time)).toEqual([2, 9, 12]);
    expect(levelLine([FADES], 10, 12)).toEqual([{ time: 12, level: 0 }]);
    expect(levelLine([FADES], 12, 12)).toEqual([]);
  });

  it.each([
    ["one node's fades", [FADES], 0, 12],
    ["a fade in over another", [FADES, { gain: 6, fadeIn: 5, fadeOut: 0 }], 0, 12],
    ["fades that cross in a short sound", [{ gain: 0, fadeIn: 3, fadeOut: 3 }], 0, 4],
    ["the same from its middle", [{ gain: 0, fadeIn: 3, fadeOut: 3 }], 1.5, 4],
  ])("follows %s to a thousandth", (_, steps, from, duration) => {
    expect(strays(steps, from, duration)).toBeLessThan(0.001);
  });

  it("has no fade out in a sound without an end", () => {
    const endless = Number.POSITIVE_INFINITY;
    expect(levelLine([FADES], 0, endless).map(({ time }) => time)).toEqual([2]);
    expect(levelThrough([FADES], 3600, endless)).toBeCloseTo(0.501, 3);
  });
});

describe("a waveform through Volume steps", () => {
  // Ten blocks of a tenth of a second, two channels, each from -10000 to 20000.
  const waveform: Waveform = {
    sampleRate: 1000,
    samplesPerBlock: 100,
    channels: 2,
    length: 10,
    data: Int16Array.from({ length: 40 }, (_, i) => (i % 2 ? 20000 : -10000)),
  };

  it("is the file's own where nothing changes it", () => {
    expect(waveformThrough(waveform, [])).toBe(waveform);
  });

  it("is louder or quieter by block, cut at full scale", () => {
    const { data, length, channels } = waveformThrough(waveform, [{ gain: 6, fadeIn: 0.5, fadeOut: 0 }]);
    expect([length, channels, data.length]).toEqual([10, 2, 40]);
    const loud = 10 ** (6 / 20);
    // The first block's middle is a tenth into the fade.
    expect([...data.slice(0, 4)]).toEqual([-1995, 3991, -1995, 3991]);
    expect([...data.slice(20, 24)]).toEqual([Math.round(-10000 * loud), 32767, Math.round(-10000 * loud), 32767]);
    expect(waveform.data[1]).toBe(20000);
  });
});

/** The browser's audio graph, its clock moved by hand. */
class FakeContext {
  static made: FakeContext[] = [];
  currentTime = 100;
  state = "suspended";
  destination = { name: "speakers" };
  taken: HTMLMediaElement[] = [];
  gains: FakeGain[] = [];
  constructor() {
    FakeContext.made.push(this);
  }
  async resume() {
    this.state = "running";
  }
  createGain() {
    const gain = new FakeGain(this);
    this.gains.push(gain);
    return gain;
  }
  createMediaElementSource(element: HTMLMediaElement) {
    if (this.taken.includes(element)) throw new Error("Taken in twice");
    this.taken.push(element);
    return { connect: (to: unknown) => to };
  }
}

class FakeGain {
  /** The level's line, by the graph's clock. */
  points: { time: number; level: number }[] = [];
  readonly gain = {
    cancelScheduledValues: vi.fn((from: number) => {
      this.points = this.points.filter(({ time }) => time < from);
    }),
    setValueAtTime: vi.fn((level: number, time: number) => {
      this.points.push({ time, level });
    }),
    linearRampToValueAtTime: vi.fn((level: number, time: number) => {
      this.points.push({ time, level });
    }),
  };
  constructor(readonly context: FakeContext) {}
  connect(to: unknown) {
    return to;
  }
  /** The level it reaches at a time of the graph's clock. */
  at(time: number): number {
    const [first, ...rest] = this.points;
    return along(first, rest, time);
  }
  /** The last it is told to reach. */
  get rests(): number | undefined {
    return this.points.at(-1)?.level;
  }
}

function sound(duration = 12) {
  const audio = document.createElement("audio");
  const state = { currentTime: 0, paused: true, playbackRate: 1, duration, seeking: false, readyState: 4 };
  for (const key of Object.keys(state) as (keyof typeof state)[]) {
    Object.defineProperty(audio, key, { get: () => state[key], configurable: true });
  }
  const tell = (type: string) => audio.dispatchEvent(new Event(type));
  return { audio, state, tell };
}

describe("a sound played through Volume steps", () => {
  let playThrough: typeof PlayThrough;
  const graph = () => FakeContext.made[0];

  // One graph lives as long as the page does, so each test has a page's own.
  beforeEach(async () => {
    FakeContext.made = [];
    vi.stubGlobal("AudioContext", FakeContext);
    vi.resetModules();
    ({ playThrough } = await import("../../../web/lib/soundThrough.ts"));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("leaves an element alone until a press takes it in", () => {
    const { audio } = sound();
    playThrough(audio, [FADES], false);
    expect(FakeContext.made).toHaveLength(0);
    playThrough(audio, [FADES], true);
    expect(graph().taken).toEqual([audio]);
    expect(graph().state).toBe("running");
  });

  it("takes each in once, on one graph", () => {
    const [one, other] = [sound(), sound()];
    playThrough(one.audio, [FADES], true);
    playThrough(other.audio, [], true);
    playThrough(one.audio, [], true);
    expect(FakeContext.made).toHaveLength(1);
    expect(graph().taken).toEqual([one.audio, other.audio]);
    expect(graph().gains).toHaveLength(2);
  });

  it("starts a fade in from silence and holds the gain after it", () => {
    const { audio, state, tell } = sound();
    playThrough(audio, [FADES], true);
    state.paused = false;
    tell("play");
    const [gain] = graph().gains;
    expect(gain.at(100)).toBe(0);
    expect(gain.at(101)).toBeCloseTo(0.25, 1);
    expect(gain.at(105)).toBeCloseTo(0.501, 2);
    expect(gain.rests).toBe(0);
  });

  it("goes from one card's level to another's over a moment, so nothing clicks", () => {
    const { audio, state, tell } = sound();
    playThrough(audio, [{ gain: -20, fadeIn: 0, fadeOut: 0 }], true);
    state.paused = false;
    tell("play");
    state.currentTime = 4;
    graph().currentTime = 104;
    playThrough(audio, [], true);
    const [gain] = graph().gains;
    expect(gain.at(104)).toBeCloseTo(0.1, 2);
    expect(gain.at(104.007)).toBeLessThan(0.7);
    expect(gain.at(104.02)).toBe(1);
  });

  it("follows a seek, a new speed and a wait for the file", () => {
    const { audio, state, tell } = sound();
    playThrough(audio, [FADES], true);
    state.paused = false;
    tell("play");
    const [gain] = graph().gains;
    // To the fade out, a second and a half before the end.
    state.currentTime = 10.5;
    tell("seeked");
    expect(gain.at(100.05)).toBeCloseTo(0.24, 1);
    // Twice as fast, it is over in half the time.
    state.playbackRate = 2;
    tell("ratechange");
    expect(gain.points.at(-1)?.time).toBeCloseTo(100.75, 5);
    // It stood still for a second, by the graph's clock.
    state.playbackRate = 1;
    tell("ratechange");
    graph().currentTime = 101;
    tell("timeupdate");
    expect(gain.at(101.05)).toBeCloseTo(0.24, 1);
  });

  it("holds the level where a sound stands still, so going on from there is no blip", () => {
    const { audio, state, tell } = sound();
    playThrough(audio, [FADES], true);
    const [gain] = graph().gains;
    state.paused = false;
    // Its file is still to come, however long that takes.
    state.readyState = 2;
    tell("play");
    expect(gain.rests).toBe(0);
    graph().currentTime = 101;
    state.readyState = 4;
    tell("playing");
    expect(gain.at(101)).toBe(0);
    expect(gain.at(102)).toBeCloseTo(0.25, 1);

    state.currentTime = 5;
    graph().currentTime = 106;
    state.paused = true;
    tell("pause");
    expect(gain.rests).toBeCloseTo(0.501, 2);
    // Back to the start, and played much later.
    state.currentTime = 0;
    state.seeking = true;
    tell("seeking");
    state.seeking = false;
    tell("seeked");
    expect(gain.rests).toBe(0);
    graph().currentTime = 200;
    state.paused = false;
    tell("play");
    expect(gain.at(200)).toBe(0);
  });
});
