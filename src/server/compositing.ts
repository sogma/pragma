// A canvas's compositing math (docs/protocol.md's "Canvas layers"): W3C
// Compositing and Blending Level 1 and Filter Effects Level 1's filter
// functions on 8-bit sRGB pixels, as a browser draws the canvas file. It
// imports no image library, so an image processor only decodes the layers
// and encodes the result around it.
//
// Each step is rounded back to 8 bits, as a browser's compositor stores what
// it has drawn so far, so the two agree to a step or two of a channel.
import { type BlendMode, glowParts, mixesBlur, rgbOf } from "../protocol/canvasFile.ts";
import type { Lut } from "../protocol/lutFile.ts";
import type { ColorChange, Effects, Glow } from "../protocol/pictureStack.ts";
import { type Vignette, vignetteDistance, vignetteShare } from "../protocol/vignette.ts";

export type { ColorChange, Effects, Glow } from "../protocol/pictureStack.ts";

/** Pixels as RGBA, 8 bits a channel, not premultiplied, row by row. */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8Array;
}

/** Pixels drawn with their top left corner at `x`, `y`, changed by each of
 * `changes` in turn before their effects. */
export interface PixelLayer {
  kind?: "image";
  pixels: Pixels;
  x: number;
  y: number;
  opacity: number;
  blend?: BlendMode;
  changes?: readonly ColorChange[];
  /** The layer's whole box, which frames a vignette: the pixels may be cut
   * to the part a canvas shows. Absent, the pixels are all of it. */
  frame?: Rect;
  mask?: Coverage;
  effects?: Effects;
}

/** How much of a layer its mask shows over the box at `x`, `y`: 255 all of
 * it, 0 none. Past the box it shows none. */
export interface Coverage {
  x: number;
  y: number;
  width: number;
  height: number;
  values: Uint8Array;
}

/** Layers drawn as one picture first when `isolated`, which a group with
 * changes, a mask or effects always is; otherwise each over what lies beneath the
 * group. */
export interface PixelGroup {
  kind: "group";
  isolated: boolean;
  opacity: number;
  blend?: BlendMode;
  changes?: readonly ColorChange[];
  mask?: Coverage;
  effects?: Effects;
  layers: readonly PixelNode[];
}

/** What lies beneath it, up to its nearest isolated group, changed, then
 * drawn over it as a layer of those pixels would be. */
export interface PixelAdjustment {
  kind: "adjustment";
  change: ColorChange;
  opacity: number;
  blend?: BlendMode;
  mask?: Coverage;
}

export type PixelNode = PixelLayer | PixelGroup | PixelAdjustment;

interface Surface extends Pixels {
  /** Where its top left corner sits in the canvas. */
  left: number;
  top: number;
}

/** A box in canvas pixels, its right and bottom edges excluded. */
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The layers, top first, drawn over transparency at `width` × `height`. */
export async function composite(width: number, height: number, layers: readonly PixelNode[]): Promise<Uint8Array> {
  const surface = { width, height, left: 0, top: 0, data: new Uint8Array(width * height * 4) };
  await paint(surface, layers, surfaceRect(surface));
  return surface.data;
}

// The math runs on the server's one thread, so a large canvas hands it back
// between slices of about this many pixels, and every other request still
// answers while it draws.
const SLICE = 1 << 20;
const handBack = () => new Promise<void>((resolve) => setImmediate(resolve));

async function paint(surface: Surface, layers: readonly PixelNode[], canvas: Rect): Promise<void> {
  for (const node of layers.toReversed()) {
    if (node.opacity <= 0) continue;
    if (node.kind === "adjustment") {
      await adjust(surface, node, canvas);
      continue;
    }
    if (node.kind !== "group") {
      const changed = node.changes ? await withChanges(node, node.changes, node.frame ?? rectOf(node)) : node;
      const drawn = await withMaskAndEffects(changed, node, surfaceRect(surface));
      if (drawn) await blendOnto(surface, drawn.pixels, drawn.x, drawn.y, node.opacity, node.blend ?? "normal");
      continue;
    }
    if (!node.isolated && !node.effects && !node.changes && !node.mask) {
      await paint(surface, node.layers, canvas);
      continue;
    }
    // Only as large as what the group draws, within what its effects read
    // of it for the surface.
    const within = node.effects ? grow(surfaceRect(surface), effectNeeds(node.effects)) : surfaceRect(surface);
    const reach = clip(boundsOf(node.layers), within);
    if (!reach) continue;
    const width = reach.right - reach.left;
    const height = reach.bottom - reach.top;
    const own = { width, height, left: reach.left, top: reach.top, data: new Uint8Array(width * height * 4) };
    await paint(own, node.layers, canvas);
    const painted = { pixels: own, x: own.left, y: own.top };
    const placed = node.changes ? await withChanges(painted, node.changes, canvas) : painted;
    const drawn = await withMaskAndEffects(placed, node, surfaceRect(surface));
    if (drawn) await blendOnto(surface, drawn.pixels, drawn.x, drawn.y, node.opacity, node.blend ?? "normal");
  }
}

function surfaceRect(surface: Surface): Rect {
  return {
    left: surface.left,
    top: surface.top,
    right: surface.left + surface.width,
    bottom: surface.top + surface.height,
  };
}

function boundsOf(layers: readonly PixelNode[]): Rect | undefined {
  let bounds: Rect | undefined;
  for (const node of layers) {
    if (node.kind === "adjustment") continue;
    const own = node.kind === "group" ? boundsOf(node.layers) : rectOf(node);
    const rect = own && node.effects ? grow(own, effectReach(node.effects)) : own;
    if (rect) bounds = union(bounds, rect);
  }
  return bounds;
}

function rectOf(placed: Placed): Rect {
  return {
    left: placed.x,
    top: placed.y,
    right: placed.x + placed.pixels.width,
    bottom: placed.y + placed.pixels.height,
  };
}

function union(a: Rect | undefined, b: Rect): Rect {
  if (!a) return b;
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  };
}

