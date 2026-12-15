// A Canvas's markup (docs/protocol.md's "Canvases"): layers listed top first
// in `<ol data-role="layers">`, each an image linked from a file elsewhere or
// a group listing its own.
//
// A save patches the file's own text and re-serializes nothing. An element a
// save didn't change keeps its bytes; an edited one keeps every attribute it
// didn't change where and as it was written, unknown ones included. Only
// `data-*` values and what is derived from them (each layer's `style` and
// `<img>`, the list's `style`, the stylesheet) are ever rewritten.
import { decodeHTMLAttribute } from "entities/decode";
import { type HTMLElement, parse } from "node-html-parser";
import { readWrittenPath } from "./relativeReference.ts";
import { dirnameOf, isLibraryRoot, parseRootedPath, sameRoot } from "./rootedPath.ts";
import { escapeHtml, metadataBlock } from "./tableHtml.ts";
import { readMetadataBlock } from "./tableReader.ts";
import { isNewerFormatVersion, type MetadataEntry } from "./types.ts";

/** The blend modes a layer composites with, by their W3C names: CSS's
 * `mix-blend-mode` keywords. `plus-lighter` adds. */
export const BLEND_MODES = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
  "plus-lighter",
] as const;
export type BlendMode = (typeof BLEND_MODES)[number];

interface LayerFields {
  name: string;
  /** 0 to 1. */
  opacity: number;
  /** Absent is normal. */
  blend?: BlendMode;
  /** Drawn as nothing, its other fields kept. */
  hidden?: boolean;
  /** Which layer of the file as read this one is, so a save patches its
   * element. A new layer has none. */
  readonly key?: number;
}

/** An image drawn at `width` × `height`, or its own size without them, its
 * top left corner at `x`, `y` in canvas pixels. */
export interface CanvasImageLayer extends LayerFields {
  kind?: "image";
  /** The image's path as the file writes it, read from the canvas's folder. */
  src: string;
  x: number;
  y: number;
  /** Set together, or neither. */
  width?: number;
  height?: number;
}

/** Layers drawn as one. A pass-through group's layers blend with what lies
 * beneath the group, which holds only at full opacity and normal blending;
 * otherwise a group is isolated. */
export interface CanvasGroup extends LayerFields {
  kind: "group";
  isolation: "isolate" | "pass-through";
  /** Top first. */
  layers: CanvasLayer[];
}

export type CanvasLayer = CanvasImageLayer | CanvasGroup;

export interface CanvasFile {
  version: string;
  /** The `<title>`. */
  name?: string;
  metadata: MetadataEntry[];
  width: number;
  height: number;
  /** The pixels per inch it prints at, which change no pixel. */
  ppi?: number;
  /** Top layer first. */
  layers: CanvasLayer[];
  /** Why this host can't save over the file, naming what it can't draw. */
  readOnly?: string;
}

/** What a save changes: the size, the resolution and the layers, top first. */
export interface CanvasEdit {
  width: number;
  height: number;
  /** Left out keeps the file's resolution; null clears it. */
  ppi?: number | null;
  layers: readonly CanvasLayer[];
}

/** The size a blank canvas takes. */
export const DEFAULT_CANVAS_SIZE = { width: 1920, height: 1080 } as const;

/** The stylesheet every canvas carries, so the file draws its layers in a
 * browser. Each layer's own numbers are its inline `style`. */
export const CANVAS_STYLESHEET = [
  'ol[data-role="layers"] { position: relative; overflow: hidden; margin: 0; padding: 0; list-style: none; isolation: isolate; }',
  'ol[data-role="layers"] ol { margin: 0; padding: 0; list-style: none; }',
  'ol[data-role="layers"] li { position: absolute; left: 0; top: 0; margin: 0; padding: 0; }',
  'ol[data-role="layers"] li > img { display: block; max-width: none; }',
].join("\n");

const LIST_ATTRIBUTES = new Set(["data-role", "data-width", "data-height", "data-ppi"]);
const LAYER_ATTRIBUTES = new Set([
  "data-kind",
  "data-name",
  "data-src",
  "data-x",
  "data-y",
  "data-width",
  "data-height",
  "data-opacity",
  "data-visibility",
  "data-blend",
]);
const GROUP_ATTRIBUTES = new Set([
  "data-kind",
  "data-name",
  "data-opacity",
  "data-visibility",
  "data-blend",
  "data-isolation",
]);
const INTEGER = /^-?\d+$/;
const POSITIVE = /^[1-9]\d*$/;
const OPACITY = /^(?:0|1|0?\.\d+|[01]\.\d*)$/;
const VISIBILITY = /^(?:visible|hidden)$/;
const BLEND = new RegExp(`^(?:${BLEND_MODES.join("|")})$`);
const ISOLATION = /^(?:isolate|pass-through)$/;

