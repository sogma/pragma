// Plays an element's sound through a chain's Volume steps, and changes its
// waveform by them. An element is taken into the audio graph only once a step
// changes its sound, and the graph then carries that sound for its life.
import { type VolumeSettings, volumeAt } from "../../src/protocol/volume.ts";
import type { Waveform } from "../../src/protocol/waveform.ts";

export type SoundSteps = readonly VolumeSettings[];

// Two fades that overlap multiply to a curve. Followed in this many straight
// runs, it is closer than anyone hears.
const CURVE_RUNS = 32;
// A level that takes this long to change makes no click.
const GLIDE_SECONDS = 0.015;
// How far the sound may stand from where its level was worked out for: playback
// waits for a file, and loops.
const DRIFT_SECONDS = 0.1;

/** What `steps` multiply the sound by at `time`. */
export const levelThrough = (steps: SoundSteps, time: number, duration: number): number =>
  steps.reduce((level, step) => level * volumeAt(step, time, duration), 1);

/** The same from `from` to the end, as the points a line drawn through it turns
 * at. An endless sound has no fade out. */
export function levelLine(steps: SoundSteps, from: number, duration: number): { time: number; level: number }[] {
  const ends = steps.flatMap(({ fadeIn, fadeOut }) => [fadeIn, duration - fadeOut]);
  const turns = [...new Set([...ends, duration])]
    .filter((time) => Number.isFinite(time) && time > from && time <= duration)
    .sort((a, b) => a - b);
  const line: { time: number; level: number }[] = [];
  let start = from;
  for (const turn of turns) {
    const middle = (start + turn) / 2;
    const fades = steps.flatMap(({ fadeIn, fadeOut }) => [middle < fadeIn, middle > duration - fadeOut]);
    const runs = fades.filter(Boolean).length > 1 ? CURVE_RUNS : 1;
    for (let run = 1; run <= runs; run++) {
      const time = run === runs ? turn : start + ((turn - start) * run) / runs;
      line.push({ time, level: levelThrough(steps, time, duration) });
    }
    start = turn;
  }
  return line;
}

/** A waveform as `steps` leave the sound, cut at full scale. */
export function waveformThrough(waveform: Waveform, steps: SoundSteps): Waveform {
  if (steps.length === 0) return waveform;
  const seconds = waveform.samplesPerBlock / waveform.sampleRate;
  const values = waveform.channels * 2;
  const data = waveform.data.map((value, index) => {
    const time = (Math.floor(index / values) + 0.5) * seconds;
    const level = levelThrough(steps, time, waveform.length * seconds);
    return Math.max(-32767, Math.min(32767, Math.round(value * level)));
  });
  return { ...waveform, data };
}

// What tells that a sound goes on, stops, or goes on from elsewhere.
const MOVES = ["play", "playing", "pause", "waiting", "seeking", "seeked", "ratechange", "durationchange"];

interface Tap {
  gain: GainNode;
  steps: SoundSteps;
  /** Where the sound stood when its level was last set, by the graph's clock,
   * and how fast it went on from there: not at all while it is paused, sought
   * or waiting for its file. */
  set?: { at: number; now: number; rate: number };
}

// One graph for the window. An element can be taken into one only once.
let graph: AudioContext | undefined;
const taps = new WeakMap<HTMLMediaElement, Tap>();

/** Plays `media` through `steps` from now on. One not in the graph yet is taken
 * in only when `take` says so, during a press or while it plays: a graph made
 * before the page was pressed stays silent. */
export function playThrough(media: HTMLMediaElement, steps: SoundSteps, take: boolean): void {
  const tap = taps.get(media) ?? (take ? tapInto(media) : undefined);
  if (!tap) return;
  const before = tap.steps;
  tap.steps = steps;
  setLevel(media, tap, before);
}

function tapInto(media: HTMLMediaElement): Tap | undefined {
  if (typeof AudioContext === "undefined") return undefined;
  graph ??= new AudioContext();
  // The volume every player shares stays on the element, ahead of the graph.
  const gain = graph.createGain();
  graph.createMediaElementSource(media).connect(gain).connect(graph.destination);
  const tap: Tap = { gain, steps: [] };
  taps.set(media, tap);
  wake();
  media.addEventListener("play", wake);
  const again = () => setLevel(media, tap, tap.steps);
  for (const type of MOVES) media.addEventListener(type, again);
  media.addEventListener("timeupdate", () => {
    if (!media.paused && Math.abs(media.currentTime - standing(tap, media)) > DRIFT_SECONDS) again();
  });
  return tap;
}

function wake(): void {
  if (graph && graph.state !== "running") void graph.resume().catch(() => undefined);
}

/** Where the sound stands by the graph's clock, which its level follows. */
function standing({ gain, set }: Tap, media: HTMLMediaElement): number {
  return set ? set.at + (gain.context.currentTime - set.now) * set.rate : media.currentTime;
}

// Standing still, it is silent, so its level goes to the next one unheard.
function setLevel(media: HTMLMediaElement, tap: Tap, before: SoundSteps): void {
  const { gain, steps } = tap;
  const duration = Number.isFinite(media.duration) && media.duration > 0 ? media.duration : Number.POSITIVE_INFINITY;
  const heard = levelThrough(before, standing(tap, media), duration);
  const now = gain.context.currentTime;
  const at = media.currentTime;
  const goesOn = !media.paused && !media.seeking && media.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA;
  const rate = goesOn ? media.playbackRate : 0;
  tap.set = { at, now, rate };
  const from = at + GLIDE_SECONDS * rate;
  gain.gain.cancelScheduledValues(now);
  gain.gain.setValueAtTime(heard, now);
  gain.gain.linearRampToValueAtTime(levelThrough(steps, from, duration), now + GLIDE_SECONDS);
  if (rate <= 0) return;
  for (const { time, level } of levelLine(steps, from, duration)) {
    gain.gain.linearRampToValueAtTime(level, now + (time - at) / rate);
  }
}
