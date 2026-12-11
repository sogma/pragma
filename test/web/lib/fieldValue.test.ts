// @vitest-environment jsdom
import { describe, expect, it, type Mock, vi } from "vitest";
import type { TableColumn } from "../../../src/protocol/types.ts";
import { dateLabel } from "../../../web/lib/dateText.ts";
import { type CellControls, createCell, createFieldValue } from "../../../web/lib/fieldValue.ts";

const display = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

const column = (id: string, type: TableColumn["type"], options?: string[]): TableColumn => ({
  id,
  type,
  label: id,
  ...(options ? { options } : {}),
});

function controls(): {
  media: Mock<CellControls["media"]>;
  path: Mock<CellControls["path"]>;
  pickColor: Mock<CellControls["pickColor"]>;
} {
  return {
    media: vi.fn<CellControls["media"]>(() => document.createElement("figure")),
    path: vi.fn<CellControls["path"]>(() => document.createElement("a")),
    pickColor: vi.fn<CellControls["pickColor"]>(),
  };
}

// A locked value as content: no control to tab to, nothing filled in that
// the file doesn't hold.
describe("createFieldValue", () => {
  it("draws text and integers as the text they are", () => {
    expect(createFieldValue({ type: "text" }, "  A locked door  ").textContent).toBe("A locked door");
    expect(createFieldValue({ type: "integer" }, "42").textContent).toBe("42");
  });

  it("draws a select as its value, and a blank one as nothing rather than its first option", () => {
    expect(createFieldValue({ type: "select", options: ["queued", "done"] }, "queued").textContent).toBe("queued");
    expect(createFieldValue({ type: "select", options: ["queued", "done"] }, "").textContent).toBe("");
  });

  it("draws a checkbox as a mark that shows only when checked, labelled either way", () => {
    const checked = createFieldValue({ type: "checkbox" }, "true");
    expect(checked.getAttribute("aria-label")).toBe("Checked");
    expect((checked.querySelector(".data-table-value-check") as HTMLElement).hidden).toBe(false);
    const unchecked = createFieldValue({ type: "checkbox" }, "false");
    expect(unchecked.getAttribute("aria-label")).toBe("Not checked");
    expect((unchecked.querySelector(".data-table-value-check") as HTMLElement).hidden).toBe(true);
  });

  it("draws a color as a chip of it carrying its hex, and a value that isn't one as the text it is", () => {
    const color = createFieldValue({ type: "color" }, "#F80");
    const chip = color.querySelector<HTMLElement>(".color-chip");
    expect(chip?.style.background).toBe("rgb(255, 136, 0)");
    expect(chip?.style.color).not.toBe("");
    expect(color.textContent).toBe("#ff8800");
    const unreadable = createFieldValue({ type: "color" }, "teal-ish");
    expect(unreadable.querySelector(".color-chip")).toBeNull();
    expect(unreadable.textContent).toBe("teal-ish");
    expect(createFieldValue({ type: "color" }, "").textContent).toBe("");
  });

  it("draws a date and time in local time, and one it can't read as written with a tooltip saying so", () => {
    expect(createFieldValue({ type: "datetime" }, "2026-10-07T12:32:05Z").textContent).toBe(
      display("2026-10-07T12:32:05Z"),
    );
    // A clock time with no zone shows as written.
    expect(createFieldValue({ type: "datetime" }, "2026-12-11T19:00:00").textContent).toBe(
      display(new Date(2026, 11, 11, 19, 0, 0).toISOString()),
    );
    const unreadable = createFieldValue({ type: "datetime" }, "last Tuesday");
    expect(unreadable.textContent).toBe("last Tuesday");
    expect(unreadable.dataset.tooltip).toBe("Not a date Pragma can read, kept as written");
    expect(createFieldValue({ type: "datetime" }, "").textContent).toBe("");
  });

  it("draws a date as its day, and refuses a time after it", () => {
    expect(createFieldValue({ type: "date" }, "2026-12-11").textContent).toBe(dateLabel(new Date(2026, 11, 11)));
    expect(createFieldValue({ type: "date" }, "2026-12-11T10:00").dataset.tooltip).toBe(
      "Not a date Pragma can read, kept as written",
    );
  });

  it("draws a score as its marks, and a value that isn't one as the text it is", () => {
    const score = createFieldValue({ type: "score" }, "3");
    expect(score.querySelectorAll(".score-mark[data-lit]")).toHaveLength(3);
    expect(score.querySelector("button")).toBeNull();
    const unreadable = createFieldValue({ type: "score" }, "7");
    expect(unreadable.querySelector(".score")).toBeNull();
    expect(unreadable.textContent).toBe("7");
  });
});

