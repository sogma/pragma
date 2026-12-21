// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSettings, AgentSetupResult } from "../../../src/protocol/agentSetup.ts";
import { ApiError, fetchAgentSettings, postAgentSetup } from "../../../web/core/apiClient.ts";
import { createDialogService } from "../../../web/services/dialog.ts";
import { wireAgentsPanel } from "../../../web/view/agentsPanel.ts";

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchAgentSettings: vi.fn(),
  postAgentSetup: vi.fn(),
}));

const available: AgentSettings = {
  space: "space",
  sandbox: false,
  agents: { claude: { state: "available" }, codex: { state: "available" } },
};
const settings = vi.mocked(fetchAgentSettings);
const setup = vi.mocked(postAgentSetup);
const open = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("open", open.mockReset());
  settings.mockReset().mockResolvedValue(available);
  setup.mockReset().mockResolvedValue({ phase: "done" });
  document.body.innerHTML = `
    <button id="agents-refresh"></button>
    <button id="agents-models"></button>
    <div id="agents-list"></div>
    <p id="agents-status" hidden></p>`;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const find = (selector: string) => document.querySelector(selector) as HTMLButtonElement;
const agent = (name: string) => find(`[data-agent="${name}"] button`);
const proceed = () => find(".dialog-primary");
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

async function panel() {
  const dialog = createDialogService();
  const deps = {
    dialog: () => dialog,
    openModels: vi.fn(),
    refreshAgents: vi.fn(),
    flushPendingSave: vi.fn().mockResolvedValue(undefined),
  };
  const load = wireAgentsPanel(document.body, deps);
  await load();
  return { dialog, deps };
}

