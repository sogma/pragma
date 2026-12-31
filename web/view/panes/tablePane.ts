import type { CardMode, TextToolkitInfo } from "../../../src/protocol/api.ts";
import { cardWithField, cardWithFieldRenamed, cardWithoutField } from "../../../src/protocol/card.ts";
import { columnIdFor, columnIdOf } from "../../../src/protocol/columnId.ts";
import type { FlowAction } from "../../../src/protocol/flowActions.ts";
import { localDay } from "../../../src/protocol/localDay.ts";
import { isPrivateMetadata, stampTableDates, TABLE_DATE_KEYS } from "../../../src/protocol/metadata.ts";
import { basenameOf, dirnameOf, isLibraryRoot, parseRootedPath } from "../../../src/protocol/rootedPath.ts";
import { serializeTableFile } from "../../../src/protocol/tableHtml.ts";
import type {
  CardTile,
  MetadataEntry,
  SmallCardTile,
  TableColumn,
  TableFile,
  TableLayout,
  TableRow,
} from "../../../src/protocol/types.ts";
import {
  COLUMN_TYPE_OPTIONS,
  emptyFieldValue,
  isFlowFile,
  isTableLayout,
  newTableRow,
  TABLE_LAYOUTS,
} from "../../../src/protocol/types.ts";
import {
  changeTableColumnId,
  type FileResponse,
  postTableLayout,
  type TableFileResponse,
} from "../../core/apiClient.ts";
import { readTableHtml } from "../../core/htmlFiles.ts";
import { DRAGGED_ENTRY_TYPE, readDraggedPath, stripExtension } from "../../core/paths.ts";
import { entryIconAt, offeredFiles, pathNames, writePathFrom } from "../../core/spaceTree.ts";
import { scopeOfTab } from "../../core/tabContext.ts";
import {
  createMediaPreview,
  type PreviewSources,
  type SelectedReads,
  servedPreviewSources,
} from "../../filePreview.ts";
import { availableToolkits, createFormatColumn } from "../../formatColumn.ts";
import { createLayoutPanel } from "../../layoutPanel.ts";
import { createTableRowFocus, type TableRowFocus } from "../../lib/activeTableRow.ts";
import {
  cardParts,
  createAddButton,
  createColumnHeader,
  createTableForm,
  focusRowAt,
  type RowMenu,
  rowName,
  startLabelRename,
  valueCells,
  wireRowSelection,
} from "../../lib/dataGrid.ts";
import { type Disposable, DisposableStore } from "../../lib/disposable.ts";
import { el, iconButton } from "../../lib/dom.ts";
import { createFieldPopover } from "../../lib/fieldPopover.ts";
import { type CellOptions, createCell } from "../../lib/fieldValue.ts";
import { flash } from "../../lib/flash.ts";
import { type Flyout, openFlyout } from "../../lib/flyout.ts";
import { createLinksPopover, type LinksPopover, takeLinkDrops } from "../../lib/linksPopover.ts";
import type { OpenPlace } from "../../lib/openPlace.ts";
import { createPathLabel } from "../../lib/pathLabel.ts";
import { createRowSelection } from "../../lib/rowSelection.ts";
import { createPageFind } from "../../pageFind.ts";
import { createRowCard } from "../../rowCard.ts";
import { contextCardMode } from "../../services/contextPicks.ts";
import { type DialogHandle, type DialogService, dialogsOver } from "../../services/dialog.ts";
import type { TableAtClick } from "../../services/documentBinding.ts";
import type { EditorPane, EditorPaneDescriptor } from "../../services/editorPanes.ts";
import { fieldSettingItems } from "../../services/fieldSettings.ts";
import type { FormatRegistry } from "../../services/formats.ts";
import { promptMediaFolder } from "../../services/mediaField.ts";
import type { ContextMenuService } from "../../services/menus.ts";
import { readPathValue } from "../../services/pathField.ts";
import type { SaveSource } from "../../services/saveQueue.ts";
import { type Setting, tableTools, tableToolsExtra } from "../../services/settings.ts";
import type { Tabs } from "../../services/tabs.ts";
import { openTreePicker } from "../../services/treePicker.ts";
import { tableCellControls } from "../../tableCells.ts";
import { createTableProposals, type TableProposals, type TableReviewView } from "../../tableProposals.ts";
import type { TableDrawing } from "../../tableReview.ts";
import type { MetadataProperties } from "../metadataProperties.ts";

let addColumnFlyout: Flyout | undefined;

function closeAddColumnPopover(): void {
  addColumnFlyout?.close();
}

// The caller backfills existing rows and saves the Table once the column
// has its id. Opening the form must leave the working copy alone.
function openAddColumnPopover(
  anchor: HTMLElement,
  existingIds: ReadonlySet<string>,
  onAdd: (column: TableColumn) => void,
): void {
  const { element: popover, focus } = createFieldPopover({
    title: "Add column",
    nameLabel: "Column name",
    typeLabel: "Column type",
    types: COLUMN_TYPE_OPTIONS,
    onSubmit: ({ label, type, options, default: fill, max, reject }) => {
      // No id field: the name implies a fair one, and the column's menu
      // changes it, so typing one here isn't worth the friction.
      const column: TableColumn = {
        id: columnIdFor(label, existingIds),
        type: type as TableColumn["type"],
        label,
      };
      if (options) column.options = options;
      if (fill) column.default = fill;
      if (max !== undefined) column.max = max;
      if (reject) column.reject = reject;
      onAdd(column);
      closeAddColumnPopover();
    },
    onCancel: closeAddColumnPopover,
  });

  addColumnFlyout = openFlyout(anchor, popover, () => {
    addColumnFlyout = undefined;
  });
  focus();
}

// Deleting a column only changes the working copy and schedules a debounced
// save — no network round-trip to await, so the confirmation has no busy
// state.
function confirmDeleteColumn(
  dialog: DialogService,
  column: TableColumn,
  onConfirm: (column: TableColumn) => void,
): void {
  void dialog
    .confirm({
      title: `Delete "${column.label}" column?`,
      message: `This permanently deletes the "${column.label}" column and its data from every row. This cannot be undone.`,
      confirmLabel: "Delete",
      danger: true,
    })
    .then((confirmed) => {
      if (confirmed) onConfirm(column);
    });
}

// The Flows an id change rewrites, as its confirm lists them: a path a line.
function flowList(flows: readonly string[]): HTMLElement {
  const list = el("span", "dialog-path-list");
  for (const flow of flows) {
    if (list.childElementCount > 0) list.append(document.createElement("br"));
    list.append(createPathLabel(flow, pathNames, { type: "file" }));
  }
  return list;
}

// Whether a fresh read of the Table keeps its ticks, each on the row in its
// place. Rows have no id, so only a read that changed nothing but the ticked
// rows, or added rows after the last, can be told apart from one that moved
// them: a Flow writing back into the ticked rows reads so. Anything else
// clears them, so Delete never acts on a row the user didn't tick.
function ticksCarried(
  before: readonly TableRow[],
  after: readonly TableRow[],
  columns: readonly TableColumn[],
  ticked: (row: TableRow) => boolean,
): boolean {
  if (after.length < before.length) return false;
  const same = (a: TableRow, b: TableRow) => columns.every(({ id }) => (a.values[id] ?? "") === (b.values[id] ?? ""));
  return before.every((row, index) => ticked(row) || same(row, after[index]));
}

