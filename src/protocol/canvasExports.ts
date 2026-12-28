// The images a canvas exports as and a Flow saves, each type named as its media
// type is, and how each is encoded. The export dialog offers these and writes
// them into the address it asks the host for; the host reads them back here.
import { WEBP_MAX_EDGE } from "./canvasCopies.ts";

export const CANVAS_EXPORTS = ["png", "jpeg", "webp"] as const;
export type CanvasExport = (typeof CANVAS_EXPORTS)[number];

export const isCanvasExport = (value: unknown): value is CanvasExport =>
  (CANVAS_EXPORTS as readonly unknown[]).includes(value);

/** A type as a control names it, what a menu says beside it, and the extension
 * its files take. */
export const EXPORT_TYPES: Record<CanvasExport, { label: string; detail?: string; extension: string }> = {
  png: { label: "PNG", extension: ".png" },
  jpeg: { label: "JPEG", detail: "transparent areas turn white", extension: ".jpg" },
  webp: { label: "WebP", extension: ".webp" },
};

/** What a quality runs between, and the one an export starts at. */
export const EXPORT_QUALITY = { min: 1, max: 100, start: 90 } as const;

/** Whether a type loses detail for a smaller file, by a quality. */
export const takesQuality = (type: CanvasExport): boolean => type !== "png";
/** Whether a type can hold transparency. */
export const holdsTransparency = (type: CanvasExport): boolean => type !== "jpeg";

export interface CanvasExportSettings {
  type: CanvasExport;
  /** Only for a type that takes one. */
  quality?: number;
  /** Lays the picture over white and leaves out its alpha channel. Only for
   * a type that holds transparency: a JPEG is always so. */
  opaque?: boolean;
}

/** The settings as the picture's address carries them. Equal settings write
 * the same text. */
export function canvasExportQuery({ type, quality, opaque }: CanvasExportSettings): string {
  return `as=${type}${quality === undefined ? "" : `&quality=${quality}`}${opaque ? "&opaque=1" : ""}`;
}

/** The settings an address asks for, a plain PNG where it names none, or
 * undefined where they aren't ones an export offers. */
export function readCanvasExport(query: {
  as?: string;
  quality?: string;
  opaque?: string;
}): CanvasExportSettings | undefined {
  const { as: type = "png", quality, opaque } = query;
  if (!isCanvasExport(type)) return undefined;
  const settings: CanvasExportSettings = { type };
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

/** Why a canvas of this size can't be exported as `type`, or undefined when
 * it can. */
export function canvasExportProblem(type: CanvasExport, size: { width: number; height: number }): string | undefined {
  const problem = imageSizeProblem(type, size, "this canvas");
  return problem && `${problem} Export it as a PNG instead.`;
}
