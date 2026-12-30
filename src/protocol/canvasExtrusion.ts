// What gives a canvas layer depth, as its attributes hold it
// (docs/canvas.md's "Canvas layers"), and the mark that says what its
// snapshot was drawn from.
import type {
  CanvasImageLayer,
  CanvasLayer,
  CanvasObjectLayer,
  CanvasPictureLayer,
  CanvasShapeLayer,
  CanvasTextLayer,
} from "./canvasFile.ts";
import { gradientText } from "./canvasGradient.ts";
import {
  colorWords,
  type GroundShadow,
  lightInUse,
  markOf,
  type ObjectLight,
  type ObjectView,
  type OwnLight,
  readColors,
  shownGroundShadow,
  snapshotLighting,
  switchedOff,
  viewValue,
  wordsOf,
} from "./canvasObject.ts";
import { arrowheadWords, SHAPE_DEFAULTS, SHAPE_SETTINGS } from "./canvasShape.ts";
import { weightValue } from "./textWeight.ts";

/** How an edge is cut: `round` as a quarter circle, `flat` as a slope of 45
 * degrees. */
export const EXTRUSION_EDGES = ["round", "flat"] as const;
export type ExtrusionEdge = (typeof EXTRUSION_EDGES)[number];

/** In whole pixels but for the shine, in whole percent. */
export const EXTRUSION_LIMITS = {
  depth: { min: 1, max: 400 },
  bevel: { min: 0, max: 40 },
  shine: { min: 0, max: 100 },
} as const;

/** Where a snapshot lies, in whole pixels from the top left corner its layer
 * has when it is flat. Both have one middle, so a layer that is turned turns
 * its snapshot about the same point. */
export interface SnapshotBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A snapshot keeps the logical box when the PNG would exceed the
 * painted image limits. Hosts must agree on how many pixels to send. */
