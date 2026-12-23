// The card the chat lists changes to files on: a line saying where they stand,
// a row per file and the buttons that decide them all.
import type { ChatCardRowState } from "../../src/protocol/api.ts";
import { pathNames } from "../core/spaceTree.ts";
import { countText, el } from "../lib/dom.ts";
import { createPathLabel } from "../lib/pathLabel.ts";

export interface ChangeCard {
  readonly element: HTMLElement;
  readonly head: HTMLElement;
  readonly list: HTMLElement;
  readonly footer: HTMLElement;
}

export function createChangeCard(): ChangeCard {
  const element = el("div", "card chat-message confirm chat-changes");
  const head = el("div", "chat-changes-head");
  const list = el("ul", "chat-changes-list");
  const footer = el("div", "chat-confirm-actions");
  element.append(head, list, footer);
  return { element, head, list, footer };
}

export interface ChangeRowLook {
  path: string;
  folder?: boolean;
  /** What the row says of its change, "" for nothing, and the color it says it in. */
  said: string;
  state: ChatCardRowState;
  /** Lines added and removed. */
  counts?: readonly [number, number];
  /** What a click on the row opens. A row without one is text alone. */
  open?: { hint?: string; disabled?: boolean; run(): void };
  actions?: readonly HTMLButtonElement[];
}

export function changeRow({ path, folder, said, state, counts, open, actions }: ChangeRowLook): HTMLLIElement {
  const item = el("li", "chat-change");
  item.dataset.state = state;
  const line = el("div", "chat-change-row");
  const shown = open ? el("button", "chat-change-open") : el("div", "chat-change-open");
  if (open && shown instanceof HTMLButtonElement) {
    shown.type = "button";
    shown.disabled = !!open.disabled;
    if (open.hint && !open.disabled) shown.dataset.tooltip = open.hint;
    shown.addEventListener("click", open.run);
  }
  const label = el("span", "chat-change-path");
  label.append(createPathLabel(path, pathNames, { type: folder ? "directory" : "file" }));
  const meta = el("span", "chat-change-meta");
  if (counts) {
    meta.append(el("span", "chat-change-added", `+${counts[0]}`), el("span", "chat-change-removed", `−${counts[1]}`));
  }
  if (state === "applied" || state === "changed") {
    const icon = el("span", "chat-change-glyph chat-change-state-icon");
    icon.setAttribute("aria-hidden", "true");
    meta.append(icon);
  }
  if (said) meta.append(el("span", "", said));
  shown.append(label, meta);
  line.append(shown);
  if (actions) {
    const buttons = el("span", "chat-change-actions");
    buttons.append(...actions);
    line.append(buttons);
  }
  item.append(line);
  return item;
}

/** A row's button: `className` names its glyph. */
export function changeButton(className: string, hint: string, run: () => void): HTMLButtonElement {
  const button = el("button", `icon-button ${className}`);
  button.type = "button";
  button.setAttribute("aria-label", hint);
  const glyph = el("span", "chat-change-glyph");
  glyph.setAttribute("aria-hidden", "true");
  button.append(glyph);
  button.addEventListener("click", run);
  return button;
}

/** A line under a row: `warning` for one that needs a look. */
export function changeNote(text: string, warning = false): HTMLElement {
  const note = el("div", `chat-change-note${warning ? " is-warning" : ""}`);
  note.append(el("span", "", text));
  return note;
}

/** Where changes made in the space stand, over their rows. */
export function madeText(total: number, made: number, undone: number): string {
  const changes = (count: number) => countText(count, "change");
  if (made === 0) return total === 1 ? "Didn't make the change." : `Made none of the ${total} changes.`;
  if (undone === 0) return made === total ? `Made ${changes(total)}.` : `Made ${made} of ${changes(total)}.`;
  if (undone === made) return made === 1 ? "Undid the change." : `Undid all ${made} changes.`;
  return `Made ${changes(made)}. Undid ${undone}.`;
}
