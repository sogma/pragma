// The heading of a fold on a Flow card: a disclosure button that leads the
// separator line, which runs on from it to the card's edge.
import { el } from "../lib/dom.ts";

export interface FoldLine {
  // The whole line, for a heading that carries more than its button.
  el: HTMLElement;
  // `name` is what a screen reader says, `tooltip` what a hover does.
  show(state: { label: string; folded: boolean; name: string; tooltip: string }): void;
}

export function createFoldLine(toggled: () => void): FoldLine {
  const line = el("div", "flow-fold-line");
  const toggle = el("button", "flow-fold-toggle nodrag");
  toggle.type = "button";
  const chevron = el("span", "disclosure");
  chevron.setAttribute("aria-hidden", "true");
  const label = el("span", "ellipsis flow-fold-label");
  toggle.append(chevron, label);
  toggle.addEventListener("click", toggled);
  line.append(toggle);
  return {
    el: line,
    show(state) {
      label.textContent = state.label;
      toggle.setAttribute("aria-expanded", String(!state.folded));
      toggle.setAttribute("aria-label", state.name);
      toggle.dataset.tooltip = state.tooltip;
    },
  };
}
