// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HandedAnswer, HandedWrite, PutFileRequestBody } from "../../../src/protocol/api.ts";
import type * as apiClient from "../../../web/core/apiClient.ts";
import type { ProposalSurface } from "../../../web/services/changeSet.ts";
import { createHandedWrites } from "../../../web/services/handedWrites.ts";
import { assistantSave, createSaveQueue } from "../../../web/services/saveQueue.ts";

const api = vi.hoisted(() => ({
  fetchHandedWrite: vi.fn<typeof apiClient.fetchHandedWrite>(),
  postHandedAnswer: vi.fn<typeof apiClient.postHandedAnswer>(),
  putFile: vi.fn<typeof apiClient.putFile>(),
}));
vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({ ...(await importOriginal<object>()), ...api }));
const { SaveConflictError } = await vi.importActual<typeof apiClient>("../../../web/core/apiClient.ts");

const note = "Cast.md";
const write: HandedWrite = { operation: "one", path: note, revision: "Mara", before: "Mara", content: "Mira" };

// A window with `open` in its tabs and a disk whose revisions are its texts.
function setup({ open = [note], path = note }: { open?: string[]; path?: string } = {}) {
  const disk = new Map([[path, "Mara"]]);
  const saves: [string, PutFileRequestBody["operation"]][] = [];
  const answers: HandedAnswer[] = [];
  api.postHandedAnswer.mockImplementation(async (_operation, answer) => void answers.push(answer));
  api.putFile.mockImplementation(async (at, content, base, source) => {
    saves.push([content, source?.operation]);
    if (base !== disk.get(at)) throw new SaveConflictError("Changed", 409);
    disk.set(at, content);
    return { revision: content };
  });
  const reloadPath = vi.fn(async (at: string) => queue.noteRevision(at, disk.get(at) ?? ""));
  const queue = createSaveQueue({ putFile: api.putFile, onCancelled: (at) => void reloadPath(at) });
  const asked = vi.fn();
  queue.subscribe(({ conflictPaths }) => {
    if (conflictPaths.length) asked(conflictPaths);
  });
  queue.noteRevision(path, "Mara");
  // A pane that takes the change whole, as one undoable edit.
  const propose = vi.fn<ProposalSurface["propose"]>((edit, onSettled) => {
    queue.schedule(edit.path, edit.newContent, undefined, assistantSave(edit));
    onSettled({ accepted: 1, rejected: 0, dropped: 0, replaced: false });
    return 1;
  });
  const decideProposal = vi.fn(() => true);
  const handed = createHandedWrites({
    queue,
    tabs: { openCopies: () => open, reloadPath },
    proposals: { propose, decideProposal },
  });
  // One turn that hands `next` over and ends once the window asks for more.
  async function turn(next: HandedWrite = { ...write, path }): Promise<string> {
    const over = Promise.withResolvers<void>();
    api.fetchHandedWrite.mockResolvedValueOnce(next).mockImplementation(
      (_page, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
          over.resolve();
        }),
    );
    return handed.during(async (page) => {
      await over.promise;
      return page;
    });
  }
  return { asked, disk, saves, answers, queue, reloadPath, propose, decideProposal, handed, turn };
}

beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset();
});

