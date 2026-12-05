import { describe, expect, it } from "vitest";
import type { TurnChange } from "../../src/protocol/api.ts";
import { isCopilotRulesFile, waitingChanges } from "../../src/protocol/copilotRules.ts";

describe("isCopilotRulesFile", () => {
  it("is any AGENTS.md, in any case, and a rules file at the space root only", () => {
    expect(isCopilotRulesFile("AGENTS.md")).toBe(true);
    expect(isCopilotRulesFile("notes/deep/agents.md")).toBe(true);
    expect(isCopilotRulesFile("lib:refs/AGENTS.md")).toBe(true);
    expect(isCopilotRulesFile("Claude.md")).toBe(true);
    expect(isCopilotRulesFile("notes/CLAUDE.md")).toBe(false);
    expect(isCopilotRulesFile("lib:refs/CLAUDE.md")).toBe(false);
    expect(isCopilotRulesFile("notes/agents.md.bak")).toBe(false);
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
    expect(waitingChanges([edit("a.md"), create("", "CLAUDE.md")], "editing")).toEqual([false, true]);
  });
});
