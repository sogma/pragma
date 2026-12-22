import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ImageModelsResponse, ModelsResponse } from "../../../src/protocol/api.ts";
import {
  fetchImageModels,
  fetchModels,
  postDefaultEffort,
  postDefaultImageModel,
  postDefaultModel,
} from "../../../web/core/apiClient.ts";
import { Emitter } from "../../../web/lib/emitter.ts";
import { createModelLists } from "../../../web/services/modelLists.ts";

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchModels: vi.fn(),
  fetchImageModels: vi.fn(),
  postDefaultModel: vi.fn(),
  postDefaultEffort: vi.fn(),
  postDefaultImageModel: vi.fn(),
}));

const text = (...ids: string[]): ModelsResponse => ({
  models: ids.map((id) => ({ id, label: id, provider: "p", model: id })),
  providers: [{ id: "p", label: "P" }],
  defaultModel: null,
  defaultEffort: null,
});

const image: ImageModelsResponse = {
  models: [{ id: "h/soul", label: "Soul", provider: "h", model: "Soul" }],
  providers: [{ id: "h", label: "H" }],
  defaultModel: "h/soul",
  failures: [],
};

beforeEach(() => {
  vi.mocked(fetchModels).mockReset().mockResolvedValue(text("p/a"));
  vi.mocked(fetchImageModels).mockReset().mockResolvedValue(image);
  vi.mocked(postDefaultModel).mockReset().mockResolvedValue();
  vi.mocked(postDefaultEffort).mockReset().mockResolvedValue();
  vi.mocked(postDefaultImageModel).mockReset().mockResolvedValue();
});

function setup() {
  const logEntry = vi.fn();
  const lists = createModelLists({ modelConsole: { logEntry } });
  const heard = vi.fn();
  lists.subscribe(heard);
  return { lists, logEntry, heard };
}

