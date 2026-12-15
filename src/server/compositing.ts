// A canvas's compositing math (docs/protocol.md's "Canvas layers"): W3C
// Compositing and Blending Level 1 and Filter Effects Level 1's filter
// functions on 8-bit sRGB pixels, as a browser draws the canvas file. It
// imports no image library, so an image processor only decodes the layers
// and encodes the result around it.
//
// Each step is rounded back to 8 bits, as a browser's compositor stores what
// it has drawn so far, so the two agree to a step or two of a channel.
import { type AdjustmentFilter, type BlendMode, filterMatrix } from "../protocol/canvasFile.ts";

/** Pixels as RGBA, 8 bits a channel, not premultiplied, row by row. */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8Array;
}

/** Pixels drawn with their top left corner at `x`, `y`. */
export interface PixelLayer {
  kind?: "image";
  pixels: Pixels;
  x: number;
  y: number;
  opacity: number;
  blend?: BlendMode;
}

/** Layers drawn as one picture first when `isolated`; otherwise each over
 * what lies beneath the group. */
export interface PixelGroup {
  kind: "group";
  isolated: boolean;
  opacity: number;
  blend?: BlendMode;
  layers: readonly PixelNode[];
}

/** What lies beneath it, up to its nearest isolated group, filtered, then
 * drawn over it as a layer of those pixels would be. */
export interface PixelAdjustment {
  kind: "adjustment";
  filter: AdjustmentFilter;
  /** In percent, or degrees for `hue-rotate`. */
  amount: number;
  opacity: number;
  blend?: BlendMode;
}

export type PixelNode = PixelLayer | PixelGroup | PixelAdjustment;

interface Surface extends Pixels {
  /** Where its top left corner sits in the canvas. */
  left: number;
  top: number;
}

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The layers, top first, drawn over transparency at `width` × `height`. */
export async function composite(width: number, height: number, layers: readonly PixelNode[]): Promise<Uint8Array> {
  const surface = { width, height, left: 0, top: 0, data: new Uint8Array(width * height * 4) };
  await paint(surface, layers);
  return surface.data;
}

// The math runs on the server's one thread, so a large canvas hands it back
// between slices of about this many pixels, and every other request still
// answers while it draws.
const SLICE = 1 << 20;
const handBack = () => new Promise<void>((resolve) => setImmediate(resolve));

async function paint(surface: Surface, layers: readonly PixelNode[]): Promise<void> {
  for (const node of layers.toReversed()) {
    if (node.opacity <= 0) continue;
    if (node.kind === "adjustment") {
      await adjust(surface, node);
      continue;
    }
    if (node.kind !== "group") {
      await blendOnto(surface, node.pixels, node.x, node.y, node.opacity, node.blend ?? "normal");
      continue;
    }
    if (!node.isolated) {
      await paint(surface, node.layers);
      continue;
    }
    // Only as large as what the group draws, within the surface.
    const reach = clip(boundsOf(node.layers), surfaceRect(surface));
    if (!reach) continue;
    const width = reach.right - reach.left;
    const height = reach.bottom - reach.top;
    const own = { width, height, left: reach.left, top: reach.top, data: new Uint8Array(width * height * 4) };
    await paint(own, node.layers);
    await blendOnto(surface, own, own.left, own.top, node.opacity, node.blend ?? "normal");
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
    const rect =
      node.kind === "group"
        ? boundsOf(node.layers)
        : { left: node.x, top: node.y, right: node.x + node.pixels.width, bottom: node.y + node.pixels.height };
    if (!rect) continue;
    bounds = bounds
      ? {
          left: Math.min(bounds.left, rect.left),
          top: Math.min(bounds.top, rect.top),
          right: Math.max(bounds.right, rect.right),
          bottom: Math.max(bounds.bottom, rect.bottom),
        }
      : rect;
  }
  return bounds;
}

function clip(rect: Rect | undefined, within: Rect): Rect | undefined {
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

// The surface's pixels filtered, their coverage kept, drawn over it in the
// adjustment's mode at its opacity: what lies beneath a part the surface
// leaves clear stays clear.
async function adjust(surface: Surface, node: PixelAdjustment): Promise<void> {
  const matrix = filterMatrix(node.filter, node.amount);
  const from = surface.data;
  const data = new Uint8Array(from.length);
  for (let at = 0; at < from.length; at += 4) {
    if (at > 0 && at % (SLICE * 4) === 0) await handBack();
    const alpha = from[at + 3];
    if (alpha === 0) continue;
    const r = UNIT[from[at]];
    const g = UNIT[from[at + 1]];
    const b = UNIT[from[at + 2]];
    for (let c = 0; c < 3; c++) {
      const [mr, mg, mb, add] = matrix[c];
      data[at + c] = Math.round(Math.min(1, Math.max(0, mr * r + mg * g + mb * b + add)) * 255);
    }
    data[at + 3] = alpha;
  }
  const filtered = { width: surface.width, height: surface.height, data };
  await blendOnto(surface, filtered, surface.left, surface.top, node.opacity, node.blend ?? "normal");
}
