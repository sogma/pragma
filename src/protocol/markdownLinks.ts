// Every reference a Markdown document makes to another file, located in the
// source text. Parsed, not regex-scanned: a fenced block or inline code
// produces no Link node, so `[[x]]` inside one is never taken for a
// reference. Markdown only — Fountain spells its Notes `[[...]]` too, and a
// screenplay's "[[cut this?]]" is prose, not a link.
import type { SyntaxNode, Tree } from "@lezer/common";
import { parser, Table } from "@lezer/markdown";
import { documentBody } from "./frontmatter.ts";
import { htmlImages } from "./htmlImage.ts";
import { type InlineTag, tagsInTree } from "./inlineTags.ts";
import { mathSyntax } from "./mathSyntax.ts";
import type { PathForm } from "./relativeReference.ts";
import { unescapePipes, wikilinkPipe } from "./wikilink.ts";
import { wikilinkLabel, wikilinkSyntax } from "./wikilinkSyntax.ts";

// Math holds no reference: `$[[0,1]]$` is an interval, never a link. A table
// splits its cells at each bare `|` before a link is read, as the page does,
// so a wikilink piped with one there is none.
const markdownParser = parser.configure([Table, mathSyntax, wikilinkSyntax]);

/** A reference-style Link or Image node's label, folded as
 * `foldReferenceLabel` folds a definition's: the second bracket pair's, else
 * the link text's own (`[text][]`, `[text]`). Undefined for an inline link,
 * whose destination is in parentheses. The parser reads any bracket pair as
 * a link, so a label no definition names must read as the text it is. */
export function referenceLabel(node: SyntaxNode, doc: string): string | undefined {
  const marks = node.getChildren("LinkMark");
  if (marks.length !== 2) return undefined;
  const label = node.getChild("LinkLabel");
  const named = label && label.to - label.from > 2;
  return foldReferenceLabel(named ? doc.slice(label.from + 1, label.to - 1) : doc.slice(marks[0].to, marks[1].from));
}

/** CommonMark matches a label to its definition ignoring case and runs of
 * whitespace. Upper-casing the lower case folds what lower-casing alone
 * misses (`ß` and `SS`), as commonmark.js does. */
export function foldReferenceLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase().toUpperCase();
}

export interface MarkdownReference {
  /** A `[[target]]`, or the destination of a link, image, or reference
   * definition. The two are rewritten differently — a wikilink names a file
   * from the space root, a url names one relative to the document. */
  kind: "wikilink" | "url";
  /** The span a rewrite replaces: a wikilink's target half only, never its
   * display text; a url's own characters, never the `<>` or the title
   * beside it. */
  from: number;
  to: number;
  /** The text between `from` and `to`, exactly as written. */
  raw: string;
  /** True for the destination of an `![alt](path)` embed. A link and an
   * image share one URL node, so anything that rewrites only one of them —
   * publishing swaps an embed for an uploaded file's URL and must leave
   * prose links untouched — has nothing else to tell them apart by. */
  isImage: boolean;
  /** The explicit label, including a wikilink's display text or an HTML picture's alt text. */
  caption?: string;
  /** The whole inline link or wikilink. A definition is no visible link. */
  link?: { from: number; to: number };
  /** The whole embed, or the whole `<img>` tag. */
  embed?: { from: number; to: number };
  /** True for an `<img>` tag's `src`, an embed too. A rewrite writes it with
   * `inPlace`, since a quote would end the attribute. */
  inTag?: boolean;
}

