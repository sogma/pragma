import type { DocumentLock, VideoFormatResponse } from "../../src/protocol/api.ts";
import { formatAspectRatio } from "../../src/protocol/aspectRatio.ts";
import { DOCUMENT_FORMAT_MAJOR } from "../../src/protocol/types.ts";
import type { EntryIcon } from "../core/paths.ts";
import { listenForOpens, type OpenPlace } from "./openPlace.ts";

// A missing element means the markup and its bindings disagree. Fail at the
// binding site so the error identifies the missing selector.
export function must<E extends Element>(selector: string, root: ParentNode = document): E {
  const found = root.querySelector<E>(selector);
  if (!found) throw new Error(`element not found: ${selector}`);
  return found;
}

/** A button drawn as an icon, named by `label`, which its tooltip shows
 * (web/lib/tooltip.ts). `tooltip` is kept only where it says something the
 * label doesn't, so the two can't drift into repeating each other. */
export function iconButton(className: string, label: string, tooltip?: string): HTMLButtonElement {
  const button = el("button", className ? `icon-button ${className}` : "icon-button");
  button.type = "button";
  button.setAttribute("aria-label", label);
  if (tooltip && tooltip !== label) button.dataset.tooltip = tooltip;
  return button;
}

/** An element of `tag` with its class name and its text, each when given. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function labelPill(text: string) {
  return el("span", "pill label-pill", text);
}

/** The nearest ancestor that scrolls. */
export function scrollParent(from: HTMLElement): HTMLElement | undefined {
  for (let up = from.parentElement; up; up = up.parentElement) {
    if (/auto|scroll|overlay/.test(getComputedStyle(up).overflowY)) return up;
  }
  return undefined;
}

/** The muted line a tree shows where rows are still being listed. */
export function renderTreeLoading(tag: "p" | "li"): HTMLElement {
  const line = document.createElement(tag);
  line.className = "tree-loading";
  line.textContent = "Loading…";
  return line;
}

/** Marks `element` as the icon of an entry, which web/styles/entry-icons.css
 * paints from these attributes alone; the surface only sizes and spaces it.
 * No glyph leaves it bare. */
export function setEntryIcon(element: HTMLElement, icon: EntryIcon): void {
  if (icon.glyph) element.dataset.entryIcon = icon.glyph;
  else delete element.dataset.entryIcon;
  element.toggleAttribute("data-scope", icon.scope === true);
}

/** The class a menu row takes so its entry icon is drawn at the 16px of the
 * glyphs beside it (entry-icons.css), every label on one edge. */
export const SLOT_SIZED = "slot-sized";

/** An entry's icon as an element of its own, for a surface that takes one. */
export function createEntryIcon(icon: EntryIcon): HTMLSpanElement {
  const element = document.createElement("span");
  setEntryIcon(element, icon);
  return element;
}

/** A button that makes an entry, led by the icon of what it makes, wherever
 * one stands: on an empty tab, or in an app on the rail. */
export function createButton(label: string, icon?: EntryIcon): HTMLButtonElement {
  const button = el("button", "btn create");
  button.type = "button";
  if (icon) button.append(createEntryIcon(icon));
  button.append(el("span", "ellipsis", label));
  return button;
}

/** What a shut row wears while a file inside it has changes waiting, in the
 * color of their one kind (web/styles/pending.css). */
export function pendingDot(kind: string): HTMLSpanElement {
  const dot = el("span", "node-pending");
  dot.dataset.pending = kind;
  dot.setAttribute("role", "img");
  dot.setAttribute("aria-label", "Pending changes inside");
  return dot;
}

/** A tree row's leading glyph. A real element, not the label's ::before,
 * because only an element can carry its own tooltip — and keeping the
 * tooltip on the glyph keeps it from firing on every row the pointer
 * crosses. */
export function renderTreeIcon(icon: EntryIcon, title: string | undefined): HTMLSpanElement {
  const element = document.createElement("span");
  element.className = "node-icon";
  setEntryIcon(element, icon);
  if (title) element.dataset.tooltip = title;
  return element;
}

