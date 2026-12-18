// The property types a place in a root reads, from the `_properties.json` of
// each scope it sits in (docs/protocol.md's Property types), the one write
// that changes them, and the values the notes they cover use. A library's
// places read its own scopes alone, so its notes type alike in every space.

import path from "node:path";
import type { PropertyValueCount } from "../protocol/api.ts";
import { PROPERTIES_FILENAME } from "../protocol/pragmaFiles.ts";
import { type PropertyTypes, readPropertyTypes, withPropertyType } from "../protocol/propertyTypes.ts";
import { dirnameOf, formatRootedPath, isWithin, parseRootedPath } from "../protocol/rootedPath.ts";
import { enclosingScopes } from "../protocol/scopes.ts";
import type { FieldDefinition } from "../protocol/types.ts";
import { contentFiles } from "./contentFiles.ts";
import { documentIndex } from "./documentIndex.ts";
import { readFolderProperties, writeFolderProperties } from "./folderProperties.ts";
import { presetPaths } from "./presets.ts";
import { resolveRootedPath } from "./rootedFiles.ts";
import { rootScopesOnDisk } from "./tree.ts";

/** What a place reads of its contexts: each key's type, the context folder
 * that types it, and the closest context, every folder rooted. */
export interface PlaceTypes {
  types: PropertyTypes;
  typedIn: Record<string, string>;
  context: string;
}

function rootDirOf(spaceRoot: string, rooted: string): string {
  const { root } = parseRootedPath(rooted);
  return resolveRootedPath(spaceRoot, formatRootedPath({ root, path: "" }), "read").rootDir;
}

/** The types the entry at the rooted path `rooted` reads: each key's from
 * the closest scope at or above it that types it, an inner entry replacing
 * an outer one whole. */
export function placeTypes(spaceRoot: string, rooted: string): PlaceTypes {
  const { root, path: inRoot } = parseRootedPath(rooted);
  const rootDir = rootDirOf(spaceRoot, rooted);
  const scopes = enclosingScopes(rootScopesOnDisk(spaceRoot, rooted), inRoot);
  const place: PlaceTypes = { types: {}, typedIn: {}, context: "" };
  for (const scope of scopes) {
    const folder = formatRootedPath({ root, path: scope });
    const own = readPropertyTypes(readFolderProperties(contentFiles.path(rootDir, scope)));
    for (const [key, field] of Object.entries(own)) {
      place.types[key] = field;
      place.typedIn[key] = folder;
    }
    place.context = folder;
  }
  return place;
}

export function propertyTypesAt(spaceRoot: string, rooted: string): PropertyTypes {
  return placeTypes(spaceRoot, rooted).types;
}

export function propertyContextOf(spaceRoot: string, rooted: string): string {
  return placeTypes(spaceRoot, rooted).context;
}

/** Sets one key's type in the context whose scope folder is `context`, or
 * clears it with undefined, keeping what else its `_properties.json` holds. */
export function setPropertyType(
  spaceRoot: string,
  context: string,
  key: string,
  field: FieldDefinition | undefined,
): void {
  const { root, path: folder } = parseRootedPath(context);
  const file = formatRootedPath({
    root,
    path: folder === "" ? PROPERTIES_FILENAME : `${folder}/${PROPERTIES_FILENAME}`,
  });
  const { filePath } = resolveRootedPath(spaceRoot, file, "write");
  const dir = path.dirname(filePath);
  writeFolderProperties(dir, withPropertyType(readFolderProperties(dir), key, field));
}

/** `placeTypes` for many entries at once, as a Class's rows ask it: each
 * folder's answer read once. */
export function propertyTypesReader(spaceRoot: string): {
  placeAt(rooted: string): PlaceTypes;
  typesAt(rooted: string): PropertyTypes;
  contextOf(rooted: string): string;
} {
  const held = new Map<string, PlaceTypes>();
  const placeAt = (rooted: string): PlaceTypes => {
    const folder = dirnameOf(rooted);
    const place = held.get(folder) ?? placeTypes(spaceRoot, rooted);
    held.set(folder, place);
    return place;
  };
  return { placeAt, typesAt: (rooted) => placeAt(rooted).types, contextOf: (rooted) => placeAt(rooted).context };
}

/** The values the notes `key`'s type covers at `rooted` give it, each with
 * how many notes use it, the most used first: the notes whose `key` the same
 * context's entry types, or for an untyped key the notes of the same
 * context. A list counts each item; a preset counts none. */
export async function propertyValuesInUse(
  spaceRoot: string,
  rooted: string,
  key: string,
): Promise<PropertyValueCount[]> {
  const reader = propertyTypesReader(spaceRoot);
  const here = reader.placeAt(rooted);
  const origin = here.typedIn[key];
  const covers = (place: PlaceTypes) =>
    origin === undefined
      ? place.context === here.context && place.typedIn[key] === undefined
      : place.typedIn[key] === origin;
  const { root, path: folder } = parseRootedPath(origin ?? here.context);
  const dir = rootDirOf(spaceRoot, rooted);
  const isPreset = root === "space" ? presetPaths(spaceRoot) : () => false;
  const counts = new Map<string, number>();
  for (const note of await documentIndex().notes({ dir, root })) {
    if (!isWithin(folder, note) || isPreset(note)) continue;
    const notePath = formatRootedPath({ root, path: note });
    if (notePath === rooted || !covers(reader.placeAt(notePath))) continue;
    const value = documentIndex().frontmatter(contentFiles.path(dir, note))[key];
    const items = new Set((Array.isArray(value) ? value : [value]).flatMap(valueText));
    for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  return [...counts]
    .sort(([a, countA], [b, countB]) => countB - countA || (a < b ? -1 : a > b ? 1 : 0))
    .map(([value, count]) => ({ value, count }));
}

// A plain value as the text a field shows; anything else is none.
function valueText(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  return typeof value === "number" || typeof value === "boolean" ? [String(value)] : [];
}