/** `replacement` as it can stand where `reference` is written. */
export function inPlace(reference: MarkdownReference, replacement: string): string {
  return reference.inTag ? replacement.replace(/"/g, "%22").replace(/'/g, "%27") : replacement;
}

/** A link's or embed's text as Markdown holds it: a bracket or backslash
 * would end it early or escape what follows, so each is escaped. */
export function markdownLinkText(text: string): string {
  return text.replace(/[[\]\\]/g, "\\$&");
}

const isAngled = (written: string): boolean => written.length >= 2 && written.startsWith("<") && written.endsWith(">");

/** A link destination's text, without the angle brackets that may enclose it
 * so it can hold spaces (`<./a file.md>`): they delimit it, as CommonMark
 * reads them, and are no part of it. */
export function destinationText(written: string): string {
  return isAngled(written) ? written.slice(1, -1) : written;
}

/** Locates every reference in `text`, in source order. A `URL` node covers
 * inline links, images, and `[ref]: path` definitions alike; an
 * angle-bracketed destination (`<./a file.md>`) reports the span inside the
 * brackets, so a rewrite leaves them in place. An `<img>` tag reports its
 * `src` value, inside the quotes.
 *
 * Frontmatter is cut off before parsing — a Markdown parser would read a
 * YAML flow sequence (`tags: [[a, b]]`) as a wikilink — and offsets are still
 * reported against the whole document. */
export function findMarkdownReferences(text: string): MarkdownReference[] {
  return referencesIn(parseBody(text));
}

interface ParsedBody {
  body: string;
  offset: number;
  tree: Tree;
}

// Split, never parsed: what the YAML *means* is no business of this module's,
// and reading it would make a malformed block throw here. `body` is always a
// suffix of `text`, so the difference in length is where it starts.
function parseBody(text: string): ParsedBody {
  const body = documentBody(text);
  return { body, offset: text.length - body.length, tree: markdownParser.parse(body) };
}

function referencesIn({ body, offset, tree }: ParsedBody): MarkdownReference[] {
  const references: MarkdownReference[] = [];
  tree.iterate({
    enter: (ref) => {
      if (ref.name === "URL") {
        const angled = isAngled(body.slice(ref.from, ref.to));
        const from = angled ? ref.from + 1 : ref.from;
        const to = angled ? ref.to - 1 : ref.to;
        const parent = ref.node.parent;
        const image = parent?.name === "Image" ? parent : undefined;
        const link = parent?.name === "Link" ? parent : undefined;
        const marks = (image ?? link)?.getChildren("LinkMark");
        references.push({
          kind: "url",
          from: from + offset,
          to: to + offset,
          raw: body.slice(from, to),
          // The parent is Image for an embed, Link for an inline link, and
          // LinkReference for a `[ref]: path` definition. A thumbnail
          // wrapped in a link nests one inside the other, and reading the
          // immediate parent still gives each its own answer.
          isImage: !!image,
          ...(link ? { link: { from: link.from + offset, to: link.to + offset } } : {}),
          ...(image ? { embed: { from: image.from + offset, to: image.to + offset } } : {}),
          ...(marks && marks.length >= 2 ? { caption: body.slice(marks[0].to, marks[1].from) } : {}),
        });
        return false;
      }

      if (ref.name === "HTMLBlock" || ref.name === "HTMLTag") {
        for (const { src, alt, ...tag } of htmlImages(body.slice(ref.from, ref.to)) ?? []) {
          if (!src) continue;
          const from = ref.from + src.from + offset;
          references.push({
            kind: "url",
            from,
            to: from + src.raw.length,
            raw: src.raw,
            isImage: true,
            embed: { from: ref.from + tag.from + offset, to: ref.from + tag.to + offset },
            inTag: true,
            caption: alt,
          });
        }
        return false;
      }

      if (ref.name !== "Wikilink") return true;

      // The target is everything before the pipe; the pipe and the display
      // half after it are the author's, left untouched by a rewrite.
      const labelFrom = ref.from + 2;
      const label = wikilinkLabel(ref, body);
      const pipe = wikilinkPipe(label);
      const to = labelFrom + (pipe ? pipe.from : label.length);
      references.push({
        kind: "wikilink",
        from: labelFrom + offset,
        to: to + offset,
        raw: body.slice(labelFrom, to),
        link: { from: ref.from + offset, to: ref.to + offset },
        ...(pipe ? { caption: unescapePipes(label.slice(pipe.to)).trim() } : {}),
        // No `![[embed]]` form exists in pragma's Markdown, so a wikilink
        // never names an image (docs/protocol.md's Links section).
        isImage: false,
      });
      return false;
    },
  });

  return references;
}

/** One place a note names a file: a link to it, or an embed of it. */
export interface NoteLink {
  form: PathForm;
  /** The path as written, between `from` and `to`. */
  raw: string;
  from: number;
  to: number;
  embed?: true;
}

const NOT_A_PATH = /^(?!(?:lib|space):)[A-Za-z][A-Za-z0-9+.-]*:|^\/\/|^#/;

/** Whether a Markdown link's destination is a path, a `lib:` or `space:` one
 * included, and not a web link, `mailto:` and the like, or a bare `#anchor`. */
export function isPathDestination(destination: string): boolean {
  return !NOT_A_PATH.test(destination.trim());
}

/** Every path a note names, in source order: its wikilinks, its Markdown
 * links and its image embeds. A web link and a bare `#anchor` are left out.
 * The Links tab and the host's backlinks both read a note this way, so the
 * two can't disagree. */
export function linksAndEmbeds(text: string): NoteLink[] {
  return namedIn(findMarkdownReferences(text));
}

/** The files a note leads to, its embeds left out: what a reader following
 * the text goes on to, as a model's context does. */
export function noteLinks(text: string): NoteLink[] {
  return linksAndEmbeds(text).filter((link) => !link.embed);
}

function namedIn(references: readonly MarkdownReference[]): NoteLink[] {
  const named: NoteLink[] = [];
  for (const { kind, raw, from, to, isImage } of references) {
    const form = kind === "wikilink" ? "wikilink" : "markdown";
    if (form === "markdown" && !isPathDestination(raw)) continue;
    named.push({ form, raw, from, to, ...(isImage ? { embed: true } : {}) });
  }
  return named;
}

/** Every path a note names and the tags written in its text, from one parse,
 * each at its offset in the whole file. */
export function linksEmbedsAndTags(text: string): { links: NoteLink[]; tags: InlineTag[] } {
  const parsed = parseBody(text);
  const { body, offset } = parsed;
  const tags = tagsInTree(parsed.tree, (from, to) => body.slice(from, to)).map((tag) => ({
    name: tag.name,
    from: tag.from + offset,
    to: tag.to + offset,
  }));
  return { links: namedIn(referencesIn(parsed)), tags };
}

/** Applies `edits` to `text`. Each is a located reference's span and its
 * replacement; they never overlap, so applying them back to front keeps
 * every earlier offset valid. */
export function applyReferenceEdits(
  text: string,
  edits: Array<{ from: number; to: number; replacement: string }>,
): string {
  let result = text;
  for (const edit of [...edits].sort((a, b) => b.from - a.from)) {
    result = result.slice(0, edit.from) + edit.replacement + result.slice(edit.to);
  }
  return result;
}
