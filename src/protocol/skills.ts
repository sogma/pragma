// The Agent Skills format (agentskills.io/specification): a skill is a
// folder holding SKILL.md, whose frontmatter names the skill and says when
// to use it. These are the rules a skill can break that agents would refuse
// or misread it for, worded for the person who will fix them.
import type { SkillEntry } from "./api.ts";
import { entryNameKey } from "./entryName.ts";
import { readFrontmatter } from "./frontmatter.ts";

export const SKILL_FILE = "SKILL.md";
export const SKILL_NAME_MAX = 64;
export const SKILL_DESCRIPTION_MAX = 1024;
/** The most files a skill lists: as many as the MCP skills extension
 * serves of one. */
export const SKILL_FILES_MAX = 512;
/** The most a folder brought in from outside the space may hold, in bytes. */
export const SKILL_IMPORT_BYTES_MAX = 20 * 1024 * 1024;

/** What a skill's SKILL.md says of it, and each rule it breaks. */
export interface SkillHead {
  readonly name?: string;
  readonly description?: string;
  readonly problems: string[];
}

// Lowercase letters and digits in runs joined by single hyphens: no leading,
// trailing or doubled hyphen.
const SKILL_NAME = /^[\p{Ll}\p{Nd}]+(?:-[\p{Ll}\p{Nd}]+)*$/u;

/** Why `name` can't name a skill, or undefined when it can. */
export function skillNameProblem(name: string): string | undefined {
  if (name.length > SKILL_NAME_MAX) return `Its name runs past ${SKILL_NAME_MAX} characters`;
  if (!SKILL_NAME.test(name)) return "Its name takes only lowercase letters, digits and single hyphens";
  return undefined;
}

/** The name and description a skill's SKILL.md gives, read from the skill's
 * folder `folder`, which the name must match. */
export function readSkillHead(folder: string, content: string): SkillHead {
  const { data, error } = readFrontmatter(content);
  if (error !== undefined) return { problems: [`Its frontmatter doesn't read: ${error}`] };
  const problems: string[] = [];
  const name = typeof data.name === "string" && data.name.trim() ? data.name.trim() : undefined;
  if (name === undefined) problems.push("Its frontmatter has no name");
  else {
    const problem = skillNameProblem(name);
    if (problem) problems.push(problem);
    if (name !== folder) problems.push(`It's named “${name}”, not after its folder`);
  }
  const description =
    typeof data.description === "string" && data.description.trim() ? data.description.trim() : undefined;
  if (description === undefined) problems.push("Its frontmatter has no description");
  else if (description.length > SKILL_DESCRIPTION_MAX) {
    problems.push(`Its description runs past ${SKILL_DESCRIPTION_MAX.toLocaleString("en-US")} characters`);
  }
  return { name, description, problems };
}

/** Whether a model may read the skill at all: its SKILL.md is there and
 * not private. Trust is the caller's to check. */
export function isReadableSkill(skill: SkillEntry): boolean {
  return !skill.private && skill.files[0]?.path === SKILL_FILE;
}

/** Whether a user skill gives way in this space: the space has a skill in a
 * folder of its name, folded as entry names are. The space's wins whether
 * or not a model may read it, so what a name means here is the space's. */
export function isShadowedUserSkill(user: SkillEntry, space: readonly SkillEntry[]): boolean {
  const key = entryNameKey(user.folder);
  return space.some((skill) => entryNameKey(skill.folder) === key);
}

// `/name` starting a word, the name ending there: `/review-draft` never
// reads as `/review`, and `notes/review` names nothing.
const NAMED_SKILL = /(?<=^|[\s(])\/([\p{Ll}\p{Nd}]+(?:-[\p{Ll}\p{Nd}]+)*)(?=$|[\s.,;:!?)])/gu;

/** The skills a chat message names with `/name`, each once, in order, among
 * `known`; any other `/word` is plain text. */
export function skillsNamedIn(message: string, known: readonly string[]): string[] {
  const named: string[] = [];
  for (const [, name] of message.matchAll(NAMED_SKILL)) {
    if (known.includes(name) && !named.includes(name)) named.push(name);
  }
  return named;
}