/** How far past a box each way. */
export interface Margins {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function grow(rect: Rect, by: Margins): Rect {
  return {
    left: rect.left - by.left,
    top: rect.top - by.top,
    right: rect.right + by.right,
    bottom: rect.bottom + by.bottom,
  };
}

export function clip(rect: Rect | undefined, within: Rect): Rect | undefined {
  if (!rect) return undefined;
  const left = Math.max(rect.left, within.left);
  const top = Math.max(rect.top, within.top);
  const right = Math.min(rect.right, within.right);
  const bottom = Math.min(rect.bottom, within.bottom);
  return right > left && bottom > top ? { left, top, right, bottom } : undefined;
}

type Separable = (backdrop: number, source: number) => number;

const SEPARABLE: Partial<Record<BlendMode, Separable>> = {
  normal: (_b, s) => s,
  multiply: (b, s) => b * s,
  screen: (b, s) => b + s - b * s,
  overlay: (b, s) => hardLight(s, b),
  darken: (b, s) => Math.min(b, s),
  lighten: (b, s) => Math.max(b, s),
  "color-dodge": (b, s) => (b === 0 ? 0 : s === 1 ? 1 : Math.min(1, b / (1 - s))),
  "color-burn": (b, s) => (b === 1 ? 1 : s === 0 ? 0 : 1 - Math.min(1, (1 - b) / s)),
  "hard-light": hardLight,
  "soft-light": (b, s) => {
    if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
    const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
    return b + (2 * s - 1) * (d - b);
  },
  difference: (b, s) => Math.abs(b - s),
  exclusion: (b, s) => b + s - 2 * b * s,
};

function hardLight(b: number, s: number): number {
  return s <= 0.5 ? b * 2 * s : b + (2 * s - 1) - b * (2 * s - 1);
}

// Each separable mode's value for every pair of 8-bit channels, the
// backdrop's in the high byte; and, for an opaque source over an opaque
// backdrop, that value as the byte it is stored as.
interface Table {
  mixed: Float64Array;
  opaque: Uint8Array;
}
const tables = new Map<BlendMode, Table>();
const UNIT = Float64Array.from({ length: 256 }, (_, i) => i / 255);

function tableOf(blend: BlendMode): Table | undefined {
  const mix = SEPARABLE[blend];
  if (!mix) return undefined;
  let table = tables.get(blend);
  if (!table) {
    const mixed = new Float64Array(65536);
    const opaque = new Uint8Array(65536);
    for (let b = 0; b < 256; b++) {
      for (let s = 0; s < 256; s++) {
        const value = mix(UNIT[b], UNIT[s]);
        mixed[(b << 8) | s] = value;
        opaque[(b << 8) | s] = Math.round(Math.min(1, Math.max(0, value)) * 255);
      }
    }
    table = { mixed, opaque };
    tables.set(blend, table);
  }
  return table;
}

// The non-separable modes, written into `out` from plain numbers: they run
// once a pixel, so an array made per call would cost more than the math.
function nonSeparable(
  blend: BlendMode,
  br: number,
  bg: number,
  bb: number,
  sr: number,
  sg: number,
  sb: number,
  out: Float64Array,
): void {
  if (blend === "hue") {
    setSat(sr, sg, sb, sat(br, bg, bb), out);
    setLum(out[0], out[1], out[2], lum(br, bg, bb), out);
  } else if (blend === "saturation") {
    setSat(br, bg, bb, sat(sr, sg, sb), out);
    setLum(out[0], out[1], out[2], lum(br, bg, bb), out);
  } else if (blend === "color") {
    setLum(sr, sg, sb, lum(br, bg, bb), out);
  } else {
    setLum(br, bg, bb, lum(sr, sg, sb), out);
  }
}

function lum(r: number, g: number, b: number): number {
  return 0.3 * r + 0.59 * g + 0.11 * b;
}

function sat(r: number, g: number, b: number): number {
  return Math.max(r, g, b) - Math.min(r, g, b);
}

// The smallest channel goes to 0 and the largest to `s`, the middle one
// keeping its place between them.
function setSat(r: number, g: number, b: number, s: number, out: Float64Array): void {
  const min = Math.min(r, g, b);
  const span = Math.max(r, g, b) - min;
  out[0] = span > 0 ? ((r - min) * s) / span : 0;
  out[1] = span > 0 ? ((g - min) * s) / span : 0;
  out[2] = span > 0 ? ((b - min) * s) / span : 0;
}

// The color moved to luminosity `l`, then clipped into range keeping it.
function setLum(r: number, g: number, b: number, l: number, out: Float64Array): void {
  const d = l - lum(r, g, b);
  let cr = r + d;
  let cg = g + d;
  let cb = b + d;
  const at = lum(cr, cg, cb);
  const n = Math.min(cr, cg, cb);
  const x = Math.max(cr, cg, cb);
  if (n < 0) {
    cr = at + ((cr - at) * at) / (at - n);
    cg = at + ((cg - at) * at) / (at - n);
    cb = at + ((cb - at) * at) / (at - n);
  }
  if (x > 1) {
    cr = at + ((cr - at) * (1 - at)) / (x - at);
    cg = at + ((cg - at) * (1 - at)) / (x - at);
    cb = at + ((cb - at) * (1 - at)) / (x - at);
  }
  out[0] = cr;
  out[1] = cg;
  out[2] = cb;
}

// `pixels`, its top left corner at canvas `x`, `y`, over the surface: each
// pixel blended with what is beneath it, as much as the backdrop shows,
// then laid source-over it at `opacity`. `plus-lighter` adds instead.
async function blendOnto(
  surface: Surface,
  pixels: Pixels,
  x: number,
  y: number,
  opacity: number,
  blend: BlendMode,
): Promise<void> {
  const reach = clip({ left: x, top: y, right: x + pixels.width, bottom: y + pixels.height }, surfaceRect(surface));
  if (!reach) return;
  const table = tableOf(blend);
  const mixedOf = table?.mixed;
  const opaqueOf = table?.opaque;
  const add = blend === "plus-lighter";
  const normal = blend === "normal";
  const dst = surface.data;
  const src = pixels.data;
  const whole = new Float64Array(3);
  const rows = Math.max(1, Math.floor(SLICE / (reach.right - reach.left)));
  for (let row = reach.top; row < reach.bottom; row++) {
    if (row > reach.top && (row - reach.top) % rows === 0) await handBack();
    let from = ((row - y) * pixels.width + (reach.left - x)) * 4;
    let to = ((row - surface.top) * surface.width + (reach.left - surface.left)) * 4;
    for (let column = reach.left; column < reach.right; column++, from += 4, to += 4) {
      const as = UNIT[src[from + 3]] * opacity;
      if (as === 0) continue;
      const ab = UNIT[dst[to + 3]];
      if (add) {
        const ao = Math.min(1, as + ab);
        for (let c = 0; c < 3; c++) {
          dst[to + c] = Math.round((Math.min(1, as * UNIT[src[from + c]] + ab * UNIT[dst[to + c]]) / ao) * 255);
        }
        dst[to + 3] = Math.round(ao * 255);
        continue;
      }
      if (as === 1 && normal) {
        dst[to] = src[from];
        dst[to + 1] = src[from + 1];
        dst[to + 2] = src[from + 2];
        dst[to + 3] = 255;
        continue;
      }
      if (as === 1 && ab === 1 && opaqueOf) {
        dst[to] = opaqueOf[(dst[to] << 8) | src[from]];
        dst[to + 1] = opaqueOf[(dst[to + 1] << 8) | src[from + 1]];
        dst[to + 2] = opaqueOf[(dst[to + 2] << 8) | src[from + 2]];
        continue;
      }
      if (!mixedOf) {
        const b = dst;
        const s = src;
        nonSeparable(
          blend,
          UNIT[b[to]],
          UNIT[b[to + 1]],
          UNIT[b[to + 2]],
          UNIT[s[from]],
          UNIT[s[from + 1]],
          UNIT[s[from + 2]],
          whole,
        );
      }
      const ao = as + ab * (1 - as);
      for (let c = 0; c < 3; c++) {
        const backdrop = UNIT[dst[to + c]];
        const source = UNIT[src[from + c]];
        const mixed = mixedOf ? mixedOf[(dst[to + c] << 8) | src[from + c]] : whole[c];
        const shown = (1 - ab) * source + ab * mixed;
        const premultiplied = as * shown + ab * backdrop * (1 - as);
        dst[to + c] = Math.round(Math.min(1, Math.max(0, premultiplied / ao)) * 255);
      }
      dst[to + 3] = Math.round(ao * 255);
    }
  }
}

// The surface's pixels changed, their coverage kept, drawn over it in the
// adjustment's mode at its opacity: what lies beneath a part the surface
// leaves clear stays clear.
async function adjust(surface: Surface, node: PixelAdjustment, canvas: Rect): Promise<void> {
  const recolor = recolorFor(node.change, surfaceRect(surface), canvas);
  const from = surface.data;
  const data = new Uint8Array(from.length);
  for (let at = 0; at < from.length; at += 4) {
    if (at > 0 && at % (SLICE * 4) === 0) await handBack();
    const alpha = from[at + 3];
    if (alpha === 0) continue;
    recolor(from, data, at);
    data[at + 3] = alpha;
  }
  const changed = { pixels: { width: surface.width, height: surface.height, data }, x: surface.left, y: surface.top };
  const { pixels, x, y } = node.mask ? withMask(changed, node.mask) : changed;
  await blendOnto(surface, pixels, x, y, node.opacity, node.blend ?? "normal");
}

/** A layer's pixels blurred, then its mask, then its other effects, which
 * follow what the mask leaves: the part in `within`. */
export async function withMaskAndEffects(
  layer: Placed,
  { mask, effects }: { mask?: Coverage; effects?: Effects },
  within: Rect,
): Promise<Placed | undefined> {
  if (!mask) return effects ? await withEffects(layer, effects, within) : layer;
  const { blur, ...outer } = effects ?? {};
  const around = Object.keys(outer).length > 0;
  const read = around ? grow(within, effectNeeds(outer)) : within;
  const blurred = blur ? await withEffects(layer, { blur }, read) : layer;
  if (!blurred) return undefined;
  const masked = withMask(blurred, mask);
  return around ? await withEffects(masked, outer, within) : masked;
}

function withMask(layer: Placed, mask: Coverage): Placed {
  const { width, height, data: from } = layer.pixels;
  const data = new Uint8Array(from.length);
  const { x: left, y: top } = mask;
  const reach = clip(rectOf(layer), { left, top, right: left + mask.width, bottom: top + mask.height });
  if (!reach) return { ...layer, pixels: { width, height, data } };
  for (let y = reach.top; y < reach.bottom; y++) {
    let at = ((y - layer.y) * width + (reach.left - layer.x)) * 4;
    let shown = (y - top) * mask.width + (reach.left - left);
    for (let x = reach.left; x < reach.right; x++, at += 4, shown++) {
      const alpha = Math.round((from[at + 3] * mask.values[shown]) / 255);
      if (alpha === 0) continue;
      data[at] = from[at];
      data[at + 1] = from[at + 1];
      data[at + 2] = from[at + 2];
      data[at + 3] = alpha;
    }
  }
  return { ...layer, pixels: { width, height, data } };
}

/** Where a mask is read to cover `area`: in the unturned box, past its edges
 * too. */
export function maskReads(mask: { blur: number; turned?: (x: number, y: number) => Point }, area: Rect): Rect {
  const read = grow(area, even(blurReach(mask.blur)));
  if (!mask.turned) return read;
  const { turned } = mask;
  const corners = [read.left, read.right].flatMap((x) => [read.top, read.bottom].map((y) => turned(x, y)));
  const [xs, ys] = [corners.map(({ x }) => x), corners.map(({ y }) => y)];
  // A pixel is read between its middle and those of the ones around it.
  return {
    left: Math.floor(Math.min(...xs)) - 1,
    top: Math.floor(Math.min(...ys)) - 1,
    right: Math.ceil(Math.max(...xs)) + 1,
    bottom: Math.ceil(Math.max(...ys)) + 1,
  };
}

/** What a mask of `picture`, drawn at its box's size with its corner at `x`,
 * `y`, shows over `area`. `turned` gives where in the unturned box a point of
 * the canvas lies. */
export async function maskCoverage(
  picture: Pixels | undefined,
  mask: { x: number; y: number; blur: number; opacity: number; turned?: (x: number, y: number) => Point },
  area: Rect,
): Promise<Coverage> {
  const width = area.right - area.left;
  const height = area.bottom - area.top;
  const place = { x: area.left, y: area.top, width, height };
  const rest = 1 - mask.opacity;
  if (!picture) return { ...place, values: new Uint8Array(width * height).fill(byte(rest)) };
  const spread = blurReach(mask.blur);
  const read = grow(area, even(spread));
  const across = read.right - read.left;
  const plane = new Float32Array(across * (read.bottom - read.top));
  const light = luminance(picture);
  const last = { x: picture.width - 1, y: picture.height - 1 };
  const held = (value: number, end: number) => Math.min(end, Math.max(0, value));
  let at = 0;
  for (let y = read.top; y < read.bottom; y++) {
    if (y > read.top && at % SLICE < across) await handBack();
    const row = held(y - mask.y, last.y) * picture.width;
    for (let x = read.left; x < read.right; x++, at++) {
      if (!mask.turned) {
        plane[at] = light[row + held(x - mask.x, last.x)];
        continue;
      }
      const point = mask.turned(x + 0.5, y + 0.5);
      const u = held(point.x - mask.x - 0.5, last.x);
      const v = held(point.y - mask.y - 0.5, last.y);
      const [left, top] = [Math.floor(u), Math.floor(v)];
      const [right, bottom] = [Math.min(last.x, left + 1), Math.min(last.y, top + 1) * picture.width];
      const above = lerp(light[top * picture.width + left], light[top * picture.width + right], u - left);
      plane[at] = lerp(above, lerp(light[bottom + left], light[bottom + right], u - left), v - top);
    }
  }
  if (mask.blur > 0) await soften(plane, across, read.bottom - read.top, mask.blur);
  const values = new Uint8Array(width * height);
  for (let y = 0, to = 0; y < height; y++) {
    let from = (y + spread) * across + spread;
    for (let x = 0; x < width; x++) values[to++] = byte((Math.round(plane[from++]) / 255) * mask.opacity + rest);
  }
  return { ...place, values };
}

interface Point {
  x: number;
  y: number;
}

// Each pixel's luminance in sRGB as SVG weighs it, times its alpha.
function luminance({ data }: Pixels): Uint8Array {
  const light = new Uint8Array(data.length / 4);
  for (let i = 0, at = 0; i < light.length; i++, at += 4) {
    const level = 0.2126 * data[at] + 0.7152 * data[at + 1] + 0.0722 * data[at + 2];
    light[i] = Math.round((level * data[at + 3]) / 255);
  }
  return light;
}

/** A layer's own pixels through each change in turn, each pixel's alpha
 * kept and its color rounded to bytes after each. `frame` is what a vignette
 * fills. */
export async function withChanges(layer: Placed, changes: readonly ColorChange[], frame: Rect): Promise<Placed> {
  const recolors = changes.map((change) => recolorFor(change, rectOf(layer), frame));
  const from = layer.pixels.data;
  const data = new Uint8Array(from.length);
  for (let at = 0; at < from.length; at += 4) {
    if (at > 0 && at % (SLICE * 4) === 0) await handBack();
    const alpha = from[at + 3];
    if (alpha === 0) continue;
    data.set(from.subarray(at, at + 3), at);
    for (const recolor of recolors) recolor(data, data, at);
    data[at + 3] = alpha;
  }
  return { ...layer, pixels: { ...layer.pixels, data } };
}

// Each writes the color at `at` in `from`, changed, into `to`. None writes a
// channel before reading those it needs, so `from` may be `to`.
type Recolor = (from: Uint8Array, to: Uint8Array, at: number) => void;

function recolorFor(change: ColorChange, pixels: Rect, frame: Rect): Recolor {
  if ("vignette" in change) return darkenEdges(change.vignette, pixels, frame);
  if ("lut" in change) return lookUp(change.lut);
  if ("matrices" in change) return multiply(change.matrices);
  const [red, green, blue] = change.curves;
  return (from, to, at) => {
    to[at] = red[from[at]];
    to[at + 1] = green[from[at + 1]];
    to[at + 2] = blue[from[at + 2]];
  };
}

const byte = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 255);