interface Attribute {
  name: string;
  value: string;
  /** From the name's first character to the value's last, quotes included. */
  start: number;
  end: number;
}

interface StartTag {
  start: number;
  /** Just past its `>`, or the text's end. */
  end: number;
  /** Where a new attribute goes: before `>` or `/>`. */
  insertAt: number;
  attributes: Attribute[];
}

interface LayerSource {
  start: number;
  end: number;
  tag: StartTag;
  image?: StartTag;
  /** A group's own list of layers. */
  list?: ListSource;
  /** Where an `<img>`, or a group's list, goes when the layer has none. */
  contentEnd: number;
}

interface ListSource {
  tag: StartTag;
  contentStart: number;
  contentEnd: number;
  /** The layers listed in it, its groups' own not included. */
  layers: LayerSource[];
}

/** A canvas as read, with what a save patches. */
export interface ParsedCanvas extends CanvasFile {
  readonly html: string;
  /** The names of the layers this host can't draw, which a picture leaves
   * out and an export names. */
  readonly undrawn: readonly string[];
  readonly source?: {
    list: ListSource;
    /** Every layer's element, by its key. */
    layers: LayerSource[];
    style?: { start: number; end: number };
    headEnd?: number;
  };
}

/** Reads a canvas: blank text is a new, empty one; non-blank text that isn't
 * a canvas is undefined, never an empty canvas, which a save would write
 * over it (docs/protocol.md's "Reading and write protection"). */
export function parseCanvasFile(html: string): ParsedCanvas | undefined {
  if (!html.trim()) return { version: "1.0", metadata: [], ...DEFAULT_CANVAS_SIZE, layers: [], html, undrawn: [] };
  let root: HTMLElement;
  try {
    root = parse(html);
  } catch {
    return undefined;
  }
  const page = root.querySelector("html");
  if (page?.getAttribute("data-format") !== "canvas") return undefined;
  const version = page.getAttribute("data-format-version") || "1.0";
  const name = root.querySelector("head > title")?.textContent.trim() || undefined;
  const metadata = readMetadataBlock(root);
  const found = root.querySelector("head");
  const head = written(html, found) ? found : undefined;
  const style = head?.childNodes.find((node): node is HTMLElement => isElement(node) && node.tagName === "STYLE");

  const list = root.querySelector('ol[data-role="layers"]');
  if (!list) {
    const readOnly = "It has no layer list.";
    return { version, name, metadata, width: 0, height: 0, layers: [], readOnly, html, undrawn: [] };
  }

  const listTag = readStartTag(html, list.range[0]);
  const problems: string[] = [];
  if (isNewerFormatVersion(version)) problems.push(`It is format version ${version}, newer than this Pragma writes.`);
  const unknownOnList = listTag.attributes.find((a) => a.name.startsWith("data-") && !LIST_ATTRIBUTES.has(a.name));
  if (unknownOnList)
    problems.push(`Its layer list uses ${unknownOnList.name}, which this version of Pragma can't draw.`);
  const width = value(listTag, "data-width");
  const height = value(listTag, "data-height");
  if (!POSITIVE.test(width ?? "") || !POSITIVE.test(height ?? ""))
    problems.push("Its size isn't two whole numbers of pixels.");
  const ppi = value(listTag, "data-ppi")?.trim();
  if (ppi !== undefined && !POSITIVE.test(ppi))
    problems.push(`Its layer list sets data-ppi to "${ppi}", which this version of Pragma can't read.`);

  const undrawn: string[] = [];
  const sources: LayerSource[] = [];
  const read = readList(html, list, { problems, undrawn, sources });

  return {
    version,
    name,
    metadata,
    width: Number(width) || 0,
    height: Number(height) || 0,
    ...(ppi !== undefined && POSITIVE.test(ppi) ? { ppi: Number(ppi) } : {}),
    layers: read.layers,
    readOnly: problems[0],
    html,
    undrawn,
    source: {
      list: read.list,
      layers: sources,
      style: style && { start: style.range[0], end: style.range[1] },
      headEnd: head && closingTagStart(html, readStartTag(html, head.range[0]).end, head.range[1], "head"),
    },
  };
}

