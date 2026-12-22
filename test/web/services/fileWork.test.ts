import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFileWork,
  WORK_SHOWS_AFTER_MS,
  WORK_SHOWS_FOR_MS,
  type WorkByPath,
} from "../../../web/services/fileWork.ts";

const FLOW = "flows/kite.flow.html";

function setup() {
  let shown: WorkByPath = new Map();
  const fileWork = createFileWork({ modelLabel: (model) => model.toUpperCase() });
  fileWork.subscribe((work) => {
    shown = work;
  });
  return { fileWork, shown: () => Object.fromEntries(shown) };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the work going on in a file", () => {
  it("shows once it has gone a while, and never for less than a moment", () => {
    const { fileWork, shown } = setup();
    const quick = fileWork.start("Updating", FLOW);
    vi.advanceTimersByTime(WORK_SHOWS_AFTER_MS - 1);
    quick.end();
    vi.advanceTimersByTime(WORK_SHOWS_AFTER_MS);
    expect(shown()).toEqual({});

    const slow = fileWork.start("Updating", FLOW);
    vi.advanceTimersByTime(WORK_SHOWS_AFTER_MS);
    expect(shown()).toEqual({ [FLOW]: "Updating kite" });
    slow.end();
    vi.advanceTimersByTime(WORK_SHOWS_FOR_MS - 1);
    expect(shown()).toEqual({ [FLOW]: "Updating kite" });
    vi.advanceTimersByTime(1);
    expect(shown()).toEqual({});
  });

  it("goes at once when work that showed longer ends, and only when the last of it does", () => {
    const { fileWork, shown } = setup();
    const first = fileWork.start("Running", FLOW);
    const second = fileWork.start("Running", FLOW);
    const refresh = fileWork.start("Updating", FLOW);
    vi.advanceTimersByTime(WORK_SHOWS_AFTER_MS + WORK_SHOWS_FOR_MS);
    expect(shown()).toEqual({ [FLOW]: "Running kite\nUpdating kite" });
    refresh.end();
    first.end();
    first.end();
    expect(shown()).toEqual({ [FLOW]: "Running kite" });
    second.end();
    expect(shown()).toEqual({});
  });

  it("names each model asked while its call goes, and none for the default", () => {
    const { fileWork, shown } = setup();
    const run = fileWork.start("Running", FLOW);
    vi.advanceTimersByTime(WORK_SHOWS_AFTER_MS);
    for (const model of ["", "a", "b", "a"]) run.callStarted(model);
    expect(shown()).toEqual({ [FLOW]: "Running kite with A, B" });
    run.callEnded("a");
    run.callEnded("b");
    expect(shown()).toEqual({ [FLOW]: "Running kite with A" });
    run.callEnded("a");
    expect(shown()).toEqual({ [FLOW]: "Running kite" });
  });

  it("sits on the document a Flow runs on, under the Flow's name", () => {
    const { fileWork, shown } = setup();
    fileWork.start("Running", FLOW, "scene.md");
    vi.advanceTimersByTime(WORK_SHOWS_AFTER_MS);
    expect(shown()).toEqual({ "scene.md": "Running kite" });
  });
});
