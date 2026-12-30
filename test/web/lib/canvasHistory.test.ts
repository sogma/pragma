// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createCanvasHistory } from "../../../web/lib/canvasHistory.ts";
import { createEditHistory, type EditHistoryEntry } from "../../../web/lib/editHistory.ts";

function setup() {
  const history = createEditHistory<string>();
  const jump = vi.fn((entry: EditHistoryEntry) => history.jump(entry, "now"));
  const list = createCanvasHistory(history, jump);
  document.body.append(list.element);
  history.opened("a.canvas.html", "a");
  onTestFinished(() => {
    list.setInSight(false);
    history.dispose();
    list.element.remove();
  });
  const rows = () => Array.from(list.element.querySelectorAll("button"));
  const steps = () => rows().map((row) => row.textContent);
  const current = () => rows().find((row) => row.getAttribute("aria-current") === "step");
  const change = (from: string, to: string, label: string) => {
    history.begin();
    history.changed({ text: from, view: from }, { text: to, view: to }, label);
  };
  return { history, list, jump, change, rows, steps, current };
}

describe("Canvas history", () => {
  it("reads only in sight and catches up with the file and its edits when shown", () => {
    const { history, list, change, steps } = setup();
    const read = vi.spyOn(history, "entries");
    change("a", "b", "Add text");
    expect(read).not.toHaveBeenCalled();
    list.setInSight(true);
    expect(steps()).toEqual(["Open", "Add text"]);
    list.setInSight(false);
    history.opened("b.canvas.html", "empty");
    expect(read).toHaveBeenCalledTimes(1);
    list.setInSight(true);
    expect(steps()).toEqual(["Open"]);
    history.closed();
    expect(steps()).toEqual([]);
  });

  it("keeps a pressed row when blur commits another action, and marks the target even among identical names", () => {
    const { list, change, rows, steps, current, jump } = setup();
    list.setInSight(true);
    change("a", "b", "Brush");
    change("b", "c", "Brush");
    const row = rows()[1];
    const field = document.createElement("input");
    document.body.append(field);
    field.focus();
    field.addEventListener("blur", () => change("c", "d", "Edit text"));
    expect(row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))).toBe(false);
    row.click();
    field.remove();
    expect(rows()[1]).toBe(row);
    expect(jump).toHaveReturnedWith({ text: "b", view: "b" });
    expect(current()).toBe(row);
    expect(steps()).toEqual(["Open", "Brush", "Brush", "Edit text"]);
    rows()[3].click();
    expect(current()).toBe(rows()[3]);
    row.click();
    change("b", "e", "Move layer");
    expect(steps()).toEqual(["Open", "Brush", "Move layer"]);
    expect(current()).toBe(rows()[2]);
  });

  it("moves keyboard focus without jumping, then follows the current step through Undo and Redo", () => {
    const { list, change, history, rows, current, jump } = setup();
    list.setInSight(true);
    change("a", "b", "Move layer");
    change("b", "c", "Resize layer");
    const press = (key: string) =>
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    const [open, move, resize] = rows();
    expect(rows().map((row) => row.tabIndex)).toEqual([-1, -1, 0]);
    resize.focus();
    press("Home");
    expect(document.activeElement).toBe(open);
    press("ArrowDown");
    expect(document.activeElement).toBe(move);
    press("End");
    expect(document.activeElement).toBe(resize);
    press("ArrowUp");
    expect(document.activeElement).toBe(move);
    expect(current()).toBe(resize);
    expect(jump).not.toHaveBeenCalled();
    move.click();
    expect(current()).toBe(move);
    history.undo("move");
    expect(document.activeElement).toBe(open);
    history.redo("open");
    expect(document.activeElement).toBe(move);
  });
});
