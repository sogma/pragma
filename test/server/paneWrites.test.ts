import { describe, expect, it, vi } from "vitest";
import type { HandedWrite } from "../../src/protocol/api.ts";
import { revisionOf } from "../../src/server/spaceFiles.ts";
import { createPaneWrites } from "../../src/server/workArea/paneWrites.ts";

const page = "c".repeat(32);
const { signal } = new AbortController();
const write = (operation = "one", path = "Cast.md"): HandedWrite => ({
  operation,
  path,
  revision: revisionOf("Mara"),
  before: "Mara",
  content: "Mira",
});
// What a site page's save answers with: more than its window sent.
const dates = { created: "2026-01-01T00:00:00.000Z", updated: "2026-01-02T00:00:00.000Z" };
const wrote = { undo: true, saved: { revision: revisionOf("Mira, dated"), dates } };

function setup(timing: Parameters<typeof createPaneWrites>[0] = {}) {
  const panes = createPaneWrites(timing);
  const check = vi.fn(async () => {});
  const save = vi.fn(async (_text: string) => wrote);
  return { panes, check, save, hand: (handed = write(), at = signal) => panes.hand(page, handed, { check, save }, at) };
}

describe("handing a change to the window with the file open", () => {
  it("gives a window waiting for one the change, and only its own window", async () => {
    const { panes, hand } = setup({ askMs: 20 });
    const asked = panes.next(page, signal);
    const other = panes.next("d".repeat(32), signal);
    const handed = hand();
    expect(await asked).toEqual(write());
    expect(await other).toBeUndefined();
    await panes.answer("one", "leave");
    expect(await handed).toBeUndefined();
  });

  it("gives them one by one, and the same one again until it is answered", async () => {
    const { panes, hand } = setup();
    const both = [hand(), hand(write("two"))];
    expect((await panes.next(page, signal))?.operation).toBe("one");
    expect((await panes.next(page, signal))?.operation).toBe("one");
    await panes.answer("one", "leave");
    expect((await panes.next(page, signal))?.operation).toBe("two");
    await panes.answer("two", "leave");
    await Promise.all(both);
  });

  it("answers an ask with nothing after a while, or once a newer one takes its place", async () => {
    const { panes } = setup({ askMs: 20 });
    const first = panes.next(page, signal);
    const second = panes.next(page, signal);
    expect(await first).toBeUndefined();
    expect(await second).toBeUndefined();
  });

  it("makes a change that was taken with the text its pane saved, once", async () => {
    const { panes, check, save, hand } = setup();
    const handed = hand();
    await panes.answer("one", "take");
    expect(check).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
    expect(await panes.save("one", "Cast.md", "Mira\n")).toEqual(wrote.saved);
    expect(await handed).toBe(wrote);
    // Its answer was lost on the way.
    expect(await panes.save("one", "Cast.md", "Mira\n")).toEqual(wrote.saved);
    expect(save).toHaveBeenCalledExactlyOnceWith("Mira\n");
    await expect(panes.save("one", "Cast.md", "Moira")).rejects.toMatchObject({ code: "conflict" });
  });

  it("asks a window about the next change, not again about one it took", async () => {
    const { panes, hand } = setup({ askMs: 20 });
    const first = hand();
    await panes.answer("one", "take");
    expect(await panes.next(page, signal)).toBeUndefined();
    const second = hand(write("two"));
    expect((await panes.next(page, signal))?.operation).toBe("two");
    await panes.answer("two", "leave");
    await panes.save("one", "Cast.md", "Mira");
    await Promise.all([first, second]);
  });

  it("refuses a save of a change never taken, of another file, or unknown", async () => {
    const { panes, save, hand } = setup();
    const handed = hand();
    for (const [operation, path] of [
      ["one", "Cast.md"],
      ["one", "Other.md"],
      ["two", "Cast.md"],
    ])
      await expect(panes.save(operation, path, "Mira")).rejects.toMatchObject({ code: "conflict" });
    await panes.answer("one", "take");
    await expect(panes.save("one", "Other.md", "Mira")).rejects.toMatchObject({ code: "conflict" });
    expect(save).not.toHaveBeenCalled();
    await panes.save("one", "Cast.md", "Mira");
    expect(await handed).toBe(wrote);
  });

  it.each([
    ["changed", "conflict"],
    ["refuse", "busy"],
  ] as const)("refuses the assistant when the window says %s, before or after taking it", async (said, code) => {
    const { panes, save, hand } = setup();
    const before = expect(hand()).rejects.toMatchObject({ code });
    await panes.answer("one", said);
    await before;
    const after = expect(hand(write("two"))).rejects.toMatchObject({ code });
    await panes.answer("two", "take");
    await panes.answer("two", said);
    await after;
    expect(save).not.toHaveBeenCalled();
  });

  it("tells the window before it draws anything that the host refuses the change", async () => {
    const { panes, check, hand } = setup();
    check.mockRejectedValue(new Error("Read-only"));
    const handed = expect(hand()).rejects.toThrow("Read-only");
    await expect(panes.answer("one", "take")).rejects.toThrow("Read-only");
    await handed;
  });

  it("gives up on a window that never answers, or never saves, and refuses its late save", async () => {
    const { panes, save, hand } = setup({ answerMs: 20 });
    await expect(hand()).rejects.toMatchObject({ code: "busy" });
    await expect(panes.answer("one", "take")).rejects.toMatchObject({ code: "conflict" });
    const taken = expect(hand(write("two"))).rejects.toMatchObject({ code: "busy" });
    await panes.answer("two", "take");
    await taken;
    await expect(panes.save("two", "Cast.md", "Mira")).rejects.toMatchObject({ code: "conflict" });
    expect(save).not.toHaveBeenCalled();
  });

  it("lets a stopped turn's change go unless a window already took it", async () => {
    const { panes, hand } = setup();
    const stopping = new AbortController();
    const waiting = expect(hand(write(), stopping.signal)).rejects.toMatchObject({ code: "closed" });
    const taken = hand(write("two"), stopping.signal);
    await panes.answer("two", "take");
    stopping.abort();
    await waiting;
    await panes.save("two", "Cast.md", "Mira");
    expect(await taken).toBe(wrote);
  });

  it("tells the window its save is final when the write fails, and the assistant why", async () => {
    const { panes, save, hand } = setup();
    save.mockRejectedValue(new Error("The disk is full"));
    const handed = expect(hand()).rejects.toThrow("The disk is full");
    await panes.answer("one", "take");
    await expect(panes.save("one", "Cast.md", "Mira")).rejects.toMatchObject({ code: "conflict" });
    await handed;
  });
});
