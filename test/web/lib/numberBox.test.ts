// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createNumberBox, type NumberBoxOptions } from "../../../web/lib/numberBox.ts";

afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.className = "";
});

function box(options: Partial<NumberBoxOptions> & { value?: number; disabled?: boolean } = {}) {
  const actions = { preview: vi.fn(), change: vi.fn(), cancel: vi.fn() };
  const { value = "value" in options ? undefined : 40, disabled = false, ...rest } = options;
  const field = createNumberBox({
    label: "Size",
    mark: { letter: "S" },
    min: 1,
    max: 400,
    step: 1,
    ...actions,
    ...rest,
  });
  field.show(value);
  field.setDisabled(disabled);
  document.body.append(field.element);
  const input = field.element.querySelector("input") as HTMLInputElement;
  const mark = field.element.querySelector(".field-mark") as HTMLElement;
  return { field, input, mark, actions };
}

const type = (input: HTMLInputElement, text: string) => {
  input.value = text;
  input.dispatchEvent(new Event("input"));
};
const key = (input: HTMLInputElement, name: string, init: KeyboardEventInit = {}) =>
  input.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }));
const pointer = (target: HTMLElement, type: string, clientX: number, init: PointerEventInit = {}) =>
  target.dispatchEvent(
    new PointerEvent(type, { pointerId: 1, bubbles: true, cancelable: true, button: 0, clientX, ...init }),
  );

