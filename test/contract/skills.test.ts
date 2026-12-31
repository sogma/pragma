import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findSpaceId, loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import {
  type LayoutResponse,
  type NewSkillResponse,
  type PutFileResponse,
  readWrittenPaths,
  type SkillFileResponse,
  type SkillsResponse,
  type SpaceChangesResponse,
  type TrashResponse,
  WRITTEN_HEADER,
} from "../../src/protocol/api.ts";
import { installUserFolder } from "../../src/server/userSkills.ts";
import { tempDir } from "../support/isolation.ts";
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
    // The template space ships one, which reads as a whole skill.
    const shipped = await skills();
    expect(shipped).toMatchObject({ trusted: false });
    expect(shipped.skills.map(({ folder, problems }) => ({ folder, problems }))).toEqual([
      { folder: "find-in-context", problems: [] },
    ]);
    await place(".agents/skills/review/SKILL.md", "---\nname: review\ndescription: Reviews a draft.\n---\nSteps.\n");
    const listed = await skills();
    expect(listed.skills.filter((skill) => skill.folder === "review")).toEqual([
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
    for (const written of [
      ".agents/skills/review/SKILL.md",
      "space:.agents/skills/review/SKILL.md",
      "user:.agents/skills/review/SKILL.md",
    ]) {
      const res = await fetch(`${testServer.baseUrl}/api/file?path=${encodeURIComponent(written)}`);
      expect(res.ok, written).toBe(false);
      expect(await res.text()).not.toContain("Quokka");
    }
  });

  it("takes a GET for the list and a POST for a new skill, nothing else", async () => {
    expect((await fetch(`${testServer.baseUrl}/api/space/skills`, { method: "PUT" })).status).toBe(405);
    expect((await fetch(`${testServer.baseUrl}/api/space/skills`, { method: "POST" })).status).toBe(400);
  });

  const fileUrl = (address: string) =>
    `${testServer.baseUrl}/api/space/skills/file?address=${encodeURIComponent(address)}`;

  function save(address: string, content: string, baseRevision?: string): Promise<Response> {
    return fetch(fileUrl(address), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content, baseRevision }),
    });
  }

  it("reads a skill's Markdown file and saves it over the revision it was read at", async () => {
    await place(".agents/skills/review/SKILL.md", "---\nname: review\ndescription: Reviews.\n---\nSteps.\n");
    const address = ".agents/skills/review/SKILL.md";
    const read = (await (await fetch(fileUrl(address))).json()) as SkillFileResponse;
    expect(read).toMatchObject({ address, content: "---\nname: review\ndescription: Reviews.\n---\nSteps.\n" });

    const saved = await save(address, "---\nname: review\ndescription: Reviews a draft.\n---\nSteps.\n", read.revision);
    expect(saved.status).toBe(200);
    // A save of a file that was there changes no listing, so names nothing.
    expect(saved.headers.get(WRITTEN_HEADER)).toBeNull();
    const { revision } = (await saved.json()) as PutFileResponse;
    expect(revision).not.toBe(read.revision);
    expect((await skills()).skills.find((skill) => skill.folder === "review")?.description).toBe("Reviews a draft.");

    // A copy read before that save is refused, and nothing is written.
    const stale = await save(address, "an old copy", read.revision);
    expect(stale.status).toBe(409);
    expect(await readFile(path.join(testServer.spaceRoot, ".agents/skills/review/SKILL.md"), "utf8")).toContain(
      "Reviews a draft.",
    );
  });

  it("refuses a file a tab can't show, and says a missing one isn't there", async () => {
    await place(".agents/skills/review/run.py", "print(1)\n");
    expect((await fetch(fileUrl(".agents/skills/review/run.py"))).status).toBe(400);
    expect((await fetch(fileUrl("notes/a.md"))).status).toBe(400);
    expect((await fetch(fileUrl(".agents/skills/review/gone.md"))).status).toBe(404);
  });

  // An unplugged drive says nothing about the files on it, and a 404 empties
  // the tabs that show them.
  it("answers for a file under a folder that is away as unreachable, not as missing", async () => {
    await using away = await startTestServer();
    const ask = async (address: string) => {
      const answer = await fetch(`${away.baseUrl}/api/space/skills/file?address=${encodeURIComponent(address)}`);
      return [answer.status, await answer.text()];
    };
    const shipped = ".agents/skills/find-in-context/SKILL.md";
    await rm(path.join(away.spaceRoot, ".agents"), { recursive: true });
    expect(await ask(shipped)).toEqual([404, "Not found"]);
    await rm(away.spaceRoot, { recursive: true });
    expect(await ask(shipped)).toEqual([503, "This space's folder can't be reached right now."]);

    const root = tempDir("pragma-contract-user-skills-");
    installUserFolder(() => root);
    saveGlobalConfig({ ...loadGlobalConfig(), userSkills: true });
    const user = "user:.agents/skills/outline/SKILL.md";
    expect(await ask(user)).toEqual([503, "The user skills folder can't be reached right now."]);
    await mkdir(path.join(root, ".agents", "skills"), { recursive: true });
    expect(await ask(user)).toEqual([404, "Not found"]);
  });

  it("follows a skill file's revision in the change ask, as any open file's", async () => {
    await place(".agents/skills/review/SKILL.md", "---\nname: review\ndescription: Reviews.\n---\n");
    const address = ".agents/skills/review/SKILL.md";
    const ask = async () => (await changes(`?file=${encodeURIComponent(address)}`)).files?.[address];
    const { revision } = (await (await fetch(fileUrl(address))).json()) as SkillFileResponse;
    expect(await ask()).toBe(revision);
    await place(".agents/skills/review/SKILL.md", "---\nname: review\ndescription: Changed outside.\n---\n");
    expect(await ask()).not.toBe(revision);
  });

  it("makes a skill, naming its SKILL.md as written, and refuses its name again", async () => {
    const post = (name: string, description: string) =>
      fetch(`${testServer.baseUrl}/api/space/skills`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, description }),
      });
    const made = await post("outline-story", "Outlines a story.");
    expect(made.status).toBe(200);
    expect(((await made.json()) as NewSkillResponse).address).toBe(".agents/skills/outline-story/SKILL.md");
    expect(readWrittenPaths(made.headers.get(WRITTEN_HEADER))).toEqual([".agents/skills/outline-story/SKILL.md"]);
    expect((await skills()).skills.map((skill) => skill.folder)).toContain("outline-story");

    const again = await post("outline-story", "Again.");
    expect(again.status).toBe(409);
    expect(await again.text()).toBe("A skill named “outline-story” is already here");
    expect((await post("Outline", "Outlines.")).status).toBe(400);
  });

  it("adds a skill's Markdown file, making the skill from its SKILL.md, and never over one there", async () => {
    const add = (address: string, content: unknown) =>
      fetch(fileUrl(address), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content }),
      });
    const head = "---\nname: critique\ndescription: Critiques a draft.\n---\nSteps.\n";

    // A new skill starts with a SKILL.md that names it.
    expect((await add(".agents/skills/critique/notes.md", "x")).status).toBe(404);
    const unnamed = await add(".agents/skills/critique/SKILL.md", "---\nname: crit\ndescription: Critiques.\n---\n");
    expect(unnamed.status).toBe(400);
    expect(await unnamed.text()).toBe("It's named “crit”, not after its folder");
    const made = await add(".agents/skills/critique/SKILL.md", head);
    expect(made.status).toBe(200);
    expect(await made.json()).toEqual({ path: ".agents/skills/critique/SKILL.md", type: "file" });
    expect(readWrittenPaths(made.headers.get(WRITTEN_HEADER))).toEqual([".agents/skills/critique/SKILL.md"]);
    expect((await skills()).skills.find((skill) => skill.folder === "critique")?.description).toBe(
      "Critiques a draft.",
    );

    // Then its other files, in a folder of their own too.
    expect((await add(".agents/skills/critique/refs/notes.md", "Pangolin.\n")).status).toBe(200);
    const notes = path.join(testServer.spaceRoot, ".agents/skills/critique/refs/notes.md");
    expect(await readFile(notes, "utf8")).toBe("Pangolin.\n");

    // Never over a file there, its name in any case.
    expect((await add(".agents/skills/critique/refs/NOTES.md", "again")).status).toBe(409);
    expect((await add(".agents/skills/critique/SKILL.md", head)).status).toBe(409);
    expect(await readFile(notes, "utf8")).toBe("Pangolin.\n");

    // Only Markdown, only the space's own, only text.
    expect((await add(".agents/skills/critique/run.py", "x")).status).toBe(400);
    expect((await add("user:.agents/skills/critique/x.md", "x")).status).toBe(403);
    expect((await add(".agents/skills/critique/y.md", 3)).status).toBe(400);
  });

  it("renames, deletes into the trash and restores a skill, naming each skill folder written", async () => {
    const post = (route: string, body: object) =>
      fetch(`${testServer.baseUrl}/api/space/skills/${route}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    await place(".agents/skills/draft-notes/SKILL.md", "---\nname: draft-notes\ndescription: Notes.\n---\n");

    const renamed = await post("rename", { from: "draft-notes", to: "story-notes" });
    expect(renamed.status).toBe(204);
    expect(readWrittenPaths(renamed.headers.get(WRITTEN_HEADER))).toEqual([
      ".agents/skills/draft-notes",
      ".agents/skills/story-notes",
    ]);
    const skillMd = path.join(testServer.spaceRoot, ".agents/skills/story-notes/SKILL.md");
    expect(await readFile(skillMd, "utf8")).toBe("---\nname: story-notes\ndescription: Notes.\n---\n");

    // A delete with no `trash` field still goes to the trash.
    const deleted = await post("delete", { folder: "story-notes" });
    expect(deleted.status).toBe(204);
    expect(readWrittenPaths(deleted.headers.get(WRITTEN_HEADER))).toEqual([".agents/skills/story-notes"]);
    const trash = (await (await fetch(`${testServer.baseUrl}/api/space/trash`)).json()) as TrashResponse;
    expect(trash.entries).toContainEqual({ name: "story-notes", type: "directory", skill: { name: "story-notes" } });

    const restored = await post("restore", { entry: "story-notes", name: "notes-again" });
    expect(restored.status).toBe(200);
    expect(((await restored.json()) as NewSkillResponse).address).toBe(".agents/skills/notes-again/SKILL.md");
    expect(readWrittenPaths(restored.headers.get(WRITTEN_HEADER))).toEqual([".agents/skills/notes-again"]);
    expect((await skills()).skills.map((skill) => skill.folder)).toContain("notes-again");

    expect((await post("rename", { from: "notes-again" })).status).toBe(400);
    expect((await post("rename", { from: "gone", to: "here" })).status).toBe(404);
    expect((await post("restore", { entry: "gone", name: "here" })).status).toBe(404);
    expect((await fetch(`${testServer.baseUrl}/api/space/skills/delete`)).status).toBe(405);
  });

  it("brings a folder in and moves a space folder in, naming what each wrote", async () => {
    const post = (route: string, body: object) =>
      fetch(`${testServer.baseUrl}/api/space/skills/${route}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const base64 = (text: string) => Buffer.from(text).toString("base64");

    const brought = await post("import", {
      name: "pacing",
      files: [
        { path: "SKILL.md", content: base64("---\nname: pacing\ndescription: Pacing.\n---\n") },
        { path: "references/beats.md", content: base64("Beats.\n") },
      ],
    });
    expect(brought.status).toBe(200);
    expect(((await brought.json()) as NewSkillResponse).address).toBe(".agents/skills/pacing/SKILL.md");
    expect(readWrittenPaths(brought.headers.get(WRITTEN_HEADER))).toEqual([".agents/skills/pacing"]);
    const beats = path.join(testServer.spaceRoot, ".agents/skills/pacing/references/beats.md");
    expect(await readFile(beats, "utf8")).toBe("Beats.\n");
    expect((await post("import", { name: "x", files: [{ path: "SKILL.md" }] })).status).toBe(400);

    await place("drafts/voice/SKILL.md", "---\nname: voice\ndescription: Voice.\n---\n");
    const moved = await post("adopt", { from: "drafts/voice", name: "voice" });
    expect(moved.status).toBe(200);
    expect(readWrittenPaths(moved.headers.get(WRITTEN_HEADER))).toEqual(["drafts/voice", ".agents/skills/voice"]);
    expect((await skills()).skills.map((skill) => skill.folder)).toEqual(expect.arrayContaining(["pacing", "voice"]));
    expect((await post("adopt", { from: "drafts/voice" })).status).toBe(400);
  });

  it("deletes a skill for good only when the request says so", async () => {
    await place(".agents/skills/scratch/SKILL.md", "---\nname: scratch\ndescription: Scratch.\n---\n");
    const deleted = await fetch(`${testServer.baseUrl}/api/space/skills/delete`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ folder: "scratch", trash: false }),
    });
    expect(deleted.status).toBe(204);
    const trash = (await (await fetch(`${testServer.baseUrl}/api/space/trash`)).json()) as TrashResponse;
    expect(trash.entries.map((entry) => entry.name)).not.toContain("scratch");
    expect((await skills()).skills.map((skill) => skill.folder)).not.toContain("scratch");
  });

  it("keeps a skill's tab with the layout, by its address", async () => {
    const groups = [{ tabs: [{ kind: "skill", path: ".agents/skills/review/SKILL.md" }], activeTabIndex: 0 }];
    const posted = await fetch(`${testServer.baseUrl}/api/space/layout`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ groups, focusedGroup: 0 }),
    });
    expect(posted.ok).toBe(true);
    const layout = (await (await fetch(`${testServer.baseUrl}/api/space/layout`)).json()) as LayoutResponse;
    expect(layout.groups?.[0]?.tabs).toEqual(groups[0].tabs);
  });

  // The user's own skills: a setting the host keeps, a folder only read.
  it("lists the user's own skills while the setting is on, reads their files and saves none", async () => {
    const root = tempDir("pragma-contract-user-skills-");
    const home = path.join(root, ".agents", "skills");
    installUserFolder(() => root);
    await mkdir(path.join(home, "outline"), { recursive: true });
    await writeFile(
      path.join(home, "outline", "SKILL.md"),
      "---\nname: outline\ndescription: Outlines.\n---\nSteps.\n",
    );
    const setting = async (body?: unknown) =>
      fetch(`${testServer.baseUrl}/api/skill-settings`, {
        method: body === undefined ? "GET" : "POST",
        headers: { "content-type": "application/json" },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
    expect(await (await setting()).json()).toEqual({ userSkills: false });
    expect((await skills()).user).toBeUndefined();
    const address = "user:.agents/skills/outline/SKILL.md";
    expect((await fetch(fileUrl(address))).status).toBe(404);

    expect((await setting({ userSkills: "yes" })).status).toBe(400);
    expect((await setting({ userSkills: true })).status).toBe(204);
    expect(await (await setting()).json()).toEqual({ userSkills: true });
    expect((await skills()).user?.map((skill) => skill.folder)).toEqual(["outline"]);
    const read = (await (await fetch(fileUrl(address))).json()) as SkillFileResponse;
    expect(read.content).toContain("Outlines.");
    expect((await save(address, "changed", read.revision)).status).toBe(403);
    expect(await readFile(path.join(home, "outline", "SKILL.md"), "utf8")).toContain("Outlines.");

    // An open tab on one empties once the setting is off.
    expect((await setting({ userSkills: false })).status).toBe(204);
    expect((await changes(`?file=${encodeURIComponent(address)}`)).files?.[address]).toBeNull();
  });
});