/** `count` with its noun, `1 file` or `1,234 files`: every count the app
 * writes out, so none skips the thousands separator or the plural. */
export function countText(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;
}

// A byte count for a Size row: one decimal below 10 of a unit, none above.
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unitIndex]}`;
}

/** A media duration the way a player writes one: m:ss, growing to h:mm:ss
 * past the hour. Seconds are floored rather than rounded, so a clip never
 * reports a length it has not reached. A duration a browser cannot work out
 * yet arrives as NaN or Infinity, which reads Unknown, not a crash. */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "Unknown";
  const whole = Math.floor(seconds);
  const pad = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(whole % 60)}` : `${minutes}:${pad(whole % 60)}`;
}

/** `23.976 fps`, `25 fps`; a variable rate is its average, to a tenth. */
export function formatFrameRate({ frameRate, variableFrameRate }: VideoFormatResponse): string | undefined {
  if (frameRate === null) return undefined;
  const rounded = Number(frameRate.toFixed(variableFrameRate ? 1 : 3));
  return variableFrameRate ? `${rounded} fps (variable)` : `${rounded} fps`;
}

/** Pixel dimensions with their aspect ratio: `1080 × 1920px (9:16)`, or
 * `1080 × 1920 (9:16)` with an empty `unit`. */
export function formatDimensions(width: number, height: number, unit = "px"): string {
  const size = `${width} × ${height}${unit}`;
  return width > 0 && height > 0 ? `${size} (${formatAspectRatio(width, height)})` : size;
}

// The reading view's frontmatter row shape and CSS classes, so every pane's
// Info-tab section reads as one convention. Returns the value span so a
// caller can fill it once an async lookup resolves, keeping row order fixed
// rather than in whatever order the lookups finish.
export function appendMetaRow(container: HTMLElement, key: string, value: string): HTMLElement {
  const row = document.createElement("div");
  row.className = "meta-row";
  const keyEl = document.createElement("span");
  keyEl.className = "meta-key";
  keyEl.textContent = key;
  const valueEl = document.createElement("span");
  valueEl.className = "meta-value";
  valueEl.textContent = value;
  row.append(keyEl, valueEl);
  container.appendChild(row);
  return valueEl;
}

// Reserve the rows before any lookup finishes so response order never
// determines where a value appears.
export function prepareMetaRows(body: HTMLElement, labels: readonly string[]): Map<string, HTMLElement> {
  body.replaceChildren();
  return new Map(labels.map((label) => [label, appendMetaRow(body, label, "…")]));
}

/** A meta row for an opaque value, such as a digest, held to one
 * line and cut with an ellipsis, like a tree name. The full value is a
 * tooltip only while it is actually cut off. */
export function appendCodeRow(container: HTMLElement, key: string, value: string): HTMLElement {
  const valueEl = appendMetaRow(container, key, value);
  valueEl.classList.add("meta-code");
  valueEl.dataset.tooltipOverflow = "";
  return valueEl;
}

/** The "Path" row: the folder holding an entry on disk, "…" until it is
 * given. A span per folder (web/styles/right-sidebar.css), so a wrapped path
 * breaks between folders, never at a hyphen inside a name that fits. */
export function appendSystemFolderRow(container: HTMLElement, folder?: string): HTMLElement {
  const valueEl = appendMetaRow(container, "Path", "…");
  valueEl.classList.add("meta-path");
  if (folder !== undefined) showSystemFolder(valueEl, folder);
  return valueEl;
}

/** Fills a "Path" row once its folder is known. */
export function showSystemFolder(valueEl: HTMLElement, folder: string): void {
  valueEl.replaceChildren(
    ...folder.split(/(?<=[/\\])/).map((piece) => {
      const span = document.createElement("span");
      span.textContent = piece;
      return span;
    }),
  );
}

/** Inspector sections start hidden until their owner has something to show.
 * Info uses metadata rows. Links supplies its own row layout. */
export function createInspectorSection(title?: string, bodyClass = "meta-rows") {
  const section = el("section", "inspector-section");
  section.hidden = true;
  if (title !== undefined) section.append(el("div", "section-label inspector-section-title", title));
  const body = el("div", bodyClass);
  section.append(body);
  return { section, body };
}

