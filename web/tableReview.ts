// An assistant change drawn on the Table shown, for the user to take or leave
// whole: Original shows the live rows, Changes marks what the change adds,
// removes and changes over them, and Edited shows the Table Accept leaves,
// what it adds in green. Drawn as a list that takes no edit, so what is drawn
// is what Accept lands.
import type { CellChange, TableMerge } from "../src/protocol/tableMerge.ts";
import type { TableColumn, TableFile, TableRow } from "../src/protocol/types.ts";
import { inWords, type ProposalLine, type ProposalShowing, shortValue } from "./editProposal.ts";
import { rowName } from "./lib/dataGrid.ts";
import { countText, el } from "./lib/dom.ts";

type Tag = "added" | "removed" | "changed" | "kept";

const TAG_TEXT: Record<Tag, string> = { added: "Added", removed: "Removed", changed: "Changed", kept: "Yours kept" };

// A mark's fill, and what hovering it says, in the shared tooltip's looks.
interface Mark {
  tag: Tag;
  tip?: { text: string; look: "removed" | "removed-words" | "warning" };
}

// What the change does to one entry: how it came or went, else whether the
// user kept anything of theirs; the cells it sets, and those it left the
// user's.
interface EntryMarks {
  tag: Tag;
  changed: CellChange[];
  kept: string[];
}

/** What the list draws for a change: its columns and rows, the marks the
 * grid's cells, headers and gutters take, and the chat card's lines. */
export interface TableDrawing {
  readonly columns: TableColumn[];
  readonly rows: TableRow[];
  /** How many entries the Table has in the view chosen: in Changes, as Accept
   * leaves it, without the ones put back to show them gone. */
  readonly entries: number;
  /** The columns the change touches, then its entries as drawn, then what
   * no row or column shows. */
  readonly lines: ProposalLine[];
  cell(column: TableColumn, row: TableRow, content: HTMLElement): HTMLElement;
  header(column: TableColumn, content: HTMLElement): HTMLElement;
  rowMark(row: TableRow): HTMLElement;
}

const was = (value: string): Mark["tip"] => ({
  text: shortValue(value),
  look: inWords(value) ? "removed-words" : "removed",
});
const KEPT: Mark = { tag: "kept", tip: { text: TAG_TEXT.kept, look: "warning" } };

// The Table's own values, as a line names them.
const FIELD_NAMES: Record<string, string> = {
  layout: "Layout",
  rowHeight: "Row height",
  card: "Entry card",
  smallCard: "Cards layout",
  links: "Links",
};
const ORDER = "Order of entries";

// `merged` with the items of `live` it lacks, each after the one it follows
// in `live`, first where it follows none. `mergedOf` gives a live item as
// `merged` has it.
function withRemoved<T>(
  merged: readonly T[],
  live: readonly T[],
  removed: ReadonlySet<T>,
  mergedOf: (item: T) => T | undefined,
): T[] {
  const placed = [...merged];
  live.forEach((item, index) => {
    if (!removed.has(item)) return;
    const prior = live[index - 1];
    const before = prior === undefined ? undefined : removed.has(prior) ? prior : mergedOf(prior);
    placed.splice(before === undefined ? 0 : placed.indexOf(before) + 1, 0, item);
  });
  return placed;
}

function marked(content: HTMLElement, block: string, mark: Mark | undefined, current: boolean): HTMLElement {
  if (current) content.classList.add("table-review-current");
  if (!mark) return content;
  content.classList.add(block, mark.tag);
  if (mark.tip) {
    Object.assign(content.dataset, { tooltip: mark.tip.text, tooltipLook: mark.tip.look, tooltipAlign: "start" });
  }
  return content;
}

