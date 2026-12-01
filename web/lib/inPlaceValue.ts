// A listing's value drawn as content until it is used: a click, or Tab
// landing on it, opens its control in place, and leaving puts the value back
// as content. A listing of many rows then holds a control only where one is
// in use, and Edit lays its rows out as reading view does.
//
// A press that travels selects text and opens nothing, so a drag still
// selects across values. A press focuses the value before its click lands,
// so that focus opens nothing: only a focus from the keyboard does.
import type { FieldValueType } from "../../src/protocol/types.ts";
import { PRESS_TRAVEL_PX } from "./dom.ts";

export type InPlaceEditor = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** How a value opens: an editor laid over it, a control in its place, or a
 * picker beside it. Tab never opens a picker; Enter or Space does. */
export type InPlaceOpening =
  | { over(value: string): InPlaceEditor }
  | { swap(value: string, set: (value: string) => void): HTMLElement }
  | { pick(anchor: HTMLElement, value: string, set: (value: string) => void): void };

export interface InPlaceValueSpec {
  type: FieldValueType;
  value: string;
  /** Names the editor for assistive tech: its field's label. */
  label: string;
  /** Draws the value as content into an emptied element. */
  show(el: HTMLElement, value: string): void;
  opening: InPlaceOpening;
  /** "input" hands back each keystroke, "change" a typed value once, as the
   * edit ends. A pick is handed back at once either way. */
  commit: "input" | "change";
  onChange(value: string): void;
}

/** A value that opens in place, which a row's Enter goes back into. */
export const SETTABLE_VALUE = ".data-table-value.is-settable";

/** The editor an opened value lays over it. */
export const VALUE_EDITOR = ".data-table-value-editor";

export function createInPlaceValue(spec: InPlaceValueSpec): HTMLElement {
  const { opening } = spec;
  const shown = document.createElement("span");
  shown.className = "data-table-value is-settable";
  shown.dataset.type = spec.type;
  shown.tabIndex = 0;
  if ("pick" in opening) {
    shown.setAttribute("role", "button");
    shown.setAttribute("aria-haspopup", "dialog");
  }

  let current = spec.value;
  // Set while the value is open.
  let opened = false;
  let pressedAt: { x: number; y: number } | undefined;
  // A focus that opens nothing: the one an ended edit hands back.
  let quiet = false;

  const set = (value: string): void => {
    if (value === current) return;
    current = value;
    spec.onChange(value);
  };
  const paint = (): void => {
    shown.replaceChildren();
    shown.removeAttribute("data-tooltip");
    spec.show(shown, current);
  };
  paint();

  // Back to the value as content. Focus comes back to it only from inside,
  // as when Enter or Escape ends an edit; a blur has already sent it on.
  function settle(): void {
    opened = false;
    pressedAt = undefined;
    shown.tabIndex = 0;
    if (shown.contains(document.activeElement) && document.activeElement !== shown) {
      quiet = true;
      shown.focus({ preventScroll: true });
      quiet = false;
    }
    shown.classList.remove("is-editing");
    delete shown.dataset.text;
    paint();
  }

  function open(click?: MouseEvent): void {
    if (opened) return;
    if ("pick" in opening) {
      opening.pick(shown, current, (value) => {
        set(value);
        paint();
      });
      return;
    }
    opened = true;
    // Open, the value takes no Tab of its own, or Shift+Tab from its editor
    // would land back on it.
    shown.tabIndex = -1;
    shown.classList.add("is-editing");
    if ("swap" in opening) swapIn(opening.swap(current, set), click);
    else layOver(opening.over(current), click);
  }

  // A control the size of the value, in its place: a click lands on the part
  // of it under the press, a key on the part it gives Tab.
  function swapIn(control: HTMLElement, click: MouseEvent | undefined): void {
    const route = click ? routeTo(shown, click.target) : undefined;
    shown.replaceChildren(control);
    const pressed = route && follow(shown, route);
    if (pressed instanceof HTMLButtonElement) pressed.click();
    if (!control.contains(document.activeElement))
      (control.querySelector<HTMLElement>('[tabindex="0"]') ?? control).focus({ preventScroll: true });
    shown.addEventListener("focusout", function leave(event) {
      if (event.relatedTarget instanceof Node && shown.contains(event.relatedTarget)) return;
      shown.removeEventListener("focusout", leave);
      settle();
    });
  }

  // The editor lies over a copy of its text, which the stylesheet lays out
  // as the editor does, so the cell keeps its size and grows as it is typed.
  function layOver(editor: InPlaceEditor, click: MouseEvent | undefined): void {
    const atStart = current;
    const typed = !(editor instanceof HTMLSelectElement);
    const caret = click && typed ? caretOffset(shown, click, current) : undefined;
    editor.classList.add("form-input", "data-table-value-editor");
    editor.setAttribute("aria-label", spec.label);
    const copy = (): void => {
      shown.dataset.text = `${editor instanceof HTMLSelectElement ? (editor.selectedOptions[0]?.text ?? "") : editor.value}​`;
    };
    shown.replaceChildren(editor);
    copy();
    editor.focus({ preventScroll: true });
    if (typed && editor.type !== "number") {
      const at = caret ?? editor.value.length;
      editor.setSelectionRange(at, at);
    }
    // A select shows its options at once on a click, which leaves it the
    // user activation the browser asks for; a key opens it as a select does.
    if (!typed && click) {
      try {
        editor.showPicker?.();
      } catch {
        // Unsupported: the select has focus, and a second click opens it.
      }
    }

    let ended = false;
    const end = (keep: boolean): void => {
      if (ended) return;
      ended = true;
      if (keep) set(editor.value);
      else set(atStart);
      settle();
    };
    editor.addEventListener(typed ? "input" : "change", () => {
      copy();
      if (!typed || spec.commit === "input") set(editor.value);
    });
    (editor as HTMLElement).addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Enter" && !(editor instanceof HTMLTextAreaElement && event.shiftKey)) {
        event.preventDefault();
        end(true);
      } else if (event.key === "Escape") end(false);
    });
    editor.addEventListener("blur", () => end(true));
  }

  // A press inside an open control is the control's own.
  shown.addEventListener("pointerdown", (event) => {
    if (!opened) pressedAt = { x: event.clientX, y: event.clientY };
  });
  shown.addEventListener("focus", () => {
    if (quiet || pressedAt || "pick" in opening) return;
    open();
  });
  shown.addEventListener("blur", () => {
    pressedAt = undefined;
  });
  shown.addEventListener("click", (event) => {
    const from = pressedAt;
    pressedAt = undefined;
    if (opened || event.defaultPrevented) return;
    if (event.detail > 0) {
      if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) >= PRESS_TRAVEL_PX) return;
      if (document.getSelection()?.isCollapsed === false) return;
    }
    open(event);
  });
  shown.addEventListener("keydown", (event) => {
    if (event.target !== shown || event.defaultPrevented) return;
    if (event.key === "Enter" || (event.key === " " && "pick" in opening)) {
      event.preventDefault();
      open();
    }
  });
  return shown;
}

