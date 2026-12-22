// A library's Properties: its folder on this computer, its name and
// description, which the space holds, then what Pragma may do there and what
// the assistant may. Built from Settings' own groups and rows, and saved as
// each change is made, as a Settings page saves: no Save button to forget.
import type { Access, AssistantAccess } from "../core/apiClient.ts";
import type { DialogService } from "../services/dialog.ts";
import type { ContextMenuService } from "../services/menus.ts";
import { el } from "./dom.ts";
import { flash } from "./flash.ts";
import { createInlineError } from "./inlineError.ts";
import type { ListItemTarget } from "./listItemMenu.ts";
import { wireChoicePicker } from "./picker.ts";

export type LibraryTarget = Extract<ListItemTarget, { kind: "library" }>;

// A library's description is one short line: Properties stops typing at this
// many characters, and the header's tooltip shows no more, so one written by
// hand past it is cut there, never in the file.
export const DESCRIPTION_LIMIT = 80;

/** What renaming a library leaves alone, said where Rename… asks for a name. */
export const NAME_NOTE = "The folder on disk keeps its name, and an empty name goes back to it.";

// Typed against the config's own unions, so a pick is narrowed by looking it
// up here, never by casting the picker's string.
const ACCESS_CHOICES: readonly { value: Access; label: string }[] = [
  { value: "read-only", label: "Read only" },
  { value: "read-write", label: "Read & write" },
];
const ASSISTANT_CHOICES: readonly { value: AssistantAccess; label: string }[] = [
  { value: "none", label: "None" },
  ...ACCESS_CHOICES,
];

const FAILED = "Failed to save the library's properties.";

export interface LibraryPropertiesDeps {
  dialog(): DialogService;
  contextMenu: ContextMenuService;
  setLibraryLabel(id: string, label: string): Promise<void>;
  setLibraryDescription(id: string, description: string): Promise<void>;
  setLibraryAccess(id: string, access: Access): Promise<void>;
  setLibraryAssistant(id: string, assistant: AssistantAccess): Promise<void>;
  // Re-reads the Libraries panel, whose rows carry what the next open shows.
  refresh(): Promise<void>;
  // Says why a save failed once the dialog is gone and can't show it.
  report(title: string, error: unknown): Promise<void>;
}

// Each dialog's fields need ids of their own for their labels, and dialogs stack.
let dialogCount = 0;

// A Settings row: what it is, and what it does when that needs saying.
function fieldRow(title: string, description?: string): HTMLDivElement {
  const text = el("div", "field-row-text");
  text.append(el("div", "field-row-title", title));
  if (description) text.append(el("div", "field-row-description", description));
  const row = el("div", "field-row");
  row.append(text);
  return row;
}

// A labelled text field, as Settings' forms draw one.
function textField(id: string, label: string, value: string, maxLength?: number) {
  const input = el("input", "form-input settings-input");
  input.id = id;
  input.autocomplete = "off";
  input.value = value;
  if (maxLength !== undefined) input.maxLength = maxLength;
  const name = el("label", undefined, label);
  name.htmlFor = id;
  const row = el("div", "settings-field");
  row.append(name, input);
  return { row, input };
}

// The last part of a folder's path, written with either separator.
function folderName(folder: string): string {
  return folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder;
}

/** Opens a library's Properties, and resolves once it has closed and every
 * change made in it is saved. `at` "assistant" lands on the assistant's access,
 * its picker focused and its row flashed, when the library has one here. */
