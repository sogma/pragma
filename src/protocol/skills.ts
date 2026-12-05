// The Agent Skills format (agentskills.io/specification): a skill is a
// folder holding SKILL.md, whose frontmatter names the skill and says when
// to use it. These are the rules a skill can break that agents would refuse
// or misread it for, worded for the person who will fix them.
import { readFrontmatter } from "./frontmatter.ts";

export const SKILL_FILE = "SKILL.md";
export const SKILL_NAME_MAX = 64;
export const SKILL_DESCRIPTION_MAX = 1024;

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
