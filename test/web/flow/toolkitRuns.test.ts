// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobView } from "../../../src/protocol/api.ts";
import { createJobsFeed } from "../../../web/flow/jobsFeed.ts";
import { createToolkitRuns, type ToolkitRuns } from "../../../web/flow/toolkitRuns.ts";
import type { ConfirmOptions } from "../../../web/services/dialog.ts";
import type { ContextMenuService } from "../../../web/services/menus.ts";
import { emptyModelLists } from "../support/emptyModelLists.ts";
import { stubPictures } from "../support/jobPictures.ts";

// A note's toolkit runs under its buttons: each with the nodes going in it or
// the async job it waits on, Cancel, the job under Finished once it ends, and
// a stopped run's job listed until it ends.

const job = (id: string, fields: Partial<JobView> = {}): JobView => ({
  id,
  kind: "video",
  stage: "running",
  model: "higgsfield/seedance_2_5",
  provider: "Higgsfield",
  summary: "Shot 4, take 2",
  folder: "renders",
  startedAt: Date.now() - 20_000,
  quote: { amount: 70, unit: "credits" },
  settings: { resolution: "1080p", duration: 8 },
  ...fields,
});

let runs: ToolkitRuns | undefined;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  runs?.dispose();
  runs = undefined;
  vi.useRealTimers();
});

function setUp(answer: JobView[]) {
  const fetchJobs = vi.fn(async () => ({ jobs: answer }));
  const markJobsShown = vi.fn(async (_ids: readonly string[], _taken?: readonly string[]) => undefined);
  const confirm = vi.fn(async (_options: ConfirmOptions) => true);
  const cancelJob = vi.fn(async () => undefined);
  const onCount = vi.fn();
  const openPath = vi.fn();
  const preview = vi.fn();
  runs = createToolkitRuns({
    confirm,
    openPath,
    preview,
    onCount,
    feed: createJobsFeed({ fetchJobs, markJobsShown }),
    cancelJob,
    modelLists: emptyModelLists(),
    contextMenu: { open: vi.fn(), isOpen: vi.fn(() => false), close: vi.fn() } as unknown as ContextMenuService,
    pictures: stubPictures(),
  });
  const stop = vi.fn();
  const openToSide = vi.fn(async (_path: string) => {});
  const add = (label: string, document = "shots.md") =>
    (runs as ToolkitRuns).add({ label, document, flowPath: "kite.flow.html", stop, openToSide });
  return {
    element: runs.element,
    runs,
    add,
    stop,
    openToSide,
    openPath,
    preview,
    fetchJobs,
    markJobsShown,
    confirm,
    cancelJob,
    onCount,
  };
}

const texts = (element: HTMLElement, selector: string) =>
  [...element.querySelectorAll(selector)].map((each) => each.textContent);

