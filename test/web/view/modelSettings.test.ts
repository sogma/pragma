// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../web/core/apiClient.ts", () => ({
  fetchGenerationLogSettings: vi.fn(async () => ({ keepGenerationLog: true })),
  fetchSkillSettings: vi.fn(async () => ({ userSkills: false })),
  postClearGenerationLog: vi.fn(async () => undefined),
  postGenerationLogSettings: vi.fn(async () => undefined),
  postSkillSettings: vi.fn(async () => undefined),
}));

const api = await import("../../../web/core/apiClient.ts");
const { createModelSettings } = await import("../../../web/view/modelSettings.ts");

// The page's controls, as Settings → AI Models holds them.
function bound(confirmed: boolean) {
  const root = document.createElement("div");
  for (const id of ["setting-user-skills", "setting-keep-generation-log", "setting-clear-generation-log"]) {
    const button = document.createElement("button");
    button.id = id;
    root.append(button);
  }
  const confirm = vi.fn(async () => confirmed);
  const settings = createModelSettings(root, () => ({ confirm }));
  const click = (id: string) => root.querySelector<HTMLButtonElement>(`#${id}`)?.click();
  return { root, confirm, click, settings };
}

describe("Settings → AI Models, Log generations", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the server's setting, and saves the switch as it", async () => {
    vi.mocked(api.fetchGenerationLogSettings).mockResolvedValueOnce({ keepGenerationLog: false });
    const { root, click, settings } = bound(true);
    const toggle = () => root.querySelector("#setting-keep-generation-log")?.getAttribute("aria-checked");
    await settings.refresh();
    expect(toggle()).toBe("false");

    click("setting-keep-generation-log");
    expect(api.postGenerationLogSettings).toHaveBeenCalledWith(true);
    expect(toggle()).toBe("true");
  });

  it("clears this space's log only once the writer confirms", async () => {
    const asked = bound(false);
    asked.click("setting-clear-generation-log");
    await vi.waitFor(() => expect(asked.confirm).toHaveBeenCalledOnce());
    expect(api.postClearGenerationLog).not.toHaveBeenCalled();

    const confirmed = bound(true);
    confirmed.click("setting-clear-generation-log");
    await vi.waitFor(() => expect(api.postClearGenerationLog).toHaveBeenCalledOnce());
    expect(confirmed.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Clear log", danger: true }));
  });
});