// A list's layers, each element's key its place among every layer element
// in the file, a group's before its own layers'. What can't be drawn is
// named in `found`, and a group that can't be drawn isn't read into.
function readList(
  html: string,
  list: HTMLElement,
  found: { problems: string[]; undrawn: string[]; sources: LayerSource[] },
): { list: ListSource; layers: CanvasLayer[] } {
  const tag = readStartTag(html, list.range[0]);
  const source: ListSource = {
    tag,
    contentStart: tag.end,
    contentEnd: closingTagStart(html, tag.end, list.range[1], "ol"),
    layers: [],
  };
  const layers: CanvasLayer[] = [];
  for (const item of list.childNodes.filter((node): node is HTMLElement => isElement(node) && node.tagName === "LI")) {
    const key = found.sources.length;
    const itemTag = readStartTag(html, item.range[0]);
    const img = item.childNodes.find((node): node is HTMLElement => isElement(node) && node.tagName === "IMG");
    const layer: LayerSource = {
      start: item.range[0],
      end: item.range[1],
      tag: itemTag,
      image: img && readStartTag(html, img.range[0]),
      contentEnd: closingTagStart(html, itemTag.end, item.range[1], "li"),
    };
    found.sources.push(layer);
    source.layers.push(layer);
    const read = readLayer(itemTag, key);
    if ("problem" in read) {
      found.problems.push(read.problem);
      found.undrawn.push(read.name);
      continue;
    }
    if (read.kind === "group") {
      const inner = item.childNodes.find((node): node is HTMLElement => isElement(node) && node.tagName === "OL");
      if (inner) {
        const within = readList(html, inner, found);
        layer.list = within.list;
        read.layers = within.layers;
      }
    }
    layers.push(read);
  }
  return { list: source, layers };
}

// A layer's element as a layer, or why the host can't draw it, with the
// name it goes by. A group's layers are read apart.
function readLayer(tag: StartTag, key: number): CanvasLayer | { problem: string; name: string } {
  const named = value(tag, "data-name");
  const src = value(tag, "data-src")?.trim();
  const name = named || (src ? imageName(src) : `Layer ${key + 1}`);
  const label = named ? `Layer "${named}"` : `Layer ${key + 1}`;
  const refuse = (problem: string) => ({ problem, name });
  const kind = value(tag, "data-kind")?.trim();
  if (kind !== undefined && kind !== "image" && kind !== "group") {
    return refuse(`${label} is a ${kind} layer, which this version of Pragma can't draw.`);
  }
  const group = kind === "group";
  const known = group ? GROUP_ATTRIBUTES : LAYER_ATTRIBUTES;
  const unknown = tag.attributes.find((a) => a.name.startsWith("data-") && !known.has(a.name));
  if (unknown) return refuse(`${label} uses ${unknown.name}, which this version of Pragma can't draw.`);
  if (!group && !src) return refuse(`${label} names no image.`);
  const x = value(tag, "data-x") ?? "0";
  const y = value(tag, "data-y") ?? "0";
  const opacity = value(tag, "data-opacity") ?? "1";
  const visibility = value(tag, "data-visibility") ?? "visible";
  const blend = value(tag, "data-blend") ?? "normal";
  const isolation = value(tag, "data-isolation") ?? "isolate";
  const width = value(tag, "data-width");
  const height = value(tag, "data-height");
  if ((width === undefined) !== (height === undefined)) {
    const [set, unset] = width === undefined ? ["data-height", "data-width"] : ["data-width", "data-height"];
    return refuse(`${label} sets ${set} without ${unset}, which this version of Pragma can't draw.`);
  }
  for (const [attribute, written, valid] of [
    ["data-x", x, INTEGER],
    ["data-y", y, INTEGER],
    ["data-opacity", opacity, OPACITY],
    ["data-visibility", visibility, VISIBILITY],
    ["data-blend", blend, BLEND],
    ["data-isolation", isolation, ISOLATION],
    ["data-width", width ?? "1", POSITIVE],
    ["data-height", height ?? "1", POSITIVE],
  ] as const) {
    if (!valid.test(written.trim()) || (attribute === "data-opacity" && Number(written) > 1)) {
      return refuse(`${label} sets ${attribute} to "${written}", which this version of Pragma can't draw.`);
    }
  }
  const fields = {
    name,
    opacity: Number(opacity),
    ...(blend.trim() === "normal" ? {} : { blend: blend.trim() as BlendMode }),
    ...(visibility.trim() === "hidden" ? { hidden: true } : {}),
    key,
  };
  if (group) {
    const mode = isolation.trim() === "pass-through" ? "pass-through" : "isolate";
    return { kind: "group", ...fields, isolation: mode, layers: [] };
  }
  const size = width === undefined ? {} : { width: Number(width), height: Number(height) };
  return {
    ...fields,
    name: named ?? imageName(src as string),
    src: src as string,
    x: Number(x),
    y: Number(y),
    ...size,
  };
}