describe("Settings → Agents", () => {
  it("explains availability, opens model settings and offers another check on the local host", async () => {
    settings.mockRejectedValueOnce(new ApiError("Not found", 404)).mockResolvedValueOnce({
      ...available,
      agents: { claude: { state: "managed" }, codex: { state: "missing", detail: "Install Codex." } },
    });
    const { deps } = await panel();
    expect(find("#agents-status").textContent).toContain("local");
    find("#agents-models").click();
    expect(deps.openModels).toHaveBeenCalledOnce();
    find("#agents-refresh").click();
    await tick();
    expect(find("#agents-list").textContent).toContain("Managed at startup");
    expect(find("#agents-list").textContent).toContain("Install Codex.");
    expect(find("#agents-list button")).toBeNull();
    expect(setup).not.toHaveBeenCalled();
  });

  it("warns before the first connection and checks pending saves before starting", async () => {
    settings.mockResolvedValue({ ...available, store: { kind: "plain-files", available: true, encrypted: false } });
    const { deps } = await panel();
    agent("claude").click();
    const modal = find('[role="dialog"]');
    expect(modal.textContent).toContain("separate profile");
    expect(modal.textContent).toContain("unencrypted");
    expect(modal.textContent).toContain("sandbox");
    expect(modal.textContent).toContain("stay on disk");
    expect(modal.textContent).toContain("disappear from the thread list");
    expect(modal.textContent).toContain("spending cap");
    expect(setup).not.toHaveBeenCalled();
    deps.flushPendingSave.mockResolvedValueOnce({ failedPaths: ["Note.md"], conflictPaths: [] });
    proceed().click();
    await tick();
    expect(find("#agents-status").textContent).toContain("unsaved changes");
    expect(setup).not.toHaveBeenCalled();
  });

  it("keeps disconnect available for a saved login if the CLI is missing or sign-in has expired", async () => {
    settings.mockResolvedValue({
      ...available,
      sandbox: true,
      agents: { claude: { state: "connected", detail: "Install Claude Code first." }, codex: { state: "expired" } },
    });
    const { dialog } = await panel();
    expect(find("#agents-list").textContent).toContain("Install Claude Code first.");
    expect(agent("codex").textContent).toBe("Reconnect");
    find('[aria-label="Disconnect Codex"]').click();
    dialog.escape();
    await tick();
    expect(setup).not.toHaveBeenCalled();
    find('[aria-label="Disconnect Claude Code"]').click();
    proceed().click();
    await tick();
    expect(setup).toHaveBeenCalledWith({ action: "disconnect", space: "space", agent: "claude" });
  });

  it("keeps a sign-in from starting when the credential store is unavailable", async () => {
    settings.mockResolvedValue({ ...available, store: { kind: "safe-storage", available: false, encrypted: true } });
    await panel();
    expect(find("#agents-status").textContent).toContain("Secure storage");
    expect(find("#agents-list button")).toBeNull();
  });

  it("retries a missed check without sending another connection request", async () => {
    await panel();
    setup.mockResolvedValueOnce({ phase: "installing", id: "attempt" }).mockRejectedValueOnce(new Error("offline"));
    agent("claude").click();
    proceed().click();
    await tick(2400);
    expect(setup.mock.calls.map(([body]) => body.action)).toEqual(["connect", "poll", "poll"]);
    expect(find("#agents-status").textContent).toContain("Claude Code connected");
  });

  it("guides a private Claude login, checks it and refreshes the available agents without a reload", async () => {
    const { deps } = await panel();
    const url = "https://claude.com/cai/oauth/authorize?state=private";
    setup
      .mockResolvedValueOnce({ phase: "installing", id: "one" })
      .mockResolvedValueOnce({ phase: "signing-in", challenge: { url } })
      .mockResolvedValueOnce({ phase: "checking" });
    agent("claude").click();
    proceed().click();
    await tick();
    expect(setup).toHaveBeenCalledWith({ action: "connect", agent: "claude", space: "space" });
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
    expect(deps.refreshAgents).toHaveBeenCalledOnce();
    expect(agent("claude").textContent).toBe("Disconnect");
    expect(find("#agents-status").textContent).toContain("Claude Code connected");
    expect(setup).toHaveBeenCalledTimes(4);
  });

  it("cancels the pending device login on Escape and ignores a late poll", async () => {
    const { dialog } = await panel();
    const code = "ABCD-1234";
    const url = "https://auth.openai.com/codex/device";
    const polling = Promise.withResolvers<AgentSetupResult>();
    setup
      .mockResolvedValueOnce({ phase: "signing-in", id: "two", challenge: { url, code } })
      .mockReturnValueOnce(polling.promise);
    agent("codex").click();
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
    const { dialog } = await panel();
    const installing = Promise.withResolvers<AgentSetupResult>();
    setup.mockReturnValueOnce(installing.promise);
    agent("claude").click();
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
      agents: { claude: { state: "expired" }, codex: { state: "busy" } },
    });
    await panel();
    expect(agent("codex")).toBeNull();
    expect(agent("claude").textContent).toBe("Reconnect");
    setup.mockResolvedValueOnce({
      phase: "signing-in",
      id: "bad",
      challenge: { url: "https://claude.ai.invalid/login" },
    });
    agent("claude").click();
    expect(find('[role="dialog"]').textContent).not.toContain("Existing threads");
    proceed().click();
    await tick();
    expect(open).not.toHaveBeenCalled();
    expect(setup).toHaveBeenLastCalledWith({ action: "cancel", space: "space", id: "bad" });
    expect(find("#agents-status").textContent).toContain("Unexpected sign-in page");
    expect(agent("claude").textContent).toBe("Reconnect");
  });

  it("confirms disconnect and preserves the server’s explanation of a refused change", async () => {
    settings.mockResolvedValue({
      ...available,
      sandbox: true,
      agents: { ...available.agents, codex: { state: "connected" } },
    });
    await panel();
    agent("codex").click();
    expect(find('[role="dialog"]').textContent).toContain("personal sign-in");
    expect(setup).not.toHaveBeenCalled();
    setup.mockResolvedValueOnce({ phase: "failed", message: "Wait for the active turn." });
    proceed().click();
    await tick();
    expect(setup).toHaveBeenCalledWith({ action: "disconnect", agent: "codex", space: "space" });
    expect(find("#agents-status").textContent).toBe("Wait for the active turn.");
    expect(agent("codex").textContent).toBe("Disconnect");
  });
});
