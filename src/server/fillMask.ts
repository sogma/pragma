// The mask a canvas fill's layer gets: what the model changed of the picture
// it was sent, so the layer shows an object and its shadow without the ground
// around them. A model redraws all of the area, and nowhere quite as it was,
// so a change is what differs by more than the same picture does where the
// model was to leave it alone.
import { alphaBounds } from "./fillArea.ts";
import type { Pixels } from "./pixels.ts";

/** What a fill sent and got back, and where its layer shows it. */
export interface FilledPicture {
  sent: Pixels;
  made: Pixels;
  /** How much of each pixel the area covers, from 0 to 1. */
  covered: Float32Array;
  /** The layer's own alpha, which reaches past the area and fades out. */
  alpha: Uint8Array;
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

// How far around the layer the model's own noise is measured, in pixels of
// the sent picture, as every distance here is.
const AROUND = 48;
// The radii a difference is averaged over: a near one that keeps an edge, and
// a far one that finds a shadow too faint to tell from grain.
const NEAR = 2;
const FAR = 14;
// Texture can shift by a few pixels without changing a patch's color.
const SHIFT = 3;
const TEXTURE = 12;
// Require a net shift six times the variation left after discounting
// noise. A strong shift stands on its own even on very busy ground.
const CONSISTENCY = 6;
const STRONG = 48;
const TRANSITION = 8;
// The least a difference has to be, in levels of 255, on a picture that came
// back as it was sent.
const LEAST = { near: 5, close: 7, far: 3 };
// The most: past it the ground itself is new.
const MOST = { near: 24, close: 32, far: 10 };
// How many times the noise a change is to be sure of.
const SURE = 2.5;
// How many times the noise a difference is to count at all when it isn't all
// one way, as a shadow is: a model leaves faint ripples round what it adds.
const ROUGH = 1.7;
// How much of the area, or of the rim this wide around it, has changed when
// all of it is new, as a sky is.
const WHOLE = 0.9;
const WHOLE_RIM = 0.5;
const RIM = 6;
// A change this small beside the largest is the model's, not the prompt's.
const SPECK = 0.03;
// A gap in an object this small beside it, or changed this much on average,
// is part of it.
const GAP = 0.02;
const SEEN = 0.2;
// How many pixels the noise is read from, and the fewest that say anything.
const SAMPLES = 400_000;
const FEW = 500;

/** How much of each pixel shows, 0 to 255. A whole-area or unchanged
 * answer needs no mask unless it also changed something outside. */
export function changedPixels(picture: FilledPicture): Uint8Array | undefined {
  const { width, height } = picture.sent;
  const box = boxAround(picture.alpha, width, height);
  if (!box) return undefined;
  const size = box.width * box.height;
  const inside = new Uint8Array(size);
  const share = new Float32Array(size);
  eachRow(box, width, (from, at) => {
    for (let x = 0; x < box.width; x++) {
      inside[at + x] = picture.alpha[from + x] > 0 ? 1 : 0;
      share[at + x] = picture.covered[from + x];
    }
  });
  const change = changeIn(picture, box, inside, share);
  const kept = keptParts(change, inside, share, box);
  const shown = kept && shownParts(change, kept, box);
  if (!shown || allChanged(shown, share, box)) {
    // Omitting the mask would also show any stray edits in the fade.
    const stray = change.wide.some((value, i) => value === 1 && inside[i] && !share[i] && !kept?.[i]);
    if (!stray) return undefined;
  }
  const mask = new Uint8Array(width * height);
  if (!shown) return mask;
  eachRow(box, width, (from, at) => {
    for (let x = 0; x < box.width; x++) mask[from + x] = Math.round(shown[at + x] * 255);
  });
  return mask;
}

// Whether the area as a whole is new. An object leaves most of its rim as it
// was, even one that all but fills the area; new light or weather doesn't.
function allChanged(shown: Float32Array, share: Float32Array, box: Box): boolean {
  const within = blurred(share, box, RIM);
  const all = { size: 0, changed: 0 };
  const rim = { size: 0, changed: 0 };
  for (let i = 0; i < share.length; i++) {
    if (share[i] === 0) continue;
    for (const part of within[i] < 0.999 ? [all, rim] : [all]) {
      part.size += share[i];
      part.changed += share[i] * shown[i];
    }
  }
  return all.changed >= all.size * WHOLE || (rim.size > 0 && rim.changed >= rim.size * WHOLE_RIM);
}

function boxAround(alpha: Uint8Array, width: number, height: number): Box | undefined {
  const bounds = alphaBounds(alpha, width, height);
  if (!bounds) return undefined;
  const left = Math.max(0, bounds.left - AROUND);
  const top = Math.max(0, bounds.top - AROUND);
  return {
    left,
    top,
    width: Math.min(width, bounds.right + AROUND) - left,
    height: Math.min(height, bounds.bottom + AROUND) - top,
  };
}

function eachRow({ left, top, width, height }: Box, across: number, row: (from: number, at: number) => void): void {
  for (let y = 0; y < height; y++) row((top + y) * across + left, y * width);
}

// Confidence from 0 to 1 across the neighborhood and at the pixel itself.
interface Change {
  wide: Float32Array;
  close: Float32Array;
}

function changeIn({ sent, made }: FilledPicture, box: Box, inside: Uint8Array, share: Float32Array): Change {
  const size = box.width * box.height;
  const energy = new Float32Array(size);
  const shift = [0, 1, 2].map(() => new Float32Array(size));
  eachRow(box, sent.width, (from, at) => {
    for (let x = 0; x < box.width; x++) {
      const pixel = (from + x) * 4;
      let most = 0;
      for (let c = 0; c < 3; c++) {
        const by = made.data[pixel + c] - sent.data[pixel + c];
        shift[c][at + x] = by;
        most = Math.max(most, Math.abs(by));
      }
      energy[at + x] = most * most;
    }
  });
  const wide = blurred(energy, box, NEAR).map(Math.sqrt);
  const noise = Math.min(MOST.near, noiseOf(wide, inside, share, LEAST.near));
  // A pixel beside a large change is no part of it unless it changed too.
  const close = blurred(energy, box, 1, 1).map((each, i) => Math.min(Math.sqrt(each), 2 * Math.sqrt(energy[i])));
  const closeNoise = Math.min(MOST.close, noiseOf(close, inside, share, LEAST.close));
  // The far average leaves out what is a change by itself, which would tint
  // the ground beside it.
  const plain = wide.map((each) => (each > SURE * noise ? 0 : 1));
  const weight = blurred(plain, box, FAR);
  const far = new Float32Array(size);
  const drift = new Float32Array(size);
  for (const channel of shift) {
    const local = blurred(channel, box, TEXTURE, 1);
    for (let i = 0; i < size; i++) drift[i] = Math.max(drift[i], Math.abs(local[i]));
    const mean = blurred(
      channel.map((each, i) => each * plain[i]),
      box,
      FAR,
    );
    for (let i = 0; i < size; i++) if (weight[i] > 0.05) far[i] = Math.max(far[i], Math.abs(mean[i] / weight[i]));
  }
  const farNoise = Math.min(MOST.far, noiseOf(far, inside, share, LEAST.far));
  const magnitude = blurred(energy.map(Math.sqrt), box, TEXTURE, 1);
  for (let i = 0; i < size; i++) {
    const faint = sureness(far[i] / farNoise, 1);
    wide[i] = Math.max(sureness(wide[i] / noise, ROUGH), faint);
    close[i] = Math.max(sureness(close[i] / closeNoise, ROUGH), faint);
    // A shifted texture gets lighter and darker in equal measure. A shadow
    // changes color mostly one way, even where the texture shows through.
    const mixed = magnitude[i] - drift[i];
    const threshold = Math.min(STRONG, CONSISTENCY * (mixed - noise));
    if (drift[i] >= threshold || !inside[i] || !wide[i]) continue;
    // A color must stand out from both the model noise and the local
    // texture, or individual strands show through as sharp streaks.
    const tolerance = Math.max(SURE * closeNoise, threshold);
    if (energy[i] > tolerance ** 2) {
      const x = box.left + (i % box.width);
      const y = box.top + Math.floor(i / box.width);
      if (!nearby(sent, made, x, y, tolerance) || !nearby(made, sent, x, y, tolerance)) continue;
    }
    const strength = Math.max(0, 1 + (drift[i] - threshold) / TRANSITION);
    wide[i] *= strength;
    close[i] *= strength;
  }
  return { wide, close };
}

// Check both ways. A narrow line through texture may add a new color,
// and erasing the line can take one away without shifting the average.
function nearby(from: Pixels, to: Pixels, x: number, y: number, tolerance: number): boolean {
  const { width, height, data } = to;
  const at = (y * width + x) * 4;
  const left = Math.max(0, x - SHIFT);
  const right = Math.min(width - 1, x + SHIFT);
  for (let row = Math.max(0, y - SHIFT); row <= Math.min(height - 1, y + SHIFT); row++) {
    for (let column = left; column <= right; column++) {
      const pixel = (row * width + column) * 4;
      if (
        Math.abs(data[pixel] - from.data[at]) <= tolerance &&
        Math.abs(data[pixel + 1] - from.data[at + 1]) <= tolerance &&
        Math.abs(data[pixel + 2] - from.data[at + 2]) <= tolerance
      ) {
        return true;
      }
    }
  }
  return false;
}

// From 0 at `least` times the noise to 1 for a sure change.
const sureness = (times: number, least: number) => Math.min(1, Math.max(0, (times - least) / (SURE - least)));

// What the model's noise comes to: nearly the most of it past the layer,
// which it was to leave alone. The ground inside the area comes back rougher,
// and most of the area's rim is ground, so its middle value counts too.
function noiseOf(difference: Float32Array, inside: Uint8Array, share: Float32Array, least: number): number {
  const past: number[] = [];
  const rim: number[] = [];
  const step = Math.ceil(difference.length / SAMPLES);
  for (let i = 0; i < difference.length; i += step) {
    if (!inside[i]) past.push(difference[i]);
    else if (share[i] === 0) rim.push(difference[i]);
  }
  const at = (values: number[], part: number) =>
    values.length < FEW ? 0 : Float32Array.from(values).sort()[Math.floor(values.length * part)];
  return Math.max(least, at(past, 0.995), 2 * at(rim, 0.5));
}

// The mean of the pixels around each: two passes reach twice `radius`, and
// weigh the near ones more.
function blurred(values: Float32Array, { width, height }: Box, radius: number, passes = 2): Float32Array {
  let from = values;
  for (let pass = 0; pass < passes; pass++) {
    const across = new Float32Array(values.length);
    for (let y = 0; y < height; y++) boxRow(from, across, y * width, 1, width, radius);
    const down = new Float32Array(values.length);
    for (let x = 0; x < width; x++) boxRow(across, down, x, width, height, radius);
    from = down;
  }
  return from;
}

function boxRow(from: Float32Array, to: Float32Array, start: number, step: number, count: number, radius: number) {
  let sum = 0;
  let held = 0;
  for (let i = 0; i < Math.min(count, radius); i++, held++) sum += from[start + i * step];
  for (let i = 0; i < count; i++) {
    if (i + radius < count) {
      sum += from[start + (i + radius) * step];
      held++;
    }
    if (i - radius - 1 >= 0) {
      sum -= from[start + (i - radius - 1) * step];
      held--;
    }
    to[start + i * step] = sum / held;
  }
}

// Let a change continue past the selection, but only the part within it
// can establish that the change belongs or set the size of a speck.
function keptParts({ wide, close }: Change, inside: Uint8Array, share: Float32Array, box: Box): Uint8Array | undefined {
  const { labels, parts } = partsOf(
    (i) => inside[i] === 1 && wide[i] > 0,
    box,
    (i) => (share[i] > 0 && close[i] > 0 ? wide[i] : 0),
  );
  const sure = parts.map(({ most, sum }) => (most === 1 ? sum : 0));
  const largest = sure.reduce((max, sum) => Math.max(max, sum), 0);
  if (largest === 0) return undefined;
  const kept = new Uint8Array(labels.length);
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] > 0 && sure[labels[i] - 1] >= largest * SPECK) kept[i] = 1;
  }
  return kept;
}