// One entry is named in its confirm, several counted.
function confirmDeleteRows(dialog: DialogService, names: readonly string[], onConfirm: () => void): void {
  const [name] = names;
  const one = names.length === 1;
  void dialog
    .confirm({
      title: !one ? `Delete ${names.length} entries?` : name ? `Delete "${name}" entry?` : "Delete this entry?",
      message: one
        ? "This permanently deletes the entry and its data. This cannot be undone."
        : "This permanently deletes the entries and their data. This cannot be undone.",
      confirmLabel: "Delete",
      danger: true,
    })
    .then((confirmed) => {
      if (confirmed) onConfirm();
    });
}

export interface TableViewDeps {
  // Draws the column ⋮ menu (services/menus.ts).
  contextMenu: ContextMenuService;
  editorTable: HTMLElement;
  dialog: DialogService;
  // Its group's reading-view toggle — session state, not a persisted
  // setting — read here to decide editable vs. locked grid.
  isReadingView: () => boolean;
  // Whether the tab may leave reading view at all, which a row's card asks
  // before reading or editing on its own.
  canLeaveReadingView: () => boolean;
  // `onWritten` runs once that content is written, unless a newer save of
  // the path supersedes it first.
  scheduleSave: (path: string, content: string, onWritten?: () => void, source?: SaveSource) => void;
  // Called after every (re-)render, once editorTable's new content — and
  // the table's name, once known — is in hand, so the group re-places its
  // title bar.
  onRendered: () => void;
  // Opens what a path cell names, by its rooted path, as a link opens it: a
  // path ending in `/` as its folder.
  openPath: (rootedPath: string, place?: OpenPlace) => void;
  // Reads an open document again, after a write it didn't make: a Flow an
  // id change rewrote.
  reloadPath: (path: string) => void;
  // A click on a media cell's picture, with the cell's field.
  openMedia: (rootedPath: string, field: HTMLElement) => void;
  // The pane's box, which a row's card lies over; without one, rows have
  // no card. Given with it, the mode a card was last switched to in the
  // tab's context, and whether a picture's preview shows over the card.
  overlayHost?: HTMLElement;
  cardMode?: () => Setting<CardMode | undefined>;
  cardCovered?: () => boolean;
  // The status bar's line of the pane's own: how many rows are ticked, or
  // how many the Table has in the view of a change chosen.
  reportReadout?: (text: string) => void;
  // A layout picked from Layout: the pane draws it and keeps it for the
  // table's next open, as it keeps ⋮ › Layout's.
  pickLayout?: (layout: TableLayout) => void;
  // A change to the Table's links was written, so its toolkits are read again.
  linksWritten?: () => void;
}

export interface TableView extends TableReviewView, TableRowFocus, Disposable {
  setRowToolkit(linked: boolean): void;
  // The view's own controls for the floating toolbar: Delete, for the
  // ticked rows.
  readonly toolbar: HTMLElement;
  // Design mode: the column tools shown, over the same grid locked. Off
  // again when the view lets its table go or draws a different one: the view
  // outlives its tab, so a mode entered for one table would otherwise reach
  // the next one opened in its group.
  isDesigning(): boolean;
  setDesigning(on: boolean): void;
  // Which way the rows are drawn. A table is first drawn in the layout
  // picked for it on this install, else in the one its file names; a redraw
  // of the same table keeps the one shown. Never written back to the file.
  getLayout(): TableLayout;
  setLayout(layout: TableLayout): void;
  // Sets the working copy from a freshly fetched file and draws it — a
  // fresh open always starts from file.rows; a later refresh() (e.g. a
  // reading-view toggle) reuses the same working copy instead of
  // re-deriving from this now-stale `file` snapshot.
  render(file: TableFileResponse): void;
  // Re-draws from the current working copy — main.ts calls this on a
  // reading-view toggle while a table is open.
  refresh(): void;
  // Replaces the working copy's metadata block and saves it.
  setMetadata(metadata: MetadataEntry[]): void;
  // Clears the working copy — every pane-switcher that isn't opening a
  // table calls this (one shadow variable per pane-switcher, owned by this
  // module instead of a bare main.ts closure variable).
  clear(): void;
  isActive(): boolean;
  // For refreshEditorTitle's title-bar fallback (main.ts) — undefined
  // outside a table tab.
  getFileName(): string | undefined;
  // A row's card, while one shows over the pane, and its own switch
  // between reading and editing (RowCard.toggleReading).
  isCardOpen(): boolean;
  closeCard(): void;
  toggleCardReading(): boolean;
  // The Table as a toolkit click takes it; undefined with none drawn.
  atClick(): TableAtClick | undefined;
}

