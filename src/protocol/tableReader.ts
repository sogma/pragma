// A Table's markup as a parsed page holds it, whichever parser parsed it:
// the server's, or a page's own when the Table pane reads a change made to
// the Table it shows. The two must read one text alike, or the merge takes
// a difference between the readers for an edit the writer made.
import type {
  CardTile,
  FieldDefinition,
  MetadataEntry,
  SmallCardTile,
  TableColumn,
  TableFile,
  TableRow,
} from "./types.ts";
import { isColumnType, isScoreMax, parseFieldValueType, parseTableLayout } from "./types.ts";

/** What the readers use of an element, which a page's elements and the
 * server parser's both have. An attribute that isn't there is `null` in a
 * page and `undefined` on the server, and a page lowercases the names of
 * the attributes it lists. */
export interface MarkupElement {
  readonly tagName: string;
  readonly textContent: string | null;
  readonly children: Iterable<MarkupElement>;
  readonly attributes: Record<string, string> | Iterable<{ readonly name: string; readonly value: string }>;
  getAttribute(name: string): string | null | undefined;
  hasAttribute(name: string): boolean;
  querySelector(selectors: string): MarkupElement | null;
  querySelectorAll(selectors: string): Iterable<MarkupElement>;
}

/** A parsed page, or an element of one: where a block is looked for. */
export type MarkupRoot = Pick<MarkupElement, "querySelector" | "querySelectorAll">;

const attr = (el: MarkupElement, name: string): string | undefined => el.getAttribute(name) ?? undefined;
const textOf = (el: MarkupElement): string => (el.textContent ?? "").trim();

function attributeList(el: MarkupElement): [string, string][] {
  const { attributes } = el;
  if (Symbol.iterator in attributes) {
    return Array.from(attributes as Iterable<{ name: string; value: string }>, ({ name, value }) => [name, value]);
  }
  return Object.entries(attributes);
}

/** A parsed `.table.html` page as a Table, or undefined when it isn't one. */
export function readTablePage(root: MarkupRoot): TableFile | undefined {
  const html = root.querySelector("html");
  if (html?.getAttribute("data-format") !== "table") return undefined;

  const data = root.querySelector("table[data-role=data]");
  const columns = readFieldColumns(data?.querySelector("thead") ?? null).map(asColumn);
  const layout = parseTableLayout(data && attr(data, "data-layout"));
  const rowHeight = data && attr(data, "data-row-height");
  const card = readCardBlock(root.querySelector("body > ol[data-role=card]"));
  const smallCard = readSmallCardBlock(root.querySelector("body > ol[data-role=small-card]"));
  const links = [...root.querySelectorAll("body > ul[data-role=links] > li")].map(textOf).filter(Boolean);
  const title = root.querySelector("head > title");

  return {
    version: attr(html, "data-format-version") || "1.0",
    name: (title && textOf(title)) || undefined,
    metadata: readMetadataBlock(root),
    columns,
    rows: readRows(data?.querySelector("tbody") ?? null, columns),
    ...(layout ? { layout } : {}),
    ...(typeof rowHeight === "string" ? { rowHeight } : {}),
    ...(card ? { card } : {}),
    ...(smallCard ? { smallCard } : {}),
    ...(links.length > 0 ? { links } : {}),
  };
}

/** The `<dl data-role="metadata">` block a Flow and Class share
 * with a Table, in file order. Grouped as HTML groups a description list:
 * the `<dt>`s in a run share the `<dd>`s after them. A key written twice
 * keeps its first group, an empty value is none, and a key with none is
 * still an entry. */
export function readMetadataBlock(root: MarkupRoot): MetadataEntry[] {
  const dl = root.querySelector("dl[data-role=metadata]");
  if (!dl) return [];
  const entries: MetadataEntry[] = [];
  let names: MetadataEntry[] = [];
  let named = true;
  for (const child of dl.children) {
    if (child.tagName === "DT") {
      if (!named) names = [];
      named = true;
      const attributes = attributeList(child);
      const entry: MetadataEntry = { key: textOf(child), values: [], ...(attributes.length ? { attributes } : {}) };
      // A repeat still joins the run, so its values land nowhere.
      if (entry.key && !entries.some((each) => each.key === entry.key)) entries.push(entry);
      names.push(entry);
    } else if (child.tagName === "DD") {
      named = false;
      const value = textOf(child);
      if (value) for (const entry of names) entry.values.push(value);
    }
  }
  return entries;
}

/** A row's card, the `<ol data-role="card">` a Table and a Class share:
 * its tiles in order, or undefined with no block. An item naming neither a
 * field nor a heading is skipped, and a span that isn't a whole number from
 * 1 up is left to the host. */
export function readCardBlock(list: MarkupElement | null | undefined): CardTile[] | undefined {
  if (!list) return undefined;
  return [...list.children].flatMap((li) => {
    const tile = li.tagName === "LI" ? readCardTile(li) : undefined;
    return tile ? [tile] : [];
  });
}

