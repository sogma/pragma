// What a thread may change in the space's skills: their Markdown files, and a
// new skill, which starts with its SKILL.md. The space's trust is the
// caller's to check.
import { formatSkillAddress, parseSkillAddress } from "../../protocol/agentsAddress.ts";
import { entryNameKey } from "../../protocol/entryName.ts";
import { isPrivateContent } from "../../protocol/privacy.ts";
import { basenameOf, dirnameOf } from "../../protocol/rootedPath.ts";
import { readSkillHead, SKILL_FILE, skillNameProblem } from "../../protocol/skills.ts";
import { isMarkdownFile } from "../../protocol/types.ts";
import type { SpaceFS } from "./spaceFS.ts";

/** Whether an agent may read a skill at all: its SKILL.md is there, and
 * private neither as `view` shows it nor as the space keeps it. */
export function isOpenSkill(view: SpaceFS, kept: SpaceFS, skill: string): boolean {
  const head = formatSkillAddress(skill, SKILL_FILE);
  if (view.stat(head)?.kind !== "file") return false;
  return [view, kept].every((each) => each.stat(head)?.kind !== "file" || !isPrivateContent(head, each.readText(head)));
}

// The name a skill's folder goes by, which folds as any entry's does. A
// view's own lookup by name passes over every hidden folder.
function heldName(view: SpaceFS, skill: string): string | undefined {
  const folder = formatSkillAddress(skill);
  if (view.stat(folder)) return skill;
  const all = dirnameOf(folder);
  const names = view.stat(all) ? view.list(all).map((entry) => basenameOf(entry.path)) : [];
  return names.find((name) => entryNameKey(name) === entryNameKey(skill));
}

/** What keeps `text` from being a skill's file, for the model to mend.
 * `before` is the text it replaces, absent for a new file. */
export function checkSkillFile(
  view: SpaceFS,
  kept: SpaceFS,
  target: string,
  text: string,
  before: string | undefined,
): readonly string[] {
  const { skill, path } = parseSkillAddress(target);
  if (!path) return ["Name a file in the skill, not the skill's folder. Its folders come with its files."];
  if (!isMarkdownFile(path)) {
    return ["Only a skill's Markdown files change from a thread. Describe this change for the user to make."];
  }
  const breaks = path === SKILL_FILE ? readSkillHead(skill, text).problems : [];
  if (before !== undefined) {
    // A skill the user left with problems stays theirs to mend.
    const had = path === SKILL_FILE ? readSkillHead(skill, before).problems : [];
    return breaks.filter((problem) => !had.includes(problem));
  }
  const held = heldName(view, skill);
  if (held === undefined) {
    if (path !== SKILL_FILE) {
      const head = formatSkillAddress(skill, SKILL_FILE);
      return [`There's no skill \`${skill}\`. Propose its \`${head}\` first, then its other files.`];
    }
    const name = skillNameProblem(skill);
    if (name) return [`This can't name a skill. ${name}.`];
    if (!breaks.length) return [];
    return [`A new skill's ${SKILL_FILE} must name it and say when to use it, in its frontmatter.`, ...breaks];
  }
  if (held !== skill) {
    return [`That skill's folder is \`${held}\`, so name the file \`${formatSkillAddress(held, path)}\`.`];
  }
  if (!isOpenSkill(view, kept, skill)) {
    return [`A skill \`${skill}\` is already here and you can't read it, so pick another name.`];
  }
  return [];
}
