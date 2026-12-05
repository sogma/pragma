import { mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createSkill, listSkills, SkillRequestError, skillFilePath, skillsVersion } from "../../src/server/skills.ts";
import { createSpaceReader } from "../../src/server/spaceReader.ts";
import { tempDir } from "../support/isolation.ts";

let space: string;
let outside: string;

beforeEach(() => {
  space = tempDir("pragma-skills-");
  outside = tempDir("pragma-skills-outside-");
});

function put(relative: string, content: string): string {
  const absolute = path.join(space, relative);
  mkdirSync(path.dirname(absolute), { recursive: true });
  writeFileSync(absolute, content);
  return absolute;
}

const skillFile = (name: string, description: string, extra = "") =>
  `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\nSteps for ${name}.\n`;

describe("the space's skills", () => {
  it("are none in a space with no .agents/skills/", async () => {
    expect((await listSkills(space)).skills).toEqual([]);
    put(".agents/skills", "not a folder");
    expect((await listSkills(space)).skills).toEqual([]);
  });

  it("are the folders in .agents/skills/, each with its files, SKILL.md first", async () => {
    put(".agents/skills/review/SKILL.md", skillFile("review", "Reviews a draft."));
    put(".agents/skills/review/references/pacing.md", "Pacing notes.\n");
    put(".agents/skills/review/scripts/count.py", "print(1)\n");
    put(".agents/skills/review/.env", "SECRET=1\n");
    put(".agents/skills/outline/SKILL.md", skillFile("outline", "Outlines a story."));
    put(".agents/skills/.drafts/SKILL.md", skillFile("drafts", "Hidden."));
    put(".agents/rules/style.md", "Rules are not skills.\n");
    writeFileSync(path.join(outside, "secret.md"), "Outside.\n");
    symlinkSync(path.join(outside, "secret.md"), path.join(space, ".agents/skills/review/linked.md"));
    mkdirSync(path.join(outside, "elsewhere"));
    symlinkSync(path.join(outside, "elsewhere"), path.join(space, ".agents/skills/elsewhere"));

    const { skills, linked } = await listSkills(space);
    expect(linked).toBeUndefined();
    expect(skills.map((skill) => skill.folder)).toEqual(["outline", "review"]);
    expect(skills[1]).toEqual({
      folder: "review",
      name: "review",
      description: "Reviews a draft.",
      problems: [],
      private: false,
      files: [{ path: "SKILL.md" }, { path: "references/pacing.md" }, { path: "scripts/count.py" }],
    });
  });

  it("say what each breaks, and which are kept from models", async () => {
    put(".agents/skills/empty/notes.md", "No SKILL.md here.\n");
    put(".agents/skills/broken/SKILL.md", "---\nname: [broken\n---\n");
    put(".agents/skills/secret/SKILL.md", skillFile("secret", "Private steps.", "visibility: private\n"));
    put(".agents/skills/mixed/SKILL.md", skillFile("mixed", "Has a private reference."));
    put(".agents/skills/mixed/references/private.md", "---\nvisibility: private\n---\nKept.\n");
    put(".agents/skills/mixed/references/open.md", "Open.\n");

    const byFolder = Object.fromEntries((await listSkills(space)).skills.map((skill) => [skill.folder, skill]));
    expect(byFolder.empty).toMatchObject({ problems: ["It has no SKILL.md"], private: false });
    expect(byFolder.broken.private).toBe(true);
    expect(byFolder.broken.problems[0]).toMatch(/^Its frontmatter doesn't read/);
    expect(byFolder.secret).toMatchObject({ problems: [], private: true });
    expect(byFolder.mixed.private).toBe(false);
    expect(byFolder.mixed.files).toEqual([
      { path: "SKILL.md" },
      { path: "references/open.md" },
      { path: "references/private.md", private: true },
    ]);
  });

  // Checked from the space root, so the folders on the way are checked too.
  it("are none when .agents/skills/ or .agents/ is a link, which says so", async () => {
    mkdirSync(path.join(outside, "skills/review"), { recursive: true });
    writeFileSync(path.join(outside, "skills/review/SKILL.md"), skillFile("review", "Reviews."));
    mkdirSync(path.join(space, ".agents"));
    symlinkSync(path.join(outside, "skills"), path.join(space, ".agents/skills"));
    expect(await listSkills(space)).toMatchObject({ linked: ".agents/skills", skills: [] });

    rmSync(path.join(space, ".agents"), { recursive: true });
    symlinkSync(outside, path.join(space, ".agents"));
    expect(await listSkills(space)).toMatchObject({ linked: ".agents", skills: [] });
  });

  it("have a version that moves with any edit to their files, in place included", async () => {
    const file = put(".agents/skills/review/SKILL.md", skillFile("review", "Reviews a draft."));
    const first = await skillsVersion(space);
    expect(await skillsVersion(space)).toBe(first);
    expect((await listSkills(space)).version).toBe(first);

    // Same size, a later time: an edit that leaves the folder's time alone.
    writeFileSync(file, skillFile("review", "Reviews a story."));
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    const edited = await skillsVersion(space);
    expect(edited).not.toBe(first);

    put(".agents/skills/review/references/pacing.md", "Pacing.\n");
    expect(await skillsVersion(space)).not.toBe(edited);
  });
});

describe("a skill's file for a tab", () => {
  it("is a Markdown file in a skill, by its address", () => {
    const file = put(".agents/skills/review/references/voice.md", "Warm.\n");
    expect(skillFilePath(space, "agents:skills/review/references/voice.md")).toBe(file);
    // One not there yet still has its place, for a save to make it.
    expect(skillFilePath(space, "agents:skills/review/new.md")).toBe(path.join(space, ".agents/skills/review/new.md"));
  });

  it("is refused for another kind, a folder, a hidden entry, a link, or another address", () => {
    put(".agents/skills/review/run.py", "print(1)\n");
    writeFileSync(path.join(outside, "SKILL.md"), "");
    symlinkSync(outside, path.join(space, ".agents/skills/linked"));
    const refusal = (address: string) => {
      try {
        skillFilePath(space, address);
      } catch (error) {
        return error instanceof SkillRequestError ? error.message : "not a refusal";
      }
      return undefined;
    };
    expect(refusal("agents:skills/review/run.py")).toBe("Only a skill's Markdown files open in a tab");
    expect(refusal("agents:skills/review")).toBe("Only a skill's Markdown files open in a tab");
    expect(refusal("agents:skills/review/.notes.md")).toMatch(/can't be read/);
    expect(refusal("agents:skills/linked/SKILL.md")).toBe(
      ".agents/skills/linked is a link, which Pragma doesn't follow",
    );
    expect(refusal("agents:skills/review/../other/SKILL.md")).toMatch(/".." segment/);
    expect(refusal("notes/a.md")).toMatch(/is not an agents: address/);
  });
});

describe("making a skill", () => {
  it("writes its folder and a SKILL.md holding the format's two fields", async () => {
    const made = await createSkill(space, "review-draft", "  Reviews a draft: pacing, clarity.  ");
    expect(made.address).toBe("agents:skills/review-draft/SKILL.md");
    expect(readFileSync(made.filePath, "utf8")).toBe(
      '---\nname: review-draft\ndescription: "Reviews a draft: pacing, clarity."\n---\n\n',
    );
    const [listed] = (await listSkills(space)).skills;
    expect(listed).toMatchObject({
      folder: "review-draft",
      description: "Reviews a draft: pacing, clarity.",
      problems: [],
    });
  });

  it("refuses a name the format won't take, a missing or long description, and a name taken", async () => {
    put(".agents/skills/Outline/SKILL.md", "---\nname: Outline\n---\n");
    const refusal = (name: string, description: string) =>
      createSkill(space, name, description).then(
        () => undefined,
        (error: unknown) => (error instanceof SkillRequestError ? [error.status, error.message] : error),
      );
    expect(await refusal("Review", "Reviews.")).toEqual([
      400,
      "Its name takes only lowercase letters, digits and single hyphens",
    ]);
    expect(await refusal("review", " ")).toEqual([400, "A skill needs a description: what it does and when to use it"]);
    expect(await refusal("review", "x".repeat(1025))).toEqual([400, "A description runs to 1,024 characters at most"]);
    expect(await refusal("outline", "Outlines.")).toEqual([409, "A skill named “Outline” is already here"]);
  });

  it("refuses a linked .agents", async () => {
    symlinkSync(outside, path.join(space, ".agents"));
    await expect(createSkill(space, "review", "Reviews.")).rejects.toThrow(
      ".agents is a link, which Pragma doesn't follow",
    );
  });
});

describe("the reader every model surface shares", () => {
  it("reads no skill, by agents: address or by path", async () => {
    put(".agents/skills/review/SKILL.md", skillFile("review", "Quokka steps."));
    const reader = createSpaceReader({ spaceRoot: space, scope: "", where: "the space", limits: { matches: 50 } });
    const read = reader.tools.find((tool) => tool.name === "read_space_file");
    for (const written of ["agents:skills/review/SKILL.md", ".agents/skills/review/SKILL.md"]) {
      expect(await read?.run({ path: written }), written).not.toContain("Quokka");
    }
    expect(reader.tools.map((tool) => tool.name)).not.toContain("read_skill");
  });
});
