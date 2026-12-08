// Undo and Redo for the moves and renames made from a tree or a gallery, one
// stack per window for the session. Taking a step back is a move back through
// the one move path, so everything a move carries follows the entry back. The
// entry's place in its folder's manual order and the paths the move rewrote
// travel back as the server reported them, so the space returns as it was.
import type { MoveEntryResponse, RewrittenPath } from "../../src/protocol/api.ts";
import { basenameOf, dirnameOf, parseRootedPath } from "../../src/protocol/rootedPath.ts";
import { rootName } from "../core/paths.ts";
import { countText } from "../lib/dom.ts";
import type { EntryMove } from "./entryMove.ts";

export type MoveKind = "move" | "rename";
export type MoveDirection = "undo" | "redo";

/** A move that landed, with what taking it back passes to the server. */
interface DoneMove {
  from: string;
  to: string;
  wasAfter?: string | null;
  rewrites?: Record<string, RewrittenPath[]>;
}

interface Step {
  kind: MoveKind;
  moves: DoneMove[];
}

/** How many steps Undo keeps; older ones are let go. */
const KEPT_STEPS = 100;

export interface MoveUndoDeps {
  /** Runs the moves through the one move path. `failed` leads the report
   * of any that stayed where they were. */
  move(moves: readonly EntryMove[], failed: string): Promise<readonly (MoveEntryResponse | undefined)[]>;
  /** Says what a step did, where the writer looks for it. */
  announce(text: string): void;
  /** Called whenever what Undo or Redo would take back may have changed. */
  changed(): void;
}

export interface MoveUndo {
  /** Keeps the moves that landed as one step, says what they did, and lets go
   * of whatever Redo held. */
  record(kind: MoveKind, moves: readonly EntryMove[], results: readonly (MoveEntryResponse | undefined)[]): void;
  /** What Undo or Redo would take back, or undefined with nothing to. */
  next(direction: MoveDirection): MoveKind | undefined;
  /** Takes the latest step back, or forward again. Steps run one at a time:
   * a second press waits for the first. */
  take(direction: MoveDirection): Promise<void>;
}

function landed(moves: readonly EntryMove[], results: readonly (MoveEntryResponse | undefined)[]): DoneMove[] {
  return moves.flatMap((move, index) => {
    const result = results[index];
    if (!result) return [];
    const done: DoneMove = { from: move.from, to: result.path };
    if (result.wasAfter !== undefined) done.wasAfter = result.wasAfter;
    if (result.rewrites && Object.keys(result.rewrites).length > 0) done.rewrites = result.rewrites;
    return [done];
  });
}

function folderName(path: string): string {
  const { root, path: inner } = parseRootedPath(dirnameOf(path));
  return inner === "" ? rootName(root) : basenameOf(inner);
}

/** "Moved notes.md to Drafts.", "Renamed b.md back to a.md." */
function describe(kind: MoveKind, moves: readonly DoneMove[], back: boolean): string {
  const again = back ? " back" : "";
  if (kind === "rename") return `Renamed ${basenameOf(moves[0].from)}${again} to ${basenameOf(moves[0].to)}.`;
  const what = moves.length === 1 ? basenameOf(moves[0].to) : countText(moves.length, "item");
  const folders = new Set(moves.map((move) => folderName(move.to)));
  return folders.size === 1 ? `Moved ${what}${again} to ${[...folders][0]}.` : `Moved ${what}${again}.`;
}

export function createMoveUndo(deps: MoveUndoDeps): MoveUndo {
  const stacks: Record<MoveDirection, Step[]> = { undo: [], redo: [] };
  let running: Promise<void> = Promise.resolve();

  function push(direction: MoveDirection, step: Step): void {
    const stack = stacks[direction];
    stack.push(step);
    if (stack.length > KEPT_STEPS) stack.shift();
  }

  // A move that stays where it is drops out of the step: the report says
  // why, and a step that kept it would fail the same way on every press.
  async function take(direction: MoveDirection): Promise<void> {
    const step = stacks[direction].pop();
    if (!step) return;
    const back: EntryMove[] = [...step.moves].reverse().map((done) => ({
      from: done.to,
      to: done.from,
      ...(done.wasAfter !== undefined ? { after: done.wasAfter } : {}),
      ...(done.rewrites ? { restore: done.rewrites } : {}),
    }));
    const noun = step.moves.length === 1 ? step.kind : `${step.kind}s`;
    const results = await deps.move(back, `Couldn't ${direction} the ${noun}.`);
    const moves = landed(back, results);
    if (moves.length === 0) return;
    push(direction === "undo" ? "redo" : "undo", { kind: step.kind, moves });
    deps.announce(describe(step.kind, moves, direction === "undo"));
  }

  return {
    record(kind, moves, results) {
      const done = landed(moves, results);
      if (done.length === 0) return;
      stacks.redo = [];
      push("undo", { kind, moves: done });
      deps.announce(describe(kind, done, false));
      deps.changed();
    },
    next: (direction) => stacks[direction].at(-1)?.kind,
    take(direction) {
      const task = running.then(() => take(direction)).finally(() => deps.changed());
      running = task.catch(() => undefined);
      return task;
    },
  };
}
