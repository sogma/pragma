// A canvas's compositing math (docs/canvas.md's "Canvas layers"): W3C
// Compositing and Blending Level 1 and Filter Effects Level 1's filter
// functions on sRGB pixels. It imports no image library, so an image processor
// only decodes the layers and encodes the result around it.
//
// A step passes its decimals on: rounded between two of them, a smooth sky
// comes out in stripes. Only the finished picture is rounded
// (stackDrawing.ts). So each step holds its own result to 0 to 255, or the
// next one works with a color that can't be.
//
// A canvas is drawn in parts (stackDrawing.ts), so a step that reads the
// pixels around its own says how far in `effectNeeds`, or a seam shows where
// two parts meet.
import { rgbOf } from "../protocol/canvasColor.ts";
import { type BlendMode, glowParts, mixesBlur } from "../protocol/canvasFile.ts";
import { gradientRows, type LayerGradient } from "../protocol/canvasGradient.ts";
import { rotatePoint } from "../protocol/canvasTransform.ts";
import { filmReach } from "../protocol/filmPixels.ts";
import { GRADING_REACH } from "../protocol/gradingDetail.ts";
import type { ColorChange, Effects, Glow } from "../protocol/pictureStack.ts";
import { type Recoloring, recolorFor } from "../protocol/recolor.ts";
import {
  blank,
  type Channels,
  clip,
  cut,
  even,
  grow,
  handBack,
  type Margins,
  type Pixels,
  type Placed,
  pixelsIn,
  type Rect,
  rectOf,
  SLICE,
  sizeOf,
  stepIn,
  toFloats,
  union,
} from "./pixels.ts";
import { rotatePixels, type Turn, type Turned } from "./rotateLayer.ts";
import { borrowed, zeros } from "./workingArrays.ts";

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