const unit = (value: number) => Math.min(1, Math.max(0, value));

function multiply(matrices: readonly (readonly (readonly number[])[])[]): Recolor {
  return (from, to, at) => {
    let r = UNIT[from[at]];
    let g = UNIT[from[at + 1]];
    let b = UNIT[from[at + 2]];
    for (const [red, green, blue] of matrices) {
      const nextRed = unit(red[0] * r + red[1] * g + red[2] * b + red[3]);
      const nextGreen = unit(green[0] * r + green[1] * g + green[2] * b + green[3]);
      b = unit(blue[0] * r + blue[1] * g + blue[2] * b + blue[3]);
      r = nextRed;
      g = nextGreen;
    }
    to[at] = Math.round(r * 255);
    to[at + 1] = Math.round(g * 255);
    to[at + 2] = Math.round(b * 255);
  };
}

// Each pixel's center is measured from the middle of `frame`.
function darkenEdges(vignette: Vignette, pixels: Rect, frame: Rect): Recolor {
  const squares = (from: number, to: number, start: number, end: number) =>
    Float64Array.from({ length: to - from }, (_, i) => ((2 * (from + i + 0.5) - start - end) / (end - start)) ** 2);
  const size = { width: frame.right - frame.left, height: frame.bottom - frame.top };
  const across = squares(pixels.left, pixels.right, frame.left, frame.right);
  const down = squares(pixels.top, pixels.bottom, frame.top, frame.bottom);
  const width = across.length;
  const color = vignette.amount < 0 ? 0 : 255;
  const amount = Math.abs(vignette.amount) / 100;
  return (from, to, at) => {
    const index = at / 4;
    const row = Math.floor(index / width);
    const share =
      amount * vignetteShare(vignette, vignetteDistance(vignette, across[index - row * width], down[row], size));
    for (let c = 0; c < 3; c++) to[at + c] = Math.round(from[at + c] * (1 - share) + color * share);
  };
}