// Owns the open `.table.html` file's live working copy (columns + rows) and
// draws it into `editorTable`. `rows` is persisted file content (see
// docs/protocol.md's "Tables" section), so every add/edit/delete
// re-serializes the whole file through the debounced-PUT save a CodeMirror
// document's edits use — nothing is session-only but the working copy.
export function createTableView(deps: TableViewDeps): TableView {
  const store = new DisposableStore();
  let activeTable:
    | {
        file: TableFileResponse;
        columns: TableColumn[];
        rows: TableRow[];
        card?: CardTile[];
        smallCard?: SmallCardTile[];
        links: string[];
      }
    | undefined;
  let designing = false;
  // A change to the links written since the toolkits were last read.
  let linksUnread = false;
  let layout: TableLayout = "list";
  let drawn: HTMLElement | undefined;
  let appendRow: ((row: TableRow) => HTMLTableRowElement) | undefined;
  // A new row's card can change just the tail until it visits another
  // entry, a delete shifts the indices, or the grid is replaced.
  let appended: { row: TableRow; element: HTMLTableRowElement } | undefined;
  // The row Add opened its card on, left out of every save until a value is
  // set in it, so an entry closed empty leaves the file as it was. `values`
  // are those it was drawn with, which a select's first option fills in, so
  // they don't count as set.
  let pending: { row: TableRow; values: Record<string, string> } | undefined;
  // Dropped as its card closed: focus goes back to Add, not to a row.
  let dropped = false;
  // An assistant change drawn over the rows, made again from them on each draw,
  // and this draw's: the Table takes no edit while it shows.
  let reviewing: ((live: TableFile) => TableDrawing | undefined) | undefined;
  let drawing: TableDrawing | undefined;
  const focus = createTableRowFocus(deps.editorTable, {
    rows() {
      if (!activeTable?.columns.length || designing || drawing) return;
      if (activeTable.file.locked || isPrivateMetadata(activeTable.file.metadata)) return;
      return activeTable.rows;
    },
    pending: () => pending?.row,
    openCard: () => rowCard?.shown(),
    showCard: (place) => rowCard?.open(place),
  });
  store.add(focus);

  // Every save bumps `modified` to today; `created` is set the same way the
  // first time a table's ever saved through pragma (there's no separate
  // "new table" flow to have set it earlier — see docs/protocol.md's Tables
  // section) and left untouched after that.
  function persistActiveTable(onWritten?: () => void, source?: SaveSource): void {
    if (!activeTable) return;
    const { file } = activeTable;
    // Belt-and-braces against the pane's own read-only lock: re-serializing a
    // locked file drops whatever this build couldn't parse out of it.
    if (file.locked) return;
    settlePending();
    const working = workingFile(activeTable);
    const content = serializeTableFile({
      ...working,
      metadata: stampTableDates(working.metadata, localDay(new Date())),
    });
    // A save that overtakes the one carrying a links change carries it too,
    // so whichever lands reads the toolkits again.
    deps.scheduleSave(
      file.path,
      content,
      () => {
        onWritten?.();
        if (!linksUnread) return;
        linksUnread = false;
        deps.linksWritten?.();
      },
      source,
    );
  }

  // The file's own layout is carried through untouched: a layout switch is
  // not an edit.
  function workingFile(table: NonNullable<typeof activeTable>): TableFile {
    const { file, columns, rows, card, smallCard, links } = table;
    const unwritten = pending?.row;
    return {
      version: file.version,
      name: file.name,
      metadata: file.metadata,
      columns,
      rows: unwritten ? rows.filter((row) => row !== unwritten) : rows,
      layout: file.layout,
      rowHeight: file.rowHeight,
      card,
      smallCard,
      links,
    };
  }

  // The entry Add opened is written from the first value set in it on, and
  // stays written even if that value is taken back.
  function settlePending(): void {
    if (!pending) return;
    const { row, values } = pending;
    const keys = new Set([...Object.keys(values), ...Object.keys(row.values)]);
    if ([...keys].some((key) => (row.values[key] ?? "") !== (values[key] ?? ""))) pending = undefined;
  }

  // As its card closes, an entry with nothing set in it goes; one set but
  // not yet saved is saved. True where a row went.
  function dropPending(): boolean {
    if (!pending || !activeTable) return false;
    settlePending();
    if (!pending) {
      persistActiveTable();
      return false;
    }
    const at = activeTable.rows.indexOf(pending.row);
    pending = undefined;
    if (at < 0) return false;
    activeTable.rows.splice(at, 1);
    return true;
  }

  // Shared by both Add-column entry points (the empty-table state and the
  // header's "+" cell). Redraws the whole pane: a new column changes every
  // row's cell count, so there's no narrower update worth doing.
  //
  // Backfills the rows already there with the type's empty value, never a
  // new row's: the moment a date-and-time column appeared is no time they were
  // added at.
  function addColumn(column: TableColumn): void {
    if (!activeTable) return;
    activeTable.columns.push(column);
    activeTable.card = cardWithField(activeTable.card, column.id);
    activeTable.smallCard = cardWithField(activeTable.smallCard, column.id);
    const value = emptyFieldValue(column);
    for (const row of activeTable.rows) row.values[column.id] = value;
    persistActiveTable();
    renderActiveTablePane();
  }

  // A setting from the column menu, such as a media column's Show name,
  // applied by column id to the Table it was asked on, if still open: a
  // prompt can outlive a reload. Redrawn, so every cell takes it at once;
  // rows keep their values.
  function changeColumn(path: string, id: string, edit: (column: TableColumn) => void): void {
    const target = activeTable?.file.path === path ? activeTable.columns.find((each) => each.id === id) : undefined;
    if (!target) return;
    edit(target);
    persistActiveTable();
    renderActiveTablePane();
  }

  // The column menu's "Change id…": the id every row's value and every Flow
  // naming the column key it by. The Flows change first, behind a confirm
  // that lists them, then this Table. An open Flow is read again once the
  // Table's save lands, or its Make Object would read the old id and drop
  // the wires the rewrite moved.
  async function changeColumnId(path: string, column: TableColumn): Promise<void> {
    const from = column.id;
    const typed = await deps.dialog.prompt({
      title: `Id of "${column.label}"`,
      message: "Flows name the column by its id. Renaming the column never changes it.",
      label: "Id",
      value: from,
      submitLabel: "Change",
      validate: (value) => {
        const id = columnIdOf(value);
        if (!id) return "An id needs a letter or a digit.";
        if (id !== from && activeTable?.columns.some((each) => each.id === id))
          return `"${id}" is another column's id.`;
        return undefined;
      },
    });
    const to = typed === null ? from : columnIdOf(typed);
    if (to === from) return;
    let changed: string[] = [];
    try {
      const flows = await changeTableColumnId({ path, from, to, apply: false });
      if (flows.length > 0) {
        const confirmed = await deps.dialog.confirm({
          title: `Change the id "${from}" to "${to}"?`,
          message: [
            "These Flows use the column, and will be updated to the new id:",
            flowList(flows),
            "Anything else that names the old id won't follow, such as another Table with the same columns that a Flow reaches through a wired path.",
          ],
          confirmLabel: "Change id",
        });
        if (!confirmed) return;
        changed = await changeTableColumnId({ path, from, to, apply: true });
      }
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Changing the column's id failed.");
      return;
    }
    renameColumnId(path, from, to, () => {
      for (const flow of changed) deps.reloadPath(flow);
    });
  }

  // A column's id, changed in the working copy: the column, every row's
  // value and the cards' tiles, everything else as it was.
  function renameColumnId(path: string, from: string, to: string, onWritten: () => void): void {
    const column = activeTable?.file.path === path ? activeTable.columns.find((each) => each.id === from) : undefined;
    if (!activeTable || !column) return;
    column.id = to;
    for (const row of activeTable.rows) {
      if (!Object.hasOwn(row.values, from)) continue;
      row.values[to] = row.values[from];
      delete row.values[from];
    }
    activeTable.card = cardWithFieldRenamed(activeTable.card, from, to);
    activeTable.smallCard = cardWithFieldRenamed(activeTable.smallCard, from, to);
    persistActiveTable(onWritten);
    renderActiveTablePane();
  }

  // The column menu's "Delete column", behind its confirm: removes the
  // column and every row's value for it, persists, and redraws the whole
  // pane, since a removal changes every row's cell count. `column` is
  // matched by identity, not id or index — nothing can mutate
  // activeTable.columns while the confirm modal is open.
  function deleteColumn(column: TableColumn): void {
    if (!activeTable) return;
    const index = activeTable.columns.indexOf(column);
    if (index === -1) return;
    activeTable.columns.splice(index, 1);
    activeTable.card = cardWithoutField(activeTable.card, column.id);
    activeTable.smallCard = cardWithoutField(activeTable.smallCard, column.id);
    for (const row of activeTable.rows) delete row.values[column.id];
    persistActiveTable();
    renderActiveTablePane();
  }

  // Rows deleted behind their confirm: from a card's delete button, a card's
  // ⋮, a right-click, or the toolbar for the ticked rows; `redraw` updates
  // the view once they are gone. Matched by identity in the working copy, so
  // a reload while the confirm is up deletes nothing.
  function deleteRows(rows: readonly TableRow[], redraw: () => void): void {
    if (rows.length === 0) return;
    const names = rows.map((row) => rowName(activeTable?.columns ?? [], row));
    confirmDeleteRows(deps.dialog, names, () => {
      if (!activeTable) return;
      const gone = new Set(rows);
      const kept = activeTable.rows.filter((row) => !gone.has(row));
      if (kept.length === activeTable.rows.length) return;
      // In place: a card list redraws from the array it was drawn with.
      activeTable.rows.splice(0, activeTable.rows.length, ...kept);
      persistActiveTable();
      redraw();
      focus.refresh();
    });
  }

  // After a delete: from the card, the card closes onto the row that takes
  // its place.
  function redrawAfterDelete(): void {
    if (rowCard?.isOpen()) {
      appended = undefined;
      rowCard.close();
      return;
    }
    renderActiveTablePane();
    deps.onRendered();
  }

  // A row's Delete entry, on its card's ⋮ and its right-click, offered in
  // Edit mode alone, as the toolbar's Delete is.
  function rowMenu(index: number): RowMenu {
    const row = activeTable?.rows[index];
    if (!row || valuesLocked()) return {};
    return {
      items: [
        {
          label: "Delete entry",
          group: "trash",
          glyph: "var(--icon-trash)",
          danger: true,
          run: () => deleteRows([row], redrawAfterDelete),
        },
      ],
    };
  }

  // Governs where the next drop lands, never what's already linked: no
  // value is re-pointed or moved. Redrawn so every cell's drop picks it up.
  // Applied by column id to whatever is open when it's saved: a reload
  // while the prompt was up replaces the column object it was opened for.
  let folderPrompt: DialogHandle | undefined;
  function editMediaFolder(column: TableColumn): void {
    if (!activeTable) return;
    const path = activeTable.file.path;
    void promptMediaFolder({
      dialog: deps.dialog,
      docDir: dirnameOf(path),
      current: column.mediaFolder ?? "",
      onOpen: (handle) => {
        folderPrompt = handle;
      },
    }).then((folder) => {
      folderPrompt = undefined;
      const target = activeTable?.file.path === path ? activeTable.columns.find((c) => c.id === column.id) : undefined;
      if (folder === null || !target || folder === (target.mediaFolder ?? "")) return;
      if (folder) target.mediaFolder = folder;
      else delete target.mediaFolder;
      persistActiveTable();
      renderActiveTablePane();
    });
  }

  const cellControls = tableCellControls({
    tablePath: () => activeTable?.file.path ?? "",
    openMedia: deps.openMedia,
    openPath: deps.openPath,
    dialog: deps.dialog,
  });

  // One cell, by the column's type: its editor in Edit, its value as content
  // wherever values are locked (reading view, Design, a locked file). A blank
  // select takes its first option, as a new row's would.
  function buildTableCell(
    column: TableColumn,
    row: TableRow,
    onChange: () => void,
    readOnly: boolean,
    options?: CellOptions,
  ): HTMLElement {
    if (column.type === "select" && !readOnly) row.values[column.id] ||= column.options?.[0] ?? "";
    const set = (value: string): void => {
      const changed = row.values[column.id] !== value;
      row.values[column.id] = value;
      onChange();
      if (changed) focus.edited(row);
    };
    return createCell(column, row.values[column.id] ?? "", set, readOnly, cellControls, options);
  }

  // Values lock as the grid's do. The card's layout is the Table's shape,
  // so it is arranged in Design mode alone, as the columns are.
  const valuesLocked = (): boolean =>
    deps.isReadingView() || activeTable?.file.locked !== undefined || designing || drawing !== undefined;
  const arrangeable = (): boolean =>
    designing && !deps.isReadingView() && activeTable !== undefined && !activeTable.file.locked && !drawing;

  // The rows ticked in the list, known by their id, which outlasts a fresh
  // read of the file. A row without one is known by the row itself, which a
  // fresh read replaces: `render` ticks it again only where it can tell it is
  // the same row (`ticksCarried`).
  const selection = createRowSelection<TableRow>({
    rows: () => activeTable?.rows ?? [],
    key: (row) => row.id ?? row,
    changed: showToolbar,
    root: deps.editorTable,
  });
  const deleteButton = iconButton("table-delete-selected", "Delete entry");
  deleteButton.append(el("span", "table-delete-selected-icon"));
  deleteButton.addEventListener("click", () => deleteRows(selection.selected(), redrawAfterDelete));
  const layoutButton = el("button", "flat-button table-toolbar-button", "Layout");
  layoutButton.type = "button";
  layoutButton.setAttribute("aria-haspopup", "dialog");
  layoutButton.addEventListener("click", openLayout);
  // How many Flows the Table links, in the pill a count wears on any control.
  const linksButton = el("button", "flat-button table-toolbar-button");
  linksButton.type = "button";
  linksButton.setAttribute("aria-haspopup", "dialog");
  const linksCount = el("span", "count-badge");
  const linksDigits = el("span");
  linksCount.append(linksDigits);
  linksButton.append("Links", linksCount);
  linksButton.addEventListener("click", openLinks);
  takeLinkDrops(linksButton, () => (linksFlyout ? linksPopover : showLinks()));
  const toolbar = el("div", "table-toolbar");
  toolbar.hidden = true;
  // Links first, so neither Delete nor Layout moves it as they come and go.
  toolbar.append(linksButton, deleteButton, layoutButton);
  let layoutFlyout: Flyout | undefined;
  let linksFlyout: Flyout | undefined;
  let linksPopover: LinksPopover | undefined;

  // Delete for the ticked rows is offered where rows can change: Edit mode,
  // on the list. Its label, which its tooltip shows, counts them. Layout is
  // offered in Design mode alone, where the Table's shape changes. Links,
  // wherever the Table can be saved.
  function showToolbar(): void {
    const count = selection.count();
    const total = activeTable?.rows.length ?? 0;
    deleteButton.hidden = count === 0 || valuesLocked() || layout !== "list";
    layoutButton.hidden = !arrangeable();
    linksButton.hidden = !linksEditable() || drawing !== undefined;
    toolbar.hidden = deleteButton.hidden && layoutButton.hidden && linksButton.hidden;
    if (layoutButton.hidden) layoutFlyout?.close();
    if (linksButton.hidden) linksFlyout?.close();
    const links = activeTable?.links.length ?? 0;
    linksCount.hidden = links === 0;
    linksDigits.textContent = String(links);
    linksButton.setAttribute("aria-pressed", String(links > 0));
    deleteButton.setAttribute("aria-label", count === 1 ? "Delete entry" : `Delete ${count} entries`);
    const entries = (of: number) => (of === 1 ? "entry" : "entries");
    if (drawing) deps.reportReadout?.(`${drawing.entries.toLocaleString()} ${entries(drawing.entries)}`);
    else deps.reportReadout?.(count === 0 ? "" : `${count} of ${total} ${entries(total)} selected`);
  }

  // A Table in a library has no toolkits, so nothing to link.
  const linksEditable = (): boolean =>
    activeTable !== undefined &&
    !deps.isReadingView() &&
    activeTable.file.locked === undefined &&
    !isLibraryRoot(parseRootedPath(activeTable.file.path).root);
  const tableDir = (): string => dirnameOf(activeTable?.file.path ?? "");

  // A Table's Flows come from the space, as its toolkits do.
  function droppedFlow(event: DragEvent): { link: string } | { refused: string } | undefined {
    if (!event.dataTransfer?.types.includes(DRAGGED_ENTRY_TYPE)) return undefined;
    const dragged = readDraggedPath(event);
    if (!dragged) return undefined;
    if (event.dataTransfer.getData(DRAGGED_ENTRY_TYPE) === "directory")
      return { refused: "Drop a Flow, not a folder." };
    if (!isFlowFile(dragged.path)) return { refused: "A Table links Flows." };
    if (isLibraryRoot(dragged.root)) return { refused: "A Table's Flows come from this space." };
    const link = writePathFrom(tableDir(), dragged);
    return link ? { link } : { refused: "This Table can't name that file." };
  }

  // A second press closes it.
  function openLinks(): void {
    if (linksFlyout) linksFlyout.close();
    else showLinks();
  }

  // Built fresh from the Table each time it opens.
  function showLinks(): LinksPopover {
    const written = (path: string) => writePathFrom(tableDir(), parseRootedPath(path)) ?? path;
    const popover = createLinksPopover({
      owner: "table",
      links: () => activeTable?.links ?? [],
      change(edit) {
        if (!activeTable || !linksEditable()) return;
        edit(activeTable.links);
        linksUnread = true;
        persistActiveTable();
        showToolbar();
      },
      open: deps.openPath,
      contextMenu: deps.contextMenu,
      close: () => linksFlyout?.close(),
      // The space's Flows, on its tree open on the Table's folder.
      pickFile: (anchor, pick) => {
        const flows = new Set(offeredFiles().filter((path) => isFlowFile(path)));
        openTreePicker({
          anchor,
          alignTo: anchor,
          picks: "files",
          offers: (path) => flows.has(path),
          chosen: (path) => activeTable?.links.includes(written(path)) ?? false,
          reveal: tableDir(),
          label: "Link a Flow to this Table",
          onPick: (path) => pick(written(path)),
        });
      },
      droppedFile: droppedFlow,
      describeLink(link) {
        const target = readPathValue(activeTable?.file.path ?? "", link);
        const path = target?.path ?? link;
        const use = isFlowFile(path) ? "toolkit" : "reference";
        const name = stripExtension(basenameOf(path));
        return { use, icon: entryIconAt(path, "file"), name, path, missing: !target?.present };
      },
      resized: () => linksFlyout?.reposition(),
    });
    linksButton.setAttribute("aria-expanded", "true");
    linksFlyout = openFlyout(
      linksButton,
      popover.element,
      () => {
        linksButton.setAttribute("aria-expanded", "false");
        linksFlyout = undefined;
        linksPopover = undefined;
      },
      { takesSidebarDrops: true },
    );
    linksPopover = popover;
    return popover;
  }

  // A row's name: its title column's value, else its place.
  function rowTitle(index: number): string {
    const { title } = cardParts(activeTable?.columns ?? []);
    const text = title ? (activeTable?.rows[index]?.values[title.id] ?? "").trim() : "";
    return text || `Row ${index + 1}`;
  }

  // Built fresh from the Table each time it opens, so a second press closes
  // it before a new one is made.
  function openLayout(): void {
    if (layoutFlyout) {
      layoutFlyout.close();
      return;
    }
    const panel = createLayoutPanel({
      layout: () => layout,
      setLayout: (next) => (deps.pickLayout ? deps.pickLayout(next) : showLayout(next)),
      fields: () => activeTable?.columns ?? [],
      parts: () => cardParts(activeTable?.columns ?? []),
      ownTitle: false,
      card: () => activeTable?.smallCard,
      arrange(tiles) {
        if (!activeTable || !arrangeable()) return;
        activeTable.smallCard = tiles;
        persistActiveTable();
        renderActiveTablePane();
      },
      count: () => activeTable?.rows.length ?? 0,
      title: rowTitle,
      content(tile, index) {
        const row = activeTable?.rows[index];
        return row && tile.field ? buildTableCell(tile.field, row, persistActiveTable, true) : undefined;
      },
      contextMenu: deps.contextMenu,
    });
    layoutButton.setAttribute("aria-expanded", "true");
    layoutFlyout = openFlyout(layoutButton, panel.element, () => {
      layoutButton.setAttribute("aria-expanded", "false");
      panel.dispose();
      layoutFlyout = undefined;
    });
  }

  // A row's full card over the pane, its values the grid's own.
  const rowCard = deps.overlayHost
    ? createRowCard({
        host: deps.overlayHost,
        count: () => activeTable?.rows.length ?? 0,
        fields: () => activeTable?.columns ?? [],
        card: () => activeTable?.card,
        cell(column, index, { multiline, reading }) {
          const row = activeTable?.rows[index] ?? { values: {} };
          if (appended && appended.row !== row) appended = undefined;
          const locked = reading || activeTable?.file.locked !== undefined || designing;
          return buildTableCell(column, row, persistActiveTable, locked, { multiline });
        },
        title: rowTitle,
        readingView() {
          const mode = deps.cardMode?.().get();
          return mode === undefined ? deps.isReadingView() : mode === "read";
        },
        switched: (reading) => deps.cardMode?.().set(reading ? "read" : "edit"),
        switchable: () =>
          deps.canLeaveReadingView() && activeTable !== undefined && !activeTable.file.locked && !designing,
        source: () => activeTable?.file.name || basenameOf(activeTable?.file.path ?? "").replace(/\.table\.html$/, ""),
        shown: (place) => focus.activate(place),
        arrangeable,
        arrange(tiles) {
          if (!activeTable || !arrangeable()) return;
          activeTable.card = tiles;
          persistActiveTable();
        },
        closed(index) {
          if (appended && appendRow) {
            appended.element.remove();
            if (!dropped) appendRow(appended.row);
            appended = undefined;
            rowsChanged();
          } else {
            renderActiveTablePane();
          }
          deps.onRendered();
          if (!dropped) focusRowAt(deps.editorTable, index, selection);
          else deps.editorTable.querySelector<HTMLElement>(".data-table-add-row")?.focus();
          dropped = false;
        },
        closing() {
          dropped = dropPending();
        },
        menuOf: rowMenu,
        covered: deps.cardCovered,
        contextMenu: deps.contextMenu,
      })
    : undefined;
  if (rowCard) store.add(rowCard);
  store.add(wireRowSelection(deps.editorTable, { menuOf: rowMenu, selection, locked: valuesLocked }));

  // The column's ⋮ menu — the only way to Rename or Delete it. Its rows act
  // on this column directly; the shared component draws it.
  function buildColumnMenuButton(column: TableColumn, labelEl: HTMLElement): HTMLElement {
    const menuButton = iconButton("data-table-column-menu", "Column options");
    menuButton.append(el("span", "data-table-column-menu-icon"));
    menuButton.addEventListener("click", () => {
      closeAddColumnPopover();
      if (deps.contextMenu.isOpen(menuButton)) {
        deps.contextMenu.close();
        return;
      }
      const path = activeTable?.file.path ?? "";
      deps.contextMenu.open({
        anchor: menuButton,
        ariaLabel: "Column options",
        items: [
          {
            label: "Rename…",
            run: () =>
              startLabelRename(labelEl, (label) => {
                column.label = label;
                persistActiveTable();
              }),
          },
          { label: "Change id…", run: () => void changeColumnId(path, column) },
          ...fieldSettingItems(column, {
            change: (edit) => changeColumn(path, column.id, edit),
            dialog: deps.dialog,
            mediaFolder: () => editMediaFolder(column),
          }),
          {
            label: "Delete column",
            danger: true,
            run: () => confirmDeleteColumn(deps.dialog, column, deleteColumn),
          },
        ],
      });
    });
    return menuButton;
  }

  // Draws editorTable from the working copy, in editing mode (inputs, "New"),
  // design mode (the column tools over a locked grid) or reading mode (the
  // same grid, locked) — the table's half of the reading-view toggle text
  // documents follow too.
  function renderActiveTablePane(): void {
    if (!activeTable) return;
    appendRow = undefined;
    appended = undefined;
    drawing = reviewing?.(workingFile(activeTable));
    if (drawing) {
      renderReview(activeTable.file, drawing);
      return;
    }
    const { file, columns, rows } = activeTable;
    // Two independent locks on the whole grid: the session's reading-view
    // toggle, and a file this build must not save over (the save refuses it too).
    //
    // Past them, Edit and Design each change one thing: Edit values and rows,
    // Design the columns. Neither reaches the other's, so a mis-click while
    // entering data cannot delete a column and one while reshaping cannot
    // change a value. An empty table is the one exception: with no columns
    // there is nothing to protect and nothing else to do.
    const editable = !deps.isReadingView() && file.locked === undefined;
    const schemaTools = editable && designing;
    const readOnly = !editable || designing;

    // An empty Table offers its first column, in Edit as in Design; one with
    // columns offers a row in Edit.
    let after: HTMLElement | undefined;
    if (columns.length === 0) after = editable ? addFirstColumnButton() : undefined;
    else if (!readOnly) after = addRowButton();

    // Only what the last draw drew: the group's title bar shares this
    // element, and a redraw not followed by onRendered would leave none.
    drawn?.remove();
    drawn = createTableForm({
      columns,
      rows,
      // Design draws the layout picked too, so a card arranged from Layout
      // shows on the cards behind it. The column tools live in the list's
      // header, which cards have none of, so they show on List alone.
      layout,
      rowHeight: file.rowHeight,
      smallCard: activeTable.smallCard,
      locked: file.locked,
      version: file.version,
      editable,
      readOnly,
      // Drawn as content, each value builds its control when it is used: a
      // row's card stays a form, its few fields controls from the start.
      cell: (column, row) => buildTableCell(column, row, persistActiveTable, readOnly, { inPlace: true }),
      header: (column) => {
        const header = createColumnHeader(column.label, editable ? column.type : undefined);
        // Rename and delete are reachable only via the "⋮" menu, never a
        // click on the label, so a stray click while reading the table can't
        // start a rename. Renaming touches only this label, never the
        // column's identity (data-field/`column.id`, which row values and
        // options key off).
        if (schemaTools) header.element.appendChild(buildColumnMenuButton(column, header.label));
        return header.element;
      },
      lastHeader: schemaTools
        ? { header: addColumnHeader(columns), headerClass: "data-table-add-column-cell" }
        : undefined,
      // A card deletes from its own corner; a list row is ticked and deleted
      // from the toolbar.
      deleteRow: readOnly ? undefined : (row, redraw) => deleteRows([row], redraw),
      openRow: rowCard ? (_row, index) => rowCard.open(index) : undefined,
      // Design's grid ticks nothing: its tools are the columns'.
      selection: designing ? undefined : selection,
      onList(append) {
        appendRow = append;
      },
      after,
    });
    deps.editorTable.appendChild(drawn);
    rowsChanged();
  }

  function rowsChanged(): void {
    selection.prune();
    focus.refresh();
    showToolbar();
  }

  // A row's values flash, its margins left clear.
  function flashRow(tr: HTMLTableRowElement): void {
    for (const cell of tr.cells) if (!cell.matches(".row-gutter, .row-select")) flash(cell);
  }

  // A change drawn as a list that takes no edit and opens no card: what is
  // drawn is what Accept lands.
  function renderReview(file: TableFileResponse, shown: TableDrawing): void {
    drawn?.remove();
    drawn = createTableForm({
      columns: shown.columns,
      rows: shown.rows,
      layout: "list",
      rowHeight: file.rowHeight,
      locked: file.locked,
      version: file.version,
      editable: false,
      readOnly: true,
      cell: (column, row) =>
        shown.cell(
          column,
          row,
          buildTableCell(column, row, () => {}, true, { inPlace: true }),
        ),
      header: (column) => shown.header(column, createColumnHeader(column.label, undefined).element),
      rowMark: (row) => shown.rowMark(row),
    });
    deps.editorTable.appendChild(drawn);
    selection.clear();
    focus.refresh();
    showToolbar();
  }

  // Design's "+" at the end of the header row.
  function addColumnHeader(columns: TableColumn[]): HTMLElement {
    const button = iconButton("data-table-add-column", "Add column");
    button.append(el("span", "data-table-add-column-icon"));
    button.addEventListener("click", () => {
      openAddColumnPopover(button, new Set(columns.map((column) => column.id)), addColumn);
    });
    return button;
  }

  function addFirstColumnButton(): HTMLElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "action-button data-table-add-row";
    button.textContent = "+ Add column";
    button.addEventListener("click", () => openAddColumnPopover(button, new Set(), addColumn));
    return button;
  }

  function addRowButton(): HTMLElement {
    return createAddButton("entry", () => {
      if (!activeTable || valuesLocked()) return;
      dropPending();
      const row = newTableRow(activeTable, {}, new Date());
      activeTable.rows.push(row);
      if (!rowCard) persistActiveTable();
      if (appendRow && !rowCard?.isOpen()) {
        const element = appendRow(row);
        if (rowCard) appended = { row, element };
        rowsChanged();
      } else {
        renderActiveTablePane();
      }
      if (!rowCard) return;
      pending = { row, values: { ...row.values } };
      rowCard.open(activeTable.rows.length - 1, { editing: true });
    });
  }

  function showLayout(next: TableLayout): void {
    layout = next;
    // Cards tick nothing either.
    if (next !== "list") selection.clear();
    if (!activeTable) return;
    renderActiveTablePane();
    deps.onRendered();
  }

  return {
    toolbar,
    dispose: () => store.dispose(),
    activeRow: focus.activeRow,
    onActiveRowChanged: focus.onActiveRowChanged,
    hasNextRow: focus.hasNextRow,
    nextRow: focus.nextRow,
    setRowToolkit: focus.setLinked,
    isDesigning: () => designing,
    setDesigning(on) {
      designing = on;
      // Design's grid ticks nothing, so ticks kept through it would act unseen.
      if (on) selection.clear();
      if (!activeTable) return;
      renderActiveTablePane();
      rowCard?.refresh();
      deps.onRendered();
    },
    getLayout: () => layout,
    setLayout: showLayout,
    render(file: TableFileResponse): void {
      const another = activeTable !== undefined && activeTable.file.path !== file.path;
      if (another) {
        designing = false;
        reviewing = undefined;
        folderPrompt?.close();
        rowCard?.close(false);
        selection.clear();
        focus.activate(-1);
      }
      if (activeTable === undefined || another) layout = file.localLayout ?? file.layout ?? "list";
      const before = another ? [] : (activeTable?.rows ?? []);
      const ticked = before.flatMap((row, index) => (!row.id && selection.has(row) ? [index] : []));
      // An entry being added isn't in the file yet: a fresh read keeps it,
      // last, and a card showing it stays on it.
      const adding = pending && before.includes(pending.row) ? pending.row : undefined;
      const onAdding = adding !== undefined && rowCard?.shown() === before.indexOf(adding);
      const onCurrent = rowCard?.isOpen() && focus.activeRow()?.row.id;
      activeTable = {
        file,
        columns: file.columns,
        rows: [...file.rows.map((row) => ({ ...row, values: { ...row.values } })), ...(adding ? [adding] : [])],
        ...(file.card ? { card: file.card.map((tile) => ({ ...tile })) } : {}),
        ...(file.smallCard ? { smallCard: file.smallCard.map((tile) => ({ ...tile })) } : {}),
        links: [...(file.links ?? [])],
      };
      if (ticked.length > 0) {
        const rows = activeTable.rows;
        const carried = ticksCarried(before, rows, file.columns, selection.has) ? ticked.map((i) => rows[i]) : [];
        selection.replace([...rows.filter((row) => row.id && selection.has(row)), ...carried]);
      }
      renderActiveTablePane();
      if (onAdding) rowCard?.moved(activeTable.rows.length - 1);
      else if (onCurrent) {
        const current = focus.activeRow();
        if (current) rowCard?.moved(current.place);
        else rowCard?.close(false);
      }
      rowCard?.refresh();
      deps.onRendered(); // now that activeTable.file.name is in hand
    },
    refresh(): void {
      renderActiveTablePane();
      rowCard?.refresh();
      deps.onRendered();
    },
    setMetadata(metadata: MetadataEntry[]): void {
      if (!activeTable || activeTable.file.locked || deps.isReadingView()) return;
      activeTable.file.metadata = metadata;
      focus.refresh();
      persistActiveTable();
    },
    clear(): void {
      // Hosted outside this view, so nothing else would take it down with
      // the table it was about.
      folderPrompt?.close();
      layoutFlyout?.close();
      linksFlyout?.close();
      rowCard?.close(false);
      selection.clear();
      activeTable = undefined;
      focus.activate(-1);
      appendRow = undefined;
      appended = undefined;
      pending = undefined;
      designing = false;
      reviewing = undefined;
      drawing = undefined;
    },
    isActive(): boolean {
      return activeTable !== undefined;
    },
    getFileName(): string | undefined {
      return activeTable?.file.name;
    },
    current() {
      if (!activeTable || activeTable.file.locked) return undefined;
      if (rowCard?.isOpen()) {
        rowCard.close(false);
        renderActiveTablePane();
        deps.onRendered();
      }
      return activeTable && workingFile(activeTable);
    },
    review(drawingOf) {
      if (!activeTable || activeTable.file.locked) return undefined;
      if (!drawingOf && !reviewing) return undefined;
      reviewing = drawingOf;
      if (drawingOf) {
        rowCard?.close(false);
        closeAddColumnPopover();
        layoutFlyout?.close();
        linksFlyout?.close();
        designing = false;
      }
      renderActiveTablePane();
      deps.onRendered();
      if (!drawing) reviewing = undefined;
      return drawing;
    },
    // A change lands on the list, to be seen: a Table shown as cards shows
    // its list, and the layout picked for it stays.
    land(table, source, touched) {
      if (!activeTable || activeTable.file.locked) return;
      const { file } = activeTable;
      if (JSON.stringify(table.links ?? []) !== JSON.stringify(activeTable.links)) linksUnread = true;
      Object.assign(activeTable, {
        columns: table.columns,
        rows: table.rows,
        card: table.card,
        smallCard: table.smallCard,
        links: table.links ?? [],
      });
      Object.assign(file, { layout: table.layout, rowHeight: table.rowHeight });
      layout = "list";
      persistActiveTable(undefined, source);
      renderActiveTablePane();
      deps.onRendered();
      const shown = drawn?.querySelectorAll<HTMLTableRowElement>("tbody > tr") ?? [];
      activeTable.rows.forEach((row, index) => {
        if (touched.has(row) && shown[index]) flashRow(shown[index]);
      });
    },
    reveal(id) {
      const index = activeTable?.rows.findIndex((row) => row.id === id) ?? -1;
      const items = drawn?.querySelectorAll<HTMLElement>(layout === "cards" ? ".data-cards-card" : "tbody > tr");
      const item = index < 0 ? undefined : items?.[index];
      if (!item) return false;
      item.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      if (item instanceof HTMLTableRowElement) flashRow(item);
      else flash(item);
      return true;
    },
    isCardOpen: () => rowCard?.isOpen() ?? false,
    closeCard: () => rowCard?.close(),
    toggleCardReading: () => rowCard?.toggleReading() ?? false,
    atClick() {
      if (!activeTable) return undefined;
      const { rows } = activeTable;
      const selected = selection.selected();
      const activeRow = focus.activeRow();
      return {
        content: serializeTableFile(workingFile(activeTable)),
        columns: structuredClone(activeTable.columns),
        rows: selected.map((row) => ({ ...row, values: { ...row.values } })),
        places: selected.map((row) => rows.indexOf(row)),
        ...(activeRow && { activeRow }),
        private: isPrivateMetadata(activeTable.file.metadata),
      };
    },
  };
}

