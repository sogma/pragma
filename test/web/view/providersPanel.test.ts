// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  type DiscoverModelsResponse,
  fetchProviderSignInStatus,
  fetchProviders,
  type ProviderRow,
  type ProviderSignInStatus,
  postDeleteProvider,
  postDiscoverProviderModels,
  postProviderSignIn,
  postProviderSignOut,
  postSaveProvider,
  postSaveProviderModels,
} from "../../../web/core/apiClient.ts";
import type { ConfirmOptions, DialogService } from "../../../web/services/dialog.ts";
import { type ProvidersPanelDeps, wireProvidersPanel } from "../../../web/view/providersPanel.ts";
import { fakeContextMenu } from "../support/fakeContextMenu.ts";
import { settingsMarkup } from "../support/settingsMarkup.ts";

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchProviders: vi.fn(),
  fetchMcpServers: vi.fn(async () => ({ servers: [] })),
  postDeleteProvider: vi.fn(async () => ({})),
  postSaveProvider: vi.fn(async () => undefined),
  postDiscoverProviderModels: vi.fn(async () => ({ textModels: [], imageModels: [], videoModels: [] })),
  postSaveProviderModels: vi.fn(async () => undefined),
  postProviderSignIn: vi.fn(async () => "https://auth.openai.com/api/accounts/authorize?state=s"),
  postProviderSignOut: vi.fn(async () => ({ revoked: true })),
  fetchProviderSignInStatus: vi.fn(async () => ({ state: "pending" })),
}));

const row = (fields: Partial<ProviderRow> & Pick<ProviderRow, "id" | "label" | "kind">): ProviderRow => ({
  baseURL: "",
  textModels: [],
  imageModels: [],
  videoModels: [],
  keySource: "stored",
  ...fields,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchProviders).mockResolvedValue({
    providers: [
      row({
        id: "anthropic",
        label: "Anthropic",
        kind: "anthropic",
        vendor: "anthropic",
        textModels: ["claude-sonnet-5"],
      }),
      row({
        id: "lmstudio",
        label: "LM Studio",
        kind: "openai",
        baseURL: "http://localhost:1234/v1",
        keySource: "none",
      }),
      row({ id: "my-ollama", label: "My Ollama", kind: "openai", baseURL: "http://localhost:11434/v1" }),
    ],
    store: { kind: "plain-files", encrypted: false, available: true },
    signInAllowed: true,
  });
  document.body.replaceChildren(settingsMarkup().panel);
});

function wire(overrides: Partial<ProvidersPanelDeps> = {}) {
  const deps: ProvidersPanelDeps = {
    openSettingsSubpage: vi.fn(),
    closeSettingsSubpage: vi.fn(),
    onProvidersChanged: vi.fn(),
    dialog: () => {
      throw new Error("no dialog here");
    },
    contextMenu: fakeContextMenu(),
    agentChoices: () => [],
    ...overrides,
  };
  wireProvidersPanel(document.querySelector("#settings-body") as HTMLElement, deps)();
  return deps;
}

const rows = () => [...document.querySelectorAll<HTMLElement>("#providers-list > .settings-open-row")];
const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