export async function openLibraryProperties(
  deps: LibraryPropertiesDeps,
  target: LibraryTarget,
  at?: "assistant",
): Promise<void> {
  const ids = `library-properties-${++dialogCount}`;
  const located = target.path !== undefined;
  // What the server holds, as this dialog last saved or found it.
  const held = {
    label: target.label,
    description: target.description ?? "",
    access: target.access,
    assistant: target.assistant,
  };
  let open = true;
  let changed = false;
  let saving = Promise.resolve();
  let lateFailure: unknown;

  const title = el("span", undefined, `Properties: ${held.label}`);

  // Where a failed save says why: under the card holding the control.
  function failures(group: HTMLElement) {
    let shown: HTMLElement | undefined;
    return {
      show(error: unknown) {
        const note = createInlineError({ message: error instanceof Error && error.message ? error.message : FAILED });
        note.classList.add("settings-group-note");
        if (shown) shown.replaceWith(note);
        else group.append(note);
        shown = note;
      },
      clear() {
        shown?.remove();
        shown = undefined;
      },
    };
  }

  // Saves run one at a time, in the order made, so the save a field starts on
  // losing focus and the one closing starts never race. A failure puts the
  // control back; once the dialog is gone, it is reported instead.
  function save(write: () => Promise<boolean>, undo: () => void, shownIn: ReturnType<typeof failures>): Promise<void> {
    saving = saving.then(async () => {
      try {
        if (await write()) changed = true;
        shownIn.clear();
      } catch (error) {
        undo();
        if (open) shownIn.show(error);
        else lateFailure ??= error;
      }
    });
    return saving;
  }

  const name = textField(`${ids}-name`, "Name", held.label);
  const description = textField(`${ids}-description`, "Description", held.description, DESCRIPTION_LIMIT);
  const folder = fieldRow("Folder", target.missing && located ? "Not found right now." : undefined);
  folder.append(el("span", "field-row-value library-properties-folder", target.path ?? "Not located on this computer"));
  const spaceCard = el("div", "settings-card");
  spaceCard.append(folder, name.row, description.row);
  const spaceGroup = el("div", "settings-group");
  spaceGroup.append(spaceCard);
  const spaceFailures = failures(spaceGroup);

  // A blank name takes the folder's own, or the id where this computer has
  // none: spaceLibraries.ts names it so, and the title follows.
  const saveName = () =>
    save(
      async () => {
        const typed = name.input.value.trim();
        if (typed === held.label) {
          name.input.value = held.label;
          return false;
        }
        await deps.setLibraryLabel(target.id, typed);
        held.label = typed || (target.path === undefined ? target.id : folderName(target.path));
        if (name.input.value.trim() === typed) name.input.value = held.label;
        title.textContent = `Properties: ${held.label}`;
        return true;
      },
      () => {
        name.input.value = held.label;
      },
      spaceFailures,
    );
  const saveDescription = () =>
    save(
      async () => {
        const typed = description.input.value.trim();
        if (typed === held.description) {
          description.input.value = held.description;
          return false;
        }
        await deps.setLibraryDescription(target.id, typed);
        held.description = typed;
        return true;
      },
      () => {
        description.input.value = held.description;
      },
      spaceFailures,
    );
  for (const [field, commit] of [
    [name.input, saveName],
    [description.input, saveDescription],
  ] as const) {
    field.addEventListener("blur", () => void commit());
    field.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) void commit();
    });
  }

  const computerCard = el("div", "settings-card");
  const computerGroup = el("div", "settings-group");
  computerGroup.append(el("h3", "section-label settings-group-title", "Access"), computerCard);
  const computerFailures = failures(computerGroup);
  let landing: { row: HTMLElement; control: HTMLElement } | undefined;

  // What Pragma and the assistant may do need a folder on this computer, so a
  // library never located here shows neither; a missing one keeps both, since
  // what was set while the drive is unplugged holds once it is back.
  if (located) {
    const accessButton = el("button", "form-input settings-select");
    const assistantButton = el("button", "form-input settings-select");
    const accessPicker = wireChoicePicker(accessButton, [...ACCESS_CHOICES], {
      role: "You",
      contextMenu: deps.contextMenu,
      align: "end",
      pick: (value) => {
        const access = ACCESS_CHOICES.find((choice) => choice.value === value)?.value;
        if (access === undefined || access === held.access) return;
        const before = { ...held };
        held.access = access;
        // The server lowers a Read & write assistant with the library's access.
        if (access === "read-only" && held.assistant === "read-write") {
          held.assistant = "read-only";
          assistantPicker.show(held.assistant);
        }
        void save(
          async () => {
            await deps.setLibraryAccess(target.id, access);
            return true;
          },
          () => {
            held.access = before.access;
            held.assistant = before.assistant;
            accessPicker.show(held.access);
            assistantPicker.show(held.assistant);
          },
          computerFailures,
        );
      },
    });
    const assistantChoices = ASSISTANT_CHOICES.map((choice) =>
      choice.value === "read-write" ? { ...choice, disabled: () => held.access !== "read-write" } : choice,
    );
    const assistantPicker = wireChoicePicker(assistantButton, assistantChoices, {
      role: "Assistant",
      contextMenu: deps.contextMenu,
      align: "end",
      pick: (value) => {
        const assistant = ASSISTANT_CHOICES.find((choice) => choice.value === value)?.value;
        if (assistant === undefined || assistant === held.assistant) return;
        const before = held.assistant;
        held.assistant = assistant;
        void save(
          async () => {
            await deps.setLibraryAssistant(target.id, assistant);
            return true;
          },
          () => {
            held.assistant = before;
            assistantPicker.show(held.assistant);
          },
          computerFailures,
        );
      },
    });
    accessPicker.show(held.access);
    assistantPicker.show(held.assistant);
    // In a row's control box, which never shrinks, so a long description
    // wraps instead of narrowing the picker beside it.
    const control = (picker: HTMLButtonElement) => {
      const box = el("div", "field-row-control");
      box.append(picker);
      return box;
    };
    const access = fieldRow("You", "You and the Flows you run. This computer only.");
    access.append(control(accessButton));
    const assistant = fieldRow(
      "Assistant",
      "What the chat model can see or change in this library. Never more than your access.",
    );
    assistant.append(control(assistantButton));
    computerCard.append(access, assistant);
    if (at === "assistant") landing = { row: assistant, control: assistantButton };
  }

  const content = el("div", "dialog-body dialog-cards");
  content.append(spaceGroup);
  if (located) content.append(computerGroup);

  const handle = deps.dialog().open({
    title,
    icon: { glyph: "library" },
    content,
    className: "dialog-wide",
    ...(landing && { initialFocus: landing.control }),
    // Escape takes back what a field holds unsaved before it closes anything.
    onEscape: () => {
      for (const [field, saved] of [
        [name.input, held.label],
        [description.input, held.description],
      ] as const) {
        if (document.activeElement === field && field.value !== saved) {
          field.value = saved;
          return true;
        }
      }
      return false;
    },
  });
  if (landing) flash(landing.row);

  await handle.closed;
  open = false;
  // Closing saves what a field still holds, as leaving it would have.
  void saveName();
  void saveDescription();
  await saving;
  if (lateFailure !== undefined) await deps.report(title.textContent ?? "Properties", lateFailure);
  if (changed) await deps.refresh();
}