// Each 8-bit value of a channel placed in the cube's input range, one
// outside it taking the nearest edge's: the point below it along the axis,
// and how far it lies toward the next.
function axis(lut: Lut, channel: number): { below: Int32Array; toward: Float64Array } {
  const last = lut.size - 1;
  const min = lut.domainMin[channel];
  const span = lut.domainMax[channel] - min;
  const below = new Int32Array(256);
  const toward = new Float64Array(256);
  for (let value = 0; value < 256; value++) {
    const placed = Math.min(1, Math.max(0, (UNIT[value] - min) / span)) * last;
    const point = Math.min(Math.floor(placed), last - 1);
    below[value] = point;
    toward[value] = placed - point;
  }
  return { below, toward };
}

// The color between the eight points of the cube around it, weighed by how
// near each lies: trilinear, as a GPU reads the players' cube.
function lookUp(lut: Lut): Recolor {
  const { size, table } = lut;
  const [red, green, blue] = [0, 1, 2].map((channel) => axis(lut, channel));
  const greenStep = size * 3;
  const blueStep = size * size * 3;
  return (from, to, at) => {
    const r = from[at];
    const g = from[at + 1];
    const b = from[at + 2];
    const fr = red.toward[r];
    const fg = green.toward[g];
    const fb = blue.toward[b];
    const base = blue.below[b] * blueStep + green.below[g] * greenStep + red.below[r] * 3;
    for (let c = 0; c < 3; c++) {
      const p = base + c;
      const near = lerp(lerp(table[p], table[p + 3], fr), lerp(table[p + greenStep], table[p + greenStep + 3], fr), fg);
      const farBase = p + blueStep;
      const far = lerp(
        lerp(table[farBase], table[farBase + 3], fr),
        lerp(table[farBase + greenStep], table[farBase + greenStep + 3], fr),
        fg,
      );
      to[at + c] = byte(lerp(near, far, fb));
    }
  };
}