/** A gradient over the canvas, `box`, worked out row by row where it is drawn. */
export interface PixelGradient extends Pick<Look<never>, "opacity" | "blend" | "mask"> {
  kind: "gradient";
  gradient: LayerGradient;
  box: Rect;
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

export type PixelNode = PixelLayer | TurnedLayer | PixelGradient | PixelGroup | PixelAdjustment;

/** A band gets only pointwise adjustments. Neighbors and turned looks must
 * be prepared before a band can draw its part of them. Each group is isolated. */
export type PartNode = PixelLayer<Recoloring> | PixelGradient | PartGroup | PixelAdjustment<Recoloring>;
export interface PartGroup extends Look<Recoloring> {
  kind: "group";
  layers: readonly PartNode[];
}

export interface Surface extends Pixels<Float32Array> {
  /** Where its top left corner sits in the canvas. */
  left: number;
  top: number;
}

export const placedSurface = (surface: Surface): Placed<Float32Array> => ({
  pixels: surface,
  x: surface.left,
  y: surface.top,
});

/** The layers, top first, drawn over what the surface holds. `canvas` frames
 * what an adjustment and a group change. */
export async function paint(surface: Surface, layers: readonly PartNode[], canvas: Rect): Promise<void> {
  for (const node of layers.toReversed()) await borrowed(() => paintNode(surface, node, canvas));
}

async function paintNode(surface: Surface, node: PartNode, canvas: Rect): Promise<void> {
  const within = rectOf(placedSurface(surface));
  if (node.kind === "adjustment") {
    const { change, ...look } = node;
    await layOver(surface, placedSurface(surface), { ...look, changes: [change] }, canvas);
  } else if (node.kind === "gradient") {
    const { gradient, box, ...look } = node;
    await layLines(surface, { box, fill: gradientRows(gradient, sizeOf(box)) }, look, box);
  } else if (node.kind === "group") {
    const { kind: _, layers, ...look } = node;
    const box = clip(boundsOf(layers), readByLayer(within, look.effects));
    if (!box) return;
    const own = { ...blank(box).pixels, left: box.left, top: box.top };
    await paint(own, layers, canvas);
    await drawOver(surface, { ...placedSurface(own), ...look, frame: canvas });
  } else await drawOver(surface, node);
}

// Effects need arrays of their own. The rest of a look is worked out a row at
// a time on the way to the surface.
async function drawOver(surface: Surface, layer: PixelLayer<Recoloring>): Promise<void> {
  const within = rectOf(placedSurface(surface));
  const { opacity, blend, mask, changes, effects, frame, turned } = layer;
  if (effects) {
    const drawn = await drawnLayer(layer, effects, within);
    if (drawn) await layOver(surface, drawn, { opacity, blend });
    return;
  }
  const placed = turned ? await rotatePixels(layer, turned, within) : layer;
  if (placed) await layOver(surface, placed, { opacity, blend, mask, changes }, frame);
}

/** The part of a layer in `within` with its changes, mask and `effects`, which
 * its opacity and blending come after. */
export async function drawnLayer(
  layer: PixelLayer<Recoloring>,
  effects: Effects,
  within: Rect,
): Promise<Placed<Float32Array> | undefined> {
  if (!lookBox({ ...layer, effects }, within)) return undefined;
  const { changes, mask, turned } = layer;
  const reads = readByLayer(within, effects);
  const part = turned ? await rotatePixels(layer, turned, reads) : cut(layer, reads);
  if (!part) return undefined;
  if (changes) await recolor(part, changes, layer.frame ?? rectOf(layer));
  return withEffects(part, effects, within, mask);
}

/** The box a layer is drawn in with its effects, where `within` shows it. */
export function lookBox({ effects, ...layer }: PixelLayer, within: Rect): Rect | undefined {
  const own = ownBox(layer);
  return effects ? clip(grow(own, effectReach(effects)), within) : own;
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
function ownBox(layer: PixelLayer<unknown> | TurnedLayer | PixelGradient): Rect {
  if (layer.kind === "gradient") return layer.box;
  return layer.kind === "turned" ? layer.turned.area : (layer.turned?.area ?? rectOf(layer));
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

/** Lays `count` pixels of `src`, from the value `from`, over those of `dst` at
 * the value `to`. */
type LayRow = (dst: Float32Array, to: number, src: Float32Array, from: number, count: number) => void;

// Each pixel blended with what is beneath it, as much as the backdrop shows,
// then laid source-over it at `opacity`. `plus-lighter` adds instead.
export function rowLayer(opacity: number, blend: BlendMode = "normal"): LayRow {
  const mix = SEPARABLE[blend];
  const add = blend === "plus-lighter";
  const normal = blend === "normal";
  const whole = new Float64Array(3);
  return (dst, start, src, first, count) => {
    for (let to = start, from = first; to < start + count * 4; to += 4, from += 4) {
      const as = (src[from + 3] / 255) * opacity;
      if (as === 0) continue;
      const ab = dst[to + 3] / 255;
      if (add) {
        const ao = Math.min(1, as + ab);
        for (let c = 0; c < 3; c++) dst[to + c] = Math.min(255, as * src[from + c] + ab * dst[to + c]) / ao;
        dst[to + 3] = ao * 255;
        continue;
      }
      // Over nothing, every mode shows the source alone.
      if (ab === 0 || (as === 1 && normal)) {
        dst[to] = src[from];
        dst[to + 1] = src[from + 1];
        dst[to + 2] = src[from + 2];
        dst[to + 3] = as * 255;
        continue;
      }
      const ao = as + ab * (1 - as);
      dst[to + 3] = ao * 255;
      if (normal) {
        const share = as / ao;
        dst[to] += (src[from] - dst[to]) * share;
        dst[to + 1] += (src[from + 1] - dst[to + 1]) * share;
        dst[to + 2] += (src[from + 2] - dst[to + 2]) * share;
        continue;
      }
      if (!mix) {
        nonSeparable(
          blend,
          dst[to] / 255,
          dst[to + 1] / 255,
          dst[to + 2] / 255,
          src[from] / 255,
          src[from + 1] / 255,
          src[from + 2] / 255,
          whole,
        );
      }
      for (let c = 0; c < 3; c++) {
        const backdrop = dst[to + c] / 255;
        const source = src[from + c] / 255;
        const mixed = mix ? mix(backdrop, source) : whole[c];
        const shown = (1 - ab) * source + ab * mixed;
        const premultiplied = as * shown + ab * backdrop * (1 - as);
        dst[to + c] = Math.min(1, Math.max(0, premultiplied / ao)) * 255;
      }
    }
  };
}

/** What is laid over a surface: `fill` puts what lies in `box` into a line, from
 * the column `left` of a row. */
interface Lines {
  box: Rect;
  fill: (line: Float32Array, left: number, row: number) => void;
}

/** A picture laid over the surface. It can be the surface itself: what lies
 * beneath a part it leaves clear then stays clear. */
function layOver(surface: Surface, picture: Placed, look: Look<Recoloring>, frame = rectOf(picture)): Promise<void> {
  const { pixels, x, y } = picture;
  const fill: Lines["fill"] = (line, left, row) => {
    const from = ((row - y) * pixels.width + (left - x)) * 4;
    toFloats(pixels.data.subarray(from, from + line.length), line);
  };
  return layLines(surface, { box: rectOf(picture), fill }, look, frame);
}

// A row at a time, each changed and masked on the way.
async function layLines(
  surface: Surface,
  { box, fill }: Lines,
  { opacity, blend, changes = [], mask }: Look<Recoloring>,
  frame: Rect,
): Promise<void> {
  const reach = clip(box, rectOf(placedSurface(surface)));
  if (!reach) return;
  const { width } = sizeOf(reach);
  const recolors = changes.map((change) => recolorFor(change, reach, frame));
  const shown = mask && (await maskCoverage(mask, reach));
  const lay = rowLayer(opacity, blend);
  const line = zeros(width * 4);
  const rows = Math.max(1, Math.floor(SLICE / width));
  for (let row = reach.top; row < reach.bottom; row++) {
    const down = row - reach.top;
    if (down > 0 && down % rows === 0) await handBack();
    fill(line, reach.left, row);
    for (const recolor of recolors) recolor(line, 0, down);
    if (shown) hide(line, 0, shown, down * width, width);
    lay(surface.data, ((row - surface.top) * surface.width + (reach.left - surface.left)) * 4, line, 0, width);
  }
}

/** Changes a picture's colors in place. */
export async function recolor(
  picture: Placed<Float32Array>,
  changes: readonly Recoloring[],
  frame: Rect,
): Promise<void> {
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
  picture?: Pixels<Channels>;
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
export async function maskCoverage(
  { picture, x, y, blur, opacity, place }: PixelMask,
  area: Rect,
): Promise<Float32Array> {
  const { width, height } = sizeOf(area);
  const rest = 255 * (1 - opacity);
  if (!picture) return zeros(width * height).fill(rest);
  const spread = blurReach(blur);
  const read = grow(area, even(spread));
  const across = read.right - read.left;
  const plane = zeros(across * (read.bottom - read.top));
  const { width: stride, data } = picture;
  const white = 255 * stepIn(data) ** 2;
  const shown = (pixel: number) => luminance(data, pixel) / white;
  const last = { x: stride - 1, y: picture.height - 1 };
  const inside = (value: number, end: number) => Math.min(end, Math.max(0, value));
  const point = place && pointIn(place);
  for (let row = read.top, at = 0; row < read.bottom; row++) {
    if (row > read.top && at % SLICE < across) await handBack();
    const line = inside(row - y, last.y) * stride;
    for (let column = read.left; column < read.right; column++, at++) {
      if (!point) {
        plane[at] = shown(line + inside(column - x, last.x));
        continue;
      }
      const lies = point(column + 0.5, row + 0.5);
      const u = inside(lies.x - x - 0.5, last.x);
      const v = inside(lies.y - y - 0.5, last.y);
      const [left, top] = [Math.floor(u), Math.floor(v)];
      const [right, upper, lower] = [Math.min(last.x, left + 1), top * stride, Math.min(last.y, top + 1) * stride];
      const above = lerp(shown(upper + left), shown(upper + right), u - left);
      const below = lerp(shown(lower + left), shown(lower + right), u - left);
      plane[at] = lerp(above, below, v - top);
    }
  }
  if (blur > 0) await soften(plane, across, read.bottom - read.top, blur);
  // In place: each value moves toward the start, past those already read.
  for (let row = 0, to = 0; row < height; row++) {
    let from = (row + spread) * across + spread;
    for (let column = 0; column < width; column++) plane[to++] = held(plane[from++] * opacity + rest);
  }
  return plane.subarray(0, width * height);
}

// A pixel's luminance in sRGB as SVG weighs it, times its alpha.
function luminance(data: Channels, pixel: number): number {
  const at = pixel * 4;
  return (0.2126 * data[at] + 0.7152 * data[at + 1] + 0.0722 * data[at + 2]) * data[at + 3];
}

/** Holds the alpha of `count` pixels, from the value `at`, to what a mask
 * shows. */
export function hide(data: Float32Array, at: number, shown: Float32Array, from: number, count: number): void {
  for (let i = 0; i < count; i++) data[at + i * 4 + 3] *= shown[from + i] / 255;
}

const held = (value: number) => Math.min(255, Math.max(0, value));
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

export function changeReach(change: ColorChange): number {
  if ("film" in change) return filmReach(change.film);
  if ("grading" in change && change.grading.detail && !change.grading.preview) return GRADING_REACH;
  return 0;
}

/** Each spatial pass samples the previous one. Add their read margins before
 * clipping a source, without expanding the visible alpha or its mask. */
export function readByLayer(within: Rect, effects?: Effects, changes?: readonly ColorChange[]): Rect {
  const base = effects ? grow(within, effectNeeds(effects)) : within;
  const margin = changes?.reduce((sum, change) => sum + changeReach(change), 0);
  return margin ? grow(base, even(margin)) : base;
}

// Where each effect draws a layer to show the part in `within`: over what the
// ones after it read, worked back from the shadow, which reads under its moved
// area.
function effectSpans(own: Rect, effects: Effects, within: Rect): { [Name in keyof Effects]?: Rect } {
  const { blur, innerGlow, stroke, outerGlow, shadow } = effects;
  const area = clip(grow(own, effectReach(effects)), within);
  if (!area) return {};
  const shadowReads = shadow
    ? union(area, grow(shift(area, -shadow.x, -shadow.y), even(blurReach(shadow.blur))))
    : area;
  const glowReads = grow(shadowReads, even(glowExtent(outerGlow)));
  const strokeReadsFrom = grow(glowReads, even(strokeReads(stroke)));
  // What the blurred layer covers, which the effects after it draw around.
  const base = grow(own, even(blurOut(blur)));
  const stroked = strokeOut(stroke);
  return {
    blur: blur && clip(grow(strokeReadsFrom, even(glowExtent(innerGlow))), base),
    innerGlow: innerGlow && clip(strokeReadsFrom, base),
    stroke: stroke && clip(glowReads, grow(base, even(stroked))),
    outerGlow: outerGlow && clip(shadowReads, grow(base, even(stroked + glowExtent(outerGlow)))),
    shadow: shadow && area,
  };
}

/** The pixels in the largest picture that a layer's effects draw of it. */
export const effectRoom = (own: Rect, effects: Effects, within: Rect): number =>
  Math.max(0, ...Object.values(effectSpans(own, effects, within)).map(pixelsIn));

// The layer with each effect in turn, and its mask after the blur: the part in
// `within`. They take turns with two pictures that both have room for the
// largest step, the layer's own where it does.
async function withEffects(
  layer: Placed<Float32Array>,
  effects: Effects,
  within: Rect,
  mask: PixelMask | undefined,
): Promise<Placed<Float32Array>> {
  const { blur, innerGlow, stroke, outerGlow, shadow } = effects;
  const spans = effectSpans(rectOf(layer), effects, within);
  const room = effectRoom(rectOf(layer), effects, within) * 4;
  let drawn = layer;
  let holds = layer.pixels.data;
  let spare: Float32Array | undefined;
  const step = async (
    span: Rect | undefined,
    draw: (from: Placed<Float32Array>, to: Placed<Float32Array>) => Promise<void>,
  ) => {
    if (!span) return;
    const into = spare ?? zeros(room);
    const to = blank(span, into);
    await borrowed(() => draw(drawn, to));
    spare = holds.length < room ? undefined : holds;
    [holds, drawn] = [into, to];
  };
  if (blur) await step(spans.blur, (from, to) => withBlur(from, blur, to));
  if (mask) {
    const { width, height, data } = drawn.pixels;
    await borrowed(async () => {
      const shown = await maskCoverage(mask, rectOf(drawn));
      for (let row = 0; row < height; row++) hide(data, row * width * 4, shown, row * width, width);
    });
  }
  if (innerGlow) await step(spans.innerGlow, (from, to) => withInnerGlow(from, innerGlow, to));
  if (stroke) await step(spans.stroke, (from, to) => withStroke(from, stroke, to));
  if (outerGlow) await step(spans.outerGlow, (from, to) => withOuterGlow(from, outerGlow, to));
  if (shadow) await step(spans.shadow, (from, to) => withShadow(from, shadow, to));
  return drawn;
}

// The layer's alpha over `field`, clear where the layer isn't.
const coverage = (layer: Placed<Float32Array>, field: Rect) => channelOver(layer, field, 3);

// One of the layer's channels over `field`, 0 where the layer isn't.
function channelOver(layer: Placed<Float32Array>, field: Rect, channel: number): Float32Array {
  const { width, height } = sizeOf(field);
  const values = zeros(width * height);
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
function pixelAt(layer: Placed<Float32Array>, x: number, y: number, out: Float32Array): void {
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
function over(top: Float32Array, bottom: Float32Array, to: Float32Array, at: number): void {
  const at1 = top[3] / 255;
  if (at1 === 1 || bottom[3] === 0) {
    to.set(top, at);
    return;
  }
  if (at1 === 0) {
    to.set(bottom, at);
    return;
  }
  const ab = (bottom[3] / 255) * (1 - at1);
  const ao = at1 + ab;
  for (let c = 0; c < 3; c++) to[at + c] = (top[c] * at1 + bottom[c] * ab) / ao;
  to[at + 3] = ao * 255;
}

// Each effect draws the layer with it over the box that `to` covers.

// The least blurred alpha that holds a color: half of one step in 255. Under
// it, the color would be one leftover of the sums divided by another.
const FAINT = 0.5;

// The layer's premultiplied pixels blurred, its own coverage kept or not. One
// channel is blurred at a time, so a large canvas holds two planes of them at
// once and not four.
//
// A kept blur to be mixed leaves at full coverage instead, or none where it
// holds no color, which tells the mix which pixels to leave alone.
async function withBlur(
  layer: Placed<Float32Array>,
  blur: NonNullable<Effects["blur"]>,
  to: Placed<Float32Array>,
): Promise<void> {
  const span = rectOf(to);
  const reach = even(blurReach(blur.radius));
  const field = clip(grow(span, reach), grow(rectOf(layer), reach)) ?? span;
  const { width, height } = sizeOf(field);
  const own = coverage(layer, field);
  const alpha = coverage(layer, field);
  await soften(alpha, width, height, blur.radius);
  const { width: across, data } = to.pixels;
  const keep = blur.edges === "keep";
  const mixes = mixesBlur(blur);
  for (let channel = 0; channel < 3; channel++) {
    await borrowed(async () => {
      const plain = channelOver(layer, field, channel);
      const plane = zeros(plain.length);
      for (let i = 0; i < plane.length; i++) plane[i] = (plain[i] * own[i]) / 255;
      await soften(plane, width, height, blur.radius);
      let next = channel;
      for (let y = span.top; y < span.bottom; y++) {
        if (y > span.top && next % (SLICE * 4) < across * 4) await handBack();
        let at = (y - field.top) * width + (span.left - field.left);
        for (let x = span.left; x < span.right; x++, at++, next += 4) {
          if (alpha[at] >= FAINT) data[next] = held((plane[at] / alpha[at]) * 255);
          else if (keep) data[next] = plain[at];
        }
      }
    });
  }
  for (let y = span.top, next = 3; y < span.bottom; y++) {
    let at = (y - field.top) * width + (span.left - field.left);
    for (let x = span.left; x < span.right; x++, at++, next += 4) {
      if (keep && !mixes) data[next] = own[at];
      else if (alpha[at] >= FAINT) data[next] = keep ? 255 : alpha[at];
    }
  }
  if (mixes) await mixInto(to, layer, blur);
}

// The blur in `to` mixed with the layer it blurred, written back into it. A
// soft one in normal blending is a share of each picture; any other is drawn
// over the layer in its mode. A kept one changes the layer's colors alone, so
// both are opaque while they blend.
async function mixInto(
  to: Placed<Float32Array>,
  layer: Placed<Float32Array>,
  blur: NonNullable<Effects["blur"]>,
): Promise<void> {
  const { edges, opacity = 1, blend = "normal" } = blur;
  const { width, height, data } = to.pixels;
  const span = rectOf(to);
  const own = coverage(layer, span);
  const under = zeros(data.length);
  for (let channel = 0; channel < 3; channel++) {
    await borrowed(async () => {
      const plain = channelOver(layer, span, channel);
      for (let i = 0; i < plain.length; i++) under[i * 4 + channel] = plain[i];
    });
  }
  const keep = edges === "keep";
  for (let i = 0; i < own.length; i++) under[i * 4 + 3] = keep && own[i] ? 255 : own[i];
  if (keep || blend !== "normal") {
    const surface = { width, height, left: span.left, top: span.top, data: under };
    await layOver(surface, to, { opacity, blend });
    data.set(under);
    if (keep) for (let i = 0; i < own.length; i++) data[i * 4 + 3] = own[i];
    return;
  }
  for (let i = 0; i < own.length; i++) {
    if (i > 0 && i % SLICE === 0) await handBack();
    const at = i * 4;
    const top = data[at + 3] * opacity;
    const rest = own[i] * (1 - opacity);
    const whole = top + rest;
    data[at + 3] = whole;
    if (whole === 0) continue;
    for (let c = 0; c < 3; c++) data[at + c] = (data[at + c] * top + under[at + c] * rest) / whole;
  }
}

// The stroke's band of coverage in its color, beneath the layer outside its
// edge and over it otherwise.
async function withStroke(
  layer: Placed<Float32Array>,
  stroke: NonNullable<Effects["stroke"]>,
  to: Placed<Float32Array>,
): Promise<void> {
  const span = rectOf(to);
  const field = grow(span, even(strokeReads(stroke)));
  const { width, height } = sizeOf(field);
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
  const ink = Float32Array.of(r, g, b, 0);
  const own = new Float32Array(4);
  const { width: across, data } = to.pixels;
  const under = stroke.position === "outside";
  let next = 0;
  for (let y = span.top; y < span.bottom; y++) {
    if (y > span.top && next % (SLICE * 4) < across * 4) await handBack();
    for (let x = span.left; x < span.right; x++, next += 4) {
      ink[3] = band[(y - field.top) * width + (x - field.left)];
      pixelAt(layer, x, y, own);
      if (under) over(own, ink, data, next);
      else over(ink, own, data, next);
    }
  }
}

// A coverage `from`, clear where `by` covers: SVG's `out` on two alphas.
function without(from: Float32Array, by: Float32Array): Float32Array {
  const out = zeros(from.length);
  for (let i = 0; i < from.length; i++) out[i] = (from[i] * (255 - by[i])) / 255;
  return out;
}

// The layer over its outer glow: its coverage grown and blurred, in the glow's
// color at its opacity.
async function withOuterGlow(layer: Placed<Float32Array>, glow: Glow, to: Placed<Float32Array>): Promise<void> {
  const field = grow(rectOf(to), even(glowExtent(glow)));
  const { width, height } = sizeOf(field);
  const { grow: spread, blur } = glowParts(glow);
  let soft = coverage(layer, field);
  if (spread) soft = await morph(soft, width, height, spread, true);
  await soften(soft, width, height, blur);
  await withLight(layer, glow, to, (x, y) => soft[(y - field.top) * width + (x - field.left)], false);
}

// An inner glow over the layer: the clear around its coverage grown and
// blurred, kept to that coverage, in the glow's color at its opacity. Past the
// field the clear is taken as none, which no pixel in the box reads.
async function withInnerGlow(layer: Placed<Float32Array>, glow: Glow, to: Placed<Float32Array>): Promise<void> {
  const field = grow(rectOf(to), even(glowExtent(glow)));
  const { width, height } = sizeOf(field);
  const { grow: spread, blur } = glowParts(glow);
  const alpha = coverage(layer, field);
  let soft = zeros(alpha.length);
  for (let i = 0; i < alpha.length; i++) soft[i] = 255 - alpha[i];
  if (spread) soft = await morph(soft, width, height, spread, true);
  await soften(soft, width, height, blur);
  const light = (x: number, y: number) => {
    const at = (y - field.top) * width + (x - field.left);
    return (soft[at] * alpha[at]) / 255;
  };
  await withLight(layer, glow, to, light, true);
}

// The layer and a light whose coverage `light` gives, from 0 to 255, in the
// glow's color at its opacity: over the layer, or beneath it.
async function withLight(
  layer: Placed<Float32Array>,
  glow: Glow,
  to: Placed<Float32Array>,
  light: (x: number, y: number) => number,
  above: boolean,
): Promise<void> {
  const [r, g, b] = rgbOf(glow.color);
  const ink = Float32Array.of(r, g, b, 0);
  const own = new Float32Array(4);
  const span = rectOf(to);
  const { width: across, data } = to.pixels;
  let next = 0;
  for (let y = span.top; y < span.bottom; y++) {
    if (y > span.top && next % (SLICE * 4) < across * 4) await handBack();
    for (let x = span.left; x < span.right; x++, next += 4) {
      ink[3] = light(x, y) * glow.opacity;
      pixelAt(layer, x, y, own);
      if (above) over(ink, own, data, next);
      else over(own, ink, data, next);
    }
  }
}

// The layer over its shadow: its coverage blurred, moved and in the shadow's
// color at its opacity.
async function withShadow(
  layer: Placed<Float32Array>,
  shadow: NonNullable<Effects["shadow"]>,
  to: Placed<Float32Array>,
): Promise<void> {
  const area = rectOf(to);
  const reach = blurReach(shadow.blur);
  const field = clip(grow(shift(area, -shadow.x, -shadow.y), even(reach)), grow(rectOf(layer), even(reach)));
  const { width, height } = field ? sizeOf(field) : { width: 0, height: 0 };
  const blurred = field ? coverage(layer, field) : zeros(0);
  await soften(blurred, width, height, shadow.blur);
  const [r, g, b] = rgbOf(shadow.color);
  const ink = Float32Array.of(r, g, b, 0);
  const own = new Float32Array(4);
  const { width: across, data } = to.pixels;
  let next = 0;
  for (let y = area.top; y < area.bottom; y++) {
    if (y > area.top && next % (SLICE * 4) < across * 4) await handBack();
    const row = y - shadow.y - (field?.top ?? 0);
    for (let x = area.left; x < area.right; x++, next += 4) {
      const column = x - shadow.x - (field?.left ?? 0);
      const inside = field && row >= 0 && row < height && column >= 0 && column < width;
      ink[3] = inside ? blurred[row * width + column] * shadow.opacity : 0;
      pixelAt(layer, x, y, own);
      over(own, ink, data, next);
    }
  }
}

// A coverage grown, or shrunk, by the largest, or smallest, value within
// `radius` pixels each way: a square, as SVG's feMorphology takes it, clear
// past the edges. Each line runs in time apart from the radius (van Herk and
// Gil-Werman).
async function morph(alpha: Float32Array, width: number, height: number, radius: number, grows: boolean) {
  const out = zeros(alpha.length);
  const longest = Math.max(width, height);
  const line = new Float32Array(longest);
  const result = new Float32Array(longest);
  const ahead = new Float32Array(longest + 2 * radius);
  const behind = new Float32Array(longest + 2 * radius);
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
  line: Float32Array,
  n: number,
  radius: number,
  grows: boolean,
  out: Float32Array,
  ahead: Float32Array,
  behind: Float32Array,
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

// Columns blurred side by side: a cache line of them, so each read is used
// whole.
const STRIP = 16;
const TRACE = 0.002;

// A plane blurred in place along each row, then each column, by the three
// box blurs, clear past its edges. The lines are copied out with that clear
// on both ends, as far as a box reads, so the blur itself never checks for
// an end.
//
// Taking values off a sum leaves a trace of them, on either side of 0. Where
// nothing is left it would count as coverage, or as less than none.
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
      for (let c = y * width + x, end = c + across; c < end; c++, at++) plane[c] = to[at] < TRACE ? 0 : to[at];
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
