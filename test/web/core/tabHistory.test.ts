import { describe, expect, it } from "vitest";
import { type Place, type Tab, tabPath } from "../../../web/core/apiClient.ts";
import { historyAfter, pruned, samePlace, step } from "../../../web/core/tabHistory.ts";

const doc = (path: string): Place => ({ kind: "document", path, documentType: "note" });

describe("samePlace", () => {
  it("is one entry whatever view shows it, but never a Find Context answer and its folder", () => {
    expect(samePlace({ kind: "applet", path: "a.applet.html" }, { kind: "applet-source", path: "a.applet.html" })).toBe(
      true,
    );
    expect(samePlace({ kind: "gallery", path: "notes" }, { kind: "find-context", path: "notes" } as Place)).toBe(false);
  });

  it("is a skill's file by its address, and never a space file", () => {
    const skill = (address: string): Place => ({ kind: "skill", address });
    expect(samePlace(skill(".agents/skills/a/SKILL.md"), skill(".agents/skills/a/SKILL.md"))).toBe(true);
    expect(samePlace(skill(".agents/skills/a/SKILL.md"), skill(".agents/skills/b/SKILL.md"))).toBe(false);
    expect(samePlace(skill(".agents/skills/a/SKILL.md"), doc(".agents/skills/a/SKILL.md"))).toBe(false);
  });

  it("is a trashed file by its name there, and never the space file of that name", () => {
    const trashed = (name: string): Place => ({ kind: "trash", name });
    expect(samePlace(trashed("a.md"), trashed("a.md"))).toBe(true);
    expect(samePlace(trashed("a.md"), trashed("b.md"))).toBe(false);
    expect(samePlace(trashed("a.md"), doc("a.md"))).toBe(false);
    expect(samePlace(doc("a.md"), trashed("a.md"))).toBe(false);
  });
});

describe("historyAfter", () => {
  it("pushes the replaced tab itself, so a scroll written to it later is kept", () => {
    const a = doc("a.md");
    const history = historyAfter(a, doc("b.md"));
    expect(history?.back[0]).toBe(a);
    expect(history?.forward).toEqual([]);
  });

  it("hands a blank's history on without the place the blank's replacement now shows", () => {
    const blank: Tab = {
      kind: "empty",
      history: { back: [doc("a.md"), { kind: "gallery", path: "notes" }], forward: [] },
    };
    expect(historyAfter(blank, { kind: "gallery", path: "notes" })?.back).toEqual([doc("a.md")]);
    expect(historyAfter({ kind: "empty" }, doc("b.md"))).toBeUndefined();
  });
});

describe("step", () => {
  it("leaves a blank out of the history it steps away from", () => {
    const blank: Tab = { kind: "empty", history: { back: [doc("a.md")], forward: [] } };
    expect(step(blank, "back")).toEqual({ to: doc("a.md"), history: { back: [], forward: [] } });
    expect(step(blank, "forward")).toBeUndefined();
  });
});

describe("pruned", () => {
  it("folds a twin left beside its own, and a place next to where the tab already is", () => {
    const history = { back: [doc("a.md"), doc("gone.md"), doc("a.md"), doc("c.md")], forward: [doc("c.md")] };
    const kept = pruned(history, doc("c.md"), (place) => tabPath(place) !== "gone.md");
    expect(kept).toEqual({ back: [doc("a.md")], forward: [] });
  });
});
