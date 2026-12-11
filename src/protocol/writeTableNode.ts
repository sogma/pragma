// A Flow's Write Table node: the shape it records from the Table dragged onto
// it, and the one reader of that shape, for its config and the write request
// alike.
import {
  type CardTile,
  FIELD_VALUE_TYPES,
  type FieldValueType,
  isColumnType,
  isScoreMax,
  parseTableLayout,
  type SmallCardTile,
  type TableColumn,
  type TableFile,
  type TableShape,
} from "./types.ts";

export const WRITE_TABLE_NODE_TYPE = "writeTable";

/** The config keys the recorded shape is kept under, beside `tablePath`. */
export const TABLE_SHAPE_KEYS = ["columns", "layout", "rowHeight", "card", "smallCard"] as const;

/** What the node records of the Table dragged onto it: everything a column
 * says, and how the Table is laid out. */
export function tableShapeOf(
  file: Pick<TableFile, "columns" | "layout" | "rowHeight" | "card" | "smallCard">,
): TableShape {
  return {
    columns: file.columns,
    ...(file.layout === "cards" ? { layout: file.layout } : {}),
    ...(file.rowHeight === undefined ? {} : { rowHeight: file.rowHeight }),
    ...(file.card ? { card: file.card } : {}),
    ...(file.smallCard ? { smallCard: file.smallCard } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTexts(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isSpan(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

// A column needs its id, label and type; a setting a column of its type
// couldn't hold is dropped, as a Table's reader drops one.
function readColumn(raw: unknown): TableColumn {
  if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id || typeof raw.label !== "string") {
    throw new Error("Each column of the Table to write needs an id and a label");
  }
  const types: readonly string[] = FIELD_VALUE_TYPES.filter(isColumnType);
  if (typeof raw.type !== "string" || !types.includes(raw.type)) {
    throw new Error(`Column "${raw.id}" of the Table to write has no type a Table takes`);
  }
  const unknownAttributes = raw.unknownAttributes;
  return {
    id: raw.id,
    type: raw.type as FieldValueType,
    label: raw.label,
    ...(isTexts(raw.options) ? { options: raw.options } : {}),
    ...(typeof raw.mediaFolder === "string" ? { mediaFolder: raw.mediaFolder } : {}),
    ...(raw.showName === true ? { showName: true as const } : {}),
    ...(raw.default === "now" ? { default: "now" as const } : {}),
    ...(typeof raw.max === "number" && isScoreMax(raw.max) ? { max: raw.max } : {}),
    ...(raw.reject === true ? { reject: true as const } : {}),
    ...(typeof raw.unknownType === "string" ? { unknownType: raw.unknownType } : {}),
    ...(Array.isArray(unknownAttributes) && unknownAttributes.every((pair) => isTexts(pair) && pair.length === 2)
      ? { unknownAttributes: unknownAttributes as [string, string][] }
      : {}),
  };
}

function readTile(raw: unknown, small: boolean): SmallCardTile {
  if (!isRecord(raw)) throw new Error("A card tile of the Table to write isn't a record");
  if (typeof raw.heading === "string") return { heading: raw.heading };
  const span = {
    ...(isSpan(raw.columns) ? { columns: raw.columns } : {}),
    ...(isSpan(raw.rows) ? { rows: raw.rows } : {}),
  };
  if (small && raw.title === true) return { title: true, ...span };
  if (typeof raw.field === "string") return { field: raw.field, ...span };
  throw new Error("A card tile of the Table to write names no column");
}

/** The shape a node's config or a write request holds, read field by field:
 * columns with unique ids, then the layout and the tiles of both cards. A
 * shape with no columns is no Table, and fails. */
export function readTableShape(raw: unknown): TableShape {
  if (!isRecord(raw) || !Array.isArray(raw.columns)) throw new Error("The Table to write has no columns");
  const columns = raw.columns.map(readColumn);
  if (columns.length === 0) throw new Error("The Table to write has no columns");
  const ids = new Set<string>();
  for (const { id } of columns) {
    if (ids.has(id)) throw new Error(`The Table to write has two columns with the id "${id}"`);
    ids.add(id);
  }
  const tiles = (value: unknown, small: boolean) => {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) throw new Error("A card of the Table to write isn't a list of tiles");
    return value.map((tile) => readTile(tile, small));
  };
  const layout = typeof raw.layout === "string" ? parseTableLayout(raw.layout) : undefined;
  const rowHeight = typeof raw.rowHeight === "string" ? raw.rowHeight : undefined;
  const card = tiles(raw.card, false) as CardTile[] | undefined;
  const smallCard = tiles(raw.smallCard, true);
  return {
    columns,
    ...(layout ? { layout } : {}),
    ...(rowHeight === undefined ? {} : { rowHeight }),
    ...(card ? { card } : {}),
    ...(smallCard ? { smallCard } : {}),
  };
}

/** The shape recorded on a node, by its config keys. */
export function recordedShape(config: Record<string, unknown>): TableShape {
  return readTableShape(Object.fromEntries(TABLE_SHAPE_KEYS.map((key) => [key, config[key]])));
}
