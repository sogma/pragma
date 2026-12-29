import { rgbOf } from "./canvasColor.ts";

/** A color laid over the pixels past an oval at `amount` percent strength.
 * At `size` 100 the oval's middle line meets the frame's corners. Softness
 * sets the edge width on the same scale. Negative roundness squares the
 * oval off toward the frame, positive pulls it toward a circle. */
export interface Vignette {
  color: string;
  amount: number;
  size: number;
  softness: number;
  roundness?: number;
}

/** The box a vignette fills, in pixels from its element's top left corner. */
export interface VignetteFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The ends of a vignette's whole numbers. */
export const VIGNETTE_LIMITS = {
  amount: { min: 0, max: 100 },
  size: { min: 0, max: 100 },
  softness: { min: 1, max: 100 },
  roundness: { min: -100, max: 100 },
} as const;

const KEYS = ["amount", "size", "softness", "roundness"] as const;

export function parseVignette(text: string): Vignette | undefined {
  const found = /^\s*(#[0-9a-f]{6})\s+(\d+)\s+(\d+)\s+(\d+)(?:\s+(-?\d+))?\s*$/i.exec(text);
  if (!found) return undefined;
  const [amount, size, softness, roundness] = found.slice(2).map((each) => Number(each ?? 0));
  const vignette = { color: found[1].toLowerCase(), amount, size, softness, roundness };
  const within = KEYS.every((key) => {
    const { min, max } = VIGNETTE_LIMITS[key];
    return vignette[key] >= min && vignette[key] <= max;
  });
  return within ? plainVignette(vignette) : undefined;
}

export function formatVignette({ color, amount, size, softness, roundness }: Vignette): string {
  return `${color.toLowerCase()} ${amount} ${size} ${softness}${roundness ? ` ${roundness}` : ""}`;
}

/** The vignette without a roundness of 0, as a file is read. */
export function plainVignette({ roundness, ...vignette }: Vignette): Vignette {
  return roundness ? { ...vignette, roundness } : vignette;
}

// Where the oval's edge starts, before 0 for a wide one around a small size.
const edgeStart = ({ size, softness }: Vignette) => (size - softness / 2) / 100;

const eased = (t: number) => t * t * (3 - 2 * t);

// Both are 1 where `across` and `down` are, the squares of how far a point lies
// along each axis.
const ovalDistance = (across: number, down: number) => Math.sqrt((across + down) / 2);
const boxDistance = (across: number, down: number) => Math.sqrt(Math.sqrt(Math.sqrt((across ** 4 + down ** 4) / 2)));

/** How far a point lies from a frame's middle, in the shape a vignette's
 * roundness gives it. `across` and `down` are the squares of its shares of half
 * the frame's width and height. */
export function vignetteDistance(
  { roundness = 0 }: Vignette,
  across: number,
  down: number,
  { width, height }: Pick<VignetteFrame, "width" | "height">,
): number {
  const oval = ovalDistance(across, down);
  if (!roundness) return oval;
  const shorter = Math.min(width, height);
  const shape =
    roundness > 0
      ? ovalDistance(across * (width / shorter) ** 2, down * (height / shorter) ** 2)
      : boxDistance(across, down);
  return oval + ((shape - oval) * Math.abs(roundness)) / 100;
}

/** How much of a vignette's amount shows, 0 to 1, at `distance` from the
 * frame's center: 1 is a corner of an oval's frame. */
export function vignetteShare(vignette: Vignette, distance: number): number {
  const t = ((distance - edgeStart(vignette)) * 100) / vignette.softness;
  return eased(Math.min(1, Math.max(0, t)));
}

// The pictures' side in pixels: a multiple of 4, which their rows must be, and
// the largest whose distances fit a palette of 256.
const SIDE = 48;
const HEADER = 54;
const PIXELS = HEADER + 256 * 4;
const STEPS = 64;
const rounded = (value: number) => Number(value.toFixed(5));

// How far each pixel of a small bitmap lies from its middle: red, green and
// blue add up to 765 there and to 0 at a corner, finer than one of them could.
//
// Every vignette stretches the same pictures. A browser redraws an embedded SVG
// at its full size on each change, which takes seconds on a large canvas, and
// may paint a frame before a picture new to it has loaded.
function distancePicture(distance: (across: number, down: number) => number): string {
  const bytes = new Uint8Array(PIXELS + SIDE * SIDE);
  const header = new DataView(bytes.buffer);
  header.setUint16(0, 0x424d);
  header.setUint32(2, bytes.length, true);
  header.setUint32(10, PIXELS, true);
  header.setUint32(14, 40, true);
  header.setInt32(18, SIDE, true);
  header.setInt32(22, SIDE, true);
  header.setUint16(26, 1, true);
  header.setUint16(28, 8, true);
  const palette: number[] = [];
  const along = (i: number) => ((2 * i) / (SIDE - 1) - 1) ** 2;
  for (let i = 0; i < SIDE * SIDE; i++) {
    const sum = Math.round(765 * (1 - distance(along(i % SIDE), along(Math.floor(i / SIDE)))));
    if (!palette.includes(sum)) palette.push(sum);
    bytes[PIXELS + i] = palette.indexOf(sum);
  }
  palette.forEach((sum, entry) => {
    for (let channel = 0; channel < 3; channel++) {
      bytes[HEADER + entry * 4 + channel] = Math.min(255, Math.max(0, sum - 255 * channel));
    }
  });
  return `data:image/bmp;base64,${btoa(String.fromCharCode(...bytes))}`;
}

const OVAL = distancePicture(ovalDistance);
const BOX = distancePicture(boxDistance);

/** The filter steps that draw a vignette over `input`, whose coverage they
 * keep. Without a `frame` it is the element and all it paints, for a filter
 * whose `primitiveUnits` is `objectBoundingBox`. */
export function vignetteSteps(
  vignette: Vignette,
  input: string,
  { x, y, width, height }: VignetteFrame = { x: 0, y: 0, width: 1, height: 1 },
): string {
  const { amount, softness, roundness = 0 } = vignette;
  const start = edgeStart(vignette);
  const edge = softness / 100;
  const share = Math.abs(roundness) / 100;
  // The distance at a picture's corners: no farther than its oval needs, so a
  // small one is drawn as finely as a large one.
  const needed = (start + edge) * Math.SQRT2;
  const reach = Math.min(1, needed);
  const oval = { picture: OVAL, fit: "none", share: 1 - share, reach };
  // A square picture fitted to the shorter side is a circle in any frame, even
  // one whose size only the browser knows. It ends past the edge's own end.
  const shape =
    roundness > 0
      ? { picture: OVAL, fit: "xMidYMid meet", share, reach: needed / share }
      : { picture: BOX, fit: "none", share, reach };
  const shapes = [oval, shape].filter((each) => each.share > 0);
  const whole = shapes.reduce((sum, each) => sum + each.share * each.reach, 0);
  const around = `x="${x - width}" y="${y - height}" width="${3 * width}" height="${3 * height}"`;
  const images = shapes.map(({ picture, fit, reach }) => {
    // The middles of its outer pixels lie on the frame's edge. A stretched
    // picture is flat past them, and a browser may crop it to the frame first.
    const side = (reach * SIDE) / (SIDE - 1);
    const box = [x + ((1 - side) / 2) * width, y + ((1 - side) / 2) * height, side * width, side * height].map(rounded);
    return `<feImage href="${picture}" preserveAspectRatio="${fit}" x="${box[0]}" y="${box[1]}" width="${box[2]}" height="${box[3]}"/>`;
  });
  // Black past each picture, which a mix would otherwise leave out.
  const filled = `<feColorMatrix type="matrix" values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 0 1" ${around}`;
  const parts = shapes.map((each) => rounded((each.share * each.reach) / whole));
  const mixed =
    shapes.length === 1
      ? images[0]
      : `${images[0]}${filled} result="oval"/>${images[1]}${filled}/><feComposite in2="oval" operator="arithmetic" k1="0" k2="${parts[1]}" k3="${parts[0]}" k4="0"/>`;
  // Alpha runs from 0 where the edge starts to 1 where it ends.
  const slope = rounded(-whole / 3 / edge);
  const color = rgbOf(vignette.color).map((channel) => `0 0 0 0 ${rounded(channel / 255)}`);
  const matrix = `${color.join(" ")} ${slope} ${slope} ${slope} 0 ${rounded((whole - start) / edge)}`;
  const amounts = Array.from({ length: STEPS + 1 }, (_, i) => rounded((eased(i / STEPS) * amount) / 100));
  return [
    mixed,
    // Past the picture it still colors what the element paints out there.
    `<feColorMatrix type="matrix" values="${matrix}" ${around}/>`,
    `<feComponentTransfer><feFuncA type="table" tableValues="${amounts.join(" ")}"/></feComponentTransfer>`,
    `<feComposite in2="${input}" operator="atop"/>`,
  ].join("");
}
