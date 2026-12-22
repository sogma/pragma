import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import {
  type AssistantSkill,
  assistantSkills,
  LISTED_DESCRIPTION_MAX,
  readSkillForAssistant,
  skillsSection,
} from "../../src/server/assistantSkills.ts";
import { revisionOf } from "../../src/server/spaceFiles.ts";
import { installUserFolder } from "../../src/server/userSkills.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";

let space: string;
let home: string;

// The config is the test's own, so the user skills setting is off unless a
// test turns it on, and the folder it reads is the test's.
beforeEach(() => {
  isolateConfig();
  space = tempDir("pragma-assistant-skills-");
  const root = tempDir("pragma-user-skills-");
  home = path.join(root, ".agents", "skills");
  mkdirSync(home, { recursive: true });
  installUserFolder(() => root);
});

function put(relative: string, content: string | Buffer, root = space): void {
  const absolute = path.join(root, relative);
  mkdirSync(path.dirname(absolute), { recursive: true });
  writeFileSync(absolute, content);
}

const turnOnUserSkills = () => saveGlobalConfig({ ...loadGlobalConfig(), userSkills: true });
const spaceSkill = (folder: string): AssistantSkill => ({ folder, user: false });

const skillFile = (name: string, description: string, extra = "") =>
  `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\nSteps for ${name}.\n`;

describe("the skills the assistant is told of", () => {
  beforeEach(() => {
    put(".agents/skills/review/SKILL.md", skillFile("review", "Reviews a draft."));
    put(".agents/skills/secret/SKILL.md", skillFile("secret", "Private steps.", "visibility: private\n"));
    put(".agents/skills/empty/notes.md", "No SKILL.md here.\n");
    put(".agents/skills/broken/SKILL.md", "---\nname: [broken\n---\n");
  });

  it("are none in a space nobody trusted", async () => {
    expect(await assistantSkills(space, false)).toEqual([]);
  });

  // A broken frontmatter reads as private, so it is left out with the rest.
  it("leave out a private skill and one with no SKILL.md", async () => {
    expect(await assistantSkills(space, true)).toEqual([
      { folder: "review", description: "Reviews a draft.", user: false },
    ]);
  });
});

describe("the user's own skills", () => {
  beforeEach(() => {
    put(".agents/skills/review/SKILL.md", skillFile("review", "The space's review."));
    put("review/SKILL.md", skillFile("review", "The user's review."), home);
    put("outline/SKILL.md", skillFile("outline", "Outlines a draft."), home);
    put("kept/SKILL.md", skillFile("kept", "Private.", "visibility: private\n"), home);
  });

  it("reach the assistant only while the setting is on", async () => {
    expect(await assistantSkills(space, true)).toEqual([
      { folder: "review", description: "The space's review.", user: false },
    ]);
    turnOnUserSkills();
    expect(await assistantSkills(space, true)).toEqual([
      { folder: "review", description: "The space's review.", user: false },
      { folder: "outline", description: "Outlines a draft.", user: true },
    ]);
  });

  // They are the user's, not the space's: trust is for what a space brings.
  it("reach it in a space nobody trusted, a name the space has still the space's", async () => {
    turnOnUserSkills();
    expect(await assistantSkills(space, false)).toEqual([
      { folder: "outline", description: "Outlines a draft.", user: true },
    ]);
  });

  it("are read from their own folder", async () => {
    turnOnUserSkills();
    const answer = await readSkillForAssistant(space, { folder: "outline", user: true }, undefined, 20_000);
    expect(answer).toMatchObject({ read: true });
    expect(answer.text).toContain("Steps for outline.");
  });

  // People link the folder, or each skill in it, to another tool's.
  it("follow a linked skill folder, though no link inside a skill", async () => {
    turnOnUserSkills();
    const elsewhere = tempDir("pragma-linked-skill-");
    put("SKILL.md", skillFile("linked", "Lives elsewhere."), elsewhere);
    put("secret.md", "Not the skill's.\n", elsewhere);
    symlinkSync(elsewhere, path.join(home, "linked"));
    symlinkSync(path.join(elsewhere, "secret.md"), path.join(elsewhere, "notes.md"));
    expect((await assistantSkills(space, false)).map((skill) => skill.folder)).toEqual(["outline", "linked"].sort());
    const answer = await readSkillForAssistant(space, { folder: "linked", user: true }, undefined, 20_000);
    expect(answer.text).toContain("Steps for linked.");
    expect(answer.text).toContain("- secret.md");
    expect(answer.text).not.toContain("notes.md");
  });
});

