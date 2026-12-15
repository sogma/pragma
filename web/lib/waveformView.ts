// An audio file's waveform as every surface draws it (web/styles/waveform.css):
// a filled envelope at true level, so a quiet recording looks quiet, every
// channel merged unless each is asked for in its own lane.
//
// It is an SVG path whose fill is the stylesheet's, so a theme switch
// recolors it with no redraw. The tab's view draws it twice and shows the
// played copy up to the playhead, so playing moves one clip edge rather than
// redrawing.
import { peakRange, type Waveform } from "../../src/protocol/waveform.ts";
import { DisposableStore, listen } from "./disposable.ts";
import { formatDuration } from "./dom.ts";
import { soundClock } from "./videoPlayer.ts";

const SVG = "http://www.w3.org/2000/svg";

/** How far from a lane's middle to its edge full scale (0 dBFS) reaches. A
 * limited master peaks at full scale throughout, and drawn edge to edge it
 * would hide the played ground under it; the dB ruler shares this scale. */
export const FULL_SCALE = 0.94;

/** An empty waveform, to size with CSS and fill with drawWaveform. */
export function createWaveformSvg(className = ""): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.append(document.createElementNS(SVG, "path"));
  return svg;
}

/** The path of `waveform` across `width` by `height` units, one unit a
 * column: merged, or each channel in its own lane. */
export function waveformPath(waveform: Waveform, width: number, height: number, lanes = false, thinnest = 1): string {
  const channels = lanes ? waveform.channels : 1;
  const laneHeight = height / channels;
  const perColumn = waveform.length / width;
  const round = (value: number) => Math.round(value * 10) / 10;
  let path = "";
  for (let lane = 0; lane < channels; lane++) {
    const middle = laneHeight * (lane + 0.5);
    const half = (laneHeight / 2) * FULL_SCALE;
    for (let x = 0; x < width; x++) {
      const [low, high] = peakRange(waveform, x * perColumn, (x + 1) * perColumn, lanes ? lane : undefined);
      // A column of silence still shows, as the line a waveform rests on.
      const tall = Math.max(thinnest, (high - low) * half);
      path += `M${x} ${round(middle - high * half)}h1v${round(tall)}h-1z`;
    }
  }
  return path;
}

/** Draws `waveform` across `svg`, a column per screen pixel of its box. */
export function drawWaveform(svg: SVGSVGElement, waveform: Waveform, lanes = false): void {
  const ratio = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.round(svg.clientWidth * ratio));
  const height = Math.max(1, Math.round(svg.clientHeight * ratio));
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.firstElementChild?.setAttribute("d", waveformPath(waveform, width, height, lanes, ratio));
}

const DECIBEL_STEPS = [0, -3, -6, -12, -18, -24, -36];
const MARK_GAP = 14;

/** The dB marks a lane `half` pixels from middle to full scale has room for,
 * loudest first. Each sits at 10^(dB/20) of the way to the edge, on the
 * waveform's linear scale; one closer than MARK_GAP to the one before it or
 * to the middle is left out. */
export function decibelMarks(half: number): number[] {
  const kept: number[] = [];
  let last = Number.POSITIVE_INFINITY;
  for (const db of DECIBEL_STEPS) {
    const from = 10 ** (db / 20) * half;
    if (last - from >= MARK_GAP && from >= MARK_GAP) {
      kept.push(db);
      last = from;
    }
  }
  return kept;
}

/** `0`, `−6`: a typographic minus, as a ruler prints one. */
export const decibelText = (db: number) => (db === 0 ? "0" : `−${-db}`);

// Each label step with the parts its gap splits into.
const TIME_STEPS: readonly (readonly [number, number])[] = [
  [0.1, 5],
  [0.25, 5],
  [0.5, 5],
  [1, 5],
  [2, 4],
  [5, 5],
  [10, 5],
  [15, 3],
  [30, 6],
  [60, 6],
  [120, 4],
  [300, 5],
  [600, 5],
  [900, 3],
  [1800, 6],
  [3600, 6],
  [7200, 4],
];
const LABEL_GAP = 80;
const TICK_GAP = 6;

export interface TimeMark {
  seconds: number;
  /** Set on a labelled mark. */
  label?: string;
}

/** A time ruler's marks for `duration` seconds across `width` pixels: labels
 * at the first step leaving LABEL_GAP between them, and ticks between those
 * where they stand TICK_GAP apart. */
