// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEditHistory, type EditHistory } from "../../../web/lib/editHistory.ts";

let history: EditHistory<string> | undefined;

afterEach(() => history?.dispose());

function opened(text = "a"): EditHistory<string> {
  history = createEditHistory<string>();
  history.opened("one.txt", text);
  return history;
}

const press = () => window.dispatchEvent(new PointerEvent("pointerdown"));
const step = (text: string, view = "") => ({ text, view });
const labels = (edits: EditHistory<string>) => edits.entries().steps.map((entry) => entry.label);

describe("an edit history", () => {
  it("takes each action back as one step, its view with it, and Redo brings back the view Undo left", () => {
    const edits = opened("a");
    press();
    edits.changed(step("a", "first"), step("b"), "Edit");
    edits.changed(step("b"), step("c"), "Edit");
    press();
    edits.changed(step("c", "second"), step("d"), "Edit");

    expect(edits.undo("now")).toEqual(step("c", "second"));
    expect(edits.undo("then")).toEqual(step("a", "first"));
    expect(edits.canUndo()).toBe(false);
    expect(edits.redo("back")).toEqual(step("c", "then"));
    expect(edits.redo("again")).toEqual(step("d", "now"));
    expect(edits.canRedo()).toBe(false);
  });

  it("jumps in either direction in one change, with each intervening view still in its place", () => {
    const edits = opened();
    edits.changed(step("a", "first"), step("b"), "Paste");
    edits.changed(step("b"), step("c"), "Resize");
    press();
    edits.viewed("none", "some", "Select");
    press();
    edits.changed(step("c", "some"), step("d"), "Fill");
    expect(labels(edits)).toEqual(["Open", "Paste", "Select", "Fill"]);
    const { steps, current } = edits.entries();
    expect(current).toBe(3);
    const positions: number[] = [];
    edits.onChange(() => positions.push(edits.entries().current));
    expect(edits.jump(steps[0], "last")).toEqual(step("a", "first"));
    expect(edits.jump(steps[3], "back")).toEqual(step("d", "last"));
    expect(positions).toEqual([0, 3]);
    expect(edits.undo("now")).toEqual(step("c", "some"));
    expect(edits.undo("some")).toEqual(step("c", "none"));
    expect(edits.undo("none")).toEqual(step("a", "back"));
    expect(edits.entries()).toEqual({ steps, current: 0 });
  });

  it("ignores the current entry and entries lost to a new action or another file, even with the same name", () => {
    const edits = opened();
    edits.changed(step("a"), step("b"), "Paint");
    const { steps } = edits.entries();
    edits.undo("");
    edits.changed(step("a"), step("c"), "Paint");
    const changed = vi.fn();
    edits.onChange(changed);
    expect(edits.jump(steps[1], "")).toBeUndefined();
    expect(edits.jump(edits.entries().steps[1], "")).toBeUndefined();
    expect(changed).not.toHaveBeenCalled();
    edits.opened("two.txt", "a");
    edits.changed(step("a"), step("b"), "Paint");
    expect(edits.jump(steps[0], "")).toBeUndefined();
    expect(edits.entries().current).toBe(1);
  });

  it("notifies only for changes to the visible list, including a gesture returning to its start", () => {
    const edits = opened();
    const lists: string[][] = [];
    const stop = edits.onChange(() => lists.push(labels(edits)));
    edits.changed(step("a"), step("b"), "Resize");
    edits.changed(step("b"), step("c"), "Resize");
    edits.changed(step("c"), step("a"), "Resize");
    edits.changed(step("a"), step("e"), "Move");
    edits.replaced("e, retitled");
    edits.forget((text) => text === "a");
    edits.closed();
    stop();
    edits.opened("one.txt", "e, retitled");
    expect(lists).toEqual([["Open", "Resize"], ["Open"], ["Open", "Move"], ["Move"], []]);
  });

  it("drops an action that puts the text back as it began, and the steps Redo held once a new one changes it", () => {
    const edits = opened("a");
    press();
    edits.changed(step("a"), step("b"), "Edit");
    edits.changed(step("b"), step("a"), "Edit");
    expect(edits.canUndo()).toBe(false);

    edits.changed(step("a"), step("b"), "Edit");
    edits.undo("");
    expect(edits.canRedo()).toBe(true);
    edits.changed(step("a"), step("e"), "Edit");
    expect(edits.canRedo()).toBe(false);
    expect(edits.undo("")?.text).toBe("a");
  });

  it("gives a change that ends work begun earlier a step of its own", () => {
    const edits = opened("a");
    press();
    edits.changed(step("a"), step("b"), "Edit");
    edits.begin();
    edits.changed(step("b"), step("c"), "Edit");
    expect(edits.undo("")?.text).toBe("b");
    expect(edits.undo("")?.text).toBe("a");
  });

  it("keeps 100 steps, with the same entry still reachable when older ones drop off", () => {
    const edits = opened("0");
    const add = (n: number) => {
      press();
      edits.changed(step(String(n)), step(String(n + 1)), `Edit ${n + 1}`);
    };
    for (let n = 0; n < 100; n++) add(n);
    const { steps } = edits.entries();
    for (let n = 100; n < 120; n++) add(n);
    expect(edits.entries().steps[0]).toBe(steps[20]);
    expect(steps[20].label).toBe("Edit 20");
    expect(edits.jump(steps[19], "")).toBeUndefined();
    expect(edits.jump(steps[20], "")?.text).toBe("20");
    expect(edits.entries().current).toBe(0);
    expect(edits.jump(edits.entries().steps[100], "")?.text).toBe("120");
    let taken = 0;
    while (edits.undo("")) taken++;
    expect(taken).toBe(100);
  });

  it("carries a file's history on when it opens with the text it last recorded, and starts over otherwise", () => {
    const edits = opened("a");
    press();
    edits.changed(step("a"), step("b", "shown"), "Edit");
    edits.closed();
    expect(edits.canUndo()).toBe(false);
    edits.opened("two.txt", "x");
    expect(edits.opened("one.txt", "b")).toBe("shown");
    expect(edits.canUndo()).toBe(true);
    expect(labels(edits)).toEqual(["Open", "Edit"]);

    expect(edits.opened("one.txt", "changed on disk")).toBeUndefined();
    expect(edits.canUndo()).toBe(false);
    expect(labels(edits)).toEqual(["Open"]);
  });

  it("carries on from a text replaced outside its steps", () => {
    const edits = opened("a");
    press();
    edits.changed(step("a"), step("b"), "Edit");
    edits.replaced("b, retitled");
    press();
    edits.changed(step("b, retitled"), step("c"), "Edit");
    expect(edits.undo("")?.text).toBe("b, retitled");
    expect(edits.undo("")?.text).toBe("a");
    expect(edits.redo("")?.text).toBe("b, retitled");
  });

  it("takes back a change to what is shown alone, in its place among the text's", () => {
    const edits = opened("a");
    press();
    edits.viewed("none", "some", "Select");
    edits.viewed("some", "more", "Select");
    press();
    edits.changed(step("a", "more"), step("b", "more"), "Edit");
    press();
    edits.viewed("more", "none", "Select");

    expect(edits.undo("none")).toEqual(step("b", "more"));
    expect(edits.undo("more")).toEqual(step("a", "more"));
    expect(edits.undo("more")).toEqual(step("a", "none"));
    expect(edits.canUndo()).toBe(false);
    expect(edits.redo("none")).toEqual(step("a", "more"));
  });

  it("gives the steps that hold a replaced text the new one", () => {
    const edits = opened("a");
    press();
    edits.changed(step("a"), step("b"), "Edit");
    press();
    edits.viewed("none", "some", "Select");
    press();
    edits.viewed("some", "more", "Select");
    edits.undo("more");
    edits.replaced("b, retitled");
    expect(edits.redo("some")).toEqual(step("b, retitled", "more"));
    expect(edits.undo("more")).toEqual(step("b, retitled", "some"));
    expect(edits.undo("some")).toEqual(step("b, retitled", "none"));
    expect(edits.undo("none")?.text).toBe("a");
  });

  it("starts over at a change from a text it never recorded", () => {
    const edits = opened("a");
    press();
    edits.changed(step("a"), step("b"), "Edit");
    press();
    edits.changed(step("elsewhere"), step("c"), "Edit");
    expect(edits.undo("")?.text).toBe("elsewhere");
    expect(edits.canUndo()).toBe(false);
  });

  it("forgets the steps that need a text it can't bring back, and those beyond them", () => {
    const edits = opened("a");
    for (const [before, after] of ["ab", "bc", "cd", "de"]) {
      press();
      edits.changed(step(before), step(after), "Edit");
    }
    edits.forget((text) => text === "b");
    expect(edits.undo("")?.text).toBe("d");
    expect(edits.undo("")?.text).toBe("c");
    expect(edits.canUndo()).toBe(false);
    edits.forget((text) => text === "d");
    expect(edits.canRedo()).toBe(false);
  });
});
