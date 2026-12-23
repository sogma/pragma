// Load Class and Resolve References share query controls. Only Load Class
// can preview a count before a run knows which entities the text names.

import { FILE_FIELDS } from "../../src/protocol/class.ts";
import {
  type ClassQueryFields,
  type ClassQueryLine,
  type ClassQueryResult,
  classQueryLines,
  classQueryOf,
  linePinType,
  linePortId,
  nextLineId,
} from "../../src/protocol/loadClassNode.ts";
import type { FlowCapabilityDeclaration, FlowNodeInstance } from "../../src/protocol/types.ts";
import {
  createFilterLines,
  describeRule,
  type FilterLine,
  keyType,
  lineValues,
  textButton,
} from "../lib/classFilterLines.ts";
import { countText, el } from "../lib/dom.ts";
import { type Flyout, openFlyout } from "../lib/flyout.ts";
import { createSelectControl } from "./controls.ts";
import { isMissingFile } from "./pickers.ts";

export interface QueryControlDeps {
  persistGraph(): void;
  pinsChanged(): void;
  sourceName(portId: string): string | undefined;
  attachChips(chips: ReadonlyMap<string, HTMLElement>, relabel: () => void): void;
  layoutChanged(): void;
}

export interface LoadClassCardDeps extends QueryControlDeps {
  ensureCapability(capability: FlowCapabilityDeclaration, consented?: boolean): Promise<boolean>;
  classRows(targetPath: string, query: ReturnType<typeof classQueryOf>): Promise<ClassQueryResult | undefined>;
  pathWired(): boolean;
  setDetail(text: string): void;
  setMissing(message: string): void;
}

export interface LoadClassCard {
  el: HTMLElement;
  refresh(consented?: boolean): Promise<void>;
}

// A line as the editor edits it: its values as typed, comma-separated.
interface EditedLine extends FilterLine {
  id: number;
  pin: ClassQueryLine["pin"];
}

const ORDERS = [
  { value: "asc", label: "Ascending" },
  { value: "desc", label: "Descending" },
];