export function timeMarks(duration: number, width: number): TimeMark[] {
  if (!(duration > 0) || !(width > 0)) return [];
  const pixels = (seconds: number) => (seconds / duration) * width;
  const [step, parts] =
    TIME_STEPS.find(([seconds]) => pixels(seconds) >= LABEL_GAP) ?? TIME_STEPS[TIME_STEPS.length - 1];
  const each = pixels(step / parts) >= TICK_GAP ? parts : 1;
  const marks: TimeMark[] = [];
  for (let index = 0; (index * step) / each <= duration + 1e-9; index++) {
    const seconds = (index * step) / each;
    if (index % each !== 0) marks.push({ seconds });
    else marks.push({ seconds, label: step < 1 ? soundClock(seconds) : formatDuration(Math.round(seconds)) });
  }
  return marks;
}

/** A shared on/off choice, as a setting is. */
export interface LanesChoice {
  get(): boolean;
  subscribe(listener: (on: boolean) => void): () => void;
}

export interface WaveformViewOptions {
  media: HTMLMediaElement;
  /** Moves playback, as the player's seek bar does. */
  seek(seconds: number): void;
  lanes: LanesChoice;
  /** A time ruler above and a dB ruler beside, which the stylesheet shows
   * where the waveform lies on a light track. */
  rulers?: boolean;
  /** A level meter, at the track's right edge across both rows. */
  meter?: HTMLElement;
}

export interface WaveformView {
  readonly element: HTMLElement;
  /** The waveform to draw, `"none"` where none can be made, which shows the
   * waveform icon, or undefined while it is being made. */
  show(waveform: Waveform | "none" | undefined): void;
  dispose(): void;
}

const div = (className: string) => {
  const element = document.createElement("div");
  element.className = className;
  return element;
};

