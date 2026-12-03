import { describe, expect, it, vi } from "vitest";
import { oneAtATime, savedInOrder } from "../../../web/lib/oneAtATime.ts";

// A reload that only ever runs one at a time, yet never misses a call.
describe("oneAtATime", () => {
  it("runs once more after the run in progress, however many calls came while it ran", async () => {
    let runs = 0;
    let finish = () => {};
    const run = oneAtATime(
      () =>
        new Promise<void>((resolve) => {
          runs++;
          finish = resolve;
        }),
    );
    run();
    run();
    run();
    expect(runs).toBe(1);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runs).toBe(2);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runs).toBe(2);
    run();
    expect(runs).toBe(3);
  });
});

// A whole value saved best-effort: two saves never out at once, and the last
// one sent carries the latest value.
describe("savedInOrder", () => {
  it("sends a change made while a save is out once that save lands, read as it goes", async () => {
    let value = 1;
    const sent: number[] = [];
    const landings: (() => void)[] = [];
    const save = savedInOrder(() => {
      sent.push(value);
      return new Promise<void>((resolve) => landings.push(resolve));
    });
    save();
    value = 2;
    save();
    value = 3;
    save();
    expect(sent).toEqual([1]);
    landings[0]();
    await vi.waitFor(() => expect(sent).toEqual([1, 3]));
  });

  it("goes on saving after a save fails", async () => {
    const sent: string[] = [];
    let offline = true;
    const save = savedInOrder(async () => {
      sent.push(offline ? "failed" : "landed");
      if (offline) throw new Error("offline");
    });
    save();
    offline = false;
    save();
    await vi.waitFor(() => expect(sent).toEqual(["failed", "landed"]));
  });
});
