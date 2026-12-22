import { beforeEach, describe, expect, it, vi } from "vitest";
import { Emitter } from "../../../web/lib/emitter.ts";
import { createScopeChatModels } from "../../../web/services/chatModels.ts";
import type { ContextChatModel } from "../../../web/services/contextPicks.ts";

// Each context's kept pick, as the shared context service holds it.
const kept = vi.hoisted(() => new Map<string, ContextChatModel>());
vi.mock("../../../web/services/contextPicks.ts", () => ({
  contextChatModel: (context: string) => kept.get(context) ?? held(context, "", ""),
}));

function held(context: string, model: string, effort: string): ContextChatModel {
  const pick = {
    model: new Emitter(model),
    effort: new Emitter(effort),
    state: new Emitter<"ready" | "loading" | "failed">("ready"),
  };
  kept.set(context, pick);
  return pick;
}

beforeEach(() => kept.clear());

describe("the thread's model", () => {
  it("names the showing scope's pick, and follows it as it arrives", () => {
    held("", "anthropic/claude-opus-5", "high");
    const film = held("film", "", "");
    const picks = createScopeChatModels();
    expect([picks.model.get(), picks.effort.get()]).toEqual(["anthropic/claude-opus-5", "high"]);

    picks.show("film");
    expect([picks.model.get(), picks.effort.get()]).toEqual(["", ""]);
    film.model.set("lmstudio/qwen/q");
    expect(picks.model.get()).toBe("lmstudio/qwen/q");
  });

  it("picks for the showing scope only, and stops following one it left", () => {
    const space = held("", "", "");
    const film = held("film", "", "");
    const picks = createScopeChatModels();
    picks.show("film");
    picks.model.set("lmstudio/qwen/q");
    picks.effort.set("low");
    expect([film.model.get(), film.effort.get(), space.model.get()]).toEqual(["lmstudio/qwen/q", "low", ""]);

    picks.show("");
    film.model.set("gemini/gemini-pro-latest");
    expect(picks.model.get()).toBe("");
  });

  it("tells its listeners only when what shows changes", () => {
    held("a", "x/y", "");
    held("b", "x/y", "");
    const picks = createScopeChatModels();
    const told = vi.fn();
    picks.model.subscribe(told);
    told.mockClear();
    picks.show("a");
    picks.show("b");
    picks.show("b");
    expect(told.mock.calls).toEqual([["x/y"]]);
  });
});