describe("the prompt's section on them", () => {
  it("names each with its description, cut short past the listed length", () => {
    const long = "x".repeat(LISTED_DESCRIPTION_MAX + 20);
    const section = skillsSection(
      [
        { folder: "review", description: "Reviews a draft.", user: false },
        { folder: "bare", user: false },
        { folder: "long", description: long, user: true },
      ],
      8000,
    );
    expect(section).toContain("read it with read_skill");
    expect(section).toContain("- `review`: Reviews a draft.");
    expect(section).toContain("- `bare`\n");
    expect(section).toContain(`- \`long\`: ${"x".repeat(LISTED_DESCRIPTION_MAX)}…`);
  });

  it("names them only once the descriptions would run past the limit", () => {
    const skills = Array.from({ length: 60 }, (_, index) => ({
      folder: `skill-${index}`,
      description: "y".repeat(LISTED_DESCRIPTION_MAX),
      user: false,
    }));
    const section = skillsSection(skills, 8000);
    expect(section).toContain("- `skill-59`");
    expect(section).not.toContain("yyyy");
  });
});

describe("read_skill's answer", () => {
  beforeEach(() => {
    put(".agents/skills/review/SKILL.md", skillFile("review", "Reviews a draft."));
    put(".agents/skills/review/references/pacing.md", "Pacing notes.\n");
    put(".agents/skills/review/references/kept.md", "---\nvisibility: private\n---\nKept notes.\n");
    put(".agents/skills/review/assets/frame.bin", Buffer.from([0x50, 0x00, 0x4e, 0x47]));
    put(".agents/skills/secret/SKILL.md", skillFile("secret", "Private steps.", "visibility: private\n"));
  });

  it("is SKILL.md, with every other file it may read", async () => {
    const answer = await readSkillForAssistant(space, spaceSkill("review"), undefined, 20_000);
    expect(answer.read).toBe(true);
    expect(answer.text).toContain("Steps for review.");
    expect(answer.text).toContain("- assets/frame.bin\n- references/pacing.md");
    expect(answer.text).not.toContain("kept.md");
  });

  // The whole file is what an edit to it is based on.
  it("is one of its files, by the path its list gives, with the whole of it as read", async () => {
    const answer = await readSkillForAssistant(space, spaceSkill("review"), "references/pacing.md", 20_000);
    expect(answer).toEqual({
      text: "`references/pacing.md` from the skill `review`:\n\nPacing notes.\n",
      read: true,
      whole: { content: "Pacing notes.\n", revision: revisionOf("Pacing notes.\n") },
    });
  });

  it("is cut short at the limit, and then no edit is based on it", async () => {
    put(".agents/skills/review/references/long.md", "z".repeat(500));
    const answer = await readSkillForAssistant(space, spaceSkill("review"), "references/long.md", 100);
    expect(answer.text).toContain(`${"z".repeat(100)}\n\n[Cut short at the assistant's size limit.]`);
    expect(answer.text).not.toContain("z".repeat(101));
    expect(answer.whole).toBeUndefined();
  });

  it.each([
    ["missing", undefined, 'There\'s no skill "missing".'],
    ["secret", undefined, 'The skill "secret" is private, so it can\'t be read here.'],
    [
      "review",
      "references/kept.md",
      '"references/kept.md" in the skill "review" is private, so it can\'t be read here.',
    ],
    ["review", "references/none.md", 'The skill "review" has no file "references/none.md".'],
    ["review", "../secret/SKILL.md", '"../secret/SKILL.md" isn\'t a path in the skill "review".'],
    ["review", "assets/frame.bin", '"assets/frame.bin" in the skill "review" isn\'t text.'],
  ])("refuses %s %s", async (skill, file, refusal) => {
    expect(await readSkillForAssistant(space, spaceSkill(skill), file, 20_000)).toEqual({ text: refusal, read: false });
  });
});
