// The images a canvas exports as and a Flow saves, each type named as its media
// type is, and how each is encoded. The export dialog offers these and writes
// them into the address it asks the host for; the host reads them back here.
import { WEBP_MAX_EDGE } from "./canvasCopies.ts";

// A Flow saves an image it receives. Only a canvas export has the unrounded
// pixels of the stack.
export const SAVE_IMAGE_FORMATS = ["png", "jpeg", "webp"] as const;
export type SaveImageFormat = (typeof SAVE_IMAGE_FORMATS)[number];

export const isSaveImageFormat = (value: unknown): value is SaveImageFormat =>
  (SAVE_IMAGE_FORMATS as readonly unknown[]).includes(value);

export const CANVAS_EXPORTS = [...SAVE_IMAGE_FORMATS, "exr"] as const;
export type CanvasExport = (typeof CANVAS_EXPORTS)[number];

export const isCanvasExport = (value: unknown): value is CanvasExport =>
  (CANVAS_EXPORTS as readonly unknown[]).includes(value);

/** A type as a control names it, what a menu says beside it, and the extension
 * its files take. */
export const EXPORT_TYPES: Record<CanvasExport, { label: string; detail?: string; extension: string }> = {
  png: { label: "PNG", extension: ".png" },
  jpeg: { label: "JPEG", detail: "transparent areas turn white", extension: ".jpg" },
  webp: { label: "WebP", extension: ".webp" },
  exr: { label: "OpenEXR", extension: ".exr" },
};

/** Bits per channel, default first. OpenEXR stores floating-point values. */
export const EXPORT_DEPTHS = { png: [8, 16], exr: [16, 32] } as const;

/** What a quality runs between, and the one an export starts at. */
export const EXPORT_QUALITY = { min: 1, max: 100, start: 90 } as const;

/** Whether a type loses detail for a smaller file, by a quality. */
export const takesQuality = (type: CanvasExport): boolean => type === "jpeg" || type === "webp";
/** Whether a type can hold transparency. */
export const holdsTransparency = (type: CanvasExport): boolean => type !== "jpeg";

export interface CanvasExportSettings {
  type: CanvasExport;
  depth?: 8 | 16 | 32;
  /** Only for a type that takes one. */
  quality?: number;
  /** Lays the picture over white and leaves out its alpha channel. Only for
   * a type that holds transparency: a JPEG is always so. */
  opaque?: boolean;
  /** Cuts the picture to what shows of it, else it has the canvas's size. Only
   * for the export of one layer. */
  trimmed?: boolean;
}

/** The settings as the picture's address carries them. Equal settings write
 * the same text. */
export function canvasExportQuery({ type, depth, quality, opaque, trimmed }: CanvasExportSettings): string {
  let query = `as=${type}`;
  if (depth !== undefined) query += `&depth=${depth}`;
  if (quality !== undefined) query += `&quality=${quality}`;
  if (opaque) query += "&opaque=1";
  if (trimmed) query += "&trim=1";
  return query;
}

/** The settings an address asks for, a plain PNG where it names none, or
 * undefined where they aren't ones an export offers. */
export function readCanvasExport(query: {
  as?: string;
  depth?: string;
  quality?: string;
  opaque?: string;
  trim?: string;
}): CanvasExportSettings | undefined {
  const { as: type = "png", depth, quality, opaque, trim } = query;
  if (!isCanvasExport(type)) return undefined;
  const settings: CanvasExportSettings = { type };
  if (depth !== undefined) {
    if (type !== "png" && type !== "exr") return undefined;
    const bits = EXPORT_DEPTHS[type].find((value) => String(value) === depth);
    if (bits === undefined) return undefined;
    settings.depth = bits;
  }
  if (quality !== undefined) {
    const { min, max } = EXPORT_QUALITY;
    if (!takesQuality(type) || !/^\d{1,3}$/.test(quality) || Number(quality) < min || Number(quality) > max)
      return undefined;
    settings.quality = Number(quality);
  }
  if (opaque !== undefined) {
    if (!holdsTransparency(type) || opaque !== "1") return undefined;
    settings.opaque = true;
  }
  if (trim !== undefined) {
    if (trim !== "1") return undefined;
    settings.trimmed = true;
  }
  return settings;
}

// The longest side each type can have. A canvas is held to a number of
// pixels in all, so a long, thin one passes these and is still drawn.
const MAX_EDGE: Partial<Record<CanvasExport, number>> = { jpeg: 0xffff, webp: WEBP_MAX_EDGE };

/** Why `image`, such as "this canvas", can't be written as `type` at this
 * size, or undefined when it can. */
export function imageSizeProblem(
  type: CanvasExport,
  { width, height }: { width: number; height: number },
  image: string,
): string | undefined {
  const most = MAX_EDGE[type];
  if (!most || Math.max(width, height) <= most) return undefined;
  const { label } = EXPORT_TYPES[type];
  return `A side of a ${label} image can't be over ${most.toLocaleString("en-US")} pixels, and ${image} is ${width} × ${height}.`;
}

/** Why a canvas of this size, or the `image` cut from one, can't be exported as
 * `type`, or undefined when it can. */
export function canvasExportProblem(
  type: CanvasExport,
  size: { width: number; height: number },
  image = "this canvas",
): string | undefined {
  const problem = imageSizeProblem(type, size, image);
  return problem && `${problem} Export it as a PNG instead.`;
}