/** Draws `merge` over `live`, line `current` of it marked in Changes. */
export function tableDrawing(merge: TableMerge, live: TableFile, showing: ProposalShowing, current = -1): TableDrawing {
  const showingChanges = showing === "changes";
  const entries = new Map<TableRow, EntryMarks>();
  const entryOf = (row: TableRow, tag: Tag): EntryMarks => {
    const found = entries.get(row) ?? { tag, changed: [], kept: [] };
    entries.set(row, found);
    return found;
  };
  const columnTags = new Map<string, Tag>();
  const labels = new Map([...live.columns, ...merge.table.columns].map((column) => [column.id, column.label]));
  const others: ProposalLine[] = [];
  const fieldName = (field: string) => FIELD_NAMES[field] ?? field;

  for (const change of merge.changes) {
    if (change.kind === "added" || change.kind === "removed") entryOf(change.row, change.kind);
    else if (change.kind === "changed") entryOf(change.row, "changed").changed.push(...change.cells);
    else if (change.kind === "column") columnTags.set(change.column, change.change);
    else if (change.kind === "order") others.push({ name: ORDER, kind: "changed", said: "changed" });
    else others.push({ name: fieldName(change.field), kind: "changed", said: "changed" });
  }
  for (const kept of merge.kept) {
    if (kept.kind === "cell") {
      const entry = entryOf(kept.row, "kept");
      entry.tag = "kept";
      entry.kept.push(kept.column);
    } else if (kept.kind === "row") entryOf(kept.row, "kept").tag = "kept";
    else if (kept.kind === "column" && kept.yours) columnTags.set(kept.column, "kept");
    else if (kept.kind === "column") {
      others.push({ name: labels.get(kept.column) ?? kept.column, kind: "kept", said: "removed by you" });
    } else if (kept.kind === "gone") {
      others.push({ name: rowName(merge.table.columns, kept.row) || "An entry", kind: "kept", said: "removed by you" });
    } else if (kept.kind === "order") others.push({ name: ORDER, kind: "kept", said: "yours kept" });
    else others.push({ name: fieldName(kept.field), kind: "kept", said: "yours kept" });
  }

  // Changes puts back what the change removes, where the live Table has it:
  // a row's cells in a removed column are the live row's.
  const removedColumns = new Set([...columnTags].flatMap(([id, tag]) => (tag === "removed" ? [id] : [])));
  const removedRows = new Set([...entries].flatMap(([row, marks]) => (marks.tag === "removed" ? [row] : [])));
  const mergedOfLive = new Map([...merge.liveRows].map(([row, liveRow]) => [liveRow, row]));
  const changesColumns = withRemoved(
    merge.table.columns,
    live.columns,
    new Set(live.columns.filter((column) => removedColumns.has(column.id))),
    (column) => merge.table.columns.find((each) => each.id === column.id),
  );
  const changesRows = withRemoved(merge.table.rows, live.rows, removedRows, (row) => mergedOfLive.get(row));

  // A line per column, then per entry, each with what it shows in Changes.
  const targets: { row?: TableRow; column?: string }[] = [];
  const lines: ProposalLine[] = [];
  for (const column of changesColumns) {
    const tag = columnTags.get(column.id);
    if (!tag) continue;
    lines.push({ name: column.label, kind: tag, said: tag === "kept" ? "yours kept" : `column ${tag}` });
    targets.push({ column: column.id });
  }
  changesRows.forEach((row, index) => {
    const marks = entries.get(row);
    if (!marks) return;
    const name = rowName(marks.tag === "removed" ? live.columns : merge.table.columns, row) || `Entry ${index + 1}`;
    const named = [...marks.changed.map((cell) => cell.column), ...marks.kept];
    const [one] = marks.changed;
    const said =
      marks.tag === "added" || marks.tag === "removed"
        ? marks.tag
        : marks.tag === "kept"
          ? marks.changed.length > 0
            ? "changed, yours kept"
            : "yours kept"
          : marks.changed.length === 1
            ? `${shortValue(one.was)} → ${shortValue(row.values[one.column] ?? "")}`
            : countText(marks.changed.length, "value");
    lines.push({
      name: named.length === 1 ? `${name} · ${labels.get(named[0]) ?? named[0]}` : name,
      kind: marks.tag,
      said,
      ...(row.id ? { target: row.id } : {}),
    });
    targets.push({ row });
  });
  lines.push(...others);
  if (showing === "original") {
    return {
      columns: live.columns,
      rows: live.rows,
      entries: live.rows.length,
      lines,
      cell: (_column, _row, content) => content,
      header: (_column, content) => content,
      rowMark: () => el("span", "table-review-mark"),
    };
  }
  const at = showingChanges ? targets[current] : undefined;

  const placed = showingChanges ? changesRows : merge.table.rows;
  const shown = new Map<TableRow, TableRow>();
  const rows = placed.map((row) => {
    const liveRow = merge.liveRows.get(row);
    const drawn = removedColumns.size > 0 && liveRow ? { ...row, values: { ...liveRow.values, ...row.values } } : row;
    shown.set(drawn, row);
    return drawn;
  });

  // Edited marks what the change adds alone: added entries and columns, and
  // the cells it sets, with no tooltip.
  const cellMark = (marks: EntryMarks | undefined, column: string): Mark | undefined => {
    if (!marks) return undefined;
    const changed = marks.changed.find((cell) => cell.column === column);
    if (changed) return { tag: "changed", tip: showingChanges ? was(changed.was) : undefined };
    return showingChanges && marks.kept.includes(column) ? KEPT : undefined;
  };
  const columnMark = (column: TableColumn): Mark | undefined => {
    const tag = columnTags.get(column.id);
    if (!tag || (!showingChanges && tag !== "added")) return undefined;
    if (tag === "kept") return KEPT;
    const before = live.columns.find((each) => each.id === column.id)?.label ?? column.label;
    return { tag, tip: tag === "changed" && before !== column.label ? was(before) : undefined };
  };
  return {
    columns: showingChanges ? changesColumns : merge.table.columns,
    rows,
    entries: merge.table.rows.length,
    lines,
    cell(column, row, content) {
      const marks = entries.get(shown.get(row) ?? row);
      const tag = columnTags.get(column.id);
      const whole =
        marks?.tag === "added" || marks?.tag === "removed"
          ? { tag: marks.tag }
          : tag === "added" || tag === "removed"
            ? { tag }
            : undefined;
      return marked(content, "table-review-cell", whole ?? cellMark(marks, column.id), false);
    },
    header: (column, content) => marked(content, "table-review-column", columnMark(column), at?.column === column.id),
    rowMark(row) {
      const merged = shown.get(row) ?? row;
      const tag = entries.get(merged)?.tag;
      const mark = el("span", "table-review-mark");
      if (at?.row === merged) mark.classList.add("table-review-current");
      if (!tag || (!showingChanges && tag !== "added")) return mark;
      mark.classList.add("chat-change-glyph", "chat-change-line-glyph", tag);
      mark.dataset.tooltip = TAG_TEXT[tag];
      if (tag === "kept") mark.dataset.tooltipLook = "warning";
      return mark;
    },
  };
}
