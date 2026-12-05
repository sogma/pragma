// `agents:` addresses (docs/protocol.md's Addresses and libraries): a path
// under the space root's `.agents/` folder, which no space path names. This
// parser is the scheme's only one. parseRootedPath refuses it, so links,
// Flows, grants and the file routes refuse it without a word of their own;
// only an operation that calls this takes one.
import { illegalEntryNameReason } from "./entryName.ts";

export const AGENTS_SCHEME = "agents:";

/** The folders an `agents:skills/` address starts from, from the space root. */
export const AGENTS_FOLDER = ".agents";
export const SKILLS_FOLDER = "skills";

/** A skill's folder or a file in it: `path` runs from the skill's folder,
 * "" naming the folder itself. */
export interface SkillAddress {
  readonly skill: string;
  readonly path: string;
}

export function isAgentsAddress(input: string): boolean {
  return input.startsWith(AGENTS_SCHEME);
}

/** Parses `agents:skills/<skill>` or `agents:skills/<skill>/<path>`, a
 * trailing `/` allowed as a folder's marker. Throws, saying why, on any
 * other address and on a segment no path may hold. */
export function parseSkillAddress(input: string): SkillAddress {
  if (!isAgentsAddress(input)) throw new Error(`"${input}" is not an agents: address`);
  const rest = input.slice(AGENTS_SCHEME.length);
  const segments = (rest.endsWith("/") ? rest.slice(0, -1) : rest).split("/");
  if (segments.length < 2 || segments[0] !== SKILLS_FOLDER) {
    throw new Error(`"${input}" names no skill: an agents: address starts agents:skills/<skill>`);
  }
  for (const segment of segments) {
    const problem = segmentProblem(segment);
    if (problem) throw new Error(`"${input}" can't be read: ${problem}`);
  }
  return { skill: segments[1], path: segments.slice(2).join("/") };
}

export function formatSkillAddress(skill: string, path = ""): string {
  return `${AGENTS_SCHEME}${SKILLS_FOLDER}/${skill}${path ? `/${path}` : ""}`;
}

/** Where a skill or its file sits from the space's folder, as an agent
 * opened on the folder names it. */
export function skillFolderPath({ skill, path }: SkillAddress): string {
  return `${AGENTS_FOLDER}/${SKILLS_FOLDER}/${skill}${path ? `/${path}` : ""}`;
}

function segmentProblem(segment: string): string | null {
  if (segment === "") return "it has an empty segment";
  if (segment === "." || segment === "..") return `it has a "${segment}" segment`;
  if (segment.includes("\\")) return "it has a backslash";
  return illegalEntryNameReason(segment);
}
