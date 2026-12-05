// The folder `user:` addresses run from: the user's home folder, unless the
// host embedding Pragma installs another or none. Only its `.agents/skills/`
// is ever read, and only while Settings turns user skills on.
import { homedir } from "node:os";
import path from "node:path";
import { loadGlobalConfig } from "../config/loadConfig.ts";
import { AGENTS_FOLDER, SKILLS_FOLDER } from "../protocol/agentsAddress.ts";

let installed: () => string | undefined = homedir;

/** Puts `folder` in place of the home folder; undefined from it means none. */
export function installUserFolder(folder: () => string | undefined): void {
  installed = folder;
}

/** The folder holding the user's skills, or undefined while the setting is
 * off or the host has none. */
export function userSkillsFolder(): string | undefined {
  if (loadGlobalConfig().userSkills !== true) return undefined;
  const root = installed();
  return root === undefined ? undefined : path.join(root, AGENTS_FOLDER, SKILLS_FOLDER);
}
