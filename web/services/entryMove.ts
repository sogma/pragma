// Moving or renaming one space entry, and everything that has to follow it.
// The server half rewrites the references that named the entry (src/server/
// spaceReferences.ts), so this is no longer a rename plus a tree refresh: a
// buffer has to be flushed before the rewrite runs and re-read after it, or
// the two halves overwrite each other.

import type { RewrittenPath } from "../../src/protocol/api.ts";
import { basenameOf } from "../../src/protocol/rootedPath.ts";
import { isAppletFile, isCanvasFile, isFlowFile } from "../../src/protocol/types.ts";
import { fetchLinkedFrom, type MoveEntryResponse, NameTakenError, postMoveEntry } from "../core/apiClient.ts";
import { flattenTreeFilePaths } from "../core/paths.ts";
import { findDirectoryNode, pathNames } from "../core/spaceTree.ts";
import { countText } from "../lib/dom.ts";
import { dialogFileLabels } from "../lib/pathLabel.ts";
import { canvasFills } from "./canvasFills.ts";
import type { ConfirmOptions } from "./dialog.ts";
import type { DocumentsService } from "./documents.ts";
import type { ModelConsole } from "./modelConsole.ts";
import { describeUnsaved, type SaveQueueState } from "./saveQueue.ts";
import type { Tabs } from "./tabs.ts";

export interface EntryMoveDeps {
  documents: Pick<DocumentsService, "move" | "reloadPaths">;
  /** Writes anything still queued. Resolves to the queue's state when
   * something is still unwritten, which is the one condition this refuses
   * to move under, and undefined when everything reached disk. */
  flushPendingSave(): Promise<SaveQueueState | undefined>;
  /** The open document's path, and what to do when the move renamed it —
   * the title and status bar follow it, so the caller owns that. */
  activePath(): string | undefined;
  onActivePathMoved(path: string): void;
  tabs: Pick<Tabs, "repath" | "followMove">;
  refreshTree(): Promise<unknown>;
  notify(message: string): void;
  confirm(options: ConfirmOptions): Promise<boolean>;
  modelConsole: Pick<ModelConsole, "logEntry">;
}

/** Whether `path` is the moved entry or something that was inside it. */
function movedWith(path: string, from: string): boolean {
  return path === from || path.startsWith(`${from}/`);
}

/** The same relative position under the entry's new path. */
function repath(path: string, from: string, to: string): string {
  return to + path.slice(from.length);
}

export interface EntryMove {
  from: string;
  to: string;
  /** For a move that takes an earlier one back: the place and the paths that
   * move's response reported (MoveEntryRequestBody). */
  after?: string | null;
  restore?: Record<string, RewrittenPath[]>;
}

/** A move refused because the folder it goes to already holds its name: the
 * entry in the way, and the next name there that's free. */
export interface TakenMove {
  move: EntryMove;
  taken: { name: string; type: "file" | "directory" };
  free: string;
}

/** What to post in place of a refused move. `before` runs first, such as
 * removing the entry in the way; what it throws keeps the move from
 * happening, and what it returns is a note for the report. */
export interface TakenAnswer {
  move: EntryMove;
  before?: () => Promise<string | undefined>;
}

export interface MoveOptions {
  /** Leads the report of the moves that stayed. */
  failed?: string;
  /** Asked once the other moves have landed, `moved` of them, about every
   * move refused for a taken name: an answer for each, in order, undefined
   * for one that stays. Resolving to undefined leaves them all, unreported.
   * Without it they are reported with the rest that stayed. */
  settleTaken?: (
    taken: readonly TakenMove[],
    moved: number,
  ) => Promise<readonly (TakenAnswer | undefined)[] | undefined>;
}

/** Moves each entry, then settles everything the moves displaced: open tabs
 * and models re-keyed, rewritten documents re-read and recorded, the tree
 * refreshed, each pane on a moved tab re-read if it keeps its own copy, and
 * anything a rewrite could not repair reported.
 *
 * One flush before, a tree refresh after, and one notification naming every
 * entry that stayed where it was. Resolves to each move's response, in
 * order, undefined for one that did not happen: the caller has already been
 * told why through `notify`. */