const lerp = (from: number, to: number, share: number) => from + (to - from) * share;

// ---- Effects, as a browser draws the filters the file derives ----

/** Pixels with their top left corner at `x`, `y`. */
export interface Placed {
  pixels: Pixels;
  x: number;
  y: number;
}

const even = (n: number): Margins => ({ left: n, top: n, right: n, bottom: n });
const shift = (rect: Rect, x: number, y: number): Rect => ({
  left: rect.left + x,
  top: rect.top + y,
  right: rect.right + x,
  bottom: rect.bottom + y,
});

// How far a stroke draws past the layer's edge, and how far it reads past
// each pixel it draws: a centered one grows the coverage by half its width,
// rounded up, and shrinks it by the rest.
function strokeOut(stroke: Effects["stroke"]): number {
  if (!stroke || stroke.position === "inside") return 0;
  return stroke.position === "outside" ? stroke.width : Math.ceil(stroke.width / 2);
}
function strokeReads(stroke: Effects["stroke"]): number {
  if (!stroke) return 0;
  return stroke.position === "center" ? Math.ceil(stroke.width / 2) : stroke.width;
}

// The three box blurs W3C Filter Effects Level 1 puts in place of a
// Gaussian, each as how far it reaches before and after the pixel it sets.
// A browser draws them at every deviation from 1, where the specification
// allows the Gaussian itself below 2.
function boxes(blur: number): [number, number][] {
  const d = Math.floor((blur * 3 * Math.sqrt(2 * Math.PI)) / 4 + 0.5);
  const half = Math.floor(d / 2);
  if (d % 2 === 1)
    return [
      [half, half],
      [half, half],
      [half, half],
    ];
  return [
    [half, half - 1],
    [half - 1, half],
    [half, half],
  ];
}

// How far a layer's blur draws past its pixels.
function blurOut(blur: Effects["blur"]): number {
  return blur?.edges === "soft" ? blurReach(blur.radius) : 0;
}

function blurReach(blur: number): number {
  if (blur <= 0) return 0;
  return boxes(blur).reduce((sum, [before, after]) => sum + Math.max(before, after), 0);
}

// How far a glow reads, and an outer one draws, past a pixel: its growth,
// then its blur's.
function glowExtent(glow: Glow | undefined): number {
  if (!glow) return 0;
  const { grow, blur } = glowParts(glow);
  return grow + blurReach(blur);
}

/** How far a layer's effects draw past its pixels, each way. */
export function effectReach(effects: Effects): Margins {
  const out = blurOut(effects.blur) + strokeOut(effects.stroke) + glowExtent(effects.outerGlow);
  const { shadow } = effects;
  if (!shadow) return even(out);
  const spread = out + blurReach(shadow.blur);
  return {
    left: Math.max(out, spread - shadow.x),
    top: Math.max(out, spread - shadow.y),
    right: Math.max(out, spread + shadow.x),
    bottom: Math.max(out, spread + shadow.y),
  };
}

/** How far past a box a layer's effects read its pixels to draw the part
 * of the layer in that box, each way. */
export function effectNeeds(effects: Effects): Margins {
  const reads =
    blurReach(effects.blur?.radius ?? 0) +
    glowExtent(effects.innerGlow) +
    strokeReads(effects.stroke) +
    glowExtent(effects.outerGlow);
  const { shadow } = effects;
  if (!shadow) return even(reads);
  const spread = blurReach(shadow.blur);
  return {
    left: reads + Math.max(0, spread + shadow.x),
    top: reads + Math.max(0, spread + shadow.y),
    right: reads + Math.max(0, spread - shadow.x),
    bottom: reads + Math.max(0, spread - shadow.y),
  };
}

// The layer with each effect in turn: the part in `within`. Each step is
// drawn over what the steps after it read, worked back from the shadow,
// which reads under its moved area.
export async function withEffects(layer: Placed, effects: Effects, within: Rect): Promise<Placed | undefined> {
  const own = rectOf(layer);
  const area = clip(grow(own, effectReach(effects)), within);
  if (!area) return undefined;
  const { blur, innerGlow, stroke, outerGlow, shadow } = effects;
  const shadowReads = shadow
    ? union(area, grow(shift(area, -shadow.x, -shadow.y), even(blurReach(shadow.blur))))
    : area;
  const glowReads = grow(shadowReads, even(glowExtent(outerGlow)));
  const strokeReadsFrom = grow(glowReads, even(strokeReads(stroke)));
  // What the blurred layer covers, which the effects after it draw around.
  const base = grow(own, even(blurOut(blur)));
  let drawn = layer;
  const step = async (span: Rect | undefined, draw: (from: Placed, span: Rect) => Promise<Placed>) => {
    if (span) drawn = await draw(drawn, span);
  };
  if (blur) {
    const read = grow(strokeReadsFrom, even(glowExtent(innerGlow)));
    await step(clip(read, base), (from, span) => withBlur(from, blur, span));
  }
  if (innerGlow) await step(clip(strokeReadsFrom, base), (from, span) => withInnerGlow(from, innerGlow, span));
  if (stroke) {
    await step(clip(glowReads, grow(base, even(strokeOut(stroke)))), (from, span) => withStroke(from, stroke, span));
  }
  if (outerGlow) {
    const out = strokeOut(stroke) + glowExtent(outerGlow);
    await step(clip(shadowReads, grow(base, even(out))), (from, span) => withOuterGlow(from, outerGlow, span));
  }
  return shadow ? await withShadow(drawn, shadow, area) : drawn;
}