// The child indexes from `root` down to `target`, to find the same place in
// a control drawn as the value was.
function routeTo(root: HTMLElement, target: EventTarget | null): number[] | undefined {
  const route: number[] = [];
  let at = target instanceof Element ? target : null;
  while (at && at !== root) {
    const parent: Element | null = at.parentElement;
    if (!parent) return undefined;
    route.unshift([...parent.children].indexOf(at));
    at = parent;
  }
  return at === root ? route : undefined;
}

function follow(root: HTMLElement, route: number[]): Element | undefined {
  let at: Element | undefined = root;
  for (const index of route) at = at?.children[index];
  return at;
}

// Where in the value a click on its text landed. The value is drawn trimmed,
// so the space it drops at the start counts too. Undefined where the browser
// can't say, which puts the caret at the end.
function caretOffset(shown: HTMLElement, click: MouseEvent, value: string): number | undefined {
  const at = caretAt(click.clientX, click.clientY);
  if (!at || at.node.nodeType !== Node.TEXT_NODE || !shown.contains(at.node)) return undefined;
  let offset = at.offset;
  const walker = document.createTreeWalker(shown, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node && node !== at.node; node = walker.nextNode())
    offset += (node as Text).length;
  return Math.min(offset + (value.length - value.trimStart().length), value.length);
}

function caretAt(x: number, y: number): { node: Node; offset: number } | undefined {
  if (typeof document.caretPositionFromPoint === "function") {
    const position = document.caretPositionFromPoint(x, y);
    return position ? { node: position.offsetNode, offset: position.offset } : undefined;
  }
  const legacy = document as Document & { caretRangeFromPoint?(x: number, y: number): Range | null };
  const range = typeof legacy.caretRangeFromPoint === "function" ? legacy.caretRangeFromPoint(x, y) : null;
  return range ? { node: range.startContainer, offset: range.startOffset } : undefined;
}
