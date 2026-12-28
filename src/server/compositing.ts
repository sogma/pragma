// A canvas's compositing math (docs/protocol.md's "Canvas layers"): W3C
// Compositing and Blending Level 1 and Filter Effects Level 1's filter
// functions on 8-bit sRGB pixels, as a browser draws the canvas file. It
// imports no image library, so an image processor only decodes the layers
// and encodes the result around it.
//
// Each step is rounded back to 8 bits, as a browser's compositor stores what
// it has drawn so far, so the two agree to a step or two of a channel.
//
// A canvas is drawn in parts (stackDrawing.ts), so a step that reads the
// pixels around its own says how far in `effectNeeds`, or a seam shows where
// two parts meet.
import { type BlendMode, glowParts, mixesBlur, rgbOf } from "../protocol/canvasFile.ts";
import { rotatePoint } from "../protocol/canvasTransform.ts";
import { filmReach } from "../protocol/filmPixels.ts";
import type { ColorChange, Effects, Glow } from "../protocol/pictureStack.ts";
import { type Recoloring, recolorFor } from "../protocol/recolor.ts";
import {
  clip,
  cut,
  even,
  grow,
  handBack,
  type Margins,
  type Pixels,
  type Placed,
  type Rect,
  rectOf,
  SLICE,
  sizeOf,
  union,
} from "./pixels.ts";
import { rotatePixels, type Turn, type Turned } from "./rotateLayer.ts";

export type { ColorChange, Effects, Glow } from "../protocol/pictureStack.ts";

/** How a picture is drawn over what lies beneath it. `changes` apply in turn,
 * then the mask hides part of the result, then the effects are drawn, except
 * for a blur, which comes before the mask. */
interface Look<Change> {
  opacity: number;
  blend?: BlendMode;
  changes?: readonly Change[];
  mask?: PixelMask;
  effects?: Effects;
}

/** Pixels drawn with their top left corner at `x`, `y`. With `turned` they are
 * turned first, and their mask and effects follow the turned picture; one with
 * changes of its own is a `TurnedLayer`. */
export interface PixelLayer<Change = ColorChange> extends Placed, Look<Change> {
  kind?: "image";
  turned?: Turned;
  /** The whole box for Film and vignette: the pixels may be cut
   * to the part a canvas shows. Absent, the pixels are all of it. */
  frame?: Rect;
}

/** A layer turned with its look, which is drawn first in `box`, unturned. */
export interface TurnedLayer {
  kind: "turned";
  layer: PixelLayer;
  box: Rect;
  turned: Turned;
  opacity: number;
  blend?: BlendMode;
}

/** Layers drawn as one picture first when `isolated`, which a group with
 * changes, a mask or effects always is; otherwise each over what lies beneath the
 * group. */
export interface PixelGroup extends Look<ColorChange> {
  kind: "group";
  isolated: boolean;
  layers: readonly PixelNode[];
}

/** What lies beneath it, up to its nearest isolated group, changed, then
 * drawn over it as a layer of those pixels would be. */
export interface PixelAdjustment<Change = ColorChange> {
  kind: "adjustment";
  change: Change;
  opacity: number;
  blend?: BlendMode;
  mask?: PixelMask;
}

export type PixelNode = PixelLayer | TurnedLayer | PixelGroup | PixelAdjustment;

/** What a part of a canvas is drawn from. A Film needs the light of all that
 * lies beneath it, and a turned look its whole layer, so neither is here. Each
 * group is isolated. */
export type PartNode = PixelLayer<Recoloring> | PartGroup | PixelAdjustment<Recoloring>;
export interface PartGroup extends Look<Recoloring> {
  kind: "group";
  layers: readonly PartNode[];
}

export interface Surface extends Pixels {
  /** Where its top left corner sits in the canvas. */
  left: number;
  top: number;
}

export const placedSurface = (surface: Surface): Placed => ({ pixels: surface, x: surface.left, y: surface.top });

/** The layers, top first, drawn over what the surface holds. `canvas` frames
 * what an adjustment and a group change. */