// ---- The Table pane ---------------------------------------------------
// The editor-group contract over createTableView above (docs/architecture.md's
// Files and views section): the pane owns its element, loads the file, and adapts the view.

export interface TablePaneDeps
  extends Omit<TableViewDeps, "editorTable" | "openMedia" | "linksWritten" | "cardMode" | "cardCovered"> {
  loadFile: (path: string) => Promise<FileResponse>;
  // Each context's mode for row cards on this install.
  cardModes: (context: string) => Setting<CardMode | undefined>;
  // The base the pane's next save names (see services/saveQueue.ts).
  noteRevision: (path: string, revision: string) => void;
  /** What is queued or held for `path` and not yet on disk. */
  pendingContent: (path: string) => string | undefined;
  metadataProperties: () => MetadataProperties;
  // Keeps the layout picked for the Table at `path` on this install.
  saveLayout: (path: string, layout: TableLayout) => Promise<void>;
  // What a media cell's preview and the Info section it fills read.
  previewSources: PreviewSources & SelectedReads;
  formats: Pick<FormatRegistry, "get">;
  tableTools: Setting<boolean>;
  tableToolsExtra: Setting<number>;
  runToolkit(toolkit: TextToolkitInfo, action: FlowAction): void;
  // The pane read the toolkits of the Table it shows: on each open, and once
  // a change to its links is written.
  toolkitsRead?: (pane: TablePane) => void;
  // A line in the group's status bar: an assistant change landed or decided.
  announce: (text: string) => void;
}