/** Every layer, groups included, each group before its own layers. */
export function everyLayer(layers: readonly CanvasLayer[]): CanvasLayer[] {
  return layers.flatMap((layer) => (layer.kind === "group" ? [layer, ...everyLayer(layer.layers)] : [layer]));
}

/** The image layers a picture of the canvas draws, top first: each shown, in
 * groups that are shown. */
export function drawnImages(layers: readonly CanvasLayer[]): CanvasImageLayer[] {
  return layers.flatMap((layer) => {
    if (layer.hidden) return [];
    return layer.kind === "group" ? drawnImages(layer.layers) : [layer];
  });
}

/** The layers with each image layer, in groups too, passed through `change`. */
export function mapImages(
  layers: readonly CanvasLayer[],
  change: (layer: CanvasImageLayer) => CanvasImageLayer,
): CanvasLayer[] {
  return layers.map((layer) =>
    layer.kind === "group" ? { ...layer, layers: mapImages(layer.layers, change) } : change(layer),
  );
}

/** Whether a group draws as one picture blended into what lies beneath it:
 * when marked so, and whenever its opacity or blending needs it to. */
export function isIsolated(group: Pick<CanvasGroup, "isolation" | "opacity" | "blend">): boolean {
  return group.isolation === "isolate" || group.opacity < 1 || (group.blend ?? "normal") !== "normal";
}

// A path's file name without its extension: a layer's name when it has none.
function imageName(src: string): string {
  const file = src.split(/[/\\]/).at(-1) ?? src;
  const dot = file.lastIndexOf(".");
  return decodeURIComponentSafe(dot > 0 ? file.slice(0, dot) : file);
}

function decodeURIComponentSafe(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Every layer's `data-src` as written, one this host can't draw included:
 * the paths the canvas holds, as a delete's warning and a move read them. */
export function canvasPaths(canvas: ParsedCanvas): string[] {
  return (canvas.source?.layers ?? []).flatMap(({ tag }) => {
    const src = value(tag, "data-src")?.trim();
    return src ? [src] : [];
  });
}

/** Where a layer's image is, read from the canvas at `canvasPath`, or
 * undefined when its path names nothing. */
export function layerAddress(src: string, canvasPath: string): ReturnType<typeof readWrittenPath> {
  return readWrittenPath(dirnameOf(canvasPath), src, "markdown");
}

/** The `<img src>` a layer's path derives: relative from the canvas's folder
 * for an image in the canvas's own root, so the file opened from disk finds
 * it wherever it sits; none for a library image or a path naming nothing. */
export function derivedImageSrc(src: string, canvasPath: string): string | undefined {
  const target = layerAddress(src, canvasPath)?.target;
  const canvas = parseRootedPath(canvasPath);
  if (!target || !sameRoot(target.root, canvas.root) || isLibraryRoot(target.root)) return undefined;
  const from = dirnameOf(canvas.path);
  const fromSegments = from === "" ? [] : from.split("/");
  const toSegments = target.path.split("/");
  let shared = 0;
  while (
    shared < fromSegments.length &&
    shared < toSegments.length - 1 &&
    fromSegments[shared] === toSegments[shared]
  ) {
    shared++;
  }
  const hops = fromSegments.slice(shared).map(() => "..");
  return [...hops, ...toSegments.slice(shared).map(encodeSegment)].join("/");
}

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/\(/g, "%28").replace(/\)/g, "%29");
}

/** An image layer's inline `style`: its offset, opacity, blending,
 * visibility and stacking position. */
export function layerStyle(
  layer: Pick<CanvasImageLayer, "x" | "y" | "opacity" | "blend" | "hidden">,
  stack: number,
): string {
  return [`left: ${layer.x}px`, `top: ${layer.y}px`, ...drawing(layer, stack)].join("; ");
}

/** A group's inline `style`, empty for a pass-through one that is shown. A
 * pass-through group takes no stacking position, which would isolate it. */
export function groupStyle(
  group: Pick<CanvasGroup, "isolation" | "opacity" | "blend" | "hidden">,
  stack: number | undefined,
): string {
  if (isIsolated(group)) return drawing(group, stack).join("; ");
  return group.hidden ? "visibility: hidden" : "";
}