/** A title bar (web/styles/editor.css): the top of a document, holding its
 * title in a field its owner fills, places, and makes read-only or not. */
export function createTitleBar(): { bar: HTMLDivElement; input: HTMLInputElement } {
  const bar = document.createElement("div");
  bar.className = "editor-title-bar";
  const inner = document.createElement("div");
  inner.className = "editor-title-inner";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "editor-title-input";
  input.setAttribute("aria-label", "Document title");
  inner.append(input);
  bar.append(inner);
  return { bar, input };
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** The spinner that marks work going, the same wherever it shows
 * (spinner.css). */
export function buildSpinner(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "spinner");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const circle = document.createElementNS(SVG_NS, "circle");
  circle.setAttribute("cx", "12");
  circle.setAttribute("cy", "12");
  circle.setAttribute("r", "9");
  circle.setAttribute("stroke-dasharray", "42 14");
  svg.appendChild(circle);
  return svg;
}

/** How many runs of a Flow are going, beside its Run on the toolbar and in
 * App mode, which stays clickable meanwhile; a click shows them. Hidden while
 * none is. */
export function buildRunCount(show: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "toolbar-action flow-run-count";
  button.dataset.tooltip = "Show the runs in the Tools tab";
  button.append(buildSpinner(), document.createElement("span"));
  button.addEventListener("click", show);
  setRunCount(button, 0);
  return button;
}

export function setRunCount(button: HTMLButtonElement, count: number): void {
  button.hidden = count === 0;
  (button.lastElementChild as HTMLElement).textContent = `${count} running`;
}

/** How a proposal's decision looks: a toolbar action's blue fill, plain,
 * or the green Accept and red Reject every proposal is decided with. */
export type ProposalActionLook = "primary" | "plain" | "accept" | "reject";

const PROPOSAL_ACTION_CLASSES: Record<ProposalActionLook, string> = {
  primary: "primary-fill",
  plain: "proposal-action-plain",
  accept: "proposal-action-accept",
  reject: "proposal-action-reject",
};

/** A decision on a proposal, its glyph then its word: Accept and Reject in
 * a pane's toolbar or under a change card, a change tab's Undo. `icon`
 * names its glyph, as chat-changes.css draws them. The word is the
 * button's last child. */
export function buildProposalAction(label: string, icon: string, look: ProposalActionLook): HTMLButtonElement {
  const button = el("button", `toolbar-action ${PROPOSAL_ACTION_CLASSES[look]}`);
  button.type = "button";
  const glyph = el("span", "proposal-action-icon");
  glyph.dataset.icon = icon;
  glyph.setAttribute("aria-hidden", "true");
  button.append(glyph, el("span", "", label));
  return button;
}

/** A Settings list row that opens its item's subpage: the whole row is the
 * button, ending in a chevron. `item` is the item's id, which outlives the
 * row, so Settings can find it again after the list is rebuilt. */
export function buildOpenRow(item: string, content: Node[], onOpen: () => void): HTMLButtonElement {
  const row = document.createElement("button");
  row.type = "button";
  row.className = "list-item settings-open-row";
  row.dataset.settingsItem = item;
  const chevron = document.createElement("span");
  chevron.className = "settings-open-row-chevron";
  chevron.setAttribute("aria-hidden", "true");
  row.append(...content, chevron);
  row.addEventListener("click", onOpen);
  return row;
}

/** Swaps a Settings list's rows for `rows`. Removing the focused row drops
 * focus to the page, so it moves to the new row for the same item, or to the
 * row now in its place when that item is gone. */
export function replaceRows(list: HTMLElement, rows: HTMLElement[]): void {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement) || focused.parentElement !== list) {
    list.replaceChildren(...rows);
    return;
  }
  const index = Array.from(list.children).indexOf(focused);
  const item = focused.dataset.settingsItem;
  list.replaceChildren(...rows);
  const same = rows.find((row) => item !== undefined && row.dataset.settingsItem === item);
  (same ?? rows[Math.min(index, rows.length - 1)])?.focus({ preventScroll: true });
}

