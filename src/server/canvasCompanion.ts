import path from "node:path";
import {
  everyLayer,
  isOwnableFile,
  layerAddress,
  ownableFiles,
  type ParsedCanvas,
  parseCanvasFile,
} from "../protocol/canvasFile.ts";
import { entryNameKey, newEntryNameProblem } from "../protocol/entryName.ts";
import { basenameOf, dirnameOf } from "../protocol/rootedPath.ts";
import { isCanvasFile } from "../protocol/types.ts";
import { contentFiles } from "./contentFiles.ts";
import { revisionOf } from "./spaceFiles.ts";
import { WorkAreaError } from "./workArea/spaceFS.ts";

export const CANVAS_MANIFEST = "_manifest.json";

export interface CanvasCompanion {
  dir: string;
  files: string[];
  manifest: string;
  declaration: string;
}

export function companionDir(filePath: string): string {
  return filePath.slice(0, -".html".length);
}

export function manifestText(filePath: string): string {
  return `${JSON.stringify({ owner: path.basename(filePath) }, null, 2)}\n`;
}

// Ownership requires a relative link to a direct child. An address into
// another root or through a different folder can't claim a local file.
export function ownedName(filePath: string, src: string): string | undefined {
  if (/^(?:[/\\]|\w+:)/.test(src.trim())) return undefined;
  const held = layerAddress(src, path.basename(filePath));
  if (!held || held.folder || held.target.root !== "space") return undefined;
  const name = basenameOf(held.target.path);
  if (newEntryNameProblem(name) || !isOwnableFile(name)) return undefined;
  return entryNameKey(dirnameOf(held.target.path)) === entryNameKey(path.basename(companionDir(filePath)))
    ? name
    : undefined;
}

/** The files of its own the canvas names, each with the layer that does. */
export function companionFiles(filePath: string, canvas: ParsedCanvas) {
  return everyLayer(canvas.layers).flatMap((layer) => {
    const files = ownableFiles(layer);
    if (!files.length) return [];
    // Undo must match the same layer, even if it has no usable id.
    // An unsupported layer's markup survives every edit verbatim.
    const id = layer.id ?? (layer.kind === "unsupported" ? `markup:${revisionOf(layer.markup)}` : undefined);
    return files.flatMap((src) => {
      const name = ownedName(filePath, src);
      return name ? [{ name, id }] : [];
    });
  });
}

function matches(names: readonly string[], name: string): string[] {
  const key = entryNameKey(name);
  return names.filter((other) => entryNameKey(other) === key);
}

/** Check the disk entries as well as the declaration. An ordinary folder
 * stays visible. A recognized owner with unexpected contents needs the
 * user's attention before a paired operation can take the whole folder. */
export async function canvasCompanion(
  filePath: string,
  content?: string,
  siblings?: readonly string[],
): Promise<CanvasCompanion | undefined> {
  if (!isCanvasFile(filePath)) return undefined;
  const parent = path.dirname(filePath);
  const names = siblings ?? (await contentFiles.names(parent));
  const dirs = matches(names, path.basename(companionDir(filePath)));
  const owner = path.basename(filePath);
  if (dirs.length !== 1 || matches(names, owner).length !== 1) return undefined;
  const dir = contentFiles.path(parent, dirs[0]);
  if (!(await contentFiles.lstat(dir)).isDirectory() || !(await contentFiles.lstat(filePath)).isFile())
    return undefined;
  const entries = await contentFiles.list(dir);
  const markers = matches(
    entries.map((e) => e.name),
    CANVAS_MANIFEST,
  );
  if (markers.length !== 1 || !entries.find((e) => e.name === markers[0])?.isFile()) return undefined;
  const manifest = contentFiles.path(dir, markers[0]);
  const marker = await contentFiles.lstat(manifest);
  if (!marker.isFile() || marker.size > 4096) return undefined;
  const text = await contentFiles.readText(manifest);
  let declared: unknown;
  try {
    declared = JSON.parse(text)?.owner;
  } catch {
    return undefined;
  }
  if (typeof declared !== "string" || entryNameKey(declared) !== entryNameKey(owner)) return undefined;
  const canvas = parseCanvasFile(content ?? (await contentFiles.readText(filePath)));
  if (!canvas || canvas.readOnly) return undefined;
  const referenced = new Set(companionFiles(filePath, canvas).map(({ name }) => entryNameKey(name)));
  if (!referenced.size) return undefined;
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name === markers[0]) continue;
    if (!entry.isFile() || !referenced.delete(entryNameKey(entry.name))) {
      throw new WorkAreaError(
        "conflict",
        `Check “${path.basename(dir)}” first. “${entry.name}” isn’t a unique file owned by this canvas.`,
      );
    }
    files.push(entry.name);
  }
  return { dir, files, manifest, declaration: text };
}
