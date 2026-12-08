// The space's searches: the Search view's, here, and a model's (scopedReads.ts),
// which shares its line match, its `tag:` terms and its walk. A `tag:` term
// keeps the documents carrying the tag, as the document index has them; a
// query of tags alone lists where each document writes them.
//
// What a match is differs on purpose. The Search view searches each file as
// what its kind holds: a Table, Class or Flow is markup on disk, and a line
// match there is mostly noise (every one has a <title>, a data-type, a
// <select>), so those are matched by value. A model's search stays on raw
// lines: a model goes on to read and edit the raw file.
//
// So does privacy. The Search view is the person searching their own space,
// private documents included; a model's search never shows one. Each search
// holds its own rule rather than taking it as an option a caller could miss.
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { SpaceSearchFile, SpaceSearchHit, SpaceSearchResponse } from "../protocol/api.ts";
import { readClassFile } from "../protocol/classFile.ts";
import { readFlowFile } from "../protocol/flowFile.ts";
import { FLOW_NODE_REGISTRY } from "../protocol/flowNodes.ts";
import { readSearchQuery } from "../protocol/searchQuery.ts";
import { readTableFile } from "../protocol/tableFile.ts";
import { isTagOrNested } from "../protocol/tags.ts";
import { isClassFile, isFlowFile, isTableFile, type MetadataEntry } from "../protocol/types.ts";
import { documentIndex, type IndexedTag, type IndexRoot } from "./documentIndex.ts";
import { hiddenBelow, pathOnDisk } from "./entryOnDisk.ts";
import { presetPaths } from "./presets.ts";
import { resolveWithinSpace } from "./spaceFiles.ts";
import { searchableFiles } from "./tree.ts";

// A value shown on one row: a multi-line prompt reads as one line.
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

type Value = { label: string; text: string };

// Every value the file's metadata block holds, each under its key, as a
// note's frontmatter lines match.
function metadataValues(metadata: readonly MetadataEntry[] | undefined): Value[] {
  return (metadata ?? []).flatMap(({ key, values }) =>
    values.map((text) => ({ label: key === "description" ? "Description" : key, text })),
  );
}

async function tableValues(filePath: string): Promise<Value[]> {
  const table = await readTableFile(filePath);
  const values: Value[] = [];
  if (table.name) values.push({ label: "Title", text: table.name });
  values.push(...metadataValues(table.metadata));
  for (const column of table.columns) values.push({ label: "Column", text: column.label });
  for (const row of table.rows) {
    for (const column of table.columns) values.push({ label: column.label, text: row.values[column.id] ?? "" });
  }
  return values;
}

// The Class's own words: its notes are searched as notes.
async function classValues(filePath: string): Promise<Value[]> {
  const file = await readClassFile(filePath);
  const values: Value[] = [];
  if (file.name) values.push({ label: "Title", text: file.name });
  values.push(...metadataValues(file.metadata));
  for (const field of file.fields) values.push({ label: "Field", text: field.label });
  for (const view of file.views) if (view.name) values.push({ label: "View", text: view.name });
  return values;
}

async function flowValues(filePath: string): Promise<Value[]> {
  const flow = await readFlowFile(filePath);
  const values: Value[] = [];
  if (flow.name) values.push({ label: "Title", text: flow.name });
  values.push(...metadataValues(flow.metadata));
  for (const node of flow.graph.nodes) {
    const label = node.label || FLOW_NODE_REGISTRY[node.type]?.label || node.type;
    values.push({ label: "Node", text: label });
    for (const value of Object.values(node.config)) {
      if (typeof value === "string") values.push({ label, text: value });
    }
  }
  return values;
}

// Undefined for a kind with no reader, and for a file its reader found
// nothing in (the readers return an empty document for a malformed file
// rather than failing): both are searched by line instead, so a file pragma
// can't parse is still findable.
async function structuredValues(filePath: string): Promise<Value[] | undefined> {
  const read = isTableFile(filePath)
    ? tableValues
    : isClassFile(filePath)
      ? classValues
      : isFlowFile(filePath)
        ? flowValues
        : undefined;
  const values = read ? await read(filePath) : [];
  return values.length > 0 ? values : undefined;
}

/** The lines of `content` holding `needle`, ignoring case, each counted
 * from 1 and trimmed. */
