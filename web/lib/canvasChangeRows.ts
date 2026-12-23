// The Layers list in Changes: a boxed mark down the list's edge, the name in
// its color and what changed under it. A group takes the color alone, its
// chevron being where the box would go, and one shut over changes ends in a
// dot, as a folder in the file tree does.
import type { LayerMark, LayerMarkKind } from "../canvasReview.ts";
import type { PendingKind } from "../services/threadReviews.ts";
import type { SaidChange } from "./canvasChangeText.ts";
import { el } from "./dom.ts";

const WORDS: Record<LayerMarkKind, string> = {
  added: "New",
  changed: "Changed",
  removed: "Removed",
  kept: "Yours kept",
};

/** The pending look a mark wears. An edit of the user's that stayed has its
 * own. */
export const PENDING_LOOK: Partial<Record<LayerMarkKind, PendingKind>> = {
  added: "create",
  changed: "edit",
  removed: "delete",
};

function saidLines(said: readonly SaidChange[]): HTMLElement {
  const lines = el("div", "canvas-change-said");
  for (const { label, from, to } of said) {
    const value = el("span");
    if (from !== undefined) value.append(el("span", "canvas-change-from", `${from} → `));
    value.append(el("span", "canvas-change-to", to));
    lines.append(el("span", "canvas-change-from", label), value);
  }
  return lines;
}

function wear(row: HTMLElement, kind: LayerMarkKind): void {
  const look = PENDING_LOOK[kind];
  if (look) row.dataset.pending = look;
  row.classList.add("canvas-change-row", kind);
  row.setAttribute("aria-description", WORDS[kind]);
}

function box(kind: LayerMarkKind): HTMLElement {
  const glyph = el("span", "canvas-change-box");
  glyph.dataset.tooltip = WORDS[kind];
  return glyph;
}

/** Fills a layer's row with `parts`, marked where the change touched it.
 * `holding`: it is a shut group with changes in it. */
export function fillChangeRow(
  row: HTMLElement,
  parts: readonly HTMLElement[],
  mark: LayerMark | undefined,
  { group, holding }: { group: boolean; holding: boolean },
): void {
  const line = holding ? [...parts.slice(0, -1), el("span", "canvas-change-inside"), ...parts.slice(-1)] : [...parts];
  if (!mark) {
    row.append(...line);
    return;
  }
  wear(row, mark.kind);
  if (!group) line.unshift(box(mark.kind));
  if (!mark.said.length) {
    row.append(...line);
    return;
  }
  const first = el("div", "canvas-change-line");
  first.append(...line);
  row.classList.add("said");
  row.append(first, saidLines(mark.said));
}

/** The canvas's own row, over its layers', for what changed of the canvas
 * itself. */
export function canvasChangeRow(said: readonly SaidChange[], selected: boolean): HTMLElement {
  const row = el("div", "canvas-change-canvas said");
  const kind = said.every(({ kept }) => kept) ? "kept" : "changed";
  wear(row, kind);
  row.setAttribute("role", "treeitem");
  row.setAttribute("aria-level", "1");
  row.setAttribute("aria-selected", String(selected));
  const first = el("div", "canvas-change-line");
  const thumb = el("span", "canvas-layer-thumb group");
  thumb.append(el("span", "canvas-change-canvas-glyph"));
  first.append(box(kind), el("span", "canvas-layer-fold"), thumb, el("span", "canvas-layer-name", "Canvas"));
  row.append(first, saidLines(said));
  return row;
}