export function createWaveformView(options: WaveformViewOptions): WaveformView {
  const { media, lanes } = options;
  const store = new DisposableStore();
  const element = div("audio-track");
  const wave = div("audio-wave");
  const rest = createWaveformSvg("audio-wave-svg");
  const bright = createWaveformSvg("audio-wave-svg");
  const played = div("audio-wave-played");
  played.append(bright);
  const head = div("audio-wave-head");
  const hoverLine = div("audio-wave-hover");
  const hoverTime = div("audio-wave-time");
  // The played ground and each lane's middle line lie under the waveform,
  // the lanes' names over it.
  const ground = div("audio-wave-ground");
  const laneBox = div("audio-wave-lanes");
  const nameBox = div("audio-wave-names");
  const icon = div("audio-wave-icon");
  wave.append(ground, laneBox, rest, played, nameBox, head, hoverLine, hoverTime, icon);
  const timeRuler = div("audio-ruler-time");
  const levelRuler = div("audio-ruler-level");
  if (options.rulers) {
    const corner = div("audio-ruler-corner");
    corner.textContent = "dB";
    element.classList.add("has-rulers");
    element.append(corner, timeRuler, levelRuler);
  }
  element.append(wave);
  if (options.meter) {
    element.classList.add("has-meter");
    element.append(options.meter);
  }
  let waveform: Waveform | undefined;
  let frameRequest = 0;
  let scrubbing = false;

  const length = () => {
    if (Number.isFinite(media.duration) && media.duration > 0) return media.duration;
    return waveform ? (waveform.length * waveform.samplesPerBlock) / waveform.sampleRate : 0;
  };
  const laneCount = () => (lanes.get() && waveform && waveform.channels > 1 ? waveform.channels : 1);
  const laneName = (channel: number, count: number) =>
    count === 1 ? "" : count === 2 ? ["L", "R"][channel] : String(channel + 1);

  function drawLanes(): void {
    const count = laneCount();
    laneBox.classList.toggle("is-merged", count === 1);
    laneBox.replaceChildren();
    nameBox.replaceChildren();
    for (let channel = 0; channel < count; channel++) {
      laneBox.append(div("audio-wave-lane"));
      const name = div("audio-wave-name");
      name.textContent = laneName(channel, count);
      nameBox.append(name);
    }
  }

  function drawTimeRuler(): void {
    const duration = length();
    if (!options.rulers || !duration) return;
    timeRuler.replaceChildren(div("audio-ruler-head"));
    for (const mark of timeMarks(duration, wave.clientWidth)) {
      const tick = div(mark.label === undefined ? "audio-ruler-tick" : "audio-ruler-tick is-labelled");
      tick.style.setProperty("--at", String(mark.seconds / duration));
      if (mark.label !== undefined) tick.textContent = mark.label;
      timeRuler.append(tick);
    }
  }

  // Each lane's marks at its own scale, a label kept inside its lane, and
  // the lane's name at its middle.
  function drawLevelRuler(): void {
    if (!options.rulers) return;
    levelRuler.replaceChildren();
    const count = laneCount();
    const height = wave.clientHeight / count;
    if (height <= 0) return;
    const mark = (top: number, lane: number, text: string) => {
      const tick = div("audio-ruler-mark");
      tick.style.top = `${top}px`;
      const label = div("audio-ruler-label");
      label.textContent = text;
      label.style.top = `${Math.min(height * (lane + 1) - 7, Math.max(height * lane + 7, top))}px`;
      levelRuler.append(tick, label);
    };
    for (let lane = 0; lane < count; lane++) {
      const middle = height * (lane + 0.5);
      const reach = (height / 2) * FULL_SCALE;
      for (const db of decibelMarks(reach)) {
        const from = 10 ** (db / 20) * reach;
        mark(middle - from, lane, decibelText(db));
        mark(middle + from, lane, decibelText(db));
      }
      mark(middle, lane, "−∞");
      const name = laneName(lane, count);
      if (!name) continue;
      const tag = div("audio-ruler-lane");
      tag.textContent = name;
      tag.style.top = `${middle}px`;
      levelRuler.append(tag);
    }
  }

  function draw(): void {
    wave.classList.toggle("is-empty", waveform === undefined);
    drawLanes();
    if (!waveform || wave.clientWidth === 0) return;
    // The played copy spans the whole wave inside its clip, so the two line up.
    bright.style.width = `${wave.clientWidth}px`;
    drawWaveform(rest, waveform, laneCount() > 1);
    drawWaveform(bright, waveform, laneCount() > 1);
    drawTimeRuler();
    drawLevelRuler();
  }

  function drawTime(): void {
    const duration = length();
    const share = duration ? Math.min(1, media.currentTime / duration) : 0;
    element.style.setProperty("--played", String(share));
  }

  function tick(): void {
    drawTime();
    frameRequest = media.paused ? 0 : requestAnimationFrame(tick);
  }

  const shareAt = (event: PointerEvent) => {
    const bounds = wave.getBoundingClientRect();
    return bounds.width > 0 ? Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)) : 0;
  };

  function hover(event: PointerEvent): void {
    const share = shareAt(event);
    element.style.setProperty("--hover", String(share));
    hoverTime.textContent = soundClock(share * length());
    wave.classList.add("is-hovered");
  }

  const on = (target: EventTarget, type: string, handler: (event: Event) => void) =>
    store.add(listen(target, type, handler));
  on(wave, "pointerdown", (event) => {
    const press = event as PointerEvent;
    if (press.button !== 0 || !waveform) return;
    press.preventDefault();
    wave.setPointerCapture?.(press.pointerId);
    scrubbing = true;
    options.seek(shareAt(press) * length());
  });
  on(wave, "pointermove", (event) => {
    if (!waveform) return;
    hover(event as PointerEvent);
    if (scrubbing) options.seek(shareAt(event as PointerEvent) * length());
  });
  on(wave, "pointerleave", () => wave.classList.remove("is-hovered"));
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    on(wave, type, () => {
      scrubbing = false;
    });
  }
  on(media, "play", () => {
    if (frameRequest === 0) frameRequest = requestAnimationFrame(tick);
  });
  for (const type of ["pause", "seeked", "timeupdate", "durationchange", "loadedmetadata"]) on(media, type, drawTime);
  on(media, "durationchange", drawTimeRuler);
  const resize = new ResizeObserver(draw);
  resize.observe(wave);
  store.add(() => resize.disconnect());
  store.add(lanes.subscribe(draw));
  store.add(() => cancelAnimationFrame(frameRequest));

  wave.classList.add("is-empty");
  return {
    element,
    show(next) {
      waveform = next === "none" ? undefined : next;
      wave.classList.toggle("is-none", next === "none");
      draw();
      drawTime();
    },
    dispose: () => store.dispose(),
  };
}