describe("createModelLists", () => {
  it("waits for the newest listing and distinguishes a failed read from a blank default", async () => {
    const first = Promise.withResolvers<ModelsResponse>();
    vi.mocked(fetchModels).mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error("Offline"));
    const { lists } = setup();
    const ready = lists.ready("text");
    await lists.refresh();
    expect(await ready).toBe(false);
    first.resolve(text("stale"));
    expect(await lists.ready("text")).toBe(false);
    expect(lists.get("text")).toBeUndefined();
    await lists.refresh();
    expect(await lists.ready("text")).toBe(true);
    expect(lists.defaultOf("text")).toBe("");
  });

  it("refreshes a different window's default and ignores a stale poll after saving an agent", async () => {
    const textDefault = new Emitter<{ model: string | null; effort: null } | undefined>(undefined);
    const lists = createModelLists({ modelConsole: { logEntry: vi.fn() }, textDefault });
    await lists.ready("text");
    vi.mocked(fetchModels).mockResolvedValue({ ...text("p/a"), defaultModel: "p/a" });
    textDefault.set({ model: "p/a", effort: null });
    await lists.ready("text");
    expect(lists.defaultOf("text")).toBe("p/a");
    const agent = "/acp/codex/default";
    vi.mocked(fetchModels).mockResolvedValue({ ...text("p/a"), defaultModel: agent });
    await lists.setDefault("text", agent, "one");
    expect(postDefaultModel).toHaveBeenCalledWith(agent, "one");
    textDefault.set({ model: null, effort: null });
    expect(lists.defaultOf("text")).toBe(agent);
    await lists.ready("text");
    expect(lists.defaultOf("text")).toBe(agent);
  });

  it("saves quick successive choices in order even across providers", async () => {
    const pending = Promise.withResolvers<void>();
    vi.mocked(postDefaultModel).mockReturnValueOnce(pending.promise);
    const { lists } = setup();
    const first = lists.setDefault("text", "/acp/codex/default", "one");
    const second = lists.setDefault("text", "p/a");
    await Promise.resolve();
    expect(postDefaultModel).toHaveBeenCalledOnce();
    pending.resolve();
    await Promise.all([first, second]);
    expect(vi.mocked(postDefaultModel).mock.calls).toEqual([["/acp/codex/default", "one"], ["p/a"]]);
  });

  it("fetches a list once however many pickers ask, and refreshes only the lists asked for", async () => {
    const { lists, heard } = setup();
    expect(heard).toHaveBeenCalledTimes(1);
    lists.load("text");
    lists.load("text");
    await vi.waitFor(() => expect(lists.get("text")?.models.map((model) => model.id)).toEqual(["p/a"]));
    expect(fetchModels).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledTimes(2);

    vi.mocked(fetchModels).mockResolvedValue(text("p/a", "p/b"));
    await lists.refresh();
    expect(lists.get("text")?.models.map((model) => model.id)).toEqual(["p/a", "p/b"]);
    expect(fetchImageModels).not.toHaveBeenCalled();
    expect(lists.get("image")).toBeUndefined();

    lists.load("image");
    await vi.waitFor(() => expect(lists.get("image")?.defaultModel).toBe("h/soul"));
    await lists.refresh();
    expect([vi.mocked(fetchModels).mock.calls.length, vi.mocked(fetchImageModels).mock.calls.length]).toEqual([3, 2]);
  });

  it("drops a list whose fetch fails and says why in the Console", async () => {
    const { lists, logEntry } = setup();
    lists.load("text");
    await vi.waitFor(() => expect(lists.get("text")).toBeDefined());

    vi.mocked(fetchModels).mockRejectedValue(new Error("Server unreachable"));
    await lists.refresh();
    expect(lists.get("text")).toBeUndefined();
    expect(logEntry).toHaveBeenCalledWith("warn", "Models", "Couldn't load the model list", "Server unreachable");
  });

  it("never lets an older fetch land over the refresh that followed it", async () => {
    let answerFirst: (list: ModelsResponse) => void = () => {};
    vi.mocked(fetchModels).mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)));
    const { lists } = setup();
    lists.load("text");
    vi.mocked(fetchModels).mockResolvedValue(text("p/new"));
    await lists.refresh();
    answerFirst(text("p/old"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(lists.get("text")?.models.map((model) => model.id)).toEqual(["p/new"]);
  });

  it("names a saved default at once, before its list is fetched again, and none as blank", async () => {
    const { lists, heard } = setup();
    lists.load("image");
    await vi.waitFor(() => expect(lists.defaultOf("image")).toBe("h/soul"));
    heard.mockClear();

    // A listing can take seconds; the new default shows without it.
    vi.mocked(fetchImageModels).mockReturnValue(new Promise(() => {}));
    await lists.setDefault("image", "h/other");
    expect(postDefaultImageModel).toHaveBeenCalledWith("h/other");
    expect(lists.defaultOf("image")).toBe("h/other");
    expect(lists.get("image")?.models).toEqual(image.models);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(fetchImageModels).toHaveBeenCalledTimes(2);

    await lists.setDefault("image", "");
    expect(postDefaultImageModel).toHaveBeenLastCalledWith("");
    expect(lists.get("image")?.defaultModel).toBeNull();
    expect(lists.defaultOf("image")).toBe("");
  });

  it("saves the text default through its own route, and names none before its list arrives", async () => {
    const { lists } = setup();
    expect(lists.defaultOf("text")).toBe("");
    lists.load("text");
    await vi.waitFor(() => expect(lists.get("text")).toBeDefined());

    vi.mocked(fetchModels).mockReturnValue(new Promise(() => {}));
    await lists.setDefault("text", "p/a");
    expect(postDefaultModel).toHaveBeenCalledWith("p/a");
    expect(postDefaultImageModel).not.toHaveBeenCalled();
    expect(lists.defaultOf("text")).toBe("p/a");
  });

  it("leaves the list alone when the save is refused, and rejects with the server's reason", async () => {
    const { lists, heard } = setup();
    lists.load("image");
    await vi.waitFor(() => expect(lists.get("image")).toBeDefined());
    heard.mockClear();

    vi.mocked(postDefaultImageModel).mockRejectedValue(new Error('No provider "x" is configured'));
    await expect(lists.setDefault("image", "x/y")).rejects.toThrow('No provider "x" is configured');
    expect(lists.defaultOf("image")).toBe("h/soul");
    expect(heard).not.toHaveBeenCalled();
    expect(fetchImageModels).toHaveBeenCalledTimes(1);
  });

  // A slider sends a save per step.
  it("saves the text default's effort one step after another, so the host keeps the last", async () => {
    let held: ModelsResponse["defaultEffort"] = null;
    vi.mocked(fetchModels).mockImplementation(async () => ({ ...text("p/a"), defaultEffort: held }));
    let finishFirst: () => void = () => {};
    vi.mocked(postDefaultEffort)
      .mockImplementationOnce(() => new Promise((resolve) => (finishFirst = () => resolve())))
      .mockImplementation(async (effort) => {
        held = effort || null;
      });
    const { lists } = setup();
    expect(lists.defaultEffort()).toBe("");
    lists.load("text");
    await vi.waitFor(() => expect(lists.get("text")).toBeDefined());

    const first = lists.setDefaultEffort("low");
    const second = lists.setDefaultEffort("high");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(vi.mocked(postDefaultEffort).mock.calls).toEqual([["low"]]);
    finishFirst();
    await Promise.all([first, second]);
    expect(vi.mocked(postDefaultEffort).mock.calls).toEqual([["low"], ["high"]]);
    expect(lists.defaultEffort()).toBe("high");

    await lists.setDefaultEffort("");
    expect(postDefaultEffort).toHaveBeenLastCalledWith("");
    expect(lists.defaultEffort()).toBe("");
  });

  it("names the level a text call runs at: its own pick, else on the default model the default's effort", async () => {
    vi.mocked(fetchModels).mockResolvedValue({
      ...text("p/b"),
      models: [
        { id: "p/a", label: "a", provider: "p", model: "a", effortLevels: ["low", "medium", "high"] },
        { id: "p/b", label: "b", provider: "p", model: "b" },
      ],
      defaultModel: "p/a",
      defaultEffort: "xhigh",
    });
    const { lists } = setup();
    expect(lists.effortOf("", "")).toBeUndefined();
    lists.load("text");
    await vi.waitFor(() => expect(lists.get("text")).toBeDefined());

    expect(lists.effortOf("", "")).toBe("high");
    expect(lists.effortOf("", "low")).toBe("low");
    expect(lists.effortOf("p/a", "")).toBeUndefined();
    expect(lists.effortOf("p/a", "medium")).toBe("medium");
    expect(lists.effortOf("p/b", "high")).toBeUndefined();
  });

  it("never lets a fetch that read the old default land over a saved one", async () => {
    let answerFirst: (list: ImageModelsResponse) => void = () => {};
    vi.mocked(fetchImageModels).mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)));
    const { lists } = setup();
    lists.load("image");
    vi.mocked(fetchImageModels).mockResolvedValue({ ...image, defaultModel: "h/other" });
    await lists.setDefault("image", "h/other");
    await vi.waitFor(() => expect(lists.defaultOf("image")).toBe("h/other"));
    answerFirst(image);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(lists.defaultOf("image")).toBe("h/other");
  });
});