interface Part {
  size: number;
  /** Its values' sum, and the largest. */
  sum: number;
  most: number;
  /** Whether it reaches the edge of the box. */
  open: boolean;
}

/** The joined parts of the pixels `held` says are in, each pixel numbered by
 * its part from 1. */
function partsOf(held: (i: number) => boolean, { width, height }: Box, value: (i: number) => number) {
  const labels = new Int32Array(width * height);
  const parts: Part[] = [];
  const stack: number[] = [];
  for (let start = 0; start < labels.length; start++) {
    if (labels[start] !== 0 || !held(start)) continue;
    const part: Part = { size: 0, sum: 0, most: 0, open: false };
    parts.push(part);
    labels[start] = parts.length;
    stack.push(start);
    for (let i = stack.pop(); i !== undefined; i = stack.pop()) {
      const each = value(i);
      part.size++;
      part.sum += each;
      part.most = Math.max(part.most, each);
      const x = i % width;
      const row = i - x;
      if (x === 0 || x === width - 1 || row === 0 || row === labels.length - width) part.open = true;
      for (const next of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
        if (next < 0 || next >= labels.length || labels[next] !== 0 || !held(next)) continue;
        labels[next] = parts.length;
        stack.push(next);
      }
    }
  }
  return { labels, parts };
}