describe("createToolkitRuns", () => {
  it("shows a run's job on its row, asks before cancelling it, and lists it under Finished once it ends", async () => {
    const answer = [job("j1"), job("canvas", { stage: "saved", file: "renders/x.mp4" })];
    const { element, runs, add, stop, markJobsShown, confirm, cancelJob } = setUp(answer);
    runs.show("shots.md");
    const listed = add("Another take");
    listed.jobStarting("start-1")("j1");
    await vi.advanceTimersByTimeAsync(2000);
    expect(texts(element, ".flow-jobs-title")[0]).toMatch(/^Another take · started /);
    expect(texts(element, ".flow-jobs-detail")).toEqual(["Shot 4, take 2"]);
    expect(texts(element, ".flow-jobs-settings")).toEqual(["seedance_2_5 · 1080p · 8 s"]);
    expect(texts(element, ".flow-jobs-stage")).toEqual(["Generating · 0:20 · quoted 70 credits"]);
    // A job of the same Flow no run here started is another list's to show.
    expect(markJobsShown.mock.calls.flatMap(([ids]) => ids)).not.toContain("canvas");

    (element.querySelector(".flow-jobs-cancel") as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(0);
    expect((confirm.mock.calls[0][0].message as unknown[])[1]).toBe(
      "Higgsfield is already making this clip. Its 70 credits are spent, and Pragma can't call the job back.",
    );
    expect(stop).toHaveBeenCalledWith("The run was cancelled");
    expect(cancelJob).toHaveBeenCalledWith("j1");
    expect(element.querySelector(".flow-jobs-cancel")).toBeNull();

    listed.ended();
    answer.splice(0, 1, job("j1", { stage: "cancelled", endedAt: Date.now() }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(texts(element, ".flow-jobs-stage")).toEqual(["Cancelled · 70 credits spent"]);
    expect(markJobsShown).toHaveBeenLastCalledWith(["j1"], []);
  });

  it("names the nodes running in a run, Starting before any, and its job's stage while the job goes", async () => {
    const { element, runs, add } = setUp([job("j3")]);
    runs.show("shots.md");
    const listed = add("Make clip");
    expect(texts(element, ".flow-jobs-stage")).toEqual(["Starting"]);
    listed.running(["Write Prompt"]);
    expect(texts(element, ".flow-jobs-stage")).toEqual(["Write Prompt"]);
    listed.running(["For Each", "Generate Video"]);
    expect(texts(element, ".flow-jobs-stage")).toEqual(["For Each, Generate Video"]);
    listed.jobStarting("start-3")("j3");
    await vi.advanceTimersByTimeAsync(2000);
    expect(texts(element, ".flow-jobs-stage")).toEqual(["Generating · 0:20 · quoted 70 credits"]);
    expect(texts(element, ".flow-jobs-settings")).toEqual(["seedance_2_5 · 1080p · 8 s"]);
  });

  it("cancels a run that has spent nothing at once", async () => {
    const { element, runs, add, stop, confirm, onCount } = setUp([]);
    runs.show("shots.md");
    add("Make clip");
    expect(onCount).toHaveBeenLastCalledWith(1);
    (element.querySelector(".flow-jobs-cancel") as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(0);
    expect(confirm).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledWith("The run was cancelled");
    expect(onCount).toHaveBeenLastCalledWith(0);
  });

  it("keeps a stopped run's row while its job goes on, on its own document only, until the clip lands", async () => {
    const answer = [job("j2")];
    const { element, runs, add, onCount } = setUp(answer);
    runs.show("shots.md");
    const listed = add("Make clip");
    listed.jobStarting("start-2")("j2");
    listed.ended();
    await vi.advanceTimersByTimeAsync(2000);
    expect(texts(element, ".flow-jobs-stage")).toEqual(["Generating · 0:20 · quoted 70 credits"]);

    runs.show("other.md");
    expect(element.hasAttribute("data-empty")).toBe(true);
    expect(onCount).toHaveBeenLastCalledWith(0);
    runs.show("shots.md");
    expect(onCount).toHaveBeenLastCalledWith(1);

    answer.splice(0, 1, job("j2", { stage: "saved", file: "renders/kite-3f2a.mp4", endedAt: Date.now() }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(texts(element, ".flow-jobs-heading")).toEqual(["Finished"]);
    expect(texts(element, ".flow-jobs-title")).toEqual(["kite-3f2a.mp4"]);
    expect(element.querySelector(".flow-jobs-thumb.has-picture img")?.getAttribute("src")).toBe(
      "blob:renders/kite-3f2a.mp4",
    );
  });

  it("shows a saved file over the open tab on a click, and opens it in a tab on the middle button", async () => {
    const answer = [job("j1", { stage: "saved", file: "renders/kite-3f2a.mp4", endedAt: Date.now() })];
    const { element, runs, add, openPath, preview } = setUp(answer);
    runs.show("shots.md");
    const listed = add("Make clip");
    listed.jobStarting("start-1")("j1");
    listed.ended();
    await vi.advanceTimersByTimeAsync(2000);
    const row = element.querySelector<HTMLButtonElement>("button.flow-jobs-row");
    expect(row?.getAttribute("data-tooltip")).toBe("Preview the clip");

    row?.click();
    expect(preview).toHaveBeenCalledWith(["renders/kite-3f2a.mp4"], 0);
    expect(openPath).not.toHaveBeenCalled();
    row?.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }));
    expect(openPath).toHaveBeenCalledWith("renders/kite-3f2a.mp4", "tab");
  });
});

describe("a run's ask", () => {
  const ask = { title: "Row 1 done", files: ["renders/dawn.png", "notes/dawn.md"], rest: 2 };

  it("keeps concurrent choices and their focus through redraws, clearing each as it settles", async () => {
    const { element, runs, add, onCount } = setUp([]);
    document.body.append(element);
    runs.show("shots.md");
    const listed = add("Pick shots");
    const controller = new AbortController();
    const values = [{ item: "Dawn" }, { item: "Dusk" }];
    const request = { question: "Pick a shot", template: "{{item}}", values, allowSkip: false };
    const first = listed.selectItem(request, controller.signal);
    const radio = element.querySelectorAll("input")[1];
    radio.focus();
    radio.click();
    const second = listed.selectItem(request, controller.signal);
    expect(onCount).toHaveBeenLastCalledWith(1);
    expect(texts(element, ".flow-jobs-stage")).toEqual(["Select Item"]);
    expect(element.querySelectorAll(".flow-item-choice")).toHaveLength(2);
    expect(document.activeElement).toBe(radio);
    element.querySelector<HTMLButtonElement>(".flow-item-choice .primary")?.click();
    await expect(first).resolves.toBe(2);
    expect(element.querySelectorAll(".flow-item-choice")).toHaveLength(1);
    controller.abort(new Error("Stopped"));
    await expect(second).rejects.toThrow("Stopped");
    expect(element.querySelector(".flow-item-choice")).toBeNull();
    element.remove();
  });

  it("waits under its row until answered, the row still, and counts as one run", async () => {
    const { element, runs, add, onCount } = setUp([]);
    runs.show("shots.md");
    const listed = add("Make clips");
    listed.running(["For Each"]);
    const answered = listed.ask(ask, new AbortController().signal);
    expect(texts(element, ".flow-jobs-stage")).toEqual(["Row 1 done"]);
    expect(element.querySelector(".flow-jobs-thumb.is-waiting")).not.toBeNull();
    expect(element.querySelector(".flow-jobs-ask img")?.getAttribute("src")).toContain("renders%2Fdawn.png");
    expect(texts(element, ".flow-jobs-ask-file")).toEqual(["renders/dawn", "notes/dawn"]);
    expect(onCount).toHaveBeenLastCalledWith(1);

    const [go] = element.querySelectorAll<HTMLButtonElement>(".flow-jobs-ask-buttons .btn");
    expect(go.textContent).toBe("Continue with 2 more");
    go.click();
    await expect(answered).resolves.toBe(true);
    expect(element.querySelector(".flow-jobs-ask")).toBeNull();
    expect(texts(element, ".flow-jobs-stage")).toEqual(["For Each"]);
  });

  it("opens a file it names beside the document, which keeps the run going", () => {
    const { element, runs, add, openToSide, stop } = setUp([]);
    runs.show("shots.md");
    void add("Make clips").ask(ask, new AbortController().signal);
    element.querySelectorAll<HTMLButtonElement>(".flow-jobs-ask-file")[1].click();
    expect(openToSide).toHaveBeenCalledWith("notes/dawn.md");
    expect(stop).not.toHaveBeenCalled();
  });

  it("shows a picture it made over the open tab, the arrows stepping through its pictures", () => {
    const { element, runs, add, preview, openToSide, stop } = setUp([]);
    runs.show("shots.md");
    const pictures = { ...ask, files: ["renders/dawn.png", "notes/dawn.md", "renders/dusk.png"] };
    void add("Make clips").ask(pictures, new AbortController().signal);
    element.querySelectorAll<HTMLImageElement>(".flow-jobs-ask img")[1].click();
    expect(preview).toHaveBeenCalledWith(["renders/dawn.png", "renders/dusk.png"], 1);
    expect(openToSide).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  });

  it("answers Stop on its Stop button, and when the run stops while it waits", async () => {
    const { element, runs, add } = setUp([]);
    runs.show("shots.md");
    const listed = add("Make clips");
    const stopped = listed.ask(ask, new AbortController().signal);
    element.querySelectorAll<HTMLButtonElement>(".flow-jobs-ask-buttons .btn")[1].click();
    await expect(stopped).resolves.toBe(false);

    const run = new AbortController();
    const left = listed.ask(ask, run.signal);
    run.abort();
    await expect(left).resolves.toBe(false);
    expect(element.querySelector(".flow-jobs-ask")).toBeNull();
  });
});
