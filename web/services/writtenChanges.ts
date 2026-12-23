// What a turn changed in the space, on one card with an Undo per file. The
// host made the changes and keeps the list, so a reopened thread draws the
// same card, its Undo still working.
import type { WrittenChange } from "../../src/protocol/api.ts";
import { el } from "../lib/dom.ts";
import { changeButton, changeNote, changeRow, createChangeCard, madeText } from "./changeCard.ts";

export interface WrittenChangesDeps {
  /** Takes back one change, once the user's own edits are saved. Answers with
   * where the turn's changes stand. */
  undo(operation: string): Promise<WrittenChange[]>;
  /** Shows a file or folder beside the tab on screen. */
  open(path: string, folder: boolean): void;
}

// A file the turn changed, its changes in the order they were made.
interface WrittenFile {
  path: string;
  changes: WrittenChange[];
}

function filesOf(changes: readonly WrittenChange[]): WrittenFile[] {
  const files = new Map<string, WrittenChange[]>();
  for (const change of changes) files.set(change.path, [...(files.get(change.path) ?? []), change]);
  return [...files].map(([path, changes]) => ({ path, changes }));
}

const standing = ({ changes }: WrittenFile) => changes.filter(({ state }) => state !== "undone");
const isUndone = (file: WrittenFile) => standing(file).length === 0;
const isUnsure = (file: WrittenFile) => standing(file).at(-1)?.state === "unsure";
const isCreated = ({ changes }: WrittenFile) => changes[0].created === true;
const isFolder = ({ changes }: WrittenFile) => changes[0].folder === true;
// Only an empty folder is taken back, so there is nothing in it for the Trash.
const goesToTrash = (file: WrittenFile) => isCreated(file) && !isFolder(file);
// The last change is the one the file holds, so it goes first.
const canUndo = (file: WrittenFile) => standing(file).at(-1)?.undo === true;

function saidOf(file: WrittenFile) {
  if (isUndone(file)) return { said: goesToTrash(file) ? "In the Trash" : "Undone", state: "declined" } as const;
  if (isUnsure(file)) return { said: "Check this file", state: "changed" } as const;
  return { said: isCreated(file) ? "Created" : "Edited", state: "applied" } as const;
}

export function createWrittenChanges(deps: WrittenChangesDeps, written: readonly WrittenChange[]): HTMLElement {
  const { element, head, list, footer } = createChangeCard();
  let files = filesOf(written);
  let busy = false;

  async function takeBack(file: WrittenFile): Promise<void> {
    for (const { operation, undo } of standing(file).reverse()) {
      if (!undo) return;
      files = filesOf(await deps.undo(operation));
    }
  }

  async function undo(some: readonly WrittenFile[]): Promise<void> {
    if (busy) return;
    busy = true;
    render();
    try {
      for (const file of [...some].reverse()) await takeBack(file);
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Couldn't undo the change.");
    } finally {
      busy = false;
      render();
    }
  }

  function row(file: WrittenFile): HTMLLIElement {
    const undone = isUndone(file);
    const button = changeButton(
      "chat-change-undo",
      goesToTrash(file) ? "Move to the Trash" : "Undo",
      () => void undo([file]),
    );
    button.disabled = busy;
    const item = changeRow({
      path: file.path,
      folder: isFolder(file),
      ...saidOf(file),
      open: {
        hint: "Show in the editor",
        disabled: undone && isCreated(file),
        run: () => deps.open(file.path, isFolder(file)),
      },
      actions: canUndo(file) ? [button] : [],
    });
    if (isUnsure(file)) {
      const cutOff = "Pragma stopped while changing this file, and it has changed since. The change may not be in it.";
      item.append(changeNote(cutOff, true));
    }
    return item;
  }

  function render(): void {
    const undoable = files.filter(canUndo);
    head.textContent = madeText(files.length, files.length, files.filter(isUndone).length);
    list.replaceChildren(...files.map(row));
    footer.hidden = undoable.length < 2;
    const all = el("button", "btn", files.some(isUndone) ? "Undo the rest" : "Undo all");
    all.type = "button";
    all.disabled = busy;
    all.addEventListener("click", () => void undo(undoable));
    footer.replaceChildren(...(footer.hidden ? [] : [all]));
  }

  render();
  return element;
}
