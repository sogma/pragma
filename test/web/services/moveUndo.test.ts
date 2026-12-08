import { describe, expect, it, vi } from "vitest";
import type { MoveEntryResponse } from "../../../src/protocol/api.ts";
import type { EntryMove } from "../../../web/services/entryMove.ts";
import { createMoveUndo, type MoveUndoDeps } from "../../../web/services/moveUndo.ts";

// The server stands in as a function of each move: by default every move
// lands where it was sent and reports nothing more.
function harness(respond: (move: EntryMove) => MoveEntryResponse | undefined = ({ to }) => ({ path: to })) {
  const calls: { moves: EntryMove[]; failed: string }[] = [];
  const deps = {
    move: vi.fn(async (moves: readonly EntryMove[], failed: string) => {
      calls.push({ moves: [...moves], failed });
      return moves.map(respond);
    }),
    announce: vi.fn(),
    changed: vi.fn(),
  } satisfies MoveUndoDeps;
  return { undo: createMoveUndo(deps), deps, calls };
}

const announced = (deps: MoveUndoDeps) => vi.mocked(deps.announce).mock.calls.map(([text]) => text);

describe("taking moves back", () => {
  it("moves each entry back in reverse order, passing the place and paths its move reported", async () => {
    const { undo, calls } = harness();
    const moves = [
      { from: "notes/a.md", to: "drafts/a.md" },
      { from: "notes/b.md", to: "drafts/b.md" },
    ];
    const rewrites = { "index.md": [{ was: "notes/a.md", now: "drafts/a.md" }] };
    undo.record("move", moves, [
      { path: "drafts/a.md", wasAfter: null, rewrites },
      { path: "drafts/b.md", wasAfter: "a.md" },
    ]);

    await undo.take("undo");

    expect(calls[0]).toEqual({
      moves: [
        { from: "drafts/b.md", to: "notes/b.md", after: "a.md" },
        { from: "drafts/a.md", to: "notes/a.md", after: null, restore: rewrites },
      ],
      failed: "Couldn't undo the moves.",
    });
    expect(undo.next("undo")).toBeUndefined();
    expect(undo.next("redo")).toBe("move");
  });

  it("redoes with what the move back reported, and Undo takes that back again", async () => {
    const back = { "index.md": [{ was: "drafts/a.md", now: "notes/a.md" }] };
    const { undo, calls } = harness(({ to }) =>
      to === "notes/a.md" ? { path: to, wasAfter: "x.md", rewrites: back } : { path: to },
    );
    undo.record("move", [{ from: "notes/a.md", to: "drafts/a.md" }], [{ path: "drafts/a.md" }]);

    await undo.take("undo");
    await undo.take("redo");

    expect(calls[1].moves).toEqual([{ from: "notes/a.md", to: "drafts/a.md", after: "x.md", restore: back }]);
    expect(calls[1].failed).toBe("Couldn't redo the move.");
    expect(undo.next("undo")).toBe("move");
    expect(undo.next("redo")).toBeUndefined();
  });

  it("forgets what Redo held once another move is made", async () => {
    const { undo } = harness();
    undo.record("move", [{ from: "a.md", to: "f/a.md" }], [{ path: "f/a.md" }]);
    await undo.take("undo");
    expect(undo.next("redo")).toBe("move");

    undo.record("rename", [{ from: "b.md", to: "c.md" }], [{ path: "c.md" }]);

    expect(undo.next("redo")).toBeUndefined();
    expect(undo.next("undo")).toBe("rename");
  });

  it("keeps only the moves that landed, and none of a step whose moves all stayed", async () => {
    const { undo, deps } = harness(({ from }) => (from === "f/b.md" ? undefined : { path: "x" }));
    undo.record(
      "move",
      [
        { from: "a.md", to: "f/a.md" },
        { from: "b.md", to: "f/b.md" },
      ],
      [{ path: "f/a.md" }, undefined],
    );
    expect(announced(deps).at(-1)).toBe("Moved a.md to f.");

    expect(deps.changed).toHaveBeenCalledTimes(1);

    vi.mocked(deps.move).mockImplementationOnce(async (moves) => moves.map(() => undefined));
    await undo.take("undo");
    expect(undo.next("undo")).toBeUndefined();
    expect(undo.next("redo")).toBeUndefined();
    // The step it dropped changed what Undo offers, though nothing moved.
    expect(deps.changed).toHaveBeenCalledTimes(2);

    undo.record("move", [{ from: "c.md", to: "f/c.md" }], [undefined]);
    expect(undo.next("undo")).toBeUndefined();
    expect(deps.changed).toHaveBeenCalledTimes(2);
  });

  it("runs a second press after the first has landed", async () => {
    const { undo, deps } = harness();
    let release = () => {};
    vi.mocked(deps.move).mockImplementationOnce(
      (moves) =>
        new Promise((resolve) => {
          release = () => resolve(moves.map(({ to }) => ({ path: to })));
        }),
    );
    undo.record("move", [{ from: "a.md", to: "f/a.md" }], [{ path: "f/a.md" }]);
    undo.record("move", [{ from: "b.md", to: "f/b.md" }], [{ path: "f/b.md" }]);

    const first = undo.take("undo");
    const second = undo.take("undo");
    await Promise.resolve();
    expect(deps.move).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, second]);

    expect(vi.mocked(deps.move).mock.calls.map(([moves]) => moves[0].from)).toEqual(["f/b.md", "f/a.md"]);
  });

  it("goes on after a step whose move threw", async () => {
    const { undo, deps } = harness();
    undo.record("move", [{ from: "a.md", to: "f/a.md" }], [{ path: "f/a.md" }]);
    undo.record("move", [{ from: "b.md", to: "f/b.md" }], [{ path: "f/b.md" }]);
    vi.mocked(deps.move).mockRejectedValueOnce(new Error("offline"));

    await expect(undo.take("undo")).rejects.toThrow("offline");
    expect(deps.changed).toHaveBeenCalledTimes(3);
    await undo.take("undo");

    expect(vi.mocked(deps.move).mock.calls.at(-1)?.[0][0].from).toBe("f/a.md");
  });
});

describe("what each step says", () => {
  it("names the entry and its folder, the space's top by the space's name, and a rename by both names", async () => {
    const { undo, deps } = harness();
    undo.record("move", [{ from: "drafts/a.md", to: "a.md" }], [{ path: "a.md" }]);
    undo.record(
      "move",
      [
        { from: "a.md", to: "projects/drafts/a.md" },
        { from: "b.md", to: "projects/drafts/b.md" },
      ],
      [{ path: "projects/drafts/a.md" }, { path: "projects/drafts/b.md" }],
    );
    undo.record("rename", [{ from: "notes/a.md", to: "notes/b.md" }], [{ path: "notes/b.md" }]);
    await undo.take("undo");
    await undo.take("undo");
    await undo.take("redo");

    expect(announced(deps)).toEqual([
      "Moved a.md to Space.",
      "Moved 2 items to drafts.",
      "Renamed a.md to b.md.",
      "Renamed b.md back to a.md.",
      "Moved 2 items back to Space.",
      "Moved 2 items to drafts.",
    ]);
  });

  it("leaves the folder out when the entries went back to different ones", async () => {
    const { undo, deps } = harness();
    undo.record(
      "move",
      [
        { from: "one/a.md", to: "f/a.md" },
        { from: "two/b.md", to: "f/b.md" },
      ],
      [{ path: "f/a.md" }, { path: "f/b.md" }],
    );
    await undo.take("undo");
    expect(announced(deps).at(-1)).toBe("Moved 2 items back.");
  });
});
