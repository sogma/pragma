// The files the copilot reads as its instructions, and which of a turn's
// changes therefore wait for the writer. The copilot's tools and its change
// card both ask here, so what the model is told matches what the card does.
import { AGENTS_FOLDER, SKILLS_FOLDER, SPACE_SCHEME } from "./agentsAddress.ts";
import type { TurnChange } from "./api.ts";
import { isNamed } from "./entryName.ts";
import { isAgentsFile } from "./scopes.ts";

/** Whether `path`, from the space root, is a file the copilot reads as its
 * instructions: any folder's `AGENTS.md`, or anything of a skill's, its
 * folders named in any case. */
export function isCopilotRulesFile(path: string): boolean {
  return isAgentsFile(path) || isSkillPath(path);
}

function isSkillPath(path: string): boolean {
  const [agents, skills] = (path.startsWith(SPACE_SCHEME) ? path.slice(SPACE_SCHEME.length) : path).split("/");
  return skills !== undefined && isNamed(agents, AGENTS_FOLDER) && isNamed(skills, SKILLS_FOLDER);
}

/** Which of a turn's changes wait for the writer to decide: every one in
 * Suggesting, and in Editing a change to a rules file or outside the chat's
 * folders and every change that needs one, so the copilot never rewrites its
 * own instructions, nor reaches past what it was let change, unseen. */
export function waitingChanges(turn: readonly TurnChange[], mode: "suggesting" | "editing"): boolean[] {
  const waits: boolean[] = [];
  for (const change of turn) {
    const target =
      change.kind === "edit" ? change.path : change.parentPath ? `${change.parentPath}/${change.name}` : change.name;
    waits.push(
      mode === "suggesting" ||
        change.outside !== undefined ||
        isCopilotRulesFile(target) ||
        (change.needs ?? []).some((need) => waits[need]),
    );
  }
  return waits;
}
