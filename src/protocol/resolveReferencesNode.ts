import { type ClassRow, measureOf } from "./class.ts";
import { fillPlaceholders } from "./datePlaceholders.ts";
import { entryNameKey, isNamed } from "./entryName.ts";
import { resolveGlossaryName } from "./glossaryNames.ts";
import { queryRows } from "./loadClassNode.ts";
import { findMarkdownReferences } from "./markdownLinks.ts";
import { noteProse } from "./markdownTitle.ts";
import { documentsNamedIn } from "./matchDocumentsNode.ts";
import { createNameIndex } from "./nameIndex.ts";
import { formatRootPath, readWrittenPath } from "./relativeReference.ts";
import { basenameOf, dirnameOf } from "./rootedPath.ts";
import {
  type FlowReadClassCapability,
  type FlowReadDocumentsCapability,
  MARKDOWN_EXTENSION,
  rasterImageMediaTypeForPath,
  splitDocumentName,
} from "./types.ts";

export const RESOLVE_REFERENCES_NODE_TYPE = "resolveReferences";
export const REFERENCE_TEMPLATE = "GENERATION GOAL: {{text}}\n\nREFERENCE LEDGER\n\n{{references}}\n\n{{notes:Look}}";
export const REFERENCE_ITEM_TEMPLATE = "{{label}} = {{description}}";

export type ReferenceSource = FlowReadClassCapability | FlowReadDocumentsCapability;

export function referenceSource(config: Record<string, unknown>): ReferenceSource | undefined {
  const { classPath, folderPath } = config;
  if (typeof classPath === "string" && classPath) return { type: "readClass", path: classPath };
  if (typeof folderPath === "string" && folderPath) return { type: "readDocuments", path: folderPath };
  return undefined;
}

export interface ReferenceQuery {
  text: string;
  stateBy?: string;
  at?: string;
}

export interface ReferenceProperty {
  key: string;
  label: string;
  type: "number" | "text";
}

export interface ReferenceNote {
  name: string;
  path: string;
  body: string;
  state: string;
  state_path: string;
  state_body: string;
}

export interface ReferenceSelection {
  properties: ReferenceProperty[];
  notes: ReferenceNote[];
}

export interface ReferenceImage {
  index: number;
  label: string;
  name: string;
  note: string;
  path: string;
  filename: string;
  caption: string;
}

const indexed = (path: string) => isNamed(basenameOf(path), "index.md");
const folderOf = (path: string) => (indexed(path) ? dirnameOf(path) : path.slice(0, -MARKDOWN_EXTENSION.length));

// Match first, including private homonyms. A dated child must never enter
// the prompt as a second entity just because its own title appears in text.
export function referenceMatches(
  rows: readonly ClassRow[],
  query: ReferenceQuery,
  visible: (row: ClassRow) => boolean,
): { main: ClassRow; state?: ClassRow }[] {
  const { stateBy, at } = query;
  const folders = new Set(rows.map((row) => entryNameKey(folderOf(row.path))));
  const candidates = new Map<string, ClassRow[]>();
  const entities = new Map<string, ClassRow>();
  for (const row of rows) {
    const parent = entryNameKey(dirnameOf(row.path));
    if (stateBy && folders.has(parent) && Object.hasOwn(row.properties, stateBy) && !indexed(row.path)) {
      const value = measureOf(row.properties[stateBy]);
      if (value && visible(row)) {
        const group = candidates.get(parent) ?? [];
        // Class comparisons accept both 10 and "10". Rank both numerically.
        group.push("number" in value ? { ...row, properties: { ...row.properties, [stateBy]: value.number } } : row);
        candidates.set(parent, group);
      }
    } else {
      entities.set(row.path, row);
    }
  }

  const index = createNameIndex([...entities.keys()], (path) => basenameOf(folderOf(path)));
  const matches = documentsNamedIn(query.text, (name) => resolveGlossaryName(index, name));
  return matches.flatMap(({ path }) => {
    const main = entities.get(path);
    if (!main || !visible(main)) return [];
    const children = candidates.get(entryNameKey(folderOf(main.path)));
    const state =
      children && stateBy && at
        ? queryRows(children, {
            filters: [{ property: stateBy, test: "at-most", values: [at] }],
            sort: { property: stateBy, order: "desc" },
            limit: 1,
          }).rows[0]
        : undefined;
    return [{ main, state }];
  });
}

export function referenceImages(notes: readonly ReferenceNote[]): ReferenceImage[] {
  const images = new Map<string, ReferenceImage>();
  for (const note of notes) {
    for (const [path, body] of [
      [note.path, note.body],
      [note.state_path, note.state_body],
    ]) {
      if (!path) continue;
      for (const embed of findMarkdownReferences(body)) {
        if (!embed.isImage) continue;
        const file = readWrittenPath(dirnameOf(path.slice(1)), embed.raw, "markdown");
        if (!file || file.folder || !rasterImageMediaTypeForPath(file.target.path)) continue;
        const address = formatRootPath(file.target);
        const key = entryNameKey(address);
        if (images.has(key)) continue;
        const index = images.size + 1;
        images.set(key, {
          index,
          label: `@image_${index}`,
          name: note.name,
          note: path,
          path: address,
          filename: basenameOf(address),
          caption: embed.caption ?? "",
        });
      }
    }
  }
  return [...images.values()];
}

export function referenceProse(query: ReferenceQuery, notes: readonly ReferenceNote[], heading: string): string {
  return notes
    .map((note) => {
      const label = note.state_path ? `${note.name} · ${query.stateBy} ${note.state}` : note.name;
      return [label, noteProse(note.body, heading), noteProse(note.state_body)].filter(Boolean).join("\n");
    })
    .join("\n\n");
}

function referenceDescription(image: ReferenceImage): string {
  const { filename, name } = image;
  const caption = image.caption.trim();
  // Dropping a picture can supply its filename stem as the caption.
  if (
    !caption ||
    isNamed(caption, name) ||
    isNamed(caption, filename) ||
    isNamed(caption, splitDocumentName(filename).stem)
  )
    return name;
  return entryNameKey(caption).startsWith(entryNameKey(`${name},`)) ? caption : `${name} — ${caption}`;
}

export function referenceValues(
  query: ReferenceQuery,
  notes: readonly ReferenceNote[],
  images: readonly ReferenceImage[],
  referenceTemplate: string,
): Record<string, string> {
  const states = new Map<string, string>();
  for (const note of notes) {
    states.set(note.path, note.state);
    if (note.state_path) states.set(note.state_path, note.state);
  }
  const ledger = images.map((image) => {
    const fields: Record<string, string> = {
      ...image,
      index: String(image.index),
      state: states.get(image.note) ?? "",
      description: referenceDescription(image),
    };
    return fillPlaceholders(referenceTemplate, (key, format) =>
      format === undefined && Object.hasOwn(fields, key) ? fields[key] : undefined,
    );
  });
  return {
    text: query.text,
    at: query.at ?? "",
    references: ledger.join("\n\n"),
    notes: notes
      .map((note) =>
        [
          `${note.name} [${note.path}]`,
          note.body.trim(),
          ...(note.state_path
            ? [`${note.name} · ${query.stateBy} ${note.state} [${note.state_path}]`, note.state_body.trim()]
            : []),
        ].join("\n"),
      )
      .join("\n\n"),
  };
}
