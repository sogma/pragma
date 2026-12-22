import { describe, expect, it } from "vitest";
import type { TurnChange } from "../../src/protocol/api.ts";
import { isAssistantRulesFile, waitReasons } from "../../src/protocol/assistantRules.ts";

describe("isAssistantRulesFile", () => {
  it("is any AGENTS.md, in any case, and no other filename", () => {
    expect(isAssistantRulesFile("AGENTS.md")).toBe(true);
    expect(isAssistantRulesFile("notes/deep/agents.md")).toBe(true);
    expect(isAssistantRulesFile("lib:refs/AGENTS.md")).toBe(true);
    expect(isAssistantRulesFile("CLAUDE.md")).toBe(false);
    expect(isAssistantRulesFile("notes/agents.md.bak")).toBe(false);
  });

  it("is anything of a skill's, by its address or its folder's path in any case", () => {
    expect(isAssistantRulesFile("space:.agents/skills/review/SKILL.md")).toBe(true);
    expect(isAssistantRulesFile(".agents/skills/review/SKILL.md")).toBe(true);
    expect(isAssistantRulesFile(".Agents/Skills/review/notes/tips.md")).toBe(true);
    expect(isAssistantRulesFile(".agents/skills")).toBe(true);
    expect(isAssistantRulesFile(".agents/other.md")).toBe(false);
    expect(isAssistantRulesFile("notes/.agents/skills/x.md")).toBe(false);
  });
});

describe("waitReasons", () => {
  const edit = (path: string, needs?: number[]): TurnChange => ({
    kind: "edit",
    path,
    before: "",
    newContent: "x",
    revision: "r",
    ...(needs && { needs }),
  });
  const create = (parentPath: string, name: string, needs?: number[]): TurnChange => ({
    kind: "create",
    parentPath,
    name,
    type: "file",
    ...(needs && { needs }),
  });

  it("holds every change in Suggesting, each by its own reason where it has one", () => {
    const turn = [edit("a.md"), create("", "AGENTS.md"), edit(".agents/skills/x/SKILL.md"), edit("b.md", [1])];
    expect(waitReasons(turn, "suggesting")).toEqual(["suggesting", "instructions", "skill", "needs"]);
  });

  it("holds a rules file in Editing, and what needs it, however far down", () => {
    const turn = [create("", "notes"), create("notes", "AGENTS.md", [0]), edit("a.md", [1]), edit("b.md", [2])];
    expect(waitReasons(turn, "editing")).toEqual([undefined, "instructions", "needs", "needs"]);
  });

  it("holds a change outside the thread's folders in Editing, the space's own scope included, and what needs it", () => {
    const turn = [{ ...create("kai", "x.md"), outside: "kai" }, edit("a.md", [0]), { ...edit("b.md"), outside: "" }];
    expect(waitReasons(turn, "editing")).toEqual(["outside", "needs", "outside"]);
    expect(waitReasons([edit("c.md")], "editing")).toEqual([undefined]);
  });
});
