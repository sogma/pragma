// @vitest-environment jsdom
import { beforeEach, describe, expect, it, type Mock, onTestFinished, vi } from "vitest";
import { parseTableFile } from "../../../../src/protocol/tableFile.ts";
import { formatDateTime, formatDateTimeWithOffset } from "../../../../src/protocol/types.ts";
import { changeTableColumnId, type TableFileResponse } from "../../../../web/core/apiClient.ts";
import { createDialogService, dialogsOver } from "../../../../web/services/dialog.ts";
import { createTableView } from "../../../../web/view/panes/tablePane.ts";
import { openValue } from "../../support/inPlace.ts";
import { listSpace, unlistSpace } from "../../support/spaceListing.ts";
import { testContextMenu } from "../../support/testContextMenu.ts";

vi.mock("../../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../web/core/apiClient.ts")>()),
  changeTableColumnId: vi.fn(async () => []),
}));

// Layout's card lays its tiles on a grid that measures itself.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

// Each test opens its own dialog through the service; none of them closes the
// previous test's, so the body starts clean.
beforeEach(() => {
  document.body.replaceChildren();
});

function sampleFile(overrides: Partial<TableFileResponse> = {}): TableFileResponse {
  return {
    kind: "table",
    path: "inventory.table.html",
    revision: "rev-1",
    version: "1",
    name: "Inventory",
    columns: [
      { id: "name", label: "Name", type: "text" },
      { id: "done", label: "Done", type: "checkbox" },
    ],
    rows: [{ values: { name: "Widget", done: "false" } }],
    ...overrides,
  };
}

// Design on by default: most of these tests exercise the column tools,
// which is what Design exists to show. A test of values or rows turns it
// off, as the mode tests below do.
function setup(readingView = false, designing = true, overlayHost?: HTMLElement) {
  const editorTable = document.createElement("div");
  const scheduleSave = vi.fn();
  const onRendered = vi.fn();
  const reportReadout = vi.fn();
  const reloadPath = vi.fn();
  const linksWritten = vi.fn();
  const tableView = createTableView({
    editorTable,
    // As its group hands it, opening each dialog over the group.
    dialog: dialogsOver(createDialogService(), document.body),
    contextMenu: testContextMenu(),
    isReadingView: () => readingView,
    canLeaveReadingView: () => true,
    scheduleSave,
    onRendered,
    openPath: vi.fn(),
    reloadPath,
    openMedia: vi.fn(),
    reportReadout,
    linksWritten,
    overlayHost,
  });
  tableView.setDesigning(designing);
  return { tableView, editorTable, scheduleSave, onRendered, reportReadout, reloadPath, linksWritten };
}

// A list row's checkbox, at its end.
const rowBox = (editorTable: HTMLElement, index: number) =>
  editorTable.querySelectorAll<HTMLInputElement>("tbody td.row-select .row-select-box")[index];

// The toolbar's Delete, for the ticked rows.
const deleteOf = (tableView: { toolbar: HTMLElement }) =>
  tableView.toolbar.querySelector(".table-delete-selected") as HTMLButtonElement;

describe("render / clear / isActive / getFileName", () => {
  it("is inactive with no file name before any render", () => {
    const { tableView } = setup();
    expect(tableView.isActive()).toBe(false);
    expect(tableView.getFileName()).toBeUndefined();
  });

  it("becomes active and exposes the file name after render()", () => {
    const { tableView, onRendered } = setup();
    tableView.render(sampleFile());
    expect(tableView.isActive()).toBe(true);
    expect(tableView.getFileName()).toBe("Inventory");
    expect(onRendered).toHaveBeenCalledTimes(1);
  });

  it("clear() resets to inactive", () => {
    const { tableView } = setup();
    tableView.render(sampleFile());
    tableView.clear();
    expect(tableView.isActive()).toBe(false);
    expect(tableView.getFileName()).toBeUndefined();
  });

  it("draws the table grid into editorTable", () => {
    const { tableView, editorTable } = setup();
    tableView.render(sampleFile());
    expect(editorTable.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(editorTable.querySelectorAll("thead th")).toHaveLength(3); // 2 columns + add-column cell
  });

  it("shows an empty-state message when the table has no columns", () => {
    const { tableView, editorTable } = setup();
    tableView.render(sampleFile({ columns: [], rows: [] }));
    expect(editorTable.querySelector(".data-table-empty")?.textContent).toBe("This Table has no columns defined yet.");
    expect(editorTable.querySelector("table")).toBeNull();
  });
});

describe("editing a cell persists", () => {
  it("editing a text cell schedules a save with re-serialized content", () => {
    const { tableView, editorTable, scheduleSave } = setup(false, false);
    tableView.render(sampleFile());
    const textInput = openValue<HTMLTextAreaElement>(editorTable.querySelector("tbody .is-settable"));
    textInput.value = "Gadget";
    textInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(scheduleSave).toHaveBeenCalledTimes(1);
    const [path, content] = scheduleSave.mock.calls[0];
    expect(path).toBe("inventory.table.html");
    expect(content).toContain("Gadget");
  });

  it("toggling a checkbox cell persists the new boolean-as-string value", () => {
    const { tableView, editorTable, scheduleSave } = setup(false, false);
    tableView.render(sampleFile());
    const checkbox = editorTable.querySelector(".data-table-cell-checkbox") as HTMLInputElement;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event("change", { bubbles: true }));
    expect(scheduleSave).toHaveBeenCalledTimes(1);
    const [, content] = scheduleSave.mock.calls[0] as [string, string];
    expect(parseTableFile(content)?.rows).toMatchObject([{ values: { name: "Widget", done: "true" } }]);
  });
});

describe("adding an entry in its card", () => {
  function list() {
    const host = document.createElement("div");
    host.tabIndex = -1;
    const view = setup(false, false, host);
    document.body.append(host, view.editorTable);
    view.tableView.render(sampleFile());
    const add = view.editorTable.querySelector(".data-table-add-row") as HTMLButtonElement;
    return { ...view, add, first: view.editorTable.querySelector("tbody tr") };
  }
  function added() {
    const view = list();
    view.add.click();
    return view;
  }
  const firstField = () => document.querySelector<HTMLInputElement>(".row-card-value input");
  const rowCount = (editorTable: HTMLElement) => editorTable.querySelectorAll("tbody tr").length;

  it("opens the new row's card to enter values, the caret in its first field, and writes nothing yet", () => {
    const { tableView, editorTable, scheduleSave, add, first } = added();
    expect([add.textContent, add.getAttribute("aria-label")]).toEqual(["New", "New entry"]);
    expect(tableView.isCardOpen()).toBe(true);
    expect(document.activeElement).toBe(firstField());
    expect(rowCount(editorTable)).toBe(2);
    expect(editorTable.querySelector("tbody tr")).toBe(first);
    expect(scheduleSave).not.toHaveBeenCalled();
  });

  it("retains the list and ticks through an empty entry, returning focus to Add", () => {
    const { tableView, editorTable, scheduleSave, add, first, reportReadout } = list();
    const all = editorTable.querySelector("thead .row-select-box") as HTMLInputElement;
    all.click();
    add.click();
    expect(editorTable.classList.contains("has-selected-rows")).toBe(true);
    expect([all.checked, all.indeterminate]).toEqual([false, true]);
    expect(rowBox(editorTable, 1).checked).toBe(false);
    expect(reportReadout).toHaveBeenLastCalledWith("1 of 2 entries selected");
    tableView.closeCard();
    expect(rowCount(editorTable)).toBe(1);
    expect(scheduleSave).not.toHaveBeenCalled();
    expect(editorTable.querySelector("tbody tr")).toBe(first);
    expect([all.checked, all.indeterminate]).toEqual([true, false]);
    expect(reportReadout).toHaveBeenLastCalledWith("1 of 1 entry selected");
    expect(document.activeElement).toBe(add);
    all.click();
    expect(editorTable.classList.contains("has-selected-rows")).toBe(false);
  });

  it("writes the entry from its first value on, and keeps it as the card closes", () => {
    const { tableView, editorTable, scheduleSave, first } = added();
    const field = firstField() as HTMLInputElement;
    field.value = "Gadget";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    const [, content] = scheduleSave.mock.calls.at(-1) as [string, string];
    expect(content).toContain("<td>Gadget</td>");
    tableView.closeCard();
    expect(rowCount(editorTable)).toBe(2);
    expect(editorTable.querySelector("tbody tr")).toBe(first);
    const last = editorTable.querySelector("tbody tr:last-child") as HTMLTableRowElement;
    expect(last.querySelector(".is-settable")?.textContent).toBe("Gadget");
    expect(rowBox(editorTable, 1).checked).toBe(true);
    expect(document.activeElement).toBe(last);
    last.querySelector<HTMLButtonElement>(".row-open")?.click();
    expect(firstField()?.value).toBe("Gadget");
  });

  it("shows edits made after stepping back from the new card, dropping only the blank entry", () => {
    const { tableView, editorTable } = added();
    document.querySelector<HTMLButtonElement>(".row-card-nav.is-prev")?.click();
    const field = firstField() as HTMLInputElement;
    expect(field.value).toBe("Widget");
    field.value = "Edited";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    tableView.closeCard();
    expect(rowCount(editorTable)).toBe(1);
    expect(editorTable.querySelector("tbody .is-settable")?.textContent).toBe("Edited");
  });

  it("keeps an entry being added through a fresh read of its Table, its card on it", () => {
    const { tableView, editorTable } = added();
    const rows = [{ values: { name: "Widget", done: "false" } }, { values: { name: "Gizmo", done: "false" } }];
    tableView.render(sampleFile({ rows }));
    expect(tableView.isCardOpen()).toBe(true);
    expect(firstField()?.value).toBe("");
    tableView.closeCard();
    expect(rowCount(editorTable)).toBe(2);
    expect(editorTable.querySelector("tbody tr:last-child .is-settable")?.textContent).toBe("Gizmo");
  });
});