function drawing(layer: Pick<CanvasImageLayer, "opacity" | "blend" | "hidden">, stack: number | undefined): string[] {
  const parts: string[] = [];
  if (layer.opacity !== 1) parts.push(`opacity: ${formatNumber(layer.opacity)}`);
  if (layer.blend && layer.blend !== "normal") parts.push(`mix-blend-mode: ${layer.blend}`);
  if (layer.hidden) parts.push("visibility: hidden");
  if (stack !== undefined) parts.push(`z-index: ${stack}`);
  return parts;
}

/** Each layer's stacking position, counted from 1 at the bottom of the
 * canvas or of the isolated group it sits in. A pass-through group's layers
 * are counted with those around the group, so they paint among them; the
 * group itself has none. */
export function stackPositions(layers: readonly CanvasLayer[]): Map<CanvasLayer, number> {
  const positions = new Map<CanvasLayer, number>();
  const count = (list: readonly CanvasLayer[], from: number): number => {
    let next = from;
    for (const layer of list.toReversed()) {
      if (layer.kind === "group" && !isIsolated(layer)) {
        next = count(layer.layers, next);
        continue;
      }
      positions.set(layer, next++);
      if (layer.kind === "group") count(layer.layers, 1);
    }
    return next;
  };
  count(layers, 1);
  return positions;
}

/** The layer list's inline `style`: the canvas's size. */
export function listStyle(width: number, height: number): string {
  return `width: ${width}px; height: ${height}px`;
}

