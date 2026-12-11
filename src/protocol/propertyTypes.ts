// A context's property types: the `types` of the `_properties.json` in the
// folder whose AGENTS.md opens it (docs/protocol.md's Property types). The
// one source of a key's type, for note frontmatter and the metadata blocks
// of Tables, Classes and Flows alike. Pure, so the server and the browser
// read and resolve them alike.
import { isListFrontmatterKey, PUBLICATION_DATE_KEY } from "./frontmatter.ts";
import {
  FIELD_TYPES,
  type FieldDefinition,
  type FieldValueType,
  isScoreMax,
  parseFieldValueType,
  type TableColumn,
} from "./types.ts";

/** The key of a folder's `_properties.json` holding its context's types. */
export const PROPERTY_TYPES_KEY = "types";

/** The keys whose type is fixed: no context's types change them. */
const FIXED_KEYS = ["description", "visibility", PUBLICATION_DATE_KEY, "pragma"];

/** Whether a key keeps its own type, whatever a context says. File facts
 * (`file.*`) are no property. */
export function hasFixedType(key: string): boolean {
  return isListFrontmatterKey(key) || FIXED_KEYS.includes(key) || key.startsWith("file.");
}

/** One context's types, by key. */
export type PropertyTypes = Record<string, FieldDefinition>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The entry keys this build reads; any other is kept as written.
const READ_KEYS = ["type", "options", "max", "reject", "mediaFolder", "showName"];

/** One entry's type and settings. A type this build doesn't know, and
 * `path`, which a move would leave behind in frontmatter, read as text and
 * are kept. */
export function readPropertyType(raw: unknown): FieldDefinition | undefined {
  if (!isRecord(raw) || typeof raw.type !== "string") return undefined;
  const type = parseFieldValueType(raw.type);
  const field: FieldDefinition = { type: type === "path" ? "text" : type };
  if (field.type !== raw.type) field.unknownType = raw.type;
  if (field.type === "select" && Array.isArray(raw.options)) {
    field.options = raw.options.filter((option): option is string => typeof option === "string");
  }
  if (field.type === "score" && typeof raw.max === "number" && isScoreMax(raw.max)) field.max = raw.max;
  if (field.type === "score" && raw.reject === true) field.reject = true;
  if (field.type === "media" && typeof raw.mediaFolder === "string") field.mediaFolder = raw.mediaFolder;
  if (field.type === "media" && raw.showName === true) field.showName = true;
  return field;
}

/** A folder's `_properties.json` as its context's types: its `types` map,
 * each entry read alone, so one a host can't read leaves the rest typed. A
 * fixed key's entry is passed over. */
export function readPropertyTypes(file: unknown): PropertyTypes {
  const types: PropertyTypes = {};
  const map = isRecord(file) ? file[PROPERTY_TYPES_KEY] : undefined;
  if (!isRecord(map)) return types;
  for (const [key, raw] of Object.entries(map)) {
    if (hasFixedType(key)) continue;
    const field = readPropertyType(raw);
    if (field) types[key] = field;
  }
  return types;
}

/** The types a place reads, from its contexts' types outermost first: each
 * key's from the closest context that types it, an inner entry replacing an
 * outer one whole. */
export function resolvePropertyTypes(contexts: readonly PropertyTypes[]): PropertyTypes {
  return Object.assign({}, ...contexts);
}

/** Types as fields keyed and labeled by their keys, in key order. */
export function propertyFields(types: PropertyTypes): TableColumn[] {
  return Object.entries(types)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, field]) => ({ ...field, id: key, label: key }));
}

/** A Class's fields as its context types them: each key's type, else text,
 * with the field's label and the attributes it was read with. A file fact
 * keeps its own, which reading a row's value gives it. */
export function typedFields(fields: readonly TableColumn[], types: PropertyTypes): TableColumn[] {
  return fields.map(({ id, label, unknownAttributes }) => ({
    ...(Object.hasOwn(types, id) && !hasFixedType(id) ? types[id] : { type: "text" as const }),
    id,
    label,
    ...(unknownAttributes ? { unknownAttributes } : {}),
  }));
}

/** An entry as `_properties.json` writes it: its type and the settings that
 * type reads, a type this build doesn't know as found. */
export function writtenEntry(field: FieldDefinition): Record<string, unknown> {
  const entry: Record<string, unknown> = { type: field.unknownType ?? field.type };
  if (field.type === "select") entry.options = field.options ?? [];
  if (field.type === "score" && field.max !== undefined) entry.max = field.max;
  if (field.type === "score" && field.reject) entry.reject = true;
  if (field.type === "media" && field.mediaFolder !== undefined) entry.mediaFolder = field.mediaFolder;
  if (field.type === "media" && field.showName) entry.showName = true;
  return entry;
}

/** A folder's `_properties.json` with one key's type set, or cleared with
 * undefined, against the file as it stands: every other key, in the file and
 * in `types`, kept in its place. An entry kept at its type keeps the keys
 * this build doesn't read; a new type starts its entry over. */
export function withPropertyType(
  file: Record<string, unknown>,
  key: string,
  field: FieldDefinition | undefined,
): Record<string, unknown> {
  const map = isRecord(file[PROPERTY_TYPES_KEY]) ? { ...(file[PROPERTY_TYPES_KEY] as Record<string, unknown>) } : {};
  if (field === undefined) delete map[key];
  else {
    const held = map[key];
    const kept = isRecord(held) && held.type === (field.unknownType ?? field.type) ? held : {};
    const unread = Object.fromEntries(Object.entries(kept).filter(([name]) => !READ_KEYS.includes(name)));
    map[key] = { ...writtenEntry(field), ...unread };
  }
  const { [PROPERTY_TYPES_KEY]: _held, ...rest } = file;
  return Object.keys(map).length === 0 ? rest : { ...file, [PROPERTY_TYPES_KEY]: map };
}

// How frontmatter writes a value of each type, for an agent setting one.
const VALUE_FORMATS: Record<FieldValueType, (field: FieldDefinition) => string> = {
  text: () => "text",
  list: () => "a YAML list of text",
  select: (field) => `one of: ${(field.options ?? []).join(", ") || "(no options yet)"}`,
  checkbox: () => "true or false",
  date: () => "YYYY-MM-DD",
  datetime: () => "YYYY-MM-DDTHH:mm:ss, the writer's local time",
  number: () => "a number",
  integer: () => "a whole number",
  score: (field) => `a whole number from 1 to ${field.max ?? 5}${field.reject ? ", or -1 for rejected" : ""}`,
  media: () => "a picture's path",
  color: () => "a #rrggbb color",
  path: () => "a path",
};

/** A place's types as lines an agent reads: each key, its type and how a
 * value of it is written, and the context folder typing it. */
export function describePropertyTypes(types: PropertyTypes, typedIn: Readonly<Record<string, string>>): string[] {
  return propertyFields(types).map((field) => {
    const where = typedIn[field.id] ? `, from \`${typedIn[field.id]}\`` : "";
    const type = field.unknownType ?? FIELD_TYPES[field.type].label;
    return `- \`${field.id}\`: ${type} (${VALUE_FORMATS[field.type](field)})${where}`;
  });
}
