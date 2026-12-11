// A Table or Class cell's value by its field's type: the editor that hands
// each edit back as text, and the value as content for the modes that lock
// values, text that wraps rather than a disabled control clipped at its own
// width. One entry per type, so a type added without its controls fails to
// compile.
import { cellValue } from "../../src/protocol/class.ts";
import { isListFrontmatterKey, PUBLICATION_DATE_KEY } from "../../src/protocol/frontmatter.ts";
import type { FieldDefinition, FieldValueType, TableColumn } from "../../src/protocol/types.ts";
import { normalizeHexColor, scoreOf } from "../../src/protocol/types.ts";
import { createColorChip, paintColorChip } from "./colorChip.ts";
import { createDateField, type DateKind, dateValueLabel, openDateValuePicker } from "./dateTimeField.ts";
import { createInPlaceValue, type InPlaceOpening } from "./inPlaceValue.ts";
import { createScoreControl } from "./scoreControl.ts";

/** The cell controls that live above `lib/`, which a pane hands in: a
 * media value's slot, a path value's, and the color picker's popover. */
export interface CellControls {
  media: (column: TableColumn, value: string, readOnly: boolean, onChange: (value: string) => void) => HTMLElement;
  path: (value: string, readOnly: boolean, onChange: (value: string) => void) => HTMLElement;
  pickColor: (anchor: HTMLElement, value: string, onPick: (hex: string) => void) => void;
}

export interface CellOptions {
  // When typed text is handed back: as each key lands, or once the field is
  // left, for a pane whose every hand-back is a write to another file.
  commit?: "input" | "change";
  // A select shows the value it holds as it is — blank for none, one not
  // among its options marked as such — rather than its first option, for a
  // pane that must not show a value the file doesn't hold.
  asHeld?: boolean;
  // Text wraps over several lines, as a tall tile of a row's card has room
  // for.
  multiline?: boolean;
  // The value shows as content and builds its control only when a click or
  // Tab reaches it, for a listing whose every row would otherwise carry one.
  inPlace?: boolean;
}

interface CellContext {
  onChange: (value: string) => void;
  readOnly: boolean;
  controls: CellControls;
  options: CellOptions;
}

interface FieldControl {
  // Fills the locked value's element. A blank value shows none, so a locked
  // grid never invents a default: a select's first option is Edit's to fill
  // in.
  show(el: HTMLElement, field: FieldDefinition, value: string): void;
  cell(column: TableColumn, value: string, context: CellContext): HTMLElement;
  // How the value opens where it is drawn in place. Absent, the cell is its
  // control even there: a checkbox draws its own state, and a media or path
  // slot already shows its value as content.
  inPlace?(column: TableColumn, context: Pick<CellContext, "controls" | "options">): InPlaceOpening;
  // Whether a note's properties draw a key of the type with these controls.
  // Text keeps the Properties tab's own wrapping field, and a media or path
  // value is read from its Class's folder, which a note's properties don't
  // know.
  property: boolean;
}

function showText(el: HTMLElement, _field: FieldDefinition, value: string): void {
  el.textContent = value.trim();
}

// Its editor while values can be entered, its value as content otherwise.
function lockable(edit: FieldControl["cell"]): FieldControl["cell"] {
  return (column, value, context) =>
    context.readOnly ? createFieldValue(column, value) : edit(column, value, context);
}

function textInput(type: "text" | NumberStep, value: string, context: CellContext): HTMLInputElement {
  const input = type === "text" ? Object.assign(document.createElement("input"), { value }) : numberInput(value, type);
  input.classList.add("form-input", "form-input-quiet", "data-table-cell-text");
  input.addEventListener(context.options.commit ?? "input", () => context.onChange(input.value));
  return input;
}

// The browser's number field empties a value that isn't a number as it is
// filled, and the next keystroke would save over what it held: such a value
// is edited as the text it is.
const NUMBER = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;