export function matchingLines(content: string, needle: string): { line: number; text: string }[] {
  const lowered = needle.toLowerCase();
  return content
    .split("\n")
    .flatMap((text, index) => (text.toLowerCase().includes(lowered) ? [{ line: index + 1, text: text.trim() }] : []));
}

async function textHits(filePath: string, needle: string): Promise<SpaceSearchHit[]> {
  const values = await structuredValues(filePath);
  if (values) {
    return values
      .filter(({ text }) => text.toLowerCase().includes(needle))
      .map(({ label, text }) => ({ label, text: oneLine(text) }));
  }
  return matchingLines(await readFile(filePath, "utf8"), needle);
}

/** Where a document writes the tags a query asks for: a line once for the
 * tags written on it, and a property's tag by its name. */
export function writtenTags(
  tags: readonly IndexedTag[],
  wanted: readonly string[],
): ({ line: number; text: string } | { tag: string })[] {
  const written: ({ line: number; text: string } | { tag: string })[] = [];
  const lines = new Set<number>();
  for (const tag of tags) {
    if (!wanted.some((name) => isTagOrNested(tag.name, name))) continue;
    if (tag.line === undefined) written.push({ tag: tag.name });
    else if (!lines.has(tag.line)) {
      lines.add(tag.line);
      written.push({ line: tag.line, text: (tag.text ?? "").trim() });
    }
  }
  return written;
}

/** The documents in a root carrying every tag in `wanted`, by their paths
 * in it, each with its tags. */
export async function carrying(root: IndexRoot, wanted: readonly string[]): Promise<Map<string, IndexedTag[]>> {
  const found = new Map<string, IndexedTag[]>();
  for (const document of await documentIndex().tagged(root)) {
    const carries = (name: string) => document.tags.some((tag) => isTagOrNested(tag.name, name));
    if (wanted.every(carries)) found.set(document.path, document.tags);
  }
  return found;
}

// The folder a search is narrowed to, as the disk spells it, or undefined for
// one the tree never shows: outside the space, through a link, or under a
// dotted folder such as `.trash/`. The walk starts there, so this is what
// keeps a written `dir` from reaching anything the whole space's walk skips.
function narrowedFolder(spaceRoot: string, dir: string): string | undefined {
  let absolute: string;
  try {
    absolute = resolveWithinSpace(spaceRoot, dir);
  } catch {
    return undefined;
  }
  if (hiddenBelow(spaceRoot, absolute)) return undefined;
  return path.relative(pathOnDisk(spaceRoot), pathOnDisk(absolute)).split(path.sep).join("/");
}

const walked = (spaceRoot: string, dir: string) =>
  searchableFiles(spaceRoot, dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  });

/** Case-insensitive substring search over every file the space tree shows,
 * under `dir` when given, private documents included — this is the person
 * searching their own space, and nothing here reaches a model. Stops at
 * `maxMatches` and says so. */
export async function searchSpaceContent(
  spaceRoot: string,
  query: string,
  options: { dir?: string; maxMatches: number },
): Promise<SpaceSearchResponse> {
  const { tags: wanted, text } = readSearchQuery(query);
  const needle = text.toLowerCase();
  const dir = options.dir === undefined ? "" : narrowedFolder(spaceRoot, options.dir);
  if ((!needle && wanted.length === 0) || dir === undefined) return { files: [], truncated: false };
  const tagged = wanted.length > 0 ? await carrying({ dir: spaceRoot, root: "space" }, wanted) : undefined;

  // A preset is found only by a search narrowed to its folder: the rest of
  // the space is its content, which never holds one.
  const isPreset = presetPaths(spaceRoot);
  const amongPresets = dir !== "" && isPreset(dir);
  const files: SpaceSearchFile[] = [];
  let count = 0;

  for (const relativePath of await walked(spaceRoot, dir)) {
    if (!amongPresets && isPreset(relativePath)) continue;
    const tags = tagged?.get(relativePath);
    if (tagged && !tags) continue;
    const hits =
      tags && !needle
        ? writtenTags(tags, wanted).map((hit) => ("tag" in hit ? { label: "tags", text: hit.tag } : hit))
        : await textHits(path.join(spaceRoot, relativePath), needle);
    if (hits.length === 0) continue;
    const room = options.maxMatches - count;
    files.push({ path: relativePath, matches: hits.slice(0, room) });
    count += Math.min(hits.length, room);
    if (hits.length > room) return { files, truncated: true };
  }

  return { files, truncated: false };
}
