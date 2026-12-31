import type { TableRow } from "../../src/protocol/types.ts";
import { DisposableStore, listen } from "./disposable.ts";
import { SETTABLE_VALUE } from "./inPlaceValue.ts";

export interface TableRowFocus {
  activeRow(): { row: TableRow; place: number } | undefined;
  onActiveRowChanged(listener: () => void): () => void;
  hasNextRow(): boolean;
  nextRow(): void;
}

interface RowFocusDeps {
  rows(): readonly TableRow[] | undefined;
  pending(): TableRow | undefined;
  openCard(): number | undefined;
  showCard(place: number): void;
}

/** The last row visited stays current while focus moves to Tools. Ticking
 * rows for a batch neither sets this row nor follows it down the table. */
export function createTableRowFocus(root: HTMLElement, deps: RowFocusDeps) {
  const store = new DisposableStore();
  let current: { row: TableRow; place: number } | undefined;
  let more = false;
  let cell = -1;
  let linked = false;
  let marked: Element | undefined;
  const listeners = new Set<() => void>();

  const itemAt = (place: number) => root.querySelector(".data-table tbody, .data-cards")?.children[place];

  function paint() {
    const next = linked && current ? itemAt(current.place) : undefined;
    if (marked === next) return;
    marked?.removeAttribute("aria-current");
    marked = next;
    marked?.setAttribute("aria-current", "true");
  }

  function activate(place: number, edited?: TableRow) {
    const rows = deps.rows();
    const row = rows?.[place];
    const previous = current;
    current = row && row !== deps.pending() ? { row, place } : undefined;
    const next = current && rows?.[place + 1];
    const canAdvance = !!next && next !== deps.pending();
    const changed = previous?.row !== current?.row || previous?.place !== current?.place || more !== canAdvance;
    more = canAdvance;
    if (!current) cell = -1;
    paint();
    if (!changed && (!edited || edited !== current?.row)) return;
    for (const listener of [...listeners]) listener();
  }

  // A reload replaces the objects. Only a stable id can establish that
  // this is still the same row, even if its place has changed.
  function refresh() {
    if (!current) return;
    const { row, place } = current;
    const rows = deps.rows();
    const found = rows?.[place] === row ? place : rows?.findIndex((r) => (row.id ? r.id === row.id : r === row));
    activate(found ?? -1);
  }

  function visit(event: Event) {
    const target = event.target;
    if (!(target instanceof Element) || target.closest(".row-select")) return;
    const holder = target.closest("tbody > tr, .data-cards-card");
    if (!holder?.parentElement) return;
    const td = target.closest("td");
    if (td && !td.classList.contains("row-gutter")) cell = td.cellIndex;
    activate(
      holder instanceof HTMLTableRowElement
        ? holder.sectionRowIndex
        : [...holder.parentElement.children].indexOf(holder),
    );
  }

  function nextRow() {
    if (!current || !more) return;
    const place = current.place + 1;
    if (deps.openCard() !== undefined) {
      deps.showCard(place);
      return;
    }
    const item = itemAt(place);
    if (!(item instanceof HTMLElement)) return;
    if (item instanceof HTMLTableRowElement) {
      const field = item.cells[cell]?.querySelector<HTMLElement>(SETTABLE_VALUE);
      if (field) field.focus();
      else {
        item.tabIndex = -1;
        item.focus();
      }
    } else item.querySelector<HTMLElement>(".row-open")?.focus();
    activate(place);
    item.scrollIntoView?.({ block: "nearest" });
  }

  function onKey(event: Event) {
    if (!(event instanceof KeyboardEvent)) return;
    if (!linked || !current || event.isComposing || event.key !== "Enter") return;
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
    // The value's Enter may already have closed its editor.
    const item = itemAt(current.place);
    if (!item || !event.composedPath().includes(item)) return;
    event.preventDefault();
    event.stopPropagation();
    nextRow();
  }

  store.add(listen(root, "focusin", visit));
  store.add(listen(root, "click", visit, true));
  store.add(listen(root, "keydown", onKey));
  store.add(() => listeners.clear());

  return {
    activeRow: () => current && structuredClone(current),
    onActiveRowChanged(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    hasNextRow: () => more,
    nextRow,
    dispose: () => store.dispose(),
    activate,
    refresh,
    edited(row: TableRow) {
      activate(deps.openCard() ?? current?.place ?? -1, row);
    },
    setLinked(on: boolean) {
      linked = on;
      paint();
    },
  };
}
