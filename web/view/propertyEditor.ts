// Properties as editable rows, one per key: a note's frontmatter or an HTML
// kind's metadata block.
import { frontmatterValue } from "../../src/protocol/class.ts";
import {
  isListFrontmatterKey,
  PUBLICATION_DATE_KEY,
  pastedProperties,
  propertiesYaml,
} from "../../src/protocol/frontmatter.ts";
import { illegalTagNameReason, sameTag, tagNameOf, tagsOf } from "../../src/protocol/tags.ts";
import type { TableColumn } from "../../src/protocol/types.ts";
import { coerceScalarPropertyValue } from "../core/documentContent.ts";
import { openColorPicker } from "../lib/colorPicker.ts";
import { openDatePicker, parseDatePrefix } from "../lib/datePicker.ts";
import { type CellControls, createCell, propertyField } from "../lib/fieldValue.ts";
import { carryFrom } from "../lib/listCarry.ts";
import { propertyIcon } from "../lib/propertyIcon.ts";
import { type PropertyTypePlace, propertyTypeItems } from "../lib/propertyKeyMenu.ts";
import { createPill, createTagPill, paintTagPills } from "../lib/tagPill.ts";
import { attachTagSuggestions, type TagSource } from "../lib/tagSuggestions.ts";
import { attachValueSuggestions, selectSuggestions, type ValueSuggestions } from "../lib/valueSuggestions.ts";
import { createWrappingField } from "../lib/wrappingField.ts";
import type { DialogService } from "../services/dialog.ts";
import type { ContextMenuService, MenuItem } from "../services/menus.ts";

export interface PropertyEditorOptions {
  onStructuralChange?: () => void;
  // Draws the menu a removable row's icon opens.
  contextMenu: ContextMenuService;
  // The space's tag vocabulary: a `tags` row's pills take their tag's color
  // and its add-tag input suggests tags. Absent, both stay plain.
  tags?: TagSource;
  // The document's path, for the `pragma` key's scope mark.
  path?: string;
  // A metadata block holds only text, so a typed `3` stays the text it is
  // rather than becoming a number the file can't store.
  textValues?: boolean;
  // Keys Pragma sets itself, as a Table's dates: shown as facts, never
  // edited, renamed or removed, and no other property may take their names.
  readOnlyKeys?: readonly string[];
  // The context a scope's AGENTS.md opens: the card its `pragma` row shows
  // under it, read-only, and the Context dialog its menu opens. A context's
  // settings are edited only there, so that row has no field of its own,
  // whose text would flatten the block into a string.
  context?: { card(data: Record<string, unknown>): HTMLElement | undefined; open(): void };
  // The types the document's context gives its properties, which a key's
  // menu sets: a key one types is drawn with that type's control and saved
  // as the type stores it, in a block as text.
  types?: PropertyTypePlace;
  // Asks for a type's settings, such as a select's options.
  dialog?: DialogService;
  // Hear a key renamed or removed, for a caller keeping something by key;
  // each runs before the change is reported.
  onKeyRenamed?(from: string, to: string): void;
  onKeyRemoved?(key: string): void;
}

// What a typed property's controls need from above `lib/`: the color picker
// alone, since a media or path field is never drawn here.
const CELL_CONTROLS: CellControls = {
  media: () => document.createElement("span"),
  path: () => document.createElement("span"),
  pickColor: (anchor, value, onPick) => openColorPicker({ anchor, value, onPick }),
};