/** A Table's pane, as the Tools tab reads it: the Table shown with the
 * toolkits its last read gave, and the Table as a click there takes it. */
export interface TablePane extends EditorPane, TableRowFocus, Pick<TableProposals, "propose" | "decideProposal"> {
  readonly kind: "table";
  showProposalLine: TableProposals["showLine"];
  shownTable(): { path: string; toolkits: readonly TextToolkitInfo[] } | undefined;
  atClick(): (TableAtClick & { path: string }) | undefined;
}

export function isTablePane(pane: EditorPane): pane is TablePane {
  return pane.kind === "table";
}

// What a descriptor is wired with: everything but the hooks a pane takes
// from the group it is created in, the ones it reaches the server by, and
// the opens it makes through the tabs.
export type TablePaneWiring = Omit<
  TablePaneDeps,
  | "isReadingView"
  | "canLeaveReadingView"
  | "cardModes"
  | "tableTools"
  | "tableToolsExtra"
  | "onRendered"
  | "saveLayout"
  | "previewSources"
  | "openPath"
  | "reloadPath"
  | "reportReadout"
  | "announce"
> & { tabs: () => Pick<Tabs, "openSpacePath" | "reloadPath"> };

export function tablePane({ tabs, ...deps }: TablePaneWiring): EditorPaneDescriptor {
  return {
    kind: "table",
    chrome: { toolbar: true, readingView: true, statusbar: true, actions: ["data-design"] },
    create: (group) =>
      createTablePane({
        ...deps,
        saveLayout: postTableLayout,
        cardModes: contextCardMode,
        tableTools,
        tableToolsExtra,
        previewSources: servedPreviewSources(),
        openPath: (path, place) => void tabs().openSpacePath(path, { place }),
        reloadPath: (path) => void tabs().reloadPath(path),
        isReadingView: () => group.isReadingView(),
        canLeaveReadingView: () => group.canLeaveReadingView(),
        onRendered: () => group.rendered(),
        dialog: dialogsOver(deps.dialog, group.element),
        reportReadout: (text) => group.reportReadout(text),
        announce: (text) => void group.announce(text),
      }),
  };
}

