// An SVG's own size, read as a browser reads it: its root's width and
// height in CSS pixels, with its viewBox's shape filling in a missing one.
// One with neither has no size a browser agrees on, and is given its
// viewBox's extent, else the box a browser draws an image in with no size.
//
// Only the root's start tag is read, never the document parsed, so an SVG
// loads and runs nothing here.
import { readStartTag, type StartTag } from "./startTag.ts";

export interface SvgSize {
  width: number;
  height: number;
}

/** The box a browser draws an SVG in when it gives neither a size nor a
 * viewBox. */
export const DEFAULT_SVG_SIZE: SvgSize = { width: 300, height: 150 };

// A percentage, `auto` or a font-relative unit gives no length of its own.
const LENGTH = /^\s*(\d+\.?\d*|\.\d+)(e[+-]?\d+)?(px|pt|pc|mm|cm|in|q)?\s*$/i;
const PIXELS_PER: Record<string, number> = {
  px: 1,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  q: 96 / 101.6,
  pt: 96 / 72,
  pc: 16,
};

/** A width or height in CSS pixels, at 96 per inch; undefined for one that
 * sets no length of its own. */
export function svgLength(value: string | null | undefined): number | undefined {
  const match = value == null ? null : LENGTH.exec(value);
  if (!match) return undefined;
  return Number(match[1] + (match[2] ?? "")) * PIXELS_PER[(match[3] ?? "px").toLowerCase()];
}

/** A viewBox's width and height, when both are above 0. */
export function viewBoxSize(value: string | null | undefined): SvgSize | undefined {
  const box = (value ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const [width, height] = box.slice(2);
  return box.length === 4 && box.every(Number.isFinite) && width > 0 && height > 0 ? { width, height } : undefined;
}

/** What an SVG's root says about its size, as written. */
export interface SvgRoot {
  width?: string;
  height?: string;
  viewBox?: string;
  tag: StartTag;
}

/** The size an SVG is drawn at when nothing else sizes it. */
export function svgOwnSize(root: Partial<SvgRoot>): SvgSize {
  const width = positive(svgLength(root.width));
  const height = positive(svgLength(root.height));
  const box = viewBoxSize(root.viewBox);
  if (width && height) return { width, height };
  if (width && box) return { width, height: (width * box.height) / box.width };
  if (height && box) return { width: (height * box.width) / box.height, height };
  if (box) return box;
  return { width: width ?? DEFAULT_SVG_SIZE.width, height: height ?? DEFAULT_SVG_SIZE.height };
}

function positive(n: number | undefined): number | undefined {
  return n !== undefined && n > 0 ? n : undefined;
}

/** The root `<svg>` element's start tag, past any declaration, comment and
 * doctype; undefined for text that doesn't open with one. */
export function readSvgRoot(text: string): SvgRoot | undefined {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (;;) {
    while (i < text.length && /\s/.test(text[i])) i++;
    const close = text.startsWith("<?", i)
      ? text.indexOf("?>", i) + 2
      : text.startsWith("<!--", i)
        ? text.indexOf("-->", i) + 3
        : text.startsWith("<!", i)
          ? declarationEnd(text, i)
          : undefined;
    if (close === undefined) break;
    if (close <= i) return undefined;
    i = close;
  }
  if (!/^<(?:[A-Za-z_][\w.-]*:)?svg[\s/>]/.test(text.slice(i, i + 64))) return undefined;
  const tag = readStartTag(text, i);
  const value = (name: string) => tag.attributes.find((a) => a.name === name)?.value;
  return { width: value("width"), height: value("height"), viewBox: value("viewbox"), tag };
}

// Just past a doctype's `>`, its internal subset and quoted parts skipped;
// 0 when it doesn't end.
function declarationEnd(text: string, from: number): number {
  let depth = 0;
  let quote: string | undefined;
  for (let i = from + 2; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = undefined;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "[") depth++;
    else if (c === "]") depth--;
    else if (c === ">" && depth <= 0) return i + 1;
  }
  return 0;
}

/** The SVG's text with its root sized `size` times `scale`, in CSS pixels,
 * and a viewBox that draws it as a browser does in an image `size` large.
 * One with no viewBox is stretched to fill the image from its own width and
 * height, the image's standing in for one it doesn't set. Undefined for text
 * that doesn't open with an `<svg>`. */
export function svgAtSize(text: string, size: SvgSize, scale = 1): string | undefined {
  const root = readSvgRoot(text);
  if (!root) return undefined;
  const { tag } = root;
  const own = { width: positive(svgLength(root.width)), height: positive(svgLength(root.height)) };
  const box = viewBoxSize(root.viewBox)
    ? undefined
    : `viewBox="0 0 ${own.width ?? size.width} ${own.height ?? size.height}" preserveAspectRatio="none"`;
  const dropped = new Set(["width", "height", "style", ...(box ? ["viewbox", "preserveaspectratio"] : [])]);
  let opened = text.slice(tag.start, tag.insertAt);
  for (const attribute of [...tag.attributes].reverse()) {
    if (!dropped.has(attribute.name)) continue;
    let from = attribute.start - tag.start;
    while (from > 0 && /\s/.test(opened[from - 1])) from--;
    opened = opened.slice(0, from) + opened.slice(attribute.end - tag.start);
  }
  const length = (n: number) => String(Math.round(n * scale * 1000) / 1000);
  const width = length(size.width);
  const height = length(size.height);
  // The size goes in the root's style too, as important: a width or height
  // its CSS sets beats the attributes, and the image would then be drawn at
  // that size and stretched to `size`.
  const written = tag.attributes
    .find((a) => a.name === "style")
    ?.value.trim()
    .replace(/;+$/, "");
  const style = `${written ? `${xmlAttribute(written)}; ` : ""}width: ${width}px !important; height: ${height}px !important`;
  const added = ` width="${width}" height="${height}" style="${style}"${box ? ` ${box}` : ""}`;
  return text.slice(0, tag.start) + opened + added + text.slice(tag.insertAt);
}

function xmlAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
}
