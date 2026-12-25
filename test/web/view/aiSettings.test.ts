// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../../web/lib/dom.ts";
import { createDialogService } from "../../../web/services/dialog.ts";
import { fakeContextMenu } from "../support/fakeContextMenu.ts";
import { settingsMarkup } from "../support/settingsMarkup.ts";

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchAgentSettings: vi.fn(async () => ({
    space: "space",
    sandbox: false,
    agents: { claude: { state: "missing" }, codex: { state: "missing" }, antigravity: { state: "missing" } },
  })),
  fetchMcpServers: vi.fn(async () => ({ servers: [], store: { kind: "plain-files" } })),
  fetchProviders: vi.fn(async () => ({ providers: [], store: { kind: "plain-files" } })),
  fetchChatSettings: vi.fn(async () => ({ promptSuggestions: true })),
  fetchGenerationLogSettings: vi.fn(async () => ({ keepGenerationLog: true })),
  fetchSkillSettings: vi.fn(async () => ({ userSkills: false })),
  postChatSettings: vi.fn(async () => undefined),
  postClearGenerationLog: vi.fn(async () => undefined),
  postGenerationLogSettings: vi.fn(async () => undefined),
  postSkillSettings: vi.fn(async () => undefined),
}));

const api = await import("../../../web/core/apiClient.ts");
const { servicePages } = await import("../../../web/serviceSettings.ts");
const { createAiSettings } = await import("../../../web/view/aiSettings.ts");

function bound(confirmed: boolean) {
  const root = must<HTMLElement>("#settings-body", settingsMarkup().panel);
  const dialog = createDialogService();
  const confirm = vi.spyOn(dialog, "confirm").mockResolvedValue(confirmed);
  const ai = createAiSettings(() => dialog);
  const pages = servicePages({
    ai,
    dialog: () => dialog,
    contextMenu: fakeContextMenu(),
    openSettingsSubpage: vi.fn(),
    closeSettingsSubpage: vi.fn(),
    flushPendingSave: vi.fn(),
    refreshAgents: vi.fn(),
    refreshModels: vi.fn(),
  });
  const click = (id: string) => root.querySelector<HTMLButtonElement>(`#${id}`)?.click();
  return { root, confirm, click, ai, pages };
}

beforeEach(() => vi.clearAllMocks());

describe("Settings → AI Models, Suggest next prompt", () => {
  it("applies the host's choice before Settings opens and reports changes to chat", async () => {
    vi.mocked(api.fetchChatSettings).mockResolvedValueOnce({ promptSuggestions: false });
    const { root, click, ai, pages } = bound(true);
    const toggle = () => root.querySelector("#setting-prompt-suggestions")?.getAttribute("aria-checked");
    const changed = vi.fn();
    ai.promptSuggestions.subscribe(changed);
    await vi.waitFor(() => expect(changed).toHaveBeenLastCalledWith(false));
    const refresh = pages.models(root);
    expect(toggle()).toBe("false");
    expect(api.postChatSettings).not.toHaveBeenCalled();

    click("setting-prompt-suggestions");
    expect(api.postChatSettings).toHaveBeenCalledWith(true);
    expect(changed).toHaveBeenLastCalledWith(true);
    expect(toggle()).toBe("true");

    vi.mocked(api.fetchChatSettings).mockResolvedValueOnce({ promptSuggestions: false });
    await refresh();
    expect(api.fetchAgentSettings).toHaveBeenCalledOnce();
    expect(ai.promptSuggestions.get()).toBe(false);
    expect(api.fetchSkillSettings).not.toHaveBeenCalled();
    expect(api.fetchGenerationLogSettings).toHaveBeenCalledOnce();
    expect(toggle()).toBe("false");
  });
});

describe("Settings → AI Models, Log generations", () => {
  it("shows the server's setting, and saves the switch as it", async () => {
    vi.mocked(api.fetchGenerationLogSettings).mockResolvedValueOnce({ keepGenerationLog: false });
    const { root, click, pages } = bound(true);
    const toggle = () => root.querySelector("#setting-keep-generation-log")?.getAttribute("aria-checked");
    await pages.models(root)();
    expect(api.fetchProviders).toHaveBeenCalledOnce();
    expect(api.fetchAgentSettings).toHaveBeenCalledOnce();
    expect(api.fetchSkillSettings).not.toHaveBeenCalled();
    expect(toggle()).toBe("false");

    click("setting-keep-generation-log");
    expect(api.postGenerationLogSettings).toHaveBeenCalledWith(true);
    expect(toggle()).toBe("true");
  });

  it("clears this space's log only once the user confirms", async () => {
    const asked = bound(false);
    asked.pages.models(asked.root);
    asked.click("setting-clear-generation-log");
    await vi.waitFor(() => expect(asked.confirm).toHaveBeenCalledOnce());
    expect(api.postClearGenerationLog).not.toHaveBeenCalled();

    const confirmed = bound(true);
    confirmed.pages.models(confirmed.root);
    confirmed.click("setting-clear-generation-log");
    await vi.waitFor(() => expect(api.postClearGenerationLog).toHaveBeenCalledOnce());
    expect(confirmed.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Clear log", danger: true }));
  });
});

describe("Settings → Tools & Skills, Enable user skills", () => {
  it("loads the skills preference independently and saves changes", async () => {
    vi.mocked(api.fetchSkillSettings).mockResolvedValueOnce({ userSkills: true });
    const { root, click, pages } = bound(true);
    const toggle = must<HTMLButtonElement>("#setting-user-skills", root);
    await pages.tools(root)();
    expect(api.fetchMcpServers).toHaveBeenCalledOnce();
    expect(api.fetchAgentSettings).not.toHaveBeenCalled();
    expect(api.fetchChatSettings).toHaveBeenCalledOnce();
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(api.fetchGenerationLogSettings).not.toHaveBeenCalled();
    click("setting-user-skills");
    expect(api.postSkillSettings).toHaveBeenCalledWith(false);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });
});