// How much of each pixel shows: all of what is a change for sure, less of a
// fainter one. The averages reach past an object's edge, so there the pixel's
// own difference says. An object can have the ground's own colors in places,
// so the gaps inside it show too, but not ground seen through it.
function shownParts({ wide, close }: Change, kept: Uint8Array, box: Box): Float32Array {
  const deep = blurred(Float32Array.from(kept), box, NEAR);
  const shown = new Float32Array(kept.length);
  let sure = 0;
  for (let i = 0; i < shown.length; i++) {
    if (kept[i]) shown[i] = deep[i] > 0.999 ? wide[i] : close[i];
    if (shown[i] === 1) sure++;
  }
  const { labels, parts } = partsOf(
    (i) => shown[i] < 1,
    box,
    (i) => close[i],
  );
  const filled = parts.map(({ open, size, sum }) => !open && (size < sure * GAP || sum > size * SEEN));
  for (let i = 0; i < shown.length; i++) if (labels[i] > 0 && filled[labels[i] - 1]) shown[i] = 1;
  // Soften uncertain pixels only. Averaging across a hard edge would
  // dim a thin stroke and pull its old background into the layer.
  const soft = blurred(shown, box, 1, 1);
  for (let i = 0; i < shown.length; i++) if (shown[i] > 0 && shown[i] < 1) shown[i] = soft[i];
  return shown;
}
