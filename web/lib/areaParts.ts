// The area selected on a canvas, made of what each press added or took away.
// Every join draws all the parts again from their own shapes: joined from the
// outline of the last join, an edge would wear a little more each time. Undo
// keeps the parts too, including each soft stroke's own coverage.
import {
  type AreaBox,
  type AreaCoverage,
  type AreaPoint,
  type AreaShape,
  areaBox,
  coveredRows,
  movedArea,
  outlinesOf,
} from "../../src/protocol/canvasArea.ts";
import type { LayerSpot } from "../core/canvasLayerTree.ts";
import { SOFT_SIDE, softArea, traceCover } from "./areaOutline.ts";

/** Where the wand was pressed, and the layer it read there. */
export interface LayerPress extends AreaPoint {
  layer: LayerSpot;
}

export interface AreaPart {
  shape: AreaShape;
  /** Taken away from the parts before it, not added. */
  takes?: true;
  /** The wand's press for it, which another tolerance takes again. */
  press?: LayerPress;
  /** A thin stroke can fall between pixel centers when the parts are joined. */
  brushSize?: number;
}

/** Never changed once made, so one kept to come back to stays as it was. */
export interface SelectedArea {
  readonly parts: readonly AreaPart[];
  /** What the parts make together. */
  readonly shape: AreaShape;
}

// An outline around fewer pixels than this is noise, unless it is more than a
// small share of a part: a star or a small letter is no noise by itself.
const SPECK = 16;
const SPECK_SHARE = 1 / 32;
// The pixels parts are joined at; an area larger than this is joined coarser.
const MOST_CELLS = 24e6;

export function onePart(shape: AreaShape): SelectedArea {
  return { parts: [{ shape }], shape };
}

/** What counts as noise in or beside an area of so many pixels. */
export const speckIn = (pixels: number): number => Math.min(SPECK, pixels * SPECK_SHARE);

/** What counts as noise in all of the parts together. */
export function speckOf(parts: readonly AreaPart[]): number {
  return Math.min(SPECK, ...parts.map(({ shape }) => speckIn(pixelsIn(shape))));
}

function pixelsIn(shape: AreaShape): number {
  let twice = 0;
  for (const outline of outlinesOf(shape)) {
    let [x, y] = outline.slice(-2);
    for (let i = 0; i < outline.length; i += 2) {
      twice += x * outline[i + 1] - outline[i] * y;
      x = outline[i];
      y = outline[i + 1];
    }
  }
  return Math.abs(twice) / 2;
}

// Side by side counts: two parts that meet at an edge become one.
const touch = (one: AreaBox, other: AreaBox) =>
  one.x <= other.x + other.width &&
  other.x <= one.x + one.width &&
  one.y <= other.y + other.height &&
  other.y <= one.y + one.height;

const soft = (shape: AreaShape) => shape.kind === "outlines" && shape.coverage !== undefined;

/** `area` with `part` added or taken away; undefined once nothing is left. */
export function joined(area: SelectedArea | undefined, part: AreaPart): SelectedArea | undefined {
  if (!area) return part.takes ? undefined : { parts: [part], shape: part.shape };
  if (!touch(wholeBox(areaBox(area.shape)), wholeBox(areaBox(part.shape)))) {
    if (part.takes) return area;
    if (!soft(area.shape) && !soft(part.shape)) {
      const outlines = [...outlinesOf(area.shape), ...outlinesOf(part.shape)];
      return { parts: [...area.parts, part], shape: { kind: "outlines", outlines } };
    }
  }
  return selectionOf([...area.parts, part], area.shape.kind === "outlines" ? area.shape.coverage : undefined);
}

/** What the parts make together, joined in turn. */
export function selectionOf(parts: readonly AreaPart[], previous?: AreaCoverage): SelectedArea | undefined {
  if (parts.length < 2) return parts.length ? { parts, shape: parts[0].shape } : undefined;
  const shape = joinedShape(parts, previous);
  return shape && { parts, shape };
}