describe("Settings → AI Models, provider list", () => {
  it("puts each provider's mark beside its name, its vendor's only where the server names one", async () => {
    wire();
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    const marks = rows().map((el) => el.querySelector<HTMLElement>(".providers-row-lead > .provider-mark"));
    expect(marks.map((mark) => mark?.dataset.vendor)).toEqual(["anthropic", "", ""]);
    expect(marks[0]?.getAttribute("aria-hidden")).toBe("true");
    expect(rows()[0].querySelector(".providers-row-name")?.textContent).toBe("Anthropic");
    expect(rows().map((row) => row.querySelector(".pill")?.textContent)).toEqual(["API", "Local", "Local"]);
    expect(rows()[0].querySelector(".providers-row-sub")?.textContent).toBe("1 text model");
    expect(rows()[1].querySelector(".providers-row-sub")?.textContent).toBe("No models");
    expect(rows()[2].querySelector(".providers-row-sub")?.textContent).toBe("No models");
  });

  it("shows a status only on a provider that needs the user, and warns with it", async () => {
    const listed: [Partial<ProviderRow>, string][] = [
      [{ keySource: "stored" }, "1 text model"],
      [{ keySource: "env" }, "1 text model"],
      [{ keySource: "none", kind: "openai", baseURL: "https://models.example.com/v1" }, "1 text model"],
      [{ keySource: "none" }, "API key needed · 1 text model"],
      [{ keySource: "unreadable" }, "API key unavailable · 1 text model"],
      [{ kind: "chatgpt", signIn: { state: "signed-in", planUsage: true } }, "1 text model"],
      [{ kind: "chatgpt", signIn: { state: "signed-in", planUsage: false } }, "Plan access needed · 1 text model"],
      [{ kind: "chatgpt", signIn: { state: "signed-out" } }, "Not signed in · 1 text model"],
      [{ kind: "chatgpt", signIn: { state: "pending" } }, "Signing in… · 1 text model"],
    ];
    vi.mocked(fetchProviders).mockResolvedValue({
      providers: listed.map(([fields], i) =>
        row({ id: `p${i}`, label: `Provider ${i}`, kind: "anthropic", textModels: ["m"], ...fields }),
      ),
      store: { kind: "plain-files", encrypted: false, available: true },
      signInAllowed: true,
    });
    wire();
    await vi.waitFor(() => expect(rows()).toHaveLength(listed.length));
    expect(rows().map((el) => el.querySelector(".providers-row-sub")?.textContent)).toEqual(
      listed.map(([, shown]) => shown),
    );
    // A sign-in under way asks nothing of the user, and a count is no problem.
    expect(rows().map((el) => el.querySelector(".provider-attention")?.textContent)).toEqual(
      listed.map(([, shown]) =>
        shown.includes(" · ") && !shown.startsWith("Signing in") ? shown.split(" · ")[0] : undefined,
      ),
    );
  });

  it("groups Add provider choices by connection type with Custom last", async () => {
    const menu = fakeContextMenu();
    const deps = wire({
      contextMenu: menu,
      agentChoices: () => [{ label: "Codex", pill: "ACP", group: "acp", run: vi.fn() }],
    });
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    const add = byId("providers-add");
    add.click();
    expect(menu.isOpen(add)).toBe(true);
    expect(deps.openSettingsSubpage).not.toHaveBeenCalled();
    expect(menu.rows().map(({ label, pill, group }) => [label, pill, group])).toEqual([
      ["Codex", "ACP", "acp"],
      ["ChatGPT", "Subscription", "subscription"],
      ["OpenAI", "API", "api"],
      ["Anthropic", "API", "api"],
      ["Gemini", "API", "api"],
      ["OpenRouter", "API", "api"],
      ["Vercel AI Gateway", "API", "api"],
      ["LM Studio", "Local", "local"],
      ["Ollama", "Local", "local"],
      ["Custom", undefined, "custom"],
    ]);
    menu.pick("Anthropic");
    expect(deps.openSettingsSubpage).toHaveBeenCalledWith("provider");
    expect(byId("providers-form-title").textContent).toBe("Add Anthropic");
    expect(byId("providers-form-key-row").hidden).toBe(false);
    expect(byId<HTMLInputElement>("providers-form-key").disabled).toBe(false);
    expect(byId("providers-form-sign-in-row").hidden).toBe(true);
  });

  it("refreshes agent choices after cancellation and delegates setup without saving a provider", async () => {
    const menu = fakeContextMenu();
    const setup = vi.fn();
    const choices = [{ label: "Claude Code", pill: "ACP", run: setup }];
    const deps = wire({ contextMenu: menu, agentChoices: () => choices });
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    const add = byId("providers-add");
    expect(add.getAttribute("aria-haspopup")).toBe("menu");
    add.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    expect(menu.isOpen(add)).toBe(true);
    expect(menu.labels()[0]).toBe("Claude Code");
    add.click();
    expect(add.getAttribute("aria-expanded")).toBe("false");
    expect(setup).not.toHaveBeenCalled();

    choices[0] = { label: "Codex", pill: "ACP", run: setup };
    add.click();
    expect(menu.labels()).not.toContain("Claude Code");
    menu.pick("Codex");
    expect(setup).toHaveBeenCalledOnce();
    expect(deps.openSettingsSubpage).not.toHaveBeenCalled();
    expect(postSaveProvider).not.toHaveBeenCalled();
    expect(postProviderSignIn).not.toHaveBeenCalled();
    expect(postDiscoverProviderModels).not.toHaveBeenCalled();
  });

  it("updates an open menu after the app check without reopening one the user dismissed", async () => {
    const menu = fakeContextMenu();
    const apps = [{ label: "Codex", pill: "ACP", run: vi.fn() }];
    let check = Promise.withResolvers<typeof apps>();
    wire({ contextMenu: menu, agentChoices: () => check.promise });
    const add = byId("providers-add");
    add.click();
    expect(menu.labels()[0]).toBe("Checking local apps…");
    expect(menu.labels()).toContain("Anthropic");
    check.resolve(apps);
    await check.promise;
    expect(menu.labels()[0]).toBe("Codex");
    menu.close();

    check = Promise.withResolvers<typeof apps>();
    add.click();
    menu.close();
    check.resolve(apps);
    await check.promise;
    expect(menu.isOpen()).toBe(false);
  });

  it("opens a provider's subpage from its whole row, named for it and offering Remove", async () => {
    const deps = wire();
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    expect(rows()[0].tagName).toBe("BUTTON");
    expect(rows()[0].dataset.settingsItem).toBe("anthropic");
    rows()[0].click();
    expect(deps.openSettingsSubpage).toHaveBeenCalledWith("provider");
    expect(byId("providers-form-title").textContent).toBe("Anthropic");
    expect(byId("providers-form-remove").hidden).toBe(false);
  });

  it("resets the form for a new local provider without offering Remove", async () => {
    const menu = fakeContextMenu();
    wire({ contextMenu: menu });
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    rows()[0].click();
    const key = byId<HTMLInputElement>("providers-form-key");
    key.value = "unsaved";
    byId("providers-add").click();
    menu.pick("Ollama");
    expect(byId("providers-form-title").textContent).toBe("Add Ollama");
    expect(byId("providers-form-remove").hidden).toBe(true);
    expect(key.value).toBe("");
    expect(key.disabled).toBe(true);
    expect(byId<HTMLInputElement>("providers-form-baseurl").value).toBe("http://localhost:11434/v1");
  });

  it("saves a new Custom provider under a unique id even when named for a preset", async () => {
    const menu = fakeContextMenu();
    wire({ contextMenu: menu });
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    byId("providers-add").click();
    menu.pick("Custom");
    expect(byId("providers-form-title").textContent).toBe("Add custom provider");
    const name = byId<HTMLInputElement>("providers-form-name");
    expect(name.closest<HTMLElement>(".settings-field")?.hidden).toBe(false);
    name.value = "OpenAI";
    byId<HTMLInputElement>("providers-form-baseurl").value = "https://example.org/v1";
    byId<HTMLFormElement>("providers-form").requestSubmit();
    await vi.waitFor(() => expect(byId("providers-form-title").textContent).toBe("OpenAI"));
    expect(postSaveProvider).toHaveBeenCalledWith({
      id: "openai-2",
      kind: "openai",
      label: "OpenAI",
      baseURL: "https://example.org/v1",
    });
  });

  it("removes the provider inside the confirmation, then goes back to the list", async () => {
    const confirm = vi.fn(async (options: ConfirmOptions) => {
      await options.action?.();
      return true;
    });
    const deps = wire({ dialog: () => ({ confirm }) as unknown as DialogService });
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    rows()[1].click();
    byId("providers-form-remove").click();
    await vi.waitFor(() => expect(deps.closeSettingsSubpage).toHaveBeenCalled());
    expect(confirm.mock.calls[0][0].message).toContain("“LM Studio”");
    expect(postDeleteProvider).toHaveBeenCalledWith("lmstudio");
    expect(deps.onProvidersChanged).toHaveBeenCalled();
  });

  it("stays on the subpage when the removal is declined", async () => {
    const deps = wire({ dialog: () => ({ confirm: async () => false }) as unknown as DialogService });
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    rows()[1].click();
    byId("providers-form-remove").click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(postDeleteProvider).not.toHaveBeenCalled();
    expect(deps.closeSettingsSubpage).not.toHaveBeenCalled();
  });

  it("saves a custom provider at a preset's address under its own id and name", async () => {
    wire();
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    rows()[2].click();
    expect(byId<HTMLInputElement>("providers-form-name").value).toBe("My Ollama");
    byId<HTMLFormElement>("providers-form").requestSubmit();
    await vi.waitFor(() => expect(postSaveProvider).toHaveBeenCalled());
    expect(postSaveProvider).toHaveBeenCalledWith({
      id: "my-ollama",
      kind: "openai",
      label: "My Ollama",
      baseURL: "http://localhost:11434/v1",
    });
  });
});

