// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { type putFile, SaveConflictError } from "../../../web/core/apiClient.ts";
import { restoreCanvasVersion, withCanvasRelease } from "../../../web/services/canvasSave.ts";
import { createSaveQueue, SaveCancelled } from "../../../web/services/saveQueue.ts";

const path = "art/poster.canvas.html";
const version = { path, content: "older", canvasVersion: "saved-id", gone: false };
const files = ["writing/note.md", "another.canvas.html"];
const warning = new SaveConflictError("Linked images", 409, { canvasRelease: "proof", files });

function setup(agreed: boolean) {
  const write = vi.fn<typeof putFile>().mockRejectedValueOnce(warning).mockResolvedValue({ revision: "next" });
  const confirm = vi.fn(async () => agreed);
  const save = withCanvasRelease(write, confirm);
  const onCancelled = vi.fn();
  const onSaved = vi.fn();
  const queue = createSaveQueue({ putFile: save, onCancelled, onSaved });
  queue.noteRevision(path, "base");
  return { save, write, confirm, queue, onCancelled, onSaved };
}

describe("restoring canvas versions", () => {
  it("flushes the open canvas before replacing it and sends the resulting revision", async () => {
    const write = vi.fn<typeof putFile>().mockResolvedValue({ revision: "after-edit" });
    const queue = createSaveQueue({ putFile: write });
    queue.noteRevision(path, "before-edit");
    queue.schedule(path, "pending edit");
    await restoreCanvasVersion(queue, write, version);
    expect(write.mock.calls).toEqual([
      [path, "pending edit", "before-edit", undefined],
      [path, "older", "after-edit", { source: "restored", canvasVersion: "saved-id" }],
    ]);
  });

  it("refuses to overwrite an unsaved canvas or a live canvas without a settled revision", async () => {
    const write = vi.fn<typeof putFile>().mockRejectedValue(new SaveConflictError("Stale", 409));
    const queue = createSaveQueue({ putFile: write });
    await expect(restoreCanvasVersion(queue, write, version)).rejects.toThrow("Reopen");
    queue.schedule(path, "pending edit");
    await expect(restoreCanvasVersion(queue, write, version)).rejects.toThrow("save conflict");
    expect(write).toHaveBeenCalledTimes(1);
    expect(queue.pendingContent(path)).toBe("pending edit");
  });

  it("never sends an old open revision when restoring a deleted canvas", async () => {
    const write = vi.fn<typeof putFile>().mockResolvedValue({ revision: "restored" });
    const queue = createSaveQueue({ putFile: write });
    queue.noteRevision(path, "before-deletion");
    await restoreCanvasVersion(queue, write, { ...version, gone: true });
    expect(write).toHaveBeenCalledWith(path, "older", undefined, { source: "restored", canvasVersion: "saved-id" });
  });
});

describe("removing externally linked canvas images", () => {
  it("names the referring files and confirms only this exact restore", async () => {
    const { queue, save, write, confirm } = setup(true);
    const source = { source: "restored", canvasVersion: "saved-id" } as const;
    await restoreCanvasVersion(queue, save, version);
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: [expect.any(HTMLElement), ...files.map((file) => expect.objectContaining({ textContent: file }))],
        danger: true,
      }),
    );
    expect(write.mock.calls).toEqual([
      [path, "older", "base", source],
      [path, "older", "base", { ...source, canvasRelease: "proof" }],
    ]);
  });

  it("cancels a direct History restore without retrying", async () => {
    const { queue, save, write } = setup(false);
    await expect(restoreCanvasVersion(queue, save, version)).rejects.toBeInstanceOf(SaveCancelled);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("reloads a cancelled autosave without holding a conflict, reporting a save or retrying", async () => {
    const { queue, onCancelled, onSaved, write } = setup(false);
    await queue.saveNow(path, "remove");
    expect(onCancelled).toHaveBeenCalledWith(path);
    expect(onSaved).not.toHaveBeenCalled();
    expect(queue.hasPending()).toBe(false);
    expect(queue.settledRevision(path)).toBe("base");
    expect(queue.state()).toMatchObject({ conflictPaths: [], failedPaths: [] });
    await queue.saveNow(path, "keep");
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenLastCalledWith(path, "keep", "base", undefined);
  });

  it("keeps a newer edit queued while the warning was open", async () => {
    const { queue, onCancelled, onSaved } = setup(false);
    const first = queue.saveNow(path, "remove");
    queue.schedule(path, "keep");
    await first;
    expect(onCancelled).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledWith(path, "keep");
  });

  it("holds another refusal as a conflict and never confirms a stale revision", async () => {
    const { queue, write, confirm } = setup(true);
    const stale = new SaveConflictError("Stale", 409);
    write.mockRejectedValueOnce(stale).mockRejectedValueOnce(stale);
    await expect(queue.saveNow(path, "remove")).resolves.toBe(false);
    await expect(queue.saveNow("other.canvas.html", "change")).resolves.toBe(false);
    expect(queue.state().conflictPaths).toEqual([path, "other.canvas.html"]);
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});
