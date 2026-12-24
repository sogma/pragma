// A Class's filter lines as a user edits them: Where property, test and
// values, then "and" for each line after, with + Add filter. The Class pane's
// Filter popover and a Load Class node's filter popover both build theirs
// here, so a line reads and offers the same tests in either.

import {
  FILE_FIELDS,
  holdsTags,
  isThisFolder,
  isWorldFolders,
  KIND_NAMES,
  ROW_KINDS,
  THIS_FOLDER,
  takesComparisons,
  WORLD_FOLDERS,
} from "../../src/protocol/class.ts";
import {
  type ClassRule,
  FILTER_TESTS,
  type FieldValueType,
  isComparisonTest,
  type TableColumn,
  testTakesValues,
} from "../../src/protocol/types.ts";
import { el } from "./dom.ts";

const TEST_LABELS: Record<string, string> = {
  has: "has",
  is: "is",
  contains: "contains",
  "at-least": "is at least",
  "at-most": "is at most",
  above: "is above",
  below: "is below",
  empty: "is empty",
  "not-empty": "is not empty",
  within: "is within",
};

// A comparison on a date or a time reads as one.
const DATE_TEST_LABELS: Record<string, string> = {
  "at-least": "is on or after",
  "at-most": "is on or before",
  above: "is after",
  below: "is before",
};

/** A test's words on a key of `type`. */
export function testLabel(test: string, type: FieldValueType | undefined): string {
  const dated = type === "date" || type === "datetime" ? DATE_TEST_LABELS[test] : undefined;
  return dated ?? TEST_LABELS[test] ?? test;
}

// A key's type where the Class sits: its context's, or a fact's own.
function keyType(key: string, types: readonly TableColumn[]): FieldValueType | undefined {
  const named = (each: TableColumn) => each.id === key;
  return (types.find(named) ?? FILE_FIELDS.find(named))?.type;
}

/** A rule as a user reads it, for a chip: "status is approved", each part in
 * its own color. A file's own fact is named as its field is, field or not;
 * `types` are the ones the Class's context gives its keys. */
export function ruleLabel(
  rule: ClassRule,
  fields: readonly TableColumn[],
  types: readonly TableColumn[] = [],
): (HTMLElement | string)[] {
  const named = (each: TableColumn) => each.id === rule.property;
  const property = fields.find(named)?.label ?? FILE_FIELDS.find(named)?.label ?? rule.property;
  const test = testLabel(rule.test, keyType(rule.property, types));
  const values = rule.values.map((value) =>
    rule.property === "file.folder" ? (folderWordLabel(value) ?? value) : value,
  );
  const label = [el("span", "class-rule-property", property), " ", el("span", "class-rule-test", test)];
  if (values.length > 0) label.push(" ", el("span", "class-rule-value", values.join(" or ")));
  return label;
}

/** What a Folder value that is a word, not a path, reads as. */
export function folderWordLabel(value: string): string | undefined {
  if (isThisFolder(value)) return "This folder";
  return isWorldFolders(value) ? "World folders" : undefined;
}

// The tests a line offers on `property`: "is within" on Folder alone, the
// comparisons on keys that aren't names, and a test this build doesn't offer
// kept as the file wrote it.
function testsFor(
  property: string,
  current: string,
  types: readonly TableColumn[],
): { value: string; label: string }[] {
  const key = property.trim();
  const offered: string[] = FILTER_TESTS.filter((test) => takesComparisons(key) || !isComparisonTest(test));
  if (key === "file.folder") offered.push("within");
  if (!offered.includes(current)) offered.push(current);
  const type = keyType(key, types);
  return offered.map((test) => ({ value: test, label: testLabel(test, type) }));
}

/** A filter line being edited. A Class holds a line only once it says
 * something, a property, and values unless its test needs none, so a line
 * just added, or emptied while typing, filters nothing rather than every row. */
export interface FilterLine {
  property: string;
  test: string;
  values: string;
}

export function lineOf(rule: ClassRule): FilterLine {
  return { property: rule.property, test: rule.test, values: rule.values.join(", ") };
}

