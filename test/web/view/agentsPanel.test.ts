// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSettings, AgentSetupResult, SetupAgent } from "../../../src/protocol/agentSetup.ts";
import { ApiError, fetchAgentSettings, postAgentSetup } from "../../../web/core/apiClient.ts";
import { must } from "../../../web/lib/dom.ts";
import { createDialogService } from "../../../web/services/dialog.ts";
import { connectAgent, wireAgentsPanel } from "../../../web/view/agentsPanel.ts";
import { fakeContextMenu } from "../support/fakeContextMenu.ts";
import { settingsMarkup } from "../support/settingsMarkup.ts";

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchAgentSettings: vi.fn(),
  postAgentSetup: vi.fn(),
}));

const available: AgentSettings = {
  space: "space",
  sandbox: false,
  agents: {
    claude: { state: "available", executable: "/Users/test/.local/bin/claude", approval: "claude-launch" },
    codex: { state: "available", executable: "C:\\Tools\\codex.exe", approval: "codex-launch" },
    antigravity: { state: "available", executable: "/Users/test/.local/bin/agy", approval: "agy-launch" },
  },
};
const provider = "456ce32f-4e17-4e5e-b0ad-8c777d6a34d4";
const connectedApp = { state: "connected", configured: provider } as const;
const modelList = {
  models: [
    { id: "model-1", name: "Fast" },
    { id: "model-2", name: "Balanced" },
  ],
};
const sharedCodex = { ...available.agents.codex, configured: provider, modelList } as const;
const settings = vi.mocked(fetchAgentSettings);
const setup = vi.mocked(postAgentSetup);
const open = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("open", open.mockReset());
  settings.mockReset().mockResolvedValue(available);
  setup.mockReset().mockResolvedValue({ phase: "done" });
  const { panel } = settingsMarkup();
  const models = must<HTMLElement>('.settings-category[data-settings-category="models"]', panel);
  models.hidden = false;
  document.body.replaceChildren(models, must('[data-settings-subpage="agent"]', panel));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const find = (selector: string) => document.querySelector(selector) as HTMLButtonElement;
const row = (name: SetupAgent) => find(`#agents-list [data-agent="${name}"]`);
const start = () => find("#agents-connect");
const revoke = () => find("#agents-disconnect");
const remove = () => find("#agents-remove");
const proceed = () => find(".dialog-primary");
const back = () => find('[data-settings-subpage="agent"] .settings-subpage-back');
const check = () => find("#agents-refresh");
const installationRow = () => find("#agent-installation-row");
const details = () => find("#agent-details");
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const modelPills = () => [...document.querySelectorAll<HTMLButtonElement>("#agent-models-list button")];
const search = () => must<HTMLInputElement>("#agent-model-search");
function filter(text: string) {
  search().value = text;
  search().dispatchEvent(new Event("input"));
}

async function panel(initial?: SetupAgent) {
  const dialog = createDialogService();
  const deps = {
    openSettingsSubpage: vi.fn((id: string) => {
      find(".settings-category").hidden = true;
      find(`[data-settings-subpage="${id}"]`).hidden = false;
    }),
    dialog: () => dialog,
    refreshAgents: vi.fn(),
    flushPendingSave: vi.fn().mockResolvedValue(undefined),
  };
  const { load, addChoices } = wireAgentsPanel(document.body, deps);
  async function add(name: string) {
    const menu = fakeContextMenu();
    menu.open({ items: await addChoices(), anchor: find("#providers-add") });
    menu.pick(name);
  }
  await load();
  if (initial) {
    if (row(initial)) row(initial).click();
    else await add({ claude: "Claude Code", codex: "Codex", antigravity: "Antigravity" }[initial]);
  }
  return { dialog, deps, load, add, addChoices };
}

