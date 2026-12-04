// An `<img>` tag a note writes is an image embed, the one piece of HTML a
// reader draws. Reading view and the link index both read a tag here, so what
// the page shows as a picture is exactly what a move rewrites.

export interface HtmlImage {
  /** The tag's span in the HTML it was read from. */
  from: number;
  to: number;
  /** The `src` value's span and text as written, its quotes left out. */
  src?: { from: number; to: number; raw: string };
  /** The `alt` value as written, entities and all. */
  alt: string;
  /** Pixels, or a percentage of the column. */
  width?: string;
  height?: string;
}

const NAME = String.raw`[^\s"'>/=]+`;
const VALUE = String.raw`"[^"]*"|'[^']*'|[^\s"'=<>\x60]+`;
const ATTRIBUTE = String.raw`\s+${NAME}(?:\s*=\s*(?:${VALUE}))?`;
const IMG_TAG = new RegExp(String.raw`<img(?=[\s/>])(?:${ATTRIBUTE})*\s*/?>`, "iy");
const ATTRIBUTES = new RegExp(String.raw`\s+(${NAME})(?:\s*=\s*(${VALUE}))?`, "g");

const SIZE = /^\d+%?$/;

/** The `<img>` tags in `html`, a block or an inline tag of HTML, or undefined
 * when it holds any other tag: that HTML reads as text, the tags around a
 * wrapped image included. */
export function htmlImages(html: string): HtmlImage[] | undefined {
  const images: HtmlImage[] = [];
  // Where a tag of any kind opens: a comment or a closing tag is HTML too.
  const opens = /<[A-Za-z/!?]/g;
  for (let open = opens.exec(html); open; open = opens.exec(html)) {
    IMG_TAG.lastIndex = open.index;
    const tag = IMG_TAG.exec(html);
    if (!tag) return undefined;
    images.push(readImage(tag[0], open.index));
    opens.lastIndex = IMG_TAG.lastIndex;
  }
  return images.length > 0 ? images : undefined;
}

// An attribute written twice keeps its first value, as HTML reads it.
function readImage(tag: string, at: number): HtmlImage {
  const image: HtmlImage = { from: at, to: at + tag.length, alt: "" };
  const seen = new Set<string>();
  for (const attribute of tag.slice(4).matchAll(ATTRIBUTES)) {
    const name = attribute[1].toLowerCase();
    if (seen.has(name)) continue;
    seen.add(name);
    const written = attribute[2] ?? "";
    const quoted = written.startsWith('"') || written.startsWith("'");
    const value = quoted ? written.slice(1, -1) : written;
    if (name === "src") {
      const to = at + 4 + (attribute.index ?? 0) + attribute[0].length - (quoted ? 1 : 0);
      image.src = { from: to - value.length, to, raw: value };
    } else if (name === "alt") {
      image.alt = value;
    } else if ((name === "width" || name === "height") && SIZE.test(value.trim())) {
      image[name] = value.trim();
    }
  }
  return image;
}
