// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { agentModelRef } from "../../../src/protocol/agentSetup.ts";
import { createModelConsole, logRunUsage, type ModelConsole } from "../../../web/services/modelConsole.ts";

// jsdom doesn't implement scrollIntoView (used when writing a fresh console
// entry to keep it visible) — a real browser always has it, so this is a
// test environment gap, not app behavior to work around in the service
// itself.
Element.prototype.scrollIntoView ??= () => {};

function setup(): { modelConsole: ModelConsole; consoleEntries: HTMLElement } {
  const consoleEntries = document.createElement("div");
  return { modelConsole: createModelConsole({ consoleEntries }), consoleEntries };
}

describe("logLlmCall", () => {
  it("names a connected agent's model as its own list does, in the generation log and to a caller", () => {
    const { consoleEntries } = setup();
    const modelConsole = createModelConsole(
      { consoleEntries },
      {
        get: () => ({ "claude-subscription": { models: [{ id: "opus", name: "Opus 5.6" }] } }),
      },
    );
    expect(modelConsole.modelLabel(agentModelRef("claude-subscription", "opus"))).toBe("Claude Code · Opus 5.6");
    modelConsole.logLlmCall("Generate Text", {
      failed: false,
      model: agentModelRef("claude-subscription", "opus"),
      options: ["sample"],
    });
    expect(modelConsole.allText()).toContain("Claude Code · Opus 5.6");
    modelConsole.logLlmCall("Generate Text", {
      failed: false,
      model: agentModelRef("codex", "gpt"),
      options: ["sample"],
    });
    expect(modelConsole.allText()).toContain("Codex · gpt");
  });

  it("writes a complete entry tagged as an LLM call, level info, on success", () => {
    const { modelConsole, consoleEntries } = setup();
    modelConsole.logLlmCall("Generate Text", {
      failed: false,
      model: "anthropic/claude-sonnet-5",
      prompt: "the sent prompt",
      options: ["a", "b"],
    });
    const entry = consoleEntries.querySelector(".console-entry") as HTMLElement;
    expect(entry.classList.contains("console-entry-level-info")).toBe(true);
    expect(entry.querySelector(".console-entry-kind")?.textContent).toBe("LLM");
    expect(entry.querySelector(".console-entry-label-text")?.textContent).toBe(
      "Generate Text (anthropic/claude-sonnet-5)",
    );
    expect(entry.querySelector(".console-entry-content")?.textContent).toBe("the sent prompt\n\na\n---\nb");
  });

  it("writes what a generation sent as context ahead of its result, and no prompt", () => {
    const { modelConsole, consoleEntries } = setup();
    modelConsole.logLlmCall("Generate", {
      failed: false,
      model: "m",
      context: ["Sent as context:", "/AGENTS.md", 'Searched for "Lina".'],
      options: ["Shot 1"],
    });
    const entry = consoleEntries.querySelector(".console-entry") as HTMLElement;
    expect(entry.querySelector(".console-entry-content")?.textContent).toBe(
      'Sent as context:\n/AGENTS.md\nSearched for "Lina".\n\nShot 1',
    );
  });

  // A run whose model didn't get all it should have stands out from one that did.
  it("writes a warning entry when what went as context fell short", () => {
    const { modelConsole, consoleEntries } = setup();
    modelConsole.logLlmCall("Generate", {
      failed: false,
      model: "m",
      context: ["Sent as context:", "/AGENTS.md", "Left out /secret.md: it's private."],
      warn: true,
      options: ["ok"],
    });
    const entry = consoleEntries.querySelector(".console-entry") as HTMLElement;
    expect(entry.classList.contains("console-entry-level-warn")).toBe(true);
    expect(modelConsole.entryAt(entry)?.text.startsWith("[warn] LLM  Generate (m)")).toBe(true);
  });

  it("names the effort a model ran at beside it", () => {
    const { modelConsole, consoleEntries } = setup();
    modelConsole.logLlmCall("Generate", { failed: false, model: "m", effort: "xhigh", options: ["ok"] });
    const entry = consoleEntries.querySelector(".console-entry") as HTMLElement;
    expect(entry.querySelector(".console-entry-label-text")?.textContent).toBe("Generate (m · Extra high)");
  });

  it("shows the provider's counts above the result and keeps them when copied", () => {
    const { modelConsole, consoleEntries } = setup();
    modelConsole.logLlmCall("Generate", {
      failed: false,
      model: "m",
      options: ["ok"],
      usage: { input: 1240, cachedInput: 200, output: 34, reasoning: 12 },
      modelMs: 1851,
      inputEstimate: { instructions: 190, prompt: 40, context: 1010 },
    });
    const content =
      "1,240 tokens in (200 cached) · 34 out (12 reasoning) · 1.9 s\n" +
      "Estimated tokens in final request (by text length) · Instructions 190 · Prompt 40 · Context 1,010\n\nok";
    expect(consoleEntries.querySelector(".console-entry-content")?.textContent).toBe(content);
    expect(modelConsole.allText()).toContain(content);
  });

  it("keeps a failed call's reported usage", () => {
    const { modelConsole } = setup();
    modelConsole.logLlmCall("Generate", { failed: true, message: "bad JSON", usage: { input: 2, output: 0 } });
    expect(modelConsole.allText()).toContain("2 tokens in · 0 out\n\nbad JSON");
  });

  it("shows a placeholder instead of an empty result when there are no options", () => {
    const { modelConsole, consoleEntries } = setup();
    modelConsole.logLlmCall("Generate", { failed: false, model: "m", options: [] });
    const entry = consoleEntries.querySelector(".console-entry") as HTMLElement;
    expect(entry.querySelector(".console-entry-content")?.textContent).toBe("(no options returned)");
  });

  it("writes a level-error entry with why the call failed", () => {
    const { modelConsole, consoleEntries } = setup();
    modelConsole.logLlmCall("Generate", { failed: true, message: "bad path" });
    const entry = consoleEntries.querySelector(".console-entry") as HTMLElement;
    expect(entry.classList.contains("console-entry-level-error")).toBe(true);
    expect(entry.querySelector(".console-entry-content")?.textContent).toBe("bad path");
  });

  it("links a refused call's entry to the setting that fixes it, the link left out of its copied text", () => {
    const { modelConsole, consoleEntries } = setup();
    const need = { kind: "providerKey", provider: "anthropic" } as const;
    modelConsole.logLlmCall("Generate", { failed: true, message: "No API key", need });
    const entry = consoleEntries.querySelector(".console-entry") as HTMLElement;
    expect(entry.querySelector(".setting-link")?.textContent).toBe("Go to AI Models settings");
    expect(modelConsole.entryAt(entry)?.text).not.toContain("Go to");
  });
});