// The layer's alpha over `field`, clear where the layer isn't.
const coverage = (layer: Placed, field: Rect) => channelOver(layer, field, 3);

// One of the layer's channels over `field`, 0 where the layer isn't.
function channelOver(layer: Placed, field: Rect, channel: number): Uint8Array {
  const width = field.right - field.left;
  const values = new Uint8Array(width * (field.bottom - field.top));
  const reach = clip(rectOf(layer), field);
  if (!reach) return values;
  const { data, width: stride } = layer.pixels;
  for (let y = reach.top; y < reach.bottom; y++) {
    let from = ((y - layer.y) * stride + (reach.left - layer.x)) * 4 + channel;
    let to = (y - field.top) * width + (reach.left - field.left);
    for (let x = reach.left; x < reach.right; x++, from += 4) values[to++] = data[from];
  }
  return values;
}

// The layer's pixel at canvas `x`, `y` into `out`, clear outside it.
function pixelAt(layer: Placed, x: number, y: number, out: Uint8Array): void {
  const { width, height, data } = layer.pixels;
  const column = x - layer.x;
  const row = y - layer.y;
  if (column < 0 || row < 0 || column >= width || row >= height) {
    out.fill(0);
    return;
  }
  const at = (row * width + column) * 4;
  out[0] = data[at];
  out[1] = data[at + 1];
  out[2] = data[at + 2];
  out[3] = data[at + 3];
}

// `top` over `bottom`, both unpremultiplied, written into `to` at `at`.
function over(top: Uint8Array, bottom: Uint8Array, to: Uint8Array, at: number): void {
  const at1 = UNIT[top[3]];
  if (at1 === 1 || bottom[3] === 0) {
    to.set(top, at);
    return;
  }
  if (at1 === 0) {
    to.set(bottom, at);
    return;
  }
  const ab = UNIT[bottom[3]] * (1 - at1);
  const ao = at1 + ab;
  for (let c = 0; c < 3; c++) to[at + c] = Math.round((top[c] * at1 + bottom[c] * ab) / ao);
  to[at + 3] = Math.round(ao * 255);
}

// The layer's premultiplied pixels blurred, drawn over `span`: its own
// coverage kept or not. One channel is blurred at a time, so a large canvas
// holds two planes of floats at once and not four.
//
// A kept blur to be mixed leaves at full coverage instead, or none where it
// holds no color, which tells the mix which pixels to leave alone.
async function withBlur(layer: Placed, blur: NonNullable<Effects["blur"]>, span: Rect): Promise<Placed> {
  const reach = even(blurReach(blur.radius));
  const field = clip(grow(span, reach), grow(rectOf(layer), reach)) ?? span;
  const width = field.right - field.left;
  const height = field.bottom - field.top;
  const own = coverage(layer, field);
  const alpha = await gaussian(own, width, height, blur.radius);
  const spanWidth = span.right - span.left;
  const data = new Uint8Array(spanWidth * (span.bottom - span.top) * 4);
  const keep = blur.edges === "keep";
  const mixes = mixesBlur(blur);
  for (let channel = 0; channel < 3; channel++) {
    const plain = channelOver(layer, field, channel);
    const plane = new Float32Array(plain.length);
    for (let i = 0; i < plane.length; i++) plane[i] = (plain[i] * own[i]) / 255;
    await soften(plane, width, height, blur.radius);
    let to = channel;
    for (let y = span.top; y < span.bottom; y++) {
      if (y > span.top && to % (SLICE * 4) < spanWidth * 4) await handBack();
      let at = (y - field.top) * width + (span.left - field.left);
      for (let x = span.left; x < span.right; x++, at++, to += 4) {
        // A browser stores the blurred alpha as a byte, and one of 0 holds
        // no color.
        if (alpha[at] >= 0.5) data[to] = byte(plane[at] / alpha[at]);
        else if (keep) data[to] = plain[at];
      }
    }
  }
  for (let y = span.top, to = 3; y < span.bottom; y++) {
    let at = (y - field.top) * width + (span.left - field.left);
    for (let x = span.left; x < span.right; x++, at++, to += 4) {
      if (!keep) data[to] = byte(alpha[at] / 255);
      else if (mixes) data[to] = alpha[at] >= 0.5 ? 255 : 0;
      else data[to] = own[at];
    }
  }
  const pixels = { width: spanWidth, height: span.bottom - span.top, data };
  if (mixes) await mixInto(pixels, layer, blur, span);
  return { pixels, x: span.left, y: span.top };
}

// The blur in `pixels` mixed with the layer it blurred, written back into
// them. A soft one in normal blending is a share of each picture; any other
// is drawn over the layer in its mode. A kept one changes the layer's colors
// alone, so both are opaque while they blend.
async function mixInto(pixels: Pixels, layer: Placed, blur: NonNullable<Effects["blur"]>, span: Rect): Promise<void> {
  const { edges, opacity = 1, blend = "normal" } = blur;
  const { width, height, data } = pixels;
  const own = coverage(layer, span);
  const under = new Uint8Array(data.length);
  for (let channel = 0; channel < 3; channel++) {
    const plain = channelOver(layer, span, channel);
    for (let i = 0; i < plain.length; i++) under[i * 4 + channel] = plain[i];
  }
  const keep = edges === "keep";
  for (let i = 0; i < own.length; i++) under[i * 4 + 3] = keep && own[i] ? 255 : own[i];
  if (keep || blend !== "normal") {
    const surface = { width, height, left: span.left, top: span.top, data: under };
    await blendOnto(surface, pixels, span.left, span.top, opacity, blend);
    data.set(under);
    if (keep) for (let i = 0; i < own.length; i++) data[i * 4 + 3] = own[i];
    return;
  }
  for (let i = 0; i < own.length; i++) {
    if (i > 0 && i % SLICE === 0) await handBack();
    const at = i * 4;
    const top = UNIT[data[at + 3]] * opacity;
    const rest = UNIT[own[i]] * (1 - opacity);
    const whole = top + rest;
    data[at + 3] = Math.round(whole * 255);
    if (whole === 0) continue;
    for (let c = 0; c < 3; c++) data[at + c] = Math.round((data[at + c] * top + under[at + c] * rest) / whole);
  }
}