describe("createCell", () => {
  it("shows a locked value as content, but a media or path value always as its slot", () => {
    const given = controls();
    expect(createCell(column("n", "integer"), "3", vi.fn(), true, given).textContent).toBe("3");
    const onChange = vi.fn();
    createCell(column("frame", "media"), "a.png", onChange, true, given);
    expect(given.media).toHaveBeenCalledWith(expect.objectContaining({ id: "frame" }), "a.png", true, onChange);
    createCell(column("ref", "path"), "notes/", onChange, true, given);
    expect(given.path).toHaveBeenCalledWith("notes/", true, onChange);
  });

  it("hands back each editor's value as text", () => {
    const onChange = vi.fn();
    const select = createCell(column("s", "select", ["a", "b"]), "a", onChange, false, controls()) as HTMLSelectElement;
    select.value = "b";
    select.dispatchEvent(new Event("change"));
    const box = createCell(column("c", "checkbox"), "false", onChange, false, controls()) as HTMLInputElement;
    box.checked = true;
    box.dispatchEvent(new Event("change"));
    const text = createCell(column("t", "integer"), "1", onChange, false, controls()) as HTMLInputElement;
    expect(text.type).toBe("number");
    text.value = "2";
    text.dispatchEvent(new Event("input"));
    expect(onChange.mock.calls).toEqual([["b"], ["true"], ["2"]]);
  });

  it("edits a text value holding line breaks in a field that keeps them, a line of it per line", () => {
    const onChange = vi.fn();
    const field = createCell(column("t", "text"), "First.\n\nSecond.", onChange, false, controls());
    expect(field).toBeInstanceOf(HTMLTextAreaElement);
    expect((field as HTMLTextAreaElement).rows).toBe(3);
    (field as HTMLTextAreaElement).value += "!";
    field.dispatchEvent(new Event("input"));
    expect(onChange).toHaveBeenCalledWith("First.\n\nSecond.!");
    expect(createCell(column("t", "text"), "One line", vi.fn(), false, controls())).toBeInstanceOf(HTMLInputElement);
  });

  it("edits an integer that isn't a number as the text it is, which a number field would empty", () => {
    const odd = createCell(column("n", "integer"), "about 3", vi.fn(), false, controls()) as HTMLInputElement;
    expect([odd.type, odd.value]).toEqual(["text", "about 3"]);
    const plain = createCell(column("n", "integer"), "3", vi.fn(), false, controls()) as HTMLInputElement;
    expect([plain.type, plain.value, plain.step]).toEqual(["number", "3", "1"]);
  });

  it("picks a color from the value it holds now, not the one it was drawn with", () => {
    const given = controls();
    const onChange = vi.fn();
    const button = createCell(column("hue", "color"), "#112233", onChange, false, given);
    button.click();
    given.pickColor.mock.calls[0][2]("#445566");
    button.click();
    expect(given.pickColor.mock.calls[1][1]).toBe("#445566");
    expect(onChange).toHaveBeenCalledWith("#445566");
  });

  it("edits a score with its marks, scaled by its column", () => {
    const onChange = vi.fn();
    const cell = createCell({ ...column("craft", "score"), max: 10 }, "", onChange, false, controls());
    expect(cell.getAttribute("aria-label")).toBe("craft");
    const marks = cell.querySelectorAll<HTMLButtonElement>(".score-mark");
    expect(marks).toHaveLength(10);
    marks[6].click();
    expect(onChange).toHaveBeenCalledWith("7");
  });
});