function formatNumber(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

interface Writing {
  html: string;
  sources: LayerSource[];
  read: Map<number, CanvasLayer>;
  seen: Set<number>;
  stacks: Map<CanvasLayer, number>;
  canvasPath: string;
}

/** The file after `edit`, patched into the text `parsed` was read from, or
 * written whole for a blank file. Throws for a canvas read read-only. */
export function writeCanvas(parsed: ParsedCanvas, edit: CanvasEdit, canvasPath: string): string {
  if (parsed.readOnly) throw new Error(`This canvas is read-only: ${parsed.readOnly}`);
  const { source } = parsed;
  if (!source) return newCanvasHtml({ name: parsed.name, metadata: parsed.metadata, ...edit }, canvasPath);
  const { html } = parsed;
  const { list } = source;
  const read = new Map<number, CanvasLayer>();
  for (const layer of everyLayer(parsed.layers)) if (layer.key !== undefined) read.set(layer.key, layer);
  const writing: Writing = {
    html,
    sources: source.layers,
    read,
    seen: new Set(),
    stacks: stackPositions(edit.layers),
    canvasPath,
  };
  const content = listContent(writing, list, edit.layers);
  const ppi = edit.ppi === undefined ? parsed.ppi : (edit.ppi ?? undefined);
  const listTag = patchTag(html, list.tag, [
    ["data-width", String(edit.width), true],
    ["data-height", String(edit.height), true],
    ["data-ppi", ppi === undefined ? undefined : String(ppi), ppi !== parsed.ppi],
    ["style", listStyle(edit.width, edit.height), true],
  ]);

  const edits: { start: number; end: number; text: string }[] = [
    { start: list.tag.start, end: list.tag.end, text: listTag },
    { start: list.contentStart, end: list.contentEnd, text: content },
  ];
  const sheet = `<style>\n${CANVAS_STYLESHEET}\n</style>`;
  if (source.style) {
    if (html.slice(source.style.start, source.style.end) !== sheet) edits.push({ ...source.style, text: sheet });
  } else if (source.headEnd !== undefined) {
    edits.push({ start: source.headEnd, end: source.headEnd, text: `  ${sheet}\n` });
  }
  return applyEdits(html, edits);
}

// A list's content holding `layers`, each kept element patched where its
// text now goes, so a layer moved into or out of a group moves whole.
function listContent(writing: Writing, list: ListSource, layers: readonly CanvasLayer[]): string {
  const { html } = writing;
  const indent = list.layers.length ? lineIndent(html, list.layers[0].start) : `${lineIndent(html, list.tag.start)}  `;
  return rebuildList(
    html,
    list,
    layers.map((layer) => writeLayer(writing, layer, indent)),
  );
}

function writeLayer(writing: Writing, layer: CanvasLayer, indent: string): string {
  if (layer.key === undefined) {
    return newLayerHtml(layer, writing.stacks, writing.canvasPath, indent, (each, at) => writeLayer(writing, each, at));
  }
  const from = writing.sources[layer.key];
  const was = writing.read.get(layer.key);
  if (!from || !was || writing.seen.has(layer.key) || (was.kind === "group") !== (layer.kind === "group")) {
    throw new Error(`No layer ${layer.key} to keep`);
  }
  writing.seen.add(layer.key);
  if (layer.kind === "group") return patchGroup(writing, from, was as CanvasGroup, layer);
  return patchLayer(writing, from, was as CanvasImageLayer, layer);
}

// The list's content with `items` in its layers' places: each gap between
// elements stays where it was, a layer added past the old count takes the
// last gap's shape, and one removed takes its gap with it.
function rebuildList(html: string, list: ListSource, items: string[]): string {
  const { layers } = list;
  if (layers.length === 0) {
    const inside = html.slice(list.contentStart, list.contentEnd);
    const indent = lineIndent(html, list.tag.start);
    if (items.length === 0) return inside;
    return `${items.map((item) => `\n${indent}  ${item}`).join("")}\n${indent}`;
  }
  const lead = html.slice(list.contentStart, layers[0].start);
  const tail = html.slice(layers[layers.length - 1].end, list.contentEnd);
  const gaps = layers.slice(1).map((layer, i) => html.slice(layers[i].end, layer.start));
  const gap = gaps.at(-1) ?? `\n${lineIndent(html, layers[0].start)}`;
  if (items.length === 0) return lead.replace(/\S[\s\S]*$/, "") + tail.replace(/^\s*/, "");
  return lead + items.map((item, i) => (i === 0 ? item : (gaps[i - 1] ?? gap) + item)).join("") + tail;
}

function lineIndent(html: string, at: number): string {
  const lineStart = html.lastIndexOf("\n", at - 1) + 1;
  return /^[ \t]*/.exec(html.slice(lineStart, at))?.[0] ?? "";
}

// What a layer's element says about its drawing, as `[name, value, changed]`
// for patchTag: a value at its default is left out.
function drawingAttributes(layer: CanvasLayer, was: CanvasLayer): [string, string | undefined, boolean][] {
  const blend = layer.blend ?? "normal";
  return [
    ["data-name", layer.name, layer.name !== was.name],
    ["data-opacity", formatNumber(layer.opacity), layer.opacity !== was.opacity],
    ["data-blend", blend === "normal" ? undefined : blend, blend !== (was.blend ?? "normal")],
    ["data-visibility", layer.hidden ? "hidden" : undefined, Boolean(layer.hidden) !== Boolean(was.hidden)],
  ];
}

function patchLayer(writing: Writing, from: LayerSource, was: CanvasImageLayer, layer: CanvasImageLayer): string {
  const { html } = writing;
  const element = html.slice(from.start, from.end);
  const at = (n: number) => n - from.start;
  const tag = patchTag(html, from.tag, [
    ...drawingAttributes(layer, was),
    ["data-src", layer.src, layer.src !== was.src],
    ["data-x", String(layer.x), layer.x !== was.x],
    ["data-y", String(layer.y), layer.y !== was.y],
    ["data-width", layer.width === undefined ? undefined : String(layer.width), layer.width !== was.width],
    ["data-height", layer.height === undefined ? undefined : String(layer.height), layer.height !== was.height],
    ["style", layerStyle(layer, writing.stacks.get(layer) ?? 1), true],
  ]);
  const edits = [{ start: at(from.tag.start), end: at(from.tag.end), text: tag }];
  const src = derivedImageSrc(layer.src, writing.canvasPath);
  if (from.image) {
    const size = imageSize(layer);
    const image = patchTag(html, from.image, [
      ["src", src, true],
      ["width", size?.width, true],
      ["height", size?.height, true],
    ]);
    edits.push({ start: at(from.image.start), end: at(from.image.end), text: image });
  } else {
    edits.push({ start: at(from.contentEnd), end: at(from.contentEnd), text: imageHtml(src, layer) });
  }
  return applyEdits(element, edits);
}

// A group's element with its tag patched and its own list rebuilt; one
// written with no list gets one once it holds a layer.
function patchGroup(writing: Writing, from: LayerSource, was: CanvasGroup, group: CanvasGroup): string {
  const { html } = writing;
  const element = html.slice(from.start, from.end);
  const at = (n: number) => n - from.start;
  const style = groupStyle(group, writing.stacks.get(group));
  const tag = patchTag(html, from.tag, [
    ...drawingAttributes(group, was),
    ["data-isolation", group.isolation === "isolate" ? undefined : group.isolation, group.isolation !== was.isolation],
    ["style", style || undefined, true],
  ]);
  const edits = [{ start: at(from.tag.start), end: at(from.tag.end), text: tag }];
  if (from.list) {
    const content = listContent(writing, from.list, group.layers);
    edits.push({ start: at(from.list.contentStart), end: at(from.list.contentEnd), text: content });
  } else if (group.layers.length) {
    const indent = lineIndent(html, from.start);
    const list = newListHtml(group.layers, indent, (each, at) => writeLayer(writing, each, at));
    edits.push({ start: at(from.contentEnd), end: at(from.contentEnd), text: `${list}\n${indent}` });
  }
  return applyEdits(element, edits);
}

// A start tag with each `[name, value, wanted]` set: a changed value
// replaces the written one where it stands, an absent `data-*` is added
// before `style` and any other at the tag's end, and an undefined value
// removes it. Attributes not named, and those whose value is already right,
// keep their bytes.
function patchTag(html: string, tag: StartTag, changes: [string, string | undefined, boolean][]): string {
  const edits: { start: number; end: number; text: string }[] = [];
  const style = tag.attributes.find((a) => a.name === "style");
  for (const [name, next, wanted] of changes) {
    if (!wanted) continue;
    const found = tag.attributes.find((a) => a.name === name);
    if (next === undefined) {
      if (found) edits.push({ start: spaceBefore(html, found.start), end: found.end, text: "" });
    } else if (!found) {
      const at = style && name.startsWith("data-") ? spaceBefore(html, style.start) : tag.insertAt;
      edits.push({ start: at, end: at, text: ` ${name}="${escapeHtml(next)}"` });
    } else if (found.value !== next) {
      edits.push({ start: found.start, end: found.end, text: `${name}="${escapeHtml(next)}"` });
    }
  }
  const text = html.slice(tag.start, tag.end);
  return applyEdits(
    text,
    edits.map((e) => ({ start: e.start - tag.start, end: e.end - tag.start, text: e.text })),
  );
}

function spaceBefore(html: string, at: number): number {
  let start = at;
  while (start > 0 && /\s/.test(html[start - 1])) start--;
  return start;
}

function applyEdits(text: string, edits: { start: number; end: number; text: string }[]): string {
  let out = text;
  // From the end, so each edit's offsets still hold; a stable sort keeps
  // insertions at one place in the order they were asked for, reversed.
  for (const edit of [...edits].reverse().sort((a, b) => b.start - a.start)) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return out;
}

function imageHtml(src: string | undefined, layer: CanvasImageLayer): string {
  const size = imageSize(layer);
  const attributes = [
    ...(src === undefined ? [] : [`src="${escapeHtml(src)}"`]),
    'alt=""',
    ...(size ? [`width="${size.width}" height="${size.height}"`] : []),
  ];
  return `<img ${attributes.join(" ")}>`;
}

/** The `width` and `height` an image layer's `<img>` takes: its size, when it
 * sets one. A browser draws an image at the size its element is given. */
export function imageSize(
  layer: Pick<CanvasImageLayer, "width" | "height">,
): { width: string; height: string } | undefined {
  if (layer.width === undefined || layer.height === undefined) return undefined;
  return { width: String(layer.width), height: String(layer.height) };
}

// A new layer's element, its first line at `indent`: a group's own list
// takes the lines after it, each of its layers written by `child`, so one
// kept from the file keeps its text.
function newLayerHtml(
  layer: CanvasLayer,
  stacks: Map<CanvasLayer, number>,
  canvasPath: string,
  indent: string,
  child: (layer: CanvasLayer, indent: string) => string = (each, at) =>
    newLayerHtml(each, stacks, canvasPath, at, child),
): string {
  const attributes = layer.kind === "group" ? ['data-kind="group"'] : [];
  attributes.push(`data-name="${escapeHtml(layer.name)}"`);
  if (layer.kind !== "group") {
    attributes.push(`data-src="${escapeHtml(layer.src)}"`);
    if (layer.x !== 0) attributes.push(`data-x="${layer.x}"`);
    if (layer.y !== 0) attributes.push(`data-y="${layer.y}"`);
    if (layer.width !== undefined && layer.height !== undefined) {
      attributes.push(`data-width="${layer.width}"`, `data-height="${layer.height}"`);
    }
  }
  if (layer.opacity !== 1) attributes.push(`data-opacity="${formatNumber(layer.opacity)}"`);
  if (layer.blend && layer.blend !== "normal") attributes.push(`data-blend="${layer.blend}"`);
  if (layer.kind === "group" && layer.isolation !== "isolate") attributes.push(`data-isolation="${layer.isolation}"`);
  if (layer.hidden) attributes.push('data-visibility="hidden"');
  if (layer.kind !== "group") {
    attributes.push(`style="${layerStyle(layer, stacks.get(layer) ?? 1)}"`);
    return `<li ${attributes.join(" ")}>${imageHtml(derivedImageSrc(layer.src, canvasPath), layer)}</li>`;
  }
  const style = groupStyle(layer, stacks.get(layer));
  if (style) attributes.push(`style="${style}"`);
  return `<li ${attributes.join(" ")}>${newListHtml(layer.layers, indent, child)}\n${indent}</li>`;
}

// A group's new list, on the lines after its element's start at `indent`.
function newListHtml(
  layers: readonly CanvasLayer[],
  indent: string,
  child: (layer: CanvasLayer, indent: string) => string,
): string {
  const inner = `${indent}    `;
  const items = layers.map((layer) => `\n${inner}${child(layer, inner)}`).join("");
  return `\n${indent}  <ol>${items}\n${indent}  </ol>`;
}

/** A new canvas file, written whole. */
export function newCanvasHtml(
  canvas: CanvasEdit & { name?: string; metadata?: readonly MetadataEntry[] },
  canvasPath: string,
): string {
  const stacks = stackPositions(canvas.layers);
  const layers = canvas.layers.map((layer) => `    ${newLayerHtml(layer, stacks, canvasPath, "    ")}\n`).join("");
  const ppi = canvas.ppi ? ` data-ppi="${canvas.ppi}"` : "";
  const size = `data-width="${canvas.width}" data-height="${canvas.height}"${ppi}`;
  return `<!DOCTYPE html>
<html data-format="canvas" data-format-version="1.0">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(canvas.name ?? "")}</title>
  <style>
${CANVAS_STYLESHEET}
</style>
</head>
<body>

${metadataBlock(canvas.metadata ? [...canvas.metadata] : [])}

  <ol data-role="layers" ${size} style="${listStyle(canvas.width, canvas.height)}">
${layers}  </ol>

</body>
</html>
`;
}

function isElement(node: unknown): node is HTMLElement {
  return typeof node === "object" && node !== null && "tagName" in node && typeof node.tagName === "string";
}

function value(tag: StartTag, name: string): string | undefined {
  return tag.attributes.find((a) => a.name === name)?.value;
}

// Where an element's closing tag `</name>` starts, when its text ends in one;
// otherwise its end.
function closingTagStart(html: string, contentStart: number, end: number, name: string): number {
  const close = end - name.length - 3;
  return close >= contentStart && html.slice(close, end).toLowerCase() === `</${name}>` ? close : end;
}

// An element the parser found in the text itself, not one it supplied.
function written(html: string, element: HTMLElement | undefined | null): element is HTMLElement {
  return !!element && element.range[0] >= 0 && html[element.range[0]] === "<";
}

// A start tag's attributes with their places, read as HTML reads them: a
// name runs to whitespace, `/`, `>` or `=`; a value is quoted or runs to
// whitespace or `>`; a name written twice keeps its first value.
function readStartTag(html: string, start: number): StartTag {
  let i = start + 1;
  while (i < html.length && /[A-Za-z0-9-]/.test(html[i])) i++;
  const attributes: Attribute[] = [];
  let insertAt = i;
  while (i < html.length) {
    while (i < html.length && /[\s/]/.test(html[i])) i++;
    if (i >= html.length || html[i] === ">") break;
    const nameStart = i;
    while (i < html.length && !/[\s/>=]/.test(html[i])) i++;
    const name = html.slice(nameStart, i).toLowerCase();
    let j = i;
    while (j < html.length && /\s/.test(html[j])) j++;
    let raw = "";
    if (html[j] === "=") {
      j++;
      while (j < html.length && /\s/.test(html[j])) j++;
      const quote = html[j];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, j + 1);
        const stop = close === -1 ? html.length : close;
        raw = html.slice(j + 1, stop);
        i = Math.min(stop + 1, html.length);
      } else {
        const valueStart = j;
        while (j < html.length && !/[\s>]/.test(html[j])) j++;
        raw = html.slice(valueStart, j);
        i = j;
      }
    }
    if (!attributes.some((a) => a.name === name)) {
      attributes.push({ name, value: decodeHTMLAttribute(raw), start: nameStart, end: i });
    }
    insertAt = i;
  }
  const end = Math.min(i + 1, html.length);
  return { start, end, insertAt, attributes };
}