// A whole number steps by one; a decimal takes any.
type NumberStep = "1" | "any";

function numberInput(value: string, step: NumberStep): HTMLInputElement {
  const input = document.createElement("input");
  input.type = value === "" || NUMBER.test(value) ? "number" : "text";
  if (input.type === "number") input.step = step;
  input.value = value;
  return input;
}

function selectField(column: TableColumn, value: string, asHeld: boolean | undefined): HTMLSelectElement {
  const select = document.createElement("select");
  const listed = column.options ?? [];
  if (asHeld && !listed.includes(value)) {
    const held = document.createElement("option");
    held.value = value;
    held.textContent = value ? `${value} · not an option` : "";
    select.appendChild(held);
  }
  for (const option of listed) {
    const optionEl = document.createElement("option");
    optionEl.value = option;
    optionEl.textContent = option;
    select.appendChild(optionEl);
  }
  select.value = value;
  return select;
}

const FIELD_CONTROLS: { readonly [Type in FieldValueType]: FieldControl } = {
  checkbox: {
    show(el, _field, value) {
      const checked = value === "true";
      const mark = document.createElement("span");
      mark.className = "data-table-value-check";
      mark.hidden = !checked;
      el.setAttribute("role", "img");
      el.setAttribute("aria-label", checked ? "Checked" : "Not checked");
      el.appendChild(mark);
    },
    cell: lockable((_column, value, { onChange }) => {
      const input = document.createElement("input");
      input.type = "checkbox";
      input.className = "data-table-cell-checkbox";
      input.checked = value === "true";
      input.addEventListener("change", () => onChange(input.checked ? "true" : "false"));
      return input;
    }),
    property: true,
  },
  color: {
    show(el, field, value) {
      const hex = normalizeHexColor(value);
      if (hex) el.appendChild(createColorChip(hex));
      else showText(el, field, value);
    },
    // An unrecognized value shows as "None" but is kept until a color is
    // picked: the format's lenient-preserve rule.
    cell: lockable((_column, value, { onChange, controls }) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "form-input form-input-quiet data-table-cell-color";
      let current = value;
      const chip = createColorChip(current);
      button.append(chip);
      button.addEventListener("click", () => {
        controls.pickColor(button, current, (hex) => {
          current = hex;
          paintColorChip(chip, hex);
          onChange(hex);
        });
      });
      return button;
    }),
    inPlace: (_column, { controls }) => ({ pick: controls.pickColor }),
    property: true,
  },
  date: dateControl("date"),
  datetime: dateControl("datetime"),
  integer: numberControl("1"),
  // Its items as a cell's text, joined by commas.
  list: {
    show: showText,
    cell: lockable((_column, value, context) => textInput("text", value, context)),
    inPlace: () => ({ over: (value) => Object.assign(document.createElement("input"), { value }) }),
    property: false,
  },
  // A media or path value is always its slot, which takes the lock itself.
  media: {
    show: showText,
    cell: (column, value, { onChange, readOnly, controls }) => controls.media(column, value, readOnly, onChange),
    property: false,
  },
  number: numberControl("any"),
  path: {
    show: showText,
    cell: (_column, value, { onChange, readOnly, controls }) => controls.path(value, readOnly, onChange),
    property: false,
  },
  score: {
    show(el, field, value) {
      if (scoreOf(value, field) === undefined) showText(el, field, value);
      else el.appendChild(createScoreControl({ field, value }));
    },
    cell: lockable((column, value, { onChange }) =>
      createScoreControl({ field: column, value, label: column.label, onChange }),
    ),
    inPlace: (column) => ({
      swap: (value, set) => createScoreControl({ field: column, value, label: column.label, onChange: set }),
    }),
    property: true,
  },
  select: {
    show: showText,
    cell: lockable((column, value, { onChange, options }) => {
      const select = selectField(column, value, options.asHeld);
      select.className = "form-input form-input-quiet data-table-cell-select";
      select.addEventListener("change", () => onChange(select.value));
      return select;
    }),
    inPlace: (column, { options }) => ({ over: (value) => selectField(column, value, options.asHeld) }),
    property: true,
  },
  // A one-line input strips a value's line breaks as it is filled, and the
  // next keystroke would save the value flattened: a value holding one gets
  // a field that keeps them, a line of it per line of the value.
  text: {
    show: showText,
    cell: lockable((_column, value, context) => {
      const lines = value.split(/\r\n|\r|\n/).length;
      if (!context.options.multiline && lines === 1) return textInput("text", value, context);
      const area = document.createElement("textarea");
      area.className = "form-input form-input-quiet data-table-cell-text";
      if (!context.options.multiline) area.rows = lines;
      area.value = value;
      area.addEventListener(context.options.commit ?? "input", () => context.onChange(area.value));
      return area;
    }),
    // Opened, a value takes its line breaks with it: Shift+Enter adds one.
    inPlace: () => ({
      over(value) {
        const area = document.createElement("textarea");
        area.rows = 1;
        area.value = value;
        return area;
      },
    }),
    property: false,
  },
};

