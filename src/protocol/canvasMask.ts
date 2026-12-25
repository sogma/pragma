// A layer's mask (docs/protocol.md's "Canvas layers"): what its attributes
// say, and the SVG `<mask>` they derive.
//
// A browser draws one alike for every kind of layer only from two boxes
// inside the layer's element. The outer one undoes the layer's turn and takes
// the mask in the canvas's own pixels; the inner one turns back and draws the
// layer. CSS masks an element after it filters it, so the layer's effects
// stay outside, on the element itself, and follow the masked edge.
import { shortDigest } from "./canonical.ts";
import { rotatePoint } from "./canvasTransform.ts";

/** A picture that says how much of its layer shows: white all of it, black
 * none. It has a place of its own on the canvas, whether or not it moves
 * with its layer, and past its edges it runs on as its outermost pixels. */
export interface LayerMask {
  /** The picture's path as the file writes it, read from the canvas's folder
   * as an image's is. */
  src: string;
  /** The box the picture fills, in whole canvas pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Clockwise degrees around the box's center. Absent is 0. */
  rotation?: number;
  /** How far its edges are spread, in whole pixels: twice a Gaussian's
   * standard deviation. Absent is 0. */
  softness?: number;
  /** How much it hides, 0 to 1. Absent is 1. */
  opacity?: number;
  /** An editor moves it apart from its layer. It changes no pixel. */
  unlinked?: boolean;
  /** Switched off: the whole layer shows, its values kept. */
  hidden?: boolean;
}

export const MASK_LIMITS = { softness: 250 } as const;

export const MASK_ATTRIBUTES = [
  "data-mask",
  "data-mask-box",
  "data-mask-softness",
  "data-mask-opacity",
  "data-mask-link",
  "data-mask-visibility",
] as const;

type MaskAttribute = (typeof MASK_ATTRIBUTES)[number];

/** A mask the canvas's flattened image draws. */
export const shownMask = (layer: { mask?: LayerMask }): LayerMask | undefined =>
  layer.mask?.hidden ? undefined : layer.mask;

/** How a mask's softness blurs it, as a Gaussian's standard deviation. */
export const maskBlur = (mask: Pick<LayerMask, "softness">): number => (mask.softness ?? 0) / 2;

const WHOLE = /^-?\d+$/;
const DECIMAL = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

/** A layer's mask as its attributes write it, or the attribute that can't be
 * read. */
export function readMask(value: (name: MaskAttribute) => string | undefined): {
  mask?: LayerMask;
  problem?: MaskAttribute;
} {
  const src = value("data-mask")?.trim();
  if (src === undefined) {
    const stray = MASK_ATTRIBUTES.find((name) => value(name) !== undefined);
    return stray ? { problem: stray } : {};
  }
  if (src === "") return { problem: "data-mask" };
  const words = value("data-mask-box")?.trim().split(/\s+/) ?? [];
  const [x, y, width, height, rotation = 0] = words.map(Number);
  const boxed = words.length === 4 || (words.length === 5 && DECIMAL.test(words[4]) && rotation < 360);
  if (!boxed || !words.slice(0, 4).every((word) => WHOLE.test(word) && Number.isSafeInteger(Number(word)))) {
    return { problem: "data-mask-box" };
  }
  if (width < 1 || height < 1) return { problem: "data-mask-box" };
  const softness = (value("data-mask-softness") ?? "0").trim();
  if (!/^\d+$/.test(softness) || Number(softness) > MASK_LIMITS.softness) return { problem: "data-mask-softness" };
  const opacity = (value("data-mask-opacity") ?? "1").trim();
  if (!DECIMAL.test(opacity) || Number(opacity) > 1) return { problem: "data-mask-opacity" };
  const link = (value("data-mask-link") ?? "linked").trim();
  if (link !== "linked" && link !== "unlinked") return { problem: "data-mask-link" };
  const visibility = (value("data-mask-visibility") ?? "visible").trim();
  if (visibility !== "visible" && visibility !== "hidden") return { problem: "data-mask-visibility" };
  return {
    mask: {
      src,
      x,
      y,
      width,
      height,
      ...(rotation ? { rotation } : {}),
      ...(Number(softness) ? { softness: Number(softness) } : {}),
      ...(Number(opacity) === 1 ? {} : { opacity: Number(opacity) }),
      ...(link === "unlinked" ? { unlinked: true } : {}),
      ...(visibility === "hidden" ? { hidden: true } : {}),
    },
  };
}

