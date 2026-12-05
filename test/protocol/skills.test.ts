import { describe, expect, it } from "vitest";
import { isReadableSkill, readSkillHead, skillNameProblem, skillsNamedIn } from "../../src/protocol/skills.ts";

const skill = (frontmatter: string, body = "Steps.\n") => `---\n${frontmatter}\n---\n\n${body}`;

describe("a skill's SKILL.md", () => {
  it("names the skill and says when to use it", () => {
    expect(readSkillHead("review", skill("name: review\ndescription: Reviews a draft for pacing."))).toEqual({
      name: "review",
      description: "Reviews a draft for pacing.",
      problems: [],
    });
  });

  it("says what its frontmatter lacks", () => {
    expect(readSkillHead("review", "Steps only.\n").problems).toEqual([
      "Its frontmatter has no name",
      "Its frontmatter has no description",
    ]);
    expect(readSkillHead("review", skill("name: '  '\ndescription: 3")).problems).toEqual([
      "Its frontmatter has no name",
      "Its frontmatter has no description",
    ]);
  });

  it("takes its name from its folder", () => {
    expect(readSkillHead("review", skill("name: proofread\ndescription: Proofreads.")).problems).toEqual([
      "It's named “proofread”, not after its folder",
    ]);
  });

  it("holds the name and description to the format's limits", () => {
    expect(readSkillHead("Review", skill("name: Review\ndescription: Reviews.")).problems).toEqual([
      "Its name takes only lowercase letters, digits and single hyphens",
    ]);
    const long = "d".repeat(1025);
    expect(readSkillHead("review", skill(`name: review\ndescription: ${long}`)).problems).toEqual([
      "Its description runs past 1,024 characters",
    ]);
  });

  it("says why a frontmatter block that doesn't read holds nothing", () => {
    const head = readSkillHead("review", skill("name: [review"));
    expect(head.name).toBeUndefined();
    expect(head.problems).toHaveLength(1);
    expect(head.problems[0]).toMatch(/^Its frontmatter doesn't read: line 2/);
  });
});

describe("a skill's name", () => {
  it("is lowercase letters and digits in runs joined by single hyphens", () => {
    for (const name of ["review", "pdf-2", "a", "été-notes"]) expect(skillNameProblem(name), name).toBeUndefined();
    for (const name of ["-review", "review-", "re--view", "re view", "Review", "re_view", ""]) {
      expect(skillNameProblem(name), name).toBe("Its name takes only lowercase letters, digits and single hyphens");
    }
    expect(skillNameProblem("a".repeat(65))).toBe("Its name runs past 64 characters");
  });
});

describe("the skills a chat message names", () => {
  const known = ["review", "review-draft", "outline"];

  it("are each /name starting a word, once each, in order", () => {
    expect(skillsNamedIn("/outline then /review, and /review-draft.", known)).toEqual([
      "outline",
      "review",
      "review-draft",
    ]);
    expect(skillsNamedIn("/review\n(/outline) /review", known)).toEqual(["review", "outline"]);
  });

  it("leave out a /word no skill has, a path, and a name run on into more", () => {
    expect(skillsNamedIn("/reviews notes/review /review_x /Review http://x/outline", known)).toEqual([]);
  });
});

describe("a readable skill", () => {
  it("has its SKILL.md, not private", () => {
    const skill = { folder: "review", problems: [], private: false, files: [{ path: "SKILL.md" }] };
    expect(isReadableSkill(skill)).toBe(true);
    expect(isReadableSkill({ ...skill, private: true })).toBe(false);
    expect(isReadableSkill({ ...skill, files: [{ path: "notes.md" }] })).toBe(false);
  });
});
