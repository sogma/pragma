// Makes the assistant's changes to the files open in this window. While one of
// its Editing turns runs, the host hands each change here first: a file open
// here takes it in its pane, as one edit the editor's own undo reverts too,
// and saves it naming the operation it came as. The host writes the rest.
//
// The user's own edits always go to disk first. Applied beside an edit not yet
// saved, the change would be saved along with it, or over it.
import type { HandedAnswer, HandedWrite } from "../../src/protocol/api.ts";
import { fetchHandedWrite, postHandedAnswer, putFile } from "../core/apiClient.ts";
import { randomId } from "../lib/randomId.ts";
import { isDrawnWhole, type ProposalSurface } from "./changeSet.ts";
import { assistantSave, type SaveQueue } from "./saveQueue.ts";
import type { Tabs } from "./tabs.ts";

const RETRY_MS = 1000;

export interface HandedWritesDeps {
  queue: Pick<SaveQueue, "flush" | "settledRevision" | "pendingContent">;
  tabs: Pick<Tabs, "openCopies" | "reloadPath">;
  proposals: Pick<ProposalSurface, "propose" | "decideProposal">;
}

export interface HandedWrites {
  /** Runs a turn sent under this window's name, taking what it is handed
   * until the turn is over. */
  during<T>(turn: (page: string) => Promise<T>): Promise<T>;
}

export function createHandedWrites({ queue, tabs, proposals }: HandedWritesDeps): HandedWrites {
  const page = randomId();
  let turns = 0;
  let asking: AbortController | undefined;
  let following = false;

  async function answerFor({ path, revision }: HandedWrite): Promise<HandedAnswer> {
    const unsaved = queue.pendingContent(path) !== undefined;
    if (!(await queue.flush(path))) return "refuse";
    if (!tabs.openCopies().includes(path)) return "leave";
    // The disk held `revision` a moment ago, so a copy at another one fell
    // behind it, unless this window has saved an edit since.
    if (queue.settledRevision(path) !== revision && !unsaved) await tabs.reloadPath(path);
    return queue.settledRevision(path) === revision ? "take" : "changed";
  }

  // What became of a change this window took: an answer for one it couldn't
  // make after all, or none once its save tells the host.
  async function make({ operation, path, revision, before, content }: HandedWrite): Promise<HandedAnswer | undefined> {
    // Typed in since: that edit is on its way, and the change goes on top.
    if (queue.settledRevision(path) !== revision) return (await queue.flush(path)) ? "changed" : "refuse";
    let landed = false;
    const shown = proposals.propose(
      { path, before, newContent: content, revision, operation },
      () => {
        landed = true;
      },
      true,
    );
    if (shown && !landed) proposals.decideProposal(path, false);
    if (shown ? !landed : shown === undefined && isDrawnWhole(path)) return "refuse";
    if (!shown) {
      // Open behind another tab, or nothing in it to draw.
      await putFile(path, content, revision, assistantSave({ operation }));
      await tabs.reloadPath(path);
      return undefined;
    }
    if (queue.pendingContent(path) === undefined) return "refuse";
    await queue.flush(path);
    return undefined;
  }

  async function handle(write: HandedWrite): Promise<void> {
    const { operation } = write;
    const said = await answerFor(write).catch(() => "refuse" as const);
    await postHandedAnswer(operation, said);
    if (said !== "take") return;
    const instead = await make(write).catch(() => "refuse" as const);
    if (instead) await postHandedAnswer(operation, instead);
  }

  async function follow(): Promise<void> {
    if (following) return;
    following = true;
    while (turns > 0) {
      asking = new AbortController();
      try {
        const write = await fetchHandedWrite(page, asking.signal);
        if (write) await handle(write);
      } catch {
        // The host is away, or gave up on the change: ask for the next one.
        if (turns > 0) await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      }
    }
    following = false;
  }

  return {
    async during(turn) {
      turns += 1;
      void follow();
      try {
        return await turn(page);
      } finally {
        turns -= 1;
        if (turns === 0) asking?.abort();
      }
    },
  };
}
