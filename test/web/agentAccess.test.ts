// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSettings } from "../../src/protocol/agentSetup.ts";
import { createAgentAccess } from "../../web/agentAccess.ts";
import { fetchAgentSettings } from "../../web/core/apiClient.ts";
import type { ChatAgent } from "../../web/core/chatAgents.ts";
import { Emitter } from "../../web/lib/emitter.ts";
import { createDialogService } from "../../web/services/dialog.ts";
import { connectAgent } from "../../web/view/agentsPanel.ts";

vi.mock("../../web/core/apiClient.ts", () => ({ fetchAgentSettings: vi.fn() }));
vi.mock("../../web/view/agentsPanel.ts", () => ({ connectAgent: vi.fn() }));

function fixture() {
  const settings: AgentSettings = {
    space: "one",
    sandbox: false,
    agents: {
      claude: { state: "available", configured: "one", approval: "here" },
      codex: { state: "available", configured: "two", approval: "other" },
      antigravity: { state: "connected", configured: "three" },
    },
  };
  const active = new Emitter<readonly ChatAgent[]>(["antigravity", "claude-subscription", "codex"]);
  const pending = new Emitter<readonly ChatAgent[]>(["claude-subscription", "codex"]);
  const refresh = vi.fn(async () => pending.set(pending.get().slice(1)));
  const ensure = createAgentAccess(
    { agentSpace: new Emitter("one"), chatAgents: active, pendingAgents: pending, refreshAgents: refresh },
    createDialogService(),
    async () => undefined,
  );
  vi.mocked(fetchAgentSettings).mockResolvedValue(settings);
  vi.mocked(connectAgent).mockResolvedValue(true);
  return { ensure, settings, pending, active, refresh };
}

beforeEach(() => vi.resetAllMocks());

describe("first use of a shared provider", () => {
  it("shares one dialog for simultaneous requests and waits for the new view", async () => {
    const { ensure, settings, refresh } = fixture();
    await expect(ensure("antigravity")).resolves.toBe(true);
    expect(fetchAgentSettings).not.toHaveBeenCalled();
    const results = await Promise.all([ensure("claude-subscription"), ensure("claude-subscription"), ensure("codex")]);
    expect(results).toEqual([true, true, true]);
    expect(connectAgent).toHaveBeenCalledTimes(2);
    expect(connectAgent).toHaveBeenNthCalledWith(1, expect.anything(), settings, "claude", "here", true);
    expect(connectAgent).toHaveBeenNthCalledWith(2, expect.anything(), settings, "codex", "other", true);
    expect(refresh).toHaveBeenCalledTimes(2);
    await expect(ensure("codex")).resolves.toBe(true);
    expect(fetchAgentSettings).toHaveBeenCalledTimes(2);
  });

  it("leaves a cancellation pending and allows another attempt", async () => {
    const { ensure, refresh } = fixture();
    vi.mocked(connectAgent).mockResolvedValueOnce(false);
    await expect(ensure("claude-subscription")).resolves.toBe(false);
    expect(refresh).not.toHaveBeenCalled();
    await expect(ensure("claude-subscription")).resolves.toBe(true);
    expect(connectAgent).toHaveBeenCalledTimes(2);
  });

  it("requires a fresh approval in the same space and a confirmed connection", async () => {
    const { ensure, settings, refresh } = fixture();
    settings.space = "another";
    await expect(ensure("claude-subscription")).rejects.toThrow("space changed");
    expect(connectAgent).not.toHaveBeenCalled();
    settings.space = "one";
    refresh.mockResolvedValueOnce(undefined);
    await expect(ensure("claude-subscription")).rejects.toThrow("confirm access");
  });

  it("checks explicit Flow choices even before the first poll", async () => {
    const { ensure, pending, active, refresh } = fixture();
    active.set([]);
    pending.set([]);
    refresh.mockImplementationOnce(async () => {
      active.set(["codex"]);
      pending.set(["codex"]);
    });
    await expect(ensure("codex")).resolves.toBe(true);
    expect(connectAgent).toHaveBeenCalledOnce();
  });
});
