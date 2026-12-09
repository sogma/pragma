import { describe, expect, it } from "vitest";
import type { TurnChange } from "../../src/protocol/api.ts";
import { isCopilotRulesFile, waitingChanges } from "../../src/protocol/copilotRules.ts";

describe("isCopilotRulesFile", () => {
  it("is any AGENTS.md, in any case, and no other filename", () => {
    expect(isCopilotRulesFile("AGENTS.md")).toBe(true);
    expect(isCopilotRulesFile("notes/deep/agents.md")).toBe(true);
    expect(isCopilotRulesFile("lib:refs/AGENTS.md")).toBe(true);
    expect(isCopilotRulesFile("CLAUDE.md")).toBe(false);
    expect(isCopilotRulesFile("notes/agents.md.bak")).toBe(false);
  });

  it("is anything of a skill's, by its address or its folder's path in any case", () => {
    expect(isCopilotRulesFile("space:.agents/skills/review/SKILL.md")).toBe(true);
    expect(isCopilotRulesFile(".agents/skills/review/SKILL.md")).toBe(true);
    expect(isCopilotRulesFile(".Agents/Skills/review/notes/tips.md")).toBe(true);
    expect(isCopilotRulesFile(".agents/skills")).toBe(true);
    expect(isCopilotRulesFile(".agents/other.md")).toBe(false);
    expect(isCopilotRulesFile("notes/.agents/skills/x.md")).toBe(false);
  });
});

describe("waitingChanges", () => {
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

  it("holds every change in Suggesting", () => {
    expect(waitingChanges([edit("a.md"), create("", "b.md")], "suggesting")).toEqual([true, true]);
  });

  it("holds a rules file in Editing, and what needs it, however far down", () => {
    const turn = [create("", "notes"), create("notes", "AGENTS.md", [0]), edit("a.md", [1]), edit("b.md", [2])];
    expect(waitingChanges(turn, "editing")).toEqual([false, true, true, true]);
  });

  it("holds a change outside the chat's folders in Editing, the space's own scope included, and what needs it", () => {
    const turn = [{ ...create("kai", "x.md"), outside: "kai" }, edit("a.md", [0]), { ...edit("b.md"), outside: "" }];
    expect(waitingChanges(turn, "editing")).toEqual([true, true, true]);
    expect(waitingChanges([edit("c.md")], "editing")).toEqual([false]);
  });
});