/** Each attribute a mask writes, none for one at its default. */
export function maskValues(mask: LayerMask | undefined): Record<MaskAttribute, string | undefined> {
  const { softness, opacity = 1 } = mask ?? {};
  return {
    "data-mask": mask?.src,
    "data-mask-box":
      mask && [mask.x, mask.y, mask.width, mask.height, ...(mask.rotation ? [number(mask.rotation)] : [])].join(" "),
    "data-mask-softness": softness ? String(softness) : undefined,
    "data-mask-opacity": opacity === 1 ? undefined : number(opacity),
    "data-mask-link": mask?.unlinked ? "unlinked" : undefined,
    "data-mask-visibility": mask?.hidden ? "hidden" : undefined,
  };
}

/** The mask moved on the canvas by whole pixels. */
export const movedMask = (mask: LayerMask, by: { x: number; y: number }): LayerMask => ({
  ...mask,
  x: mask.x + by.x,
  y: mask.y + by.y,
});

interface Size {
  width: number;
  height: number;
}

interface Edges {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const grown = (area: Edges, by: number): Edges => ({
  left: area.left - by,
  top: area.top - by,
  right: area.right + by,
  bottom: area.bottom + by,
});

/** How far past `area` each side of a mask's box falls short, in the box's
 * own unturned frame: 0 where the picture covers it. */
function shortfall(mask: LayerMask, area: Edges): Edges {
  const center = { x: mask.x + mask.width / 2, y: mask.y + mask.height / 2 };
  const corners = [
    { x: area.left, y: area.top },
    { x: area.right, y: area.top },
    { x: area.left, y: area.bottom },
    { x: area.right, y: area.bottom },
  ].map((corner) => rotatePoint(corner, center, -(mask.rotation ?? 0)));
  const xs = corners.map(({ x }) => x);
  const ys = corners.map(({ y }) => y);
  const past = (n: number) => Math.max(0, Math.ceil(n - 1e-6));
  return {
    left: past(mask.x - Math.min(...xs)),
    top: past(mask.y - Math.min(...ys)),
    right: past(Math.max(...xs) - mask.x - mask.width),
    bottom: past(Math.max(...ys) - mask.y - mask.height),
  };
}

// How far a picture's edge pixels run on: half of one stretched, which a
// browser samples as that pixel alone. A long stretch of a wide picture loses
// whole pixels to 32-bit floats, so each piece starts well inside the picture
// drawn over it, and reaches no further than what shows.
const EDGE = 0.5;
const overlap = (length: number) => Math.min(length, Math.max(2, Math.ceil(length / 32)));

function edgePieces(pictureId: string, mask: LayerMask, short: Edges): string {
  const { x, y, width, height } = mask;
  const [lapX, lapY] = [overlap(width), overlap(height)];
  const columns = [
    { at: x - short.left, length: short.left + lapX, from: 0, take: EDGE, drawn: short.left > 0 },
    { at: x, length: width, from: 0, take: width, drawn: true },
    { at: x + width - lapX, length: short.right + lapX, from: width - EDGE, take: EDGE, drawn: short.right > 0 },
  ];
  const rows = [
    { at: y - short.top, length: short.top + lapY, from: 0, take: EDGE, drawn: short.top > 0 },
    { at: y, length: height, from: 0, take: height, drawn: true },
    { at: y + height - lapY, length: short.bottom + lapY, from: height - EDGE, take: EDGE, drawn: short.bottom > 0 },
  ];
  // Corners first: a side's piece overlaps the corners beside it.
  return [
    [0, 0],
    [2, 0],
    [0, 2],
    [2, 2],
    [1, 0],
    [1, 2],
    [0, 1],
    [2, 1],
  ]
    .flatMap(([column, row]) => {
      const [across, down] = [columns[column], rows[row]];
      if (!across.drawn || !down.drawn) return [];
      const view = [across.from, down.from, across.take, down.take].join(" ");
      return `<svg x="${across.at}" y="${down.at}" width="${across.length}" height="${down.length}" viewBox="${view}" preserveAspectRatio="none"><use href="#${pictureId}"/></svg>`;
    })
    .join("");
}

/** A mask as its layer's element draws it. */
export interface DrawnMask {
  /** What the layer's CSS `mask` names. */
  id: string;
  /** The elements the filters block holds for it, by their ids: its picture,
   * which masks of one picture and size share, then its own. */
  parts: readonly (readonly [id: string, html: string])[];
  /** How far the outer box is padded, in pixels, so that it holds all of the
   * canvas: a browser clips a masked element to its own box. */
  padding: number;
}

/** What a mask draws from: the picture's URL, none for one that isn't there,
 * which hides the layer; and what the mask's id is made from, so two masks on
 * one page never share one. */
export interface MaskPicture {
  url?: string;
  key: string;
}

/** The part of a canvas that shows, from its own corner where none is given. */
export interface ShownArea extends Size {
  x?: number;
  y?: number;
}

/** A mask as an SVG `<mask>` for an element whose own top left corner is at
 * `at` on a canvas that shows `area`. `reach` is how far past it the effects
 * around the layer read it. An element that fills the area already, given no
 * corner, takes no padding. */
export function drawMask(
  mask: LayerMask,
  picture: MaskPicture,
  area: ShownArea,
  reach: number,
  at?: { x: number; y: number },
): DrawnMask {
  const { x: left = 0, y: top = 0, width, height } = area;
  const edges = { left, top, right: left + width, bottom: top + height };
  const padding = at
    ? Math.ceil(Math.max(0, at.x - left, at.y - top, edges.right - at.x, edges.bottom - at.y)) + reach
    : 0;
  const deviation = maskBlur(mask);
  const id = `mask-${shortDigest([picture.key, { ...mask, unlinked: undefined }, area, reach, at])}`;
  const pictureId = `mask-${shortDigest([picture.key, mask.width, mask.height])}-picture`;
  const shown = grown(edges, reach);
  const read = grown(shown, Math.ceil(deviation * 3));
  const box = (area: Edges, by = { x: 0, y: 0 }) =>
    `x="${number(area.left + by.x)}" y="${number(area.top + by.y)}" width="${number(area.right - area.left)}" height="${number(area.bottom - area.top)}"`;
  const move = at ? { x: padding - at.x, y: padding - at.y } : { x: -left, y: -top };

  const href = picture.url === undefined ? "" : ` href="${escapeAttribute(picture.url)}"`;
  const parts: [string, string][] = [
    [
      pictureId,
      `<image id="${pictureId}"${href} width="${mask.width}" height="${mask.height}" preserveAspectRatio="none"/>`,
    ],
  ];
  // The region is what shows and what the blur reads around it, and no more:
  // a browser may draw nothing for one much larger.
  if (deviation) {
    parts.push([
      `${id}-soft`,
      `<filter id="${id}-soft" filterUnits="userSpaceOnUse" ${box(read)} color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${deviation}"/></filter>`,
    ]);
  }
  const center = `${number(mask.x + mask.width / 2)} ${number(mask.y + mask.height / 2)}`;
  const turn = mask.rotation ? ` transform="rotate(${number(mask.rotation)} ${center})"` : "";
  const pieces = edgePieces(pictureId, mask, shortfall(mask, read));
  const whole = `<g${turn}>${pieces}<use href="#${pictureId}" x="${mask.x}" y="${mask.y}"/></g>`;
  const soft = deviation ? `<g filter="url(#${id}-soft)">${whole}</g>` : whole;
  const placed = move.x || move.y ? `<g transform="translate(${move.x} ${move.y})">${soft}</g>` : soft;
  const { opacity = 1 } = mask;
  const rest = opacity < 1 ? `<rect ${box(shown, move)} fill="#ffffff" fill-opacity="${number(1 - opacity)}"/>` : "";
  parts.push([id, `<mask id="${id}" maskUnits="userSpaceOnUse" ${box(shown, move)}>${placed}${rest}</mask>`]);
  return { id, parts, padding };
}

function number(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

function escapeAttribute(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
