// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TableColumn } from "../../../src/protocol/types.ts";
import { type CellControls, type CellOptions, createCell } from "../../../web/lib/fieldValue.ts";

afterEach(() => {
  document.body.replaceChildren();
});

const column = (type: TableColumn["type"], extra: Partial<TableColumn> = {}): TableColumn => ({
  id: type,
  type,
  label: `My ${type}`,
  ...extra,
});

const controls = (): CellControls => ({
  media: vi.fn(() => document.createElement("figure")),
  path: vi.fn(() => document.createElement("a")),
  pickColor: vi.fn(),
});

// A cell drawn in place, in the page so focus moves as it does there.
function cell(
  of: TableColumn,
  value: string,
  options: CellOptions = {},
  given = controls(),
): { shown: HTMLElement; onChange: ReturnType<typeof vi.fn>; given: CellControls } {
  const onChange = vi.fn();
  const shown = createCell(of, value, onChange, false, given, { inPlace: true, ...options });
  document.body.append(shown);
  return { shown, onChange, given };
}

const editorIn = (shown: HTMLElement) => shown.querySelector<HTMLTextAreaElement>(".data-table-value-editor");
const key = (target: Element, name: string, init: KeyboardEventInit = {}) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }));

describe("a value drawn in place", () => {
  it("shows its value as content, with no control until it is used", () => {
    const { shown } = cell(column("text"), "  A locked door  ");
    expect(shown.matches(".data-table-value.is-settable")).toBe(true);
    expect(shown.textContent).toBe("A locked door");
    expect(shown.tabIndex).toBe(0);
    expect(shown.querySelector("input, textarea, select, button")).toBeNull();
  });

  it("opens an editor over itself on a click, hands back each key, and Enter keeps the edit", () => {
    const { shown, onChange } = cell(column("text"), "Widget");
    shown.click();
    const editor = editorIn(shown);
    expect(editor?.value).toBe("Widget");
    expect(editor?.getAttribute("aria-label")).toBe("My text");
    expect(document.activeElement).toBe(editor);
    expect(shown.tabIndex).toBe(-1);
    if (!editor) return;
    editor.value = "Gadget";
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith("Gadget");
    key(editor, "Enter");
    expect(editorIn(shown)).toBeNull();
    expect(shown.textContent).toBe("Gadget");
    expect(document.activeElement).toBe(shown);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("takes an edit back on Escape, handing back the value it opened with", () => {
    const { shown, onChange } = cell(column("text"), "Widget");
    shown.click();
    const editor = editorIn(shown);
    if (!editor) throw new Error("no editor");
    editor.value = "Gadget";
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    key(editor, "Escape");
    expect(onChange.mock.calls).toEqual([["Gadget"], ["Widget"]]);
    expect(shown.textContent).toBe("Widget");
  });

  it("hands back typed text once, as the edit ends, for a pane that writes another file", () => {
    const { shown, onChange } = cell(column("text"), "Widget", { commit: "change" });
    shown.click();
    const editor = editorIn(shown);
    if (!editor) throw new Error("no editor");
    editor.value = "Gadget";
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    expect(onChange).not.toHaveBeenCalled();
    editor.blur();
    expect(onChange.mock.calls).toEqual([["Gadget"]]);
    expect(shown.textContent).toBe("Gadget");

    // Taken back, nothing was handed back to undo.
    shown.click();
    const again = editorIn(shown);
    if (!again) throw new Error("no editor");
    again.value = "Thing";
    again.dispatchEvent(new Event("input", { bubbles: true }));
    key(again, "Escape");
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("opens nothing for a press that travels, which selects text instead", () => {
    const { shown } = cell(column("text"), "Widget");
    shown.dispatchEvent(new MouseEvent("pointerdown", { clientX: 0, clientY: 0, bubbles: true }));
    shown.dispatchEvent(new MouseEvent("click", { clientX: 12, clientY: 0, detail: 1, bubbles: true }));
    expect(editorIn(shown)).toBeNull();
    shown.dispatchEvent(new MouseEvent("pointerdown", { clientX: 0, clientY: 0, bubbles: true }));
    shown.dispatchEvent(new MouseEvent("click", { clientX: 2, clientY: 1, detail: 1, bubbles: true }));
    expect(editorIn(shown)).not.toBeNull();
  });

  it("opens on a focus from the keyboard, but not on the focus a press gives it", () => {
    const pressed = cell(column("text"), "Widget").shown;
    pressed.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    pressed.focus();
    expect(editorIn(pressed)).toBeNull();

    const tabbed = cell(column("text"), "Widget").shown;
    tabbed.focus();
    const editor = editorIn(tabbed);
    expect(document.activeElement).toBe(editor);
    expect(editor?.selectionStart).toBe("Widget".length);
  });

  it("keeps a text value's line breaks, Shift+Enter adding one rather than ending the edit", () => {
    const { shown, onChange } = cell(column("text"), "First.\n\nSecond.");
    shown.click();
    const editor = editorIn(shown);
    if (!editor) throw new Error("no editor");
    expect(editor.value).toBe("First.\n\nSecond.");
    key(editor, "Enter", { shiftKey: true });
    expect(editorIn(shown)).toBe(editor);
    key(editor, "Enter");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("edits an integer that isn't a number as the text it is, rather than emptying it", () => {
    const odd = cell(column("integer"), "about 3").shown;
    odd.click();
    const text = odd.querySelector<HTMLInputElement>(".data-table-value-editor");
    expect([text?.type, text?.value]).toEqual(["text", "about 3"]);

    const plain = cell(column("integer"), "3").shown;
    plain.click();
    const number = plain.querySelector<HTMLInputElement>(".data-table-value-editor");
    expect([number?.type, number?.value]).toEqual(["number", "3"]);
  });

  it("hands back a select's pick at once, even for a pane that writes on leaving", () => {
    const { shown, onChange } = cell(column("select", { options: ["queued", "done"] }), "queued", {
      commit: "change",
    });
    expect(shown.textContent).toBe("queued");
    shown.click();
    const select = shown.querySelector<HTMLSelectElement>(".data-table-value-editor");
    if (!select) throw new Error("no select");
    select.value = "done";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(onChange).toHaveBeenCalledWith("done");
    select.blur();
    expect(shown.textContent).toBe("done");
  });

  it("sets a score from the mark clicked, then shows the marks as content again", () => {
    const { shown, onChange } = cell(column("score"), "2");
    const fourth = shown.querySelectorAll(".score-mark")[3];
    fourth.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onChange).toHaveBeenCalledWith("4");
    expect(shown.querySelector("button")).not.toBeNull();
    (document.activeElement as HTMLElement).blur();
    expect(shown.querySelector("button")).toBeNull();
    expect(shown.querySelectorAll(".score-mark[data-lit]")).toHaveLength(4);
  });

  it("opens a color's picker beside itself on a click or Enter, never on Tab, and draws the pick", () => {
    const given = controls();
    const { shown, onChange } = cell(column("color"), "#112233", {}, given);
    expect(shown.getAttribute("role")).toBe("button");
    shown.focus();
    expect(given.pickColor).not.toHaveBeenCalled();
    key(shown, "Enter");
    expect(given.pickColor).toHaveBeenCalledWith(shown, "#112233", expect.any(Function));
    vi.mocked(given.pickColor).mock.calls[0][2]("#445566");
    expect(onChange).toHaveBeenCalledWith("#445566");
    expect(shown.textContent).toBe("#445566");
    shown.click();
    expect(vi.mocked(given.pickColor).mock.calls[1][1]).toBe("#445566");
  });

  it("stays a control where the value draws its own state or slot", () => {
    expect(cell(column("checkbox"), "true").shown).toBeInstanceOf(HTMLInputElement);
    const given = controls();
    cell(column("media"), "a.png", {}, given);
    expect(given.media).toHaveBeenCalled();
  });
});