// A token row's trash can, under the word a token takes: a revoked token
// stops working, which "Remove" would undersell. The accessible name adds
// the token's own, since a screen reader lists every row's button together.
export function buildRevokeButton(name: string, onClick: () => void): HTMLButtonElement {
  return buildGlyphButton("Revoke", name, onClick);
}

// The same trash can for a row with nothing else on it to open, such as a
// word added to the dictionary.
export function buildRemoveButton(name: string, onClick: () => void): HTMLButtonElement {
  return buildGlyphButton("Remove", name, onClick);
}

function buildGlyphButton(word: string, name: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn icon remove danger";
  button.dataset.tooltip = word;
  button.setAttribute("aria-label", `${word} ${name}`);
  const glyph = document.createElement("span");
  glyph.className = "btn-icon-glyph";
  glyph.setAttribute("aria-hidden", "true");
  button.appendChild(glyph);
  button.addEventListener("click", onClick);
  return button;
}

// An icon-only copy button that shows `.copied` (a checkmark) briefly on
// success. `text` is read at click time, so the button can exist before
// there's anything to copy. A refused clipboard is swallowed: a user only
// hits it in a permission-denied browser, not worth its own error state.
export function buildCopyButton(className: string, text: () => string): HTMLButtonElement {
  const button = iconButton(className, "Copy to clipboard");
  const icon = el("span", "copy-button-icon");
  button.appendChild(icon);
  let resetTimer = 0;
  button.addEventListener("click", () => {
    navigator.clipboard
      .writeText(text())
      .then(() => {
        button.classList.add("copied");
        button.dataset.tooltip = "Copied";
        window.clearTimeout(resetTimer);
        resetTimer = window.setTimeout(() => {
          button.classList.remove("copied");
          delete button.dataset.tooltip;
        }, 1200);
      })
      .catch(() => undefined);
  });
  return button;
}

// Wraps each code block markdownRender.ts renders (reading view, chat
// replies) in a `.code-block` positioning context with a copy button in its
// corner — done here so that module stays a pure renderer with no clipboard
// wiring. The wrapper, not the `<pre>`, carries the button so it stays put
// when a wide block scrolls horizontally.
export function addCodeBlockCopyButtons(root: ParentNode): void {
  for (const pre of [...root.querySelectorAll("pre")]) {
    const wrapper = document.createElement("div");
    wrapper.className = "code-block";
    pre.replaceWith(wrapper);
    wrapper.appendChild(pre);
    wrapper.appendChild(buildCopyButton("code-copy", () => (pre.querySelector("code") ?? pre).textContent ?? ""));
  }
}

// The banner a Table or Class pane shows when its file is locked
// against saving. One helper, because the two panes lock for exactly the
// same reasons and should say exactly the same thing.
export function buildLockNotice(lock: DocumentLock, version: string): HTMLElement {
  const notice = document.createElement("div");
  notice.className = "document-locked-notice inline-warning";
  notice.textContent = lockMessage(lock, version);
  return notice;
}

// The Flow pane builds its notice up front, before any file is open
// (flowElements.ts), so it fills the text in on render instead.
export function lockMessage(lock: DocumentLock, version: string): string {
  if (lock === "unreadable") {
    return "This file's markup couldn't be read, so it's shown read-only: saving it here would erase it. Fix it in a text editor, then reopen it.";
  }
  if (lock === "unsupported-content") {
    return "This file is read-only because this version of Pragma can't read all its content.";
  }
  return `This document uses ${formatVersionPhrase(version)}, so it's shown read-only: saving it here would drop anything this build can't read.`;
}

// Names both sides the way the file and the check state them: the
// document's `data-format-version` verbatim, so it matches the root element,
// and this build's side as a major (`1.x`), since majors are all the guard
// compares. Never phrased as a *pragma* version — a file carries a format
// version, and another implementation may have written it.
export function formatVersionPhrase(version: string): string {
  return `Pragma document format ${version}. This build writes ${DOCUMENT_FORMAT_MAJOR}.x`;
}

