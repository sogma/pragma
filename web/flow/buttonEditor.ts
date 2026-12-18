import { buttonGlyphType, buttonLabel } from "../../src/protocol/flowActions.ts";
import type { FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";
import { el, iconButton } from "../lib/dom.ts";
import { openButtonIconPicker } from "./buttonIconPicker.ts";
import { applyButtonAppearance } from "./controls.ts";

interface ButtonEditorDeps {
  graph(): FlowGraph;
  locked(): boolean;
  persistGraph(): void;
}

export function createButtonEditor(node: FlowNodeInstance, deps: ButtonEditorDeps) {
  const element = el("div", "action-button-preview flow-button-editor nodrag");
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", "Toolkit button");
  const icon = iconButton("flow-button-icon", "Choose button icon");
  icon.setAttribute("aria-haspopup", "dialog");
  icon.append(el("span", "flow-node-dot"));
  const label = el("input", "flow-button-label");
  label.type = "text";
  label.setAttribute("aria-label", "Button label");
  label.dataset.tooltipOverflow = "";
  element.append(icon, label);

  let choice: string | undefined;
  function sync(): void {
    icon.disabled = deps.locked();
    label.readOnly = icon.disabled;
    if (document.activeElement !== label) label.value = buttonLabel(node);
    choice = applyButtonAppearance(element, buttonGlyphType(deps.graph(), node.id), node);
    icon.setAttribute("aria-description", choice?.replaceAll("-", " ") ?? "Automatic");
  }
  icon.addEventListener("click", () => {
    if (deps.locked()) return;
    openButtonIconPicker({
      anchor: icon,
      value: choice,
      automaticType: buttonGlyphType(deps.graph(), node.id),
      onPick(value) {
        if (value === node.buttonIcon || deps.locked()) return;
        if (value) node.buttonIcon = value;
        else delete node.buttonIcon;
        sync();
        deps.persistGraph();
      },
    });
  });
  label.addEventListener("focus", () => {
    if (!node.buttonLabel) label.select();
  });
  label.addEventListener("keydown", (event) => {
    if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") label.value = buttonLabel(node);
    label.blur();
  });
  label.addEventListener("blur", () => {
    const value = label.value.trim() || undefined;
    if (!deps.locked() && value !== node.buttonLabel && value !== buttonLabel(node)) {
      if (value) node.buttonLabel = value;
      else delete node.buttonLabel;
      deps.persistGraph();
    }
    label.value = buttonLabel(node);
  });
  sync();
  return { element, sync };
}
