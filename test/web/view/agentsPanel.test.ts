// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSettings, AgentSetupResult, SetupAgent } from "../../../src/protocol/agentSetup.ts";
import { ApiError, fetchAgentSettings, postAgentSetup } from "../../../web/core/apiClient.ts";
import { must } from "../../../web/lib/dom.ts";
import { createDialogService } from "../../../web/services/dialog.ts";
import { wireAgentsPanel } from "../../../web/view/agentsPanel.ts";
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
  },
};
const modelList = {
  defaultName: "Balanced",
  models: [
    { id: "model-1", name: "Fast" },
    { id: "model-2", name: "Balanced" },
  ],
};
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
const proceed = () => find(".dialog-primary");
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
    else await add(initial === "claude" ? "Claude Code" : "Codex");
  }
  return { dialog, deps, load, add, addChoices };
}

describe("Settings → AI Models, local apps", () => {
  it("lists only the app connected in this space and offers the other installed app in Add provider", async () => {
    settings.mockResolvedValueOnce({
      ...available,
      sandbox: true,
      agents: { ...available.agents, claude: { state: "connected" } },
    });
    const { add, addChoices } = await panel();
    expect(row("claude").textContent).toContain("Connected in this space · Claude account");
    expect(find('[data-agent="claude"] .pill').textContent).toBe("ACP");
    expect(row("claude").matches("button.settings-open-row")).toBe(true);
    expect(row("claude").querySelector(".settings-open-row-chevron")).not.toBeNull();
    expect(row("claude").querySelector("button, a")).toBeNull();
    expect(row("codex")).toBeNull();
    expect(addChoices()).toMatchObject([{ label: "Codex", pill: "ACP" }]);
    await add("Codex");
    expect(find("#agent-title").textContent).toBe("Codex");
    expect(start().ariaLabel).toBe("Connect Codex");
    expect(find("#agent-models").hidden).toBe(true);
    expect(setup).not.toHaveBeenCalled();
  });

  it("keeps Default on, starts with every offered model selected and saves model IDs for chat", async () => {
    settings.mockResolvedValue({
      ...available,
      agents: { ...available.agents, claude: { state: "connected", modelList } },
    });
    const { deps } = await panel("claude");
    expect(find("#agent-models").hidden).toBe(false);
    expect(modelPills().map((pill) => pill.textContent)).toEqual(["Default · Balanced", "Fast", "Balanced"]);
    expect(modelPills().every((pill) => pill.getAttribute("aria-pressed") === "true")).toBe(true);
    expect(modelPills()[0].disabled).toBe(true);
    modelPills()[0].click();
    expect(setup).not.toHaveBeenCalled();
    setup.mockResolvedValueOnce({ phase: "done", modelList: { ...modelList, enabled: ["model-2"] } });
    modelPills()[1].focus();
    modelPills()[1].click();
    await tick();
    expect(setup).toHaveBeenCalledWith({
      action: "select-models",
      agent: "claude",
      space: "space",
      enabled: ["model-2"],
    });
    expect(document.activeElement).toBe(modelPills()[1]);
    expect(modelPills()[1].getAttribute("aria-pressed")).toBe("false");
    setup.mockResolvedValueOnce({ phase: "done", modelList: { ...modelList, enabled: [] } });
    modelPills()[2].click();
    await tick();
    expect(setup).toHaveBeenLastCalledWith({ action: "select-models", agent: "claude", space: "space", enabled: [] });
    expect(modelPills().map((pill) => pill.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
    expect(deps.refreshAgents).toHaveBeenCalledTimes(2);
  });

  it("discovers missing models once on open and refreshes without dropping the saved selection on error", async () => {
    settings.mockResolvedValue({
      ...available,
      agents: { ...available.agents, codex: { state: "connected" } },
    });
    const pending = Promise.withResolvers<AgentSetupResult>();
    setup.mockReturnValueOnce(pending.promise);
    const { deps } = await panel("codex");
    const refresh = find("#agent-models-refresh");
    expect(setup).toHaveBeenCalledWith({ action: "discover-models", agent: "codex", space: "space" });
    expect(modelPills()[0].textContent).toBe("Default");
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
    expect(modelPills().map((pill) => pill.getAttribute("aria-pressed"))).toEqual(["true", "true", "false"]);
    setup.mockResolvedValueOnce({ phase: "done", modelList: { models: [] } });
    refresh.click();
    await tick();
    expect(setup).toHaveBeenLastCalledWith({ action: "discover-models", agent: "codex", space: "space" });
    expect(find("#agents-status").hidden).toBe(true);
    expect(modelPills().map((pill) => pill.textContent)).toEqual(["Default"]);
    expect(deps.refreshAgents).toHaveBeenCalledTimes(2);
  });

  it("searches offered names and IDs, never adds arbitrary ones and restores a failed choice", async () => {
    const offered = { ...modelList, enabled: ["model-2"] };
    settings.mockResolvedValue({
      ...available,
      agents: { ...available.agents, codex: { state: "connected", modelList: offered } },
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
    expect(modelPills()[1].getAttribute("aria-pressed")).toBe("false");
    expect(search().value).toBe("FAST");
    expect(deps.refreshAgents).not.toHaveBeenCalled();
    setup.mockResolvedValueOnce({ phase: "done", modelList });
    filter("model-1");
    enter();
    await tick();
    expect(setup).toHaveBeenLastCalledWith({
      action: "select-models",
      agent: "codex",
      space: "space",
      enabled: ["model-1", "model-2"],
    });
    expect(document.activeElement).toBe(search());
    expect(modelPills()[1].getAttribute("aria-pressed")).toBe("true");
    expect(deps.refreshAgents).toHaveBeenCalledOnce();
  });

  it("ignores a late discovery when the user opens the other app", async () => {
    settings.mockResolvedValue({
      ...available,
      agents: { claude: { state: "connected" }, codex: { state: "connected", modelList } },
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
    expect(modelPills().map((pill) => pill.textContent)).toEqual(["Default · Balanced", "Fast", "Balanced"]);
    expect(setup).toHaveBeenCalledOnce();
  });

  it("shows only agents enabled by startup flags when sign-in is managed", async () => {
    settings.mockResolvedValueOnce({
      ...available,
      agents: {
        claude: { state: "managed", connection: "api", detail: "Configured on the command line." },
        codex: { state: "managed" },
      },
    });
    const { addChoices } = await panel();
    expect(find('[data-agent="claude"] .pill').textContent).toBe("ACP");
    expect(row("claude").textContent).toContain("Managed at startup · API billing");
    row("claude").click();
    expect(find("#agent-installation").textContent).toContain("Configured on the command line.");
    expect(find("#agent-billing").textContent).toContain("API billing");
    expect(find("#agent-models").hidden).toBe(true);
    expect(start().hidden).toBe(true);
    expect(revoke().hidden).toBe(true);
    expect(row("codex")).toBeNull();
    expect(addChoices()).toEqual([]);
  });

  it("explains availability and offers another check on the local host", async () => {
    settings.mockRejectedValueOnce(new ApiError("Not found", 404)).mockResolvedValueOnce({
      ...available,
      agents: { claude: { state: "managed" }, codex: { state: "missing", detail: "Install Codex." } },
    });
    const { load, addChoices, add } = await panel();
    expect(find("#agents-list-status").textContent).toContain("local");
    expect(find("#agents-list button")).toBeNull();
    expect(addChoices()).toEqual([]);
    await load();
    expect(find("#agents-list-status").hidden).toBe(true);
    expect(addChoices()).toMatchObject([{ label: "Codex", pill: "ACP" }]);
    await add("Codex");
    expect(find("#agents-sandbox").textContent).toContain("sandbox is off");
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
    const connected: AgentSettings = { ...available, agents: { ...available.agents, claude: { state: "connected" } } };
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
    const check = find("#agents-refresh");
    const result = Promise.withResolvers<AgentSettings>();
    settings.mockReturnValueOnce(result.promise);
    check.focus();
    check.click();
    check.click();
    expect(settings).toHaveBeenCalledTimes(2);
    expect(check.getAttribute("aria-disabled")).toBe("true");
    expect(check.disabled).toBe(false);
    result.reject(new Error("offline"));
    await tick();
    expect(find("#agents-status").hidden).toBe(false);
    expect(start().hidden).toBe(true);
    expect(revoke().hidden).toBe(true);
    expect(document.activeElement).toBe(check);
    check.click();
    await tick();
    expect(check.hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement).toBe(check);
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
    result.resolve({ ...available, agents: { ...available.agents, claude: { state: "connected" } } });
    await loading;
    expect(await choices).toMatchObject([{ label: "Codex" }]);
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
  ] as const)(
    "keeps %s access and billing visible with technical details collapsed",
    async (key, name, account, provider) => {
      const { dialog, deps, addChoices } = await panel(key);
      expect(find("#agents-list button")).toBeNull();
      expect(addChoices()).toMatchObject([
        { label: "Claude Code", pill: "ACP" },
        { label: "Codex", pill: "ACP" },
      ]);
      expect(deps.openSettingsSubpage).toHaveBeenCalledWith("agent");
      expect(find("#agent-title").textContent).toBe(name);
      expect(find("#agent-installation").textContent).toBe("Installed");
      expect(find("#agent-billing").textContent).toContain(account);
      expect(find("#agent-usage").textContent).toContain(provider);
      expect(find("#agent-access").textContent).toContain("outside this space");
      expect(find("#agent-details details").textContent).toContain(available.agents[key].executable);
      expect(find("#agent-details details").textContent).toContain("Agent Client Protocol");
      expect(find("#agent-details details").hasAttribute("open")).toBe(false);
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
      const billing = find(".dialog-body > .dialog-message").textContent;
      expect(billing).toContain(account);
      expect(billing).toContain(`${provider} may receive prompts and file contents`);
      expect(billing).toContain("cost extra");
      expect(billing).toContain("no spending cap");
      const details = modal.querySelector("details");
      expect(details?.open).toBe(false);
      expect(find('[role="dialog"] summary').textContent).toBe("Technical details");
      find('[role="dialog"] summary').click();
      expect(details?.open).toBe(true);
      expect(details?.textContent).toContain(available.agents[key].executable);
      expect(details?.textContent).toContain("asks again if the program or its launch settings change");
      expect(details?.textContent).toContain("doesn’t store your credentials");
      expect(details?.textContent).toContain("other network requests");
      expect(details?.textContent?.includes("Claude Agent SDK")).toBe(key === "claude");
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
    const sandbox = find(".dialog-body > .dialog-message + .dialog-message").textContent;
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
        claude: { state: "expired", detail: "Install Claude Code first." },
        codex: { ...available.agents.codex, state: "expired" },
      },
    });
    const { dialog, addChoices } = await panel("claude");
    expect(addChoices()).toEqual([]);
    expect(row("claude").textContent).toContain("Installation required");
    expect(row("codex").textContent).toContain("Reconnect required");
    expect(find("#agent-installation").textContent).toContain("Install Claude Code first.");
    expect(start().hidden).toBe(true);
    expect(revoke().hidden).toBe(false);
    expect(find('[aria-label="Claude Code installation guide"]').getAttribute("href")).toBe(
      "https://code.claude.com/docs/en/quickstart",
    );
    row("codex").click();
    expect(start().textContent).toBe("Reconnect");
    find('[aria-label="Disconnect Codex"]').focus();
    find('[aria-label="Disconnect Codex"]').click();
    dialog.escape();
    await tick();
    expect(document.activeElement).toBe(find('[aria-label="Disconnect Codex"]'));
    expect(setup).not.toHaveBeenCalled();
    row("claude").click();
    find('[aria-label="Disconnect Claude Code"]').click();
    proceed().click();
    await tick();
    expect(setup).toHaveBeenCalledWith({ action: "disconnect", space: "space", agent: "claude" });
    expect(find("#agents-sandbox").textContent).toContain("sandbox is on");
  });

  it("submits only the approved launch and asks again after a program change", async () => {
    await panel("codex");
    start().click();
    expect(find('[role="dialog"]').textContent).toContain("OpenAI");
    expect(find('[role="dialog"]').textContent).toContain(available.agents.codex.executable);
    const executable = "C:\\Tools\\<new>\\codex.exe";
    settings.mockResolvedValueOnce({
      ...available,
      agents: { ...available.agents, codex: { state: "expired", executable, approval: "next-launch" } },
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
      agents: { ...available.agents, claude: { state: "connected" } },
    });
    await tick(1200);
    expect(find('[role="dialog"]')).toBeNull();
    expect(deps.refreshAgents).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(find("#agents-refresh"));
    expect(revoke().hidden).toBe(false);
    expect(start().hidden).toBe(true);
    expect(revoke().textContent).toBe("Disconnect");
    expect(find('[data-agent="claude"]').textContent).toContain("Connected in this space · Claude account");
    expect(addChoices()).toMatchObject([{ label: "Codex", pill: "ACP" }]);
    expect(find("#agents-status").textContent).toContain("Claude Code connected");
    expect(find("#agents-status").textContent).toContain("model menu");
    expect(find("#agents-sandbox").textContent).toContain("sandbox is on");
    expect(setup).toHaveBeenCalledTimes(5);
    expect(setup).toHaveBeenLastCalledWith({ action: "discover-models", agent: "claude", space: "space" });
    expect(modelPills()[0].textContent).toBe("Default · Balanced");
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
      agents: { claude: { ...available.agents.claude, state: "expired" }, codex: { state: "busy" } },
    });
    await panel("codex");
    expect(start().hidden).toBe(true);
    expect(revoke().hidden).toBe(true);
    expect(find("#agent-billing").textContent).toContain("Setup in progress");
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

  it("moves a disconnected app back to Add provider", async () => {
    settings
      .mockResolvedValueOnce({
        ...available,
        sandbox: true,
        agents: { ...available.agents, codex: { state: "connected", modelList } },
      })
      .mockResolvedValue({ ...available, sandbox: true });
    const { addChoices } = await panel("codex");
    expect(addChoices()).toMatchObject([{ label: "Claude Code" }]);
    revoke().click();
    proceed().click();
    await tick();
    expect(row("codex")).toBeNull();
    expect(find("#agent-models").hidden).toBe(true);
    expect(addChoices()).toMatchObject([{ label: "Claude Code" }, { label: "Codex" }]);
    expect(find("#agents-status").textContent).toContain("Codex disconnected");
  });

  it("confirms disconnect and preserves the server’s explanation of a refused change", async () => {
    settings.mockResolvedValue({
      ...available,
      sandbox: true,
      agents: { ...available.agents, codex: { state: "connected", modelList } },
    });
    await panel("codex");
    revoke().click();
    const dialog = find('[role="dialog"]');
    expect(dialog.textContent).toContain("Revoke Pragma’s permission");
    expect(dialog.textContent).toContain("personal sign-in");
    expect(dialog.textContent).toContain("review pending edits");
    expect(setup).not.toHaveBeenCalled();
    setup.mockResolvedValueOnce({ phase: "failed", message: "Wait for the active turn." });
    proceed().click();
    await tick();
    expect(setup).toHaveBeenCalledWith({ action: "disconnect", agent: "codex", space: "space" });
    expect(find("#agents-status").textContent).toBe("Wait for the active turn.");
    expect(revoke().textContent).toBe("Disconnect");
  });
});