export async function paint(surface: Surface, layers: readonly PartNode[], canvas: Rect): Promise<void> {
  const within = rectOf(placedSurface(surface));
  for (const node of layers.toReversed()) {
    if (node.kind === "adjustment") {
      const { change, ...look } = node;
      await layOver(surface, placedSurface(surface), { ...look, changes: [change] }, canvas);
    } else if (node.kind === "group") {
      const { kind: _, layers: inner, ...look } = node;
      const box = clip(boundsOf(inner), readByLayer(within, look.effects));
      if (!box) continue;
      const { width, height } = sizeOf(box);
      const own = { width, height, left: box.left, top: box.top, data: new Uint8Array(width * height * 4) };
      await paint(own, inner, canvas);
      await drawOver(surface, { ...placedSurface(own), ...look, frame: canvas });
    } else await drawOver(surface, node);
  }
}

// Effects need arrays of their own. The rest of a look is worked out a row at
// a time on the way to the surface.
async function drawOver(surface: Surface, layer: PixelLayer<Recoloring>): Promise<void> {
  const within = rectOf(placedSurface(surface));
  const { opacity, blend, mask, changes, effects, frame } = layer;
  const placed = effects ? await drawnLayer(layer, within) : await turnedLayer(layer, within);
  if (placed) await layOver(surface, placed, effects ? { opacity, blend } : { opacity, blend, mask, changes }, frame);
}

const turnedLayer = async (layer: PixelLayer<Recoloring>, within: Rect): Promise<Placed | undefined> =>
  layer.turned ? rotatePixels(layer, layer.turned, within) : layer;

/** The part of a layer in `within` with its changes, mask and effects, which
 * its opacity and blending come after. */
export async function drawnLayer(layer: PixelLayer<Recoloring>, within: Rect): Promise<Placed | undefined> {
  const { changes, mask, effects } = layer;
  const reads = readByLayer(within, effects);
  const placed = await turnedLayer(layer, reads);
  const part = placed && (changes || mask) ? cut(placed, reads) : placed;
  if (!part) return undefined;
  if (changes) await recolor(part, changes, layer.frame ?? rectOf(layer));
  if (!mask) return effects ? await withEffects(part, effects, within) : part;
  const { blur, ...outer } = effects ?? {};
  const around = Object.keys(outer).length > 0;
  const read = around ? grow(within, effectNeeds(outer)) : within;
  const blurred = blur ? await withEffects(part, { blur }, read) : part;
  if (!blurred) return undefined;
  const { width, height, data } = blurred.pixels;
  const shown = await maskCoverage(mask, rectOf(blurred));
  for (let row = 0; row < height; row++) hide(data, row * width * 4, shown, row * width, width);
  return around ? await withEffects(blurred, outer, within) : blurred;
}

/** The box a layer is drawn in with its mask and effects, where `within` shows
 * it. */
export function lookBox({ mask, effects, ...layer }: PixelLayer, within: Rect): Rect | undefined {
  const own = ownBox(layer);
  if (!effects) return own;
  if (!mask) return clip(grow(own, effectReach(effects)), within);
  const { blur, ...outer } = effects;
  const around = Object.keys(outer).length > 0;
  const read = around ? grow(within, effectNeeds(outer)) : within;
  const blurred = blur ? clip(grow(own, effectReach({ blur })), read) : own;
  return around && blurred ? clip(grow(blurred, effectReach(outer)), within) : blurred;
}

/** The box the layers draw in. */
export function boundsOf(layers: readonly (PixelNode | PartNode)[]): Rect | undefined {
  let bounds: Rect | undefined;
  for (const node of layers) {
    if (node.kind === "adjustment") continue;
    const own = node.kind === "group" ? boundsOf(node.layers) : ownBox(node);
    const rect = own && "effects" in node && node.effects ? grow(own, effectReach(node.effects)) : own;
    if (rect) bounds = union(bounds, rect);
  }
  return bounds;
}

// The box a layer's pixels are drawn in, its effects aside.
const ownBox = (layer: PixelLayer<unknown> | TurnedLayer): Rect =>
  layer.kind === "turned" ? layer.turned.area : (layer.turned?.area ?? rectOf(layer));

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

/** Lays `count` pixels of `src`, from the byte `from`, over those of `dst` at
 * the byte `to`. */
type LayRow = (dst: Uint8Array, to: number, src: Uint8Array, from: number, count: number) => void;

