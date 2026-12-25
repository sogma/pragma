// The space's searches: the Search view's, here, and a model's (scopedReads.ts),
// which shares its line match, its `tag:` terms and its walk. A `tag:` term
// keeps the documents carrying the tag, as the document index has them; a
// query of tags alone lists where each document writes them.
//
// What a match is differs on purpose. The Search view searches each file as
// what its kind holds: a Table, Class, Flow or Canvas is markup on disk,
// and a line match there is mostly noise (every one has a <title>, a
// data-type, a <select>), so those are matched by value. A model's search stays on raw
// lines: a model goes on to read and edit the raw file.
//
// So does privacy. The Search view is the user searching their own space,
// private documents included; a model's search never shows one. Each search
// holds its own rule rather than taking it as an option a caller could miss.

import path from "node:path";
import type {
  PassageResults,
  SpaceSearchFile,
  SpaceSearchHit,
  SpaceSearchResponse,
  SpaceTreeNode,
} from "../protocol/api.ts";
import { everyLayer, parseCanvasFile } from "../protocol/canvasFile.ts";
import { FLOW_NODE_REGISTRY } from "../protocol/flowNodes.ts";
import { readSearchQuery } from "../protocol/searchQuery.ts";
import { isTagOrNested } from "../protocol/tags.ts";
import {
  fileKindForPath,
  hasKnownKind,
  isCanvasFile,
  isClassFile,
  isFlowFile,
  isMarkdownFile,
  isTableFile,
  type MetadataEntry,
  splitDocumentName,
} from "../protocol/types.ts";
import { contentFiles } from "./contentFiles.ts";
import { documentIndex, type IndexedTag, type IndexRoot } from "./documentIndex.ts";
import { hiddenBelow, pathOnDisk } from "./entryOnDisk.ts";
import { createPassageSearch } from "./passageSearch.ts";
import { PDF_READS_AT_ONCE, pdfPages } from "./pdfSearchText.ts";
import { presetPaths } from "./presets.ts";
import { readClassFile } from "./readClassFile.ts";
import { readFlowFile } from "./readFlowFile.ts";
import { readTableFile } from "./readTableFile.ts";
import { resolveWithinSpace } from "./rootedFiles.ts";
import { walkSpace } from "./spaceWalk.ts";
import { isSearchableFile, treeEntries } from "./tree.ts";

const TEXT_READS_AT_ONCE = 4;

/** The caller must supply its own reader. Only the editor may include
 * private notes, even in the word counts and link resolution. */
export async function rankSpacePassages(
  spaceRoot: string,
  query: string,
  options: {
    folder: string;
    withheld?: string;
    read: (root: string, address: string) => Promise<string | undefined>;
    matches?: number;
    line?: number;
    signal?: AbortSignal;
  },
): Promise<PassageResults> {
  const { folder, signal } = options;
  const search = createPassageSearch(query, options.line);
  if (!search.hasTerms) return search.results();
  signal?.throwIfAborted();
  const isPreset = presetPaths(spaceRoot);
  const { files } = await walkSpace(resolveWithinSpace(spaceRoot, folder), "skip");
  // A ranking needs all eligible notes. Bound simultaneous reads even when
  // the whole space is one folder.
  for (let i = 0; i < files.length; i += 8) {
    signal?.throwIfAborted();
    await Promise.all(
      files.slice(i, i + 8).map(async (file) => {
        if (!isMarkdownFile(file)) return;
        const address = folder ? `${folder}/${file}` : file;
        if (address === options.withheld || isPreset(address)) return;
        const content = await options.read(spaceRoot, address).catch(() => undefined);
        if (content !== undefined) search.add(address, content);
      }),
    );
  }
  signal?.throwIfAborted();
  return search.results(options.matches);
}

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
    if (node.buttonLabel && node.buttonLabel !== label) values.push({ label: "Button", text: node.buttonLabel });
    for (const value of Object.values(node.config)) {
      if (typeof value === "string") values.push({ label, text: value });
    }
  }
  return values;
}

