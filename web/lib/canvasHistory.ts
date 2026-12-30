import type { CanvasHistoryPart } from "./canvasReader.ts";
import { el } from "./dom.ts";
import type { EditHistory, EditHistoryEntry } from "./editHistory.ts";

export function createCanvasHistory(
  history: Pick<EditHistory<unknown>, "entries" | "onChange">,
  jump: (entry: EditHistoryEntry) => void,
): CanvasHistoryPart {
  const element = el("div", "canvas-history scrollbar-room");
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", "Canvas history");
  element.dataset.tooltipWait = "";
  const rows = new Map<EditHistoryEntry, HTMLButtonElement>();
  let selected: HTMLButtonElement | undefined;
  let stop: (() => void) | undefined;

  function add(entry: EditHistoryEntry): void {
    const row = el("button", "flat-button canvas-history-step");
    row.type = "button";
    row.tabIndex = -1;
    const label = el("span", "ellipsis", entry.label);
    label.dataset.tooltipOverflow = "";
    row.append(label);
    // Leaving a text layer can append a step and shift the whole section.
    // Move focus on click so the row can't move out from under the press.
    row.addEventListener("mousedown", (event) => event.preventDefault());
    row.addEventListener("click", () => {
      row.focus({ preventScroll: true });
      jump(entry);
    });
    rows.set(entry, row);
    element.append(row);
  }

  function draw(): void {
    const { steps, current } = history.entries();
    const focused = element.contains(document.activeElement);
    const kept = new Set(steps);
    for (const [entry, row] of rows) {
      if (kept.has(entry)) continue;
      row.remove();
      rows.delete(entry);
    }
    for (const entry of steps) if (!rows.has(entry)) add(entry);
    if (selected) {
      selected.tabIndex = -1;
      selected.removeAttribute("aria-current");
    }
    selected = rows.get(steps[current]);
    if (!selected) return;
    selected.tabIndex = 0;
    selected.setAttribute("aria-current", "step");
    if (focused) selected.focus({ preventScroll: true });
    queueMicrotask(reveal);
  }

  // The sidebar can still be hidden when the list hears it is opening.
  // Scroll the list alone so a new step never scrolls Layers out of sight.
  function reveal(): void {
    if (!selected || !stop) return;
    const top = selected.offsetTop;
    const bottom = top + selected.offsetHeight;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (bottom > element.scrollTop + element.clientHeight) element.scrollTop = bottom - element.clientHeight;
  }

  element.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const row = event.target;
    if (!(row instanceof HTMLButtonElement)) return;
    const next = {
      ArrowUp: row.previousElementSibling,
      ArrowDown: row.nextElementSibling,
      Home: element.firstElementChild,
      End: element.lastElementChild,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    if (next instanceof HTMLButtonElement) next.focus();
  });

  return {
    element,
    setInSight(inSight) {
      if (inSight) {
        if (stop) return;
        stop = history.onChange(draw);
        draw();
      } else {
        stop?.();
        stop = undefined;
      }
    },
  };
}
