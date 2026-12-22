// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadReviewResponse, ThreadReviewSummary } from "../../../src/protocol/api.ts";
import type { SaveQueueState } from "../../../web/services/saveQueue.ts";
import { createThreadList } from "../../../web/services/threadList.ts";
import { createThreadReviewPanel } from "../../../web/services/threadReviewPanel.ts";
import { createThreadReviews } from "../../../web/services/threadReviews.ts";

const summary: ThreadReviewSummary = {
  id: "one",
  setId: "set",
  version: 5,
  changes: [{ path: "Plan.md", kind: "edit" }],
  jobs: 0,
  recoveries: 0,
};
const detail: ThreadReviewResponse = {
  ...summary,
  changes: [{ path: "Plan.md", actors: ["agent", "user"], kind: "edit", before: "Draft", after: "Final" }],
  pendingJobs: [],
  recovered: [],
};
const fetch = vi.fn<typeof globalThis.fetch>();
const reply = (data: unknown) => new Response(JSON.stringify(data));

function setup() {
  vi.stubGlobal("fetch", fetch.mockReset());
  const refresh = vi.fn();
  const reviews = createThreadReviews(refresh);
  const list = createThreadList();
  list.setShowing("one");
  const openThread = vi.fn(async (id: string) => list.setShowing(id));
  const flushPendingSave = vi.fn<() => Promise<SaveQueueState | undefined>>().mockResolvedValue(undefined);
  const confirm = vi.fn(async () => true);
  const panel = createThreadReviewPanel({
    list,
    reviews,
    agentName: () => "Assistant",
    openThread,
    dialog: { confirm },
    flushPendingSave,
  });
  document.body.replaceChildren(panel);
  const button = (name: string) => [...panel.querySelectorAll("button")].find((item) => item.textContent === name);
  return { reviews, list, openThread, flushPendingSave, panel, button, refresh, confirm };
}

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("the showing thread's review", () => {
  it("opens the owning thread's diff and keeps only the displayed set and version", async () => {
    const { list, openThread, reviews, flushPendingSave, panel, button, refresh } = setup();
    list.setShowing("other");
    reviews.update([summary]);
    expect(panel.hidden).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(reply(detail)).mockResolvedValueOnce(new Response(null, { status: 204 }));
    reviews.mark("Plan.md", "edit").click();
    await vi.waitFor(() => expect(panel.querySelector(".thread-review-add")?.textContent).toContain("Final"));
    expect(openThread).toHaveBeenCalledWith("one");
    expect(fetch.mock.calls[0][0]).toBe("/api/threads/review?id=one");
    expect(panel.textContent).toContain("Assistant · You");
    expect(panel.querySelector(".thread-review-remove")?.textContent).toContain("Draft");
    const keep = button("Keep");
    keep?.click();
    keep?.click();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(flushPendingSave).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1]).toMatchObject([
      "/api/threads/review",
      {
        method: "POST",
        body: JSON.stringify({ id: "one", setId: "set", version: 5, action: "keep" }),
      },
    ]);
    reviews.update([]);
    expect(panel.hidden).toBe(true);
  });

  it("waits for jobs before Keep, confirms Discard and offers only recovery after the decision", async () => {
    const { reviews, panel, button, confirm } = setup();
    fetch.mockResolvedValueOnce(reply({ ...detail, jobs: 1, pendingJobs: ["Image.png"] }));
    reviews.update([{ ...summary, jobs: 1 }]);
    await vi.waitFor(() => expect(button("Keep")?.disabled).toBe(true));
    expect(panel.textContent).toContain("Image.png");
    expect(panel.textContent).toContain("All staged edits");
    confirm.mockResolvedValueOnce(false);
    button("Discard")?.click();
    await vi.waitFor(() => expect(button("Discard")?.disabled).toBe(false));
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Discard all staged changes in this thread?" }),
    );
    expect(fetch).toHaveBeenCalledOnce();
    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    button("Discard")?.click();
    await vi.waitFor(() => expect(panel.textContent).toContain("Changes discarded"));
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({
      id: "one",
      setId: "set",
      version: 5,
      action: "discard",
    });
    const retained = { id: "one", changes: [], jobs: 0, recoveries: 2, version: 0 };
    fetch.mockResolvedValueOnce(
      reply({
        ...retained,
        changes: [],
        pendingJobs: [],
        recovered: [
          { path: "Plan.md", revision: "r1", text: "My draft" },
          { path: "Plan.md", revision: "r&2" },
        ],
      }),
    );
    reviews.update([retained]);
    await vi.waitFor(() => expect(panel.textContent).toContain("My draft"));
    expect(panel.querySelectorAll("a[download]")[1]?.getAttribute("href")).toBe(
      "/api/threads/recovery?id=one&revision=r%262",
    );
    expect(panel.querySelectorAll('[aria-label="Copy to clipboard"]')).toHaveLength(1);
    expect(button("Keep")).toBeUndefined();
    expect(button("Discard")).toBeUndefined();
  });

  it("refuses an unsaved decision and ignores a decision overtaken by another version while flushing", async () => {
    const { reviews, flushPendingSave, panel, button } = setup();
    fetch.mockResolvedValueOnce(reply(detail)).mockResolvedValueOnce(reply({ ...detail, version: 6 }));
    reviews.update([summary]);
    await vi.waitFor(() => expect(button("Keep")).toBeDefined());
    flushPendingSave.mockResolvedValueOnce({ failedPaths: [], conflictPaths: ["Plan.md"] });
    button("Keep")?.click();
    await vi.waitFor(() => expect(panel.textContent).toContain("Plan.md has a save conflict"));
    expect(fetch).toHaveBeenCalledOnce();
    flushPendingSave.mockImplementationOnce(async () => {
      reviews.update([{ ...summary, version: 6 }]);
      return undefined;
    });
    button("Keep")?.click();
    await vi.waitFor(() => expect(button("Keep")?.disabled).toBe(false));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls.every(([, options]) => options?.method !== "POST")).toBe(true);
  });

  it("keeps a stale read and a late response for a hidden thread from enabling decisions", async () => {
    const { reviews, list, panel, button } = setup();
    fetch.mockResolvedValueOnce(reply({ ...detail, version: 6 }));
    reviews.update([summary]);
    await vi.waitFor(() => expect(panel.textContent).toContain("thread changed"));
    expect(button("Keep")).toBeUndefined();
    fetch.mockResolvedValueOnce(reply(detail));
    button("Retry")?.click();
    list.setShowing("other");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(panel.hidden).toBe(true);
    expect(button("Keep")).toBeUndefined();
  });

  it("surfaces a host conflict without resubmitting the decision", async () => {
    const { reviews, panel, button, refresh } = setup();
    fetch
      .mockResolvedValueOnce(reply(detail))
      .mockResolvedValueOnce(new Response("Plan.md changed outside Pragma", { status: 409 }));
    reviews.update([summary]);
    await vi.waitFor(() => expect(button("Keep")).toBeDefined());
    button("Keep")?.click();
    await vi.waitFor(() => expect(panel.querySelector('[role="alert"]')?.textContent).toContain("Plan.md changed"));
    expect(refresh).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