// Swallows a file dropped anywhere that isn't a drop target of pragma's own:
// the browser's default navigates to the file, replacing the whole app and
// every unsaved buffer, and an image aimed at a note is easy to miss.
// Registered on the window, so these run only after a real target has handled
// and cancelled the event: this can catch a miss and nothing else.
export function ignoreStrayFileDrops(): void {
  window.addEventListener("dragover", (event) => event.preventDefault());
  window.addEventListener("drop", (event) => event.preventDefault());
}

/** How far a press may travel and still be a click on what it pressed:
 * one that travels further drags or selects text. */
export const PRESS_TRAVEL_PX = 4;

/** A button that opens something, where the click asks, in text that
 * selects: a press opens it and starts no selection, though one started
 * beside it takes its text in. A press dragged away opens nothing: Firefox
 * sends its click to text nested in the button wherever it was let go. A
 * keyboard's click has no press to have travelled. */
export function onLinkClick(button: HTMLElement, open: (place?: OpenPlace) => void): void {
  let pressedAt: { x: number; y: number } | undefined;
  button.addEventListener("pointerdown", (event) => {
    pressedAt = { x: event.clientX, y: event.clientY };
  });
  button.addEventListener("selectstart", (event) => event.preventDefault());
  listenForOpens(
    button,
    () => button,
    (_, place, event) => {
      const travel = pressedAt ? Math.hypot(event.clientX - pressedAt.x, event.clientY - pressedAt.y) : 0;
      if (event.detail > 0 && travel >= PRESS_TRAVEL_PX) return;
      open(place);
    },
  );
}

/** Makes `element` a button the keyboard reaches and runs, as a click does. */
export function actionable(element: HTMLElement, run: () => void): void {
  element.tabIndex = 0;
  element.setAttribute("role", "button");
  element.addEventListener("click", run);
  element.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    run();
  });
}

/** The first press selects the whole value. Its mouseup can collapse the
 * selection made on focus, so select again then. Later presses place the caret. */
export function selectOnFocus(input: HTMLInputElement): void {
  let selectOnUp = false;
  input.addEventListener("pointerdown", () => {
    selectOnUp = document.activeElement !== input;
  });
  input.addEventListener("mouseup", (event) => {
    if (!selectOnUp) return;
    selectOnUp = false;
    event.preventDefault();
    input.select();
  });
  input.addEventListener("focus", () => input.select());
}

const TYPED_INPUT_TYPES = new Set(["text", "search", "url", "email", "tel", "password", "number"]);

/** Whether an element takes typed text, and so its own Undo and Delete. A
 * checkbox, a select or a button takes neither. */
export function takesTyping(element: Element): boolean {
  if (element instanceof HTMLInputElement) return TYPED_INPUT_TYPES.has(element.type);
  return (
    element instanceof HTMLTextAreaElement ||
    element.closest('[contenteditable]:not([contenteditable="false"])') !== null
  );
}

const ARROW_NAMES: Record<string, string> = { "←": "Left", "→": "Right", "↑": "Up", "↓": "Down" };
const MOUSE_BUTTONS: Record<string, string> = { Click: "click", "Middle-click": "middle", "Right-click": "right" };

/** A shortcut's label with each arrow key drawn as its icon, and each click
 * as the mouse with that button filled. The label is text first — the arrows
 * are characters a title or a search box shows as they are — and only here,
 * where markup can hold an icon, do they become one. */
export function keyLabel(text: string): HTMLElement {
  const label = document.createElement("span");
  label.className = "key-label";
  for (const piece of text.split(/(Middle-click|Right-click|Click|[←→↑↓])/)) {
    const arrow = ARROW_NAMES[piece];
    const button = MOUSE_BUTTONS[piece];
    if (!arrow && !button) {
      if (piece) label.append(piece);
      continue;
    }
    const icon = document.createElement("span");
    icon.className = arrow ? `key-arrow key-arrow-${arrow.toLowerCase()}` : `key-mouse key-mouse-${button}`;
    icon.setAttribute("role", "img");
    icon.setAttribute("aria-label", arrow ? `${arrow} arrow` : piece);
    label.append(icon);
  }
  return label;
}
