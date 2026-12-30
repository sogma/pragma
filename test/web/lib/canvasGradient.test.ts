// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GradientStop, LayerGradient } from "../../../src/protocol/canvasGradient.ts";
import { addStop, createGradientEditor, gradientAs, moveStop, stopAt } from "../../../web/lib/canvasGradient.ts";
import { must } from "../../../web/lib/dom.ts";

afterEach(() => {
  document.body.replaceChildren();
});

const stop = (color: string, opacity: number, place: number): GradientStop => ({ color, opacity, place });
const FADE = [stop("#ff0000", 1, 0), stop("#0000ff", 0, 100)];
const THREE = [stop("#ff0000", 1, 0), stop("#00ff00", 1, 40), stop("#0000ff", 1, 100)];

function setup(stops: readonly GradientStop[], editable = true) {
  const edits = { preview: vi.fn(), change: vi.fn(), cancel: vi.fn(), selected: vi.fn() };
  const editor = createGradientEditor(edits);
  document.body.append(editor.element);
  editor.show(stops, editable);
  const track = must<HTMLElement>(".canvas-gradient-track");
  track.getBoundingClientRect = () => new DOMRect(20, 30, 200, 32);
  const handles = () => [...track.querySelectorAll<HTMLButtonElement>("button")];
  const places = () => handles().map((handle) => Number(handle.getAttribute("aria-valuenow")));
  const current = () => handles().findIndex((handle) => handle.getAttribute("aria-current") === "true");
  const input = (name: string) => must<HTMLInputElement>(`input[type=text][aria-label="Stop ${name}"]`);
  const remove = must<HTMLButtonElement>('[aria-label="Remove the stop"]');
  // `at` is a percent of the bar, whose pixels are two to each.
  const pointer = (type: string, at: number, target: HTMLElement = track) =>
    target.dispatchEvent(
      new PointerEvent(type, { pointerId: 1, button: 0, clientX: 20 + at * 2, bubbles: true, cancelable: true }),
    );
  return { edits, editor, track, handles, places, current, input, remove, pointer };
}

function key(target: HTMLElement, key: string, shiftKey = false) {
  return target.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
}

describe("a layer's gradient as another type", () => {
  const drawn: LayerGradient = { type: "linear", from: { x: 10, y: 20 }, to: { x: 80, y: 90 }, stops: FADE };

  it("starts as the shape's color fading to clear, or black where it has none", () => {
    expect(gradientAs("linear", { color: "#c0392b" })).toEqual({
      type: "linear",
      from: { x: 50, y: 0 },
      to: { x: 50, y: 100 },
      stops: [stop("#c0392b", 1, 0), stop("#c0392b", 0, 100)],
    });
    expect(gradientAs("linear").stops).toEqual([stop("#000000", 1, 0), stop("#000000", 0, 100)]);
    expect(gradientAs("radial", { color: "none" })).toMatchObject({
      from: { x: 50, y: 50 },
      to: { x: 100, y: 50 },
      stops: [stop("#000000", 1, 0), stop("#000000", 0, 100)],
    });
  });

  it("keeps the stops and a drawn line, and moves a line nobody drew", () => {
    expect(gradientAs("radial", { color: "#000000", gradient: drawn })).toEqual({ ...drawn, type: "radial" });
    const first = gradientAs("linear", { color: "#c0392b" });
    const turned = gradientAs("radial", { color: "#c0392b", gradient: first });
    expect(turned).toMatchObject({ type: "radial", from: { x: 50, y: 50 }, to: { x: 100, y: 50 }, stops: first.stops });
    expect(gradientAs("linear", { color: "#c0392b", gradient: turned })).toEqual(first);
  });

  it("runs along a line shape, from its start or its middle to its end", () => {
    const line = { shape: "line", direction: "up-left", color: "#c0392b" } as const;
    const first = gradientAs("linear", line);
    expect(first).toMatchObject({ from: { x: 100, y: 100 }, to: { x: 0, y: 0 } });
    const radial = gradientAs("radial", { ...line, gradient: first });
    expect(radial).toMatchObject({ from: { x: 50, y: 50 }, to: { x: 0, y: 0 } });
    expect(gradientAs("linear", { shape: "line" })).toMatchObject({ from: { x: 0, y: 50 }, to: { x: 100, y: 50 } });
  });
});

