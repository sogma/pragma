/** Opens a value a listing draws in place, as a click does, and hands back
 * the editor it lays over itself, or what a swapped-in control focused. */
export function openValue<Editor extends HTMLElement = HTMLInputElement>(value: Element | null | undefined): Editor {
  if (!(value instanceof HTMLElement) || !value.matches(".data-table-value.is-settable"))
    throw new Error("no value drawn in place here");
  value.click();
  const editor = value.querySelector(".data-table-value-editor") ?? value.querySelector(":focus") ?? value;
  return editor as Editor;
}

/** Types into an open editor and leaves it, as Tab away would: a "change"
 * pane takes the text then, an "input" one as each key lands. */
export function typeInto(editor: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  editor.value = text;
  editor.dispatchEvent(new Event("input", { bubbles: true }));
  editor.dispatchEvent(new Event("blur"));
}