// Each pixel blended with what is beneath it, as much as the backdrop shows,
// then laid source-over it at `opacity`. `plus-lighter` adds instead.
function rowLayer(opacity: number, blend: BlendMode): LayRow {
  const table = tableOf(blend);
  const mixedOf = table?.mixed;
  const opaqueOf = table?.opaque;
  const add = blend === "plus-lighter";
  const normal = blend === "normal";
  const whole = new Float64Array(3);
  return (dst, start, src, first, count) => {
    for (let to = start, from = first; to < start + count * 4; to += 4, from += 4) {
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
      // Over nothing, every mode shows the source alone.
      if (ab === 0 || (as === 1 && normal)) {
        dst[to] = src[from];
        dst[to + 1] = src[from + 1];
        dst[to + 2] = src[from + 2];
        dst[to + 3] = Math.round(as * 255);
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
  };
}

/** A picture laid over the surface a row at a time, each row changed and
 * masked on the way. The picture can be the surface itself: what lies beneath
 * a part it leaves clear then stays clear. */
export async function layOver(
  surface: Surface,
  picture: Placed,
  { opacity, blend = "normal", changes = [], mask }: Look<Recoloring>,
  frame: Rect = rectOf(picture),
): Promise<void> {
  const reach = clip(rectOf(picture), rectOf(placedSurface(surface)));
  if (!reach) return;
  const { pixels, x, y } = picture;
  const { width } = sizeOf(reach);
  const recolors = changes.map((change) => recolorFor(change, reach, frame));
  const shown = mask && (await maskCoverage(mask, reach));
  const lay = rowLayer(opacity, blend);
  const line = recolors.length || shown ? new Uint8Array(width * 4) : undefined;
  const rows = Math.max(1, Math.floor(SLICE / width));
  for (let row = reach.top; row < reach.bottom; row++) {
    const down = row - reach.top;
    if (down > 0 && down % rows === 0) await handBack();
    const from = ((row - y) * pixels.width + (reach.left - x)) * 4;
    const to = ((row - surface.top) * surface.width + (reach.left - surface.left)) * 4;
    if (!line) {
      lay(surface.data, to, pixels.data, from, width);
      continue;
    }
    line.set(pixels.data.subarray(from, from + width * 4));
    for (const recolor of recolors) recolor(line, 0, down);
    if (shown) hide(line, 0, shown, down * width, width);
    lay(surface.data, to, line, 0, width);
  }
}

/** Changes a picture's colors in place. */
export async function recolor(picture: Placed, changes: readonly Recoloring[], frame: Rect): Promise<void> {
  const { width, height, data } = picture.pixels;
  const recolors = changes.map((change) => recolorFor(change, rectOf(picture), frame));
  for (let row = 0; row < height; row++) {
    if (row > 0 && (row * width) % SLICE < width) await handBack();
    for (const recolor of recolors) recolor(data, row * width * 4, row);
  }
}

// ---- Masks ----

/** What hides part of a layer: the luminance of a picture with its corner at
 * `x`, `y`, running on past its edges. Without a picture it is all black. */
export interface PixelMask {
  picture?: Pixels;
  x: number;
  y: number;
  blur: number;
  opacity: number;
  /** Absent, each pixel of the picture covers the canvas pixel it lies on. */
  place?: MaskPlace;
}

/** A mask's box on the canvas, whose picture is drawn at the size `drawn`
 * there. With `turn` the mask covers a layer as it is before that turn. */
export interface MaskPlace {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  drawn: { width: number; height: number };
  turn?: Turn;
}

interface Point {
  x: number;
  y: number;
}

// Where in the picture a point of the area the mask covers lies.
function pointIn({ x, y, width, height, rotation, drawn, turn }: MaskPlace): (px: number, py: number) => Point {
  const center = { x: x + width / 2, y: y + height / 2 };
  const { x: dx, y: dy } = turn?.offset ?? { x: 0, y: 0 };
  return (px, py) => {
    const placed = turn ? rotatePoint({ x: px, y: py }, turn.center, turn.angle) : { x: px, y: py };
    const point = rotatePoint({ x: placed.x + dx, y: placed.y + dy }, center, -rotation);
    return { x: x + ((point.x - x) * drawn.width) / width, y: y + ((point.y - y) * drawn.height) / height };
  };
}

/** Where a mask is read to cover `area`: in the unturned box, past its edges
 * too. */
export function maskReads({ blur, place }: Pick<PixelMask, "blur" | "place">, area: Rect): Rect {
  const read = grow(area, even(blurReach(blur)));
  if (!place) return read;
  const point = pointIn(place);
  const corners = [read.left, read.right].flatMap((x) => [read.top, read.bottom].map((y) => point(x, y)));
  const [xs, ys] = [corners.map(({ x }) => x), corners.map(({ y }) => y)];
  // A pixel is read between its middle and those of the ones around it.
  return {
    left: Math.floor(Math.min(...xs)) - 1,
    top: Math.floor(Math.min(...ys)) - 1,
    right: Math.ceil(Math.max(...xs)) + 1,
    bottom: Math.ceil(Math.max(...ys)) + 1,
  };
}

/** How much of each pixel of `area` a mask shows, row by row: 255 all of it,
 * 0 none. */
export async function maskCoverage({ picture, x, y, blur, opacity, place }: PixelMask, area: Rect) {
  const { width, height } = sizeOf(area);
  const rest = 1 - opacity;
  if (!picture) return new Uint8Array(width * height).fill(byte(rest));
  const spread = blurReach(blur);
  const read = grow(area, even(spread));
  const across = read.right - read.left;
  const plane = new Float32Array(across * (read.bottom - read.top));
  const { width: stride, data } = picture;
  const last = { x: stride - 1, y: picture.height - 1 };
  const held = (value: number, end: number) => Math.min(end, Math.max(0, value));
  const point = place && pointIn(place);
  for (let row = read.top, at = 0; row < read.bottom; row++) {
    if (row > read.top && at % SLICE < across) await handBack();
    const line = held(row - y, last.y) * stride;
    for (let column = read.left; column < read.right; column++, at++) {
      if (!point) {
        plane[at] = luminance(data, line + held(column - x, last.x));
        continue;
      }
      const lies = point(column + 0.5, row + 0.5);
      const u = held(lies.x - x - 0.5, last.x);
      const v = held(lies.y - y - 0.5, last.y);
      const [left, top] = [Math.floor(u), Math.floor(v)];
      const [right, upper, lower] = [Math.min(last.x, left + 1), top * stride, Math.min(last.y, top + 1) * stride];
      const above = lerp(luminance(data, upper + left), luminance(data, upper + right), u - left);
      const below = lerp(luminance(data, lower + left), luminance(data, lower + right), u - left);
      plane[at] = lerp(above, below, v - top);
    }
  }
  if (blur > 0) await soften(plane, across, read.bottom - read.top, blur);
  const values = new Uint8Array(width * height);
  for (let row = 0, to = 0; row < height; row++) {
    let from = (row + spread) * across + spread;
    for (let column = 0; column < width; column++) {
      values[to++] = byte((Math.round(plane[from++]) / 255) * opacity + rest);
    }
  }
  return values;
}

// A pixel's luminance in sRGB as SVG weighs it, times its alpha.
function luminance(data: Uint8Array, pixel: number): number {
  const at = pixel * 4;
  const level = 0.2126 * data[at] + 0.7152 * data[at + 1] + 0.0722 * data[at + 2];
  return Math.round((level * data[at + 3]) / 255);
}

// Holds the alpha of `count` pixels from the byte `at` to what a mask shows.
function hide(data: Uint8Array, at: number, shown: Uint8Array, from: number, count: number): void {
  for (let i = 0; i < count; i++) {
    const alpha = at + i * 4 + 3;
    data[alpha] = Math.round((data[alpha] * shown[from + i]) / 255);
  }
}

const byte = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 255);
const lerp = (from: number, to: number, share: number) => from + (to - from) * share;

// ---- Effects, as a browser draws the filters the file derives ----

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

/** Each Film pass samples the previous one. Add their read margins before
 * clipping a source, without expanding the visible alpha or its mask. */
export function readByLayer(within: Rect, effects?: Effects, changes?: readonly ColorChange[]): Rect {
  const base = effects ? grow(within, effectNeeds(effects)) : within;
  const margin = changes?.reduce((sum, change) => sum + ("film" in change ? filmReach(change.film) : 0), 0);
  return margin ? grow(base, even(margin)) : base;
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
    await layOver(surface, { pixels, x: span.left, y: span.top }, { opacity, blend });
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
