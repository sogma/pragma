import { describe, expect, it } from "vitest";
import {
  formatSkillAddress,
  isSkillAddress,
  isSpaceSkillAddress,
  isUserSkillAddress,
  parseSkillAddress,
  skillFolderPath,
} from "../../src/protocol/agentsAddress.ts";
import { parseRootedPath } from "../../src/protocol/rootedPath.ts";

describe("a space skill's address", () => {
  it("is its path from the space root, with or without space:", () => {
    expect(parseSkillAddress(".agents/skills/review")).toEqual({ skill: "review", path: "", user: false });
    expect(parseSkillAddress(".agents/skills/review/")).toEqual({ skill: "review", path: "", user: false });
    expect(parseSkillAddress(".agents/skills/review/SKILL.md")).toEqual({
      skill: "review",
      path: "SKILL.md",
      user: false,
    });
    expect(parseSkillAddress("space:.agents/skills/review/references/style guide.md")).toEqual({
      skill: "review",
      path: "references/style guide.md",
      user: false,
    });
  });

  it("writes what it reads, bare for the space as every space path is stored", () => {
    for (const address of [
      ".agents/skills/review",
      ".agents/skills/review/references/a.md",
      "user:.agents/skills/review",
      "user:.agents/skills/review/references/a.md",
    ]) {
      const { skill, path, user } = parseSkillAddress(address);
      expect(formatSkillAddress(skill, path, user)).toBe(address);
    }
    const { skill, path, user } = parseSkillAddress("space:.agents/skills/review/SKILL.md");
    expect(formatSkillAddress(skill, path, user)).toBe(".agents/skills/review/SKILL.md");
  });

  it("names nothing but a skill under .agents/skills/", () => {
    for (const address of [
      ".agents",
      ".agents/skills",
      ".agents/skills/",
      ".agents/rules/style.md",
      "agents:skills/review",
      ".Agents/skills/review",
      "notes/.agents/skills/review",
      "user:skills/review",
      "user:notes.md",
      "lib:footage/.agents/skills/review",
    ]) {
      expect(() => parseSkillAddress(address), address).toThrow(/names no skill/);
    }
  });

  it("refuses a segment no path may hold", () => {
    for (const address of [
      ".agents/skills/review//SKILL.md",
      ".agents/skills/review/../other/SKILL.md",
      ".agents/skills/./SKILL.md",
      ".agents/skills/review/.env",
      ".agents/skills/.hidden/SKILL.md",
      ".agents/skills/review/a\\b.md",
      ".agents/skills/review/what?.md",
      "user:.agents/skills/review/../other/SKILL.md",
      "user:.agents/skills/.system/SKILL.md",
    ]) {
      expect(() => parseSkillAddress(address), address).toThrow(/can't be read/);
    }
  });

  // This parser is the only one taking them: the one every other operation
  // uses reads the space's as a hidden entry's path, which resolving refuses,
  // and refuses user: outright.
  it("is read by every other operation as a hidden entry's path, and user: is refused", () => {
    expect(parseRootedPath(".agents/skills/review/SKILL.md")).toEqual({
      root: "space",
      path: ".agents/skills/review/SKILL.md",
    });
    expect(() => parseRootedPath("user:.agents/skills/review/SKILL.md")).toThrow(/Only a skill's file takes/);
    expect(() => parseRootedPath("agents:skills/review/SKILL.md")).toThrow(/not a path scheme Pragma recognizes/);
  });
});

describe("a user skill's address", () => {
  it("names a skill in the user's own folder, apart from the space's", () => {
    expect(parseSkillAddress("user:.agents/skills/review/SKILL.md")).toEqual({
      skill: "review",
      path: "SKILL.md",
      user: true,
    });
    expect(isUserSkillAddress("user:.agents/skills/review")).toBe(true);
    expect(isSpaceSkillAddress("user:.agents/skills/review")).toBe(false);
    expect(isSpaceSkillAddress(".agents/skills/review")).toBe(true);
    expect(isSpaceSkillAddress("space:.agents/skills/review")).toBe(true);
    expect(isSkillAddress("user:.agents/skills/review")).toBe(true);
    expect(isSkillAddress(".agents/skills/review")).toBe(true);
    expect(isSkillAddress("review/SKILL.md")).toBe(false);
    expect(isSkillAddress("notes/.agents/skills/review")).toBe(false);
  });

  it("is copied as an agent names it, from the home folder", () => {
    expect(skillFolderPath(parseSkillAddress("user:.agents/skills/review/SKILL.md"))).toBe(
      "~/.agents/skills/review/SKILL.md",
    );
    expect(skillFolderPath(parseSkillAddress(".agents/skills/review/SKILL.md"))).toBe(".agents/skills/review/SKILL.md");
  });
});