describe("a stop between two others", () => {
  it("is the color and opacity the gradient already has there", () => {
    expect(stopAt(FADE, 50)).toEqual(stop("#800080", 0.5, 50));
    expect(stopAt(THREE, 40)).toEqual(stop("#00ff00", 1, 40));
    const inset = [stop("#ff0000", 1, 20), stop("#0000ff", 0.4, 60)];
    expect(stopAt(inset, 5)).toEqual(stop("#ff0000", 1, 5));
    expect(stopAt(inset, 90)).toEqual(stop("#0000ff", 0.4, 90));
  });
});

describe("a stop added or moved", () => {
  it("goes after those at its place, and no further than its neighbors", () => {
    expect(addStop(THREE, 40)).toEqual({ stops: [THREE[0], THREE[1], THREE[1], THREE[2]], index: 2 });
    expect(addStop(FADE, 100).index).toBe(2);
    expect(addStop(FADE, 0).index).toBe(1);
    expect(moveStop(THREE, 1, 62.6)[1].place).toBe(63);
    expect(moveStop(THREE, 1, 140)[1].place).toBe(100);
    expect(moveStop(THREE, 2, 12)[2].place).toBe(40);
    expect(moveStop(THREE, 0, -20)).toEqual(THREE);
  });
});

describe("the gradient editor", () => {
  it("shows a handle for each stop and the fields of the one selected", () => {
    const { places, current, handles, input, remove, editor } = setup(THREE);
    expect(places()).toEqual([0, 40, 100]);
    expect(current()).toBe(0);
    handles()[1].focus();
    expect(current()).toBe(1);
    expect(input("position").value).toBe("40%");
    expect(handles()[1].getAttribute("aria-valuetext")).toBe("40%, #00ff00, 100% opaque");
    expect(remove.disabled).toBe(false);
    editor.show(FADE, true);
    expect(places()).toEqual([0, 100]);
    expect([current(), input("opacity").value]).toEqual([1, "0%"]);
    expect(remove.disabled).toBe(true);
  });

  it("adds a stop where the bar is pressed, which goes on sliding, as one edit", () => {
    const { edits, places, current, pointer } = setup(FADE);
    pointer("pointerdown", 50);
    expect(edits.preview).toHaveBeenLastCalledWith([FADE[0], stop("#800080", 0.5, 50), FADE[1]]);
    pointer("pointermove", 30);
    expect(places()).toEqual([0, 30, 100]);
    expect(edits.change).not.toHaveBeenCalled();
    pointer("pointerup", 30);
    expect(edits.change).toHaveBeenCalledExactlyOnceWith([FADE[0], stop("#800080", 0.5, 30), FADE[1]]);
    expect(current()).toBe(1);
  });

  it("slides a stop no further than its neighbors, and only selects on a press alone", () => {
    const { edits, places, current, handles, pointer } = setup(THREE);
    pointer("pointerdown", 40, handles()[1]);
    pointer("pointerup", 40);
    expect(current()).toBe(1);
    expect(edits.change).not.toHaveBeenCalled();
    // A press beside a handle takes it.
    pointer("pointerdown", 98);
    expect(current()).toBe(2);
    pointer("pointermove", 10);
    pointer("pointerup", 10);
    expect(places()).toEqual([0, 40, 40]);
    expect(edits.change).toHaveBeenCalledExactlyOnceWith([THREE[0], THREE[1], stop("#0000ff", 1, 40)]);
  });

  it("says when another stop is selected, and selects the one it is told to in silence", () => {
    const { edits, editor, current, input, pointer, handles } = setup(THREE);
    editor.select(1);
    expect([current(), editor.current(), input("position").value]).toEqual([1, 1, "40%"]);
    expect(edits.selected).not.toHaveBeenCalled();
    pointer("pointerdown", 100, handles()[2]);
    pointer("pointerup", 100);
    expect(edits.selected).toHaveBeenCalledTimes(1);
    handles()[0].focus();
    expect(edits.selected).toHaveBeenCalledTimes(2);
    expect(editor.current()).toBe(0);
  });

  it("drops a slide or a stop being added on Escape and when the pointer is lost", () => {
    const { edits, places, current, handles, pointer } = setup(FADE);
    pointer("pointerdown", 50);
    pointer("pointermove", 60);
    key(handles()[1], "Escape");
    expect([places(), current()]).toEqual([[0, 100], 0]);
    pointer("pointerup", 60);
    pointer("pointerdown", 50);
    pointer("pointercancel", 50);
    expect(places()).toEqual([0, 100]);
    expect(edits.cancel).toHaveBeenCalledTimes(2);
    expect(edits.change).not.toHaveBeenCalled();
  });

  it("moves a stop by the keys and removes it by Delete or its button, never below two", () => {
    const { edits, places, handles, remove } = setup(THREE);
    const middle = handles()[1];
    middle.focus();
    key(middle, "ArrowRight");
    key(middle, "ArrowDown", true);
    expect(places()).toEqual([0, 31, 100]);
    key(middle, "End");
    expect(places()).toEqual([0, 100, 100]);
    key(middle, "Home");
    expect(places()).toEqual([0, 0, 100]);
    expect(edits.change).toHaveBeenCalledTimes(4);
    key(middle, "Delete");
    expect(edits.change).toHaveBeenLastCalledWith([THREE[0], THREE[2]]);
    expect(document.activeElement).toBe(handles()[1]);
    key(handles()[1], "Backspace");
    remove.click();
    expect(edits.change).toHaveBeenCalledTimes(5);
  });

  it("keeps a typed opacity and position for the stop selected, held between its neighbors", () => {
    const { edits, handles, input } = setup(THREE);
    handles()[1].focus();
    const enter = (name: string, value: string) => {
      const field = input(name);
      field.focus();
      field.value = value;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      key(field, "Enter");
    };
    enter("opacity", "25");
    expect(edits.change).toHaveBeenLastCalledWith([THREE[0], stop("#00ff00", 0.25, 40), THREE[2]]);
    enter("position", "70");
    expect(edits.change).toHaveBeenLastCalledWith([THREE[0], stop("#00ff00", 0.25, 70), THREE[2]]);
    expect(edits.change).toHaveBeenCalledTimes(2);
  });

  it("previews only the selected stop and keeps its position range between adjacent stops", () => {
    const { edits, editor, input, places } = setup(THREE);
    const opacity = must<HTMLInputElement>('input[type=range][aria-label="Stop opacity"]');
    const position = must<HTMLInputElement>('input[type=range][aria-label="Stop position"]');
    editor.select(1);
    opacity.value = "25";
    opacity.dispatchEvent(new Event("input"));
    expect(edits.preview).toHaveBeenLastCalledWith([THREE[0], stop("#00ff00", 0.25, 40), THREE[2]]);
    expect(edits.change).not.toHaveBeenCalled();
    opacity.dispatchEvent(new PointerEvent("pointercancel"));
    expect(edits.cancel).toHaveBeenCalledOnce();
    expect(opacity.value).toBe("100");
    editor.select(2);
    position.value = "15";
    position.dispatchEvent(new Event("input"));
    expect(places()).toEqual([0, 40, 40]);
    position.dispatchEvent(new Event("change"));
    expect(edits.change).toHaveBeenCalledExactlyOnceWith([THREE[0], THREE[1], stop("#0000ff", 1, 40)]);
    expect([position.value, input("position").value]).toEqual(["40", "40%"]);
  });

  it("adds none past 16, and takes the nearest instead", () => {
    const full = Array.from({ length: 16 }, (_, i) => stop("#000000", 1, i * 6));
    const { edits, handles, current, pointer, track } = setup(full);
    expect(must<HTMLElement>(".canvas-gradient-bar", track).dataset.tooltip).toBeUndefined();
    pointer("pointerdown", 99);
    pointer("pointerup", 99);
    expect(current()).toBe(15);
    expect(handles()).toHaveLength(16);
    expect(edits.change).not.toHaveBeenCalled();
  });

  it("changes nothing while it can't be edited", () => {
    const { edits, handles, input, remove, pointer } = setup(THREE, false);
    for (const each of [...handles(), input("opacity"), input("position"), remove]) expect(each.disabled).toBe(true);
    pointer("pointerdown", 60);
    pointer("pointerup", 60);
    key(handles()[1], "Delete");
    expect(edits.preview).not.toHaveBeenCalled();
    expect(edits.change).not.toHaveBeenCalled();
  });
});
