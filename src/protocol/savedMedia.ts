// What a Flow's Save nodes ask for: the name of a new file in a folder, what
// happens where the folder has that name, and how a picture is encoded.
import {
  EXPORT_QUALITY,
  EXPORT_TYPES,
  isSaveImageFormat,
  SAVE_IMAGE_FORMATS,
  type SaveImageFormat,
  takesQuality,
} from "./canvasExports.ts";
import { type ClockReading, fillDates } from "./datePlaceholders.ts";
import { entryNameKey, fileStemFor } from "./entryName.ts";
import type { FlowNodeInstance } from "./types.ts";

/** What a Save node does where the folder has its name already. A node that
 * says none does the first. */
export const IF_NAME_TAKEN = ["increment", "overwrite", "skip", "error"] as const;
export type IfNameTaken = (typeof IF_NAME_TAKEN)[number];

export const isIfNameTaken = (value: unknown): value is IfNameTaken =>
  (IF_NAME_TAKEN as readonly unknown[]).includes(value);

// Six digits and up are a date in a name, `_261228` or `_20261228`, more
// often than a number of saves.
const SAVE_NUMBER = /^\d{1,5}$/;

/** The name a numbered save takes, given the names `taken` in its folder, all
 * without extensions: `stem` while the folder has neither it nor a numbered
 * one, else `stem_001` and on, one past the highest there. A number between
 * them is never filled in, so a deleted picture's name isn't given to
 * another. */
export function numberedStem(stem: string, taken: Iterable<string>): string {
  const keys = new Set([...taken].map(entryNameKey));
  const key = entryNameKey(stem);
  let highest = keys.has(key) ? 0 : -1;
  for (const other of keys) {
    const number = other.startsWith(`${key}_`) ? other.slice(key.length + 1) : "";
    if (SAVE_NUMBER.test(number)) highest = Math.max(highest, Number(number));
  }
  if (highest < 0) return stem;
  for (let number = highest + 1; ; number++) {
    const numbered = `${stem}_${String(number).padStart(3, "0")}`;
    if (!keys.has(entryNameKey(numbered))) return numbered;
  }
}

export const SAVE_IMAGE_NODE_TYPE = "saveImage";

export interface SaveImageSettings {
  type: SaveImageFormat;
  /** Only for a type that takes one. */
  quality?: number;
  ifNameTaken: IfNameTaken;
}

const oneOf = (options: readonly string[]): string => `${options.slice(0, -1).join(", ")} or ${options.at(-1)}`;

/** A Save Image's settings, one it doesn't hold as a new node has it, or the
 * key of one this version can't read and why. */
export function saveImageSettings(
  config: Readonly<Record<string, unknown>>,
): SaveImageSettings | { field: string; message: string } {
  const { format, quality, ifNameTaken } = config;
  const type = format || SAVE_IMAGE_FORMATS[0];
  if (!isSaveImageFormat(type)) {
    const message = `"format" holds ${JSON.stringify(format)}; it holds ${oneOf(SAVE_IMAGE_FORMATS)}.`;
    return { field: "format", message };
  }
  const taken = ifNameTaken || IF_NAME_TAKEN[0];
  if (!isIfNameTaken(taken)) {
    const message = `"ifNameTaken" holds ${JSON.stringify(ifNameTaken)}; it holds ${oneOf(IF_NAME_TAKEN)}.`;
    return { field: "ifNameTaken", message };
  }
  if (!takesQuality(type)) return { type, ifNameTaken: taken };
  const { min, max, start } = EXPORT_QUALITY;
  const written = quality === undefined || quality === "" ? String(start) : quality;
  const value = typeof written === "string" && /^\d{1,3}$/.test(written) ? Number(written) : 0;
  if (value < min || value > max) {
    const message = `"quality" holds ${JSON.stringify(quality)}; it holds a whole number from ${min} to ${max} written as text.`;
    return { field: "quality", message };
  }
  return { type, quality: value, ifNameTaken: taken };
}

/** An image file's name for `typed`, its extension the type's whatever was
 * typed, or "" where nothing in it can name a file. */
export function savedImageName(typed: string, type: SaveImageFormat): string {
  const stem = fileStemFor(typed, /\.(png|jpe?g|webp|gif|avif)$/i);
  return stem && `${stem}${EXPORT_TYPES[type].extension}`;
}

/** The file a node must find no other of in its folder, where the name is
 * typed on it: a host looks before a run starts, so nothing is generated for
 * a picture that can't be saved. A name from a wire is known only in the run. */
export function typedNewFile(
  node: Pick<FlowNodeInstance, "type" | "config">,
  wired: ReadonlySet<string>,
  clock: ClockReading,
): string | undefined {
  const { name } = node.config;
  if (node.type !== SAVE_IMAGE_NODE_TYPE || wired.has("name") || typeof name !== "string") return undefined;
  const settings = saveImageSettings(node.config);
  if ("message" in settings || settings.ifNameTaken !== "error") return undefined;
  return savedImageName(fillDates(name, clock), settings.type) || undefined;
}

/** Why a node that asks for a new file can't have it. */
export const nameTaken = (name: string): string => `There is already a file named "${name}"`;

/** What a node's Save says when `node`, which its picture needs, has given
 * nothing: a Save runs only what computes or reads. */
export const nothingToSave = (node: string, generates: boolean): string =>
  generates
    ? `Nothing to save yet. Press Generate on "${node}" first.`
    : `Nothing to save yet. Run the Flow first: "${node}" has given nothing.`;
