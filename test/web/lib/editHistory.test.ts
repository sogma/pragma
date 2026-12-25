// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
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

describe("an edit history", () => {
  it("takes each action back as one step, its view with it, and Redo brings back the view Undo left", () => {
    const edits = opened("a");
    press();
    edits.changed(step("a", "first"), step("b"));
    edits.changed(step("b"), step("c"));
    press();
    edits.changed(step("c", "second"), step("d"));

    expect(edits.undo("now")).toEqual(step("c", "second"));
    expect(edits.undo("then")).toEqual(step("a", "first"));
    expect(edits.canUndo()).toBe(false);
    expect(edits.redo("back")).toEqual(step("c", "then"));
    expect(edits.redo("again")).toEqual(step("d", "now"));
    expect(edits.canRedo()).toBe(false);
  });

  it("drops an action that puts the text back as it began, and the steps Redo held once a new one changes it", () => {
    const edits = opened("a");
    press();
    edits.changed(step("a"), step("b"));
    edits.changed(step("b"), step("a"));
    expect(edits.canUndo()).toBe(false);

    edits.changed(step("a"), step("b"));
    edits.undo("");
    expect(edits.canRedo()).toBe(true);
    edits.changed(step("a"), step("e"));
    expect(edits.canRedo()).toBe(false);
    expect(edits.undo("")?.text).toBe("a");
  });

  it("gives a change that ends work begun earlier a step of its own", () => {
    const edits = opened("a");
    press();
    edits.changed(step("a"), step("b"));
    edits.begin();
    edits.changed(step("b"), step("c"));
    expect(edits.undo("")?.text).toBe("b");
    expect(edits.undo("")?.text).toBe("a");
  });

  it("keeps 100 steps", () => {
    const edits = opened("0");
    for (let n = 0; n < 120; n++) {
      press();
      edits.changed(step(String(n)), step(String(n + 1)));
    }
    let taken = 0;
    while (edits.undo("")) taken++;
    expect(taken).toBe(100);
  });

  it("carries a file's history on when it opens with the text it last recorded, and starts over otherwise", () => {
    const edits = opened("a");
    press();
    edits.changed(step("a"), step("b", "shown"));
    edits.closed();
    expect(edits.canUndo()).toBe(false);
    edits.opened("two.txt", "x");
    expect(edits.opened("one.txt", "b")).toBe("shown");
    expect(edits.canUndo()).toBe(true);

    expect(edits.opened("one.txt", "changed on disk")).toBeUndefined();
    expect(edits.canUndo()).toBe(false);
  });

  it("carries on from a text replaced outside its steps", () => {
    const edits = opened("a");
    press();
    edits.changed(step("a"), step("b"));
    edits.replaced("b, retitled");
    press();
    edits.changed(step("b, retitled"), step("c"));
    expect(edits.undo("")?.text).toBe("b, retitled");
    expect(edits.undo("")?.text).toBe("a");
    expect(edits.redo("")?.text).toBe("b, retitled");
  });

  it("takes back a change to what is shown alone, in its place among the text's", () => {
    const edits = opened("a");
    press();
    edits.viewed("none", "some");
    edits.viewed("some", "more");
    press();
    edits.changed(step("a", "more"), step("b", "more"));
    press();
    edits.viewed("more", "none");

    expect(edits.undo("none")).toEqual(step("b", "more"));
    expect(edits.undo("more")).toEqual(step("a", "more"));
    expect(edits.undo("more")).toEqual(step("a", "none"));
    expect(edits.canUndo()).toBe(false);
    expect(edits.redo("none")).toEqual(step("a", "more"));
  });

  it("gives the steps that hold a replaced text the new one", () => {
    const edits = opened("a");
    press();
    edits.changed(step("a"), step("b"));
    press();
    edits.viewed("none", "some");
    press();
    edits.viewed("some", "more");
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
    edits.changed(step("a"), step("b"));
    press();
    edits.changed(step("elsewhere"), step("c"));
    expect(edits.undo("")?.text).toBe("elsewhere");
    expect(edits.canUndo()).toBe(false);
  });

  it("forgets the steps that need a text it can't bring back, and those beyond them", () => {
    const edits = opened("a");
    for (const [before, after] of ["ab", "bc", "cd", "de"]) {
      press();
      edits.changed(step(before), step(after));
    }
    edits.forget((text) => text === "b");
    expect(edits.undo("")?.text).toBe("d");
    expect(edits.undo("")?.text).toBe("c");
    expect(edits.canUndo()).toBe(false);
    edits.forget((text) => text === "d");
    expect(edits.canRedo()).toBe(false);
  });
});