async function canvasValues(filePath: string): Promise<Value[]> {
  const canvas = parseCanvasFile(await contentFiles.readText(filePath));
  if (!canvas) return [];
  const values: Value[] = [];
  if (canvas.name) values.push({ label: "Title", text: canvas.name });
  values.push(...metadataValues(canvas.metadata));
  for (const name of [...everyLayer(canvas.layers).map((layer) => layer.name), ...canvas.undrawn]) {
    values.push({ label: "Layer", text: name });
  }
  for (const layer of everyLayer(canvas.layers)) {
    if (layer.kind === "text" && layer.text.trim()) values.push({ label: "Text", text: layer.text });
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
        : isCanvasFile(filePath)
          ? canvasValues
          : undefined;
  const values = read ? await read(filePath) : [];
  return values.length > 0 ? values : undefined;
}

export type MatchPreview = (text: string, start: number, end: number) => string;

interface MatchOptions {
  limit: number;
  preview?: MatchPreview;
}

// Lowercasing can expand a character (İ). Map both ends back to the
// original line before slicing, even if the query matched only part of it.
function originalSpan(text: string, start: number, end: number): [number, number] {
  let folded = 0;
  let from = 0;
  let to = 0;
  for (const character of text) {
    folded += character.toLowerCase().length;
    to += character.length;
    if (folded <= start) from = to;
    if (folded >= end) break;
  }
  return [from, to];
}

/** Matching lines, counted from 1. A preview sees the first occurrence
 * before trimming so it can keep the text around it. */
export function matchingLines(content: string, needle: string, options?: MatchOptions) {
  const lowered = needle.toLowerCase();
  const hits: { line: number; text: string }[] = [];
  for (let line = 1, at = 0; at <= content.length; line++) {
    if (options && hits.length >= options.limit) break;
    const newline = content.indexOf("\n", at);
    const until = newline === -1 ? content.length : newline;
    const text = content.slice(at, until);
    at = until + 1;
    const folded = text.toLowerCase();
    let start = folded.indexOf(lowered);
    if (start < 0) continue;
    let end = start + lowered.length;
    if (options?.preview && folded.length !== text.length) [start, end] = originalSpan(text, start, end);
    hits.push({ line, text: options?.preview?.(text, start, end) ?? text.trim() });
  }
  return hits;
}

async function pdfHits(
  filePath: string,
  needle: string,
  limit: number,
  signal?: AbortSignal,
): Promise<SpaceSearchHit[]> {
  const pages = await pdfPages(filePath);
  signal?.throwIfAborted();
  const hits: SpaceSearchHit[] = [];
  for (const [index, text] of pages.entries()) {
    for (const line of matchingLines(text, needle, { limit: limit - hits.length })) {
      hits.push({ page: index + 1, text: line.text });
    }
    if (hits.length === limit) break;
  }
  return hits;
}

async function textHits(
  filePath: string,
  needle: string,
  limit: number,
  signal?: AbortSignal,
): Promise<SpaceSearchHit[]> {
  const values = await structuredValues(filePath);
  signal?.throwIfAborted();
  if (!values) {
    const content = await contentFiles.readText(filePath);
    signal?.throwIfAborted();
    return matchingLines(content, needle, { limit });
  }
  const hits: SpaceSearchHit[] = [];
  for (const { label, text } of values) {
    if (!text.toLowerCase().includes(needle)) continue;
    hits.push({ label, text: oneLine(text) });
    if (hits.length === limit) break;
  }
  return hits;
}

/** Where a document writes the tags a query asks for: a line once for the
 * tags written on it, and a property's tag by its name. */
export function writtenTags(
  tags: readonly IndexedTag[],
  wanted: readonly string[],
  options?: MatchOptions,
): ({ line: number; text: string } | { tag: string })[] {
  const written: ({ line: number; text: string } | { tag: string })[] = [];
  const lines = new Set<number>();
  for (const tag of tags) {
    if (options && written.length >= options.limit) break;
    if (!wanted.some((name) => isTagOrNested(tag.name, name))) continue;
    if (tag.line === undefined) written.push({ tag: tag.name });
    else if (!lines.has(tag.line)) {
      lines.add(tag.line);
      const text = tag.text ?? "";
      const at = tag.at ?? 0;
      const shown = options?.preview?.(text, at, at + 1 + tag.name.length) ?? text.trim();
      written.push({ line: tag.line, text: shown });
    }
  }
  return written;
}

/** The documents in a root carrying every tag in `wanted`, by their paths
 * in it, each with its tags. */
export async function carrying(
  root: IndexRoot,
  wanted: readonly string[],
  index = documentIndex(),
): Promise<Map<string, IndexedTag[]>> {
  const found = new Map<string, IndexedTag[]>();
  for (const document of await index.tagged(root)) {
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
  treeEntries(spaceRoot, dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  });

// A name matches as the tree shows it with extensions hidden, so `html`
// doesn't find every Table, Class and Flow by its suffix. A file of no kind
// keeps its extension, which is all that says what it is.
function searchedName(entry: SpaceTreeNode): string {
  return entry.type === "file" && hasKnownKind(entry.name) ? splitDocumentName(entry.name).stem : entry.name;
}

/** Case-insensitive substring search over every file and folder the space
 * tree shows, under `dir` when given, private documents included: this is
 * the user searching their own space, and nothing here reaches a model.
 *
 * The entries whose name holds the text come first, the rest after, each in
 * tree order. Names are matched before any file is read and each counts as
 * one match, so the cap at `maxMatches` never drops a name for a run of
 * lines. The search stops at the cap and says so. */
export async function searchSpaceContent(
  spaceRoot: string,
  query: string,
  options: { dir?: string; maxMatches: number; signal?: AbortSignal },
): Promise<SpaceSearchResponse> {
  const { signal, maxMatches } = options;
  signal?.throwIfAborted();
  const { tags: wanted, text } = readSearchQuery(query);
  const needle = text.toLowerCase();
  const dir = options.dir === undefined ? "" : narrowedFolder(spaceRoot, options.dir);
  if ((!needle && wanted.length === 0) || dir === undefined) return { files: [], truncated: false };
  const tagged = wanted.length > 0 ? await carrying({ dir: spaceRoot, root: "space" }, wanted) : undefined;
  signal?.throwIfAborted();

  // A preset is found only by a search narrowed to its folder: the rest of
  // the space is its content, which never holds one.
  const isPreset = presetPaths(spaceRoot);
  const amongPresets = dir !== "" && isPreset(dir);
  const entries = await walked(spaceRoot, dir);
  signal?.throwIfAborted();
  const files: SpaceSearchFile[] = [];
  const named: SpaceTreeNode[] = [];
  const unnamed: SpaceTreeNode[] = [];
  for (const entry of entries) {
    if ((!amongPresets && isPreset(entry.path)) || (tagged && !tagged.has(entry.path))) continue;
    if (needle && searchedName(entry).toLowerCase().includes(needle)) {
      if (files.length === maxMatches) return { files, truncated: true };
      files.push({ path: entry.path, type: entry.type, named: true, matches: [] });
      named.push(entry);
    } else if (entry.type === "file") unnamed.push(entry);
  }
  let room = maxMatches - named.length;
  const ordered = [...named, ...unnamed];

  // Keep independent windows so a slow PDF can load alongside the text files.
  // Only advancing in result order lets the cap decide which errors matter.
  type Read = { hits: SpaceSearchHit[] } | { error: unknown };
  const pending = new Map<SpaceTreeNode, { result: Promise<Read>; advance: () => void }>();
  function readAhead(
    candidates: SpaceTreeNode[],
    count: number,
    read: (entry: SpaceTreeNode, limit: number) => Promise<SpaceSearchHit[]>,
  ) {
    let at = 0;
    function advance() {
      const entry = candidates[at++];
      if (!entry) return;
      // One extra hit distinguishes an exact fit from overflow.
      const result = read(entry, room + 1).then(
        (hits) => ({ hits }),
        (error: unknown) => ({ error }),
      );
      pending.set(entry, { result, advance });
    }
    for (let i = 0; i < count; i++) advance();
  }

  if (needle) {
    const pdfs = ordered.filter((entry) => entry.type === "file" && fileKindForPath(entry.path) === "pdf");
    readAhead(pdfs, PDF_READS_AT_ONCE, (entry, limit) =>
      pdfHits(contentFiles.path(spaceRoot, entry.path), needle, limit, signal),
    );
  }
  const texts = ordered.filter((entry) => entry.type === "file" && isSearchableFile(entry.path));
  readAhead(texts, TEXT_READS_AT_ONCE, async (entry, limit) => {
    const tags = tagged?.get(entry.path);
    return tags && !needle
      ? writtenTags(tags, wanted, { limit }).map((hit) => ("tag" in hit ? { label: "tags", text: hit.tag } : hit))
      : textHits(contentFiles.path(spaceRoot, entry.path), needle, limit, signal);
  });

  for (const [index, entry] of ordered.entries()) {
    const reading = pending.get(entry);
    if (!reading) continue;
    const result = await reading.result;
    signal?.throwIfAborted();
    if ("error" in result) throw result.error;
    const matches = result.hits.slice(0, room);
    if (index < named.length) files[index].matches = matches;
    else if (matches.length) files.push({ path: entry.path, type: "file", named: false, matches });
    if (matches.length < result.hits.length) return { files, truncated: true };
    room -= matches.length;
    pending.delete(entry);
    reading.advance();
  }
  return { files, truncated: false };
}
