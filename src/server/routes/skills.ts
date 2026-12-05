// The space's skills (src/server/skills.ts), for the Skills section. The
// space's trust comes with them, since no skill reaches a model in a space
// nobody trusted.
import type { Hono } from "hono";
import { loadGlobalConfig, spaceTrust } from "../../config/loadConfig.ts";
import type { SkillsResponse } from "../../protocol/api.ts";
import { listSkills, skillsVersion } from "../skills.ts";
import type { RouteContext } from "./shared.ts";

const isTrusted = (spaceRoot: string) => spaceTrust(loadGlobalConfig(), spaceRoot) === true;

// The trust is in the version, so a space trusted from Manage Spaces or
// Source Control shows in the section as an edit to a skill does.
const shownVersion = (files: string, trusted: boolean) => (trusted ? files : `${files}-untrusted`);

/** The version the change ask answers for the skills, the one their list
 * comes with. */
export async function skillsShownVersion(spaceRoot: string): Promise<string> {
  return shownVersion(await skillsVersion(spaceRoot), isTrusted(spaceRoot));
}

export function mountSkillRoutes(app: Hono, { spaceRoot }: RouteContext): void {
  app.all("/api/space/skills", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    const listed = await listSkills(spaceRoot);
    const trusted = isTrusted(spaceRoot);
    return c.json<SkillsResponse>({ ...listed, version: shownVersion(listed.version, trusted), trusted });
  });
}
