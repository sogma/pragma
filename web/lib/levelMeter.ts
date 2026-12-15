// A live level meter for a sound as it plays: each channel's peak as a solid
// bar, from −48 dBFS at the bottom to full scale, with its peak held a moment
// as a line, and the highest printed above (web/styles/level-meter.css).
//
// The meter taps the element through an audio graph, which then carries all
// of its sound for the element's life. The tap reads before the volume, so
// the meter shows the file's own level: the volume goes on a gain after it,
// and the element's own stays at full, where it would scale the reading.
import { DisposableStore, listen } from "./disposable.ts";
import type { Volume } from "./videoPlayer.ts";
import { decibelText } from "./waveformView.ts";

export const METER_FLOOR = -48;
// How fast a bar and a held peak fall, and how long a peak is held first.
const FALL_PER_SECOND = 30;
const HOLD_MS = 1000;
// The highest peak reads red from here, in dBFS.
const HOT_FROM = -2;
const SCALE_MARKS = [0, -6, -12, -18, -24, -36, -48];
// Samples each reading spans: about 40 ms, longer than a frame, so no peak
// falls between two readings.
const WINDOW = 2048;

/** The loudest sample's level in dBFS, −Infinity for silence. */
export function peakDecibels(samples: Float32Array): number {
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  return peak > 0 ? 20 * Math.log10(peak) : Number.NEGATIVE_INFINITY;
}

/** How far up its bar `db` reaches, from 0 at the floor to 1 at full scale. */
export function meterShare(db: number): number {
  return Math.min(1, Math.max(0, (db - METER_FLOOR) / -METER_FLOOR));
}

const fall = (db: number, seconds: number) => {
  const fallen = db - FALL_PER_SECOND * seconds;
  return fallen < METER_FLOOR ? Number.NEGATIVE_INFINITY : fallen;
};

/** What a bar shows `seconds` after it showed `shown`, the sound now
 * peaking at `peak`: up at once, down no faster than it falls. */
export function barLevel(shown: number, peak: number, seconds: number): number {
  return peak >= shown ? peak : Math.max(peak, fall(shown, seconds));
}

export interface HeldPeak {
  db: number;
  /** When the bar last rose to it, in milliseconds. */
  since: number;
}

/** The held peak once the bar shows `shown` at `now`. Only a rise holds it
 * anew: a bar falling at the held peak's own rate would otherwise hold it
 * again on every frame they meet. */
export function heldPeak(held: HeldPeak, shown: number, now: number, seconds: number): HeldPeak {
  if (shown > held.db) return { db: shown, since: now };
  if (now - held.since < HOLD_MS) return held;
  return { db: Math.max(shown, fall(held.db, seconds)), since: held.since };
}

/** `−3.1`, `+0.4` past full scale, `−∞` before any sound. */
export function peakText(db: number): string {
  if (db === Number.NEGATIVE_INFINITY) return "−∞";
  const size = Math.abs(db).toFixed(1);
  return db <= -0.05 ? `−${size}` : db >= 0.05 ? `+${size}` : size;
}

export interface LevelMeterOptions {
  media: HTMLMediaElement;
  /** A new audio graph to read the sound through, made at the first play.
   * Absent, or one that cannot start, leaves the sound as it plays and the
   * meter at rest. */
  graph?: () => AudioContext;
}

export interface LevelMeter {
  readonly element: HTMLElement;
  /** How many channels the sound has: a bar for each. Two until told. */
  setChannels(count: number): void;
  /** Puts the shared volume on the sound: on the gain after the tap once
   * there is one, on the element until then. */
  applyVolume(volume: Volume): void;
  dispose(): void;
}

interface Tap {
  context: AudioContext;
  source: MediaElementAudioSourceNode;
  gain: GainNode;
  splitter?: ChannelSplitterNode;
  analysers: AnalyserNode[];
}

interface Bar {
  element: HTMLElement;
  shown: number;
  held: HeldPeak;
  /** The shares last drawn, to a thousandth. */
  drawn: [number, number];
}

const div = (className: string) => {
  const element = document.createElement("div");
  element.className = className;
  return element;
};

const channelName = (channel: number, count: number) =>
  count === 1 ? "" : count === 2 ? ["L", "R"][channel] : String(channel + 1);

