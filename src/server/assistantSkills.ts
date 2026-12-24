// What the assistant is told of the skills, and how it reads one. No space
// skill reaches it in a space nobody trusted, since a skill can steer it,
// and no private file ever does (docs/architecture.md's Privacy): a skill
// whose SKILL.md is private is never named, and a private file in one is
// refused as a private document is.
//
// The user's own skills come after the space's, in any space, trusted or
// not: they are the user's, not the space's. One the space has a skill of
// the same name for gives way to it.

import { formatSkillAddress, parseSkillAddress } from "../protocol/agentsAddress.ts";
import type { SkillEntry } from "../protocol/api.ts";
import { isPrivateContent } from "../protocol/privacy.ts";
import { isReadableSkill, isShadowedUserSkill, SKILL_FILE } from "../protocol/skills.ts";
import { contentFiles } from "./contentFiles.ts";
import { linkBelow } from "./entryOnDisk.ts";
import { spaceSkillsFolder } from "./rootedFiles.ts";
import { listSkills } from "./skills.ts";
import { revisionOf } from "./spaceFiles.ts";
import { userSkillsFolder } from "./userSkills.ts";

/** A skill the assistant is told of, by its folder's name, and whether it is
 * one of the user's own. */
export interface AssistantSkill {
  readonly folder: string;
  readonly description?: string;
  readonly user: boolean;
}

/** The longest a description runs in the assistant's list: a model chooses a
 * skill by it, and the whole of it comes with SKILL.md. */
export const LISTED_DESCRIPTION_MAX = 200;

export const CREATE_SKILL_GUIDE =
  "For a skill, create `.agents/skills/<name>/SKILL.md` first. In frontmatter, set name to the folder name " +
  "and description to the skill's purpose and when to use it. Add supporting Markdown files there.";

/** The skills the assistant is told of: the space's only once it is trusted,
 * then the user's own while the setting is on. */
export async function assistantSkills(spaceRoot: string, trusted: boolean): Promise<AssistantSkill[]> {
  const listed = await listSkills(spaceRoot);
  const told =
    (user: boolean) =>
    ({ folder, description }: SkillEntry) => ({
      folder,
      ...(description !== undefined && { description }),
      user,
    });
  const space = trusted ? listed.skills.filter(isReadableSkill) : [];
  const own = (listed.user ?? []).filter(
    (skill) => isReadableSkill(skill) && !isShadowedUserSkill(skill, listed.skills),
  );
  return [...space.map(told(false)), ...own.map(told(true))];
}

/** The prompt's section on them. Past `limit`, the list names them only. */
export function skillsSection(skills: readonly AssistantSkill[], limit: number): string {
  const intro =
    "You have these skills: instructions for a kind of task, each with files of its own. When the " +
    "user asks for something a skill is for, read it with read_skill and follow it. Its scripts can't " +
    "run here: use its instructions and reference files.";
  const described = skills.map(({ folder, description }) =>
    description === undefined ? `- \`${folder}\`` : `- \`${folder}\`: ${cut(description)}`,
  );
  const full = `${intro}\n\n${described.join("\n")}`;
  return full.length <= limit ? full : `${intro}\n\n${skills.map(({ folder }) => `- \`${folder}\``).join("\n")}`;
}

/** The instructions' section holding the skills the user named with
 * `/name`, each as read_skill would have answered. */
export function namedSkillsSection(reads: readonly string[]): string {
  const intro =
    "## Skills the user named\n\nThe user named these skills in their message, so each was read for " +
    "you: follow them for this request.";
  return `${intro}\n\n${reads.join("\n\n")}`;
}

// Whole characters only, so the cut never splits a surrogate pair.
function cut(text: string): string {
  const characters = [...text];
  return characters.length <= LISTED_DESCRIPTION_MAX
    ? text
    : `${characters.slice(0, LISTED_DESCRIPTION_MAX).join("").trimEnd()}…`;
}

/** What read_skill answers: the file, cut at `limit`, or why it can't be
 * read. `read` says whether the skill was read, for the thread to show, and
 * `whole` is the file as read when none of it was cut, for an edit to it. */
export async function readSkillForAssistant(
  spaceRoot: string,
  { folder, user }: AssistantSkill,
  file: string | undefined,
  limit: number,
): Promise<{ text: string; read: boolean; whole?: { content: string; revision: string } }> {
  const refused = (text: string) => ({ text, read: false });
  const privateSkill = `The skill "${folder}" is private, so it can't be read here.`;
  const listed = await listSkills(spaceRoot);
  const skill = (user ? (listed.user ?? []) : listed.skills).find((each) => each.folder === folder);
  if (!skill || !isReadableSkill(skill))
    return refused(skill?.private ? privateSkill : `There's no skill "${folder}".`);
  const wanted = file ?? SKILL_FILE;
  try {
    parseSkillAddress(formatSkillAddress(folder, wanted));
  } catch {
    return refused(`"${wanted}" isn't a path in the skill "${folder}".`);
  }
  const entry = skill.files.find((each) => each.path === wanted);
  if (!entry) return refused(`The skill "${folder}" has no file "${wanted}".`);
  const kept = `"${wanted}" in the skill "${folder}" is private, so it can't be read here.`;
  if (entry.private) return refused(kept);

  // The user's folder and its skill folders may be links
  // (src/server/skills.ts), so a user skill's check starts at its own folder.
  const dir = user ? userSkillsFolder() : spaceSkillsFolder(spaceRoot);
  if (dir === undefined) return refused(`There's no skill "${folder}".`);
  const absolute = contentFiles.path(dir, folder, wanted);
  if (linkBelow(user ? contentFiles.path(dir, folder) : spaceRoot, absolute) !== undefined) {
    return refused(`The skill "${folder}" has no file "${wanted}".`);
  }
  let bytes: Buffer;
  try {
    bytes = await contentFiles.readBytes(absolute);
  } catch {
    return refused(`"${wanted}" in the skill "${folder}" couldn't be read.`);
  }
  const content = bytes.toString("utf8");
  // Read again since it was listed, so a file made private since is too.
  if (isPrivateContent(wanted, content)) return refused(wanted === SKILL_FILE ? privateSkill : kept);
  if (content.includes("\u0000")) return refused(`"${wanted}" in the skill "${folder}" isn't text.`);
  const cut = content.length > limit;
  const shown = cut ? `${content.slice(0, limit)}\n\n[Cut short at the assistant's size limit.]` : content;
  const whole = cut ? {} : { whole: { content, revision: revisionOf(bytes) } };
  if (file !== undefined) {
    return { text: `\`${wanted}\` from the skill \`${folder}\`:\n\n${shown}`, read: true, ...whole };
  }
  const others = skill.files.filter((each) => each.path !== SKILL_FILE && !each.private).map((each) => each.path);
  const list = others.length
    ? `\n\nIts other files, each read by passing its path as \`file\`:\n${others.map((each) => `- ${each}`).join("\n")}`
    : "";
  return { text: `The skill \`${folder}\`:\n\n${shown}${list}`, read: true, ...whole };
}