function numberControl(step: NumberStep): FieldControl {
  return {
    show: showText,
    cell: lockable((_column, value, context) => textInput(step, value, context)),
    inPlace: () => ({ over: (value) => numberInput(value, step) }),
    property: true,
  };
}

function dateControl(kind: DateKind): FieldControl {
  return {
    show(el, _field, value) {
      const label = dateValueLabel(kind, value);
      el.textContent = label.text;
      el.dataset.tooltip = label.title;
    },
    cell: lockable((_column, value, { onChange }) => createDateField({ kind, value, onChange })),
    inPlace: () => ({ pick: (anchor, value, onPick) => openDateValuePicker(kind, anchor, value, onPick) }),
    property: true,
  };
}

/** The field a property is drawn with, of those its document's Classes or
 * its own block give it: one whose type draws in properties, while the
 * value is blank or one of its type's. Tags and the publication date keep
 * their own controls.
 *
 * A block's `textValues` are drawn as a Table cell's are: any text takes the
 * control, which keeps a value that isn't its type's, and a list never does. */
export function propertyField(
  fields: readonly TableColumn[] | undefined,
  key: string,
  value: unknown,
  textValues = false,
): TableColumn | undefined {
  if (isListFrontmatterKey(key) || key === PUBLICATION_DATE_KEY) return undefined;
  const field = fields?.find((each) => each.id === key);
  if (!field || !FIELD_CONTROLS[field.type].property) return undefined;
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) return field;
  if (textValues) return typeof value === "string" ? field : undefined;
  const read = cellValue(field, value);
  return read.fits && !read.items ? field : undefined;
}

/** A value as content, for the modes that lock values. Media is the
 * caller's: its read-only field is already a display. */
export function createFieldValue(field: FieldDefinition, value: string): HTMLElement {
  const el = document.createElement("span");
  el.className = "data-table-value";
  FIELD_CONTROLS[field.type].show(el, field, value);
  return el;
}

/** One cell, by its column's type: its editor, the value opening in place
 * where `inPlace` asks, or the value as content wherever values are locked.
 * A media or path cell is always its slot, which takes the lock itself. */
export function createCell(
  column: TableColumn,
  value: string,
  onChange: (value: string) => void,
  readOnly: boolean,
  controls: CellControls,
  options: CellOptions = {},
): HTMLElement {
  const control = FIELD_CONTROLS[column.type];
  const opening = options.inPlace && !readOnly ? control.inPlace?.(column, { controls, options }) : undefined;
  if (!opening) return control.cell(column, value, { onChange, readOnly, controls, options });
  return createInPlaceValue({
    type: column.type,
    value,
    label: column.label,
    show: (el, shown) => control.show(el, column, shown),
    opening,
    commit: options.commit ?? "input",
    onChange,
  });
}