export function createTablePane(deps: TablePaneDeps): TablePane {
  const element = document.createElement("div");
  element.className = "editor-table";
  // The pane's box, which stays still while the rows scroll in `element`,
  // so a preview laid over it doesn't scroll away with them.
  const frame = document.createElement("div");
  frame.className = "editor-table-pane";
  frame.append(element);
  // The context the tab is seen in, whose guides and look a previewed
  // still or clip shows.
  let context = "";
  const media = createMediaPreview(deps, frame, element, () => context);
  const view = createTableView({
    ...deps,
    editorTable: element,
    openMedia: media.open,
    overlayHost: frame,
    cardMode: () => deps.cardModes(context),
    cardCovered: () => media.isOpen(),
    pickLayout,
    linksWritten: () => void readToolkits(),
  });
  const properties = deps.metadataProperties();
  // Find searches the values in every mode, never replacing them.
  const find = createPageFind({ root: element, values: valueCells });
  const proposals = createTableProposals({
    view,
    shown: () => shown?.path,
    frame,
    announce: deps.announce,
  });

  // The file the view holds, whose metadata the Properties tab edits.
  let shown: TableFileResponse | undefined;
  // Its toolkits, as the server resolved them from its links.
  let toolkits: readonly TextToolkitInfo[] = [];

  const column = createFormatColumn({
    contextMenu: deps.contextMenu,
    bottom: () => frame.getBoundingClientRect().bottom,
    extra: deps.tableToolsExtra,
    runToolkit: deps.runToolkit,
    close: () => deps.tableTools.set(false),
  });
  function drawColumn(slide = false): void {
    const visible = deps.tableTools.get() && availableToolkits(toolkits);
    column.show(visible ? { toolkits } : undefined, slide);
  }
  const unsubscribe = deps.tableTools.subscribe(() => drawColumn(true));
  const resize = new ResizeObserver(column.fitToRoom);
  resize.observe(frame);

  function showToolkits(file: TableFileResponse): void {
    toolkits = file.toolkits ?? [];
    view.setRowToolkit(toolkits.some((toolkit) => toolkit.actions.some((action) => action.nodeType === "activeRow")));
    drawColumn();
    deps.toolkitsRead?.(pane);
  }

  // A failed read keeps the buttons shown until the next open.
  async function readToolkits(): Promise<void> {
    const table = shown;
    if (!table) return;
    const file = await deps.loadFile(table.path).catch(() => undefined);
    if (shown === table && file?.kind === "table") showToolkits(file);
  }

  // Drawn at once, since the view holds every row it needs; the pick is kept
  // for the table's next open, from ⋮ › Layout and from Layout alike.
  function pickLayout(id: string): void {
    if (!shown || !isTableLayout(id) || id === view.getLayout() || proposals.reviewing()) return;
    view.setLayout(id);
    deps.saveLayout(shown.path, id).catch((error: unknown) => {
      window.alert(error instanceof Error ? error.message : "Failed to change the layout.");
    });
  }

  // Shown on open and on a reading-view toggle, from the working copy: a
  // save's `modified` bump goes into the serialized file, not the working
  // copy, so it shows on the next open.
  function showProperties(file: TableFileResponse): void {
    const editable = !deps.isReadingView() && file.locked === undefined;
    properties.show(file.path, file.metadata, {
      onChange: editable ? (metadata) => view.setMetadata(metadata) : undefined,
      readOnlyKeys: TABLE_DATE_KEYS,
      types: { fields: file.propertyTypes, context: file.context, typedIn: file.typedIn },
    });
  }

  // An edit still queued, or held by a failed save or a conflict, is newer
  // than the disk: opening on the disk's copy and taking its revision would
  // build the next save on it and overwrite that edit. What only the server
  // works out (toolkits, property types) stays from its read.
  function withQueued(file: TableFileResponse): TableFileResponse {
    const queued = deps.pendingContent(file.path);
    const table = queued === undefined ? undefined : readTableHtml(queued);
    if (queued === undefined) deps.noteRevision(file.path, file.revision);
    if (!table) return file;
    const { version, name, metadata, columns, rows, layout, rowHeight, card, smallCard, links } = table;
    return { ...file, version, name, metadata, columns, rows, layout, rowHeight, card, smallCard, links };
  }

  const pane: TablePane = {
    kind: "table",
    element: frame,
    inspector: media.inspector,
    toolbar: view.toolbar,
    toolbarAside: find.host,
    toolbarChange: proposals.controls,
    toolbarBelow: column.element,
    toolkitColumn: () => (availableToolkits(toolkits) ? deps.tableTools : undefined),
    properties: properties.section,
    async setInput(tab, ctx, prefetched) {
      if (tab.kind !== "table") throw new Error(`the table pane can't show a "${tab.kind}" tab`);
      const loaded = prefetched ?? (await deps.loadFile(tab.path));
      if (!ctx.isCurrent()) return;
      if (loaded.kind !== "table") throw new Error(`${tab.path} is not a table`);
      const file = withQueued(loaded);
      if (shown?.path !== file.path) media.close(false);
      context = scopeOfTab(tab) ?? "";
      // Asked now, so a card opened soon after finds the mode in hand.
      deps.cardModes(context);
      view.render(file);
      shown = file;
      proposals.shownChanged();
      find.show(file.path);
      showProperties(file);
      showToolkits(file);
    },
    clearInput: () => {
      media.close(false);
      find.show(undefined);
      view.clear();
      shown = undefined;
      proposals.shownChanged();
      toolkits = [];
      drawColumn();
      properties.clear();
    },
    shownTable: () => (shown ? { path: shown.path, toolkits } : undefined),
    activeRow: view.activeRow,
    onActiveRowChanged: view.onActiveRowChanged,
    hasNextRow: view.hasNextRow,
    nextRow: view.nextRow,
    atClick() {
      const at = shown && view.atClick();
      return shown && at ? { ...at, path: shown.path } : undefined;
    },
    title: () => view.getFileName(),
    titleHost: () => element,
    refresh: () => {
      view.refresh();
      if (shown) showProperties(shown);
    },
    hasTransient: () => media.isOpen() || view.isCardOpen() || find.isOpen(),
    dismissTransient: () => {
      if (media.isOpen()) media.close();
      else if (view.isCardOpen()) view.closeCard();
      else find.close();
    },
    toggleOwnReading: () => view.toggleCardReading(),
    selectedFile: media.selectedFile,
    findable: () => (shown ? "find" : undefined),
    openFind: () => find.open(),
    propose: proposals.propose,
    decideProposal: proposals.decideProposal,
    showProposalLine: proposals.showLine,
    design: {
      isActive: () => view.isDesigning(),
      toggle: () => view.setDesigning(!view.isDesigning()),
      available: () => !proposals.reviewing(),
    },
    // While a change waits the list is the one layout drawn.
    layout: {
      current: () => (proposals.reviewing() ? "list" : view.getLayout()),
      set: pickLayout,
      available: () => (proposals.reviewing() ? TABLE_LAYOUTS.filter(({ id }) => id === "list") : TABLE_LAYOUTS),
    },
    dispose() {
      unsubscribe();
      resize.disconnect();
      column.dispose();
      column.element.remove();
      shown = undefined;
      media.dispose();
      find.dispose();
      view.clear();
      view.dispose();
      frame.remove();
    },
  };
  return pane;
}
