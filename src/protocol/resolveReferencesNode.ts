import { type ClassPlace, type ClassRow, FILE_FIELDS, fieldLabel, measureOf } from "./class.ts";
import { fillPlaceholders } from "./datePlaceholders.ts";
import { entryNameKey, isNamed } from "./entryName.ts";
import { toSortValue } from "./folderSort.ts";
import { resolveGlossaryName } from "./glossaryNames.ts";
import { type ClassQuery, type ClassQueryFields, queryRows } from "./loadClassNode.ts";
import { applyReferenceEdits, findMarkdownReferences } from "./markdownLinks.ts";
import { noteProse } from "./markdownTitle.ts";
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
export const MEDIA_FORMAT = "- {{label}}: {{description}}";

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

/** Adds the media `notes` show to `media`, and gives the notes with each
 * clip's link left out of their prose. Every entity's own media come before
 * any variant's, so turning variants on or off renumbers no default. */
export function collectNoteMedia(notes: readonly ReferenceNote[], media: MediaList): ReferenceNote[] {
  function collect(name: string, path: string, body: string): string {
    const edits = [];
    const folder = dirnameOf(path.slice(1));
    for (const ref of findMarkdownReferences(body)) {
      if (!ref.isImage && !ref.link) continue;
      const file = readWrittenPath(folder, ref.raw, ref.kind === "wikilink" ? "wikilink" : "markdown");
      if (!file || file.folder) continue;
      const type = referenceKind(file.target.path);
      if (!type || (type === "image" ? !ref.isImage : ref.inTag)) continue;
      // A tree drop embeds pictures but links clips. Keep a dropped
      // clip's filename out of the prose even when the file repeats.
      if (ref.link) edits.push({ ...ref.link, replacement: "" });
      media.add(file.target, { name, note: path, caption: ref.caption ?? "" });
    }
    return edits.length ? applyReferenceEdits(body, edits) : body;
  }
  const bodies = notes.map((note) => collect(note.name, note.path, note.body));
  return notes.map((note, index) => ({
    ...note,
    body: bodies[index],
    children: note.children.map((child) => {
      if (!referenceKind(child.path)) return { ...child, body: collect(note.name, child.path, child.body) };
      const target = { root: "space" as const, path: child.path.slice(1) };
      media.add(target, { name: note.name, note: child.path, caption: "" });
      return child;
    }),
  }));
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
// `sources` has for the note showing it.
function referenceDescription(item: MediaReference, sources: ReadonlyMap<string, string>): string {
  const { name } = item;
  const detail = (ownCaption(item) || sources.get(item.note) || "").replace(/\s+/g, " ");
  if (!name || !detail || isNamed(detail, name)) return name || detail;
  const rest = entryNameKey(detail).startsWith(entryNameKey(name))
    ? entryNameKey(detail).slice(entryNameKey(name).length)
    : undefined;
  return rest !== undefined && !/^[\p{L}\p{N}]/u.test(rest) ? detail : `${name}, ${detail}`;
}

export function referenceValues(
  query: ReferenceQuery,
  notes: readonly ReferenceNote[],
  media: readonly MediaReference[],
  mediaFormat: string,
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
    const description = referenceDescription(item, sources);
    if (!description) return [];
    const { label, name, caption, filename } = item;
    const fields: Record<string, string> = { label, description, name, caption, filename };
    const line = fillPlaceholders(mediaFormat, (key, format) =>
      format === undefined && Object.hasOwn(fields, key) ? fields[key] : undefined,
    );
    return { name, line };
  });
  return {
    prompt: query.text,
    text: query.text,
    entities: ledger.flatMap(({ name, line }) => (name ? [line] : [])).join("\n"),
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