describe("Settings → AI Models, local apps", () => {
  it("lists configured providers and offers the other installed apps in Add provider", async () => {
    settings.mockResolvedValueOnce({
      ...available,
      sandbox: true,
      agents: { ...available.agents, claude: connectedApp },
    });
    const { add, addChoices } = await panel();
    expect(row("claude").textContent).toContain("Connected in this space · Claude account");
    expect(find('[data-agent="claude"] .pill').textContent).toBe("ACP");
    expect(row("claude").matches("button.settings-open-row")).toBe(true);
    expect(row("claude").querySelector(".settings-open-row-chevron")).not.toBeNull();
    expect(row("claude").querySelector("button, a")).toBeNull();
    expect(row("codex")).toBeNull();
    expect(addChoices()).toMatchObject([
      { label: "Codex", pill: "ACP" },
      { label: "Antigravity", pill: "ACP" },
    ]);
    await add("Codex");
    expect(find("#agent-title").textContent).toBe("Codex");
    expect(start().ariaLabel).toBe("Connect Codex");
    expect(remove().hidden).toBe(true);
    expect(find("#agent-models").hidden).toBe(true);
    expect(setup).not.toHaveBeenCalled();
  });

  it("shares the saved model choices without launching the app in an unapproved space", async () => {
    settings.mockResolvedValue({
      ...available,
      agents: { ...available.agents, codex: sharedCodex, claude: { state: "missing", configured: provider } },
    });
    const { addChoices, dialog } = await panel("codex");
    expect(row("codex").textContent).toContain("Needs permission in this space");
    expect(row("claude").textContent).toContain("Installation required");
    expect(addChoices()).toMatchObject([{ label: "Antigravity" }]);
    expect(find("#agent-models").hidden).toBe(false);
    expect(find("#agent-models-refresh").hidden).toBe(true);
    expect(start().hidden).toBe(false);
    expect(revoke().hidden).toBe(true);
    expect(remove().hidden).toBe(false);
    find("#agent-models-refresh").click();
    start().click();
    expect(find('[role="dialog"]').textContent).toContain("Connect Codex in this space?");
    expect(find('[role="dialog"]').textContent).toContain("Your model choices apply to all spaces");
    expect(find('[role="dialog"]').textContent).toContain("Switching accounts resets your model choices for Codex");
    expect(find('[role="dialog"]').textContent).toContain("Other spaces will need your permission again");
    dialog.escape();
    await tick();
    expect(setup).not.toHaveBeenCalled();
    setup.mockResolvedValueOnce({ phase: "done", modelList: { ...modelList, enabled: ["model-2"] } });
    modelPills()[0].click();
    await tick();
    expect(setup).toHaveBeenCalledExactlyOnceWith({
      action: "select-models",
      provider,
      agent: "codex",
      space: "space",
      enabled: ["model-2"],
    });
    expect(modelPills()[0].ariaPressed).toBe("false");
    expect(find("#agent-models-refresh").hidden).toBe(true);
    row("claude").click();
    expect(remove().hidden).toBe(false);
    expect(start().hidden).toBe(true);
    expect(revoke().hidden).toBe(true);
    expect(find("#agent-models").hidden).toBe(true);
  });

  it("marks a first-use approval so a changed account cannot silently replace the configured provider", async () => {
    const { deps } = await panel();
    const current = { ...available, agents: { ...available.agents, codex: sharedCodex } };
    setup.mockResolvedValueOnce({ phase: "failed", message: "Account changed. Reconnect in AI Models." });
    const approval = connectAgent(deps, current, "codex", "codex-launch", true);
    expect(find('[role="dialog"]').textContent).not.toContain("Switching accounts");
    expect(setup).not.toHaveBeenCalled();
    proceed().click();
    await expect(approval).rejects.toThrow("Account changed. Reconnect in AI Models.");
    expect(setup).toHaveBeenCalledExactlyOnceWith({
      action: "connect",
      agent: "codex",
      space: "space",
      approval: "codex-launch",
      firstUse: true,
    });
  });

  it("starts with every offered model selected and saves model IDs for chat", async () => {
    settings.mockResolvedValue({
      ...available,
      agents: { ...available.agents, claude: { ...connectedApp, modelList } },
    });
    const { deps } = await panel("claude");
    expect(find("#agent-models").hidden).toBe(false);
    expect(find("#agent-models-refresh").hidden).toBe(false);
    expect(modelPills().map((pill) => pill.textContent)).toEqual(["Fast", "Balanced"]);
    expect(modelPills().every((pill) => pill.getAttribute("aria-pressed") === "true")).toBe(true);
    setup.mockResolvedValueOnce({ phase: "done", modelList: { ...modelList, enabled: ["model-2"] } });
    modelPills()[0].focus();
    modelPills()[0].click();
    await tick();
    expect(setup).toHaveBeenCalledWith({
      action: "select-models",
      provider,
      agent: "claude",
      space: "space",
      enabled: ["model-2"],
    });
    expect(document.activeElement).toBe(modelPills()[0]);
    expect(modelPills()[0].getAttribute("aria-pressed")).toBe("false");
    setup.mockResolvedValueOnce({ phase: "done", modelList: { ...modelList, enabled: [] } });
    modelPills()[1].click();
    await tick();
    expect(setup).toHaveBeenLastCalledWith({
      action: "select-models",
      provider,
      agent: "claude",
      space: "space",
      enabled: [],
    });
    expect(modelPills().map((pill) => pill.getAttribute("aria-pressed"))).toEqual(["false", "false"]);
    expect(deps.refreshAgents).toHaveBeenCalledTimes(2);
  });

  it("discovers missing models once on open and refreshes without dropping the saved selection on error", async () => {
    settings.mockResolvedValue({
      ...available,
      agents: { ...available.agents, codex: connectedApp },
    });
    const pending = Promise.withResolvers<AgentSetupResult>();
    setup.mockReturnValueOnce(pending.promise);
    const { deps } = await panel("codex");
    const refresh = find("#agent-models-refresh");
    expect(setup).toHaveBeenCalledWith({ action: "discover-models", agent: "codex", space: "space" });
    expect(modelPills()).toEqual([]);
    expect(refresh.getAttribute("aria-disabled")).toBe("true");
    refresh.click();
    expect(setup).toHaveBeenCalledOnce();
    pending.resolve({ phase: "done", modelList: { ...modelList, enabled: ["model-1"] } });
    await tick();
    expect(refresh.hasAttribute("aria-disabled")).toBe(false);
    setup.mockResolvedValueOnce({ phase: "failed", message: "Check your account." });
    refresh.focus();
    refresh.click();
    await tick();
    expect(document.activeElement).toBe(refresh);
    expect(find("#agents-status").textContent).toBe("Check your account.");
    expect(modelPills().map((pill) => pill.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    setup.mockResolvedValueOnce({ phase: "done", modelList: { models: [] } });
    refresh.click();
    await tick();
    expect(setup).toHaveBeenLastCalledWith({ action: "discover-models", agent: "codex", space: "space" });
    expect(find("#agents-status").hidden).toBe(true);
    expect(modelPills()).toEqual([]);
    expect(deps.refreshAgents).toHaveBeenCalledTimes(2);
  });

  it("searches offered names and IDs, never adds arbitrary ones and restores a failed choice", async () => {
    const offered = { ...modelList, enabled: ["model-2"] };
    settings.mockResolvedValue({
      ...available,
      agents: { ...available.agents, codex: { ...connectedApp, modelList: offered } },
    });
    const { deps } = await panel("codex");
    const enter = () => search().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
    search().focus();
    filter("unknown");
    expect(enter()).toBe(false);
    expect(find("#agent-models-list").nextElementSibling?.textContent).toBe("No models match “unknown”.");
    expect(setup).not.toHaveBeenCalled();
    filter("FAST");
    expect(
      modelPills()
        .filter((pill) => !pill.hidden)
        .map((pill) => pill.textContent),
    ).toEqual(["Fast"]);
    setup.mockRejectedValueOnce(new Error("Save failed."));
    enter();
    await tick();
    expect(find("#agents-status").textContent).toBe("Save failed.");
    expect(modelPills()[0].getAttribute("aria-pressed")).toBe("false");
    expect(search().value).toBe("FAST");
    expect(deps.refreshAgents).not.toHaveBeenCalled();
    setup.mockResolvedValueOnce({ phase: "done", modelList });
    filter("model-1");
    enter();
    await tick();
    expect(setup).toHaveBeenLastCalledWith({
      action: "select-models",
      provider,
      agent: "codex",
      space: "space",
      enabled: ["model-1", "model-2"],
    });
    expect(document.activeElement).toBe(search());
    expect(modelPills()[0].getAttribute("aria-pressed")).toBe("true");
    expect(deps.refreshAgents).toHaveBeenCalledOnce();
  });

  it("ignores a late discovery when the user opens the other app", async () => {
    settings.mockResolvedValue({
      ...available,
      agents: { ...available.agents, claude: connectedApp, codex: { ...connectedApp, modelList } },
    });
    const pending = Promise.withResolvers<AgentSetupResult>();
    setup.mockReturnValueOnce(pending.promise);
    const { load } = await panel("claude");
    filter("draft");
    await load();
    row("codex").click();
    pending.resolve({ phase: "done", modelList: { models: [] } });
    await tick();
    expect(search().value).toBe("");
    expect(modelPills().map((pill) => pill.textContent)).toEqual(["Fast", "Balanced"]);
    expect(setup).toHaveBeenCalledOnce();
  });

  it("shows only agents enabled by startup flags when sign-in is managed", async () => {
    settings.mockResolvedValueOnce({
      ...available,
      agents: {
        claude: { state: "managed", connection: "api", detail: "Configured on the command line." },
        codex: { state: "managed" },
        antigravity: { state: "managed" },
      },
    });
    const { addChoices } = await panel();
    expect(find('[data-agent="claude"] .pill').textContent).toBe("ACP");
    expect(row("claude").textContent).toContain("Managed at startup · API billing");
    row("claude").click();
    expect(find("#agent-installation").textContent).toContain("Configured on the command line.");
    expect(find("#agent-billing").textContent).toContain("API billing");
    expect(find("#agent-models").hidden).toBe(true);
    expect(installationRow().hidden).toBe(false);
    expect(details().hidden).toBe(false);
    expect(details().querySelector("details")?.open).toBe(true);
    expect(details().textContent).toContain("Claude Code can run commands on your computer");
    expect(remove().hidden).toBe(true);
    expect(start().hidden).toBe(true);
    expect(revoke().hidden).toBe(true);
    expect(row("codex")).toBeNull();
    expect(addChoices()).toEqual([]);
  });

  it("explains availability and offers another check on the local host", async () => {
    settings.mockRejectedValueOnce(new ApiError("Not found", 404)).mockResolvedValueOnce({
      ...available,
      agents: {
        ...available.agents,
        claude: { state: "managed" },
        codex: { state: "missing", detail: "Install Codex." },
      },
    });
    const { load, addChoices, add } = await panel();
    expect(find("#agents-list-status").textContent).toContain("local");
    expect(find("#agents-list button")).toBeNull();
    expect(addChoices()).toEqual([]);
    await load();
    expect(find("#agents-list-status").hidden).toBe(true);
    expect(addChoices()).toMatchObject([{ label: "Codex" }, { label: "Antigravity" }]);
    await add("Codex");
    expect(find("#agents-list button")).toBeNull();
    expect(find("#agent-installation").textContent).toContain("Install Codex.");
    const guide = find('[aria-label="Codex installation guide"]');
    expect(guide.getAttribute("href")).toBe("https://developers.openai.com/codex/cli/");
    expect(guide.getAttribute("rel")).toBe("noopener noreferrer");
    expect(start().hidden).toBe(true);
    find("#agents-refresh").click();
    await tick();
    expect(find('[aria-label="Codex installation guide"]')).toBeNull();
    expect(start().hidden).toBe(false);
    expect(start().ariaLabel).toBe("Connect Codex");
    expect(row("codex")).toBeNull();
    expect(setup).not.toHaveBeenCalled();
  });

  it("retries a failed app list without putting setup controls on the main page", async () => {
    settings.mockRejectedValueOnce(new Error("offline"));
    await panel();
    const retry = find("#agents-list-status button");
    retry.focus();
    retry.click();
    await tick();
    expect(find("#agents-list-status").hidden).toBe(true);
    expect(document.activeElement).toBe(find("#providers-add"));
    expect(find("#agents-list button")).toBeNull();
    expect(setup).not.toHaveBeenCalled();
  });

  it("keeps keyboard focus in Settings when a refresh loses the last configured app", async () => {
    const connected: AgentSettings = { ...available, agents: { ...available.agents, claude: connectedApp } };
    settings
      .mockResolvedValueOnce(connected)
      .mockRejectedValueOnce(new ApiError("Offline", 503))
      .mockResolvedValueOnce(connected);
    const { load } = await panel();
    row("claude").focus();
    await load();
    expect(document.activeElement).toBe(find("#agents-list-status button"));
    await load();
    expect(document.activeElement).toBe(row("claude"));
    await load();
    expect(document.activeElement).toBe(find("#providers-add"));
  });

  it("keeps focus on Check again and removes stale actions until the status is known", async () => {
    await panel("codex");
    const result = Promise.withResolvers<AgentSettings>();
    settings.mockReturnValueOnce(result.promise);
    check().focus();
    check().click();
    check().click();
    expect(settings).toHaveBeenCalledTimes(2);
    expect(check().getAttribute("aria-disabled")).toBe("true");
    expect(check().disabled).toBe(false);
    result.reject(new Error("offline"));
    await tick();
    expect(find("#agents-status").hidden).toBe(false);
    expect(start().hidden).toBe(true);
    expect(revoke().hidden).toBe(true);
    expect(document.activeElement).toBe(check());
    check().click();
    await tick();
    expect(check().hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement).toBe(check());
    expect(start().hidden).toBe(false);
    expect(start().ariaLabel).toBe("Connect Codex");
    expect(find("#agents-status").hidden).toBe(true);
    expect(setup).not.toHaveBeenCalled();
  });

  it("keeps a late check on the list after going back and loads the other app's settings", async () => {
    const { load, add, addChoices } = await panel("claude");
    const result = Promise.withResolvers<AgentSettings>();
    settings.mockReturnValueOnce(result.promise);
    find("#agents-refresh").click();
    find(".settings-subpage").hidden = true;
    find(".settings-category").hidden = false;
    find("#providers-add").focus();
    const loading = load();
    const choices = addChoices();
    result.resolve({ ...available, agents: { ...available.agents, claude: connectedApp } });
    await loading;
    expect(await choices).toMatchObject([{ label: "Codex" }, { label: "Antigravity" }]);
    expect(document.activeElement).toBe(find("#providers-add"));
    expect(row("claude").textContent).toContain("Connected in this space");
    await add("Codex");
    expect(find("#agent-title").textContent).toBe("Codex");
    expect(find("#agent-billing").textContent).toContain("ChatGPT account");
    expect(start().ariaLabel).toBe("Connect Codex");
    expect(revoke().hidden).toBe(true);
  });

  it.each([
    ["claude", "Claude Code", "Claude account", "Anthropic"],
    ["codex", "Codex", "ChatGPT account", "OpenAI"],
    ["antigravity", "Antigravity", "Google account", "Google"],
  ] as const)(
    "warns about %s when connecting, and not on its page before that",
    async (key, name, account, provider) => {
      const { dialog, deps, addChoices } = await panel(key);
      expect(find("#agents-list button")).toBeNull();
      expect(addChoices()).toMatchObject([
        { label: "Claude Code", pill: "ACP" },
        { label: "Codex", pill: "ACP" },
        { label: "Antigravity", pill: "ACP" },
      ]);
      expect(deps.openSettingsSubpage).toHaveBeenCalledWith("agent");
      expect(find("#agent-title").textContent).toBe(name);
      expect(find("#agent-installation").textContent).toBe("Installed");
      expect(find("#agent-billing").textContent).toContain(account);
      expect(installationRow().hidden).toBe(false);
      expect(details().hidden).toBe(true);
      expect(setup).not.toHaveBeenCalled();
      expect(start().getAttribute("aria-label")).toBe(`Connect ${name}`);
      start().focus();
      start().click();
      const modal = find('[role="dialog"]');
      expect(document.activeElement?.textContent).toBe("Cancel");
      expect(proceed().textContent).toBe("Trust and connect");
      expect(modal.textContent).toContain(`Connect ${name}?`);
      const warning = find(".dialog-body > .inline-warning").textContent;
      expect(warning).toContain("run commands on your computer");
      expect(warning).toContain("read or change files outside this space");
      expect(warning).toContain("Only edits made through Pragma’s tools wait for review");
      const [scope, billing] = [...document.querySelectorAll(".dialog-body > .dialog-message")].map(
        (message) => message.textContent,
      );
      expect(scope).toContain(`adds ${name} and your model choices to all spaces`);
      expect(scope).toContain("Only this space gets permission");
      expect(modal.textContent).not.toContain("Switching accounts");
      expect(billing).toContain(account);
      if (key === "antigravity") expect(billing).toContain("All spaces on this computer share one Google account");
      expect(billing).toContain(`${provider} may receive prompts and file contents`);
      expect(billing).toContain("cost extra");
      expect(billing).toContain("no spending cap");
      const fold = modal.querySelector("details");
      expect(fold?.open).toBe(false);
      expect(find('[role="dialog"] summary').textContent).toBe("Technical details");
      find('[role="dialog"] summary').click();
      expect(fold?.open).toBe(true);
      expect(fold?.textContent).toContain("Agent Client Protocol");
      expect(fold?.textContent).toContain(available.agents[key].executable);
      expect(fold?.textContent).toContain("asks again if the program moves");
      expect(fold?.textContent).toContain(
        key === "antigravity"
          ? "one Google sign-in for all spaces in a private local Pragma profile"
          : "doesn’t store your credentials",
      );
      expect(fold?.textContent).toContain("other network requests");
      expect(fold?.textContent?.includes("Claude Agent SDK")).toBe(key === "claude");
      expect(fold?.textContent).not.toContain("run commands on your computer");
      expect(modal.innerHTML).not.toContain(available.agents[key].approval);
      dialog.escape();
      await tick();
      expect(find('[role="dialog"]')).toBeNull();
      expect(document.activeElement).toBe(start());
      start().click();
      expect(document.querySelector<HTMLDetailsElement>('[role="dialog"] details')?.open).toBe(false);
      dialog.escape();
      await tick();
      expect(deps.flushPendingSave).not.toHaveBeenCalled();
      expect(setup).not.toHaveBeenCalled();
      expect(row(key)).toBeNull();
    },
  );

  it("warns before the first connection and checks pending saves before starting", async () => {
    const { deps } = await panel("claude");
    start().click();
    const sandbox = find('[role="dialog"]').textContent;
    expect(sandbox).toContain("permanently enables the review sandbox");
    expect(sandbox).toContain("stay on disk but leave the thread list");
    expect(setup).not.toHaveBeenCalled();
    deps.flushPendingSave.mockResolvedValueOnce({ failedPaths: ["Note.md"], conflictPaths: [] });
    proceed().click();
    await tick();
    expect(find("#agents-status").textContent).toContain("unsaved changes");
    expect(setup).not.toHaveBeenCalled();
  });

  it("keeps disconnect available if the app is missing or needs fresh approval", async () => {
    settings.mockResolvedValue({
      ...available,
      sandbox: true,
      agents: {
        claude: { state: "expired", configured: provider, detail: "Install Claude Code first." },
        codex: { ...available.agents.codex, state: "expired", configured: provider },
        antigravity: { ...available.agents.antigravity, state: "expired", configured: provider },
      },
    });
    const { dialog, addChoices } = await panel("claude");
    expect(addChoices()).toEqual([]);
    const warned = (el: Element) => el.querySelector(".provider-attention")?.textContent;
    expect(warned(row("claude"))).toBe("Installation required");
    expect(warned(row("codex"))).toBe("Reconnect required");
    expect(find("#agent-installation").textContent).toContain("Install Claude Code first.");
    expect(installationRow().hidden).toBe(false);
    expect(details().hidden).toBe(true);
    expect(start().hidden).toBe(true);
    expect(revoke().hidden).toBe(false);
    expect(find('[aria-label="Claude Code installation guide"]').getAttribute("href")).toBe(
      "https://code.claude.com/docs/en/quickstart",
    );
    row("codex").click();
    expect(start().textContent).toBe("Reconnect");
    expect(find("#agent-billing").textContent).toBe("ChatGPT account · Reconnect to renew access");
    expect(warned(find("#agent-billing"))).toBe("Reconnect to renew access");
    find('[aria-label="Disconnect Codex from this space"]').focus();
    find('[aria-label="Disconnect Codex from this space"]').click();
    dialog.escape();
    await tick();
    expect(document.activeElement).toBe(find('[aria-label="Disconnect Codex from this space"]'));
    expect(setup).not.toHaveBeenCalled();
    row("claude").click();
    find('[aria-label="Disconnect Claude Code from this space"]').click();
    proceed().click();
    await tick();
    expect(setup).toHaveBeenCalledWith({ action: "disconnect", space: "space", agent: "claude" });
  });

  it("submits only the approved launch and asks again after a program change", async () => {
    await panel("codex");
    start().click();
    expect(find('[role="dialog"]').textContent).toContain("OpenAI");
    expect(find('[role="dialog"]').textContent).toContain(available.agents.codex.executable);
    const executable = "C:\\Tools\\<new>\\codex.exe";
    settings.mockResolvedValueOnce({
      ...available,
      agents: {
        ...available.agents,
        codex: { state: "expired", configured: provider, executable, approval: "next-launch" },
      },
    });
    setup.mockRejectedValueOnce(new ApiError("The agent changed. Check again.", 409));
    proceed().click();
    await tick();
    expect(setup).toHaveBeenCalledWith({ action: "connect", agent: "codex", space: "space", approval: "codex-launch" });
    expect(find("#agents-status").textContent).toContain("The agent changed");
    expect(start().textContent).toBe("Reconnect");
    start().click();
    expect(find('[role="dialog"]').textContent).toContain(executable);
    expect(find('[role="dialog"] new')).toBeNull();
    expect(setup).toHaveBeenCalledOnce();
    proceed().click();
    await tick();
    expect(setup).toHaveBeenLastCalledWith({
      action: "connect",
      agent: "codex",
      space: "space",
      approval: "next-launch",
    });
  });

  it("retries a missed check without sending another connection request", async () => {
    await panel("claude");
    setup.mockResolvedValueOnce({ phase: "installing", id: "attempt" }).mockRejectedValueOnce(new Error("offline"));
    start().click();
    proceed().click();
    await tick(2400);
    expect(setup.mock.calls.map(([body]) => body.action)).toEqual(["connect", "poll", "poll"]);
    expect(find("#agents-status").textContent).toContain("Claude Code connected");
  });

  it("handles a browser opened by Claude itself, with no URL to show", async () => {
    await panel("claude");
    setup.mockResolvedValueOnce({ phase: "signing-in", id: "one" });
    start().click();
    proceed().click();
    await tick();
    expect(find('[role="dialog"]').textContent).toContain("Finish signing in with Claude Code in your browser.");
    expect(proceed().hidden).toBe(true);
    expect(open).not.toHaveBeenCalled();
    await tick(1200);
    expect(find("#agents-status").textContent).toContain("Claude Code connected");
  });

  it("guides Antigravity CLI setup and signs in to the Google account for chat", async () => {
    settings.mockResolvedValueOnce({
      ...available,
      agents: { ...available.agents, antigravity: { state: "missing" } },
    });
    await panel("antigravity");
    expect(find('[aria-label="Antigravity installation guide"]').getAttribute("href")).toBe(
      "https://antigravity.google/docs/getting-started/?tab=cli",
    );
    expect(start().hidden).toBe(true);
    find("#agents-refresh").click();
    await tick();
    expect(start().hidden).toBe(false);
    const url = "https://accounts.google.com/o/oauth2/auth?state=private";
    setup.mockResolvedValueOnce({ phase: "signing-in", id: "google", challenge: { url } });
    start().click();
    proceed().click();
    await tick();
    expect(setup).toHaveBeenCalledWith({
      action: "connect",
      agent: "antigravity",
      space: "space",
      approval: "agy-launch",
    });
    expect(find('[role="dialog"]').textContent).toContain("Finish signing in with Antigravity in your browser.");
    expect(document.body.innerHTML).not.toContain(url);
    proceed().click();
    expect(open).toHaveBeenCalledWith(url, "_blank", "noopener,noreferrer");
    settings.mockResolvedValueOnce({
      ...available,
      sandbox: true,
      agents: { ...available.agents, antigravity: { ...available.agents.antigravity, ...connectedApp, modelList } },
    });
    await tick(1200);
    expect(row("antigravity").textContent).toContain("Connected in this space · Google account");
    expect(installationRow().hidden).toBe(true);
    expect(details().hidden).toBe(false);
    expect(details().querySelector("details")?.open).toBe(false);
    expect(details().querySelector("summary")?.textContent).toBe("Details");
    const facts = Array.from(details().querySelectorAll("dt"), (term) => [
      term.textContent,
      term.nextElementSibling?.textContent,
    ]);
    expect(facts.slice(0, 5)).toEqual([
      ["Computer", "Antigravity can run commands on your computer and read or change files outside this space."],
      ["Data", "Google may receive prompts and file contents."],
      ["Cost", "Usage may cost extra, with no spending cap in Pragma."],
      ["Protocol", "Agent Client Protocol (ACP)"],
      ["Program", available.agents.antigravity.executable],
    ]);
    expect(modelPills().map((pill) => pill.textContent)).toEqual(["Fast", "Balanced"]);
  });

  it("guides Claude login, checks it and refreshes the available agents without a reload", async () => {
    const { deps, addChoices } = await panel("claude");
    const url = "https://claude.com/cai/oauth/authorize?state=private";
    setup
      .mockResolvedValueOnce({ phase: "installing", id: "one" })
      .mockResolvedValueOnce({ phase: "signing-in", challenge: { url } })
      .mockResolvedValueOnce({ phase: "checking" })
      .mockResolvedValueOnce({ phase: "done" })
      .mockResolvedValueOnce({ phase: "done", modelList });
    start().focus();
    start().click();
    proceed().click();
    await tick();
    expect(setup).toHaveBeenCalledWith({
      action: "connect",
      agent: "claude",
      space: "space",
      approval: "claude-launch",
    });
    expect(proceed().hidden).toBe(true);
    await tick(1200);
    expect(setup).toHaveBeenLastCalledWith({ action: "poll", id: "one", space: "space" });
    expect(open).not.toHaveBeenCalled();
    expect(document.body.innerHTML).not.toContain(url);
    expect(proceed().hidden).toBe(false);
    proceed().click();
    expect(open).toHaveBeenCalledWith(url, "_blank", "noopener,noreferrer");
    await tick(1200);
    expect(proceed().hidden).toBe(true);
    settings.mockResolvedValueOnce({
      ...available,
      sandbox: true,
      agents: { ...available.agents, claude: connectedApp },
    });
    await tick(1200);
    expect(find('[role="dialog"]')).toBeNull();
    expect(deps.refreshAgents).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(back());
    expect(revoke().hidden).toBe(false);
    expect(start().hidden).toBe(true);
    expect(revoke().textContent).toBe("Disconnect from this space");
    expect(find('[data-agent="claude"]').textContent).toContain("Connected in this space · Claude account");
    expect(addChoices()).toMatchObject([{ label: "Codex" }, { label: "Antigravity" }]);
    expect(find("#agents-status").textContent).toContain("Claude Code connected");
    expect(find("#agents-status").textContent).toContain("model menu");
    expect(setup).toHaveBeenCalledTimes(5);
    expect(setup).toHaveBeenLastCalledWith({ action: "discover-models", agent: "claude", space: "space" });
    expect(modelPills()[0].textContent).toBe("Fast");
    expect(find("#agents-status").hidden).toBe(false);
  });

  it("cancels the pending device login on Escape and ignores a late poll", async () => {
    const { dialog } = await panel("codex");
    const code = "ABCD-1234";
    const url = "https://auth.openai.com/codex/device";
    const polling = Promise.withResolvers<AgentSetupResult>();
    setup
      .mockResolvedValueOnce({ phase: "signing-in", id: "two", challenge: { url, code } })
      .mockReturnValueOnce(polling.promise);
    start().click();
    proceed().click();
    await tick(1200);
    const display = find(".agent-device-code");
    expect(display.textContent).toBe(code);
    expect(find("#agents-list").textContent).not.toContain(code);
    dialog.escape();
    await tick();
    expect(setup).toHaveBeenLastCalledWith({ action: "cancel", space: "space", id: "two" });
    expect(display.textContent).toBe("");
    polling.resolve({ phase: "signing-in", challenge: { url, code } });
    await tick(3000);
    expect(display.textContent).toBe("");
    expect(open).not.toHaveBeenCalled();
    expect(setup).toHaveBeenCalledTimes(3);
  });

  it("honours cancellation even if the first response is late", async () => {
    const { dialog } = await panel("claude");
    const installing = Promise.withResolvers<AgentSetupResult>();
    setup.mockReturnValueOnce(installing.promise);
    start().click();
    proceed().click();
    await tick();
    dialog.escape();
    await tick();
    installing.resolve({ id: "late", phase: "installing" });
    await tick(3000);
    expect(setup).toHaveBeenCalledTimes(2);
    expect(setup).toHaveBeenLastCalledWith({ action: "cancel", space: "space", id: "late" });
  });

  it("refuses an unexpected sign-in URL and keeps the option to reconnect", async () => {
    settings.mockResolvedValue({
      ...available,
      sandbox: true,
      agents: {
        ...available.agents,
        claude: { ...available.agents.claude, state: "expired", configured: provider },
        codex: { state: "busy" },
      },
    });
    await panel("codex");
    expect(start().hidden).toBe(true);
    expect(revoke().hidden).toBe(true);
    expect(find("#agent-billing").textContent).toContain("Setup in progress");
    expect(find("#agent-billing .provider-attention")).toBeNull();
    row("claude").click();
    expect(start().textContent).toBe("Reconnect");
    setup.mockResolvedValueOnce({
      phase: "signing-in",
      id: "bad",
      challenge: { url: "https://claude.ai.invalid/login" },
    });
    start().click();
    expect(find('[role="dialog"]').textContent).not.toContain("Existing threads");
    proceed().click();
    await tick();
    expect(open).not.toHaveBeenCalled();
    expect(setup).toHaveBeenLastCalledWith({ action: "cancel", space: "space", id: "bad" });
    expect(find("#agents-status").textContent).toContain("Unexpected sign-in page");
    expect(start().textContent).toBe("Reconnect");
  });

  it("keeps a disconnected app and its models in the provider list", async () => {
    settings
      .mockResolvedValueOnce({
        ...available,
        sandbox: true,
        agents: { ...available.agents, codex: { ...connectedApp, modelList } },
      })
      .mockResolvedValue({ ...available, sandbox: true, agents: { ...available.agents, codex: sharedCodex } });
    const { addChoices } = await panel("codex");
    expect(addChoices()).toMatchObject([{ label: "Claude Code" }, { label: "Antigravity" }]);
    revoke().focus();
    revoke().click();
    expect(find('[role="dialog"]').textContent).toContain("Other spaces keep their access");
    proceed().click();
    await tick();
    expect(setup).toHaveBeenCalledExactlyOnceWith({ action: "disconnect", space: "space", agent: "codex" });
    expect(row("codex").textContent).toContain("Needs permission in this space");
    expect(find("#agent-models").hidden).toBe(false);
    expect(find("#agent-models-refresh").hidden).toBe(true);
    expect(installationRow().hidden).toBe(false);
    expect(details().hidden).toBe(true);
    expect(revoke().hidden).toBe(true);
    expect(remove().hidden).toBe(false);
    expect(document.activeElement).toBe(check());
    expect(addChoices()).toMatchObject([{ label: "Claude Code" }, { label: "Antigravity" }]);
    expect(find("#agents-status").textContent).toContain("Codex disconnected");
  });

  it("removes a provider from all spaces only after confirmation, even without local approval", async () => {
    settings.mockResolvedValue({ ...available, agents: { ...available.agents, codex: sharedCodex } });
    const { dialog, addChoices } = await panel("codex");
    remove().focus();
    remove().click();
    expect(find('[role="dialog"]').textContent).toContain("Remove Codex from all spaces?");
    expect(find('[role="dialog"]').textContent).toContain("review pending edits");
    expect(find('[role="dialog"]').textContent).toContain("Your personal sign-in stays in place");
    expect(find('[role="dialog"] [role="switch"]')).toBeNull();
    dialog.escape();
    await tick();
    expect(document.activeElement).toBe(remove());
    expect(setup).not.toHaveBeenCalled();
    remove().click();
    settings.mockResolvedValueOnce(available);
    proceed().click();
    await tick();
    expect(setup).toHaveBeenCalledExactlyOnceWith({ action: "remove", provider, space: "space", agent: "codex" });
    expect(row("codex")).toBeNull();
    expect(find("#agent-models").hidden).toBe(true);
    expect(remove().hidden).toBe(true);
    expect(document.activeElement).toBe(check());
    expect(addChoices()).toMatchObject([{ label: "Claude Code" }, { label: "Codex" }, { label: "Antigravity" }]);
  });

  it("keeps a removal confirmation bound to the provider that opened it", async () => {
    const current: AgentSettings = { ...available, agents: { ...available.agents, codex: sharedCodex } };
    settings.mockResolvedValue(current);
    await panel("codex");
    remove().click();
    current.agents.codex = { ...sharedCodex, configured: "7bad3304-985d-43be-9f32-736421cb1a25" };
    setup.mockResolvedValueOnce({ phase: "failed", message: "Provider changed. Try again." });
    proceed().click();
    await tick();
    expect(setup).toHaveBeenCalledExactlyOnceWith({ action: "remove", provider, space: "space", agent: "codex" });
    expect(find("#agents-status").textContent).toBe("Provider changed. Try again.");
    expect(remove().hidden).toBe(false);
  });

  it("offers another check when the status is lost after disconnecting", async () => {
    settings
      .mockResolvedValueOnce({
        ...available,
        sandbox: true,
        agents: { ...available.agents, codex: { ...connectedApp, modelList } },
      })
      .mockRejectedValueOnce(new Error("offline"));
    await panel("codex");
    revoke().focus();
    revoke().click();
    proceed().click();
    await tick();
    expect(installationRow().hidden).toBe(false);
    expect(find("#agent-installation").textContent).toBe("Status unavailable");
    expect(details().hidden).toBe(true);
    expect(document.activeElement).toBe(check());
  });

  it("keeps keyboard focus on the page when Check again finds the app connected", async () => {
    await panel("claude");
    settings.mockResolvedValueOnce({
      ...available,
      agents: { ...available.agents, claude: { ...connectedApp, modelList } },
    });
    check().focus();
    check().click();
    await tick();
    expect(installationRow().hidden).toBe(true);
    expect(document.activeElement).toBe(back());
  });

  it.each([false, true])("removes Antigravity with sign-out set to %s only on confirmation", async (signOut) => {
    settings.mockResolvedValue({
      ...available,
      sandbox: true,
      agents: { ...available.agents, antigravity: { ...connectedApp, modelList } },
    });
    const { dialog } = await panel("antigravity");
    const toggle = () => find('[role="dialog"] [role="switch"]');
    remove().focus();
    remove().click();
    expect(toggle().ariaLabel).toBe("Also sign out of Antigravity");
    expect(toggle().ariaChecked).toBe("false");
    expect(find('[role="dialog"]').textContent).toContain("Your personal sign-in stays in place unless you sign out");
    expect(find('[role="dialog"]').textContent).toContain("different Google account");
    toggle().click();
    expect(toggle().ariaChecked).toBe("true");
    dialog.escape();
    await tick();
    expect(document.activeElement).toBe(remove());
    expect(setup).not.toHaveBeenCalled();
    remove().click();
    expect(toggle().ariaChecked).toBe("false");
    if (signOut) toggle().click();
    settings.mockResolvedValue({ ...available, sandbox: true });
    proceed().click();
    await tick();
    expect(setup).toHaveBeenCalledExactlyOnceWith({
      action: signOut ? "sign-out" : "remove",
      provider,
      agent: "antigravity",
      space: "space",
    });
    expect(find("#agents-status").textContent?.includes("signed out")).toBe(signOut);
    expect(row("antigravity")).toBeNull();
  });

  it.each(["connected", "expired"] as const)("only revokes this space’s %s Antigravity approval", async (state) => {
    settings.mockResolvedValue({
      ...available,
      sandbox: true,
      agents: { ...available.agents, antigravity: { state, configured: provider, modelList } },
    });
    await panel("antigravity");
    revoke().click();
    expect(find('[role="dialog"] [role="switch"]')).toBeNull();
    expect(find('[role="dialog"]').textContent).toContain("Other spaces keep their access.");
    settings.mockResolvedValue({
      ...available,
      sandbox: true,
      agents: { ...available.agents, antigravity: { ...available.agents.antigravity, configured: provider } },
    });
    proceed().click();
    await tick();
    expect(setup).toHaveBeenCalledExactlyOnceWith({ action: "disconnect", agent: "antigravity", space: "space" });
    expect(row("antigravity").textContent).toContain("Needs permission in this space");
  });

  it.each(["available", "expired", "missing"] as const)(
    "keeps the shared login when removing Antigravity in state %s",
    async (state) => {
      settings.mockResolvedValueOnce({
        ...available,
        agents: { ...available.agents, antigravity: { state, configured: provider } },
      });
      await panel("antigravity");
      remove().click();
      expect(find('[role="dialog"] [role="switch"]')).toBeNull();
      expect(find('[role="dialog"]').textContent).toContain("a space where Antigravity is connected");
      proceed().click();
      await tick();
      expect(setup).toHaveBeenCalledExactlyOnceWith({
        action: "remove",
        provider,
        agent: "antigravity",
        space: "space",
      });
    },
  );

  it("confirms disconnect and preserves the server’s explanation of a refused change", async () => {
    settings.mockResolvedValue({
      ...available,
      sandbox: true,
      agents: { ...available.agents, codex: { ...connectedApp, modelList } },
    });
    await panel("codex");
    revoke().click();
    const dialog = find('[role="dialog"]');
    expect(dialog.querySelector('[role="switch"]')).toBeNull();
    expect(dialog.textContent).toContain("Revoke Pragma’s permission");
    expect(dialog.textContent).toContain("personal sign-in");
    expect(dialog.textContent).toContain("review pending edits");
    expect(setup).not.toHaveBeenCalled();
    setup.mockResolvedValueOnce({ phase: "failed", message: "Wait for the active turn." });
    proceed().click();
    await tick();
    expect(setup).toHaveBeenCalledWith({ action: "disconnect", agent: "codex", space: "space" });
    expect(find("#agents-status").textContent).toBe("Wait for the active turn.");
    expect(revoke().textContent).toBe("Disconnect from this space");
  });
});
