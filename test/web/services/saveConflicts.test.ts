import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateEntryResponse } from "../../../src/protocol/api.ts";
import { ApiError, type PutFileResponse, postCreateEntry, SaveConflictError } from "../../../web/core/apiClient.ts";
import { createSaveConflicts } from "../../../web/services/saveConflicts.ts";
import { createSaveQueue } from "../../../web/services/saveQueue.ts";

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  postCreateEntry: vi.fn(),
}));
const createFile = vi.mocked(postCreateEntry);

beforeEach(() => {
  createFile.mockReset().mockResolvedValue({ path: "copy.md", type: "file" });
  vi.useFakeTimers({ now: new Date(2026, 8, 24, 14, 32) });
});
afterEach(() => vi.useRealTimers());

async function setup(choice: string | null) {
  const putFile = vi.fn(async (): Promise<PutFileResponse> => ({ revision: "rev-new" }));
  putFile.mockRejectedValueOnce(new SaveConflictError("changed", 409));
  const queue = createSaveQueue({ putFile, delayMs: 10 });
  const pick = vi.fn(async () => choice);
  const reloadPath = vi.fn(async () => {});
  const onCopySaved = vi.fn();
  const notify = vi.fn();
  const conflicts = createSaveConflicts({ queue, dialog: { pick }, reloadPath, onCopySaved, notify });

  queue.noteRevision("notes/song.table.html", "rev-0");
  queue.schedule("notes/song.table.html", "mine");
  await vi.advanceTimersByTimeAsync(10);
  await vi.advanceTimersByTimeAsync(0);
  return { queue, putFile, pick, reloadPath, onCopySaved, notify, conflicts };
}

describe("createSaveConflicts", () => {
  it("offers no copy for a skill's file, which only the skill routes write beside", async () => {
    const putFile = vi.fn(async (): Promise<PutFileResponse> => ({ revision: "rev-new" }));
    putFile.mockRejectedValueOnce(new SaveConflictError("changed", 409));
    const queue = createSaveQueue({ putFile, delayMs: 10 });
    const pick = vi.fn(async (_options: { options: readonly { id: string }[] }) => null);
    const deps = { reloadPath: vi.fn(), onCopySaved: vi.fn(), notify: vi.fn() };
    createSaveConflicts({ queue, dialog: { pick }, ...deps });
    queue.noteRevision(".agents/skills/review/SKILL.md", "rev-0");
    queue.schedule(".agents/skills/review/SKILL.md", "mine");
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(0);
    expect(pick.mock.calls[0][0].options.map((option) => option.id)).toEqual(["discard", "overwrite"]);
  });

  it("asks once when a conflict appears", async () => {
    const { pick } = await setup(null);
    expect(pick).toHaveBeenCalledTimes(1);
  });

  it("keeps the save held when the dialog is closed, and asks again on review", async () => {
    const { queue, pick, conflicts } = await setup(null);
    expect(queue.state().conflictPaths).toEqual(["notes/song.table.html"]);

    conflicts.review();
    await vi.advanceTimersByTimeAsync(0);
    expect(pick).toHaveBeenCalledTimes(2);
  });

  it("keep both saves a conflicted copy beside the file, still of the same kind, then reloads", async () => {
    const { queue, reloadPath, onCopySaved } = await setup("copy");

    expect(createFile).toHaveBeenCalledWith(
      "notes",
      "song (conflicted copy 2026-09-24 1432).table.html",
      "file",
      "mine",
    );
    expect(onCopySaved).toHaveBeenCalled();
    expect(queue.hasPending()).toBe(false);
    expect(reloadPath).toHaveBeenCalledWith("notes/song.table.html");
  });

  it("keeps a conflict held if more edits arrived while Keep both saved the copy", async () => {
    const copy = Promise.withResolvers<CreateEntryResponse>();
    createFile.mockReturnValueOnce(copy.promise);
    const { queue, reloadPath, onCopySaved } = await setup("copy");
    expect(createFile).toHaveBeenCalledWith("notes", expect.any(String), "file", "mine");
    const path = "notes/song.table.html";
    queue.schedule(path, "mine and more");
    copy.resolve({ path: "copy.table.html", type: "file" });
    await vi.advanceTimersByTimeAsync(0);

    expect(onCopySaved).toHaveBeenCalledOnce();
    expect(queue.state().conflictPaths).toEqual([path]);
    expect(queue.pendingContent(path)).toBe("mine and more");
    expect(reloadPath).not.toHaveBeenCalled();
  });

  it("steps around a copy name that is already taken", async () => {
    const putFile = vi.fn(async (): Promise<PutFileResponse> => ({ revision: "r" }));
    putFile.mockRejectedValueOnce(new SaveConflictError("changed", 409));
    const queue = createSaveQueue({ putFile, delayMs: 10 });
    createFile.mockRejectedValueOnce(new ApiError("Already exists", 409));
    createSaveConflicts({
      queue,
      dialog: { pick: async () => "copy" },
      reloadPath: async () => {},
      onCopySaved: () => {},
      notify: () => {},
    });
    queue.schedule("a.md", "mine");
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(0);

    expect(createFile).toHaveBeenLastCalledWith("", "a (conflicted copy 2026-09-24 1432 2).md", "file", "mine");
  });

  it("keeps the save held if the copy can't be written", async () => {
    const { queue, notify, reloadPath } = await setup(null);
    createFile.mockRejectedValue(new Error("disk full"));
    const conflicts = createSaveConflicts({
      queue,
      dialog: { pick: async () => "copy" },
      reloadPath,
      onCopySaved: () => {},
      notify,
    });
    conflicts.review();
    await vi.advanceTimersByTimeAsync(0);

    expect(notify).toHaveBeenCalledWith(expect.stringContaining("disk full"));
    expect(queue.hasPending("notes/song.table.html")).toBe(true);
    expect(reloadPath).not.toHaveBeenCalled();
  });

  it("use the file as it is now drops the edits and reloads", async () => {
    const { queue, reloadPath, putFile } = await setup("discard");
    expect(queue.hasPending()).toBe(false);
    expect(reloadPath).toHaveBeenCalledWith("notes/song.table.html");
    expect(putFile).toHaveBeenCalledTimes(1);
  });

  it("keep your version writes it with no base", async () => {
    const { queue, putFile, reloadPath } = await setup("overwrite");
    await vi.advanceTimersByTimeAsync(1);
    expect(putFile).toHaveBeenLastCalledWith("notes/song.table.html", "mine", undefined, undefined);
    expect(queue.hasPending()).toBe(false);
    expect(reloadPath).not.toHaveBeenCalled();
  });
});