describe("Settings → AI Models, Set", () => {
  const line = () => byId("providers-form-message");
  const store = { kind: "plain-files", encrypted: false, available: true } as const;

  async function setOn(index: number) {
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(index));
    rows()[index].click();
    byId<HTMLFormElement>("providers-form").requestSubmit();
    await vi.waitFor(() => expect(line().hidden).toBe(false));
  }

  it("confirms a key that lists models, in green over the model lists", async () => {
    vi.mocked(postDiscoverProviderModels).mockResolvedValueOnce({
      textModels: ["claude-sonnet-5", "claude-opus-5"],
      imageModels: [],
      videoModels: [],
    });
    wire();
    await setOn(0);
    expect(line().textContent).toBe(
      "Key works. Anthropic offers 2 text models, and Pragma lists the selected ones wherever you choose a model.",
    );
    expect(line().classList.contains("inline-success")).toBe(true);
    expect(line().classList.contains("inline-error")).toBe(false);
  });

  it("says Connected for a connection with no key, and asks for a selection when none is", async () => {
    vi.mocked(fetchProviders).mockResolvedValue({
      providers: [row({ id: "lmstudio", label: "LM Studio", kind: "openai", keySource: "none" })],
      store,
      signInAllowed: true,
    });
    vi.mocked(postDiscoverProviderModels).mockResolvedValueOnce({
      textModels: ["qwen3"],
      imageModels: [],
      videoModels: [],
    });
    wire();
    await setOn(0);
    expect(line().textContent).toBe(
      "Connected. LM Studio offers 1 text model: select the ones Pragma should list wherever you choose a model.",
    );
  });

  it("lists a gateway's video models in a list of their own, counted with the rest", async () => {
    vi.mocked(fetchProviders).mockResolvedValue({
      providers: [
        row({ id: "vercel", label: "Vercel AI Gateway", kind: "vercel", videoModels: ["maker/clip-2"] }),
        row({ id: "lmstudio", label: "LM Studio", kind: "openai", baseURL: "http://localhost:1234/v1" }),
      ],
      store,
      signInAllowed: true,
    });
    vi.mocked(postDiscoverProviderModels).mockResolvedValueOnce({
      textModels: ["maker/chat-1", "maker/chat-2"],
      imageModels: ["maker/still-1"],
      videoModels: ["maker/clip-2", "maker/clip-3"],
    });
    wire();
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows()[0].querySelector(".providers-row-sub")?.textContent).toBe("1 video model");
    await setOn(0);
    expect(byId("providers-form-video-models").hidden).toBe(false);
    const pills = [...byId("providers-form-video-models-list").querySelectorAll("button")].map((pill) => [
      pill.textContent,
      pill.getAttribute("aria-pressed"),
    ]);
    expect(pills).toEqual([
      ["maker/clip-2", "true"],
      ["maker/clip-3", "false"],
    ]);
    expect(line().textContent).toBe(
      "Key works. Vercel AI Gateway offers 2 text models, 1 image model and 2 video models, and Pragma lists the selected ones wherever you choose a model.",
    );
    rows()[1].click();
    expect(byId("providers-form-video-models").hidden).toBe(true);
  });

  it("saves the selected models in the listing's order, so a late pick doesn't land last", async () => {
    vi.mocked(fetchProviders).mockResolvedValue({
      providers: [
        row({ id: "lmstudio", label: "LM Studio", kind: "openai", textModels: ["typed-model", "model-old"] }),
      ],
      store,
      signInAllowed: true,
    });
    vi.mocked(postDiscoverProviderModels).mockResolvedValueOnce({
      textModels: ["model-new", "model-mid", "model-old"],
      imageModels: [],
      videoModels: [],
    });
    wire();
    await setOn(0);
    const pill = (id: string) =>
      [...byId("providers-form-models-list").querySelectorAll("button")].find(
        (each) => each.textContent === id,
      ) as HTMLButtonElement;
    pill("model-new").click();
    expect(pill("model-new").getAttribute("aria-pressed")).toBe("true");
    expect(postSaveProviderModels).toHaveBeenLastCalledWith("lmstudio", {
      textModels: ["model-new", "model-old", "typed-model"],
    });
    pill("model-old").click();
    expect(pill("model-old").getAttribute("aria-pressed")).toBe("false");
    expect(postSaveProviderModels).toHaveBeenLastCalledWith("lmstudio", { textModels: ["model-new", "typed-model"] });
  });

  it("turns the line red when the next attempt fails", async () => {
    vi.mocked(postDiscoverProviderModels)
      .mockResolvedValueOnce({ textModels: ["claude-sonnet-5"], imageModels: [], videoModels: [] })
      .mockRejectedValueOnce(new Error('Provider "anthropic" answered 401.'));
    wire();
    await setOn(0);
    expect(line().classList.contains("inline-success")).toBe(true);
    byId("providers-form-refresh").click();
    await vi.waitFor(() => expect(line().textContent).toBe('Provider "anthropic" answered 401.'));
    expect(line().classList.contains("inline-error")).toBe(true);
    expect(line().classList.contains("inline-success")).toBe(false);
  });
});