export function snapshotPixels({ width, height }: Pick<SnapshotBox, "width" | "height">) {
  const scale = Math.min(1, Math.sqrt(40_000_000 / (width * height)), 16_384 / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The flat layer is the solid's front, with its full `depth` behind it.
 * The canvas owns a PNG snapshot of the solid so a reader can draw it
 * without rendering 3D. */
export interface LayerExtrusion {
  depth: number;
  /** How wide its edges are cut, front and back. */
  bevel: number;
  edge: ExtrusionEdge;
  shine: number;
  /** Keep the original colors. A ground shadow still follows the light. */
  unlit?: boolean;
  /** The `#rrggbb` its sides have. Absent, they match the front. */
  depthColor?: string;
  /** The `#rrggbb` its bevel has, front and back. Absent, it shows the front's
   * colors, or on the back the sides' own. */
  bevelColor?: string;
  view: ObjectView;
  /** Used in place of the canvas's light, unless switched off. */
  light?: OwnLight;
  groundShadow?: GroundShadow;
  /** The snapshot's path as the file writes it, read from the canvas's folder. */
  snapshot: string;
  /** What the snapshot was drawn from, as an object's says it. */
  mark?: string;
  box: SnapshotBox;
  /** Switched off: its layer draws flat, its values kept. */
  hidden?: boolean;
}

/** The kinds of layer that take depth. */
export type SolidLayer = CanvasTextLayer | CanvasImageLayer | CanvasShapeLayer;
export type ExtrudedLayer = SolidLayer & { extrusion: LayerExtrusion };

/** Both the editor and a run use the light falling on the rotated layer. */
export function extrusionLook(layer: ExtrudedLayer, global?: ObjectLight) {
  const { depth, bevel, edge, shine, unlit, depthColor, bevelColor, view } = layer.extrusion;
  return {
    depth,
    bevel,
    edge,
    shine,
    unlit,
    depthColor,
    bevelColor,
    view,
    rotation: layer.rotation,
    light: lightInUse(layer.extrusion, global),
    groundShadow: shownGroundShadow(layer.extrusion),
    color: layer.kind === "text" ? layer.color : "#ffffff",
  };
}

/** An object or a layer given depth. */
export type SnapshotLayer = CanvasObjectLayer | ExtrudedLayer;

const WHOLE = /^\d+$/;
const INTEGER = /^-?\d+$/;

type Written = Pick<
  LayerExtrusion,
  "depth" | "bevel" | "edge" | "shine" | "depthColor" | "bevelColor" | "unlit" | "hidden"
>;

/** The colors come before `unlit`, and `hidden` always switches off the
 * whole effect, even when its light is off too. */
export function parseExtrusion(text: string): Written | undefined {
  const { words, off } = switchedOff(wordsOf(text));
  const [depth, bevel, edge, shine, ...colors] = words;
  if (!(EXTRUSION_EDGES as readonly string[]).includes(edge)) return undefined;
  const unlit = colors.at(-1) === "unlit";
  const own = readColors(unlit ? colors.slice(0, -1) : colors);
  if (!own) return undefined;
  const [depthColor, bevelColor] = own;
  const numbers = { depth: Number(depth), bevel: Number(bevel), shine: Number(shine) };
  for (const key of ["depth", "bevel", "shine"] as const) {
    const { min, max } = EXTRUSION_LIMITS[key];
    if (!WHOLE.test({ depth, bevel, shine }[key]) || numbers[key] < min || numbers[key] > max) return undefined;
  }
  return {
    ...numbers,
    edge: edge as ExtrusionEdge,
    ...(depthColor && { depthColor }),
    ...(bevelColor && { bevelColor }),
    ...(unlit && { unlit }),
    ...off,
  };
}

export function extrusionValue({ depth, bevel, edge, shine, depthColor, bevelColor, unlit, hidden }: Written): string {
  const form = [depth, bevel, edge, shine, ...colorWords(depthColor, bevelColor)].join(" ");
  return `${form}${unlit ? " unlit" : ""}${hidden ? " hidden" : ""}`;
}

/** `left top width height`. */
export function parseSnapshotBox(text: string): SnapshotBox | undefined {
  const words = wordsOf(text);
  if (words.length !== 4 || !words.every((word) => INTEGER.test(word))) return undefined;
  // Adding 0 reads "-0" as the 0 it is.
  const [left, top, width, height] = words.map((word) => Number(word) + 0);
  return width > 0 && height > 0 ? { left, top, width, height } : undefined;
}

export function snapshotBoxValue({ left, top, width, height }: SnapshotBox): string {
  return [left, top, width, height].join(" ");
}

/** The box of a snapshot that reaches `across` and `down` from the middle of a
 * flat layer of this size: grown to whole pixels, its middle kept. */
export function snapshotBox(
  flat: { width: number; height: number },
  { across, down }: { across: number; down: number },
): SnapshotBox {
  // A side as odd or even as the flat layer's leaves both middles in one place.
  const side = (length: number, reach: number) => {
    const whole = Math.max(1, Math.round(length));
    const wide = Math.max(1, Math.ceil(2 * reach - 1e-6));
    const size = wide + ((wide + whole) % 2);
    return { size, from: (whole - size) / 2 };
  };
  const [x, y] = [side(flat.width, across), side(flat.height, down)];
  return { left: x.from, top: y.from, width: x.size, height: y.size };
}

/** Whether a layer is of a kind that takes depth. */
export function takesExtrusion(layer: CanvasLayer): layer is SolidLayer {
  return layer.kind === undefined || layer.kind === "image" || layer.kind === "text" || layer.kind === "shape";
}

/** The extrusion a layer holds, switched on or off. */
export function extrusionOf(layer: CanvasLayer): LayerExtrusion | undefined {
  return takesExtrusion(layer) ? layer.extrusion : undefined;
}

/** The extrusion a layer is drawn with: none for one switched off. */
export function shownExtrusion(layer: CanvasLayer): LayerExtrusion | undefined {
  const extrusion = extrusionOf(layer);
  return extrusion?.hidden ? undefined : extrusion;
}

export function drawsSnapshot(layer: CanvasLayer): layer is SnapshotLayer {
  return layer.kind === "object" || shownExtrusion(layer) !== undefined;
}

/** What holds a layer's snapshot and the mark that goes with it: an object, or
 * an extrusion, one switched off too. */
export function snapshotOf(layer: CanvasLayer): Pick<LayerExtrusion, "snapshot" | "mark"> | undefined {
  return layer.kind === "object" ? layer : extrusionOf(layer);
}

/** The size of the flat layer a snapshot in this box is of. */
export function flatSize({ left, top, width, height }: SnapshotBox): { width: number; height: number } {
  return { width: width + 2 * left, height: height + 2 * top };
}

/** The paths of the files these layers' extrusions are drawn from, as the
 * canvas's file writes them: an image's own, and the font a text names. */
export function extrudedPaths(layers: readonly CanvasLayer[]): string[] {
  return layers.flatMap((layer) => {
    if (layer.kind === "group") return extrudedPaths(layer.layers);
    if (!takesExtrusion(layer) || !layer.extrusion || layer.kind === "shape") return [];
    return (layer.kind === "text" ? layer.font : layer.src) ?? [];
  });
}

/** Whether the canvas's light can fall on a layer: an object, or one that
 * holds an extrusion, switched off or not. */
export function takesLight(layer: CanvasLayer): boolean {
  return layer.kind === "object" || extrusionOf(layer) !== undefined;
}

/** Whether a layer draws a picture file of its own or a snapshot. */
export function drawsPicture(layer: CanvasLayer): layer is CanvasPictureLayer {
  return layer.kind === undefined || layer.kind === "image" || drawsSnapshot(layer);
}

/** The path of the picture a layer draws, as the file writes it. */
export function pictureSrc(layer: CanvasPictureLayer): string {
  if (layer.kind === "object") return layer.snapshot;
  if (layer.kind === "text" || layer.kind === "shape") return layer.extrusion.snapshot;
  return shownExtrusion(layer)?.snapshot ?? layer.src;
}

/** These settings and the layer's rotation travel with a shape's snapshot. */
export const SHAPE_SOLID_FIELDS = [
  "shape",
  "width",
  "height",
  "color",
  "gradient",
  "stroke",
  ...new Set(Object.values(SHAPE_SETTINGS).flat()),
] as const;

/** What the solid shows apart from its dimensions. The fill under a gradient
 * and a disabled stroke stay out of both the mesh key and the snapshot mark. */
export function shapeAppearance(layer: CanvasShapeLayer): string {
  const { shape, color, gradient, stroke } = layer;
  const settings = SHAPE_SETTINGS[shape].map((key) =>
    key === "arrowheads" ? arrowheadWords(layer[key] ?? SHAPE_DEFAULTS[key]) : (layer[key] ?? SHAPE_DEFAULTS[key]),
  );
  const outline = stroke && !stroke.hidden ? [stroke.width, stroke.color, stroke.position] : undefined;
  return JSON.stringify([shape, ...settings, gradient ? gradientText(gradient) : color, outline]);
}

/** What a snapshot was drawn from: its layer as it is flat, how it is made
 * solid and how it is lit on a canvas lit by `global`. `flat` is the size an
 * image is drawn at. `contents` is a digest of the image's file, or names what
 * a text is set in: a digest of its font's file, or an installed family. */
export function extrusionMark(
  layer: ExtrudedLayer,
  flat: { width: number; height: number } | undefined,
  global: ObjectLight | undefined,
  contents: string,
): string {
  const { extrusion } = layer;
  const { light, shadow, rotation } = snapshotLighting(extrusion, global, layer.rotation);
  const { width = 0, height = 0 } = flat ?? {};
  const heavy = layer.kind === "text" ? weightValue(layer) : undefined;
  const drawn =
    layer.kind === "text"
      ? [
          JSON.stringify(layer.text),
          layer.size,
          layer.lineHeight,
          layer.tracking ?? 0,
          layer.width ?? "",
          layer.color,
          layer.align,
          // Left out at the default, so a text that sets none keeps the mark
          // its snapshot has.
          ...(heavy === undefined ? [] : [heavy]),
        ]
      : layer.kind === "shape"
        ? [layer.width, layer.height, shapeAppearance(layer)]
        : [width, height];
  return markOf([
    layer.kind ?? "image",
    contents,
    ...drawn,
    "depth-behind",
    extrusionValue({ ...extrusion, shine: extrusion.unlit ? 0 : extrusion.shine, hidden: undefined }),
    viewValue(extrusion.view),
    light,
    shadow,
    rotation,
  ]);
}