describe("row add/delete", () => {
  // A row Pragma creates gets an id; the row already there keeps its line.
  it("+ Add appends a row with blank values and an id of its own, and persists", () => {
    const { tableView, editorTable, scheduleSave } = setup(false, false);
    tableView.render(sampleFile());
    const addButton = editorTable.querySelector(".data-table-add-row") as HTMLButtonElement;
    const first = editorTable.querySelector("tbody tr");
    addButton.click();
    expect(editorTable.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(editorTable.querySelector("tbody tr")).toBe(first);
    expect(scheduleSave).toHaveBeenCalledTimes(1);
    const [, content] = scheduleSave.mock.calls[0] as [string, string];
    expect(content.match(/<tr[^>]*><td>/g)).toEqual([
      "<tr><td>",
      expect.stringMatching(/^<tr data-id="r_[0-9a-f]{8}"><td>$/),
    ]);
  });

  it("draws no delete button on a list row: its checkbox ends it instead", () => {
    const { tableView, editorTable } = setup(false, false);
    tableView.render(sampleFile());
    expect(editorTable.querySelector(".data-cards-remove")).toBeNull();
    const cells = editorTable.querySelector("tbody tr")?.children ?? [];
    expect(cells[cells.length - 1]?.className).toBe("row-select");
    expect(editorTable.querySelector("thead th:last-child")?.className).toBe("row-select");
  });

  it("the toolbar's Delete, for the selected row, asks first, naming it, and removes it once confirmed", async () => {
    const { tableView, editorTable, scheduleSave } = setup(false, false);
    tableView.render(sampleFile());
    expect(deleteOf(tableView).hidden).toBe(true);
    rowBox(editorTable, 0).click();
    expect(deleteOf(tableView).hidden).toBe(false);
    const button = deleteOf(tableView);
    expect(button.getAttribute("aria-label")).toBe("Delete entry");
    button.click();
    const overlay = document.querySelector(".dialog-panel") as HTMLElement;
    expect(overlay.querySelector(".dialog-title")?.textContent).toBe('Delete "Widget" entry?');
    expect(editorTable.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(scheduleSave).not.toHaveBeenCalled();

    (overlay.querySelector(".dialog-primary") as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.querySelector(".dialog-panel")).toBeNull();
    expect(editorTable.querySelectorAll("tbody tr")).toHaveLength(0);
    expect(scheduleSave).toHaveBeenCalledTimes(1);
    expect(deleteOf(tableView).hidden).toBe(true);
  });

  it("Cancel keeps the row, still selected", async () => {
    const { tableView, editorTable, scheduleSave } = setup(false, false);
    tableView.render(sampleFile());
    rowBox(editorTable, 0).click();
    (tableView.toolbar.querySelector(".table-delete-selected") as HTMLButtonElement).click();
    const [cancel] = document.querySelectorAll<HTMLButtonElement>(".dialog-panel .dialog-actions button");
    cancel.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.querySelector(".dialog-panel")).toBeNull();
    expect(editorTable.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(editorTable.querySelector("tbody tr")?.classList.contains("is-selected")).toBe(true);
    expect(scheduleSave).not.toHaveBeenCalled();
  });

  it("names a row by its title's text, cut short, and one with none as this row", () => {
    const { tableView, editorTable } = setup(false, false);
    tableView.render(
      sampleFile({
        rows: [
          { values: { name: "A take that runs on well past the length a title shows", done: "false" } },
          { values: { name: "  ", done: "true" } },
        ],
      }),
    );
    const titleFor = (index: number) => {
      rowBox(editorTable, index).click();
      (tableView.toolbar.querySelector(".table-delete-selected") as HTMLButtonElement).click();
      const title = document.querySelector(".dialog-panel .dialog-title")?.textContent;
      document.querySelectorAll<HTMLButtonElement>(".dialog-panel .dialog-actions button")[0].click();
      rowBox(editorTable, index).click();
      return title;
    };
    expect(titleFor(0)).toBe('Delete "A take that runs on well past the length…" entry?');
    expect(titleFor(1)).toBe("Delete this entry?");
  });

  it("counts several selected rows in its label and its confirm, and deletes them all", async () => {
    const { tableView, editorTable, scheduleSave, reportReadout } = setup(false, false);
    tableView.render(
      sampleFile({
        rows: [
          { values: { name: "One", done: "false" } },
          { values: { name: "Two", done: "false" } },
          { values: { name: "Three", done: "false" } },
        ],
      }),
    );
    rowBox(editorTable, 0).click();
    rowBox(editorTable, 2).click();
    expect(reportReadout).toHaveBeenLastCalledWith("2 of 3 entries selected");
    const button = tableView.toolbar.querySelector(".table-delete-selected") as HTMLButtonElement;
    expect(button.getAttribute("aria-label")).toBe("Delete 2 entries");
    button.click();
    const overlay = document.querySelector(".dialog-panel") as HTMLElement;
    expect(overlay.querySelector(".dialog-title")?.textContent).toBe("Delete 2 entries?");
    (overlay.querySelector(".dialog-primary") as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect([...editorTable.querySelectorAll("tbody .is-settable")].map((value) => value.textContent)).toEqual(["Two"]);
    expect(scheduleSave).toHaveBeenCalledTimes(1);
    expect(reportReadout).toHaveBeenLastCalledWith("");
  });

  it("offers Delete in Edit mode alone, on the list, while rows stay selectable in reading view", () => {
    const reading = setup(true, false);
    reading.tableView.render(sampleFile());
    reading.editorTable.querySelector<HTMLElement>("tbody .data-table-value")?.click();
    expect(reading.editorTable.querySelector("tbody tr")?.classList.contains("is-selected")).toBe(true);
    expect(reading.reportReadout).toHaveBeenLastCalledWith("1 of 1 entry selected");
    expect(reading.tableView.toolbar.hidden).toBe(true);

    const designing = setup(false, true);
    designing.tableView.render(sampleFile());
    expect(designing.editorTable.querySelector(".row-select")).toBeNull();

    // Design and Cards tick nothing, so the list's ticks go with a switch to
    // either, and the status bar stops counting them.
    const editing = setup(false, false);
    editing.tableView.render(sampleFile());
    rowBox(editing.editorTable, 0).click();
    expect(deleteOf(editing.tableView).hidden).toBe(false);
    editing.tableView.setDesigning(true);
    // Design's toolbar holds Layout, and no Delete.
    expect([editing.tableView.toolbar.hidden, deleteOf(editing.tableView).hidden]).toEqual([false, true]);
    expect(editing.reportReadout).toHaveBeenLastCalledWith("");
    editing.tableView.setDesigning(false);
    expect(deleteOf(editing.tableView).hidden).toBe(true);
    rowBox(editing.editorTable, 0).click();
    editing.tableView.setLayout("cards");
    expect(deleteOf(editing.tableView).hidden).toBe(true);
    expect(editing.reportReadout).toHaveBeenLastCalledWith("");
    editing.tableView.setLayout("list");
    expect(editing.editorTable.querySelector("tbody tr")?.classList.contains("is-selected")).toBe(false);
  });

  it("keeps the selection across a redraw of the same rows", () => {
    const { tableView, editorTable } = setup(false, false);
    tableView.render(sampleFile());
    rowBox(editorTable, 0).click();
    tableView.refresh();
    expect(editorTable.querySelector("tbody tr")?.classList.contains("is-selected")).toBe(true);
    expect(rowBox(editorTable, 0).checked).toBe(true);
  });

  // A Flow writing back into the ticked rows reloads the Table under them:
  // it changes those rows or adds rows after the last, and the ticks stay
  // on the rows in their places. Any other change clears them.
  describe("a fresh read of the same Table", () => {
    const three = (values: string[]) =>
      sampleFile({ rows: values.map((name) => ({ values: { name, done: "false" } })) });
    const ticked = (editorTable: HTMLElement) =>
      [...editorTable.querySelectorAll("tbody tr")].map((row) => row.classList.contains("is-selected"));

    it("keeps the ticks when only the ticked rows changed, or rows were added after", () => {
      const { tableView, editorTable } = setup(false, false);
      tableView.render(three(["a", "b", "c"]));
      rowBox(editorTable, 0).click();
      rowBox(editorTable, 2).click();
      tableView.render(three(["a, drafted", "b", "c, drafted", "d"]));
      expect(ticked(editorTable)).toEqual([true, false, true, false]);
      expect(rowBox(editorTable, 2).checked).toBe(true);
      expect(deleteOf(tableView).hidden).toBe(false);
    });

    it("clears them when an unticked row changed or a row went", () => {
      const changed = setup(false, false);
      changed.tableView.render(three(["a", "b", "c"]));
      rowBox(changed.editorTable, 0).click();
      changed.tableView.render(three(["a", "b, edited", "c"]));
      expect(ticked(changed.editorTable)).toEqual([false, false, false]);
      expect(deleteOf(changed.tableView).hidden).toBe(true);

      const shorter = setup(false, false);
      shorter.tableView.render(three(["a", "b", "c"]));
      rowBox(shorter.editorTable, 1).click();
      shorter.tableView.render(three(["b", "c"]));
      expect(ticked(shorter.editorTable)).toEqual([false, false]);
    });

    // A row with an id is known by it, so its tick stays whatever else the
    // read changed.
    it("keeps the tick on a row with an id however the rest changed", () => {
      const { tableView, editorTable } = setup(false, false);
      const withIds = (rows: [string | undefined, string][]) =>
        sampleFile({ rows: rows.map(([id, name]) => ({ ...(id ? { id } : {}), values: { name, done: "false" } })) });
      tableView.render(
        withIds([
          ["r_00000001", "a"],
          [undefined, "b"],
          ["r_00000003", "c"],
        ]),
      );
      rowBox(editorTable, 2).click();
      tableView.render(
        withIds([
          ["r_00000003", "c, drafted"],
          [undefined, "b, edited"],
        ]),
      );
      expect(ticked(editorTable)).toEqual([true, false]);
    });

    it("starts another Table with none", () => {
      const { tableView, editorTable } = setup(false, false);
      tableView.render(sampleFile());
      rowBox(editorTable, 0).click();
      tableView.render(sampleFile({ path: "other.table.html" }));
      expect(ticked(editorTable)).toEqual([false]);
    });
  });
});

describe("column add", () => {
  it("the header's + button opens a popover with the common types first and Text as the default", () => {
    const { tableView, editorTable } = setup();
    tableView.render(sampleFile());
    const addColumnButton = editorTable.querySelector(".data-table-add-column") as HTMLButtonElement;
    addColumnButton.click();
    const popover = document.querySelector(".popover") as HTMLElement;
    expect(popover).not.toBeNull();
    const typeSelect = popover.querySelector("select") as HTMLSelectElement;
    expect([...typeSelect.options].map((option) => option.textContent)).toEqual([
      "Text",
      "Select",
      "Checkbox",
      "Date",
      "Date & Time",
      "Number",
      "Integer",
      "Score",
      "Media",
      "Color",
      "Path",
    ]);
    expect(typeSelect.value).toBe("text");
    expect((popover.querySelector(".popover-field") as HTMLElement).hidden).toBe(true); // options field only shown for "select"
    (popover.querySelector(".action-button") as HTMLButtonElement).click(); // close it, blank name is a no-op
  });

  it("submitting adds a column, makes its id from its name, backfills existing rows, and persists", () => {
    const { tableView, editorTable, scheduleSave } = setup();
    tableView.render(sampleFile());
    (editorTable.querySelector(".data-table-add-column") as HTMLButtonElement).click();
    const popover = document.querySelector(".popover") as HTMLElement;
    const nameInput = popover.querySelector("input") as HTMLInputElement;
    nameInput.value = "Unit Price";
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    (popover.querySelector(".action-button") as HTMLButtonElement).click();

    expect(document.querySelector(".popover")).toBeNull(); // closed itself
    expect(editorTable.querySelectorAll("thead th")).toHaveLength(4); // 3 columns + add-column cell
    expect(editorTable.querySelectorAll("thead .data-table-column-label")[2].textContent).toBe("Unit Price");
    expect(editorTable.querySelectorAll("tbody tr")[0].querySelectorAll("td")).toHaveLength(3);
    const [, content] = scheduleSave.mock.calls[scheduleSave.mock.calls.length - 1];
    expect(content).toContain('data-field="unit_price"');
  });

  it("a select column needs at least one option before it can be added", () => {
    const { tableView, editorTable } = setup();
    tableView.render(sampleFile());
    (editorTable.querySelector(".data-table-add-column") as HTMLButtonElement).click();
    const popover = document.querySelector(".popover") as HTMLElement;
    const nameInput = popover.querySelector("input") as HTMLInputElement;
    const typeSelect = popover.querySelector("select") as HTMLSelectElement;
    const submit = popover.querySelector(".action-button") as HTMLButtonElement;
    nameInput.value = "Status";
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    typeSelect.value = "select";
    typeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    expect(submit.disabled).toBe(true);
    const optionsInput = popover.querySelectorAll("input")[1] as HTMLInputElement;
    optionsInput.value = "Open, Closed";
    optionsInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(submit.disabled).toBe(false);
  });
});

describe("column delete", () => {
  function openColumnMenuFor(editorTable: HTMLElement, columnIndex: number): void {
    const menuButtons = editorTable.querySelectorAll(".data-table-column-menu");
    (menuButtons[columnIndex] as HTMLButtonElement).click();
  }

  it("the ⋮ menu's Delete column item opens a confirm modal, without deleting yet", () => {
    const { tableView, editorTable, scheduleSave } = setup();
    tableView.render(sampleFile());
    openColumnMenuFor(editorTable, 0);
    const menu = document.querySelector(".context-menu") as HTMLElement;
    expect(menu).not.toBeNull();
    (menu.querySelector("button.danger") as HTMLButtonElement).click();

    expect(document.querySelector(".context-menu")).toBeNull(); // menu closed itself
    const overlay = document.querySelector(".dialog-panel") as HTMLElement;
    expect(overlay).not.toBeNull();
    expect(overlay.querySelector(".dialog-title")?.textContent).toBe('Delete "Name" column?');
    expect(editorTable.querySelectorAll("thead .data-table-column-label")).toHaveLength(2); // not deleted yet
    expect(scheduleSave).not.toHaveBeenCalled();
  });

  it("Cancel dismisses the modal without deleting", () => {
    const { tableView, editorTable, scheduleSave } = setup();
    tableView.render(sampleFile());
    openColumnMenuFor(editorTable, 0);
    (document.querySelector(".context-menu button.danger") as HTMLButtonElement).click();
    const overlay = document.querySelector(".dialog-panel") as HTMLElement;
    const [cancelButton] = overlay.querySelectorAll(".dialog-actions button");
    (cancelButton as HTMLButtonElement).click();

    expect(document.querySelector(".dialog-panel")).toBeNull();
    expect(editorTable.querySelectorAll("thead .data-table-column-label")).toHaveLength(2);
    expect(scheduleSave).not.toHaveBeenCalled();
  });

  it("confirming removes the column, its value from every row, and persists", async () => {
    const { tableView, editorTable, scheduleSave } = setup();
    tableView.render(sampleFile());
    openColumnMenuFor(editorTable, 0); // "Name"
    (document.querySelector(".context-menu button.danger") as HTMLButtonElement).click();
    const overlay = document.querySelector(".dialog-panel") as HTMLElement;
    (overlay.querySelector(".dialog-primary") as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.querySelector(".dialog-panel")).toBeNull();
    expect(editorTable.querySelectorAll("thead .data-table-column-label")).toHaveLength(1);
    expect(editorTable.querySelectorAll("thead .data-table-column-label")[0].textContent).toBe("Done");
    expect(editorTable.querySelectorAll("tbody tr")[0].querySelectorAll("td")).toHaveLength(1);
    const [, content] = scheduleSave.mock.calls[scheduleSave.mock.calls.length - 1];
    expect(content).not.toContain('data-field="name"');
  });

  it("deleting every column falls back to the empty-table state", async () => {
    const { tableView, editorTable } = setup();
    tableView.render(sampleFile({ columns: [{ id: "name", label: "Name", type: "text" }] }));
    openColumnMenuFor(editorTable, 0);
    (document.querySelector(".context-menu button.danger") as HTMLButtonElement).click();
    (document.querySelector(".dialog-primary") as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(editorTable.querySelector(".data-table-empty")).not.toBeNull();
    expect(editorTable.querySelector("table")).toBeNull();
  });
});

describe("a column's id", () => {
  const changeId = changeTableColumnId as Mock<typeof changeTableColumnId>;
  beforeEach(() => {
    changeId.mockReset();
    changeId.mockResolvedValue([]);
  });

  async function promptFor(editorTable: HTMLElement, typed: string): Promise<HTMLElement> {
    (editorTable.querySelectorAll(".data-table-column-menu")[0] as HTMLButtonElement).click();
    const item = [...document.querySelectorAll<HTMLButtonElement>(".context-menu button")].find(
      (button) => button.textContent === "Change id…",
    );
    item?.click();
    const panel = document.querySelector(".dialog-panel") as HTMLElement;
    const input = panel.querySelector("input") as HTMLInputElement;
    input.value = typed;
    (panel.querySelector(".dialog-primary") as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return panel;
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  // A rename changes only the label; the id is changed on its own, everywhere
  // the Table keys by it, as the rule for a typed id spells it.
  it("is changed from its menu in the column, every row and the card, with no Flow to ask about", async () => {
    const { tableView, editorTable, scheduleSave } = setup();
    tableView.render(sampleFile({ card: [{ field: "done" }, { field: "name" }] }));
    const panel = await promptFor(editorTable, "Full Name");
    await settle();

    expect(panel.isConnected).toBe(false);
    expect(changeId).toHaveBeenCalledExactlyOnceWith({
      path: "inventory.table.html",
      from: "name",
      to: "full_name",
      apply: false,
    });
    const [, content] = scheduleSave.mock.calls[scheduleSave.mock.calls.length - 1];
    const saved = parseTableFile(content);
    expect(saved?.columns.map((column) => [column.id, column.label])).toEqual([
      ["full_name", "Name"],
      ["done", "Done"],
    ]);
    expect(saved?.rows[0].values).toEqual({ full_name: "Widget", done: "false" });
    expect(saved?.card).toEqual([{ field: "done" }, { field: "full_name" }]);
  });

  it("refuses an id another column has, or one with nothing to keep", async () => {
    const { tableView, editorTable, scheduleSave } = setup();
    tableView.render(sampleFile());
    const panel = await promptFor(editorTable, "Done");
    expect(panel.querySelector(".dialog-error")?.textContent).toBe('"done" is another column\'s id.');
    const input = panel.querySelector("input") as HTMLInputElement;
    input.value = "!!!";
    (panel.querySelector(".dialog-primary") as HTMLButtonElement).click();
    await settle();
    expect(panel.querySelector(".dialog-error")?.textContent).toBe("An id needs a letter or a digit.");
    expect(changeId).not.toHaveBeenCalled();
    expect(scheduleSave).not.toHaveBeenCalled();
  });

  // An open Flow reads the Table again when it is read again, so it is read
  // again only once the Table's own save has the new id.
  it("lists the Flows naming it in a confirm, changes them first, and reads them again once the Table is saved", async () => {
    const { tableView, editorTable, scheduleSave, reloadPath } = setup();
    changeId.mockResolvedValue(["tools/log.flow.html"]);
    tableView.render(sampleFile());
    await promptFor(editorTable, "title");
    await settle();

    const confirm = document.querySelector(".dialog-panel") as HTMLElement;
    expect(confirm.querySelector(".dialog-title")?.textContent).toBe('Change the id "name" to "title"?');
    expect(confirm.querySelector(".path-label")?.getAttribute("data-path")).toBe("tools/log.flow.html");
    expect(scheduleSave).not.toHaveBeenCalled();

    (confirm.querySelector(".dialog-primary") as HTMLButtonElement).click();
    await settle();
    await settle();
    expect(changeId).toHaveBeenLastCalledWith({ path: "inventory.table.html", from: "name", to: "title", apply: true });
    const [, content, onWritten] = scheduleSave.mock.calls[scheduleSave.mock.calls.length - 1];
    expect(content).toContain('data-field="title"');
    expect(reloadPath).not.toHaveBeenCalled();
    onWritten?.();
    expect(reloadPath).toHaveBeenCalledExactlyOnceWith("tools/log.flow.html");
  });

  it("stays as it was when the confirm is cancelled", async () => {
    const { tableView, editorTable, scheduleSave } = setup();
    changeId.mockResolvedValue(["tools/log.flow.html"]);
    tableView.render(sampleFile());
    await promptFor(editorTable, "title");
    await settle();
    const [cancel] = document.querySelectorAll<HTMLButtonElement>(".dialog-panel .dialog-actions button");
    cancel.click();
    await settle();
    expect(changeId).toHaveBeenCalledTimes(1);
    expect(scheduleSave).not.toHaveBeenCalled();
    expect(editorTable.querySelector("thead .data-table-column-label")?.textContent).toBe("Name");
  });
});

describe("column media folder", () => {
  const mediaFile = () =>
    sampleFile({
      columns: [
        { id: "name", label: "Name", type: "text" },
        { id: "still", label: "Still", type: "media" },
      ],
      rows: [{ values: { name: "Widget", still: "" } }],
    });

  function menuLabels(): string[] {
    return Array.from(document.querySelectorAll(".context-menu button")).map((button) => button.textContent ?? "");
  }

  it("is offered on a media column's ⋮ menu only", () => {
    const { tableView, editorTable } = setup();
    tableView.render(mediaFile());
    const buttons = editorTable.querySelectorAll<HTMLButtonElement>(".data-table-column-menu");
    buttons[0].click();
    expect(menuLabels()).not.toContain("Media folder…");
    buttons[0].click(); // closes
    buttons[1].click();
    expect(menuLabels()).toContain("Media folder…");
  });

  it("writes the entered folder onto the column, and clears it when emptied", async () => {
    const { tableView, editorTable, scheduleSave } = setup();
    tableView.render(mediaFile());
    const setFolder = async (value: string) => {
      editorTable.querySelectorAll<HTMLButtonElement>(".data-table-column-menu")[1].click();
      const item = Array.from(document.querySelectorAll<HTMLButtonElement>(".context-menu button")).find(
        (button) => button.textContent === "Media folder…",
      );
      item?.click();
      const input = document.querySelector(".dialog-panel input") as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      (document.querySelector(".dialog-primary") as HTMLButtonElement).click();
      await vi.waitFor(() => expect(document.querySelector(".dialog-panel")).toBeNull());
    };

    await setFolder("stills/");
    await vi.waitFor(() => expect(scheduleSave).toHaveBeenCalledTimes(1));
    expect(scheduleSave.mock.lastCall?.[1]).toContain(
      'data-field="still" data-type="media" data-media-folder="stills"',
    );
    await setFolder("");
    await vi.waitFor(() => expect(scheduleSave).toHaveBeenCalledTimes(2));
    expect(scheduleSave.mock.lastCall?.[1]).not.toContain("data-media-folder");
  });

  function openFolderPrompt(editorTable: HTMLElement): HTMLElement {
    editorTable.querySelectorAll<HTMLButtonElement>(".data-table-column-menu")[1].click();
    Array.from(document.querySelectorAll<HTMLButtonElement>(".context-menu button"))
      .find((button) => button.textContent === "Media folder…")
      ?.click();
    return document.querySelector(".dialog-panel") as HTMLElement;
  }

  // jsdom has no DragEvent; the drop carries what a tree row writes.
  function dropRow(panel: HTMLElement, path: string, type: "file" | "directory"): void {
    const data: Record<string, string> = { "text/plain": path, "application/x-pragma-entry-type": type };
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: { types: Object.keys(data), getData: (k: string) => data[k] ?? "" },
    });
    panel.dispatchEvent(event);
  }

  it("is scoped to the editor, and takes a folder dragged in from a tree", () => {
    const { tableView, editorTable } = setup();
    tableView.render(mediaFile());
    const panel = openFolderPrompt(editorTable);
    expect(panel.parentElement?.classList.contains("dialog-scoped")).toBe(true);
    const input = panel.querySelector(".dialog-input") as HTMLInputElement;

    dropRow(panel, "stills/shots", "directory");
    expect(input.value).toBe("stills/shots/");
    dropRow(panel, "lib:refs/incoming", "directory");
    expect(input.value).toBe("lib:refs/incoming/");
  });

  it("refuses a dragged file, leaving the field as it was", () => {
    const { tableView, editorTable } = setup();
    tableView.render(mediaFile());
    const panel = openFolderPrompt(editorTable);
    const input = panel.querySelector(".dialog-input") as HTMLInputElement;
    dropRow(panel, "stills/a.png", "file");
    expect(input.value).toBe("");
    const error = panel.querySelector(".dialog-error") as HTMLElement;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain("folder");
  });

  it("closes with the table it was about", () => {
    const { tableView, editorTable } = setup();
    tableView.render(mediaFile());
    openFolderPrompt(editorTable);
    tableView.clear();
    expect(document.querySelector(".dialog-panel")).toBeNull();
  });
});

describe("reading view", () => {
  it("hides the delete column, add-row button and type icons, and draws the values as content", () => {
    const { tableView, editorTable } = setup(true);
    tableView.render(sampleFile());
    expect(editorTable.querySelectorAll("thead th")).toHaveLength(2); // no delete-button column
    expect(editorTable.querySelector("thead .type-icon")).toBeNull();
    expect([...editorTable.querySelectorAll("thead th")].map((th) => th.textContent)).toEqual(["Name", "Done"]);
    expect(editorTable.querySelector(".data-table-add-row")).toBeNull();
    expect(editorTable.querySelector(".data-cards-remove")).toBeNull();
    expect(editorTable.querySelector(".data-table-column-menu")).toBeNull();
    expect(editorTable.querySelectorAll("tbody input, tbody select, tbody button")).toHaveLength(0);
    const values = [...editorTable.querySelectorAll("tbody .data-table-value")];
    expect(values.map((value) => value.textContent)).toEqual(["Widget", ""]);
    expect(values[1].getAttribute("aria-label")).toBe("Not checked");
  });

  // Its column names select with its values only then: in Edit and Design a
  // header carries the column's tools.
  it("marks the grid read-only, as a locked file's is, and neither one in Edit or Design", () => {
    const readOnly = (editorTable: HTMLElement) =>
      editorTable.querySelector(".data-table-form")?.classList.contains("is-read-only");
    const reading = setup(true);
    reading.tableView.render(sampleFile());
    expect(readOnly(reading.editorTable)).toBe(true);
    const locked = setup(false, false);
    locked.tableView.render(sampleFile({ version: "99.0", locked: "newer-format" }));
    expect(readOnly(locked.editorTable)).toBe(true);
    const editing = setup(false, false);
    editing.tableView.render(sampleFile());
    expect(readOnly(editing.editorTable)).toBe(false);
    editing.tableView.setDesigning(true);
    expect(readOnly(editing.editorTable)).toBe(false);
  });
});

// docs/protocol.md's "Reading and write protection" rule: a file the server sends
// locked is drawn read-only and never saved over, whatever the reason.
describe("a locked file", () => {
  it("shows an unreadable file as its notice alone, not as an empty table to fill in", () => {
    const { tableView, editorTable } = setup();
    tableView.render(sampleFile({ columns: [], rows: [], locked: "unreadable" }));
    expect(editorTable.querySelector(".document-locked-notice")?.textContent).toMatch(/couldn't be read/);
    expect(editorTable.querySelector(".data-table-empty")).toBeNull();
    expect(editorTable.querySelector(".data-table-add-row")).toBeNull();
  });

  it("draws a newer-format file as content under its notice, with nothing to edit, in Edit too", () => {
    const { tableView, editorTable, scheduleSave } = setup(false, false);
    tableView.render(sampleFile({ version: "99.0", locked: "newer-format" }));
    expect(editorTable.querySelector(".document-locked-notice")?.textContent).toContain("99.0");
    // A row's checkbox selects it; it edits nothing.
    expect(
      editorTable.querySelectorAll("tbody input:not(.row-select-box), tbody select, tbody button:not(.row-open)"),
    ).toHaveLength(0);
    expect(editorTable.querySelector("tbody .data-table-value")?.textContent).toBe("Widget");
    expect(editorTable.querySelector(".data-table-add-row")).toBeNull();
    expect(scheduleSave).not.toHaveBeenCalled();
  });
});

describe("refresh", () => {
  it("re-draws from the current working copy and calls onRendered again", () => {
    const { tableView, editorTable, onRendered } = setup();
    tableView.render(sampleFile());
    editorTable.innerHTML = "wiped";
    tableView.refresh();
    expect(editorTable.querySelector(".data-table")).not.toBeNull();
    expect(onRendered).toHaveBeenCalledTimes(2);
  });

  it("is a no-op when nothing is active", () => {
    const { tableView, editorTable, onRendered } = setup();
    tableView.refresh();
    expect(editorTable.innerHTML).toBe("");
    expect(onRendered).toHaveBeenCalledTimes(1);
  });
});

// Edit changes values and rows; Design changes the table's shape. Neither
// reaches the other's, so a mis-click while entering data stays away from a
// column delete, and one while reshaping away from a value.
describe("design mode", () => {
  it("keeps the column tools to Design, and the values and rows to Edit", () => {
    const { tableView, editorTable } = setup(false, false);
    tableView.render(sampleFile());
    expect(editorTable.querySelector(".data-table-column-menu")).toBeNull();
    expect(editorTable.querySelector(".data-table-add-column")).toBeNull();
    expect(editorTable.querySelector(".data-table-add-row")).not.toBeNull();
    expect(editorTable.querySelector("tbody .row-select-box")).not.toBeNull();
    expect(editorTable.querySelector("tbody .data-table-value.is-settable")?.textContent).toBe("Widget");
    expect(editorTable.querySelectorAll("thead .type-icon")).toHaveLength(2);

    tableView.setDesigning(true);
    expect(tableView.isDesigning()).toBe(true);
    expect(editorTable.querySelectorAll("thead .type-icon")).toHaveLength(2);
    expect(editorTable.querySelectorAll(".data-table-column-menu")).toHaveLength(2);
    expect(editorTable.querySelector(".data-table-add-column")).not.toBeNull();
    expect(editorTable.querySelector(".data-table-add-row")).toBeNull();
    expect(editorTable.querySelector(".data-cards-remove")).toBeNull();
    expect(editorTable.querySelectorAll("tbody input, tbody select, tbody button")).toHaveLength(0);
    expect(editorTable.querySelector("tbody .is-settable")).toBeNull();
    expect(editorTable.querySelector("tbody .data-table-value")?.textContent).toBe("Widget");
  });

  it("shows nothing to design while reading, whatever the mode says", () => {
    const { tableView, editorTable } = setup(true, true);
    tableView.render(sampleFile());
    expect(editorTable.querySelector(".data-table-column-menu")).toBeNull();
    expect(editorTable.querySelector(".data-table-add-column")).toBeNull();
  });

  // A mode entered for one table must not be inherited by the next one
  // opened; re-drawing the same table keeps it.
  it("drops Design when a different table is drawn, and keeps it for the same one", () => {
    const { tableView } = setup(false, true);
    tableView.render(sampleFile());
    tableView.render(sampleFile());
    expect(tableView.isDesigning()).toBe(true);
    tableView.render(sampleFile({ path: "other.table.html" }));
    expect(tableView.isDesigning()).toBe(false);
  });

  it("drops Design once the view lets its table go, even when the same table comes back", () => {
    const { tableView } = setup(false, true);
    tableView.render(sampleFile());
    tableView.clear();
    tableView.render(sampleFile());
    expect(tableView.isDesigning()).toBe(false);
  });

  // With no columns there is nothing to protect and nothing else to do.
  it("offers Add column on an empty table in Edit as well as Design", () => {
    const { tableView, editorTable } = setup(false, false);
    tableView.render(sampleFile({ columns: [], rows: [] }));
    expect(editorTable.querySelector(".data-table-add-row")?.textContent).toBe("+ Add column");
    tableView.setDesigning(true);
    expect(editorTable.querySelector(".data-table-add-row")?.textContent).toBe("+ Add column");
  });
});

// Two layouts over one set of rows. A card is composed by convention, from
// the grid's own controls, so nothing here tests a second widget — only
// that the right cells land in the right places and blanks behave.
describe("row height", () => {
  const grid = (editorTable: HTMLElement) => editorTable.querySelector("table.data-table") as HTMLTableElement;

  it("cuts each row to one line unless the file names more, and saves the file's own", () => {
    const { tableView, editorTable, scheduleSave } = setup(false, false);
    tableView.render(sampleFile());
    expect(grid(editorTable).classList.contains("is-cut")).toBe(true);
    expect(grid(editorTable).style.getPropertyValue("--row-lines")).toBe("1");

    tableView.render(sampleFile({ path: "three.table.html", rowHeight: "3" }));
    expect(grid(editorTable).style.getPropertyValue("--row-lines")).toBe("3");
    (editorTable.querySelector(".data-table-add-row") as HTMLButtonElement).click();
    const [, content] = scheduleSave.mock.calls.at(-1) as [string, string];
    expect(content).toContain('<table data-role="data" data-row-height="3">');

    tableView.render(sampleFile({ path: "all.table.html", rowHeight: "all" }));
    expect(grid(editorTable).classList.contains("is-cut")).toBe(false);
  });
});

describe("layouts", () => {
  const mediaFile = () =>
    sampleFile({
      columns: [
        { id: "take", label: "Take", type: "text" },
        { id: "status", label: "Status", type: "select", options: ["queued", "complete"] },
        { id: "file", label: "File", type: "media" },
        { id: "note", label: "Note", type: "text" },
      ],
      rows: [
        { values: { take: "BR2-001", status: "complete", file: "one.webm", note: "" } },
        { values: { take: "BR2-002", status: "queued", file: "", note: "retake" } },
      ],
    });

  it("opens in the list unless the file says cards, and keeps the session's choice for the same file", () => {
    const { tableView, editorTable } = setup(false, false);
    tableView.render(mediaFile());
    expect(tableView.getLayout()).toBe("list");
    expect(editorTable.querySelector("table.data-table")).not.toBeNull();

    tableView.setLayout("cards");
    expect(editorTable.querySelector("table.data-table")).toBeNull();
    expect(editorTable.querySelectorAll(".data-cards-card")).toHaveLength(2);
    tableView.render(mediaFile());
    expect(tableView.getLayout()).toBe("cards");

    tableView.render(sampleFile({ path: "other.table.html", layout: "cards" }));
    expect(tableView.getLayout()).toBe("cards");
    tableView.render(sampleFile({ path: "third.table.html" }));
    expect(tableView.getLayout()).toBe("list");
  });

  it("opens in the layout picked on this install over the file's own, and saves the file's own", () => {
    const { tableView, editorTable, scheduleSave } = setup(false, false);
    tableView.render({ ...mediaFile(), localLayout: "cards" });
    expect(editorTable.querySelectorAll(".data-cards-card")).toHaveLength(2);
    (editorTable.querySelector(".data-table-add-row") as HTMLButtonElement).click();
    const [, content] = scheduleSave.mock.calls.at(-1) as [string, string];
    expect(content).not.toContain("data-layout");

    tableView.render(sampleFile({ path: "board.table.html", layout: "cards", localLayout: "list" }));
    expect(tableView.getLayout()).toBe("list");
    expect(editorTable.querySelector("table.data-table")).not.toBeNull();
  });

  it("composes a card from the first media, first, and first select columns, the rest as lines", () => {
    const { tableView, editorTable } = setup(false, false);
    tableView.render({ ...mediaFile(), layout: "cards" });
    const card = editorTable.querySelector(".data-cards-card") as HTMLElement;
    expect(card.querySelector(".data-cards-picture .media-field video")).not.toBeNull();
    expect(card.querySelector(".data-cards-title .is-settable")?.textContent).toBe("BR2-001");
    expect(card.querySelector(".data-cards-badge .is-settable")?.textContent).toBe("complete");
    expect(openValue<HTMLSelectElement>(card.querySelector(".data-cards-badge .is-settable")).value).toBe("complete");
    expect([...card.querySelectorAll(".data-cards-field-label")].map((l) => l.textContent)).toEqual(["Note"]);
    // Editing: the row's delete ends the card, drawn on its corner, and Add
    // is below.
    expect(card.lastElementChild?.getAttribute("aria-label")).toBe("Delete entry");
    expect(card.querySelector(".data-cards-head .data-cards-remove")).toBeNull();
    expect(editorTable.querySelector(".data-table-add-row")).not.toBeNull();
  });

  it("draws an arranged card's tiles on its grid, parts by the rule, blanks kept, its delete last", () => {
    const { tableView, editorTable } = setup(false, false);
    tableView.render({
      ...mediaFile(),
      layout: "cards",
      smallCard: [{ field: "file", rows: 3 }, { title: true }, { heading: "Notes" }, { field: "note", columns: 2 }],
    });
    const card = editorTable.querySelectorAll(".data-cards-card")[0] as HTMLElement;
    expect(card.classList.contains("data-cards-arranged")).toBe(true);
    const tiles = [...card.querySelectorAll<HTMLElement>(".data-cards-tile")];
    expect(tiles.map((tile) => tile.className.replace("data-cards-tile ", ""))).toEqual([
      "data-cards-picture is-tall",
      "data-cards-title",
      "data-cards-heading",
      "data-cards-field",
    ]);
    expect(tiles.map((tile) => tile.style.getPropertyValue("--tile-columns"))).toEqual(["4", "3", "4", "2"]);
    expect(tiles.map((tile) => tile.style.getPropertyValue("--tile-rows"))).toEqual(["3", "1", "1", "1"]);
    expect(tiles[1].querySelector(".is-settable")?.textContent).toBe("BR2-001");
    expect(card.lastElementChild?.classList.contains("data-cards-remove")).toBe(true);
    expect(tiles[2].textContent).toBe("Notes");
    // Status, the badge, is off this card; the blank note keeps its tile.
    expect(card.querySelector(".data-cards-badge")).toBeNull();
    expect(tiles[3].querySelector(".data-cards-field-label")?.textContent).toBe("Note");
  });

  // The picture is claimed first: a media column at the front is still the
  // picture, and the title is whatever comes next — or nothing, for a table
  // that is only media.
  it("a media column in first place is the picture, never the title", () => {
    const { tableView, editorTable } = setup(false, false);
    const mediaFirst = sampleFile({
      columns: [
        { id: "file", label: "File", type: "media" },
        { id: "take", label: "Take", type: "text" },
        { id: "status", label: "Status", type: "select", options: ["queued", "complete"] },
      ],
      rows: [{ values: { file: "one.webm", take: "BR2-001", status: "queued" } }],
    });
    tableView.render({ ...mediaFirst, layout: "cards" });
    const card = editorTable.querySelector(".data-cards-card") as HTMLElement;
    expect(card.querySelector(".data-cards-picture .media-field video")).not.toBeNull();
    expect(card.querySelector(".data-cards-title .is-settable")?.textContent).toBe("BR2-001");
    expect(card.querySelector(".data-cards-badge .is-settable")?.textContent).toBe("queued");
    expect(card.querySelectorAll(".data-cards-field")).toHaveLength(0);

    tableView.render({
      ...sampleFile({
        columns: [{ id: "file", label: "File", type: "media" }],
        rows: [{ values: { file: "one.webm" } }],
      }),
      layout: "cards",
    });
    const only = editorTable.querySelector(".data-cards-card") as HTMLElement;
    expect(only.querySelector(".data-cards-picture .media-field video")).not.toBeNull();
    expect(only.querySelector(".data-cards-title")).toBeNull();
    expect(only.querySelector(":scope > .data-cards-remove")).not.toBeNull();
  });

  it("skips a blank line while reading, and shows it while editing", () => {
    const reading = setup(true, false);
    reading.tableView.render({ ...mediaFile(), layout: "cards" });
    const cards = reading.editorTable.querySelectorAll(".data-cards-card");
    expect(cards[0].querySelector(".data-cards-field")).toBeNull(); // note is blank
    expect(cards[1].querySelectorAll(".data-cards-field")).toHaveLength(1);
    expect(cards[0].querySelector(".data-cards-remove")).toBeNull();

    const editing = setup(false, false);
    editing.tableView.render({ ...mediaFile(), layout: "cards" });
    expect(
      editing.editorTable.querySelectorAll(".data-cards-card")[0].querySelectorAll(".data-cards-field"),
    ).toHaveLength(1);
  });

  it("draws the layout picked while designing, its column tools on the list alone", () => {
    const { tableView, editorTable } = setup(false, false);
    tableView.render({ ...mediaFile(), layout: "cards" });
    tableView.setDesigning(true);
    expect(editorTable.querySelector(".data-cards")).not.toBeNull();
    expect(editorTable.querySelector(".data-table-column-menu")).toBeNull();
    tableView.setLayout("list");
    expect(editorTable.querySelector(".data-table-column-menu")).not.toBeNull();
  });

  it("offers Layout in Design mode alone, and writes the small card it arranges", () => {
    const { tableView, editorTable, scheduleSave } = setup(false, false);
    tableView.render({ ...mediaFile(), layout: "cards" });
    const layout = [...tableView.toolbar.querySelectorAll<HTMLButtonElement>("button")].find(
      (each) => each.textContent === "Layout",
    ) as HTMLButtonElement;
    expect(layout.hidden).toBe(true);
    tableView.setDesigning(true);
    expect([tableView.toolbar.hidden, layout.hidden]).toEqual([false, false]);
    layout.click();
    const panel = document.querySelector(".layout-panel") as HTMLElement;
    const removes = panel.querySelectorAll<HTMLButtonElement>(".tile-grid-remove");
    removes[removes.length - 1].click();
    expect(scheduleSave.mock.calls.at(-1)?.[1]).toContain(
      '<ol data-role="small-card">\n    <li data-field="file"></li>\n    <li data-title></li>\n    <li data-field="status"></li>\n  </ol>',
    );
    expect(editorTable.querySelector(".data-cards-arranged")).not.toBeNull();
    tableView.setDesigning(false);
    expect(document.querySelector(".layout-panel")).toBeNull();
  });

  it("adds and deletes rows from the cards, persisting the file's own layout", async () => {
    const { tableView, editorTable, scheduleSave } = setup(false, false);
    tableView.render({ ...mediaFile(), layout: "cards" });
    (editorTable.querySelector(".data-table-add-row") as HTMLButtonElement).click();
    expect(editorTable.querySelectorAll(".data-cards-card")).toHaveLength(3);
    (editorTable.querySelector(".data-cards-remove") as HTMLButtonElement).click();
    expect(document.querySelector(".dialog-panel .dialog-title")?.textContent).toBe('Delete "BR2-001" entry?');
    (document.querySelector(".dialog-primary") as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(editorTable.querySelectorAll(".data-cards-card")).toHaveLength(2);
    const [, content] = scheduleSave.mock.calls.at(-1) as [string, string];
    expect(content).toContain('data-layout="cards"');
  });
});

describe("date and time columns", () => {
  const stampedFile = (added: string, fill = true) =>
    sampleFile({
      columns: [
        { id: "name", label: "Name", type: "text" },
        { id: "added", label: "Added", type: "datetime", ...(fill ? { default: "now" as const } : {}) },
      ],
      rows: [{ values: { name: "Widget", added } }],
    });

  function addDateTimeColumn(editorTable: HTMLElement, fill: boolean): void {
    (editorTable.querySelector(".data-table-add-column") as HTMLButtonElement).click();
    const popover = document.querySelector(".popover") as HTMLElement;
    const nameInput = popover.querySelector("input") as HTMLInputElement;
    nameInput.value = "Added";
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    const typeSelect = popover.querySelector("select") as HTMLSelectElement;
    typeSelect.value = "datetime";
    typeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    const fillField = popover.querySelector(".popover-checkbox") as HTMLElement;
    expect(fillField.hidden).toBe(false);
    const fillBox = fillField.querySelector("input") as HTMLInputElement;
    expect(fillBox.checked).toBe(false); // unticked to start with
    fillBox.checked = fill;
    (popover.querySelector(".action-button") as HTMLButtonElement).click();
  }

  it("fills a new row with the time it's added, but not the rows already there", () => {
    vi.useFakeTimers({ now: new Date("2026-10-07T12:32:05.250Z"), toFake: ["Date"] });
    try {
      const { tableView, editorTable, scheduleSave } = setup();
      tableView.render(sampleFile());
      addDateTimeColumn(editorTable, true);
      let [, content] = scheduleSave.mock.calls.at(-1) as [string, string];
      expect(content).toContain('data-field="added" data-type="datetime" data-default="now"');
      expect(content).toContain("<tr><td>Widget</td><td>false</td><td></td></tr>");

      tableView.setDesigning(false);
      (editorTable.querySelector(".data-table-add-row") as HTMLButtonElement).click();
      [, content] = scheduleSave.mock.calls.at(-1) as [string, string];
      expect(content).toMatch(
        new RegExp(
          `<tr data-id="r_[0-9a-f]{8}"><td></td><td>false</td><td>${formatDateTimeWithOffset(new Date()).replace("+", "\\+")}</td></tr>`,
        ),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves new rows blank when the column isn't filled", () => {
    const { tableView, editorTable, scheduleSave } = setup();
    tableView.render(sampleFile());
    addDateTimeColumn(editorTable, false);
    tableView.setDesigning(false);
    (editorTable.querySelector(".data-table-add-row") as HTMLButtonElement).click();
    const [, content] = scheduleSave.mock.calls.at(-1) as [string, string];
    expect(content).toContain('data-type="datetime">Added</th>');
    expect(content).toMatch(/<tr data-id="r_[0-9a-f]{8}"><td><\/td><td>false<\/td><td><\/td><\/tr>/);
  });

  it("is switched from the column menu, which only a date and time column offers it on", () => {
    const { tableView, editorTable, scheduleSave } = setup();
    tableView.render(stampedFile(""));
    const menus = editorTable.querySelectorAll<HTMLButtonElement>(".data-table-column-menu");
    menus[0].click();
    expect(document.querySelector('.context-menu [role="menuitemcheckbox"]')).toBeNull();
    menus[0].click(); // closes
    menus[1].click();
    const item = document.querySelector('.context-menu [role="menuitemcheckbox"]') as HTMLButtonElement;
    expect(item.textContent).toContain("Fill new rows with the time added");
    expect(item.getAttribute("aria-checked")).toBe("true");
    item.click();
    const [, content] = scheduleSave.mock.calls.at(-1) as [string, string];
    expect(content).toContain('data-type="datetime">Added</th>');
    expect(content).toContain("<td>Widget</td><td></td>"); // the row already there is untouched
  });

  const display = (iso: string) =>
    new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
  const lastSaved = (scheduleSave: ReturnType<typeof vi.fn>) => (scheduleSave.mock.calls.at(-1) as [string, string])[1];
  const pickerButton = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>(".datetime-picker button")].find(
      (button) => button.textContent === label,
    ) as HTMLButtonElement;

  it("shows a stored instant as local text, and stores a time picked for it as clock time", () => {
    const { tableView, editorTable, scheduleSave } = setup(false, false);
    tableView.render(stampedFile("2026-10-07T12:32:05Z"));
    const cell = editorTable.querySelector('.is-settable[data-type="datetime"]') as HTMLElement;
    expect(cell.textContent).toBe(display("2026-10-07T12:32:05Z"));

    cell.click();
    const input = document.querySelector('.datetime-picker input[type="datetime-local"]') as HTMLInputElement;
    // To the minute, in local time.
    expect(new Date(input.value).getTime()).toBe(Date.parse("2026-10-07T12:32:00Z"));
    input.value = "2027-01-02T03:04";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(lastSaved(scheduleSave)).toContain("<td>2027-01-02T03:04:00</td>");
    expect(cell.textContent).toBe(display(new Date(2027, 0, 2, 3, 4).toISOString()));
    expect(document.querySelector(".datetime-picker")).not.toBeNull(); // a date, then its time

    pickerButton("Clear").click();
    expect(document.querySelector(".datetime-picker")).toBeNull();
    expect(lastSaved(scheduleSave)).toContain("<td>Widget</td><td></td>");
    expect(cell.textContent).toBe("");
  });

  it("stamps the time it is now from the picker", () => {
    vi.useFakeTimers({ now: new Date("2026-10-07T12:32:05.250Z"), toFake: ["Date"] });
    try {
      const { tableView, editorTable, scheduleSave } = setup(false, false);
      tableView.render(stampedFile("", false));
      (editorTable.querySelector('.is-settable[data-type="datetime"]') as HTMLElement).click();
      pickerButton("Now").click();
      expect(lastSaved(scheduleSave)).toContain(`<td>${formatDateTime(new Date())}</td>`);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a value that isn't a date and time as the text it is, and keeps it", () => {
    const { tableView, editorTable, scheduleSave } = setup(false, false);
    tableView.render(stampedFile("last Tuesday"));
    const cell = editorTable.querySelector('.is-settable[data-type="datetime"]') as HTMLElement;
    expect(cell.textContent).toBe("last Tuesday");
    expect(cell.dataset.tooltip).toBe("Not a date Pragma can read, kept as written");
    expect(scheduleSave).not.toHaveBeenCalled();
  });

  it("is drawn as its time, with no picker, while reading and while designing", () => {
    for (const [reading, designing] of [
      [true, false],
      [false, true],
    ]) {
      const { tableView, editorTable } = setup(reading, designing);
      tableView.render(stampedFile("2026-10-07T12:32:05Z"));
      expect(editorTable.querySelector(".data-table-cell-date")).toBeNull();
      expect(editorTable.querySelectorAll("tbody .data-table-value")[1].textContent).toBe(
        display("2026-10-07T12:32:05Z"),
      );
    }
  });
});

describe("a media column's file names", () => {
  it("show once Design's column menu says so, saved with the column", () => {
    const { tableView, editorTable, scheduleSave } = setup();
    tableView.render(
      sampleFile({ columns: [{ id: "still", label: "Still", type: "media" }], rows: [{ values: { still: "a.png" } }] }),
    );
    const name = () => editorTable.querySelector(".media-field-name") as HTMLElement;
    expect(name().hidden).toBe(true);

    (editorTable.querySelector(".data-table-column-menu") as HTMLButtonElement).click();
    const items = [...document.querySelectorAll<HTMLButtonElement>(".context-menu button")];
    expect(items.map((each) => each.textContent?.trim())).toEqual([
      "Rename…",
      "Change id…",
      "Show name",
      "Media folder…",
      "Delete column",
    ]);
    const item = items[2];
    expect(item.getAttribute("aria-checked")).toBe("false");
    item.click();
    expect(name().hidden).toBe(false);
    const [, content] = scheduleSave.mock.calls.at(-1) as [string, string];
    expect(content).toContain('<th data-field="still" data-type="media" data-show-name>Still</th>');
  });
});

// The group places its title bar in the view's element and re-places it
// only when told the view has drawn; a redraw from inside the table, which
// doesn't tell it, replaces only what the view drew.
describe("a redraw from inside the table", () => {
  it("leaves the group's title bar where it is", async () => {
    const { tableView, editorTable } = setup();
    tableView.render(
      sampleFile({
        columns: [
          { id: "still", label: "Still", type: "media" },
          { id: "name", label: "Name", type: "text" },
        ],
        rows: [{ values: { still: "a.png", name: "Widget" } }],
      }),
    );
    const title = document.createElement("div");
    editorTable.prepend(title);
    const intact = () =>
      editorTable.firstElementChild === title && editorTable.querySelectorAll(".data-table-form").length === 1;

    editorTable.querySelectorAll<HTMLButtonElement>(".data-table-column-menu")[0].click();
    [...document.querySelectorAll<HTMLButtonElement>(".context-menu button")]
      .find((button) => button.textContent?.includes("Show name"))
      ?.click();
    expect(intact()).toBe(true);

    editorTable.querySelectorAll<HTMLButtonElement>(".data-table-column-menu")[1].click();
    (document.querySelector(".context-menu button.danger") as HTMLButtonElement).click();
    (document.querySelector(".dialog-primary") as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(editorTable.querySelectorAll("thead .data-table-column-label")).toHaveLength(1);
    expect(intact()).toBe(true);

    tableView.setDesigning(false);
    tableView.setLayout("cards");
    (editorTable.querySelector(".data-table-add-row") as HTMLButtonElement).click();
    expect(editorTable.querySelectorAll(".data-cards-card")).toHaveLength(2);
    expect(intact()).toBe(true);
  });
});

describe("an arranged card", () => {
  const arranged = () => sampleFile({ card: [{ heading: "Stock" }, { field: "done" }, { field: "name", columns: 2 }] });
  const savedLast = (scheduleSave: Mock) => scheduleSave.mock.calls.at(-1)?.[1] as string;
  function addColumn(editorTable: HTMLElement, name: string): void {
    (editorTable.querySelector(".data-table-add-column") as HTMLButtonElement).click();
    const popover = document.querySelector(".popover") as HTMLElement;
    const nameInput = popover.querySelector("input") as HTMLInputElement;
    nameInput.value = name;
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    (popover.querySelector(".action-button") as HTMLButtonElement).click();
  }

  it("takes a column added at its end, and loses a deleted column's tile", async () => {
    const { tableView, editorTable, scheduleSave } = setup();
    tableView.render(arranged());
    addColumn(editorTable, "Price");
    expect(parseTableFile(savedLast(scheduleSave))?.card).toEqual([
      { heading: "Stock" },
      { field: "done" },
      { field: "name", columns: 2 },
      { field: "price" },
    ]);

    (editorTable.querySelectorAll(".data-table-column-menu")[0] as HTMLButtonElement).click();
    (document.querySelector(".context-menu button.danger") as HTMLButtonElement).click();
    (document.querySelector(".dialog-primary") as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(parseTableFile(savedLast(scheduleSave))?.card).toEqual([
      { heading: "Stock" },
      { field: "done" },
      { field: "price" },
    ]);
  });

  it("is never started by a column added to a Table that arranges none", () => {
    const { tableView, editorTable, scheduleSave } = setup();
    tableView.render(sampleFile());
    addColumn(editorTable, "Price");
    expect(savedLast(scheduleSave)).not.toContain('data-role="card"');
  });
});

describe("a Table's links and a toolkit click", () => {
  const linksButtonOf = (tableView: { toolbar: HTMLElement }) =>
    [...tableView.toolbar.querySelectorAll<HTMLButtonElement>(".table-toolbar-button")].find((button) =>
      button.textContent?.startsWith("Links"),
    ) as HTMLButtonElement;

  it("keeps the Table's links through a save of anything else", () => {
    const { tableView, editorTable, scheduleSave } = setup(false, false);
    tableView.render(sampleFile({ links: ["tools/make.flow.html"] }));
    const input = openValue<HTMLTextAreaElement>(editorTable.querySelector("tbody .is-settable"));
    input.value = "Gadget";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const content = scheduleSave.mock.calls.at(-1)?.[1] as string;
    expect(parseTableFile(content)?.links).toEqual(["tools/make.flow.html"]);
  });

  it("offers Links wherever the Table can be saved, counting the Flows it links", () => {
    const editing = setup(false, false);
    editing.tableView.render(sampleFile({ links: ["a.flow.html", "b.flow.html"] }));
    const links = linksButtonOf(editing.tableView);
    expect([editing.tableView.toolbar.hidden, links.hidden]).toEqual([false, false]);
    expect(links.querySelector(".count-badge")?.textContent).toBe("2");
    editing.tableView.setDesigning(true);
    expect(linksButtonOf(editing.tableView).hidden).toBe(false);

    const reading = setup(true, false);
    reading.tableView.render(sampleFile());
    expect([reading.tableView.toolbar.hidden, linksButtonOf(reading.tableView).hidden]).toEqual([true, true]);

    // A library's Table has no toolkits, so nothing to link.
    const library = setup(false, false);
    library.tableView.render(sampleFile({ path: "lib:refs/inventory.table.html" }));
    expect(linksButtonOf(library.tableView).hidden).toBe(true);
  });

  it("lists its Flows in Links, removes one, and reads the toolkits again once that save is written", async () => {
    await listSpace({ files: ["tools/make.flow.html", "tools/cut.flow.html"], folders: ["tools"], scopes: [] });
    onTestFinished(() => unlistSpace());
    const { tableView, scheduleSave, linksWritten } = setup(false, false);
    tableView.render(sampleFile({ links: ["tools/make.flow.html", "tools/cut.flow.html"] }));
    linksButtonOf(tableView).click();
    const popover = document.querySelector<HTMLElement>(".class-popover[aria-label='Links']");
    if (!popover) throw new Error("no Links popover");
    expect(popover.querySelector(".class-popover-heading")?.textContent).toBe("Flows · buttons in the Tools tab");
    expect([...popover.querySelectorAll(".class-link-name")].map((name) => name.textContent)).toEqual(["make", "cut"]);
    popover.querySelector<HTMLButtonElement>(".class-link .class-icon-button")?.click();

    const [path, content, written] = scheduleSave.mock.calls.at(-1) as [string, string, () => void];
    expect(path).toBe("inventory.table.html");
    expect(parseTableFile(content)?.links).toEqual(["tools/cut.flow.html"]);
    expect(linksButtonOf(tableView).querySelector(".count-badge")?.textContent).toBe("1");
    expect(linksWritten).not.toHaveBeenCalled();
    written();
    expect(linksWritten).toHaveBeenCalledTimes(1);
    // A later save with no links change reads nothing again.
    tableView.setMetadata([{ key: "status", values: ["draft"] }]);
    const later = scheduleSave.mock.lastCall?.[2] as (() => void) | undefined;
    if (!later) throw new Error("the metadata change wasn't saved");
    later();
    expect(linksWritten).toHaveBeenCalledTimes(1);
  });

  it("takes the ticked rows at a click, copied, with the whole file and whether it is private", () => {
    const { tableView, editorTable } = setup(false, false);
    tableView.render(
      sampleFile({
        metadata: [{ key: "visibility", values: ["private"] }],
        rows: [
          { values: { name: "One", done: "false" } },
          { values: { name: "Two", done: "true" } },
          { values: { name: "Three", done: "false" } },
        ],
      }),
    );
    rowBox(editorTable, 0).click();
    rowBox(editorTable, 2).click();
    const at = tableView.atClick();
    expect(at?.rows).toEqual([
      { values: { name: "One", done: "false" } },
      { values: { name: "Three", done: "false" } },
    ]);
    expect(at?.places).toEqual([0, 2]);
    expect(at?.columns.map((column) => column.id)).toEqual(["name", "done"]);
    expect(at?.private).toBe(true);
    expect(parseTableFile(at?.content ?? "")?.rows).toHaveLength(3);
    // A copy: an edit after the click leaves what the click took.
    const input = openValue<HTMLTextAreaElement>(editorTable.querySelector("tbody .is-settable"));
    input.value = "Changed";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(at?.rows[0].values.name).toBe("One");
  });

  it("takes nothing before a Table is drawn", () => {
    expect(setup().tableView.atClick()).toBeUndefined();
  });
});
