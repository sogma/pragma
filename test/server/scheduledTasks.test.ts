import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ScheduledTask, startScheduledTasks } from "../../src/server/scheduledTasks.ts";

const SECOND = 1000;
const HOUR = 60 * 60 * SECOND;

let stop: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const counted = (everyMs: number, run: () => Promise<void> = async () => {}) =>
  ({ name: "Count", everyMs, run: vi.fn(run) }) satisfies ScheduledTask;

describe("startScheduledTasks", () => {
  it("runs each task half a minute after the start, then on its own interval", async () => {
    const hourly = counted(HOUR);
    const daily = counted(24 * HOUR);
    stop = startScheduledTasks([hourly, daily]);

    await vi.advanceTimersByTimeAsync(29 * SECOND);
    expect(hourly.run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(hourly.run).toHaveBeenCalledTimes(1);
    expect(daily.run).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(hourly.run).toHaveBeenCalledTimes(4);
    expect(daily.run).toHaveBeenCalledTimes(1);
  });

  it("counts the interval from the end of a run, so a slow one never overlaps the next", async () => {
    let running = 0;
    let most = 0;
    const slow = counted(SECOND, async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5 * SECOND));
      running--;
    });
    stop = startScheduledTasks([slow]);

    await vi.advanceTimersByTimeAsync(30 * SECOND + 13 * SECOND);
    expect(slow.run).toHaveBeenCalledTimes(3);
    expect(most).toBe(1);
  });

  it("says a failed run on the console, runs the task again on time, and leaves the others be", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = counted(HOUR, async () => {
      throw new Error("disk gone");
    });
    const fine = counted(HOUR);
    stop = startScheduledTasks([{ ...failing, name: "Sweep" }, fine]);

    await vi.advanceTimersByTimeAsync(30 * SECOND + HOUR);
    expect(failing.run).toHaveBeenCalledTimes(2);
    expect(fine.run).toHaveBeenCalledTimes(2);
    expect(said).toHaveBeenCalledWith('Scheduled task "Sweep" failed:', expect.any(Error));
  });

  it("runs nothing once stopped, and never holds the process open", async () => {
    const task = counted(HOUR);
    const set = vi.spyOn(globalThis, "setTimeout");
    stop = startScheduledTasks([task]);
    expect(set.mock.results[0].value.hasRef()).toBe(false);

    stop();
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(task.run).not.toHaveBeenCalled();
  });
});
