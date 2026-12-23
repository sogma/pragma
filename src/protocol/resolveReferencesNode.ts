import { type ClassPlace, type ClassRow, FILE_FIELDS, fieldLabel, measureOf } from "./class.ts";
import { fillPlaceholders } from "./datePlaceholders.ts";
import { entryNameKey, isNamed } from "./entryName.ts";
import { toSortValue } from "./folderSort.ts";
import { resolveGlossaryName } from "./glossaryNames.ts";
import { type ClassQuery, type ClassQueryFields, queryRows } from "./loadClassNode.ts";
import { applyReferenceEdits, findMarkdownReferences } from "./markdownLinks.ts";
import { noteProse, proseBlocks, sectionSpan } from "./markdownTitle.ts";
import { documentsNamedIn } from "./matchDocumentsNode.ts";
import { createNameIndex } from "./nameIndex.ts";
import type { MentionKind } from "./referenceMentions.ts";
import { formatRootPath, readWrittenPath } from "./relativeReference.ts";
import { basenameOf, dirnameOf, type RootedPath } from "./rootedPath.ts";
import {
  audioMediaTypeForPath,
  type FlowReadClassCapability,
  type FlowReadDocumentsCapability,
  MARKDOWN_EXTENSION,
  rasterImageMediaTypeForPath,
  splitDocumentName,
  videoMediaTypeForPath,
} from "./types.ts";

export const RESOLVE_REFERENCES_NODE_TYPE = "resolveReferences";
export const DEFAULT_CHILD_LIMIT = "1";
export const REFERENCE_TEMPLATE = "# Entities\n\n{{entities}}\n\n# Prompt\n\n{{prompt}}";
export const MEDIA_FORMAT = "- {{name}}: {{## Prompt}}";
const FILE_FORMAT = "{{label}} {{description}}";
// The default for a file no entity shows, which has no name to open with.
const UNNAMED_FORMAT = `- ${FILE_FORMAT}`;

export type ReferenceSource = FlowReadClassCapability | FlowReadDocumentsCapability;

export function referenceSource(config: Record<string, unknown>): ReferenceSource | undefined {
  const { classPath, folderPath } = config;
  if (typeof classPath === "string" && classPath) return { type: "readClass", path: classPath };
  if (typeof folderPath === "string" && folderPath) return { type: "readDocuments", path: folderPath };
  return undefined;
}

export interface ReferenceQuery {
  text: string;
  children?: ClassQuery;
}

interface NoteContent {
  name: string;
  path: string;
  body: string;
  /** The note's own one-line description, when it has one. */
  description?: string;
}

/** A variant of an entity: a note in the entity's folder, or a media file
 * there, which has no body. */
export interface ReferenceChild extends NoteContent {
  properties: Record<string, string>;
}

export interface ReferenceNote extends NoteContent {
  children: ReferenceChild[];
}

export interface ReferenceSelection extends ClassQueryFields {
  notes: ReferenceNote[];
}

export interface MediaReference {
  type: MentionKind;
  index: number;
  label: string;
  /** The entity the file shows, and the path of the note showing it, or the
   * file's own path for one that is a variant by itself. Both are empty for
   * a file only a path in the text or template names. */
  name: string;
  note: string;
  path: string;
  filename: string;
  caption: string;
}

const indexed = (path: string) => isNamed(basenameOf(path), "index.md");
const folderOf = (path: string) => (indexed(path) ? dirnameOf(path) : path.slice(0, -MARKDOWN_EXTENSION.length));

// A numeric comparison admits both 10 and "10". Rank them together without
// changing what an exact filter or the returned properties read.
function childSortValue(value: unknown) {
  const measure = measureOf(value);
  return measure ? ("number" in measure ? measure.number : measure.instant) : toSortValue(value);
}

