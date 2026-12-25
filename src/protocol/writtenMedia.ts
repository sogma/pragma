// The media paths written in a Resolve References' text and template
// (docs/flow-nodes.md), each swapped for the label its file goes under.

import { type PathForm, readWrittenPath } from "./relativeReference.ts";
import type { MediaList } from "./resolveReferencesNode.ts";
import { AUDIO_EXTENSIONS, RASTER_IMAGE_EXTENSIONS, VIDEO_EXTENSIONS } from "./types.ts";
import { unescapePipes } from "./wikilink.ts";

const EXTENSIONS = Object.keys({ ...RASTER_IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS })
  .map((extension) => extension.slice(1))
  .join("|");

// Where a path from a root can begin. `and/or`, `./x`, `~/x` and `C:/x`
// hold a slash that begins none.
const START = String.raw`(?<=^|[\s([{<"“‘«\x60,;:=|*>—])(?<!\b[A-Za-z]:)(?:/|space:|lib:[^\s/]+/)(?![\s/])`;

// A Table hands its paths on unencoded, so a space can't end one: it runs to
// the first media extension on its line. It stops short of another path, a
// link's `](` and an unfilled placeholder, or a stray `/word` would swallow
// the path after it. The `\` of a table row's `\|` is the pipe's, so it ends one.
const PATH = String.raw`${START}(?:(?!${START}|\]\(|\{\{)[^\n\r"<>|])*?\.(?:${EXTENSIONS})(?![\p{L}\p{N}_/-]|\\(?!\|)|\.[\p{L}\p{N}])`;

const CAPTION = String.raw`(?:\\.|[^[\]\\\n])*`;

// Matched by hand rather than parsed as Markdown, which reads no embed whose
// path holds a bare space and takes an indented line for code. A web address
// comes first, so nothing inside one is taken for a path.
const WRITTEN = new RegExp(
  [
    String.raw`\b[a-z][a-z0-9+.-]*://\S*`,
    String.raw`(?<empty>!?\[${CAPTION}\]\(\s*(?:<>)?\s*\)|\[\[\s*(?:\\?\|[^\]\n]*)?\]\])`,
    String.raw`!?\[(?<alt>${CAPTION})\]\(\s*<?(?<linked>${PATH})>?(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)`,
    String.raw`\[\[(?<target>${PATH})(?:\\?\|(?<label>[^\]\n]*))?\]\]`,
    `(?<bare>${PATH})`,
  ].join("|"),
  "giu",
);

/** `text` with each media path in it, bare or in a link or embed, written as
 * the label `media` lists its file under. A path that names nothing stays as
 * written, and a link or embed around no path goes: it is what a template
 * leaves of a row whose cell is empty. */
export function labelWrittenMedia(text: string, media: MediaList): string {
  return text.replace(WRITTEN, (written: string, ...rest: unknown[]) => {
    const { empty, alt, linked, target, label, bare } = rest.at(-1) as Record<string, string | undefined>;
    if (empty) return "";
    // Here a `#` or `?` comes before the extension, so it is part of the
    // name and never an anchor or query.
    const [path, form]: [string | undefined, PathForm] = linked
      ? [linked.replace(/[#?]/g, encodeURIComponent), "markdown"]
      : [target ?? bare, "wikilink"];
    const file = path && readWrittenPath("", path, form);
    if (!file) return written;
    const caption = (alt?.replace(/\\([[\]\\])/g, "$1") ?? unescapePipes(label ?? "")).trim();
    return media.add(file.target, { name: "", note: "", caption })?.label ?? written;
  });
}
