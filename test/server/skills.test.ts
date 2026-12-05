import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import {
  adoptSkill,
  createSkill,
  deleteSkill,
  importSkill,
  listSkills,
  renameSkill,
  restoreSkill,
  SkillRequestError,
  skillFilePath,
  skillsVersion,
  trashedSkill,
} from "../../src/server/skills.ts";
import { createSpaceReader } from "../../src/server/spaceReader.ts";
import { installUserFolder } from "../../src/server/userSkills.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";

let space: string;
let outside: string;
let home: string;

// The config is the test's own, so the user skills setting is off unless a
// test turns it on, and the folder it reads is the test's.
beforeEach(() => {
  isolateConfig();
  space = tempDir("pragma-skills-");
  outside = tempDir("pragma-skills-outside-");
  const root = tempDir("pragma-skills-home-");
  home = path.join(root, ".agents", "skills");
  mkdirSync(home, { recursive: true });
  installUserFolder(() => root);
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
    expect(skillFilePath(space, ".agents/skills/review/references/voice.md")).toBe(file);
    // One not there yet still has its place, for a save to make it.
    expect(skillFilePath(space, ".agents/skills/review/new.md")).toBe(path.join(space, ".agents/skills/review/new.md"));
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
    expect(refusal(".agents/skills/review/run.py")).toBe("Only a skill's Markdown files open in a tab");
    expect(refusal(".agents/skills/review")).toBe("Only a skill's Markdown files open in a tab");
    expect(refusal(".agents/skills/review/.notes.md")).toMatch(/can't be read/);
    expect(refusal(".agents/skills/linked/SKILL.md")).toBe(
      ".agents/skills/linked is a link, which Pragma doesn't follow",
    );
    expect(refusal(".agents/skills/review/../other/SKILL.md")).toMatch(/".." segment/);
    expect(refusal("notes/a.md")).toMatch(/names no skill/);
  });
});

describe("the user's own skills", () => {
  const putOwn = (relative: string, content: string) => {
    const absolute = path.join(home, relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);
    return absolute;
  };
  const turnOn = (on: boolean) => saveGlobalConfig({ ...loadGlobalConfig(), userSkills: on || undefined });

  it("are listed beside the space's only while the setting is on", async () => {
    putOwn("outline/SKILL.md", skillFile("outline", "Outlines a draft."));
    expect((await listSkills(space)).user).toBeUndefined();
    turnOn(true);
    expect((await listSkills(space)).user).toEqual([
      {
        folder: "outline",
        name: "outline",
        description: "Outlines a draft.",
        problems: [],
        private: false,
        files: [{ path: "SKILL.md" }],
      },
    ]);
  });

  // Turning it on with nothing in the folder still changes what the section
  // shows: an empty User group.
  it("move the version with the setting, and with their files", async () => {
    const off = await skillsVersion(space);
    turnOn(true);
    const empty = await skillsVersion(space);
    expect(empty).not.toBe(off);
    putOwn("outline/SKILL.md", skillFile("outline", "Outlines a draft."));
    expect(await skillsVersion(space)).not.toBe(empty);
    expect((await listSkills(space)).version).toBe(await skillsVersion(space));
  });

  it("open by their user: address, and are never saved", () => {
    const file = putOwn("outline/SKILL.md", skillFile("outline", "Outlines a draft."));
    const refusal = (access: "read" | "write") => {
      try {
        skillFilePath(space, "user:.agents/skills/outline/SKILL.md", access);
      } catch (error) {
        return error instanceof SkillRequestError ? `${error.status} ${error.message}` : "not a refusal";
      }
      return undefined;
    };
    expect(refusal("read")).toBe("404 User skills are off in Settings");
    turnOn(true);
    expect(skillFilePath(space, "user:.agents/skills/outline/SKILL.md")).toBe(file);
    expect(refusal("write")).toBe("403 A user skill is only read in Pragma");
  });
});

