// The files the assistant reads as its instructions, and which of a turn's
// changes therefore wait for the user. The assistant's tools and its change
// card both ask here, so what the model is told matches what the card does.
import { AGENTS_FOLDER, SKILLS_FOLDER, SPACE_SCHEME } from "./agentsAddress.ts";
import type { TurnChange } from "./api.ts";
import { isNamed } from "./entryName.ts";
import { isAgentsFile } from "./scopes.ts";

/** Whether `path`, from the space root, is a file the assistant reads as its
 * instructions: any folder's `AGENTS.md`, or anything of a skill's, its
 * folders named in any case. */
export function isAssistantRulesFile(path: string): boolean {
  return isAgentsFile(path) || isSkillPath(path);
}

function isSkillPath(path: string): boolean {
  const [agents, skills] = (path.startsWith(SPACE_SCHEME) ? path.slice(SPACE_SCHEME.length) : path).split("/");
  return skills !== undefined && isNamed(agents, AGENTS_FOLDER) && isNamed(skills, SKILLS_FOLDER);
}

/** Why a change waits for the user to decide it: it falls outside the
 * thread's folders, it is an `AGENTS.md` or a skill's file, it needs a change
 * that waits, or the mode is Suggesting. The first that holds is the one
 * given, so a change waits in Editing exactly when it has a reason other
 * than the mode. */
export type WaitReason = "outside" | "instructions" | "skill" | "needs" | "suggesting";

/** Why each of a turn's changes waits, undefined for one Editing writes as
 * the reply arrives. The assistant's tools and its change card both ask here,
 * so the assistant never rewrites its own instructions, nor reaches past what
 * it was let change, unseen. */
export function waitReasons(turn: readonly TurnChange[], mode: "suggesting" | "editing"): (WaitReason | undefined)[] {
  const reasons: (WaitReason | undefined)[] = [];
  for (const change of turn) {
    const target =
      change.kind === "edit" ? change.path : change.parentPath ? `${change.parentPath}/${change.name}` : change.name;
    reasons.push(
      change.outside !== undefined
        ? "outside"
        : isAgentsFile(target)
          ? "instructions"
          : isSkillPath(target)
            ? "skill"
            : (change.needs ?? []).some((need) => reasons[need] !== undefined)
              ? "needs"
              : mode === "suggesting"
                ? "suggesting"
                : undefined,
    );
  }
  return reasons;
}
