import { type ClockReading, fillDates } from "../../src/protocol/datePlaceholders.ts";
import type { PortValue } from "../../src/protocol/flowExecutors.ts";
import type { MatchRow } from "../../src/protocol/matchRowsNode.ts";
import type { FlowNodeInstance } from "../../src/protocol/types.ts";
import { type Disposable, toDisposable } from "../lib/disposable.ts";
import { buildCopyButton, el, iconButton } from "../lib/dom.ts";
import { Emitter } from "../lib/emitter.ts";
import { diffWords } from "../lineDiff.ts";
import { formLabel } from "./controls.ts";

type Values = Record<string, PortValue | undefined>;

export interface MatchRowsCard {
  el: HTMLElement;
  show(outputs: Values | undefined, inputs?: Values, clock?: ClockReading): void;
  outputs(): Values | undefined;
  column(): string;
  rows(): readonly MatchRow[];
  index(): number;
  select(index: number): void;
  onChange(listener: () => void): Disposable;
}

export function matchCell(value: unknown): string {
  return value == null || typeof value === "object" ? "" : String(value);
}

function compare(box: HTMLElement, stored: string, query: string): void {
  let at = 0;
  for (const { from, to, insert } of diffWords(stored, query)) {
    box.append(stored.slice(at, from));
    if (from < to) box.append(el("del", undefined, stored.slice(from, to)));
    if (insert) box.append(el("ins", undefined, insert));
    at = to;
  }
  box.append(stored.slice(at));
}

// A selected passage owns Copy and Select All while it has focus, even on a
// locked graph. The graph would otherwise take them for the selected nodes.
function passage(name: string): HTMLElement {
  const box = el("div", "flow-match-text nowheel");
  box.dir = "auto";
  box.tabIndex = 0;
  box.setAttribute("role", "textbox");
  box.setAttribute("aria-readonly", "true");
  box.setAttribute("aria-multiline", "true");
  box.setAttribute("aria-label", name);
  box.addEventListener("keydown", (event) => {
    if (event.key.toLowerCase() !== "a" || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    event.preventDefault();
    getSelection()?.selectAllChildren(box);
  });
  return box;
}

export function createMatchRowsCard(node: FlowNodeInstance, layoutChanged: () => void): MatchRowsCard {
  const box = el("div", "flow-match-preview nodrag");
  box.hidden = true;
  const head = el("div", "flow-match-head");
  head.setAttribute("aria-live", "polite");
  const title = el("strong");
  const pager = el("div", "flow-match-pager");
  const previous = iconButton("flow-match-step", "Previous match");
  const next = iconButton("flow-match-step next", "Next match");
  const page = el("span");
  pager.append(previous, page, next);
  const score = el("strong", "flow-match-score");
  score.dataset.tooltip = "Similarity of the displayed row";
  head.append(title, pager, score);
  const difference = passage("Match compared with the input text");
  const field = el("div", "flow-match-field");
  const label = el("div", "flow-config-label");
  const value = passage("Stored value");
  const copy = buildCopyButton("flow-node-textbox-copy", () => value.textContent);
  copy.setAttribute("aria-label", "Copy stored value");
  field.append(label, copy);
  box.append(head, difference, field, value);

  const selected = new Emitter(0);
  let outputs: Values | undefined;
  let rows: readonly MatchRow[] = [];
  let column = "";
  let query = "";

  // Browsing another match changes only the preview. The top pins always
  // belong to the first row, including while a run is in progress.
  function paint(index: number): void {
    const row = rows[index];
    box.hidden = !outputs;
    title.textContent = !row ? (query ? "No matches" : "Enter text to match") : index ? "Match" : "Best match";
    pager.hidden = rows.length < 2;
    previous.disabled = index === 0;
    next.disabled = index + 1 >= rows.length;
    page.textContent = row ? `${index + 1} / ${rows.length}` : "";
    score.textContent = row ? `${row.match_score}%` : "";
    difference.replaceChildren();
    if (row?.match_score === 100) difference.textContent = matchCell(row[column]);
    else if (row) compare(difference, matchCell(row[column]), query);
    const other = row && Object.keys(row).find((key) => key !== column && key !== "match_score" && matchCell(row[key]));
    field.hidden = !other;
    label.textContent = other ? `Stored ${formLabel(other)}` : "";
    value.textContent = other ? matchCell(row[other]) : "";
    copy.classList.remove("copied");
    delete copy.dataset.tooltip;
    difference.scrollTop = 0;
    value.scrollTop = 0;
    selected.set(index);
    layoutChanged();
  }

  function select(index: number): void {
    if (rows[index]) paint(index);
  }
  previous.addEventListener("click", () => select(selected.get() - 1));
  next.addEventListener("click", () => select(selected.get() + 1));

  return {
    el: box,
    show(result, inputs, clock) {
      outputs = result;
      const list = result?.rows;
      rows = list?.type === "object" && Array.isArray(list.value) ? list.value : [];
      column = inputs?.column?.type === "text" ? inputs.column.value : matchCell(node.config.column);
      const typed = matchCell(node.config.text);
      query = (inputs?.text?.type === "text" ? inputs.text.value : clock ? fillDates(typed, clock) : typed).trim();
      paint(0);
    },
    outputs: () => outputs,
    rows: () => rows,
    column: () => column,
    index: () => selected.get(),
    select,
    onChange: (listener) => toDisposable(selected.subscribe(listener)),
  };
}
