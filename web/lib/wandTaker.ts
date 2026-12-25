// The Magic wand on the picture of a layer: where it is pressed, what it
// would select while its tolerance moves, and what it selects in the end. It
// runs in a worker (wand.worker.ts), so nothing here may touch the page.
import { type AreaOutline, type AreaShape, areaBox, coveredRows, outlinesOf } from "../../src/protocol/canvasArea.ts";
import { traceCover } from "./areaOutline.ts";
import {
  type AreaPart,
  joined,
  type LayerPress,
  type SelectedArea,
  selectionOf,
  speckIn,
  speckOf,
} from "./areaParts.ts";
import {
  edgeOf,
  flood,
  fullCover,
  levelOf,
  type Pixels,
  pressedPixels,
  readPixels,
  regionAt,
  type WandFlood,
} from "./wand.ts";

export interface WandPress {
  /** In canvas pixels. */
  at: LayerPress;
  /** What the press joins, and whether it takes from it. */
  parts: readonly AreaPart[];
  takes: boolean;
}

export interface WandLook {
  /** 0 to 100. */
  tolerance: number;
  /** Only what touches the pressed pixel, not its color anywhere else. */
  connected: boolean;
}

export interface WandPictures {
  /** What is flooded: the whole picture, small enough to follow a drag. */
  copy: Pixels;
  /** The picture at full size, where the copy is smaller. */
  full?: Pixels;
  /** The canvas's own size. */
  width: number;
  height: number;
}

export interface WandTaker {
  press(press: WandPress): void;
  /** What would be selected, fast enough to follow a drag. */
  show(look: WandLook): AreaShape | undefined;
  take(look: WandLook): SelectedArea | undefined;
}

// The edge pixels a drag still finishes. Past them the line runs a pixel or
// two short of its edge until the button is let go.
const LIVE = 6000;

export function createWandTaker({ copy, full, width, height }: WandPictures): WandTaker {
  const picture = readPixels(copy);
  const canvas = { x: 0, y: 0, width, height };
  let found: WandFlood | undefined;
  let pressed: WandPress = { at: { x: 0, y: 0, layer: { at: [] } }, parts: [], takes: false };
  let base: SelectedArea | undefined;
  // What the press joins, on the copy's pixels: none where it reaches past
  // the canvas, which the copy doesn't hold.
  let under: { cover: Uint8Array; speck: number } | undefined;

  const outlinesIn = (cover: Uint8Array, of: Pixels, speck: number): AreaOutline[] => {
    const across = width / of.width;
    const down = height / of.height;
    const outlines = traceCover(cover, of.width, of.height, speck / (across * down));
    if (across === 1 && down === 1) return outlines;
    return outlines.map((outline) => outline.map((at, i) => Math.round(at * (i % 2 ? down : across) * 100) / 100));
  };
  const shapeOf = (outlines: AreaOutline[]): AreaShape | undefined =>
    outlines.length ? { kind: "outlines", outlines } : undefined;
  /** How many canvas pixels each of the copy's stands for. */
  const each = (width * height) / (copy.width * copy.height);

  function region(look: WandLook) {
    if (!found) return undefined;
    const level = levelOf(look.tolerance);
    const cover = regionAt(picture, found, level, look.connected);
    return { cover, level, speck: speckIn(pressedPixels(found, level) * each) };
  }

  function readUnder(): typeof under {
    if (!base) return undefined;
    const box = areaBox(base.shape);
    if (box.x < 0 || box.y < 0 || box.x + box.width > width || box.y + box.height > height) return undefined;
    const cover = new Uint8Array(copy.width * copy.height);
    coveredRows(base.shape, canvas, copy, (row, shares) => {
      for (let x = 0; x < copy.width; x++) cover[row * copy.width + x] = Math.round(shares[x] * 255);
    });
    return { cover, speck: speckOf(base.parts) };
  }

  return {
    press(press) {
      pressed = press;
      const pixel = (at: number, scale: number, count: number) =>
        Math.min(count - 1, Math.max(0, Math.floor((at * count) / scale)));
      found = flood(
        picture,
        pixel(press.at.y, height, copy.height) * copy.width + pixel(press.at.x, width, copy.width),
      );
      base = selectionOf(press.parts);
      under = readUnder();
    },
    show(look) {
      const taken = region(look);
      if (!taken) return base?.shape;
      const cover = edgeOf(picture, taken.cover, taken.level, LIVE)?.cover ?? taken.cover;
      if (!base) return shapeOf(outlinesIn(cover, copy, taken.speck));
      // Both lines, each on its own.
      if (!under) return shapeOf([...outlinesOf(base.shape), ...outlinesIn(cover, copy, taken.speck)]);
      const by = pressed.takes ? -1 : 1;
      for (let i = 0; i < cover.length; i++) {
        cover[i] = Math.min(255, Math.max(0, under.cover[i] + by * cover[i]));
      }
      return shapeOf(outlinesIn(cover, copy, Math.min(under.speck, taken.speck)));
    },
    take(look) {
      const taken = region(look);
      const edge = taken && edgeOf(picture, taken.cover, taken.level);
      if (!edge) return base;
      const cover = full ? fullCover(full, copy, edge) : edge.cover;
      const shape = shapeOf(outlinesIn(cover, full ?? copy, taken.speck));
      if (!shape) return base;
      return joined(base, { shape, press: pressed.at, ...(pressed.takes && { takes: true }) });
    },
  };
}