// The stroke's band of coverage in its color, beneath the layer outside its
// edge and over it otherwise, drawn over `span`.
async function withStroke(layer: Placed, stroke: NonNullable<Effects["stroke"]>, span: Rect): Promise<Placed> {
  const field = grow(span, even(strokeReads(stroke)));
  const width = field.right - field.left;
  const height = field.bottom - field.top;
  const alpha = coverage(layer, field);
  const inner = Math.floor(stroke.width / 2);
  const band =
    stroke.position === "outside"
      ? await morph(alpha, width, height, stroke.width, true)
      : stroke.position === "inside"
        ? without(alpha, await morph(alpha, width, height, stroke.width, false))
        : without(
            await morph(alpha, width, height, Math.ceil(stroke.width / 2), true),
            inner ? await morph(alpha, width, height, inner, false) : alpha,
          );
  const [r, g, b] = rgbOf(stroke.color);
  const ink = Uint8Array.of(r, g, b, 0);
  const own = new Uint8Array(4);
  const spanWidth = span.right - span.left;
  const data = new Uint8Array(spanWidth * (span.bottom - span.top) * 4);
  const under = stroke.position === "outside";
  let to = 0;
  for (let y = span.top; y < span.bottom; y++) {
    if (y > span.top && to % (SLICE * 4) < spanWidth * 4) await handBack();
    for (let x = span.left; x < span.right; x++, to += 4) {
      ink[3] = band[(y - field.top) * width + (x - field.left)];
      pixelAt(layer, x, y, own);
      if (under) over(own, ink, data, to);
      else over(ink, own, data, to);
    }
  }
  return { pixels: { width: spanWidth, height: span.bottom - span.top, data }, x: span.left, y: span.top };
}

// A coverage `from`, clear where `by` covers: SVG's `out` on two alphas.
function without(from: Uint8Array, by: Uint8Array): Uint8Array {
  const out = new Uint8Array(from.length);
  for (let i = 0; i < from.length; i++) out[i] = Math.round((from[i] * (255 - by[i])) / 255);
  return out;
}

// The layer over its outer glow, drawn over `span`: its coverage grown and
// blurred, in the glow's color at its opacity.
async function withOuterGlow(layer: Placed, glow: Glow, span: Rect): Promise<Placed> {
  const field = grow(span, even(glowExtent(glow)));
  const width = field.right - field.left;
  const { grow: spread, blur } = glowParts(glow);
  let alpha = coverage(layer, field);
  if (spread) alpha = await morph(alpha, width, field.bottom - field.top, spread, true);
  const soft = await gaussian(alpha, width, field.bottom - field.top, blur);
  return await withLight(layer, glow, span, (x, y) => soft[(y - field.top) * width + (x - field.left)], false);
}

// An inner glow over the layer, drawn over `span`: the clear around its
// coverage grown and blurred, kept to that coverage, in the glow's color at
// its opacity. Past the field the clear is taken as none, which no pixel
// in `span` reads.
async function withInnerGlow(layer: Placed, glow: Glow, span: Rect): Promise<Placed> {
  const field = grow(span, even(glowExtent(glow)));
  const width = field.right - field.left;
  const { grow: spread, blur } = glowParts(glow);
  const alpha = coverage(layer, field);
  let clear = alpha.map((value) => 255 - value);
  if (spread) clear = await morph(clear, width, field.bottom - field.top, spread, true);
  const soft = await gaussian(clear, width, field.bottom - field.top, blur);
  return await withLight(
    layer,
    glow,
    span,
    (x, y) => {
      const at = (y - field.top) * width + (x - field.left);
      return Math.round((soft[at] * alpha[at]) / 255);
    },
    true,
  );
}

// The layer and a light whose coverage `light` gives, from 0 to 255, in the
// glow's color at its opacity: over the layer, or beneath it.
async function withLight(
  layer: Placed,
  glow: Glow,
  span: Rect,
  light: (x: number, y: number) => number,
  above: boolean,
): Promise<Placed> {
  const [r, g, b] = rgbOf(glow.color);
  const ink = Uint8Array.of(r, g, b, 0);
  const own = new Uint8Array(4);
  const spanWidth = span.right - span.left;
  const data = new Uint8Array(spanWidth * (span.bottom - span.top) * 4);
  let to = 0;
  for (let y = span.top; y < span.bottom; y++) {
    if (y > span.top && to % (SLICE * 4) < spanWidth * 4) await handBack();
    for (let x = span.left; x < span.right; x++, to += 4) {
      ink[3] = Math.round(light(x, y) * glow.opacity);
      pixelAt(layer, x, y, own);
      if (above) over(ink, own, data, to);
      else over(own, ink, data, to);
    }
  }
  return { pixels: { width: spanWidth, height: span.bottom - span.top, data }, x: span.left, y: span.top };
}

