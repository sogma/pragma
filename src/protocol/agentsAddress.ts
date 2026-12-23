// Skill addresses (docs/protocol.md's Addresses and libraries): a skill's
// file is named by its path from the space root, `.agents/skills/...`, or
// from the user's home folder, `user:.agents/skills/...`.
//
// This parser is the only one that takes them. parseRootedPath reads the
// space's as a path to a hidden entry and refuses `user:`, so links, Flows,
// grants and the file routes refuse both without a word of their own.
import { illegalEntryNameReason } from "./entryName.ts";

export const SPACE_SCHEME = "space:";
export const USER_SCHEME = "user:";

/** The folders a skill's address runs through, from either root. */
export const AGENTS_FOLDER = ".agents";
export const SKILLS_FOLDER = "skills";
const SKILLS_PATH = `${AGENTS_FOLDER}/${SKILLS_FOLDER}/`;

/** A skill's folder or a file in it: `path` runs from the skill's folder,
 * "" naming the folder itself. `user` says it is one of the user's own. */
export interface SkillAddress {
  readonly skill: string;
  readonly path: string;
  readonly user: boolean;
}

/** Whether `input`, with or without `space:`, is a path in the space's skills. */
export function isSpaceSkillAddress(input: string): boolean {
  return (input.startsWith(SPACE_SCHEME) ? input.slice(SPACE_SCHEME.length) : input).startsWith(SKILLS_PATH);
}

export function isUserSkillAddress(input: string): boolean {
  return input.startsWith(USER_SCHEME);
}

/** Whether `input` is a space skill's address or a user skill's. */
export function isSkillAddress(input: string): boolean {
  return isSpaceSkillAddress(input) || isUserSkillAddress(input);
}

/** The names in a space path that must read as entry names: all of them, but
 * for the two hidden folders a skill's path runs through. */
export function entryNamesIn(path: string): string[] {
  const names = path.split("/");
  const hidden = [AGENTS_FOLDER, SKILLS_FOLDER];
  const skill = names.slice(0, hidden.length).every((name, index) => name === hidden[index]);
  return skill ? names.slice(hidden.length) : names;
}

/** Parses `.agents/skills/<skill>` or `.agents/skills/<skill>/<path>`, from
 * the space (bare or after `space:`) or after `user:`, a trailing `/` allowed
 * as a folder's marker. Throws, saying why, on any other path and on a
 * segment no path may hold. */
export function parseSkillAddress(input: string): SkillAddress {
  const user = isUserSkillAddress(input);
  const rest = user
    ? input.slice(USER_SCHEME.length)
    : input.startsWith(SPACE_SCHEME)
      ? input.slice(SPACE_SCHEME.length)
      : input;
  const segments = (rest.endsWith("/") ? rest.slice(0, -1) : rest).split("/");
  if (segments.length < 3 || segments[0] !== AGENTS_FOLDER || segments[1] !== SKILLS_FOLDER) {
    throw new Error(
      `"${input}" names no skill: a skill's address starts ${user ? USER_SCHEME : ""}${SKILLS_PATH}<skill>`,
    );
  }
  for (const segment of segments.slice(2)) {
    const problem = segmentProblem(segment);
    if (problem) throw new Error(`"${input}" can't be read: ${problem}`);
  }
  return { skill: segments[2], path: segments.slice(3).join("/"), user };
}

/** The address, bare for the space's as every space path is stored. */
export function formatSkillAddress(skill: string, path = "", user = false): string {
  return `${user ? USER_SCHEME : ""}${SKILLS_PATH}${skill}${path ? `/${path}` : ""}`;
}

/** Where a skill or its file sits, as an agent names it: from the space's
 * folder for a space skill, from `~` for a user skill. */
export function skillFolderPath({ skill, path, user }: SkillAddress): string {
  return `${user ? "~/" : ""}${SKILLS_PATH}${skill}${path ? `/${path}` : ""}`;
}

function segmentProblem(segment: string): string | null {
  if (segment === "") return "it has an empty segment";
  if (segment === "." || segment === "..") return `it has a "${segment}" segment`;
  if (segment.includes("\\")) return "it has a backslash";
  return illegalEntryNameReason(segment);
}