/** The values a line's field holds, split on commas. */
export function lineValues(text: string): string[] {
  return text
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

export function ruleOf(line: FilterLine): ClassRule | undefined {
  const property = line.property.trim();
  const values = lineValues(line.values);
  if (!property || (testTakesValues(line.test) && values.length === 0)) return undefined;
  return { property, test: line.test, values: testTakesValues(line.test) ? values : [] };
}

export function iconButton(label: string, icon: string): HTMLButtonElement {
  const button = el("button", "icon-button class-icon-button");
  button.type = "button";
  button.setAttribute("aria-label", label);
  button.appendChild(el("span", `class-icon class-icon-${icon}`));
  return button;
}

export function textButton(label: string, className = "class-popover-add"): HTMLButtonElement {
  const button = el("button", className, label);
  button.type = "button";
  return button;
}

export type SelectOption = { value: string; label: string };

export function setOptions(element: HTMLSelectElement, options: readonly SelectOption[], value: string): void {
  element.replaceChildren(
    ...options.map((option) => Object.assign(el("option", undefined, option.label), { value: option.value })),
  );
  element.value = value;
}

export function select(label: string, options: readonly SelectOption[], value: string): HTMLSelectElement {
  const element = el("select", "form-input popover-input");
  element.setAttribute("aria-label", label);
  setOptions(element, options, value);
  return element;
}

export interface FilterLinesOptions<L extends FilterLine> {
  // Edited in place: a change, an addition or a removal lands here first.
  lines: L[];
  // The keys a property offers: the Class's fields, then the keys its rows
  // use, then a file's own facts. `list` says whether a row holds a list there.
  fieldIds(): readonly string[];
  keys(): { key: string; list: boolean }[];
  // The types the Class's context gives its keys.
  types(): readonly TableColumn[];
  // A typed change applies as it is typed, or once a value is complete.
  live: "input" | "change";
  changed(line?: L): void;
  // Lines were added or removed: the caller draws its popover again.
  redraw(): void;
  newLine(): L;
  // Where a line's value comes from when it isn't typed: shown in place of
  // its field, which can't be typed until it is typed again.
  valueFrom?(line: L): string | undefined;
}

// A datalist is tied to its input by id, so each needs one of its own.
let datalistCount = 0;

/** The lines' rows, + Add filter and the lists they suggest from, drawn
 * anew on each call. */
export function createFilterLines<L extends FilterLine>(options: FilterLinesOptions<L>): { draw(): HTMLElement[] } {
  const { lines } = options;
  // The property fields the last draw made, for focusing a line just added.
  let drawn: HTMLInputElement[] = [];

  function keyList(): HTMLDataListElement {
    const list = el("datalist");
    list.id = `class-keys-${++datalistCount}`;
    const keys = new Set([
      ...options.fieldIds(),
      ...options.keys().map((k) => k.key),
      ...FILE_FIELDS.map((fact) => fact.id),
    ]);
    for (const key of keys) list.appendChild(Object.assign(el("option"), { value: key }));
    return list;
  }

  function lineRow(line: L, index: number, lists: Record<"keys" | "folders" | "kinds", HTMLDataListElement>) {
    const row = el("div", "class-filter-line");
    row.appendChild(el("span", "caption class-filter-lead", index === 0 ? "Where" : "and"));
    const property = el("input", "form-input popover-input class-filter-property");
    property.type = "text";
    property.value = line.property;
    property.placeholder = "Property";
    property.setAttribute("aria-label", "Property");
    property.setAttribute("list", lists.keys.id);
    const test = select("Test", [], line.test);
    const values = el("input", "form-input popover-input class-filter-values");
    values.type = "text";
    const from = options.valueFrom?.(line);
    values.value = from === undefined ? line.values : `from ${from}`;
    values.readOnly = from !== undefined;
    values.placeholder = "Value, value";
    values.setAttribute("aria-label", "Values");
    values.hidden = !testTakesValues(line.test);
    const remove = iconButton("Remove this filter", "x");

    // A Folder line offers "is within" and the Class's own folder by name,
    // and a Kind line the kinds, as the property is typed. Leaving Folder
    // takes "is within" with it, which would hold on any other property.
    const fitTests = (): void => {
      const key = property.value.trim();
      const onFolder = key === "file.folder";
      if (!onFolder && line.test === "within") line.test = "is";
      setOptions(test, testsFor(property.value, line.test, options.types()), line.test);
      const suggested = onFolder ? lists.folders : key === "file.kind" ? lists.kinds : undefined;
      if (suggested) values.setAttribute("list", suggested.id);
      else values.removeAttribute("list");
    };
    fitTests();
    property.addEventListener("input", fitTests);

    property.addEventListener(options.live, () => {
      line.property = property.value;
      options.changed(line);
    });
    values.addEventListener(options.live, () => {
      if (values.readOnly) return;
      line.values = values.value;
      options.changed(line);
    });
    test.addEventListener("change", () => {
      line.test = test.value;
      values.hidden = !testTakesValues(line.test);
      options.changed(line);
    });
    remove.addEventListener("click", () => {
      lines.splice(index, 1);
      options.changed();
      options.redraw();
    });
    row.append(property, test, values, remove);
    drawn.push(property);
    return row;
  }

  function draw(): HTMLElement[] {
    const lists = { keys: keyList(), folders: el("datalist"), kinds: el("datalist") };
    lists.folders.id = `class-folders-${++datalistCount}`;
    for (const value of [THIS_FOLDER, WORLD_FOLDERS]) {
      lists.folders.appendChild(Object.assign(el("option"), { value, label: folderWordLabel(value) }));
    }
    lists.kinds.id = `class-kinds-${++datalistCount}`;
    for (const kind of ROW_KINDS) lists.kinds.appendChild(Object.assign(el("option"), { value: KIND_NAMES[kind] }));

    drawn = [];
    const rows = lines.map((line, index) => lineRow(line, index, lists));
    const add = textButton("+ Add filter");
    add.addEventListener("click", () => {
      const known = options.keys();
      lines.push(options.newLine());
      options.redraw();
      const input = drawn[drawn.length - 1];
      input?.focus();
      // A key holding tags or lists is filtered by what it has.
      input?.addEventListener(
        "change",
        () => {
          const line = lines[lines.length - 1];
          const key = line?.property.trim() ?? "";
          if (line && (holdsTags(key) || known.some((each) => each.key === key && each.list))) {
            line.test = "has";
            options.changed(line);
            options.redraw();
          }
        },
        { once: true },
      );
    });
    return [...rows, add, lists.keys, lists.folders, lists.kinds];
  }

  return { draw };
}