export async function moveSpaceEntries(
  moves: readonly EntryMove[],
  deps: EntryMoveDeps,
  options: MoveOptions = {},
): Promise<(MoveEntryResponse | undefined)[]> {
  const { failed, settleTaken } = options;
  const results: (MoveEntryResponse | undefined)[] = moves.map(() => undefined);
  if (moves.every(({ from, to }) => from === to)) return results;

  // Before the move, not after: the server rewrites other documents as part
  // of it, and an edit still sitting in a buffer would be saved over that
  // rewrite a moment later. Same order, and the same reason, as a git action's
  // flush (services/gitActions.ts).
  const unsaved = await deps.flushPendingSave();
  if (unsaved) {
    deps.notify(describeUnsaved(unsaved, "moving"));
    return results;
  }

  // A Flow or Applet keeps its configured path across a move. Check before
  // posting even the first entry so cancelling leaves the selection intact.
  const canvases = moves.flatMap(({ from, to }) => {
    if (from === to) return [];
    if (isCanvasFile(from)) return [from];
    return flattenTreeFilePaths(findDirectoryNode(from)?.children ?? []).filter(isCanvasFile);
  });
  if (canvases.length) {
    try {
      const { files } = await fetchLinkedFrom(canvases);
      // An absolute path can break even inside the same moving folder.
      const tools = files.filter((path) => isAppletFile(path) || isFlowFile(path));
      if (
        tools.length &&
        !(await deps.confirm({
          title: "Change canvas paths?",
          message: [
            "These files will keep their paths to the canvas or its images.",
            ...dialogFileLabels(tools, pathNames),
          ],
          warning: "Check those paths before running the files again.",
          confirmLabel: "Continue",
        }))
      )
        return results;
    } catch (error) {
      deps.notify(error instanceof Error ? error.message : "Couldn't check canvas links.");
      return results;
    }
  }

  const stayed: { from: string; message: string }[] = [];
  const warnings: string[] = [];
  const followed: string[] = [];
  const taken: { index: number; refused: TakenMove }[] = [];
  let unrefreshed = false;

  // `asking`: a taken name is set aside for `settleTaken` rather than
  // reported, on the first try only.
  async function post(index: number, move: EntryMove, asking: boolean): Promise<void> {
    const { from, to, after, restore } = move;
    let moved: MoveEntryResponse;
    try {
      moved = await postMoveEntry(from, to, { after, restore });
    } catch (error) {
      if (asking && error instanceof NameTakenError) {
        taken.push({ index, refused: { move, taken: error.taken, free: error.free } });
      } else stayed.push({ from, message: error instanceof Error ? error.message : "Failed to move." });
      return;
    }
    results[index] = moved;
    unrefreshed = true;

    for (const entry of [{ from, to: moved.path }, ...(moved.companion ? [moved.companion] : [])]) {
      const active = deps.activePath();
      if (active !== undefined && movedWith(active, entry.from)) {
        deps.onActivePathMoved(repath(active, entry.from, entry.to));
      }
      canvasFills().move(entry.from, entry.to);
      if (deps.tabs.repath(entry.from, entry.to)) followed.push(entry.to);
      deps.documents.move(entry.from, entry.to);
    }

    // After the re-keying above, so these post-move paths name models that are
    // actually open. Re-reading is safe because the flush left nothing unsaved;
    // a path that has no model open is skipped, and one that can't be re-read
    // was just written by the rewrite, so it isn't a case worth unwinding for.
    if (moved.rewritten?.length) {
      await deps.documents.reloadPaths(moved.rewritten);

      // The move's own outcome is on screen, but the rewrite's isn't: documents
      // the user never opened were edited on disk and turn up later as changes
      // they didn't type, so the Console lists their paths, the form the
      // question takes in Source Control.
      //
      // Warnings stay a notification, below: the Console is off by default, and
      // a collision needs an answer.
      const count = moved.rewritten.length;
      deps.modelConsole.logEntry(
        "info",
        "MOVE",
        `Moved ${from} → ${moved.path} and updated ${countText(count, "document")}`,
        moved.rewritten.join("\n"),
      );
    }
    if (moved.warnings?.length) warnings.push(...moved.warnings);
  }

  async function refresh(): Promise<void> {
    if (!unrefreshed) return;
    unrefreshed = false;
    await deps.refreshTree();
    // After the refresh, so a gallery on a renamed folder finds its folders in
    // the tree, for their icons.
    for (const path of followed.splice(0)) await deps.tabs.followMove(path);
  }

  for (const [index, move] of moves.entries()) {
    if (move.from !== move.to) await post(index, move, settleTaken !== undefined);
  }
  const notes: string[] = [];
  if (taken.length > 0 && settleTaken) {
    // The rest are on screen where they landed before the question.
    await refresh();
    const moved = results.filter((result) => result !== undefined).length;
    const answers =
      (await settleTaken(
        taken.map(({ refused }) => refused),
        moved,
      )) ?? [];
    for (const [at, answer] of answers.entries()) {
      if (!answer) continue;
      const { index } = taken[at];
      try {
        const note = await answer.before?.();
        if (answer.before) unrefreshed = true;
        if (note) notes.push(note);
      } catch (error) {
        stayed.push({ from: answer.move.from, message: error instanceof Error ? error.message : "Failed to move." });
        continue;
      }
      await post(index, answer.move, false);
    }
  }
  await refresh();
  // A lone move's refusal is the server's own message; several moves name
  // each entry that stayed beside its reason.
  if (moves.length === 1 && stayed.length === 1 && !failed) notes.unshift(stayed[0].message);
  else if (stayed.length > 0) {
    const lines = stayed.map(({ from, message }) => `${basenameOf(from)}: ${message}`);
    notes.unshift(`${failed ?? "Couldn't move everything."}\n\n${lines.join("\n")}`);
  }
  notes.push(...warnings);
  if (notes.length > 0) deps.notify(notes.join("\n\n"));
  return results;
}
