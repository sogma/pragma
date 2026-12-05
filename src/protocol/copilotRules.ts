// The files the copilot reads as its instructions, and which of a turn's
// changes therefore wait for the writer. The copilot's tools and its change
// card both ask here, so what the model is told matches what the card does.
import type { TurnChange } from "./api.ts";
import { isNamed } from "./entryName.ts";
import { basenameOf, dirnameOf } from "./rootedPath.ts";
import { isAgentsFile } from "./scopes.ts";

/** The space-root operating-rules filenames, in the order they win. The
 * scaffold writes `AGENTS.md`; `CLAUDE.md` is still read so a space holding
 * only that keeps loading its rules instead of silently losing them, and a
 * space carrying both resolves to the tool-neutral name. */
export const SPACE_RULES_FILES = ["AGENTS.md", "CLAUDE.md"] as const;

/** Whether `path`, from the space root, is a file the copilot reads as its
 * instructions: a folder's `AGENTS.md`, or a space rules file at the root. */
export function isCopilotRulesFile(path: string): boolean {
  if (isAgentsFile(path)) return true;
  return dirnameOf(path) === "" && SPACE_RULES_FILES.some((name) => isNamed(basenameOf(path), name));
}

/** Which of a turn's changes wait for the writer to decide: every one in
 * Suggesting, and in Editing a change to a rules file and every change that
 * needs one, so the copilot never rewrites its own instructions unseen. */
export function waitingChanges(turn: readonly TurnChange[], mode: "suggesting" | "editing"): boolean[] {
  const waits: boolean[] = [];
  for (const change of turn) {
    const target =
      change.kind === "edit" ? change.path : change.parentPath ? `${change.parentPath}/${change.name}` : change.name;
    waits.push(mode === "suggesting" || isCopilotRulesFile(target) || (change.needs ?? []).some((need) => waits[need]));
  }
  return waits;
}