// The layer over its shadow, drawn over `area`: its coverage blurred, moved
// and in the shadow's color at its opacity.
async function withShadow(layer: Placed, shadow: NonNullable<Effects["shadow"]>, area: Rect): Promise<Placed> {
  const reach = blurReach(shadow.blur);
  const field = clip(grow(shift(area, -shadow.x, -shadow.y), even(reach)), grow(rectOf(layer), even(reach)));
  const width = field ? field.right - field.left : 0;
  const height = field ? field.bottom - field.top : 0;
  const blurred = field ? await gaussian(coverage(layer, field), width, height, shadow.blur) : new Float32Array();
  const [r, g, b] = rgbOf(shadow.color);
  const ink = Uint8Array.of(r, g, b, 0);
  const own = new Uint8Array(4);
  const areaWidth = area.right - area.left;
  const data = new Uint8Array(areaWidth * (area.bottom - area.top) * 4);
  let to = 0;
  for (let y = area.top; y < area.bottom; y++) {
    if (y > area.top && to % (SLICE * 4) < areaWidth * 4) await handBack();
    const row = y - shadow.y - (field?.top ?? 0);
    for (let x = area.left; x < area.right; x++, to += 4) {
      const column = x - shadow.x - (field?.left ?? 0);
      const inside = field && row >= 0 && row < height && column >= 0 && column < width;
      ink[3] = inside ? Math.round(blurred[row * width + column] * shadow.opacity) : 0;
      pixelAt(layer, x, y, own);
      over(own, ink, data, to);
    }
  }
  return { pixels: { width: areaWidth, height: area.bottom - area.top, data }, x: area.left, y: area.top };
}

// A coverage grown, or shrunk, by the largest, or smallest, value within
// `radius` pixels each way: a square, as SVG's feMorphology takes it, clear
// past the edges. Each line runs in time apart from the radius (van Herk and
// Gil-Werman).
async function morph(alpha: Uint8Array, width: number, height: number, radius: number, grows: boolean) {
  const out = new Uint8Array(alpha.length);
  const longest = Math.max(width, height);
  const line = new Uint8Array(longest);
  const result = new Uint8Array(longest);
  const ahead = new Uint8Array(longest + 2 * radius);
  const behind = new Uint8Array(longest + 2 * radius);
  const pass = (n: number) => slide(line, n, radius, grows, result, ahead, behind);
  for (let y = 0; y < height; y++) {
    if (y > 0 && (y * width) % SLICE < width) await handBack();
    line.set(alpha.subarray(y * width, (y + 1) * width));
    pass(width);
    out.set(result.subarray(0, width), y * width);
  }
  for (let x = 0; x < width; x++) {
    if (x > 0 && (x * height) % SLICE < height) await handBack();
    for (let y = 0; y < height; y++) line[y] = out[y * width + x];
    pass(height);
    for (let y = 0; y < height; y++) out[y * width + x] = result[y];
  }
  return out;
}

// Each of a line's first `n` values set to the largest, or smallest, within
// `radius` of it, through the line padded clear on both sides and cut into
// blocks a window wide: a window's value is one block's run from its start
// to the window's and the next block's run from the window's end back.
function slide(
  line: Uint8Array,
  n: number,
  radius: number,
  grows: boolean,
  out: Uint8Array,
  ahead: Uint8Array,
  behind: Uint8Array,
): void {
  const window = 2 * radius + 1;
  const length = n + 2 * radius;
  const at = (t: number) => (t >= radius && t < radius + n ? line[t - radius] : 0);
  const pick = grows ? Math.max : Math.min;
  for (let t = 0; t < length; t++) ahead[t] = t % window === 0 ? at(t) : pick(ahead[t - 1], at(t));
  for (let t = length - 1; t >= 0; t--) {
    behind[t] = t % window === window - 1 || t === length - 1 ? at(t) : pick(behind[t + 1], at(t));
  }
  for (let i = 0; i < n; i++) out[i] = pick(behind[i], ahead[i + window - 1]);
}

// A coverage blurred, as values from 0 to 255.
async function gaussian(alpha: Uint8Array, width: number, height: number, blur: number): Promise<Float32Array> {
  const plane = Float32Array.from(alpha);
  await soften(plane, width, height, blur);
  return plane;
}

// Columns blurred side by side: a cache line of them, so each read is used
// whole.
const STRIP = 16;

// A plane blurred in place along each row, then each column, by the three
// box blurs, clear past its edges. The lines are copied out with that clear
// on both ends, as far as a box reads, so the blur itself never checks for
// an end.
async function soften(plane: Float32Array, width: number, height: number, blur: number): Promise<void> {
  if (blur <= 0) return;
  const passes = boxes(blur);
  const pad = Math.max(...passes.flat()) + 1;
  const buffers = (values: number) => [new Float32Array(values), new Float32Array(values)] as const;
  const run = ([line, spare]: readonly [Float32Array, Float32Array], n: number, across: number) => {
    boxLines(line, spare, n, across, pad, passes[0]);
    boxLines(spare, line, n, across, pad, passes[1]);
    boxLines(line, spare, n, across, pad, passes[2]);
    return spare;
  };
  const rows = buffers(width + 2 * pad);
  for (let y = 0; y < height; y++) {
    if (y > 0 && (y * width) % SLICE < width) await handBack();
    rows[0].set(plane.subarray(y * width, (y + 1) * width), pad);
    plane.set(run(rows, width, 1).subarray(pad, pad + width), y * width);
  }
  const columns = buffers((height + 2 * pad) * STRIP);
  for (let x = 0; x < width; x += STRIP) {
    if (x > 0 && (x * height) % SLICE < height * STRIP) await handBack();
    const across = Math.min(STRIP, width - x);
    // The last strip can be narrower, which moves where its ends lie.
    if (across < STRIP) for (const each of columns) each.fill(0);
    const from = columns[0];
    for (let y = 0, at = pad * across; y < height; y++) {
      for (let c = y * width + x, end = c + across; c < end; c++) from[at++] = plane[c];
    }
    const to = run(columns, height, across);
    for (let y = 0, at = pad * across; y < height; y++) {
      for (let c = y * width + x, end = c + across; c < end; c++) plane[c] = to[at++];
    }
  }
}

// The mean of the values from `before` ahead of each to `after` past it,
// along `across` lines of `n` values lying side by side, each with `pad`
// clear ones at both ends.
function boxLines(
  from: Float32Array,
  to: Float32Array,
  n: number,
  across: number,
  pad: number,
  [before, after]: readonly [number, number],
): void {
  const size = before + after + 1;
  const enters = (after + 1) * across;
  const leaves = before * across;
  for (let line = 0; line < across; line++) {
    const start = pad * across + line;
    const end = start + n * across;
    let sum = 0;
    for (let at = start; at < start + enters; at += across) sum += from[at];
    for (let at = start; at < end; at += across) {
      to[at] = sum / size;
      sum += from[at + enters];
      sum -= from[at - leaves];
    }
  }
}