// Separate children before matching. A rejected child must never enter as
// a second entity. Private homonyms still count when resolving a name.
// Only a note is an entity: a media file counts only in an entity's folder.
export function referenceMatches(
  rows: readonly ClassRow[],
  query: ReferenceQuery,
  visible: (row: ClassRow) => boolean,
  place?: ClassPlace,
): { main: ClassRow; children: ClassRow[] }[] {
  const notes = rows.filter((row) => row.kind === "note");
  const folders = query.children && new Set(notes.map((row) => entryNameKey(folderOf(row.path))));
  const candidates = new Map<string, ClassRow[]>();
  const entities = new Map<string, ClassRow>();
  for (const row of rows) {
    const parent = entryNameKey(dirnameOf(row.path));
    if (folders?.has(parent) && !indexed(row.path)) {
      if (!visible(row)) continue;
      const group = candidates.get(parent) ?? [];
      group.push(row);
      candidates.set(parent, group);
    } else if (row.kind === "note") {
      entities.set(row.path, row);
    }
  }

  const index = createNameIndex([...entities.keys()], (path) => basenameOf(folderOf(path)));
  const matches = documentsNamedIn(query.text, (name) => resolveGlossaryName(index, name));
  return matches.flatMap(({ path }) => {
    const main = entities.get(path);
    if (!main || !visible(main)) return [];
    const group = candidates.get(entryNameKey(folderOf(path)));
    const children = group && query.children ? queryRows(group, query.children, place, childSortValue).rows : [];
    return [{ main, children }];
  });
}

export function referenceKind(path: string): MentionKind | undefined {
  if (rasterImageMediaTypeForPath(path)) return "image";
  if (videoMediaTypeForPath(path)) return "video";
  if (audioMediaTypeForPath(path)) return "audio";
  return undefined;
}

// Dropping a file can supply its filename stem as the caption.
function ownCaption({ caption, filename }: Pick<MediaReference, "caption" | "filename">): string {
  const text = caption.trim();
  return isNamed(text, filename) || isNamed(text, splitDocumentName(filename).stem) ? "" : text;
}

/** Every file a prompt attaches, once each, numbered per kind in the order
 * they are added. */
export interface MediaList {
  /** The file's entry, new or already there, or undefined when it is no
   * media a prompt takes. */
  add(target: RootedPath, found: Pick<MediaReference, "name" | "note" | "caption">): MediaReference | undefined;
  references(): MediaReference[];
}

export function createMediaList(): MediaList {
  const media = new Map<string, MediaReference>();
  const counts = { image: 0, video: 0, audio: 0 };
  return {
    add(target, { name, note, caption }) {
      const type = referenceKind(target.path);
      if (!type) return undefined;
      const path = formatRootPath(target);
      const key = entryNameKey(path);
      const known = media.get(key);
      if (known) {
        // A path in the text says nothing of whose picture it is. The first
        // note showing the file does.
        if (!known.note) Object.assign(known, { name, note, caption: ownCaption(known) || caption });
        return known;
      }
      const index = ++counts[type];
      const label = `@${type}_${index}`;
      const entry = { type, index, label, name, note, path, filename: basenameOf(path), caption };
      media.set(key, entry);
      return entry;
    },
    references: () => [...media.values()],
  };
}

