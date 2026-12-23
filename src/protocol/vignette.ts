/** Black (`amount` below 0) or white (above) laid over the pixels past an
 * oval in a frame. At `size` 100 the oval's middle line meets the frame's
 * corners; `softness` is how wide its edge is on the same scale. */
export interface Vignette {
  amount: number;
  size: number;
  softness: number;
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
  amount: { min: -100, max: 100 },
  size: { min: 0, max: 100 },
  softness: { min: 1, max: 100 },
} as const;

const KEYS = ["amount", "size", "softness"] as const;

export function parseVignette(text: string): Vignette | undefined {
  const found = /^\s*(-?\d+)\s+(\d+)\s+(\d+)\s*$/.exec(text);
  if (!found) return undefined;
  // Adding 0 reads "-0" as 0, so it writes back as 0.
  const [amount, size, softness] = found.slice(1).map((each) => Number(each) + 0);
  const vignette = { amount, size, softness };
  const within = KEYS.every((key) => {
    const { min, max } = VIGNETTE_LIMITS[key];
    return vignette[key] >= min && vignette[key] <= max;
  });
  return within ? vignette : undefined;
}

export function formatVignette({ amount, size, softness }: Vignette): string {
  return `${amount} ${size} ${softness}`;
}

// Where the oval's edge starts, before 0 for a wide one around a small size.
const edgeStart = ({ size, softness }: Vignette) => (size - softness / 2) / 100;

const eased = (t: number) => t * t * (3 - 2 * t);

/** How much of a vignette's amount shows, 0 to 1, at `distance` from the
 * frame's center: 1 is a corner. */
export function vignetteShare(vignette: Vignette, distance: number): number {
  const t = ((distance - edgeStart(vignette)) * 100) / vignette.softness;
  return eased(Math.min(1, Math.max(0, t)));
}

// Straight runs between this many points stay within a byte of the eased
// edge.
const EDGE_STEPS = 16;
const rounded = (value: number) => Number(value.toFixed(5));

// The oval left clear, in a frame from 0 to 1. A browser may draw the
// picture at its own size and stretch it, so it has a large one.
function clearOval(vignette: Vignette): string {
  const start = edgeStart(vignette);
  const width = vignette.softness / 100;
  const end = start + width;
  const distances = Array.from({ length: EDGE_STEPS + 1 }, (_, i) => start + (width * i) / EDGE_STEPS);
  const stops = [...(start < 0 ? [0] : []), ...distances.filter((distance) => distance >= 0)].map(
    (distance) =>
      `<stop offset='${rounded(distance / end)}' stop-opacity='${rounded(1 - vignetteShare(vignette, distance))}'/>`,
  );
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='3000' height='3000' viewBox='-1 -1 3 3'><radialGradient id='g' gradientUnits='userSpaceOnUse' cx='.5' cy='.5' r='${rounded(end * Math.SQRT1_2)}'>${stops.join("")}</radialGradient><rect x='-1' y='-1' width='3' height='3' fill='url(#g)'/></svg>`;
  return `data:image/svg+xml,${svg.replace(/[<>#]/g, encodeURIComponent)}`;
}

/** The filter steps that draw a vignette over `input`, whose coverage they
 * keep. Without a `frame` it is the element and all it paints, for a filter
 * whose `primitiveUnits` is `objectBoundingBox`.
 *
 * The oval is cut out of a flat color rather than drawn as a dark ring, so
 * text reaching past the picture's edge is covered in full. */
export function vignetteSteps(
  vignette: Vignette,
  input: string,
  { x, y, width, height }: VignetteFrame = { x: 0, y: 0, width: 1, height: 1 },
): string {
  const color = vignette.amount < 0 ? "#000000" : "#ffffff";
  return [
    `<feImage href="${clearOval(vignette)}" preserveAspectRatio="none" x="${x - width}" y="${y - height}" width="${3 * width}" height="${3 * height}" result="clear"/>`,
    `<feFlood flood-color="${color}" flood-opacity="${Math.abs(vignette.amount) / 100}"/>`,
    '<feComposite in2="clear" operator="out"/>',
    `<feComposite in2="${input}" operator="atop"/>`,
  ].join("");
}
