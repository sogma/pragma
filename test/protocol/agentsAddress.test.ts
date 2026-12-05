import { describe, expect, it } from "vitest";
import { formatSkillAddress, isAgentsAddress, parseSkillAddress } from "../../src/protocol/agentsAddress.ts";
import { parseRootedPath } from "../../src/protocol/rootedPath.ts";

describe("agents: addresses", () => {
  it("reads a skill's folder, and a file in it from the folder", () => {
    expect(parseSkillAddress("agents:skills/review")).toEqual({ skill: "review", path: "" });
    expect(parseSkillAddress("agents:skills/review/")).toEqual({ skill: "review", path: "" });
    expect(parseSkillAddress("agents:skills/review/SKILL.md")).toEqual({ skill: "review", path: "SKILL.md" });
    expect(parseSkillAddress("agents:skills/review/references/style guide.md")).toEqual({
      skill: "review",
      path: "references/style guide.md",
    });
  });

  it("writes what it reads", () => {
    for (const address of ["agents:skills/review", "agents:skills/review/references/a.md"]) {
      const { skill, path } = parseSkillAddress(address);
      expect(formatSkillAddress(skill, path)).toBe(address);
    }
  });

  it("names nothing but a skill under agents:skills/", () => {
    for (const address of ["agents:", "agents:skills", "agents:skills/", "agents:rules/style.md", "agents:review"]) {
      expect(() => parseSkillAddress(address)).toThrow(/names no skill/);
    }
    expect(() => parseSkillAddress("space:notes.md")).toThrow(/not an agents: address/);
    expect(() => parseSkillAddress("Agents:skills/review")).toThrow(/not an agents: address/);
  });

  it("refuses a segment no path may hold", () => {
    for (const address of [
      "agents:skills/review//SKILL.md",
      "agents:skills/review/../other/SKILL.md",
      "agents:skills/./SKILL.md",
      "agents:skills/review/.env",
      "agents:skills/.hidden/SKILL.md",
      "agents:skills/review/a\\b.md",
      "agents:skills/review/what?.md",
    ]) {
      expect(() => parseSkillAddress(address), address).toThrow(/can't be read/);
    }
  });

  // The scheme has one parser: every operation reading paths through
  // rootedPath.ts refuses it by name.
  it("is refused by the parser every other operation uses", () => {
    expect(isAgentsAddress("agents:skills/review/SKILL.md")).toBe(true);
    expect(() => parseRootedPath("agents:skills/review/SKILL.md")).toThrow(/not a path scheme Pragma recognizes/);
  });
});