describe("making a skill", () => {
  it("writes its folder and a SKILL.md holding the format's two fields", async () => {
    const made = await createSkill(space, "review-draft", "  Reviews a draft: pacing, clarity.  ");
    expect(made.address).toBe(".agents/skills/review-draft/SKILL.md");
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

// A refusal as [status, message], so one line checks both.
const refusal = (attempt: Promise<unknown>) =>
  attempt.then(
    () => undefined,
    (error: unknown) => (error instanceof SkillRequestError ? [error.status, error.message] : error),
  );
const read = (relative: string) => readFileSync(path.join(space, relative), "utf8");

describe("renaming a skill", () => {
  it("moves its folder and sets its name, keeping the rest of SKILL.md as written", async () => {
    put(".agents/skills/review/SKILL.md", "---\n# kept\nname: review\ndescription: Reviews.\n---\n\nBody.\n");
    put(".agents/skills/review/references/pacing.md", "Pacing.\n");
    await renameSkill(space, "review", "critique");
    expect(existsSync(path.join(space, ".agents/skills/review"))).toBe(false);
    expect(read(".agents/skills/critique/SKILL.md")).toBe(
      "---\n# kept\nname: critique\ndescription: Reviews.\n---\n\nBody.\n",
    );
    expect(read(".agents/skills/critique/references/pacing.md")).toBe("Pacing.\n");
  });

  it("mends a folder the name rule refuses, and a name that disagrees with its folder", async () => {
    put(".agents/skills/Bad Name/SKILL.md", "---\nname: bad\ndescription: Bad.\n---\n");
    await renameSkill(space, "Bad Name", "bad-name");
    expect(read(".agents/skills/bad-name/SKILL.md")).toBe("---\nname: bad-name\ndescription: Bad.\n---\n");
    put(".agents/skills/outline/SKILL.md", "---\nname: other\ndescription: Outlines.\n---\n");
    await renameSkill(space, "outline", "outline");
    expect(read(".agents/skills/outline/SKILL.md")).toBe("---\nname: outline\ndescription: Outlines.\n---\n");
    expect((await listSkills(space)).skills.map((skill) => skill.problems)).toEqual([[], []]);
  });

  it("takes its own name in another case, and a skill with no SKILL.md moves alone", async () => {
    put(".agents/skills/Review/SKILL.md", "---\nname: Review\ndescription: Reviews.\n---\n");
    await renameSkill(space, "Review", "review");
    expect(readdirSync(path.join(space, ".agents/skills"))).toEqual(["review"]);
    put(".agents/skills/empty/notes.md", "Notes.\n");
    await renameSkill(space, "empty", "filled");
    expect(read(".agents/skills/filled/notes.md")).toBe("Notes.\n");
  });

  it("refuses a name the format won't take or a skill has, a missing skill, and a frontmatter that doesn't read", async () => {
    put(".agents/skills/review/SKILL.md", skillFile("review", "Reviews."));
    put(".agents/skills/Outline/SKILL.md", skillFile("Outline", "Outlines."));
    put(".agents/skills/broken/SKILL.md", "---\nname: [\n---\n");
    expect(await refusal(renameSkill(space, "review", "Critique"))).toEqual([
      400,
      "Its name takes only lowercase letters, digits and single hyphens",
    ]);
    expect(await refusal(renameSkill(space, "review", "outline"))).toEqual([
      409,
      "A skill named “Outline” is already here",
    ]);
    expect(await refusal(renameSkill(space, "gone", "here"))).toEqual([404, "No skill “gone” is here"]);
    expect(await refusal(renameSkill(space, "../review", "here"))).toEqual([400, "A skill is named by its folder"]);
    const [status, message] = (await refusal(renameSkill(space, "broken", "mended"))) as [number, string];
    expect([status, message.startsWith("Its SKILL.md's frontmatter doesn't read")]).toEqual([400, true]);
    expect(existsSync(path.join(space, ".agents/skills/broken"))).toBe(true);
  });
});

describe("deleting and restoring a skill", () => {
  it("moves it into the space's .trash/, where it reads as a skill by its frontmatter's name", async () => {
    put(".agents/skills/review/SKILL.md", skillFile("review", "Reviews."));
    put(".trash/review/notes.md", "A folder already trashed under the name.\n");
    await deleteSkill(space, "review", true);
    expect(existsSync(path.join(space, ".agents/skills/review"))).toBe(false);
    expect(readdirSync(path.join(space, ".trash")).sort()).toEqual(["review", "review 2"]);
    expect(await trashedSkill(space, { name: "review 2", type: "directory" })).toEqual({ name: "review" });
    expect(await trashedSkill(space, { name: "review", type: "directory" })).toBeUndefined();
  });

  it("removes it for good only when asked", async () => {
    put(".agents/skills/review/SKILL.md", skillFile("review", "Reviews."));
    await deleteSkill(space, "review", false);
    expect(existsSync(path.join(space, ".agents/skills/review"))).toBe(false);
    expect(existsSync(path.join(space, ".trash"))).toBe(false);
  });

  it("restores it under the name asked, setting SKILL.md's name to match", async () => {
    put(".trash/review 2/SKILL.md", skillFile("review", "Reviews."));
    expect(await restoreSkill(space, "review 2", "critique")).toEqual({ address: ".agents/skills/critique/SKILL.md" });
    expect(read(".agents/skills/critique/SKILL.md")).toBe(
      "---\nname: critique\ndescription: Reviews.\n---\n\nSteps for review.\n",
    );
    expect(existsSync(path.join(space, ".trash/review 2"))).toBe(false);
  });

  it("restores one whose frontmatter doesn't read as written, for the section to mark", async () => {
    put(".trash/broken/SKILL.md", "---\nname: [\n---\n");
    expect(await trashedSkill(space, { name: "broken", type: "directory" })).toEqual({});
    await restoreSkill(space, "broken", "broken");
    expect(read(".agents/skills/broken/SKILL.md")).toBe("---\nname: [\n---\n");
  });

  it("refuses a name taken or refused, and an entry that is no skill", async () => {
    put(".agents/skills/review/SKILL.md", skillFile("review", "Reviews."));
    put(".trash/review/SKILL.md", skillFile("review", "Reviews."));
    put(".trash/notes/notes.md", "Notes.\n");
    expect(await refusal(restoreSkill(space, "review", "review"))).toEqual([
      409,
      "A skill named “review” is already here",
    ]);
    expect(await refusal(restoreSkill(space, "review", "Review 2"))).toEqual([
      400,
      "Its name takes only lowercase letters, digits and single hyphens",
    ]);
    expect(await refusal(restoreSkill(space, "notes", "notes"))).toEqual([
      400,
      "“notes” in the trash is no skill: it holds no SKILL.md",
    ]);
    await expect(restoreSkill(space, "gone", "gone")).rejects.toThrow('"gone" is not in the trash');
  });
});

describe("bringing a folder in from outside the space", () => {
  const text = (content: string) => Buffer.from(content);
  const head = { path: "SKILL.md", content: text(skillFile("review", "Reviews.")) };

  it("writes each file by its path, SKILL.md named as asked", async () => {
    const made = await importSkill(space, "critique", [
      head,
      { path: "references/pacing.md", content: text("Pacing.\n") },
      { path: "assets/mark.bin", content: Buffer.from([0, 255, 7]) },
    ]);
    expect(made).toEqual({ address: ".agents/skills/critique/SKILL.md" });
    expect(read(".agents/skills/critique/SKILL.md")).toBe(
      "---\nname: critique\ndescription: Reviews.\n---\n\nSteps for review.\n",
    );
    expect(read(".agents/skills/critique/references/pacing.md")).toBe("Pacing.\n");
    expect([...readFileSync(path.join(space, ".agents/skills/critique/assets/mark.bin"))]).toEqual([0, 255, 7]);
  });

  it("takes a SKILL.md whose frontmatter doesn't read as written", async () => {
    await importSkill(space, "broken", [{ path: "SKILL.md", content: text("---\nname: [\n---\n") }]);
    expect(read(".agents/skills/broken/SKILL.md")).toBe("---\nname: [\n---\n");
  });

  it("refuses a folder with no SKILL.md, a path it can't write, one twice, a name taken, too many files", async () => {
    put(".agents/skills/review/SKILL.md", skillFile("review", "Reviews."));
    expect(await refusal(importSkill(space, "notes", [{ path: "notes.md", content: text("") }]))).toEqual([
      400,
      "The folder holds no SKILL.md, so it can't be a skill",
    ]);
    for (const bad of ["../escape.md", ".env", "notes/.hidden/a.md", "a\\b.md", ""]) {
      expect(await refusal(importSkill(space, "notes", [head, { path: bad, content: text("") }]))).toEqual([
        400,
        `“${bad}” can't name a file in a skill`,
      ]);
    }
    const twice = [head, { path: "Notes.md", content: text("") }, { path: "notes.md", content: text("") }];
    expect(await refusal(importSkill(space, "notes", twice))).toEqual([400, "“notes.md” comes twice"]);
    expect(await refusal(importSkill(space, "review", [head]))).toEqual([
      409,
      "A skill named “review” is already here",
    ]);
    const many = Array.from({ length: 512 }, (_, at) => ({ path: `f${at}.md`, content: text("") }));
    expect(await refusal(importSkill(space, "notes", [head, ...many]))).toEqual([
      400,
      "A skill holds 512 files at most",
    ]);
    expect(existsSync(path.join(space, ".agents/skills/notes"))).toBe(false);
  });

  it("takes the whole folder back out when a write fails", async () => {
    const clash = [head, { path: "a", content: text("") }, { path: "a/b.md", content: text("") }];
    await expect(importSkill(space, "notes", clash)).rejects.toThrow();
    expect(existsSync(path.join(space, ".agents/skills/notes"))).toBe(false);
  });
});

describe("moving a space folder in as a skill", () => {
  beforeEach(() => {
    isolateConfig();
  });

  it("moves it whole, SKILL.md named as asked, the space's order forgetting it", async () => {
    put("drafts/review/SKILL.md", skillFile("old", "Reviews."));
    put("drafts/review/references/pacing.md", "Pacing.\n");
    put("drafts/other.md", "Other.\n");
    put("drafts/_structure.json", JSON.stringify({ order: [{ name: "review" }, { name: "other.md" }] }));
    expect(await adoptSkill(space, "drafts/review", "review")).toEqual({ address: ".agents/skills/review/SKILL.md" });
    expect(existsSync(path.join(space, "drafts/review"))).toBe(false);
    expect(read(".agents/skills/review/SKILL.md")).toBe(
      "---\nname: review\ndescription: Reviews.\n---\n\nSteps for old.\n",
    );
    expect(read(".agents/skills/review/references/pacing.md")).toBe("Pacing.\n");
    expect(JSON.parse(read("drafts/_structure.json")).order).toEqual([{ name: "other.md" }]);
  });

  it("refuses a file, a folder with no SKILL.md, the space itself, a hidden folder, a site's folder, a name taken", async () => {
    put("note.md", "A note.\n");
    put("notes/a.md", "A.\n");
    put("site/review/SKILL.md", skillFile("review", "Reviews."));
    put("site/_site.json", JSON.stringify({ id: "s1", slug: "site", name: "Site" }));
    put("drafts/review/SKILL.md", skillFile("review", "Reviews."));
    put(".agents/skills/review/SKILL.md", skillFile("review", "Reviews."));
    expect(await refusal(adoptSkill(space, "note.md", "note"))).toEqual([404, "“note.md” is no folder in the space"]);
    expect(await refusal(adoptSkill(space, "notes", "notes"))).toEqual([
      400,
      "“notes” holds no SKILL.md, so it can't be a skill",
    ]);
    expect(await refusal(adoptSkill(space, "", "space"))).toEqual([
      400,
      "Only a folder in the space can become a skill",
    ]);
    await expect(adoptSkill(space, ".agents/skills/review", "copy")).rejects.toThrow();
    expect(await refusal(adoptSkill(space, "site/review", "critique"))).toEqual([
      400,
      "“review” is in a site, so its pages can't leave the space",
    ]);
    expect(await refusal(adoptSkill(space, "drafts/review", "review"))).toEqual([
      409,
      "A skill named “review” is already here",
    ]);
    expect(existsSync(path.join(space, "drafts/review/SKILL.md"))).toBe(true);
  });
});

describe("the reader every model surface shares", () => {
  it("reads no skill, by any spelling of its address", async () => {
    put(".agents/skills/review/SKILL.md", skillFile("review", "Quokka steps."));
    const reader = createSpaceReader({ spaceRoot: space, scope: "", where: "the space", limits: { matches: 50 } });
    const read = reader.tools.find((tool) => tool.name === "read_space_file");
    for (const written of [
      ".agents/skills/review/SKILL.md",
      "space:.agents/skills/review/SKILL.md",
      "user:.agents/skills/review/SKILL.md",
    ]) {
      expect(await read?.run({ path: written }), written).not.toContain("Quokka");
    }
    expect(reader.tools.map((tool) => tool.name)).not.toContain("read_skill");
  });
});
