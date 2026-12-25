import { el } from "./dom.ts";

export function dialogButton(label: string, options: { primary?: boolean; danger?: boolean } = {}): HTMLButtonElement {
  const button = el("button", "btn btn-large", label);
  button.type = "button";
  if (options.primary) button.classList.add("primary", "dialog-primary");
  if (options.danger) button.classList.add("danger");
  return button;
}

export function dialogActions(...children: HTMLElement[]): HTMLDivElement {
  const actions = el("div", "dialog-actions");
  actions.append(...children);
  return actions;
}

export function createDialogDetails() {
  const element = el("dl", "dialog-details");
  const add = (term: string, value: string) => element.append(el("dt", undefined, term), el("dd", undefined, value));
  return { element, add };
}