// Generic key/value + tag-pill property editor, shared by a document's
// properties section and an HTML kind's metadata block. It keeps no state
// beyond closures over `container`/`data`, so a fresh instance per render
// has nothing to go stale.
//
// `data` is mutated in place, never reassigned — a rename clears and
// re-assigns it — so a caller can hold one reference across renders.
// `onChange` fires after every mutation; `onStructuralChange` only after an
// add or delete, for callers watching the zero-properties boundary.
export function createPropertyEditor(
  container: HTMLElement,
  data: Record<string, unknown>,
  onChange: () => void,
  {
    onStructuralChange,
    contextMenu,
    tags,
    path,
    textValues,
    readOnlyKeys,
    context,
    types,
    dialog,
    onKeyRenamed,
    onKeyRemoved,
  }: PropertyEditorOptions,
): { render: () => void; addProperty: () => HTMLElement | undefined } {
  const fieldsNow = (): readonly TableColumn[] => types?.fields() ?? [];

  // Refills `data` in place, in the entries' order, rather than pointing it
  // at a fresh object, so a caller's own reference to it stays valid.
  function refill(entries: [string, unknown][]): void {
    for (const key of Object.keys(data)) delete data[key];
    Object.assign(data, Object.fromEntries(entries));
  }

  // Rebuilds just one row's value cell in place, for a chip add/remove, so
  // typing several tags in a row (Enter, Enter, Enter) doesn't lose the
  // add-tag input's focus to a full rebuild on each Enter. Structural edits
  // (add/delete/rename a property) take the full rebuild, since they move
  // focus somewhere new anyway.
  function refreshRowValue(key: string, focusAddInput: boolean): void {
    const row = container.querySelector<HTMLElement>(`.property-editor-row[data-key="${CSS.escape(key)}"]`);
    const oldCell = row?.querySelector<HTMLElement>(".property-editor-value");
    if (!row || !oldCell) return;
    const newCell = buildValueCell(key);
    oldCell.replaceWith(newCell);
    if (focusAddInput) newCell.querySelector<HTMLInputElement>(".property-editor-tag-input")?.focus();
  }

  // A value is saved with its type as it is typed, so a `3` turns the row's
  // icon from text to number without waiting for a rebuild.
  function refreshRowIcon(key: string): void {
    container
      .querySelector(`.property-editor-row[data-key="${CSS.escape(key)}"] .property-icon`)
      ?.replaceWith(propertyIcon(key, data, path, propertyField(fieldsNow(), key, data[key], textValues)));
  }

  // A property's value cell, keyed off the value's *shape* — an array
  // renders as pills + an add-tag input, anything else a text field —
  // the rule markdownRender.ts follows too, since frontmatter parsing is
  // deliberately schema-less.
  //
  // The exception is a recognized list key (`tags`): it gets the list UI
  // before it holds a YAML sequence, so a fresh `tags` property isn't a text
  // box the user must hand-edit the file to escape.
  function buildValueCell(key: string): HTMLElement {
    const cell = document.createElement("div");
    cell.className = "property-editor-value";

    // Migrate a `tags`-style key that's holding a non-empty scalar (e.g. a
    // hand-written `tags: poetry`) to a one-item array, and persist the
    // fix. An empty/absent one is left as-is — the add-tag input below
    // creates the array on the first tag, so an untouched `tags` property
    // never writes an empty `tags: []` back to the file.
    if (isListFrontmatterKey(key) && !Array.isArray(data[key])) {
      const scalar = data[key];
      if (scalar !== null && scalar !== undefined && String(scalar).trim() !== "") {
        data[key] = [typeof scalar === "object" ? JSON.stringify(scalar) : String(scalar)];
        onChange();
      }
    }

    const value = data[key];
    const typedField = fieldsNow().find((each) => each.id === key);
    const isBlank = value === null || value === undefined || (typeof value === "string" && value.trim() === "");
    const listTyped = typedField?.type === "list" && (Array.isArray(value) || isBlank);
    if (Array.isArray(value) || isListFrontmatterKey(key) || listTyped) {
      const items = Array.isArray(value) ? value : [];
      for (const item of items) {
        const pill = key === "tags" ? createTagPill(String(item), tags?.known()) : createPill(String(item));
        pill.classList.add("property-editor-pill");

        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "property-editor-pill-remove";
        remove.dataset.tooltip = "Remove";
        remove.setAttribute("aria-label", `Remove ${String(item)}`);
        remove.addEventListener("click", () => {
          const current = data[key];
          if (!Array.isArray(current)) return;
          current.splice(current.indexOf(item), 1);
          onChange();
          refreshRowValue(key, false);
        });
        pill.appendChild(remove);
        cell.appendChild(pill);
      }

      const addInput = document.createElement("input");
      addInput.type = "text";
      addInput.className = "form-input form-input-quiet property-editor-tag-input";
      addInput.placeholder = "Add…";
      const add = (item: string, refocus = true): void => {
        // Create the array here rather than up front, so a recognized
        // `tags` key that was never actually given a tag doesn't leave an
        // empty `tags: []` in the frontmatter (see the value cell's note).
        const existing = data[key];
        const current: unknown[] = Array.isArray(existing) ? existing : [];
        data[key] = current;
        // A tag applied in another case, or with its `#`, is applied: one
        // tag, two spellings.
        const applied = key === "tags" ? tagsOf(current).some((each) => sameTag(each, item)) : current.includes(item);
        if (!applied) current.push(item);
        onChange();
        refreshRowValue(key, refocus);
      };
      const suggestions =
        key === "tags" && tags
          ? attachTagSuggestions(addInput, { source: tags, applied: () => tagsOf(items), onPick: add })
          : typedField?.type === "list"
            ? inUseSuggestions(addInput, key, () => items.map(String), add)
            : undefined;
      // A tag goes in by its name, `#` aside. One that names no tag is
      // refused and stays in the field to fix.
      const addTyped = (item: string, refocus: boolean): void => {
        const name = key === "tags" ? tagNameOf(item) : item;
        if (name === undefined) window.alert(illegalTagNameReason(item));
        else add(name, refocus);
      };
      addInput.addEventListener("keydown", (event) => {
        if (event.key === "Backspace" && addInput.value === "" && items.length > 0) {
          event.preventDefault();
          const current = data[key];
          if (Array.isArray(current)) current.pop();
          onChange();
          refreshRowValue(key, true);
          return;
        }
        if (event.key !== "Enter" && event.key !== ",") return;
        event.preventDefault();
        const item = suggestions?.highlighted() ?? addInput.value.trim();
        if (item) addTyped(item, true);
      });
      // Leaving the field adds what is typed, as Enter would add the text.
      addInput.addEventListener("blur", () => {
        const item = addInput.value.trim();
        if (item && addInput.isConnected) addTyped(item, false);
      });
      cell.appendChild(addInput);
      return cell;
    }

    if (typedField?.type === "select" && (isBlank || typeof value === "string")) {
      cell.classList.add("property-editor-typed");
      cell.appendChild(selectValueField(key, typedField, isBlank ? "" : String(value).trim()));
      return cell;
    }

    // Cleared, it keeps its row: blank, as a property just added is.
    const typed = propertyField(fieldsNow(), key, value, textValues);
    if (typed) {
      const text = value === null || value === undefined ? "" : String(value).trim();
      const save = (next: string): void => {
        data[key] = textValues ? next : (frontmatterValue(typed, next) ?? "");
        onChange();
        refreshRowIcon(key);
      };
      cell.classList.add("property-editor-typed");
      cell.appendChild(createCell(typed, text, save, false, CELL_CONTROLS, { asHeld: true }));
      return cell;
    }

    const shown =
      value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    if (key === PUBLICATION_DATE_KEY) {
      const input = document.createElement("input");
      input.type = "text";
      input.className = "form-input form-input-quiet property-editor-value-input";
      input.value = shown;
      appendDatePicker(cell, input, key);
      return cell;
    }
    // Saved as it is typed, like the note's body, so nothing typed waits on
    // the field losing focus before the note reloads or closes. Text shown
    // back as it first was keeps the value it was, so Escape restores a
    // number, an object or a multi-line string exactly.
    const field = createWrappingField({
      value: shown,
      label: key,
      saves: "typing",
      save: (text) => {
        data[key] = text === shown ? value : textValues ? text : coerceScalarPropertyValue(text);
        onChange();
        refreshRowIcon(key);
      },
    });
    cell.appendChild(field);
    return cell;
  }

  // A removable row's icon is its menu button: a click, a right-click or the
  // keyboard opens the menu under it. Remove lives there, two clicks away,
  // since nothing undoes it. The icon is also what the property is dragged by,
  // and Alt+Up and Alt+Down move it, as Alt+arrows move an App mode tile.
  function buildIcon(key: string): HTMLElement {
    const icon = propertyIcon(key, data, path, propertyField(fieldsNow(), key, data[key], textValues));
    if (readOnlyKeys?.includes(key)) return icon;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "icon-button property-menu-button";
    button.dataset.tooltip = "Property options";
    button.setAttribute("aria-label", `Property options for ${key}`);
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");
    button.append(icon);
    const remove: MenuItem = {
      label: "Remove",
      glyph: "var(--icon-trash)",
      danger: true,
      group: "remove",
      run: () => removeProperty(key),
    };
    const clipboard: MenuItem[] = [
      { label: "Copy", glyph: "var(--icon-copy)", group: "clipboard", run: () => copyProperty(key) },
      { label: "Paste", glyph: "var(--icon-clipboard)", group: "clipboard", run: () => pasteProperties() },
    ];
    const open = (): void =>
      contextMenu.open({
        anchor: button,
        ariaLabel: "Property options",
        items:
          key === "pragma" && context
            ? [{ label: "Context…", group: "context", run: () => context.open() }, ...clipboard, remove]
            : [...(types && dialog ? propertyTypeItems(key, types, dialog) : []), ...clipboard, remove],
      });
    button.addEventListener("click", () => {
      if (contextMenu.isOpen(button)) contextMenu.close();
      else open();
    });
    button.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      open();
    });
    button.addEventListener("pointerdown", (event) => {
      if (event.button === 0) dragFrom(button, key, event);
    });
    button.addEventListener("keydown", (event) => {
      const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
      if (!step || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      moveProperty(key, Object.keys(data).indexOf(key) + step);
    });
    return button;
  }

  // A press that travels past the threshold carries the property's row, and
  // the list scrolls near its edges.
  function dragFrom(button: HTMLElement, key: string, down: PointerEvent): void {
    const form = button.closest<HTMLElement>(".property-editor");
    const row = button.closest<HTMLElement>(".property-editor-row");
    if (!form || !row) return;
    carryFrom(down, {
      list: form,
      items: [...form.querySelectorAll<HTMLElement>(":scope > .property-editor-row")],
      item: row,
      scroller: scrollParent(form),
      onDrop: (to) => moveProperty(key, to),
      landed: () => form.querySelector<HTMLElement>(`.property-editor-row[data-key="${CSS.escape(key)}"]`),
    });
  }

  // Moves `key` to place `to` among the keys and saves. Focus goes back to
  // its icon, which the rebuild replaces.
  function moveProperty(key: string, to: number): void {
    const keys = Object.keys(data);
    const from = keys.indexOf(key);
    if (from === -1 || to === from || to < 0 || to >= keys.length) return;
    keys.splice(to, 0, ...keys.splice(from, 1));
    refill(keys.map((each) => [each, data[each]]));
    onChange();
    render();
    container
      .querySelector<HTMLElement>(`.property-editor-row[data-key="${CSS.escape(key)}"] .property-menu-button`)
      ?.focus();
  }

  // Focus moves to the row that takes the removed one's place, or to Add
  // property: the rebuild takes the menu's button with it, which would drop
  // focus back to the top of the page.
  function removeProperty(key: string): void {
    const index = Object.keys(data).indexOf(key);
    delete data[key];
    onKeyRemoved?.(key);
    onChange();
    onStructuralChange?.();
    render();
    const buttons = container.querySelectorAll<HTMLElement>(".property-menu-button");
    (buttons[index] ?? buttons[index - 1] ?? container.querySelector<HTMLElement>(".data-table-add-row"))?.focus();
  }

  // A list's or a select's suggestions: a select's options, then the values
  // the notes its type covers use, read when the field is focused.
  function inUseSuggestions(
    input: HTMLInputElement,
    key: string,
    applied: () => readonly string[],
    onPick: (value: string) => void,
    options: readonly string[] = [],
    current?: () => string,
  ): ValueSuggestions {
    let inUse: readonly { value: string; count: number }[] = [];
    return attachValueSuggestions(input, {
      label: key,
      values: () => selectSuggestions(options, inUse),
      read: async () => {
        inUse = (await types?.valuesInUse?.(key).catch(() => [])) ?? [];
      },
      applied,
      current,
      onPick,
    });
  }

  // A select's value: at rest its pill and a chevron, a click turning it
  // into a field that opens the whole list. Enter takes the highlighted
  // suggestion, else the text, and leaving the field sets what is typed. A
  // value no option names writes only this note.
  //
  // Swapping the field out blurs it in some engines, so a leave already
  // under way ignores the blur it causes.
  function selectValueField(key: string, field: TableColumn, held: string): HTMLElement {
    const box = document.createElement("div");
    box.className = "property-editor-select";
    let saved = held;

    const rest = (): HTMLButtonElement => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "form-input form-input-quiet property-editor-select-rest";
      button.setAttribute("aria-haspopup", "listbox");
      const shown = saved ? createPill(saved) : document.createElement("span");
      if (saved) shown.classList.add("property-editor-pill");
      else {
        shown.className = "property-editor-select-empty";
        shown.textContent = "Empty";
      }
      const chevron = document.createElement("span");
      chevron.className = "picker-chevron";
      chevron.setAttribute("aria-hidden", "true");
      button.append(shown, chevron);
      button.addEventListener("click", edit);
      button.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        edit();
      });
      return button;
    };

    function edit(): void {
      const input = document.createElement("input");
      input.type = "text";
      input.className = "form-input form-input-quiet property-editor-select-input";
      input.value = saved;
      input.placeholder = "Empty";
      input.setAttribute("aria-label", key);
      let leaving = false;
      const leave = (next: string, refocus: boolean): void => {
        if (leaving) return;
        leaving = true;
        suggestions.close();
        if (next !== saved) {
          saved = next;
          data[key] = textValues ? next : (frontmatterValue(field, next) ?? "");
          onChange();
          refreshRowIcon(key);
        }
        const button = rest();
        box.replaceChildren(button);
        if (refocus) button.focus();
      };
      const suggestions = inUseSuggestions(
        input,
        key,
        () => [],
        (value) => leave(value, true),
        field.options ?? [],
        () => saved,
      );
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          leave(suggestions.highlighted() ?? input.value.trim(), true);
        } else if (event.key === "Escape") {
          leave(saved, true);
        }
      });
      input.addEventListener("blur", () => leave(input.value.trim(), false));
      box.replaceChildren(input);
      input.focus();
      input.select();
    }

    box.append(rest());
    return box;
  }

  // The property as YAML text, which any app reads.
  function copyProperty(key: string): void {
    navigator.clipboard.writeText(propertiesYaml({ [key]: data[key] })).catch(() => undefined);
  }

  // The clipboard's properties, as YAML text from any app, merged in: a key
  // the document has takes the pasted value in its place, a new one goes at
  // the end. A key Pragma sets itself is left as it is.
  function pasteProperties(): void {
    navigator.clipboard.readText().then(
      (text) => {
        const pasted = pastedProperties(text);
        if (!pasted) {
          window.alert("The clipboard holds no properties. Copy one, or YAML such as status: draft.");
          return;
        }
        for (const [key, value] of Object.entries(pasted)) {
          if (readOnlyKeys?.includes(key)) continue;
          data[key] = textValues && !Array.isArray(value) && value !== null ? String(value) : value;
        }
        onChange();
        onStructuralChange?.();
        render();
      },
      () => window.alert("Pragma can't read the clipboard here."),
    );
  }

  // The publication date keeps its text input, so a full timestamp stays
  // editable by hand, and adds a calendar button beside it. The value is
  // always kept a string: coerced, a bare year would become a number. A pick
  // replaces only the leading date, so a timestamp keeps its time and offset.
  function appendDatePicker(cell: HTMLElement, input: HTMLInputElement, key: string): void {
    input.placeholder = "YYYY-MM-DD";
    input.addEventListener("input", () => {
      data[key] = input.value;
      onChange();
    });

    const button = document.createElement("button");
    button.type = "button";
    button.className = "icon-button property-editor-date-button";
    button.setAttribute("aria-label", "Pick a date");
    button.addEventListener("click", () =>
      openDatePicker({
        anchor: button,
        value: input.value,
        onPick: (picked) => {
          const rest = parseDatePrefix(input.value) && picked ? input.value.trim().slice(10) : "";
          input.value = picked + rest;
          data[key] = input.value;
          onChange();
        },
      }),
    );
    cell.append(input, button);
  }

  // One property's row: its icon, which opens its menu, its renamable key,
  // and its value cell — the properties-panel counterpart to a table row,
  // with an extra editable key column a table's fixed columns don't need.
  function buildRow(key: string): HTMLElement {
    const row = document.createElement("div");
    row.className = "property-editor-row";
    row.dataset.key = key;

    const keyCell = document.createElement("span");
    keyCell.className = "property-editor-key-cell";
    keyCell.appendChild(buildIcon(key));
    row.appendChild(keyCell);

    const readOnly = readOnlyKeys?.includes(key) ?? false;

    if (readOnly) {
      const keyLabel = document.createElement("span");
      keyLabel.className = "property-editor-key property-editor-key-fixed";
      keyLabel.textContent = key;
      keyCell.appendChild(keyLabel);
    } else {
      const keyInput = document.createElement("input");
      keyInput.type = "text";
      keyInput.className = "form-input form-input-quiet property-editor-key";
      keyInput.dataset.tooltipOverflow = "";
      keyInput.value = key;
      keyInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") keyInput.blur();
      });
      keyInput.addEventListener("blur", () => {
        const nextKey = keyInput.value.trim();
        if (!nextKey || nextKey === key || nextKey in data || readOnlyKeys?.includes(nextKey)) {
          keyInput.value = key;
          return;
        }
        // Rebuilt rather than delete-then-set, which would move the renamed
        // property to the end.
        refill(Object.entries(data).map(([each, value]) => [each === key ? nextKey : each, value]));
        onKeyRenamed?.(key, nextKey);
        onChange();
        render();
      });
      keyCell.appendChild(keyInput);
    }

    row.appendChild(
      readOnly ? buildReadOnlyValue(key) : key === "pragma" && context ? emptyValue() : buildValueCell(key),
    );
    return row;
  }

  function emptyValue(): HTMLElement {
    const cell = document.createElement("div");
    cell.className = "property-editor-value";
    return cell;
  }

  function buildReadOnlyValue(key: string): HTMLElement {
    const cell = document.createElement("div");
    cell.className = "property-editor-value";
    const text = document.createElement("span");
    text.className = "property-editor-value-readonly";
    text.dataset.tooltipOverflow = "";
    const value = data[key];
    text.textContent = Array.isArray(value) ? value.join(", ") : String(value ?? "");
    cell.appendChild(text);
    return cell;
  }

  // Adds a new blank property (key "property", "property 2", ... on
  // collision) and focuses its key input for immediate renaming. Shared by
  // the "+ Add property" button below and the document pane's "Add property"
  // command, which flashes the row handed back: the button sits beside it.
  function addProperty(): HTMLElement | undefined {
    let key = "property";
    let suffix = 1;
    while (key in data) key = `property ${++suffix}`;
    data[key] = "";
    onChange();
    onStructuralChange?.();
    render();
    const row = container.querySelector<HTMLElement>(`.property-editor-row[data-key="${CSS.escape(key)}"]`);
    const keyInput = row?.querySelector<HTMLInputElement>(".property-editor-key");
    keyInput?.focus();
    keyInput?.select();
    return row ?? undefined;
  }

  // Renders `container` from `data`. Called on open/reload/tab-restore and
  // after every structural edit (add/delete a property, rename a key); a pill
  // add/remove or a scalar value's keystroke updates the DOM in place
  // instead, rather than tearing down every row on each keystroke.
  function render(): void {
    const form = document.createElement("div");
    form.className = "property-editor";

    for (const key of Object.keys(data)) {
      form.appendChild(buildRow(key));
      const card = key === "pragma" ? context?.card(data) : undefined;
      if (card) form.appendChild(card);
    }

    const addButton = document.createElement("button");
    addButton.type = "button";
    addButton.className = "action-button data-table-add-row";
    addButton.textContent = "+ Add property";
    addButton.addEventListener("click", addProperty);
    form.appendChild(addButton);

    container.replaceChildren(form);
    // Painted again once the vocabulary is read afresh, so a color changed
    // under Tags shows on the next render.
    if (tags) paintTagPills(container, tags);
  }

  return { render, addProperty };
}

// The nearest ancestor that scrolls, which a drag scrolls near its edges.
function scrollParent(from: HTMLElement): HTMLElement | undefined {
  for (let el = from.parentElement; el; el = el.parentElement) {
    if (/auto|scroll|overlay/.test(getComputedStyle(el).overflowY)) return el;
  }
  return undefined;
}
