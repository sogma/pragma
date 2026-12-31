import { nodeLabel } from "../../src/protocol/flowInputs.ts";
import {
  FLOW_NODE_REGISTRY,
  type FlowNodeCategory,
  type FlowNodeConfigField,
  type FlowNodeInputWidget,
  intValue,
  stepInt,
} from "../../src/protocol/flowNodes.ts";
import type { ForEachEndCollect } from "../../src/protocol/flowSlots.ts";
import { SAVE_IMAGE_NODE_TYPE } from "../../src/protocol/savedMedia.ts";
import type { FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";
import { readableTextColor } from "../lib/color.ts";
import { buildCopyButton, el, iconButton } from "../lib/dom.ts";
import { wireChoicePicker } from "../lib/picker.ts";
import type { ContextMenuService } from "../services/menus.ts";
import { BUTTON_ICONS } from "./buttonIcons.ts";

// Shared plumbing for the graph and App mode: the select-bearing controls,
// a select widget's picker, and the card's color. The plumbing behind every
// select-bearing control (a picker's dropdown, toggleText's affix picker):
// one `.nodrag` <select> with its change listener wired once.

// Keep text selectable on a locked Flow. A disabled text box or an
// inert tile would also block copying the value.
export function lockFieldControls(field: HTMLElement): void {
  for (const control of field.querySelectorAll<
    HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement
  >("input, textarea, select, button")) {
    if (control instanceof HTMLTextAreaElement || (control instanceof HTMLInputElement && control.type === "text"))
      control.readOnly = true;
    else control.disabled = true;
  }
}

export function createTextWidget(widget: FlowNodeInputWidget, value: string, save: (value: string) => void) {
  const input = widget.multiline ? document.createElement("textarea") : document.createElement("input");
  if (input instanceof HTMLTextAreaElement) input.rows = 3;
  else input.type = "text";
  input.className = "form-input";
  input.value = value;
  input.placeholder = widget.placeholder ?? "";
  input.addEventListener("input", () => save(input.value));
  return input;
}

// Applies (or clears) a node's color. The card carries it as --node-color
// plus .tinted; nodes.css draws a card without .tinted in --border-color.
export function applyNodeColor(cardEl: HTMLElement | SVGElement, color: string | undefined): void {
  if (color) cardEl.style.setProperty("--node-color", color);
  else cardEl.style.removeProperty("--node-color");
  cardEl.classList.toggle("tinted", Boolean(color));
}

const buttonIcons = new Set(Object.values(BUTTON_ICONS).flat());

// The editor and the Tools tab share the button's paint. Only a name in
// the picker may override the inferred glyph, never CSS from a Flow file.
export function applyButtonAppearance(
  button: HTMLElement,
  automaticType: string,
  { buttonIcon, color }: Pick<FlowNodeInstance, "buttonIcon" | "color">,
): string | undefined {
  const choice = buttonIcon && buttonIcons.has(buttonIcon) ? buttonIcon : undefined;
  button.dataset.nodeType = automaticType;
  button.style.setProperty("--node-glyph", choice ? `var(--icon-${choice})` : "");
  button.classList.toggle("colored", !!color);
  button.style.setProperty("--node-color", color ?? "");
  button.style.color = color ? readableTextColor(color) : "";
  return choice;
}

// The color a node with none of its own draws in, never saved. The color
// picker's first swatch resets to it, so such a node can't go plain.
//
// A node whose config names a Table (`tablePath`) takes the Table kind's
// token, so its card matches the Table's icon in both themes. It goes by that
// key, not a category: Data also holds nodes that open no Table.
//
// Any other node takes its category's. Image and Video have none: a colored
// frame changes how the colors of the picture or clip inside it read. Applets
// have none: a green card for every Applet pulls the eye from the rest of the
// Flow.
const CATEGORY_COLORS: Partial<Record<FlowNodeCategory, string>> = {
  // Violet, the de facto "AI" color, kept as the prompt pin's token, since a
  // prompt pin wears the color of the nodes it feeds.
  AI: "var(--type-prompt)",
};

/** The color a node of `type` shows with none of its own, if any. */
export function defaultNodeColor(type: string): string | undefined {
  const definition = FLOW_NODE_REGISTRY[type];
  if (definition?.configKeys.includes("tablePath")) return "var(--kind-table)";
  if (definition?.configKeys.includes("canvasPath")) return "var(--kind-canvas)";
  // A For Each and its End wear their zone's cyan, the Flow's own.
  if (type === "forEach" || type === "forEachEnd") return "var(--kind-flow)";
  // A node that hands on only numbers wears the number pin's color. The
  // length check keeps out an Applet, whose outputs come from its file.
  const outputs = definition?.outputs ?? [];
  if (outputs.length > 0 && outputs.every((port) => port.type === "number")) return "var(--type-number)";
  return definition && CATEGORY_COLORS[definition.category];
}

/** The color a node shows: its own, else its type's default. */
export function nodeColor(node: Pick<FlowNodeInstance, "type" | "color">): string | undefined {
  return node.color ?? defaultNodeColor(node.type);
}

export function createNodeConfig(...parts: HTMLElement[]): HTMLDivElement {
  const wrap = el("div", "flow-node-config");
  wrap.append(...parts);
  return wrap;
}

export function createConfigLabel(text: string): HTMLLabelElement {
  return el("label", "flow-config-label", text);
}

// The card needs the label itself for Expose and for names learned from a file.
export function createConfigRow(text: string, description?: string) {
  const wrap = el("div", "flow-config-field");
  if (description) wrap.dataset.tooltip = description;
  const label = createConfigLabel(text);
  wrap.append(label);
  return { wrap, label };
}

export function createTrashButton(label: string): HTMLButtonElement {
  const button = iconButton("flow-remove-variable-button nodrag", label);
  button.append(el("span", "flow-remove-variable-icon"));
  return button;
}

export function createSelectControl(
  currentValue: string,
  options: { value: string; label: string }[],
  onChange: (value: string) => void,
): HTMLSelectElement {
  const select = el("select", "form-input nodrag");
  appendSelectOptions(select, options);
  select.value = currentValue;
  select.addEventListener("change", () => onChange(select.value));
  return select;
}

export function appendSelectOptions(select: HTMLSelectElement, options: { value: string; label: string }[]): void {
  for (const option of options) {
    const optionEl = el("option", undefined, option.label);
    optionEl.value = option.value;
    select.appendChild(optionEl);
  }
}

// A picker's dropdown over a live list: a folder's children, a table's rows.
// A stored pick the list no longer has stays selected as "<label> (missing)",
// never swapped for another option, which a run would then read without
// anyone having picked it. Only an empty store takes the first option,
// returned for the caller to save.
export function fillPickSelect(
  select: HTMLSelectElement,
  options: { value: string; label: string }[],
  stored: string,
  storedLabel: string,
): string | undefined {
  const present = options.some((option) => option.value === stored);
  if (stored && !present) {
    const missing = new Option(`${storedLabel} (missing)`, stored);
    missing.disabled = true;
    select.add(missing);
  }
  appendSelectOptions(select, options);
  if (stored || present || options.length === 0) {
    select.value = stored;
    return undefined;
  }
  select.value = options[0].value;
  return options[0].value;
}

// A pin's name is snake_case, as a wire names it; a form and a control's
// accessible name are for the Flow's users, so they read it as words.
export function formLabel(label: string): string {
  return label.replaceAll("_", " ");
}

// Why a run left a node out, as its card says: the disabled node feeding it.
export function skippedText(graph: FlowGraph, disabledId: string): string {
  const disabled = graph.nodes.find((node) => node.id === disabledId);
  if (disabled?.type === "selectItem" && disabled.mode !== "disabled") return "Skipped because no item was chosen";
  return `Skipped: ${disabled ? nodeLabel(disabled) : disabledId} is disabled`;
}

// A Generate node's Generate, on its card and beside its result in App mode.
// Its tooltip names what it makes: a take, for a type that finds its results
// by its inputs and take, or a result.
/** A node's Generate, a Button's Run, which tries the Button's branch on the
 * document beside the Flow, or a Save Image's Save. */
export function createGenerateButton(type: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  const saves = type === SAVE_IMAGE_NODE_TYPE;
  const look = FLOW_NODE_REGISTRY[type]?.action ? "flow-node-run" : saves ? "flow-node-save" : "generate";
  button.className = `btn ${look} flow-generate nodrag`;
  button.addEventListener("click", onClick);
  setGenerating(button, type, false);
  return button;
}

/** Turns a Generate, a Run or a Save into the Stop of what it started, and
 * back. */
export function setGenerating(button: HTMLButtonElement, type: string, going: boolean): void {
  const definition = FLOW_NODE_REGISTRY[type];
  button.classList.toggle("going", going);
  if (definition?.action) {
    button.textContent = going ? "Stop" : "Run";
    button.dataset.tooltip = going
      ? "Stop this run"
      : "Runs this Button's branch on the document open beside the Flow, as its button in the Tools tab would.";
    return;
  }
  if (type === SAVE_IMAGE_NODE_TYPE) {
    button.textContent = going ? "Stop" : "Save";
    button.dataset.tooltip = going ? "Stop this save" : "Saves this image at full size. Nothing is generated.";
    return;
  }
  const key = definition?.reuse === "found" ? "take" : "result";
  button.textContent = going ? "Stop" : "Generate";
  button.dataset.tooltip = going
    ? "Stop this generation"
    : `A new ${key} from this node. What feeds it runs too, reusing each result whose inputs repeat.`;
}

// A select widget's or select field's control: the app's picker over its
// options. A stored value its options lack, from a hand edit or another
// editor, is kept and shown as it is, never swapped for an option: a run
// reads it, so the swap would change what runs unpicked.
//
// A widget's blank is an option of its own, "Default". A field's blank is
// its first option, as its node reads it. `detail` names a muted reason
// beside an option in the menu, in place of the field's own.
export function createSelectPicker(
  contextMenu: ContextMenuService,
  select: FlowNodeInputWidget | FlowNodeConfigField,
  stored: string,
  onPick: (value: string) => void,
  detail?: (value: string) => string | undefined,
): HTMLButtonElement {
  const options = select.options ?? [];
  const widget = "portId" in select;
  const shown = widget || stored ? stored : (options[0] ?? "");
  const values = options.includes(shown) ? options : [...options, shown];
  const named = widget ? undefined : select.optionLabels;
  const button = document.createElement("button");
  button.className = "form-input flow-picker";
  const choices = values.map((value) => ({
    value,
    label: named?.[value]?.label ?? (value || "Default"),
    detail: detail?.(value) ?? named?.[value]?.detail,
  }));
  const role = widget ? formLabel(select.portId) : select.label;
  wireChoicePicker(button, choices, { role, contextMenu, pick: onPick }).show(shown);
  return button;
}

const COLLECT_CHOICES: { value: ForEachEndCollect; label: string; detail: string }[] = [
  { value: "list", label: "List", detail: "a list" },
  { value: "join", label: "Join", detail: "one text" },
  { value: "sum", label: "Sum", detail: "a number" },
  { value: "last", label: "Last", detail: "one item's text" },
];

// How a For Each End slot hands its items on, as the app's picker, each way
// beside what it gives.
export function createCollectPicker(
  contextMenu: ContextMenuService,
  current: ForEachEndCollect,
  onPick: (value: ForEachEndCollect) => void,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.className = "form-input flow-picker flow-collect-picker";
  const pick = (value: string) => {
    const choice = COLLECT_CHOICES.find((each) => each.value === value);
    if (choice) onPick(choice.value);
  };
  wireChoicePicker(button, COLLECT_CHOICES, { role: "Collect", contextMenu, align: "end", pick }).show(current);
  return button;
}

/** A whole number written as text, as its field keeps it once a user is
 * done typing: held to the field's range, or to the largest a run reads. A
 * box left blank or holding only "-" is what a blank reads as. */
function wholeNumberText(typed: string, range: FlowNodeConfigField["range"]): string {
  const value = /^-?\d+$/.test(typed) ? stepInt(Number(typed), 0) : (range?.blank ?? 0);
  return String(range ? Math.min(range.max, Math.max(range.min, value)) : value);
}

export interface IntStepper {
  el: HTMLElement;
  // Shows the field's value again, after something other than the box set it.
  show(): void;
}

/** An integer field's control: the number between arrows that step it by
 * one, as ↑ and ↓ do. Typing keeps digits, and a leading minus where the
 * field takes one; leaving the box writes what it holds as a whole number. A
 * stored value that isn't one is shown as it is, and a step goes on from what
 * a blank reads as. */
export function createIntStepper(
  field: FlowNodeConfigField | FlowNodeInputWidget,
  stored: () => string,
  onChange: (value: string) => void,
): IntStepper {
  const { range } = field;
  const suffix = "portId" in field ? field.suffix : undefined;
  const signed = !range || range.min < 0;
  const stepper = el("div", "flow-int-stepper nodrag");
  const input = el("input", "form-input");
  input.type = "text";
  input.inputMode = "numeric";
  input.maxLength = String(range?.max ?? Number.MIN_SAFE_INTEGER).length;
  input.setAttribute("role", "spinbutton");
  input.setAttribute("aria-label", "portId" in field ? formLabel(field.portId) : field.label);
  if (range) {
    input.setAttribute("aria-valuemin", String(range.min));
    input.setAttribute("aria-valuemax", String(range.max));
  }

  function describe(text: string): void {
    const value = intValue(text);
    if (value === undefined) input.removeAttribute("aria-valuenow");
    else input.setAttribute("aria-valuenow", String(value));
    if (suffix) {
      const formatted = value === undefined ? text : text + suffix;
      stepper.dataset.formatted = formatted;
      input.setAttribute("aria-valuetext", formatted);
    }
  }

  function show(text: string): void {
    input.value = text || String(range?.blank ?? 0);
    describe(input.value);
  }

  function save(text: string): void {
    show(text);
    if (text !== stored()) onChange(text);
  }

  function step(by: number): void {
    save(wholeNumberText(String(stepInt(Number(wholeNumberText(input.value, range)), by)), range));
  }

  // Off the tab order, as a number box's own arrows are: ↑ and ↓ step it.
  function stepButton(by: number, label: string, part: string): HTMLButtonElement {
    const button = iconButton(`flow-int-stepper-step ${part}`, label);
    button.tabIndex = -1;
    button.append(el("span", "flow-int-stepper-icon"));
    button.addEventListener("click", () => step(by));
    return button;
  }

  // Saved as typed, a lone "-" too, so a run never reads a value the box no
  // longer shows; leaving the box makes it a whole number. A field with a
  // range saves what leaving the box would: typing "85" passes through an 8,
  // and a value its node refuses would fail a run started meanwhile.
  input.addEventListener("input", () => {
    const typed = input.value;
    const kept = (signed && typed.startsWith("-") ? "-" : "") + typed.replace(/\D/g, "");
    if (kept !== typed) {
      const caret = Math.max(0, (input.selectionStart ?? kept.length) - (typed.length - kept.length));
      input.value = kept;
      input.setSelectionRange(caret, caret);
    }
    describe(kept);
    const saved = range ? wholeNumberText(kept, range) : kept;
    if (saved !== stored()) onChange(saved);
  });
  input.addEventListener("change", () => save(wholeNumberText(input.value, range)));
  input.addEventListener("keydown", (event) => {
    if (input.readOnly) return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    step(event.key === "ArrowUp" ? 1 : -1);
  });

  show(stored());
  stepper.append(
    stepButton(-1, "Subtract 1", "flow-int-stepper-less"),
    input,
    stepButton(1, "Add 1", "flow-int-stepper-more"),
  );
  return { el: stepper, show: () => show(stored()) };
}

/** The row above a read-only text on a card, holding its Copy button. */
export function createCopyHeader(text: () => string): HTMLElement {
  const header = document.createElement("div");
  header.className = "flow-node-textbox-header";
  header.appendChild(buildCopyButton("flow-node-textbox-copy nodrag", text));
  return header;
}
