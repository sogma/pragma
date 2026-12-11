// A date or date-and-time cell, shared so a Table's, a Class's and a note's
// can't drift: the value as its viewer's local date (and time), on a button
// that opens a picker. Text, not the browser's own date control, because
// that control won't narrow to a card. A value its type can't read shows as
// the text it is and stays on disk until something is picked.
//
// A person's pick is written in clock time with no zone. A value naming a
// zone shows in local time and is kept as written until then.
import { dateTimeInstant, formatDateTime, parseDate, parseDateTime } from "../../src/protocol/types.ts";
import { openDatePicker } from "./datePicker.ts";
import { dateLabel, dateTimeLabel } from "./dateText.ts";
import { openFlyout } from "./flyout.ts";

export type DateKind = "date" | "datetime";

export interface DateFieldSpec {
  kind: DateKind;
  value: string;
  onChange: (value: string) => void;
}

const UNREAD = "Not a date Pragma can read, kept as written";

/** What a value reads as: its day or its moment in local time, or the text
 * it is with a title saying why. Blank reads as "". */
export function dateValueLabel(kind: DateKind, value: string): { text: string; title: string } {
  if (kind === "date") {
    const day = parseDate(value);
    if (day) return { text: dateLabel(new Date(day.year, day.month - 1, day.day)), title: "" };
  } else {
    const moment = parseDateTime(value);
    if (moment) return { text: dateTimeLabel(dateTimeInstant(moment)), title: "" };
  }
  const text = value.trim();
  return { text, title: text ? UNREAD : "" };
}

export function createDateField(spec: DateFieldSpec): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "form-input form-input-quiet data-table-cell-date";
  let value = spec.value;
  const sync = (): void => {
    const label = dateValueLabel(spec.kind, value);
    button.textContent = label.text || "None";
    button.classList.toggle("is-empty", !label.text);
    button.dataset.tooltip = label.title;
  };
  sync();
  button.addEventListener("click", () =>
    openDateValuePicker(spec.kind, button, value, (next) => {
      value = next;
      sync();
      spec.onChange(next);
    }),
  );
  return button;
}

/** The picker a kind of date opens beside `anchor`. */
export function openDateValuePicker(
  kind: DateKind,
  anchor: HTMLElement,
  value: string,
  onPick: (value: string) => void,
): void {
  if (kind === "date") openDatePicker({ anchor, value, onPick });
  else openDateTimePicker(anchor, value, onPick);
}

// A `datetime-local` control takes and gives clock time with no zone.
function localInputValue(date: Date): string {
  return formatDateTime(date).slice(0, 16);
}

/** The browser's date-and-time control, to the minute, with Now and Clear.
 * A change applies at once and leaves the picker open, since a date and its
 * time are set one part after the other; Now and Clear apply and close. */
function openDateTimePicker(anchor: HTMLElement, value: string, onPick: (value: string) => void): void {
  const popover = document.createElement("div");
  popover.className = "popover datetime-picker";
  popover.setAttribute("role", "dialog");
  popover.setAttribute("aria-label", "Choose a date and time");

  const input = document.createElement("input");
  input.type = "datetime-local";
  input.className = "form-input popover-input";
  const moment = parseDateTime(value);
  if (moment) input.value = localInputValue(dateTimeInstant(moment));
  // `change`, not `input`: the control reports "" while a part is half
  // typed, which would blank the stored value mid-edit.
  input.addEventListener("change", () => {
    const picked = new Date(input.value);
    if (input.value && !Number.isNaN(picked.getTime())) onPick(formatDateTime(picked));
  });

  const action = (label: string, next: () => string): HTMLButtonElement => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "action-button";
    button.textContent = label;
    button.addEventListener("click", () => {
      onPick(next());
      flyout.close();
    });
    return button;
  };
  const actions = document.createElement("div");
  actions.className = "datetime-picker-actions";
  actions.append(
    action("Now", () => formatDateTime(new Date())),
    action("Clear", () => ""),
  );

  popover.append(input, actions);
  const flyout = openFlyout(anchor, popover);
  input.focus();
}