describe("logRunUsage", () => {
  it("avoids duplicating a lone call and distinguishes missing counts from zero", () => {
    const { modelConsole } = setup();
    logRunUsage(modelConsole, "Run 1", [{ input: 12, output: 5 }]);
    logRunUsage(modelConsole, "Run 2", [undefined, undefined]);
    expect(modelConsole.allText()).toBe("");
    logRunUsage(modelConsole, "Run 3", [undefined, { input: 4, output: 0 }]);
    expect(modelConsole.allText()).toBe("LLM  Run 3 total\n4 tokens in · 0 out · partial");
  });
});

describe("logEntry", () => {
  it("marks confirmations in the Console and in copied text", () => {
    const { modelConsole, consoleEntries } = setup();
    modelConsole.logEntry("success", "Notes", "Migrated 1 note", "a.md");
    const entry = consoleEntries.querySelector(".console-entry-level-success");
    expect(entry).not.toBeNull();
    expect(modelConsole.allText()).toBe("[success] Notes  Migrated 1 note\na.md");
  });

  it("writes an entry through with the given level/kind/label/content unchanged", () => {
    const { modelConsole, consoleEntries } = setup();
    modelConsole.logEntry("error", "GIT", "Sync Changes", "Sync failed.");
    const entry = consoleEntries.querySelector(".console-entry") as HTMLElement;
    expect(entry.classList.contains("console-entry-level-error")).toBe(true);
    expect(entry.querySelector(".console-entry-kind")?.textContent).toBe("GIT");
    expect(entry.querySelector(".console-entry-label-text")?.textContent).toBe("Sync Changes");
    expect(entry.querySelector(".console-entry-content")?.textContent).toBe("Sync failed.");
  });

  it("hands back the entry, to reveal until Clear removes it", () => {
    const { modelConsole, consoleEntries } = setup();
    document.body.append(consoleEntries);
    const logged = modelConsole.logEntry("warn", "Problems", "a.flow.html", "one");
    expect(logged.kept()).toBe(true);
    expect(logged.reveal()).toBe(true);
    expect(consoleEntries.querySelector(".console-entry")?.classList).toContain("flash");
    consoleEntries.replaceChildren();
    expect(logged.kept()).toBe(false);
    expect(logged.reveal()).toBe(false);
    consoleEntries.remove();
  });
});

describe("entry text for copying", () => {
  it("reads the entry under a node as a header line and its content, naming the level only when it isn't info", () => {
    const { modelConsole, consoleEntries } = setup();
    modelConsole.logEntry("info", "LLM", "Generate (m)", "the prompt\n\nthe reply");
    modelConsole.logEntry("error", "HTTP", "Fetch", "network down");
    const [info, error] = [...consoleEntries.querySelectorAll(".console-entry")];
    const content = info.querySelector(".console-entry-content")?.firstChild as Node;
    expect(modelConsole.entryAt(content)).toEqual({
      element: info,
      text: "LLM  Generate (m)\nthe prompt\n\nthe reply",
    });
    expect(modelConsole.entryAt(error)?.text).toBe("[error] HTTP  Fetch\nnetwork down");
  });

  it("finds no entry off one, such as on the welcome line", () => {
    const { modelConsole, consoleEntries } = setup();
    modelConsole.welcome("Welcome to Pragma");
    const welcome = consoleEntries.querySelector(".console-welcome") as HTMLElement;
    expect(welcome.textContent).toBe("Welcome to Pragma");
    expect(modelConsole.entryAt(welcome)).toBeUndefined();
    expect(modelConsole.entryAt(consoleEntries)).toBeUndefined();
  });

  it("joins every entry still shown, in order, skipping the welcome line and what Clear removed", () => {
    const { modelConsole, consoleEntries } = setup();
    modelConsole.logEntry("info", "GIT", "Pull", "ok");
    consoleEntries.replaceChildren();
    modelConsole.welcome("Welcome");
    expect(modelConsole.allText()).toBe("");
    modelConsole.logEntry("info", "GIT", "Push", "ok");
    modelConsole.logEntry("warn", "Problems", "a.md", "one\ntwo");
    expect(modelConsole.allText()).toBe("GIT  Push\nok\n\n[warn] Problems  a.md\none\ntwo");
  });
});