describe("Settings → AI Models, model search", () => {
  const search = () => byId<HTMLInputElement>("providers-form-model-search");
  const pills = () => [...byId("providers-form-models-list").querySelectorAll<HTMLButtonElement>("button")];
  const shown = () => pills().flatMap((pill) => (pill.hidden ? [] : [pill.textContent]));
  const noMatch = () => byId("providers-form-models-list").nextElementSibling as HTMLElement;
  const type = (text: string) => {
    search().value = text;
    search().dispatchEvent(new Event("input"));
  };
  const enter = () => {
    const event = new KeyboardEvent("keydown", { key: "Enter", cancelable: true });
    search().dispatchEvent(event);
    return event;
  };

  // A reopened provider with one model selected: its page starts on that one alone.
  async function reopen(listing: string[] | Promise<DiscoverModelsResponse>) {
    vi.mocked(fetchProviders).mockResolvedValue({
      providers: [row({ id: "lmstudio", label: "LM Studio", kind: "openai", textModels: ["model-old"] })],
      store: { kind: "plain-files", encrypted: false, available: true },
      signInAllowed: true,
    });
    vi.mocked(postDiscoverProviderModels).mockReturnValueOnce(
      Array.isArray(listing) ? Promise.resolve({ textModels: listing, imageModels: [], videoModels: [] }) : listing,
    );
    const menu = fakeContextMenu();
    wire({ contextMenu: menu });
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    rows()[0].click();
    expect(shown()).toEqual(["model-old"]);
    return menu;
  }

  it("lists the provider's models on the first keystroke only, and hides what the text isn't part of", async () => {
    await reopen(["Model-New", "model-new-fast", "model-old"]);
    type("NEW");
    await vi.waitFor(() => expect(pills()).toHaveLength(3));
    expect(shown()).toEqual(["Model-New", "model-new-fast"]);
    type("new-f");
    expect(shown()).toEqual(["model-new-fast"]);
    expect(postDiscoverProviderModels).toHaveBeenCalledTimes(1);
  });

  it("turns on the only match, or the model the text names, in the listing's order", async () => {
    await reopen(["model-new", "model-new-fast", "model-old"]);
    type("fast");
    await vi.waitFor(() => expect(pills()).toHaveLength(3));
    enter();
    expect(postSaveProviderModels).toHaveBeenLastCalledWith("lmstudio", {
      textModels: ["model-new-fast", "model-old"],
    });
    type("model-new");
    expect(shown()).toEqual(["model-new", "model-new-fast"]);
    enter();
    expect(postSaveProviderModels).toHaveBeenLastCalledWith("lmstudio", {
      textModels: ["model-new", "model-new-fast", "model-old"],
    });
  });

  it("does nothing on Enter over several matches, and never lets Enter submit the form", async () => {
    await reopen(["model-new", "model-new-fast", "model-old"]);
    type("model");
    await vi.waitFor(() => expect(pills()).toHaveLength(3));
    expect(enter().defaultPrevented).toBe(true);
    expect(postSaveProviderModels).not.toHaveBeenCalled();
  });

  it("waits for text composition to finish before adding an ID", async () => {
    await reopen(["model-old"]);
    type("custom-model");
    await vi.waitFor(() => expect(noMatch().textContent).toContain("Press Enter"));
    search().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true }));
    expect(postSaveProviderModels).not.toHaveBeenCalled();
    enter();
    expect(postSaveProviderModels).toHaveBeenCalledWith("lmstudio", { textModels: ["model-old", "custom-model"] });
  });

  it("offers to add a text nothing matches, then adds it last, keeping the provider's list", async () => {
    await reopen(["model-new", "model-old"]);
    type("typed-model");
    await vi.waitFor(() => expect(pills()).toHaveLength(2));
    expect(shown()).toEqual([]);
    expect(byId("providers-form-models-list").hidden).toBe(true);
    expect(noMatch().hidden).toBe(false);
    expect(noMatch().textContent).toBe("No models match “typed-model”. Press Enter to add it by id.");
    enter();
    expect(postSaveProviderModels).toHaveBeenLastCalledWith("lmstudio", { textModels: ["model-old", "typed-model"] });
    expect(pills().map((pill) => pill.textContent)).toEqual(["model-new", "model-old", "typed-model"]);
    expect(shown()).toEqual(["typed-model"]);
    expect(noMatch().hidden).toBe(true);
  });

  it("adds nothing while the provider's list is still loading", async () => {
    let finish: (listing: DiscoverModelsResponse) => void = () => {};
    await reopen(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    type("model-new");
    expect(noMatch().hidden).toBe(false);
    expect(noMatch().textContent).toBe("Loading…");
    enter();
    expect(postSaveProviderModels).not.toHaveBeenCalled();
    finish({ textModels: ["model-new", "model-old"], imageModels: [], videoModels: [] });
    await vi.waitFor(() => expect(shown()).toEqual(["model-new"]));
    expect(noMatch().hidden).toBe(true);
  });

  it("starts each visit with an empty search, and a provider being added with no pills", async () => {
    const menu = await reopen(["model-new", "model-old"]);
    type("new");
    await vi.waitFor(() => expect(pills()).toHaveLength(2));
    byId("providers-add").click();
    menu.pick("OpenAI");
    expect(search().value).toBe("");
    expect(pills()).toHaveLength(0);
  });
});

