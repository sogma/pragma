// Whether the keyboard is the canvas's (flowKeys.ts, nodeClipboard.ts): while
// focus is on it or on a card's control that takes no typing. A text field
// keeps its own Undo, Delete and Copy.
import { takesTyping } from "../lib/dom.ts";

export interface CanvasKeys {
  focused(): boolean;
  // Takes a card off the page, the canvas keeping the keys if it had them.
  remove(card: Element | undefined): void;
}

export function createCanvasKeys(pane: HTMLElement, showing: () => boolean): CanvasKeys {
  function focused(): boolean {
    const el = document.activeElement;
    return showing() && !!el && pane.contains(el) && !takesTyping(el);
  }

  // A control that goes with the focus on it drops the focus to the page,
  // where no key reaches the canvas: Undo would work once, then never.
  function takeDropped(): void {
    const el = document.activeElement;
    if (!el || el === document.body || el.closest("[hidden]")) pane.focus({ preventScroll: true });
  }

  // A click can remove or hide the very control it was on, as a pin's Remove does.
  pane.addEventListener("click", takeDropped);

  return {
    focused,
    remove(card) {
      // Not from a text field or an Applet's frame: the next Backspace typed
      // would remove the selected node.
      const had = focused() && !(document.activeElement instanceof HTMLIFrameElement);
      card?.remove();
      if (had) takeDropped();
    },
  };
}