describe("a change handed to this window", () => {
  it("lands in the open pane and is saved under its operation, asked for by the window's own name", async () => {
    const { turn, answers, saves, propose, disk } = setup();
    const page = await turn();
    expect(page).toMatch(/^[0-9a-f]{32}$/);
    expect(api.fetchHandedWrite.mock.calls.every(([asked]) => asked === page)).toBe(true);
    expect(propose).toHaveBeenCalledExactlyOnceWith(
      { path: note, before: "Mara", newContent: "Mira", revision: "Mara", operation: "one" },
      expect.any(Function),
      true,
    );
    expect([answers, saves, disk.get(note)]).toEqual([["take"], [["Mira", "one"]], "Mira"]);
  });

  it("asks only while a turn runs, two turns sharing one ask", async () => {
    const { handed } = setup();
    const signals: AbortSignal[] = [];
    api.fetchHandedWrite.mockImplementation((_page, signal) => {
      signals.push(signal);
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    });
    const [first, second] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const turns = [handed.during(() => first.promise), handed.during(() => second.promise)];
    first.resolve();
    await turns[0];
    expect(signals.map(({ aborted }) => aborted)).toEqual([false]);
    second.resolve();
    await turns[1];
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
  });

  it("leaves a file that isn't open to the host", async () => {
    const { turn, answers, saves, propose } = setup({ open: [] });
    await turn();
    expect(answers).toEqual(["leave"]);
    expect(saves).toEqual([]);
    expect(propose).not.toHaveBeenCalled();
  });

  it("saves the user's own edit first, and then says the file changed", async () => {
    const { turn, answers, saves, queue, propose, reloadPath } = setup();
    queue.schedule(note, "Mine");
    await turn();
    expect([answers, saves]).toEqual([["changed"], [["Mine", undefined]]]);
    expect(propose).not.toHaveBeenCalled();
    expect(reloadPath).not.toHaveBeenCalled();
  });

  it("goes under no edit typed between taking the change and making it", async () => {
    const { turn, answers, saves, queue, propose } = setup();
    api.postHandedAnswer.mockImplementation(async (_operation, answer) => {
      answers.push(answer);
      if (answer === "take") queue.schedule(note, "Mine");
    });
    await turn();
    expect([answers, saves]).toEqual([["take", "changed"], [["Mine", undefined]]]);
    expect(propose).not.toHaveBeenCalled();
  });

  it("refuses while the user's edit can't be saved", async () => {
    const { turn, answers, queue, propose, disk } = setup();
    disk.set(note, "Elsewhere");
    queue.schedule(note, "Mine");
    await turn();
    expect(answers).toEqual(["refuse"]);
    expect(propose).not.toHaveBeenCalled();
    expect(queue.pendingContent(note)).toBe("Mine");
  });

  it("reads a copy that fell behind the disk again, then takes the change", async () => {
    const { turn, answers, saves, disk, reloadPath } = setup();
    disk.set(note, "Mona");
    await turn({ ...write, revision: "Mona", before: "Mona" });
    expect(reloadPath).toHaveBeenCalledOnce();
    expect([answers, saves]).toEqual([["take"], [["Mira", "one"]]]);
  });

  it.each([undefined, 0])(
    "saves it itself for a note no pane shows, or one with nothing to draw (%s)",
    async (shown) => {
      const { turn, answers, saves, propose, reloadPath } = setup();
      propose.mockImplementation(() => shown);
      await turn();
      expect([answers, saves]).toEqual([["take"], [["Mira", "one"]]]);
      expect(reloadPath).toHaveBeenCalledExactlyOnceWith(note);
    },
  );

  it("refuses for a pane that can't take a change, taking back what it drew", async () => {
    const path = "Story.flow.html";
    const locked = setup({ open: [path], path });
    locked.propose.mockImplementation(() => undefined);
    await locked.turn();
    expect([locked.answers, locked.saves]).toEqual([["take", "refuse"], []]);
    const drawn = setup();
    drawn.propose.mockImplementation(() => 2);
    await drawn.turn();
    expect([drawn.answers, drawn.saves]).toEqual([["take", "refuse"], []]);
    expect(drawn.decideProposal).toHaveBeenCalledWith(note, false);
  });

  it("puts the file back as it is on disk when the host refuses the save", async () => {
    const { turn, saves, asked, reloadPath } = setup();
    api.putFile.mockImplementation(async (_path, content, _base, source) => {
      saves.push([content, source?.operation]);
      throw new SaveConflictError("No longer waiting", 409);
    });
    await turn();
    expect(saves).toEqual([["Mira", "one"]]);
    // A held conflict asks the user which version to keep.
    expect(asked).not.toHaveBeenCalled();
    expect(reloadPath).toHaveBeenCalledExactlyOnceWith(note);
  });

  it("keeps what the user typed on top of a refused change, for them to decide", async () => {
    const { turn, queue, asked, reloadPath } = setup();
    api.putFile.mockImplementation(async () => {
      queue.schedule(note, "Mira, and mine");
      throw new SaveConflictError("No longer waiting", 409);
    });
    await turn();
    expect(queue.pendingContent(note)).toBe("Mira, and mine");
    expect(asked).toHaveBeenCalledWith([note]);
    expect(reloadPath).not.toHaveBeenCalled();
  });

  it("asks again after the host was away", async () => {
    vi.useFakeTimers();
    try {
      const { turn, answers } = setup();
      api.fetchHandedWrite.mockRejectedValueOnce(new Error("Network error"));
      const done = turn();
      await vi.advanceTimersByTimeAsync(1000);
      await done;
      expect(answers).toEqual(["take"]);
    } finally {
      vi.useRealTimers();
    }
  });
});
