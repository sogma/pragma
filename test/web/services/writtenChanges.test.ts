// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WrittenChange } from "../../../src/protocol/api.ts";
import { createWrittenChanges } from "../../../web/services/writtenChanges.ts";

const change = (operation: string, path: string, more: Partial<WrittenChange> = {}): WrittenChange => ({
  operation,
  path,
  state: "made",
  undo: true,
  ...more,
});

// The host's half: an Undo of the change a file holds, and no other.
function setup(written: WrittenChange[]) {
  let now = written;
  const undo = vi.fn(async (operation: string) => {
    const at = now.find((each) => each.operation === operation);
    const last = now.findLast((each) => each.path === at?.path && each.state !== "undone");
    if (last?.operation !== operation) throw new Error("It has changed since, so this can't be undone.");
    now = now.map(({ undo, ...each }) =>
      each.operation === operation ? { ...each, state: "undone" as const } : { ...each, ...(undo && { undo }) },
    );
    return now;
  });
  const open = vi.fn();
  const card = createWrittenChanges({ undo, open }, written);
  const text = (selector: string) => [...card.querySelectorAll(selector)].map((each) => each.textContent);
  const rows = () =>
    [...card.querySelectorAll(".chat-change")].map((row) => row.querySelector(".chat-change-meta")?.textContent);
  const button = (label: string) =>
    [...card.querySelectorAll<HTMLButtonElement>("button")].find(
      (each) => each.getAttribute("aria-label") === label || each.textContent === label,
    );
  return { card, undo, open, text, rows, button, head: () => text(".chat-changes-head")[0] };
}

afterEach(() => vi.restoreAllMocks());

describe("the changes a turn made in the space", () => {
  it("lists each file once, and takes back its changes newest first", async () => {
    const { undo, rows, button, head } = setup([
      change("one", "New.md", { created: true }),
      change("two", "Cast.md"),
      change("three", "New.md"),
    ]);
    expect([head(), rows()]).toEqual(["Made 2 changes.", ["Created", "Edited"]]);
    button("Move to the Trash")?.click();
    await vi.waitFor(() => expect(rows()).toEqual(["In the Trash", "Edited"]));
    expect(undo.mock.calls).toEqual([["three"], ["one"]]);
    expect([head(), button("Move to the Trash"), button("Undo all")]).toEqual([
      "Made 2 changes. Undid 1.",
      undefined,
      undefined,
    ]);
    button("Undo")?.click();
    await vi.waitFor(() => expect(head()).toBe("Undid all 2 changes."));
  });

  it("undoes them all at once, the last file first", async () => {
    const { undo, button, head } = setup([change("one", "A.md"), change("two", "B.md")]);
    button("Undo all")?.click();
    expect(button("Undo all")?.disabled).toBe(true);
    await vi.waitFor(() => expect(head()).toBe("Undid all 2 changes."));
    expect(undo.mock.calls).toEqual([["two"], ["one"]]);
  });

  it("offers no Undo for one that can't be put back, and says when it can't tell", () => {
    const { card, rows, button, text } = setup([
      change("one", "A.md", { undo: undefined }),
      change("two", "B.md", { state: "unsure", undo: undefined }),
    ]);
    expect([button("Undo"), button("Undo all")]).toEqual([undefined, undefined]);
    expect(rows()).toEqual(["Edited", "Check this file"]);
    expect(text(".is-warning")[0]).toContain("may not be in it");
    expect(card.querySelector<HTMLElement>(".chat-change:last-child")?.dataset.state).toBe("changed");
  });

  it("says why an Undo was refused, and keeps offering it", async () => {
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    const { undo, button, rows } = setup([change("one", "A.md")]);
    undo.mockRejectedValueOnce(new Error("“A.md” has changed since."));
    button("Undo")?.click();
    await vi.waitFor(() => expect(alert).toHaveBeenCalledWith("“A.md” has changed since."));
    expect([rows(), button("Undo")?.disabled]).toEqual([["Edited"], false]);
  });

  it("opens a file, but not one that is in the Trash", () => {
    const { card, open } = setup([
      change("one", "A.md"),
      { operation: "two", path: "B.md", created: true, state: "undone" },
    ]);
    const [a, b] = card.querySelectorAll<HTMLButtonElement>(".chat-change-open");
    a.click();
    expect(open).toHaveBeenCalledExactlyOnceWith("A.md", false);
    expect(b.disabled).toBe(true);
  });

  it("shows a new folder as one, and takes it back without the Trash", async () => {
    const { card, open, rows, button, head } = setup([change("one", "Story/Cast", { created: true, folder: true })]);
    expect([head(), rows(), button("Move to the Trash")]).toEqual(["Made 1 change.", ["Created"], undefined]);
    card.querySelector<HTMLButtonElement>(".chat-change-open")?.click();
    expect(open).toHaveBeenCalledExactlyOnceWith("Story/Cast", true);
    button("Undo")?.click();
    await vi.waitFor(() => expect(rows()).toEqual(["Undone"]));
    expect(card.querySelector<HTMLButtonElement>(".chat-change-open")?.disabled).toBe(true);
  });
});
