import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type LayoutResponse } from "../../../web/core/apiClient.ts";
import { readSavedLayout } from "../../../web/services/savedLayout.ts";

const LAYOUT: LayoutResponse = {
  groups: [{ tabs: [{ kind: "document", path: "a.md" }], activeTabIndex: 0 }],
  focusedGroup: 0,
  recent: [],
  collapsedFolders: ["notes"],
  expandedFolders: [],
  foldedBookmarkGroups: [],
};

// What the browser throws when nothing answers.
const unreachable = () => new TypeError("Failed to fetch");

let asked: number[] = [];
let start = 0;
const at = () => Date.now() - start;

/** Fails with each of `failures` in turn, then answers. */
function reads(...failures: Error[]) {
  return vi.fn(async () => {
    asked.push(at());
    const failure = failures.shift();
    if (failure) throw failure;
    return LAYOUT;
  });
}

/** Never answers: each ask ends only as its time runs out. */
const hanging = () =>
  vi.fn(
    (signal?: AbortSignal) =>
      new Promise<LayoutResponse>((_resolve, reject) => {
        asked.push(at());
        signal?.addEventListener("abort", () => reject(signal.reason));
      }),
  );

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  start = Date.now();
  // The real one runs on a clock the fake timers don't reach.
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const limit = new AbortController();
    setTimeout(() => limit.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
    return limit.signal;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("readSavedLayout", () => {
  it("answers at the first ask, with nothing said", async () => {
    const waiting = vi.fn();
    const read = reads();
    await expect(readSavedLayout(waiting, read)).resolves.toBe(LAYOUT);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledOnce();
    expect(waiting).not.toHaveBeenCalled();
  });

  it("asks until the layout comes, a little later each time, silent about a server back within seconds", async () => {
    const waiting = vi.fn();
    const layout = readSavedLayout(waiting, reads(unreachable(), unreachable(), unreachable()));
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(layout).resolves.toBe(LAYOUT);
    expect(asked).toEqual([0, 250, 750, 1_750]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(waiting).not.toHaveBeenCalled();
  });

  it("goes on asking every two seconds, telling why the last ask failed once the wait shows", async () => {
    const waiting = vi.fn();
    const damaged = new ApiError("The layout can't be read.", 500);
    const layout = readSavedLayout(waiting, reads(...Array.from({ length: 4 }, unreachable), damaged, damaged));
    await vi.advanceTimersByTimeAsync(2_999);
    expect(waiting).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(waiting.mock.calls).toEqual([["Pragma isn't answering."]]);

    await vi.advanceTimersByTimeAsync(5_000);
    await expect(layout).resolves.toBe(LAYOUT);
    expect(asked).toEqual([0, 250, 750, 1_750, 3_750, 5_750, 7_750]);
    expect(waiting.mock.calls).toEqual([
      ["Pragma isn't answering."],
      ["The layout can't be read."],
      ["The layout can't be read."],
    ]);
  });

  it("tells of a wait in which nothing has failed", async () => {
    const waiting = vi.fn();
    void readSavedLayout(waiting, hanging());
    await vi.advanceTimersByTimeAsync(3_000);
    expect(waiting.mock.calls).toEqual([[undefined]]);
  });

  it("gives up on an ask that is never answered, and gives the next one longer", async () => {
    const waiting = vi.fn();
    void readSavedLayout(waiting, hanging());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(waiting.mock.calls).toEqual([[undefined], ["Pragma isn't answering."]]);
    await vi.advanceTimersByTimeAsync(250 + 120_000 + 500);
    expect(asked).toEqual([0, 60_250, 180_750]);
    expect(vi.mocked(AbortSignal.timeout).mock.calls).toEqual([[60_000], [120_000], [240_000]]);
  });

  it("gives an ask no longer for a failure that came in time", async () => {
    void readSavedLayout(vi.fn(), reads(unreachable(), unreachable()));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(vi.mocked(AbortSignal.timeout).mock.calls).toEqual([[60_000], [60_000], [60_000]]);
  });
});