export function createQueryControls(
  node: FlowNodeInstance,
  deps: QueryControlDeps,
  options: { hint: string; unsorted: string; defaultLimit?: string; limitUnit?: string; changed?(): void },
) {
  const wrap = el("div", "flow-class-query");
  const filters = el("div", "flow-class-filters");
  const chips = new Map<string, HTMLElement>();
  // What the last read gave the editor: the Class's fields, its context's
  // types and the keys its rows use.
  let known: ClassQueryFields = { fields: [], types: [], keys: [] };
  let flyout: Flyout | undefined;

  function edited(): EditedLine[] {
    return classQueryLines(node.config).map((line) => ({ ...line, values: line.values.join(", ") }));
  }

  // A missing source leaves dates untyped. Recomputing every pin on an
  // unrelated edit could turn a date into a number and cut its wire.
  function save(lines: readonly EditedLine[], changed?: EditedLine): void {
    if (changed) changed.pin = linePinType(changed.test, keyType(changed.property.trim(), known.types));
    node.config.filters = lines.map((line) => ({
      id: line.id,
      property: line.property,
      test: line.test,
      values: lineValues(line.values),
      pin: line.pin,
    }));
    deps.persistGraph();
  }

  // Closing the editor drops a line that says nothing and takes no wire. The
  // pins follow the lines only then, so the chip the editor hangs from stays
  // while it is open.
  function closed(opened: string): void {
    flyout = undefined;
    const lines = edited();
    const kept = lines.filter((line) => line.property.trim() || deps.sourceName(linePortId(line)) !== undefined);
    if (kept.length !== lines.length) save(kept);
    if (JSON.stringify(node.config.filters ?? []) !== opened) deps.pinsChanged();
  }

  function openEditor(anchor: HTMLElement, adding: boolean): void {
    flyout?.close();
    const opened = JSON.stringify(node.config.filters ?? []);
    const lines = edited();
    if (adding) lines.push({ id: nextLineId(lines), property: "", test: "is", values: "", pin: "text" });
    const panel = el("div", "popover class-popover");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Filter");
    const body = el("div", "class-popover-body");
    panel.appendChild(body);
    const editor = createFilterLines<EditedLine>({
      lines,
      fieldIds: () => known.fields.map((field) => field.id),
      keys: () => known.keys,
      types: () => known.types,
      live: "change",
      changed: (line) => save(lines, line),
      redraw: draw,
      newLine: () => ({ id: nextLineId(lines), property: "", test: "is", values: "", pin: "text" }),
      valueFrom: (line) => deps.sourceName(linePortId(line)),
    });
    function draw(): void {
      body.replaceChildren(...editor.draw(), el("div", "caption class-popover-note", options.hint));
      flyout?.reposition();
    }
    draw();
    flyout = openFlyout(anchor, panel, () => closed(opened));
    if (adding) [...body.querySelectorAll<HTMLInputElement>(".class-filter-property")].at(-1)?.focus();
  }

  // A chip reads as its rule does, a wired line's value named by where it
  // comes from; a line that says nothing yet reads as far as it goes.
  function chipText(line: ClassQueryLine): string {
    const from = deps.sourceName(linePortId(line));
    const values = from === undefined ? line.values : [`from ${from}`];
    const property = line.property.trim() || "Property";
    return describeRule({ property, test: line.test, values }, known.fields, known.types);
  }

  // Lines change only through the editor, which draws the card again, so
  // the chips are made once and only their words change after a read.
  const lines = classQueryLines(node.config);
  for (const line of lines) {
    const chip = el("button", "flow-class-filter nodrag", chipText(line));
    chip.type = "button";
    chip.dataset.tooltipOverflow = "";
    chip.addEventListener("click", () => openEditor(chip, false));
    chips.set(linePortId(line), chip);
  }
  const add = textButton("+ Add filter", "class-popover-add flow-class-add nodrag");
  add.addEventListener("click", () => openEditor(add, true));
  filters.append(...chips.values(), add);
  function relabel(): void {
    for (const line of lines) {
      const chip = chips.get(linePortId(line));
      if (chip) chip.textContent = chipText(line);
    }
  }
  deps.attachChips(chips, relabel);

  // Sort's key: none, the Class's fields, the keys its rows use, then a
  // file's facts; a stored one no longer offered stays shown.
  const sortKey = createSelectControl("", [], (value) => {
    if (value) node.config.sortBy = value;
    else delete node.config.sortBy;
    order.hidden = value === "";
    deps.persistGraph();
    options.changed?.();
  });
  sortKey.setAttribute("aria-label", "Sort by");
  const order = createSelectControl(node.config.sortOrder === "desc" ? "desc" : "asc", ORDERS, (value) => {
    node.config.sortOrder = value;
    deps.persistGraph();
    options.changed?.();
  });
  order.setAttribute("aria-label", "Order");
  order.classList.add("flow-class-order");
  function fillSortKeys(): void {
    const stored = typeof node.config.sortBy === "string" ? node.config.sortBy : "";
    const choices = [{ value: "", label: options.unsorted }];
    const seen = new Set([""]);
    const offer = (value: string, label: string) => {
      if (seen.has(value)) return;
      seen.add(value);
      choices.push({ value, label });
    };
    for (const field of known.fields) offer(field.id, field.label);
    for (const { key } of known.keys) offer(key, key);
    for (const fact of FILE_FIELDS) offer(fact.id, fact.label);
    offer(stored, stored);
    sortKey.replaceChildren(
      ...choices.map((option) => Object.assign(el("option", undefined, option.label), { value: option.value })),
    );
    sortKey.value = stored;
    order.hidden = stored === "";
  }
  const sortRow = el("div", "flow-config-field flow-class-query-row");
  sortRow.append(el("span", "flow-config-label", "Sort"), sortKey, order);

  // An explicit blank keeps all children even when an absent limit means one.
  const limit = el("input", "form-input nodrag");
  limit.type = "text";
  limit.inputMode = "numeric";
  limit.placeholder = "All";
  limit.setAttribute("aria-label", "Limit");
  const stored = node.config.limit;
  limit.value =
    typeof stored === "string" || typeof stored === "number" ? String(stored) : (options.defaultLimit ?? "");
  limit.addEventListener("change", () => {
    const text = limit.value.trim();
    if (text || options.defaultLimit) node.config.limit = text;
    else delete node.config.limit;
    deps.persistGraph();
    options.changed?.();
  });
  const limitRow = el("div", "flow-config-field flow-class-query-row");
  limitRow.append(el("span", "flow-config-label", "Limit"), limit);
  if (options.limitUnit) limitRow.append(el("span", "flow-class-limit-unit", options.limitUnit));

  wrap.append(filters, sortRow, limitRow);
  fillSortKeys();

  function setFields({ fields, types, keys }: ClassQueryFields): void {
    known = { fields, types, keys };
    fillSortKeys();
    relabel();
    deps.layoutChanged();
  }
  return { el: wrap, setFields };
}

export function createLoadClassCard(node: FlowNodeInstance, deps: LoadClassCardDeps): LoadClassCard {
  const query = createQueryControls(node, deps, {
    hint: "These only narrow what the Class holds.",
    unsorted: "None",
    changed: () => void refresh(),
  });

  // Read only once granted; a drop asks, since a Class holds an open set of
  // files, as a folder does. A wired line's value isn't known here, so the
  // typed one stands in for it.
  async function refresh(consented = false): Promise<void> {
    const path = typeof node.config.classPath === "string" ? node.config.classPath : "";
    if (!path || deps.pathWired()) return;
    if (!(await deps.ensureCapability({ type: "readClass", path }, consented))) return;
    let found: ClassQueryResult | undefined;
    try {
      found = await deps.classRows(path, classQueryOf(node.config));
    } catch (error) {
      // Unreadable: the chip still names the Class.
      if (isMissingFile(error)) deps.setMissing(error.message);
      return;
    }
    if (!found) return;
    query.setFields(found);
    const first = found.rows[0]?.["file.name"];
    const count =
      found.rows.length === found.matched
        ? countText(found.matched, "item")
        : `${found.rows.length.toLocaleString()} of ${countText(found.matched, "item")}`;
    deps.setDetail(found.matched === 0 ? "No items match" : first ? `${count} · ${first}` : count);
  }

  return { el: query.el, refresh };
}