/** The card a cards view draws, the `<ol data-role="small-card">` a Table
 * and a Class share: a row card's tiles, and `data-title` for the card's
 * title, or undefined with no block. */
export function readSmallCardBlock(list: MarkupElement | null | undefined): SmallCardTile[] | undefined {
  if (!list) return undefined;
  return [...list.children].flatMap((li): SmallCardTile[] => {
    if (li.tagName !== "LI") return [];
    if (!attr(li, "data-field")?.trim() && attr(li, "data-title") !== undefined) {
      return [{ title: true, ...tileSpans(li) }];
    }
    const tile = readCardTile(li);
    return tile ? [tile] : [];
  });
}

function readCardTile(li: MarkupElement): CardTile | undefined {
  const field = attr(li, "data-field")?.trim();
  if (field) return { field, ...tileSpans(li) };
  const heading = attr(li, "data-heading");
  return heading === undefined ? undefined : { heading: heading.trim() };
}

function tileSpans(li: MarkupElement): { columns?: number; rows?: number } {
  const span = (raw: string | undefined): number | undefined => {
    const value = Number(raw?.trim());
    return Number.isInteger(value) && value >= 1 ? value : undefined;
  };
  const columns = span(attr(li, "data-columns"));
  const rows = span(attr(li, "data-rows"));
  return { ...(columns ? { columns } : {}), ...(rows ? { rows } : {}) };
}

// What a type's attributes say whatever the type.
const READ_ATTRIBUTES = ["data-type", "data-options", "data-media-folder"];

// A type and its settings, as a column's `<th>` or a key's `<dt>` says them,
// and the attributes this build doesn't read but those in `own`, which the
// element's reader takes itself.
function readFieldDefinition(el: MarkupElement, own: readonly string[]): FieldDefinition {
  const written = attr(el, "data-type");
  const optionsAttr = attr(el, "data-options");
  const field: FieldDefinition = { type: parseFieldValueType(written) };
  if (written && written !== field.type) field.unknownType = written;
  if (optionsAttr) field.options = optionsAttr.split(",").map((option) => option.trim());
  const mediaFolder = attr(el, "data-media-folder");
  if (mediaFolder) field.mediaFolder = mediaFolder;
  const read = new Set([...own, ...READ_ATTRIBUTES]);
  if (field.type === "media" && el.hasAttribute("data-show-name")) {
    field.showName = true;
    read.add("data-show-name");
  }
  if (field.type === "datetime" && attr(el, "data-default") === "now") {
    field.default = "now";
    read.add("data-default");
  }
  const max = Number(attr(el, "data-max") ?? "");
  if (field.type === "score" && isScoreMax(max)) {
    field.max = max;
    read.add("data-max");
  }
  if (field.type === "score" && el.hasAttribute("data-reject")) {
    field.reject = true;
    read.add("data-reject");
  }
  const unknown = attributeList(el).filter(([name]) => !read.has(name.toLowerCase()));
  if (unknown.length > 0) field.unknownAttributes = unknown;
  return field;
}

/** A `<thead>`'s columns, the field definitions a Table and a Class
 * share, so the two kinds read them alike. */
export function readFieldColumns(thead: MarkupElement | null): TableColumn[] {
  if (!thead) return [];
  return [...thead.querySelectorAll("th")].map((th) => {
    const field = readFieldDefinition(th, ["data-field"]);
    return { id: attr(th, "data-field") || "", label: textOf(th), ...field };
  });
}

// A Table column of a type no column takes reads as text and is kept as
// written, as a type this build doesn't know is.
function asColumn(column: TableColumn): TableColumn {
  if (isColumnType(column.type)) return column;
  return { ...column, type: "text", unknownType: column.unknownType ?? column.type };
}

/** A Class's fields: each `<th>`'s key and label, and every other attribute
 * kept as written, since a field has no type of its own: its key's type is
 * its context's. */
export function readClassFields(thead: MarkupElement | null): TableColumn[] {
  if (!thead) return [];
  return [...thead.querySelectorAll("th")].map((th) => {
    const unknown = attributeList(th).filter(([name]) => name.toLowerCase() !== "data-field");
    return {
      id: attr(th, "data-field") || "",
      label: textOf(th),
      type: "text" as const,
      ...(unknown.length ? { unknownAttributes: unknown } : {}),
    };
  });
}

function readRows(tbody: MarkupElement | null, columns: TableColumn[]): TableRow[] {
  if (!tbody) return [];
  return [...tbody.querySelectorAll("tr")].map((tr) => {
    const cells = [...tr.querySelectorAll("td")];
    const values: Record<string, string> = {};
    columns.forEach((column, index) => {
      const cell = cells[index];
      values[column.id] = cell ? textOf(cell) : "";
    });
    // Kept as written, a repeated one too, so a save leaves the line as it
    // was: rowWithId (types.ts) is what reads a repeated id as none.
    const id = attr(tr, "data-id");
    return id ? { id, values } : { values };
  });
}
