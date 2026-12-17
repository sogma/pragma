import {
  type CardTile,
  type FieldDefinition,
  type MetadataEntry,
  type SmallCardTile,
  type TableColumn,
  type TableFile,
  tableCell,
} from "./types.ts";

// Pure string-building, no Node/DOM APIs — isomorphic on purpose, so the
// server (scaffolding a new file) and the client (persisting an edit) share
// one serializer rather than drifting apart. See docs/protocol.md's Tables
// section: "byte-stable for unchanged content" keeps git diffs one row wide.

export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// One line per key, so a git diff stays one key wide. A key with no value
// still gets its `<dd>`: a `<dt>` with none is not a valid HTML group.
function metadataRow({ key, values, attributes }: MetadataEntry): string {
  const cells = (values.length ? values : [""]).map((value) => `<dd>${escapeHtml(value)}</dd>`).join("");
  return `    <dt${writtenAttributes(attributes ?? [])}>${escapeHtml(key)}</dt>${cells}\n`;
}

/** The `<dl data-role="metadata">` block a Flow and Class share
 * with a Table, every entry in order. With none it is still written, empty,
 * so a file's shape never depends on its metadata. */
export function metadataBlock(metadata: readonly MetadataEntry[] | undefined): string {
  return `  <dl data-role="metadata">\n${(metadata ?? []).map(metadataRow).join("")}  </dl>`;
}

// A name an attribute can be written with: one holding a quote, `>` or `=`
// would break the markup around it.
const ATTRIBUTE_NAME = /^[^\s"'<>/=]+$/;

// A type's attributes after `leading`, then those this build didn't read,
// unless one of that name is written already. A text type is written only
// where `typeAlways` asks for it: a key is text with none.
function fieldAttributes(leading: readonly [string, string][], field: FieldDefinition, typeAlways: boolean): string {
  // An undefined value is written bare, as a boolean attribute.
  const attributes: [string, string | undefined][] = [...leading];
  const type = field.unknownType ?? field.type;
  if (typeAlways || type !== "text") attributes.push(["data-type", type]);
  if (field.options?.length) attributes.push(["data-options", field.options.join(",")]);
  if (field.mediaFolder) attributes.push(["data-media-folder", field.mediaFolder]);
  if (field.showName) attributes.push(["data-show-name", undefined]);
  if (field.default) attributes.push(["data-default", field.default]);
  if (field.max !== undefined) attributes.push(["data-max", String(field.max)]);
  if (field.reject) attributes.push(["data-reject", undefined]);
  const written = new Set(attributes.map(([name]) => name));
  for (const [name, value] of field.unknownAttributes ?? []) {
    if (ATTRIBUTE_NAME.test(name) && !written.has(name.toLowerCase())) attributes.push([name, value || undefined]);
  }
  return attributes
    .map(([name, value]) => (value === undefined ? ` ${name}` : ` ${name}="${escapeHtml(value)}"`))
    .join("");
}

/** One `<th>` of a Table's `<thead>`. An attribute this build didn't read
 * follows the ones it writes, unless it writes one of that name. */
export function fieldHeaderCell(column: TableColumn): string {
  return `        <th${fieldAttributes([["data-field", column.id]], column, true)}>${escapeHtml(column.label)}</th>\n`;
}

/** One `<th>` of a Class's fields: its key and label, then the attributes
 * it was read with. Its type is its context's, so none is written. */
export function classFieldCell(field: TableColumn): string {
  const attributes = writtenAttributes([["data-field", field.id], ...(field.unknownAttributes ?? [])]);
  return `        <th${attributes}>${escapeHtml(field.label)}</th>\n`;
}

// Attributes as read, each name once, a blank value bare.
function writtenAttributes(attributes: readonly [string, string][]): string {
  const written = new Set<string>();
  return attributes
    .filter(
      ([name]) => ATTRIBUTE_NAME.test(name) && !written.has(name.toLowerCase()) && written.add(name.toLowerCase()),
    )
    .map(([name, value]) => (value === "" ? ` ${name}` : ` ${name}="${escapeHtml(value)}"`))
    .join("");
}

function cardItem(tile: SmallCardTile): string {
  if ("heading" in tile) return `    <li data-heading="${escapeHtml(tile.heading)}"></li>\n`;
  const columns = tile.columns ? ` data-columns="${tile.columns}"` : "";
  const rows = tile.rows ? ` data-rows="${tile.rows}"` : "";
  if ("title" in tile) return `    <li data-title${columns}${rows}></li>\n`;
  return `    <li data-field="${escapeHtml(tile.field)}"${columns}${rows}></li>\n`;
}

/** The `<ol data-role="card">` a Table and a Class share, its own lines
 * with a blank one before; nothing for a card never arranged, so the file
 * reads as it did before there was one. */
export function cardBlock(tiles: readonly CardTile[] | undefined): string {
  if (tiles === undefined) return "";
  return `\n  <ol data-role="card">\n${tiles.map(cardItem).join("")}  </ol>\n`;
}

/** The `<ol data-role="small-card">` a Table and a Class share, after the
 * row card's block, written as that one is: only once arranged. */
export function smallCardBlock(tiles: readonly SmallCardTile[] | undefined): string {
  if (tiles === undefined) return "";
  return `\n  <ol data-role="small-card">\n${tiles.map(cardItem).join("")}  </ol>\n`;
}

/** Serializes a TableFile back to `.table.html` text. Column/row order is
 * exactly the order of the `columns`/`rows` arrays passed in. */
// Left out when empty, so a Class or Table with no links is written as it
// was before there were any.
export function linksBlock(paths: readonly string[]): string {
  if (paths.length === 0) return "";
  const items = paths.map((path) => `    <li>${escapeHtml(path)}</li>\n`).join("");
  return `\n  <ul data-role="links">\n${items}  </ul>\n`;
}

export function serializeTableFile(file: TableFile): string {
  const title = file.name ?? "";
  const metadata = metadataBlock(file.metadata);

  const headerCells = file.columns.map(fieldHeaderCell).join("");
  // Only ever written for a layout other than the list, so a file that never
  // named one stays byte-identical.
  const layout = file.layout && file.layout !== "list" ? ` data-layout="${escapeHtml(file.layout)}"` : "";
  const rowHeight = file.rowHeight === undefined ? "" : ` data-row-height="${escapeHtml(file.rowHeight)}"`;
  const bodyRows = file.rows
    .map((row) => {
      const cells = file.columns.map(({ id }) => `<td>${escapeHtml(tableCell(row.values, id) ?? "")}</td>`).join("");
      const id = row.id ? ` data-id="${escapeHtml(row.id)}"` : "";
      return `      <tr${id}>${cells}</tr>\n`;
    })
    .join("");

  return `<!DOCTYPE html>
<html data-format="table" data-format-version="${escapeHtml(file.version)}">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(title)}</title>
</head>
<body>

${metadata}

  <table data-role="data"${layout}${rowHeight}>
    <thead>
      <tr>
${headerCells}      </tr>
    </thead>
    <tbody>
${bodyRows}    </tbody>
  </table>
${cardBlock(file.card)}${smallCardBlock(file.smallCard)}${linksBlock(file.links ?? [])}
</body>
</html>
`;
}