// A ChatGPT plan signs in where every other provider takes a key.
describe("Settings → AI Models, ChatGPT plan", () => {
  function listChatGpt(signIn: ProviderSignInStatus, signInAllowed = true): void {
    vi.mocked(fetchProviders).mockResolvedValue({
      providers: [
        row({ id: "chatgpt", label: "ChatGPT plan", kind: "chatgpt", vendor: "chatgpt", keySource: "none", signIn }),
      ],
      store: { kind: "plain-files", encrypted: false, available: true },
      signInAllowed,
    });
  }
  const text = (id: string) => byId(id).textContent ?? "";

  it("puts Continue with ChatGPT where the key would be, and signs in in the browser", async () => {
    const menu = fakeContextMenu();
    wire({ contextMenu: menu });
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    byId("providers-add").click();
    menu.pick("ChatGPT");

    expect(text("providers-form-title")).toBe("Add ChatGPT");
    expect(byId("providers-form-key-row").hidden).toBe(true);
    expect(byId("providers-form-sign-in-row").hidden).toBe(false);
    expect(text("providers-form-account")).toBe("Not signed in");

    vi.mocked(fetchProviderSignInStatus).mockResolvedValue({
      state: "signed-in",
      email: "writer@example.com",
      planUsage: true,
    });
    vi.mocked(postDiscoverProviderModels).mockResolvedValue({
      textModels: ["gpt-6.1-sol", "gpt-6-mini"],
      imageModels: [],
      videoModels: [],
    });
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    byId("providers-form-continue").click();

    await vi.waitFor(() => expect(postProviderSignIn).toHaveBeenCalledWith("chatgpt", { planUsage: false }));
    expect(postSaveProvider).toHaveBeenCalledWith({ id: "chatgpt", kind: "chatgpt", label: "ChatGPT plan" });
    expect(open).toHaveBeenCalledWith(
      "https://auth.openai.com/api/accounts/authorize?state=s",
      "_blank",
      "noopener,noreferrer",
    );
    expect(text("providers-form-sign-in-status")).toContain("Finish signing in in your browser.");

    await vi.waitFor(() => expect(text("providers-form-account")).toBe("writer@example.com"), { timeout: 4000 });
    expect(text("providers-form-sign-in-status")).toContain("You're using your ChatGPT plan");
    expect(byId("providers-form-sign-in-status").querySelector("a")?.href).toBe("https://chatgpt.com/settings/usage");
    await vi.waitFor(() =>
      expect(postSaveProviderModels).toHaveBeenCalledWith("chatgpt", { textModels: ["gpt-6.1-sol", "gpt-6-mini"] }),
    );
    // A plan covers text only.
    expect(byId("providers-form-image-models").hidden).toBe(true);
    open.mockRestore();
  });

  it("shows the signed-in account, and says when ChatGPT didn't confirm a sign-out", async () => {
    listChatGpt({ state: "signed-in", email: "writer@example.com", planUsage: true });
    wire();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0].textContent).not.toContain("Connected");
    expect(rows()[0].textContent).not.toContain("writer@example.com");
    rows()[0].click();

    expect(text("providers-form-account")).toBe("writer@example.com");
    expect(byId("providers-form-continue").hidden).toBe(true);
    expect(byId("providers-form-sign-out").hidden).toBe(false);
    expect(text("providers-form-sign-in-status")).toContain("Manage usage");

    vi.mocked(postProviderSignOut).mockResolvedValue({ revoked: false });
    byId("providers-form-sign-out").click();
    await vi.waitFor(() => expect(text("providers-form-account")).toBe("Not signed in"));
    expect(text("providers-form-sign-in-status")).toContain("didn't confirm");
  });

  it("asks for plan use again when the user signed in without it", async () => {
    listChatGpt({ state: "signed-in", email: "writer@example.com", planUsage: false });
    wire();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    rows()[0].click();

    expect(text("providers-form-sign-in-status")).toContain("isn't allowed to use your ChatGPT plan");
    vi.spyOn(window, "open").mockReturnValue(null);
    byId("providers-form-allow-plan").click();
    await vi.waitFor(() => expect(postProviderSignIn).toHaveBeenCalledWith("chatgpt", { planUsage: true }));
  });

  it("says a failed sign-in at the top of the form, where its errors go", async () => {
    listChatGpt({ state: "signed-out", message: "The sign-in was cancelled." });
    wire();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0].querySelector(".providers-row-name")?.textContent).toBe("ChatGPT");
    expect(rows()[0].querySelector(".pill")?.textContent).toBe("Subscription");
    expect(rows()[0].querySelector(".providers-row-sub")?.textContent).toContain("Not signed in");
    rows()[0].click();

    expect(text("providers-form-message")).toBe("The sign-in was cancelled.");
    expect(byId("providers-form-message").classList.contains("inline-error")).toBe(true);
    expect(byId("providers-form-sign-in-status").hidden).toBe(true);
  });

  it("offers no sign-in on a host whose browser can't reach the sign-in's return", async () => {
    listChatGpt({ state: "signed-out" }, false);
    wire();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    rows()[0].click();

    expect(byId<HTMLButtonElement>("providers-form-continue").disabled).toBe(true);
  });
});
