import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CanvasFileResponse,
  type FileResponse,
  type PutFileResponse,
  SaveConflictError,
} from "../../../web/core/apiClient.ts";
import {
  createSaveQueue,
  describeUnsaved,
  guardUnload,
  readPastSaves,
  type SaveSource,
} from "../../../web/services/saveQueue.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(delayMs = 500) {
  let written = 0;
  const putFile = vi.fn(
    async (
      _path: string,
      _content: string,
      _baseRevision?: string,
      _source?: SaveSource | { canvasImport: string },
    ): Promise<PutFileResponse> => ({
      revision: `rev-${++written}`,
    }),
  );
  const onSaved = vi.fn();
  const queue = createSaveQueue({ putFile, onSaved, delayMs });
  return { queue, putFile, onSaved };
}

describe("createSaveQueue", () => {
  it("commits an import only against its staged base and uses its revision for the next edit", async () => {
    const { queue, putFile, onSaved } = setup();
    queue.noteRevision("a", "initial");
    await expect(queue.writeImport("a", "new", "stale", "token")).rejects.toThrow("changed");
    expect(putFile).not.toHaveBeenCalled();
    await queue.writeImport("a", "new", "initial", "token");
    expect(putFile).toHaveBeenCalledWith("a", "new", "initial", { canvasImport: "token" });
    expect(onSaved).toHaveBeenCalledWith("a", "new");
    await queue.saveNow("a", "undo");
    expect(putFile).toHaveBeenLastCalledWith("a", "undo", "rev-1", undefined);
  });

  it("waits for a failed import without queuing or retrying the uncommitted edit", async () => {
    const { queue, putFile, onSaved } = setup();
    queue.noteRevision("a", "initial");
    putFile.mockRejectedValueOnce(new Error("Invalid image"));
    const write = queue.writeImport("a", "new", "initial", "token");
    expect(queue.settledRevision("a")).toBeUndefined();
    await expect(queue.flush()).resolves.toBe(true);
    await expect(write).rejects.toThrow("Invalid image");
    expect(queue.settledRevision("a")).toBe("initial");
    await vi.runAllTimersAsync();
    expect(putFile).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("holds a concurrent edit made before the imported layer landed", async () => {
    const { queue, putFile } = setup();
    queue.noteRevision("a", "initial");
    const write = queue.writeImport("a", "new", "initial", "token");
    queue.schedule("a", "other");
    await expect(queue.flush("a")).resolves.toBe(false);
    await write;
    expect(putFile).toHaveBeenCalledTimes(1);
    expect(queue.pendingContent("a")).toBe("other");
    expect(queue.state().conflictPaths).toEqual(["a"]);
  });

  it("holds a flush and the unload for an edit still being made, and writes what it schedules", async () => {
    const { queue, putFile } = setup();
    const made = Promise.withResolvers<void>();
    queue.expect("a", made.promise);
    expect([queue.hasPending(), queue.hasPending("a"), queue.hasPending("b")]).toEqual([true, true, false]);
    await expect(queue.flush("b")).resolves.toBe(true);
    const flushed = queue.flush();
    await vi.advanceTimersByTimeAsync(1000);
    expect(putFile).not.toHaveBeenCalled();
    queue.schedule("a", "drawn");
    made.resolve();
    await expect(flushed).resolves.toBe(true);
    expect(putFile).toHaveBeenCalledExactlyOnceWith("a", "drawn", undefined, undefined);
    expect(queue.hasPending()).toBe(false);
  });

  it("expedites one write without waiting for unrelated writes or the edit that requested it", async () => {
    const { queue, putFile } = setup();
    const other = Promise.withResolvers<PutFileResponse>();
    putFile.mockReturnValueOnce(other.promise);
    const saving = queue.saveNow("other", "still sending");
    const made = Promise.withResolvers<void>();
    queue.expect("a", made.promise);
    queue.schedule("a", "drawn");
    await queue.expedite("a");
    expect(putFile).toHaveBeenLastCalledWith("a", "drawn", undefined, undefined);
    expect(queue.hasPending("other")).toBe(true);
    made.resolve();
    other.resolve({ revision: "saved" });
    await saving;
    await vi.runAllTimersAsync();
    expect(putFile).toHaveBeenCalledTimes(2);
  });

  it("leaves a paused or failing write on its own schedule", async () => {
    const { queue, putFile } = setup();
    const resume = queue.pause("a");
    queue.schedule("a", "held");
    await queue.expedite("a");
    expect(putFile).not.toHaveBeenCalled();
    resume();
    putFile.mockRejectedValueOnce(new Error("offline"));
    await queue.expedite("a");
    queue.schedule("a", "newer");
    await queue.expedite("a");
    expect(putFile).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    expect(putFile).toHaveBeenLastCalledWith("a", "newer", undefined, undefined);
  });

  it("lets go of an edit that was never made", async () => {
    const { queue } = setup();
    queue.expect("a", Promise.reject(new Error("no")));
    await expect(queue.flush("a")).resolves.toBe(true);
    expect(queue.hasPending()).toBe(false);
  });

  it("guards unload while a save is in flight, until the server acknowledges it", async () => {
    const { queue, putFile } = setup();
    const write = Promise.withResolvers<PutFileResponse>();
    putFile.mockReturnValueOnce(write.promise);
    const target = new EventTarget();
    guardUnload(queue, target);
    const canLeave = () => target.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    const saving = queue.saveNow("a.md", "unsaved");
    expect(queue.hasPending("a.md")).toBe(true);
    expect(canLeave()).toBe(false);
    write.resolve({ revision: "saved" });
    await saving;
    expect(canLeave()).toBe(true);
  });

  it("writes after the delay, once, with the latest content for that path", async () => {
    const { queue, putFile, onSaved } = setup();
    queue.schedule("a.md", "one");
    queue.schedule("a.md", "two");
    expect(queue.hasPending("a.md")).toBe(true);

    await vi.advanceTimersByTimeAsync(499);
    expect(putFile).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(putFile).toHaveBeenCalledTimes(1);
    expect(putFile).toHaveBeenCalledWith("a.md", "two", undefined, undefined);
    expect(onSaved).toHaveBeenCalledWith("a.md", "two");
    expect(queue.hasPending()).toBe(false);
  });

  it("names what wrote a save, through the typing that joins it before it goes", async () => {
    const { queue, putFile } = setup();
    queue.schedule("a.md", "restored", undefined, { source: "restored" });
    queue.schedule("a.md", "restored, then typed");
    await vi.advanceTimersByTimeAsync(500);
    expect(putFile).toHaveBeenLastCalledWith("a.md", "restored, then typed", undefined, { source: "restored" });

    queue.schedule("a.md", "typed alone");
    await vi.advanceTimersByTimeAsync(500);
    expect(putFile).toHaveBeenLastCalledWith("a.md", "typed alone", "rev-1", undefined);
  });

  it("keeps separate timers per path — a second path never drops the first", async () => {
    const { queue, putFile } = setup();
    queue.schedule("a.md", "A");
    queue.schedule("b.md", "B");

    await vi.advanceTimersByTimeAsync(500);

    expect(putFile.mock.calls.map((call) => call[0])).toEqual(["a.md", "b.md"]);
  });

  it("flush() writes everything pending immediately and resolves once written", async () => {
    const { queue, putFile } = setup();
    queue.schedule("a.md", "A");
    queue.schedule("b.md", "B");

    await queue.flush();

    expect(putFile).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(putFile).toHaveBeenCalledTimes(2); // the timers were cancelled, nothing writes twice
  });

  it("flush(path) writes only that path", async () => {
    const { queue, putFile } = setup();
    queue.schedule("a.md", "A");
    queue.schedule("b.md", "B");

    await queue.flush("a.md");

    expect(putFile).toHaveBeenCalledTimes(1);
    expect(queue.hasPending("b.md")).toBe(true);
  });

  it("calls onWritten with the server's dates, and drops a superseded callback", async () => {
    const { queue, putFile } = setup();
    putFile.mockResolvedValueOnce({ revision: "rev-d", dates: { created: "2026-09-10", updated: "2026-09-11" } });
    const first = vi.fn();
    const second = vi.fn();
    queue.schedule("a.md", "one", first);
    queue.schedule("a.md", "two", second);

    await queue.flush();

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith({ created: "2026-09-10", updated: "2026-09-11" });
  });

  // An edit landing while flush's own write is out must not stay queued:
  // flush would report the file unwritten, refusing the move, while the
  // status bar shows nothing failing.
  it("flush() writes again an edit that arrived while its write was out", async () => {
    let release: () => void = () => {};
    const putFile = vi.fn(
      (_path: string, content: string, _base?: string) =>
        new Promise<PutFileResponse>((resolve) => {
          release = () => resolve({ revision: `after-${content}` });
        }),
    );
    const queue = createSaveQueue({ putFile, delayMs: 10 });
    queue.schedule("a.md", "one");
    const flushed = queue.flush();
    await Promise.resolve();
    queue.schedule("a.md", "two");
    release();
    await vi.advanceTimersByTimeAsync(0);
    release();

    expect(await flushed).toBe(true);
    expect(putFile).toHaveBeenLastCalledWith("a.md", "two", "after-one", undefined);
    expect(queue.hasPending()).toBe(false);
  });

  it("flush() also waits for a write the timer already started", async () => {
    let release: () => void = () => {};
    const putFile = vi.fn(
      () =>
        new Promise<PutFileResponse>((resolve) => {
          release = () => resolve({ revision: "rev-1" });
        }),
    );
    const queue = createSaveQueue({ putFile, delayMs: 10 });
    queue.schedule("a.md", "A");
    await vi.advanceTimersByTimeAsync(10);
    expect(putFile).toHaveBeenCalledTimes(1);

    let flushed = false;
    const flushing = queue.flush().then(() => {
      flushed = true;
    });
    await Promise.resolve();
    expect(flushed).toBe(false);
    release();
    await flushing;
    expect(flushed).toBe(true);
  });
  // A failed write (a 401, a disk error) and a good 204 must not return the
  // same value, or the queue reports every failed write as saved and drops
  // the only copy of the content.
  describe("a write that fails", () => {
    it("does not report the path as saved", async () => {
      const { queue, putFile, onSaved } = setup();
      putFile.mockRejectedValueOnce(new Error("Unauthorized"));
      queue.schedule("a.md", "one");

      await queue.flush();

      expect(onSaved).not.toHaveBeenCalled();
      expect(queue.state().failedPaths).toEqual(["a.md"]);
      expect(queue.state().message).toBe("Unauthorized");
    });

    it("keeps the content and retries it, unchanged, on a backoff", async () => {
      const { queue, putFile, onSaved } = setup();
      putFile.mockRejectedValueOnce(new Error("Unauthorized"));
      queue.schedule("a.md", "one");
      await queue.flush();

      expect(queue.hasPending("a.md")).toBe(true);
      expect(queue.pendingContent("a.md")).toBe("one");

      await vi.advanceTimersByTimeAsync(1_000);

      expect(putFile).toHaveBeenNthCalledWith(2, "a.md", "one", undefined, undefined);
      expect(onSaved).toHaveBeenCalledWith("a.md", "one");
      expect(queue.state().failedPaths).toEqual([]);
      expect(queue.hasPending("a.md")).toBe(false);
    });

    it("still names what wrote the save, alone or with typing on top", async () => {
      const { queue, putFile } = setup();
      const source = { source: "assistant", operation: "one" } as const;
      queue.noteRevision("a.md", "rev-0");
      for (const typed of [undefined, "theirs, then typed"]) {
        putFile.mockRejectedValueOnce(new Error("Network error"));
        queue.schedule("a.md", "theirs", undefined, source);
        const saved = queue.flush("a.md");
        if (typed) queue.schedule("a.md", typed);
        await saved;
        await vi.runAllTimersAsync();
        expect(putFile).toHaveBeenLastCalledWith("a.md", typed ?? "theirs", expect.anything(), source);
      }
    });

    it("lets a newer edit supersede the content being retried", async () => {
      const { queue, putFile } = setup();
      putFile.mockRejectedValueOnce(new Error("offline"));
      queue.schedule("a.md", "one");
      await queue.flush();

      queue.schedule("a.md", "two");
      await queue.flush();

      expect(putFile).toHaveBeenLastCalledWith("a.md", "two", undefined, undefined);
      expect(queue.hasPending()).toBe(false);
    });

    it("makes flush() resolve false, so a caller that needs the file on disk can stop", async () => {
      const { queue, putFile } = setup();
      putFile.mockRejectedValue(new Error("ENOSPC"));
      queue.schedule("a.md", "one");

      expect(await queue.flush()).toBe(false);

      putFile.mockResolvedValue({ revision: "rev-1" });
      expect(await queue.flush()).toBe(true);
    });

    it("never rejects out of flush(), so navigation keeps working while the server is down", async () => {
      const { queue, putFile } = setup();
      putFile.mockRejectedValue(new Error("network"));
      queue.schedule("a.md", "one");

      await expect(queue.flush()).resolves.toBe(false);
    });

    it("waits out the backoff rather than retrying on every keystroke", async () => {
      const { queue, putFile } = setup();
      putFile.mockRejectedValue(new Error("offline"));
      queue.schedule("a.md", "one");
      await queue.flush();
      expect(putFile).toHaveBeenCalledTimes(1);

      queue.schedule("a.md", "two");
      await vi.advanceTimersByTimeAsync(500); // the ordinary debounce would have fired here
      expect(putFile).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(500); // 1_000ms: the first backoff step
      expect(putFile).toHaveBeenCalledTimes(2);
    });
  });

  describe("revisions", () => {
    it("names the noted revision as the base, then the one each write lands at", async () => {
      const { queue, putFile } = setup();
      queue.noteRevision("a.md", "rev-0");
      queue.schedule("a.md", "one");
      await vi.advanceTimersByTimeAsync(500);
      queue.schedule("a.md", "two");
      await vi.advanceTimersByTimeAsync(500);

      expect(putFile).toHaveBeenNthCalledWith(1, "a.md", "one", "rev-0", undefined);
      expect(putFile).toHaveBeenNthCalledWith(2, "a.md", "two", "rev-1", undefined);
    });

    it("answers the settled revision only while nothing is pending, in flight, held or paused", async () => {
      let release: () => void = () => {};
      const putFile = vi.fn(
        (_path: string, _content: string, _base?: string) =>
          new Promise<PutFileResponse>((resolve) => {
            release = () => resolve({ revision: "rev-1" });
          }),
      );
      const queue = createSaveQueue({ putFile, delayMs: 10 });
      queue.noteRevision("a.md", "rev-0");
      expect(queue.settledRevision("a.md")).toBe("rev-0");

      queue.schedule("a.md", "one");
      expect(queue.settledRevision("a.md")).toBeUndefined();
      await vi.advanceTimersByTimeAsync(10);
      expect(queue.settledRevision("a.md")).toBeUndefined(); // in flight
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(queue.settledRevision("a.md")).toBe("rev-1");

      const resume = queue.pause("a.md");
      expect(queue.settledRevision("a.md")).toBeUndefined();
      resume();
      expect(queue.settledRevision("a.md")).toBe("rev-1");

      putFile.mockRejectedValueOnce(new SaveConflictError("changed", 409));
      queue.schedule("a.md", "two");
      await vi.advanceTimersByTimeAsync(10);
      expect(queue.state().conflictPaths).toEqual(["a.md"]);
      expect(queue.settledRevision("a.md")).toBeUndefined();
    });

    it("answers the content of a write under way until it lands, or the newer edit queued behind it", async () => {
      let land: () => void = () => {};
      const putFile = vi.fn(
        () =>
          new Promise<PutFileResponse>((resolve) => {
            land = () => resolve({ revision: "rev-1" });
          }),
      );
      const queue = createSaveQueue({ putFile, delayMs: 10 });
      queue.schedule("a.md", "one");
      await vi.advanceTimersByTimeAsync(10);
      expect(putFile).toHaveBeenCalledTimes(1);
      expect(queue.pendingContent("a.md")).toBe("one");
      queue.schedule("a.md", "two");
      expect(queue.pendingContent("a.md")).toBe("two");
      land();
      await vi.advanceTimersByTimeAsync(10);
      expect(queue.pendingContent("a.md")).toBe("two");
      land();
      await vi.advanceTimersByTimeAsync(0);
      expect(queue.pendingContent("a.md")).toBeUndefined();
    });

    it("ignores a revision noted while a write is pending — that content predates it", async () => {
      const { queue, putFile } = setup();
      queue.noteRevision("a.md", "rev-0");
      queue.schedule("a.md", "one");
      queue.noteRevision("a.md", "rev-newer");
      await vi.advanceTimersByTimeAsync(500);

      expect(putFile).toHaveBeenCalledWith("a.md", "one", "rev-0", undefined);
    });

    it("sends one write per path at a time, so the second names the first's result", async () => {
      let release: () => void = () => {};
      const putFile = vi.fn(
        (_path: string, content: string, _base?: string) =>
          new Promise<PutFileResponse>((resolve) => {
            release = () => resolve({ revision: `after-${content}` });
          }),
      );
      const queue = createSaveQueue({ putFile, delayMs: 10 });
      queue.noteRevision("a.md", "rev-0");
      queue.schedule("a.md", "one");
      await vi.advanceTimersByTimeAsync(10);
      queue.schedule("a.md", "two");
      await vi.advanceTimersByTimeAsync(10);
      expect(putFile).toHaveBeenCalledTimes(1);

      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(putFile).toHaveBeenLastCalledWith("a.md", "two", "after-one", undefined);
    });

    it("follows edits from the old pane until it remounts and lets a new file take the old name", async () => {
      const { queue, putFile } = setup();
      queue.noteRevision("dir/a.md", "rev-0");
      const written = vi.fn();
      await queue.withMove(["dir"], async (moved) => {
        expect(queue.settledRevision("dir/a.md")).toBeUndefined();
        queue.schedule("dir/a.md", "one", undefined, { source: "assistant" });
        queue.schedule("dir2/b.md", "unrelated");
        expect(await queue.flush()).toBe(false);
        expect(putFile).toHaveBeenCalledExactlyOnceWith("dir2/b.md", "unrelated", undefined, undefined);

        moved("dir", "other");
        expect(queue.pendingContent("other/a.md")).toBe("one");
        queue.schedule("dir/a.md", "two", written);
      });
      queue.noteRevision("dir/a.md", "fresh");
      queue.schedule("dir/a.md", "new");
      await vi.runAllTimersAsync();
      expect(putFile).toHaveBeenCalledTimes(3);
      expect(putFile).toHaveBeenCalledWith("other/a.md", "two", "rev-0", { source: "assistant" });
      expect(written).toHaveBeenCalledOnce();
      expect(putFile).toHaveBeenCalledWith("dir/a.md", "new", "fresh", undefined);
    });

    it("keeps a publish and a move from starting on the same file", async () => {
      const { queue } = setup();
      const resume = queue.pause("dir/a.md");
      expect(await queue.withMove(["dir"], vi.fn())).toContain("publishing");
      resume();
      await queue.withMove(["dir"], async () => {
        expect(await queue.flush("dir/a.md")).toBe(false);
        expect(await queue.flush("b.md")).toBe(true);
      });
      expect(await queue.flush("dir/a.md")).toBe(true);
    });
  });

  describe("conflicts", () => {
    function conflicted() {
      const context = setup();
      context.putFile.mockRejectedValueOnce(new SaveConflictError("changed", 409));
      context.queue.noteRevision("a.md", "rev-0");
      context.queue.schedule("a.md", "mine");
      return context;
    }

    it("holds a refused save instead of retrying or dropping it", async () => {
      const { queue, putFile, onSaved } = conflicted();
      await vi.advanceTimersByTimeAsync(500);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(putFile).toHaveBeenCalledTimes(1);
      expect(onSaved).not.toHaveBeenCalled();
      expect(queue.state()).toMatchObject({ conflictPaths: ["a.md"], failedPaths: [] });
      expect(queue.hasPending("a.md")).toBe(true);
      expect(queue.pendingContent("a.md")).toBe("mine");
      expect(await queue.flush()).toBe(false);
      expect(putFile).toHaveBeenCalledTimes(1);
    });

    it("keeps the newest edit while held, and writes nothing", async () => {
      const { queue, putFile } = conflicted();
      await vi.advanceTimersByTimeAsync(500);
      queue.schedule("a.md", "mine, edited");
      await vi.advanceTimersByTimeAsync(5_000);

      expect(putFile).toHaveBeenCalledTimes(1);
      expect(queue.pendingContent("a.md")).toBe("mine, edited");
    });

    it("overwrite writes the held content with no base", async () => {
      const { queue, putFile } = conflicted();
      await vi.advanceTimersByTimeAsync(500);
      queue.resolveConflict("a.md", "overwrite");
      await vi.advanceTimersByTimeAsync(0);

      expect(putFile).toHaveBeenLastCalledWith("a.md", "mine", undefined, undefined);
      expect(queue.state().conflictPaths).toEqual([]);
      expect(queue.hasPending()).toBe(false);
    });

    it("discard drops the held content, and the next noted revision is the base", async () => {
      const { queue, putFile } = conflicted();
      await vi.advanceTimersByTimeAsync(500);
      queue.resolveConflict("a.md", "discard");
      expect(queue.hasPending()).toBe(false);

      queue.noteRevision("a.md", "rev-theirs");
      queue.schedule("a.md", "on top of theirs");
      await vi.advanceTimersByTimeAsync(500);
      expect(putFile).toHaveBeenLastCalledWith("a.md", "on top of theirs", "rev-theirs", undefined);
    });
  });

  describe("pausing a path", () => {
    it("keeps edits made while paused, and writes the latest on resume", async () => {
      const { queue, putFile } = setup();
      const resume = queue.pause("a.md");
      queue.schedule("a.md", "one");
      queue.schedule("a.md", "two");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(putFile).not.toHaveBeenCalled();

      resume();
      await vi.advanceTimersByTimeAsync(0);
      expect(putFile).toHaveBeenCalledTimes(1);
      expect(putFile).toHaveBeenCalledWith("a.md", "two", undefined, undefined);
    });

    it("makes flush() report a paused path unwritten without writing it, and still writes the rest", async () => {
      const { queue, putFile } = setup();
      queue.pause("a.md");
      queue.schedule("a.md", "A");
      queue.schedule("b.md", "B");

      expect(await queue.flush()).toBe(false);
      expect(putFile).toHaveBeenCalledTimes(1);
      expect(putFile).toHaveBeenCalledWith("b.md", "B", undefined, undefined);
      expect(queue.pendingContent("a.md")).toBe("A");
    });

    it("stays paused until every pause is resumed", async () => {
      const { queue, putFile } = setup();
      const first = queue.pause("a.md");
      const second = queue.pause("a.md");
      queue.schedule("a.md", "A");
      first();
      first();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(putFile).not.toHaveBeenCalled();

      second();
      await vi.advanceTimersByTimeAsync(0);
      expect(putFile).toHaveBeenCalledTimes(1);
    });
  });

  describe("rebase", () => {
    const published = { path: "a.md", baseRevision: "rev-0", revision: "rev-published" };
    const stamp = (content: string) => `${content} +id`;

    it("names the new revision next, and patches content still queued", async () => {
      const { queue, putFile } = setup();
      queue.noteRevision("a.md", "rev-0");
      const resume = queue.pause("a.md");
      queue.schedule("a.md", "typed meanwhile");
      await queue.rebase(published, stamp);
      resume();
      await vi.advanceTimersByTimeAsync(0);

      expect(putFile).toHaveBeenCalledWith("a.md", "typed meanwhile +id", "rev-published", undefined);
    });

    it("sets the base for the next edit when nothing is queued", async () => {
      const { queue, putFile } = setup();
      queue.noteRevision("a.md", "rev-0");
      await queue.rebase(published, stamp);
      queue.schedule("a.md", "later");
      await vi.advanceTimersByTimeAsync(500);

      expect(putFile).toHaveBeenCalledWith("a.md", "later", "rev-published", undefined);
    });

    it("waits out a write in flight, so that write's result doesn't replace the new base", async () => {
      let release: () => void = () => {};
      const putFile = vi.fn(
        (_path: string, content: string, _base?: string) =>
          new Promise<PutFileResponse>((resolve) => {
            release = () => resolve({ revision: `after-${content}` });
          }),
      );
      const queue = createSaveQueue({ putFile, delayMs: 10 });
      queue.schedule("a.md", "one");
      await vi.advanceTimersByTimeAsync(10);

      const rebased = queue.rebase({ ...published, baseRevision: "after-one" }, stamp);
      release();
      await rebased;
      queue.schedule("a.md", "two");
      await vi.advanceTimersByTimeAsync(10);

      expect(putFile).toHaveBeenLastCalledWith("a.md", "two", "rev-published", undefined);
    });

    it("patches content held as a conflict, so keeping it keeps the server's change", async () => {
      const { queue, putFile } = setup();
      putFile.mockRejectedValueOnce(new SaveConflictError("changed", 409));
      queue.schedule("a.md", "mine");
      await vi.advanceTimersByTimeAsync(500);
      await queue.rebase(published, stamp);

      expect(queue.pendingContent("a.md")).toBe("mine +id");
      expect(queue.state().conflictPaths).toEqual(["a.md"]);
    });
  });
});

describe("readPastSaves", () => {
  const canvas = (revision: string): CanvasFileResponse => ({
    kind: "canvas",
    path: "a.canvas.html",
    revision,
    content: revision,
    images: {},
    fonts: {},
    luts: {},
    models: {},
  });

  // A read that answers with the file as it was when asked, 100 ms later.
  function slowRead(disk: () => string) {
    return vi.fn((_path: string) => {
      const file = canvas(disk());
      return new Promise<FileResponse>((resolve) => setTimeout(() => resolve(file), 100));
    });
  }

  it("reads again when a save lands during the read", async () => {
    const { queue, putFile } = setup(20);
    queue.noteRevision("a.canvas.html", "rev-0");
    const read = slowRead(() => (putFile.mock.calls.length === 0 ? "rev-0" : "rev-1"));
    queue.schedule("a.canvas.html", "one");
    const file = readPastSaves(queue, read)("a.canvas.html");
    await vi.advanceTimersByTimeAsync(200);
    expect((await file).revision).toBe("rev-1");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("takes the first answer when no save landed, whatever something else wrote", async () => {
    const { queue } = setup();
    queue.noteRevision("a.canvas.html", "rev-0");
    const read = slowRead(() => "written-outside");
    const file = readPastSaves(queue, read)("a.canvas.html");
    await vi.advanceTimersByTimeAsync(100);
    expect((await file).revision).toBe("written-outside");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("takes the first answer while an edit is unsaved, which its opener takes from the queue", async () => {
    const { queue, putFile } = setup(20);
    queue.noteRevision("a.canvas.html", "rev-0");
    putFile.mockRejectedValue(new Error("offline"));
    queue.schedule("a.canvas.html", "one");
    const read = slowRead(() => "rev-0");
    const file = readPastSaves(queue, read)("a.canvas.html");
    await vi.advanceTimersByTimeAsync(100);
    expect((await file).revision).toBe("rev-0");
    expect(read).toHaveBeenCalledTimes(1);
    expect(queue.pendingContent("a.canvas.html")).toBe("one");
  });
});

describe("describeUnsaved", () => {
  it("sends the user to the status bar for a held conflict, by path", () => {
    expect(describeUnsaved({ failedPaths: [], conflictPaths: ["blog/post.md"] }, "moving")).toBe(
      'blog/post.md has a save conflict. Resolve it from "Save conflict" in the status bar before moving.',
    );
  });

  it("names a failing file and why it failed", () => {
    expect(describeUnsaved({ failedPaths: ["a.md"], conflictPaths: [], message: "Network error." }, "syncing")).toBe(
      "a.md couldn't be saved (Network error). It's being retried; try syncing again once saved.",
    );
  });

  it("explains only the one file a single-path flush was for", () => {
    const state = { failedPaths: ["other.md"], conflictPaths: ["another.md"] };
    expect(describeUnsaved(state, "publishing", "blog/post.md")).toBe(
      "Some edits are still waiting to be saved. Try publishing again in a moment.",
    );
  });
});
