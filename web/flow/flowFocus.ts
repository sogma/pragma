// Whether the keyboard is the graph's (flowKeys.ts, nodeClipboard.ts): while
// focus is on it or on a card's control that takes no typing. A text field
// keeps its own Undo, Delete and Copy, one that only shows its text included.
import { takesTyping } from "../lib/dom.ts";

export interface FlowFocus {
  focused(): boolean;
  // Takes a card off the page, the graph keeping the keys if it had them.
  remove(card: Element | undefined): void;
}

export function createFlowFocus(pane: HTMLElement, showing: () => boolean): FlowFocus {
  function focused(): boolean {
    const el = document.activeElement;
    return showing() && !!el && pane.contains(el) && !takesTyping(el) && !el.closest('[role="textbox"]');
  }

  // A control that goes with the focus on it drops the focus to the page,
  // where no key reaches the graph: Undo would work once, then never.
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