/** `{{## Prompt}}`: a section of a note, by its heading. */
export const SECTION_PLACEHOLDER = /\{\{#{1,6}\s+([^{}\n]*[^{}\s])\s*\}\}/g;

/** The headings `format` reads sections by. */
export const sectionsIn = (format: string): string[] => [
  ...new Set([...format.matchAll(SECTION_PLACEHOLDER)].map(([, heading]) => heading)),
];

/** The sections a format names, by heading, of each note that has one, by
 * its path. */
export type NoteSections = ReadonlyMap<string, ReadonlyMap<string, string>>;

const ENDED = /(?:^|[.!?…:;,]["'”’)\]]*)$/;
const asSentence = (text: string) => (ENDED.test(text) ? text : `${text}.`);
const ONLY_LABELS = /^(?:@\w+\s*)+$/;

// A section on one line, each block a sentence of it. A picture on a line of
// its own leads into the words after it.
const sectionText = (body: string) =>
  proseBlocks(body)
    .map((block, index, all) => (index === all.length - 1 || ONLY_LABELS.test(block) ? block : asSentence(block)))
    .join(" ");

interface LabelEdit {
  from: number;
  to: number;
  replacement: string;
}

// A clip linked from its poster is one file inside the other's span, where
// two edits would garble the text. The link takes both labels.
function withoutNested(edits: readonly LabelEdit[]): LabelEdit[] {
  const inside = (edit: LabelEdit, other: LabelEdit) =>
    edit !== other && edit.from >= other.from && edit.to <= other.to;
  return edits
    .filter((edit) => !edits.some((other) => inside(edit, other)))
    .map((edit) => {
      const held = edits.filter((other) => other === edit || inside(other, edit));
      return { ...edit, replacement: held.map(({ replacement }) => replacement).join(" ") };
    });
}

/** Adds the media `notes` show to `media`, an entity's variants right after
 * its own. A note with one of the sections under `headings` shows only what
 * they hold, written there as labels. `prose` is the notes with each clip's
 * link left out. */
export function collectNoteMedia(
  notes: readonly ReferenceNote[],
  media: MediaList,
  headings: readonly string[] = [],
): { prose: ReferenceNote[]; sections: NoteSections } {
  const sections = new Map<string, ReadonlyMap<string, string>>();
  function collect(name: string, path: string, body: string): string {
    const folder = dirnameOf(path.slice(1));
    const shown = findMarkdownReferences(body).flatMap((ref) => {
      const whole = ref.link ?? ref.embed;
      const file = readWrittenPath(folder, ref.raw, ref.kind === "wikilink" ? "wikilink" : "markdown");
      if (!whole || !file || file.folder) return [];
      const type = referenceKind(file.target.path);
      if (!type || (type === "image" ? !ref.isImage : ref.inTag)) return [];
      return [{ ref, whole, target: file.target }];
    });
    const spans = headings.flatMap((heading) => {
      const span = sectionSpan(body, heading);
      if (!span) return [];
      const holds = (at: number) => at >= span.content && at < span.to;
      const written = proseBlocks(body.slice(span.content, span.to)).length > 0;
      return written || shown.some(({ whole }) => holds(whole.from)) ? [{ ...span, heading, holds }] : [];
    });
    const labels = shown.flatMap(({ ref, whole, target }) => {
      if (spans.length && !spans.some(({ holds }) => holds(whole.from))) return [];
      const label = media.add(target, { name, note: path, caption: ref.caption ?? "" })?.label;
      return label ? [{ ...whole, replacement: label }] : [];
    });
    const texts = spans.map(({ heading, content, to, holds }) => {
      const edits = withoutNested(labels.filter(({ from }) => holds(from)));
      const own = edits.map((edit) => ({ ...edit, from: edit.from - content, to: edit.to - content }));
      return [heading, sectionText(applyReferenceEdits(body.slice(content, to), own))] as const;
    });
    if (texts.length) sections.set(path, new Map(texts));
    // A tree drop embeds pictures but links clips. Keep a dropped clip's
    // filename out of the prose even when the file repeats.
    const clips = shown.flatMap(({ ref }) => (ref.link ? [{ ...ref.link, replacement: "" }] : []));
    return clips.length ? applyReferenceEdits(body, clips) : body;
  }
  const prose = notes.map((note) => ({
    ...note,
    body: collect(note.name, note.path, note.body),
    children: note.children.map((child) => {
      if (!referenceKind(child.path)) return { ...child, body: collect(note.name, child.path, child.body) };
      const target = { root: "space" as const, path: child.path.slice(1) };
      media.add(target, { name: note.name, note: child.path, caption: "" });
      return child;
    }),
  }));
  return { prose, sections };
}

export function referenceChildLabel(child: ReferenceChild, sort?: ClassQuery["sort"]): string {
  if (!sort || !Object.hasOwn(child.properties, sort.property)) return child.name;
  const value = child.properties[sort.property];
  if (!value || sort.property === "file.name") return child.name;
  const field = FILE_FIELDS.find((field) => field.id === sort.property)?.label ?? fieldLabel(sort.property);
  const detail = `${field} ${value}`;
  return isNamed(child.name, value) || isNamed(child.name, detail) ? detail : `${child.name} (${detail})`;
}

// A media file has nothing to write out.
const writtenChildren = (note: ReferenceNote) => note.children.filter((child) => !referenceKind(child.path));

export function referenceProse(query: ReferenceQuery, notes: readonly ReferenceNote[], heading: string): string {
  return notes
    .map((note) =>
      [
        note.name,
        noteProse(note.body, heading),
        ...writtenChildren(note).flatMap((child) => [
          `${note.name} · ${referenceChildLabel(child, query.children?.sort)}`,
          noteProse(child.body),
        ]),
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n\n");
}

// What a picture shows, by its caption: that says what the picture is for,
// such as a face or a costume. One with no caption of its own takes what
// `sources` has for the note showing it. `unnamed` is the same for a line that
// opens with the name. It keeps the name in "Rory is a guard", its subject.
function describeReference(item: MediaReference, sources: ReadonlyMap<string, string>) {
  const { name } = item;
  const detail = (ownCaption(item) || sources.get(item.note) || "").replace(/\s+/g, " ");
  if (!name || !detail) return { description: name || detail, unnamed: detail };
  if (isNamed(detail, name)) return { description: name, unnamed: "" };
  const rest = entryNameKey(detail).startsWith(entryNameKey(name))
    ? detail.normalize("NFC").slice(name.normalize("NFC").length)
    : undefined;
  if (rest === undefined || /^[\p{L}\p{N}]/u.test(rest)) return { description: `${name}, ${detail}`, unnamed: detail };
  return { description: detail, unnamed: rest.match(/^(?:\s*[,:;]\s*|\s+[-–—]\s+)(\S.*)$/)?.[1] ?? detail };
}

const OWN_FIELD = /\{\{(?:label|description|caption|filename)\}\}/;

// `format` for one file of a note without the sections it names: the file's
// own fields, which stand in for a section when the format has none.
function fileFormat(format: string): string {
  let standIn = OWN_FIELD.test(format) ? "" : FILE_FORMAT;
  return format.replace(SECTION_PLACEHOLDER, () => {
    const written = standIn;
    standIn = "";
    return written;
  });
}

// A format that names the entity before anything of a file's or a note's own
// gives the entity one line: `opening` once, then `each` for every one.
function entityLineFormat(format: string): { opening: string; each: string } | undefined {
  const starts = [format.search(OWN_FIELD), format.search(SECTION_PLACEHOLDER)].filter((at) => at >= 0);
  const at = Math.min(...starts);
  const opening = starts.length ? format.slice(0, at) : "";
  return opening.includes("{{name}}") ? { opening, each: format.slice(at) } : undefined;
}

const capitalized = (text: string) => text.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());

// Each section goes in between the fields, never through them: what a note
// says may hold a placeholder of its own.
function writeFormat(
  format: string,
  fields: Record<string, string>,
  sections: ReadonlyMap<string, string> = new Map(),
): string {
  let line = "";
  let from = 0;
  const fill = (to: number) =>
    fillPlaceholders(format.slice(from, to), (key, dateFormat) =>
      dateFormat === undefined && Object.hasOwn(fields, key) ? fields[key] : undefined,
    );
  for (const { index, 0: written, 1: heading } of format.matchAll(SECTION_PLACEHOLDER)) {
    line += fill(index) + (sections.get(heading) ?? "");
    from = index + written.length;
  }
  return line + fill(format.length);
}

export function referenceValues(
  query: ReferenceQuery,
  notes: readonly ReferenceNote[],
  media: readonly MediaReference[],
  mediaFormat: string,
  sections: NoteSections = new Map(),
): Record<string, string> {
  // Only the label follows Generate's renumbering into the model's own
  // words, so the line offers no type or index to build one from by hand.
  // A bare path gets no line: only the text around it says what it shows.
  const sources = new Map<string, string>();
  for (const note of notes) {
    sources.set(note.path, note.description ?? "");
    for (const child of note.children)
      sources.set(child.path, child.description ?? referenceChildLabel(child, query.children?.sort));
  }
  const ledger = media.flatMap((item) => {
    const { description, unnamed } = describeReference(item, sources);
    if (!description) return [];
    const { label, name, caption, filename, note } = item;
    const fields = { label, description, name, caption, filename };
    const format = !name && mediaFormat === MEDIA_FORMAT ? UNNAMED_FORMAT : fileFormat(mediaFormat);
    return { note, line: writeFormat(format, fields), fields: { ...fields, description: capitalized(unnamed) } };
  });
  // By entity, not by number: a file the text attached has an early number,
  // which would set it apart from the rest of its entity's.
  const shared = entityLineFormat(mediaFormat);
  const entities = notes.flatMap(({ name, children, path }) => {
    const named = { name, label: "", description: "", caption: "", filename: "" };
    const each = [path, ...children.map((child) => child.path)].flatMap((source) => {
      const own = sections.get(source);
      if (own) return [writeFormat(shared?.each ?? mediaFormat, named, own)];
      const files = ledger.filter((entry) => entry.note === source);
      return files.map(({ line, fields }) => (shared ? writeFormat(fileFormat(shared.each), fields) : line));
    });
    if (!shared || !each.length) return each;
    return [writeFormat(shared.opening, named) + each.map((text) => asSentence(text.trim())).join(" ")];
  });
  return {
    prompt: query.text,
    text: query.text,
    entities: entities.join("\n"),
    media: ledger.map(({ line }) => line).join("\n\n"),
    notes: notes
      .map((note) =>
        [
          `${note.name} [${note.path}]`,
          note.body.trim(),
          ...writtenChildren(note).flatMap((child) => [
            `${note.name} · ${referenceChildLabel(child, query.children?.sort)} [${child.path}]`,
            child.body.trim(),
          ]),
        ].join("\n"),
      )
      .join("\n\n"),
  };
}
