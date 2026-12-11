// A Select or List property's suggestions: its declared options, then the
// values other notes its type covers use, each with how many use it,
// narrowed by what's typed. A suggestion, never a rule: a value the list
// doesn't hold is still set.
//
// The input's own keydown takes the list's keys, as a tag input's does.
import { createSuggestionList, type SuggestionRow } from "./suggestionList.ts";

export interface ValueSuggestion {
  value: string;
  // How many notes use it; absent for a declared option none uses.
  count?: number;
}

export interface ValueSuggestionsSpec {
  label: string;
  // The values to offer, in the order offered, drawn at once while `read`
  // refreshes them.
  values(): readonly ValueSuggestion[];
  read?(): Promise<void>;
  // Values the property already holds, which the list leaves out.
  applied?(): readonly string[];
  // A Select's value, checked in the list and highlighted until something
  // is typed.
  current?(): string | undefined;
  onPick(value: string): void;
}

export interface ValueSuggestions {
  // The highlighted suggestion, which Enter takes in place of the typed text.
  highlighted(): string | undefined;
  close(): void;
}

export function attachValueSuggestions(input: HTMLInputElement, spec: ValueSuggestionsSpec): ValueSuggestions {
  let matches: ValueSuggestion[] = [];
  // A Select's field holds its value when focused: the list narrows only
  // once something is typed, or it would offer that value alone.
  let typed = false;
  const list = createSuggestionList(input, {
    id: "value-suggestions",
    label: spec.label,
    className: "value-suggestions",
    onClose: () => {
      matches = [];
    },
  });

  // Enter takes the first match unasked only when it begins with what's
  // typed: a new value that sits inside a known one must still go in as
  // typed.
  function show(): void {
    const query = typed ? input.value.trim().toLowerCase() : "";
    const skip = new Set(spec.applied?.() ?? []);
    matches = spec.values().filter((each) => !skip.has(each.value) && each.value.toLowerCase().includes(query));
    // A field cleared by hand starts on no row, so Enter clears the value.
    const held = spec.current?.();
    const active = !typed
      ? matches.findIndex((each) => each.value === held)
      : query && matches[0]?.value.toLowerCase().startsWith(query)
        ? 0
        : -1;
    list.show(
      matches.map((each) => option(each, each.value === held)),
      active,
    );
  }

  function option(suggestion: ValueSuggestion, checked: boolean): SuggestionRow {
    return {
      fill: (row) => {
        const name = document.createElement("span");
        name.className = "value-suggestion-name";
        name.textContent = suggestion.value;
        row.append(name);
        if (suggestion.count) {
          const badge = document.createElement("span");
          badge.className = "count-badge";
          const digits = document.createElement("span");
          digits.textContent = String(suggestion.count);
          badge.append(digits);
          badge.setAttribute("aria-label", `${suggestion.count} in use`);
          row.append(badge);
        }
        if (checked) {
          row.setAttribute("aria-checked", "true");
          const check = document.createElement("span");
          check.className = "menu-item-check";
          check.setAttribute("aria-hidden", "true");
          row.append(check);
        }
      },
      pick: () => spec.onPick(suggestion.value),
    };
  }

  input.addEventListener("focus", () => {
    typed = false;
    show();
    void spec.read?.().then(() => {
      if (list.isShowing() && input.isConnected) show();
    });
  });
  input.addEventListener("input", () => {
    typed = true;
    show();
  });
  input.addEventListener("blur", list.close);
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (!list.isOpen()) {
      if (event.key === "ArrowDown") show();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      // -1 is the typed text itself, a stop between the last row and the first.
      const stops = matches.length + 1;
      list.highlight(((list.active() + 1 + (event.key === "ArrowDown" ? 1 : -1) + stops) % stops) - 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      list.close();
    }
  });

  return { highlighted: () => matches[list.active()]?.value, close: list.close };
}

/** A Select's suggestions: its declared options in their order, then the
 * values in use the options leave out, in name order. */
export function selectSuggestions(
  options: readonly string[],
  inUse: readonly { value: string; count: number }[],
): ValueSuggestion[] {
  const counts = new Map(inUse.map(({ value, count }) => [value, count]));
  const others = inUse.filter(({ value }) => !options.includes(value)).sort((a, b) => a.value.localeCompare(b.value));
  return [...options.map((value) => ({ value, count: counts.get(value) })), ...others];
}