export function createLevelMeter(options: LevelMeterOptions): LevelMeter {
  const { media } = options;
  const store = new DisposableStore();
  const element = div("level-meter");
  const peak = document.createElement("button");
  peak.type = "button";
  peak.className = "level-meter-peak";
  peak.setAttribute("aria-label", "Reset highest peak");
  peak.dataset.tooltip = "Highest peak. Click to reset";
  const scale = div("level-meter-scale");
  for (const db of SCALE_MARKS) {
    const mark = div("level-meter-mark");
    mark.style.setProperty("--at", String(db / METER_FLOOR));
    mark.textContent = decibelText(db);
    scale.append(mark);
  }
  const channelBox = div("level-meter-channels");
  const body = div("level-meter-body");
  body.setAttribute("aria-hidden", "true");
  body.append(scale, channelBox);
  element.append(peak, body);

  let channels = 0;
  let bars: Bar[] = [];
  let highest = Number.NEGATIVE_INFINITY;
  let volume: Volume = { level: 1, muted: false };
  let tap: Tap | undefined;
  let context: AudioContext | undefined;
  let disposed = false;
  let frameRequest = 0;
  let lastFrame: number | undefined;
  const samples = new Float32Array(WINDOW);

  function drawPeak(): void {
    peak.textContent = peakText(highest);
    peak.classList.toggle("is-hot", highest > HOT_FROM);
  }

  function drawBars(): void {
    channelBox.replaceChildren();
    bars = [];
    for (let channel = 0; channel < channels; channel++) {
      const column = div("level-meter-channel");
      const bar = div("level-meter-bar");
      bar.append(div("level-meter-fill"), div("level-meter-hold"));
      const name = div("level-meter-name");
      name.textContent = channelName(channel, channels);
      column.append(bar, name);
      channelBox.append(column);
      bars.push({
        element: bar,
        shown: Number.NEGATIVE_INFINITY,
        held: { db: Number.NEGATIVE_INFINITY, since: 0 },
        drawn: [0, 0],
      });
    }
  }

  function paint(bar: Bar): void {
    const round = (share: number) => Math.round(share * 1000) / 1000;
    const level = round(meterShare(bar.shown));
    const held = round(meterShare(bar.held.db));
    if (level === bar.drawn[0] && held === bar.drawn[1]) return;
    bar.drawn = [level, held];
    bar.element.style.setProperty("--level", String(level));
    bar.element.style.setProperty("--held", String(held));
  }

  function wire(): void {
    if (!tap) return;
    const graph = tap.context;
    if (tap.splitter) tap.source.disconnect(tap.splitter);
    const splitter = graph.createChannelSplitter(channels);
    tap.source.connect(splitter);
    tap.analysers = bars.map((_, channel) => {
      const analyser = graph.createAnalyser();
      analyser.fftSize = WINDOW;
      splitter.connect(analyser, channel);
      return analyser;
    });
    tap.splitter = splitter;
  }

  function setGain(): void {
    if (tap) tap.gain.gain.value = volume.muted ? 0 : volume.level;
  }

  function frame(now: number): void {
    frameRequest = 0;
    const seconds = lastFrame === undefined ? 0 : (now - lastFrame) / 1000;
    lastFrame = now;
    let moving = !media.paused;
    tap?.analysers.forEach((analyser, channel) => {
      const bar = bars[channel];
      analyser.getFloatTimeDomainData(samples);
      const reading = peakDecibels(samples);
      if (!media.paused) highest = Math.max(highest, reading);
      bar.shown = barLevel(bar.shown, reading, seconds);
      bar.held = heldPeak(bar.held, bar.shown, now, seconds);
      if (bar.held.db > Number.NEGATIVE_INFINITY) moving = true;
      paint(bar);
    });
    drawPeak();
    if (moving) frameRequest = requestAnimationFrame(frame);
    else lastFrame = undefined;
  }

  function run(): void {
    if (tap && frameRequest === 0) frameRequest = requestAnimationFrame(frame);
  }

  // The graph is made at the first play, once the page has been pressed,
  // and taps the element only when it runs: tapped while suspended, the
  // element would play silent.
  async function connect(): Promise<void> {
    if (context || !options.graph) return;
    const graph = options.graph();
    context = graph;
    if (graph.state !== "running") await graph.resume().catch(() => undefined);
    if (disposed || graph.state !== "running") return;
    const source = graph.createMediaElementSource(media);
    const gain = graph.createGain();
    source.connect(gain).connect(graph.destination);
    tap = { context: graph, source, gain, analysers: [] };
    media.volume = 1;
    media.muted = false;
    setGain();
    wire();
    run();
  }

  store.add(
    listen(media, "play", () => {
      void connect();
      run();
    }),
  );
  store.add(
    listen(peak, "click", () => {
      highest = Number.NEGATIVE_INFINITY;
      drawPeak();
    }),
  );
  store.add(() => cancelAnimationFrame(frameRequest));

  function setChannels(count: number): void {
    const next = Math.min(32, Math.max(1, Math.round(count)));
    if (next === channels) return;
    channels = next;
    drawBars();
    wire();
  }

  setChannels(2);
  drawPeak();

  return {
    element,
    setChannels,
    applyVolume(next) {
      volume = next;
      if (tap) setGain();
      else {
        media.volume = next.level;
        media.muted = next.muted;
      }
    },
    dispose() {
      disposed = true;
      store.dispose();
      tap?.source.disconnect();
      tap?.gain.disconnect();
      tap?.splitter?.disconnect();
      context?.close().catch(() => undefined);
    },
  };
}