describe("createNumberBox", () => {
  it("names the field by its label, shows the label's mark, and its name as the mark's tooltip", () => {
    const { input, mark } = box({ mark: { glyph: "var(--icon-text-size)" } });
    expect(input.getAttribute("aria-label")).toBe("Size");
    expect(input.value).toBe("40");
    expect(mark.dataset.tooltip).toBe("Size");
    expect(mark.getAttribute("aria-hidden")).toBe("true");
    expect(mark.querySelector<HTMLElement>(".field-mark-glyph")?.style.getPropertyValue("--glyph")).toBe(
      "var(--icon-text-size)",
    );
    expect(box({ mark: { letter: "X" } }).mark.textContent).toBe("X");
  });

  it("compact, names its unit in the label and shows one decimal until it has focus", () => {
    const { field, input, mark, actions } = box({ value: 33.333, unit: "%", decimals: 3, compact: true });
    expect(input.getAttribute("aria-label")).toBe("Size (%)");
    expect(mark.dataset.tooltip).toBe("Size (%)");
    expect(input.value).toBe("33.3");
    // A click, which selects nothing, then Tab, which selects it all first.
    input.focus();
    expect(input.value).toBe("33.333");
    expect([input.selectionStart, input.selectionEnd]).toEqual([6, 6]);
    input.blur();
    expect(input.value).toBe("33.3");
    input.select();
    input.focus();
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 6]);
    input.blur();
    expect(input.value).toBe("33.3");
    expect(actions.change).not.toHaveBeenCalled();

    input.focus();
    type(input, "66.667%");
    key(input, "Enter");
    expect(actions.change).toHaveBeenLastCalledWith(66.667);
    field.show(66.667);
    expect(input.value).toBe("66.667");
    input.blur();
    expect(input.value).toBe("66.7");
  });

  it("compact, keeps the whole number a drag drew, not the one it shows", () => {
    const { input, mark, actions } = box({ value: 33.333, unit: "%", decimals: 3, compact: true });
    pointer(mark, "pointerdown", 100);
    pointer(mark, "pointermove", 104);
    expect(actions.preview).toHaveBeenLastCalledWith(35.333);
    expect(input.value).toBe("35.3");
    pointer(mark, "pointerup", 104);
    expect(actions.change).toHaveBeenCalledWith(35.333);
  });

  it("applies a typed number on Enter or blur, held to its ends, with the step's decimals", () => {
    const { input, actions } = box();
    type(input, "64");
    key(input, "Enter");
    expect(actions.change).toHaveBeenLastCalledWith(64);
    type(input, "9000");
    input.dispatchEvent(new Event("blur"));
    expect(actions.change).toHaveBeenLastCalledWith(400);

    const decimal = box({ value: 1.2, min: 0.5, max: 10, step: 0.05 });
    type(decimal.input, "1.234");
    key(decimal.input, "Enter");
    expect(decimal.actions.change).toHaveBeenLastCalledWith(1.23);
  });

  it("holds a number to an end that has moved", () => {
    let end = 100;
    const actions = { preview: vi.fn(), change: vi.fn(), cancel: vi.fn() };
    const field = createNumberBox({
      ...{ label: "Width", mark: { letter: "W" }, min: 1, step: 1, ...actions },
      get max() {
        return end;
      },
    });
    const input = field.element.querySelector("input") as HTMLInputElement;
    end = 250;
    type(input, "9000");
    key(input, "Enter");
    expect(actions.change).toHaveBeenLastCalledWith(250);
  });

  it("can preview typed numbers and their fill without replacing the text until it settles", () => {
    const { field, input, actions } = box({ min: 0, max: 100, unit: "%", filled: true, previewOnInput: true });
    const amount = () => field.element.style.getPropertyValue("--amount");
    type(input, "");
    type(input, "05");
    expect([input.value, amount()]).toEqual(["05", "0.05"]);
    type(input, "120");
    expect([input.value, amount()]).toEqual(["120", "1"]);
    expect(actions.preview.mock.calls).toEqual([[5], [100]]);
    expect(actions.change).not.toHaveBeenCalled();
    key(input, "Escape");
    expect([input.value, amount()]).toEqual(["40%", "0.4"]);
    expect(actions.cancel).toHaveBeenCalledOnce();

    const plain = box({ filled: true });
    type(plain.input, "18");
    expect(plain.actions.preview).not.toHaveBeenCalled();
  });

  it("lets another control take over a preview without reapplying the typed value on blur", () => {
    const { field, input, actions } = box({ filled: true, previewOnInput: true });
    input.focus();
    type(input, "25");
    field.show(72, true);
    expect(input.value).toBe("72");
    input.blur();
    expect(actions.change).not.toHaveBeenCalled();
    expect(actions.cancel).not.toHaveBeenCalled();
  });

  it("puts the number back and keeps nothing when what was typed isn't a new number", () => {
    const { input, actions } = box();
    type(input, "lots");
    key(input, "Enter");
    expect(input.value).toBe("40");
    type(input, "40");
    key(input, "Enter");
    type(input, "");
    input.dispatchEvent(new Event("blur"));
    expect(input.value).toBe("40");
    expect(actions.change).not.toHaveBeenCalled();
    expect(actions.cancel).toHaveBeenCalledTimes(3);
  });

  it("applies an emptied field as no number when it shows a word for empty", () => {
    const { input, actions } = box({ empty: "Auto" });
    expect(input.placeholder).toBe("Auto");
    type(input, " ");
    key(input, "Enter");
    expect(actions.change).toHaveBeenCalledWith(undefined);
  });

  it("drops what was typed on Escape, and leaves an Escape with nothing typed to the pane", () => {
    const { input, actions } = box();
    const outside = vi.fn();
    document.body.addEventListener("keydown", outside);
    type(input, "70");
    key(input, "Escape");
    expect(input.value).toBe("40");
    expect(actions.cancel).toHaveBeenCalledTimes(1);
    expect(outside).not.toHaveBeenCalled();
    key(input, "Escape");
    expect(outside).toHaveBeenCalledTimes(1);
  });

  it("steps with the arrow keys, ten with Shift, drawing each and keeping one number when it's applied", () => {
    const { input, actions } = box();
    key(input, "ArrowUp");
    key(input, "ArrowUp", { shiftKey: true });
    key(input, "ArrowDown");
    expect(actions.preview.mock.calls).toEqual([[41], [51], [50]]);
    expect(input.value).toBe("50");
    expect(actions.change).not.toHaveBeenCalled();
    input.dispatchEvent(new Event("blur"));
    expect(actions.change).toHaveBeenCalledTimes(1);
    expect(actions.change).toHaveBeenCalledWith(50);
  });

  it("steps an empty field from the number it starts from", () => {
    const { input, actions } = box({ value: undefined, empty: "Auto", emptyStart: () => 300 });
    key(input, "ArrowUp");
    expect(actions.preview).toHaveBeenCalledWith(301);
  });

  it("changes the number as its label is dragged sideways, a step every two pixels, and keeps it on release", () => {
    const { mark, input, actions } = box();
    pointer(mark, "pointerdown", 100);
    pointer(mark, "pointermove", 102);
    expect(actions.preview).not.toHaveBeenCalled();
    pointer(mark, "pointermove", 120);
    expect(actions.preview).toHaveBeenLastCalledWith(50);
    expect(input.value).toBe("50");
    expect(document.documentElement.classList.contains("resizing-ew")).toBe(true);
    pointer(mark, "pointermove", 110, { shiftKey: true });
    expect(actions.preview).toHaveBeenLastCalledWith(90);
    pointer(mark, "pointermove", 0);
    expect(actions.preview).toHaveBeenLastCalledWith(1);
    pointer(mark, "pointerup", 0);
    expect(actions.change).toHaveBeenCalledTimes(1);
    expect(actions.change).toHaveBeenCalledWith(1);
    expect(document.documentElement.classList.contains("resizing-ew")).toBe(false);
  });

  it("allows a drag to scale the starting value while arrows still use the step", () => {
    const { mark, field, input, actions } = box({ drag: (from, steps) => from * 2 ** steps });
    pointer(mark, "pointerdown", 100);
    pointer(mark, "pointermove", 104);
    pointer(mark, "pointerup", 104);
    expect(actions.change).toHaveBeenCalledWith(160);
    field.show(160);
    key(input, "ArrowUp");
    expect(actions.preview).toHaveBeenLastCalledWith(161);
  });

  it("reverses at the number's limit even when the filled track ends earlier", () => {
    const { mark, input, actions } = box({ filled: true, range: { min: 1, max: 100 }, max: 250, value: 95 });
    pointer(mark, "pointerdown", 10);
    pointer(mark, "pointermove", 30);
    expect(input.value).toBe("105");
    pointer(mark, "pointermove", 360);
    expect(input.value).toBe("250");
    pointer(mark, "pointermove", 358);
    pointer(mark, "pointerup", 358);
    expect(actions.change).toHaveBeenCalledExactlyOnceWith(249);
  });

  it("releases the drag cursor when the field disappears before pointerup", () => {
    const { field, mark, actions } = box({ filled: true });
    pointer(mark, "pointerdown", 100);
    pointer(mark, "pointermove", 120);
    expect(document.documentElement.classList.contains("dragging-slider-label")).toBe(true);
    field.element.remove();
    document.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 1 }));
    expect(document.documentElement.classList.contains("dragging-slider-label")).toBe(false);
    expect(actions.cancel).toHaveBeenCalledOnce();
    expect(actions.change).not.toHaveBeenCalled();
  });

  it("centers the fill around zero only when it is the midpoint of the visible range", () => {
    const range = { min: -180, max: 180 };
    const { field } = box({ filled: true, range, min: -360, max: 360, value: -90 });
    expect(field.element.classList.contains("centered")).toBe(true);
    expect(field.element.style.getPropertyValue("--amount")).toBe("0.25");
    range.min = -90;
    field.show(0);
    expect(field.element.classList.contains("centered")).toBe(false);
  });

  it("keeps a filled track in sync with the label, arrows and typed values", () => {
    const { field, input, mark, actions } = box({ filled: true, min: 0, max: 100, unit: "%" });
    const track = field.element.querySelector<HTMLInputElement>('input[type="range"]');
    if (!track) throw new Error("Missing range");
    const state = () => [track.value, track.getAttribute("aria-valuetext"), input.value];
    expect(state()).toEqual(["40", "40%", "40%"]);
    input.focus();
    pointer(mark, "pointerdown", 20);
    expect(document.documentElement.classList.contains("dragging-slider-label")).toBe(false);
    pointer(mark, "pointermove", 30);
    expect(document.documentElement.classList.contains("dragging-slider-label")).toBe(true);
    expect(document.activeElement).toBe(track);
    expect(state()).toEqual(["45", "45%", "45%"]);
    pointer(mark, "pointercancel", 30);
    expect(document.documentElement.classList.contains("dragging-slider-label")).toBe(false);
    key(input, "ArrowDown");
    expect(state()).toEqual(["39", "39%", "39%"]);
    key(input, "Escape");
    expect(state()).toEqual(["40", "40%", "40%"]);
    expect(actions.change).not.toHaveBeenCalled();
    type(input, "100");
    key(input, "Enter");
    expect(state()).toEqual(["100", "100%", "100%"]);
    expect(field.element.style.getPropertyValue("--amount")).toBe("1");
    expect(actions.change).toHaveBeenCalledOnce();
    expect(box().field.element.querySelector('input[type="range"]')).toBeNull();
  });

  it("selects the whole value on the first press when requested, leaving later clicks to the caret", () => {
    const { input } = box({ selectOnFocus: true });
    const press = () => {
      pointer(input, "pointerdown", 100);
      input.focus();
      input.setSelectionRange(1, 1);
      input.dispatchEvent(new MouseEvent("mouseup"));
    };
    press();
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 2]);
    press();
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 1]);
  });

  it("puts the caret in the number on a press that doesn't move, and drops a drag the browser cancels", () => {
    const { mark, input, actions } = box();
    pointer(mark, "pointerdown", 100);
    pointer(mark, "pointermove", 101);
    pointer(mark, "pointerup", 101);
    expect(document.activeElement).toBe(input);
    expect(actions.preview).not.toHaveBeenCalled();

    pointer(mark, "pointerdown", 100);
    pointer(mark, "pointermove", 140);
    pointer(mark, "pointercancel", 140);
    expect(input.value).toBe("40");
    expect(actions.cancel).toHaveBeenCalledTimes(1);
    expect(actions.change).not.toHaveBeenCalled();
  });

  it("puts its default back on a double click of its label, over what was typed, and not while disabled", () => {
    const { mark, input, actions } = box({ reset: 48 });
    mark.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect([actions.change.mock.calls.at(-1)?.[0], input.value]).toEqual([48, "48"]);
    type(input, "70");
    mark.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect([actions.change.mock.calls.length, actions.cancel.mock.calls.length, input.value]).toEqual([2, 0, "48"]);
    input.blur();
    expect(actions.change).toHaveBeenCalledTimes(2);

    const shown = box({ reset: 40 });
    type(shown.input, "70");
    shown.mark.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect([shown.actions.change.mock.calls.length, shown.actions.cancel.mock.calls.length]).toEqual([0, 1]);

    const locked = box({ reset: 48, disabled: true });
    locked.mark.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect([locked.actions.change.mock.calls.length, locked.input.value]).toEqual([0, "40"]);
    const plain = box();
    plain.mark.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(plain.actions.change).not.toHaveBeenCalled();
  });

  it("shows a new value, and keeps a number being typed until it is applied against that value", () => {
    const { field, input, actions } = box();
    field.show(64);
    expect(input.value).toBe("64");
    type(input, "70");
    field.show(80);
    expect(input.value).toBe("70");
    type(input, "80");
    key(input, "Enter");
    expect(actions.change).not.toHaveBeenCalled();
    expect(actions.cancel).toHaveBeenCalledTimes(1);
  });

  it("lists its presets under a chevron, the number shown checked, and keeps a pick at once", () => {
    const menus = { open: vi.fn(), close: vi.fn(), isOpen: vi.fn(() => false) };
    const { field, actions } = box({ min: -1000, max: 1000, value: 0, presets: { values: [-50, 0, 50], menus } });
    const chevron = field.element.querySelector<HTMLButtonElement>(".number-box-chevron");
    if (!chevron) throw new Error("no chevron");
    expect(chevron.getAttribute("aria-label")).toBe("Show size presets");
    chevron.click();
    const [opened] = menus.open.mock.calls[0];
    expect(opened.anchor).toBe(field.element);
    expect(opened.picker).toBe(true);
    const items = opened.items as { label: string; checked(): boolean; run(): void }[];
    expect(items.map((item) => item.label)).toEqual(["-50", "0", "50"]);
    expect(items.map((item) => item.checked())).toEqual([false, true, false]);
    items[2].run();
    expect(actions.change).toHaveBeenCalledWith(50);
    items[1].run();
    expect(actions.change).toHaveBeenCalledTimes(1);
    menus.isOpen.mockReturnValue(true);
    chevron.click();
    expect(menus.close).toHaveBeenCalled();
    field.element.focus();
    expect(document.activeElement).toBe(field.element.querySelector("input"));
    field.setDisabled(true);
    expect(chevron.disabled).toBe(true);
  });

  it("moves the keys from the number to its track on a pick, before the pick is kept", () => {
    const menus = { open: vi.fn(), close: vi.fn(), isOpen: vi.fn(() => false) };
    const presets = { values: [12, 48], menus };
    const track = (element: HTMLElement) => element.querySelector("input[type=range]");
    const held: (Element | null)[] = [];
    const change = () => void held.push(document.activeElement);
    const { field, input } = box({ filled: true, presets, change });
    // The menu hands the focus back to the box it opened from as it closes.
    const closed = (element: HTMLElement) => {
      element.querySelector<HTMLButtonElement>(".number-box-chevron")?.click();
      element.focus();
      return menus.open.mock.lastCall?.[0].items as { run(): void }[];
    };
    const [, last] = closed(field.element);
    expect(document.activeElement).toBe(input);
    last.run();
    expect(held).toEqual([track(field.element)]);
    expect(document.activeElement).toBe(track(field.element));

    const plain = box({ presets });
    closed(plain.field.element)[1].run();
    expect([track(plain.field.element), document.activeElement]).toEqual([null, plain.input]);
  });

  it("shows its unit after the number and in its presets, and reads a number typed with it or without", () => {
    const menus = { open: vi.fn(), close: vi.fn(), isOpen: vi.fn(() => false) };
    const { field, input, actions } = box({ unit: " px", presets: { values: [12, 48], menus } });
    expect(input.value).toBe("40 px");
    type(input, "64 px");
    key(input, "Enter");
    expect(actions.change).toHaveBeenLastCalledWith(64);
    type(input, " 72 ");
    key(input, "Enter");
    expect(actions.change).toHaveBeenLastCalledWith(72);
    key(input, "ArrowUp");
    expect(input.value).toBe("41 px");
    field.element.querySelector<HTMLButtonElement>(".number-box-chevron")?.click();
    expect(menus.open.mock.calls[0][0].items.map((item: { label: string }) => item.label)).toEqual(["12 px", "48 px"]);
  });

  it("parts its presets by family, in a list that can end under the chevron and hug its numbers", () => {
    const menus = { open: vi.fn(), close: vi.fn(), isOpen: vi.fn(() => false) };
    const group = (n: number) => (n ? "turned" : "level");
    const { field } = box({ presets: { values: [0, 45], menus, align: "end", hugsRows: true, group } });
    field.element.querySelector<HTMLButtonElement>(".number-box-chevron")?.click();
    const [opened] = menus.open.mock.calls[0];
    expect([opened.align, opened.hugsRows]).toEqual(["end", true]);
    expect(opened.items.map((item: { group?: string }) => item.group)).toEqual(["level", "turned"]);
  });

  it("has no chevron without presets", () => {
    expect(box().field.element.querySelector(".number-box-chevron")).toBeNull();
  });

  it("takes no drag while disabled", () => {
    const { mark, input, actions } = box({ disabled: true });
    expect(input.disabled).toBe(true);
    pointer(mark, "pointerdown", 100);
    pointer(mark, "pointermove", 140);
    pointer(mark, "pointerup", 140);
    expect(actions.preview).not.toHaveBeenCalled();
    expect(actions.change).not.toHaveBeenCalled();
  });
});