export function movedSelection(area: SelectedArea, by: AreaPoint): SelectedArea {
  if (by.x === 0 && by.y === 0) return area;
  const parts = area.parts.map(({ press, ...part }) => ({
    ...part,
    shape: movedArea(part.shape, by),
    ...(press && { press: { ...press, x: press.x + by.x, y: press.y + by.y } }),
  }));
  return { parts, shape: movedArea(area.shape, by) };
}

// The whole pixels a box reaches into.
function wholeBox({ x, y, width, height }: AreaBox): AreaBox {
  const [left, top] = [Math.floor(x), Math.floor(y)];
  return { x: left, y: top, width: Math.ceil(x + width) - left, height: Math.ceil(y + height) - top };
}

function joinedShape(parts: readonly AreaPart[], previous?: AreaCoverage): AreaShape | undefined {
  const faded = parts.some(({ shape }) => soft(shape));
  const boxes = parts.map(({ shape }) => wholeBox(areaBox(shape)));
  const added = boxes.filter((_, i) => !parts[i].takes);
  const left = Math.min(...added.map(({ x }) => x));
  const top = Math.min(...added.map(({ y }) => y));
  const across = Math.max(...added.map(({ x, width }) => x + width)) - left;
  const down = Math.max(...added.map(({ y, height }) => y + height)) - top;
  // Aim for four samples across the smallest brush without exceeding the
  // join's budget. Whole subdivisions keep pixel-aligned edges on the grid.
  const smallest = parts.reduce((size, part) => Math.min(size, part.brushSize ?? size), 4);
  const budget = Math.min(
    Math.sqrt(MOST_CELLS / (across * down)),
    faded ? SOFT_SIDE / Math.max(across, down) : Infinity,
  );
  const cell = budget < 1 ? Math.ceil(1 / budget) : 1 / Math.min(Math.ceil(4 / smallest), Math.floor(budget));
  const width = Math.ceil(across / cell);
  const height = Math.ceil(down / cell);
  const cover = new Uint8Array(width * height);
  parts.forEach(({ shape, takes }, i) => {
    const blend = soft(shape);
    // The cells its own box reaches into, so a small part of a large area
    // costs little.
    const from = {
      x: Math.max(0, Math.floor((boxes[i].x - left) / cell)),
      y: Math.max(0, Math.floor((boxes[i].y - top) / cell)),
    };
    const size = {
      width: Math.min(width, Math.ceil((boxes[i].x + boxes[i].width - left) / cell)) - from.x,
      height: Math.min(height, Math.ceil((boxes[i].y + boxes[i].height - top) / cell)) - from.y,
    };
    if (size.width <= 0 || size.height <= 0) return;
    const box = {
      x: left + from.x * cell,
      y: top + from.y * cell,
      width: size.width * cell,
      height: size.height * cell,
    };
    coveredRows(shape, box, size, (row, shares) => {
      const start = (from.y + row) * width + from.x;
      const whole = takes ? 0 : 255;
      const by = takes ? -255 : 255;
      for (let x = 0; x < size.width; x++) {
        const share = shares[x];
        if (share === 0) continue;
        // Most pixels are wholly in, and need no sum.
        if (share === 1) cover[start + x] = whole;
        else if (blend) {
          const old = cover[start + x];
          cover[start + x] = Math.round(old + (whole - old) * share);
        } else {
          const now = cover[start + x] + share * by;
          cover[start + x] = now <= 0 ? 0 : now >= 255 ? 255 : Math.round(now);
        }
      }
    });
  });
  if (faded) {
    return softArea(
      {
        box: { x: left, y: top, width: width * cell, height: height * cell },
        width,
        height,
        alpha: cover,
      },
      previous,
    );
  }
  const outlines = traceCover(cover, width, height, speckOf(parts) / (cell * cell));
  if (!outlines.length) return undefined;
  if (cell === 1 && left === 0 && top === 0) return { kind: "outlines", outlines };
  const placed = (at: number, i: number) => Math.round((at * cell + (i % 2 ? top : left)) * 100) / 100;
  return { kind: "outlines", outlines: outlines.map((outline) => outline.map(placed)) };
}
