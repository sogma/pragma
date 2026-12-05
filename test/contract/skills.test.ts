import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findSpaceId, loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import type { SkillsResponse, SpaceChangesResponse } from "../../src/protocol/api.ts";
import { startTestServer, type TestServer } from "../support/testServer.ts";

// /api/space/skills over real HTTP, against its own copy of the template
// space, which holds no skills of its own.
describe("API contract — skills", () => {
  let testServer: TestServer;

  beforeAll(async () => {
    testServer = await startTestServer();
  });

  afterAll(async () => {
    await testServer.close();
  });

  async function place(relative: string, content: string): Promise<void> {
    const absolute = path.join(testServer.spaceRoot, relative);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }

  async function skills(): Promise<SkillsResponse> {
    return (await (await fetch(`${testServer.baseUrl}/api/space/skills`)).json()) as SkillsResponse;
  }

  async function changes(query: string): Promise<SpaceChangesResponse> {
    return (await (await fetch(`${testServer.baseUrl}/api/space/changes${query}`)).json()) as SpaceChangesResponse;
  }

  it("lists the skills in .agents/skills/ with the space's trust", async () => {
    expect(await skills()).toMatchObject({ trusted: false, skills: [] });
    await place(".agents/skills/review/SKILL.md", "---\nname: review\ndescription: Reviews a draft.\n---\nSteps.\n");
    const listed = await skills();
    expect(listed.skills).toEqual([
      {
        folder: "review",
        name: "review",
        description: "Reviews a draft.",
        problems: [],
        private: false,
        files: [{ path: "SKILL.md" }],
      },
    ]);

    const config = loadGlobalConfig();
    const id = findSpaceId(config, testServer.spaceRoot);
    const record = id === undefined ? undefined : config.spaces?.[id];
    if (id === undefined || !record) throw new Error("The test space isn't registered");
    saveGlobalConfig({ ...config, spaces: { ...config.spaces, [id]: { ...record, trusted: true } } });
    const trusted = await skills();
    expect(trusted.trusted).toBe(true);
    // The trust is in the version, so a page following it sees it change.
    expect(trusted.version).not.toBe(listed.version);
  });

  it("answers the skills' version in the change ask when asked, the one their list comes with", async () => {
    expect((await changes("")).skills).toBeUndefined();
    await place(".agents/skills/outline/SKILL.md", "---\nname: outline\ndescription: Outlines.\n---\n");
    const before = (await changes("?skills")).skills;
    expect(before).toBe((await skills()).version);

    await place(".agents/skills/outline/SKILL.md", "---\nname: outline\ndescription: Outlines a story.\n---\n");
    expect((await changes("?skills")).skills).not.toBe(before);
  });

  it("lets no file route read a skill", async () => {
    await place(".agents/skills/review/SKILL.md", "---\nname: review\ndescription: Quokka.\n---\n");
    for (const written of ["agents:skills/review/SKILL.md", ".agents/skills/review/SKILL.md"]) {
      const res = await fetch(`${testServer.baseUrl}/api/file?path=${encodeURIComponent(written)}`);
      expect(res.ok, written).toBe(false);
      expect(await res.text()).not.toContain("Quokka");
    }
  });

  it("takes only a GET", async () => {
    expect((await fetch(`${testServer.baseUrl}/api/space/skills`, { method: "POST" })).status).toBe(405);
  });
});
