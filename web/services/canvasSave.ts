import { isCanvasFile } from "../../src/protocol/types.ts";
import { type putFile, SaveConflictError } from "../core/apiClient.ts";
import { pathNames } from "../core/spaceTree.ts";
import { createPathLabel, dialogFileLabels } from "../lib/pathLabel.ts";
import type { DialogService } from "./dialog.ts";
import { paintedImages } from "./paintedImages.ts";
import { describeUnsaved, SaveCancelled, type SaveQueue } from "./saveQueue.ts";

// Confirmation belongs to this exact set of linked images. A second refusal
// must reach the caller, never inherit the first answer.
export function withCanvasRelease(write: typeof putFile, confirm: DialogService["confirm"]): typeof putFile {
  return async (path, content, baseRevision, source) => {
    try {
      return await write(path, content, baseRevision, source);
    } catch (error) {
      if (!(error instanceof SaveConflictError) || !isCanvasFile(path)) throw error;
      const { canvasRelease, files } = error.body ?? {};
      if (
        typeof canvasRelease !== "string" ||
        !Array.isArray(files) ||
        !files.every((file) => typeof file === "string")
      )
        throw error;
      const opening = document.createElement("span");
      opening.append(
        "Saving ",
        createPathLabel(path, pathNames, { compact: true }),
        " will remove images used by these files.",
      );
      const agreed = await confirm({
        title: "Remove linked images?",
        message: [opening, ...dialogFileLabels(files, pathNames)],
        warning: "Their links to the removed images will break.",
        confirmLabel: "Remove images",
        danger: true,
      });
      if (!agreed) throw new SaveCancelled();
      return write(path, content, baseRevision, { ...source, canvasRelease });
    }
  };
}

/** An autosave's write: the images painted here go ahead of the canvas. */
export const savesCanvas = (write: typeof putFile, confirm: DialogService["confirm"]): typeof putFile =>
  withCanvasRelease(paintedImages.withImages(write), confirm);

// Opening the canvas can just focus another group. Its edits must reach
// disk before Restore, and that revision must still be current after any
// confirmation dialog.
export async function restoreCanvasVersion(
  queue: Pick<SaveQueue, "flush" | "state" | "settledRevision">,
  write: typeof putFile,
  { path, content, canvasVersion, gone }: { path: string; content: string; canvasVersion: string; gone: boolean },
): Promise<void> {
  if (!(await queue.flush(path))) throw new Error(describeUnsaved(queue.state(), "restoring", path));
  const revision = gone ? undefined : queue.settledRevision(path);
  if (!gone && revision === undefined) throw new Error("Reopen the canvas before restoring this version.");
  await write(path, content, revision, { source: "restored", canvasVersion });
}
