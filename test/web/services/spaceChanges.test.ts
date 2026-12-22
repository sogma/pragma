// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceChangesResponse } from "../../../src/protocol/api.ts";
import { postChatDefault } from "../../../web/core/apiClient.ts";
import { createSpaceChanges } from "../../../web/services/spaceChanges.ts";

vi.mock("../../../web/core/apiClient.ts", async (original) => ({
  ...(await original<object>()),
  postChatDefault: vi.fn(),
}));

// The server's answers, set per test, and the version the space's tree was
// last read at.
let answer: SpaceChangesResponse;
let readAt: string | undefined;
const fetch = vi.fn(async (_library?: string, _files?: readonly string[], _skills?: boolean) => answer);

function changes() {
  return createSpaceChanges({ fetch, treeChanges: () => readAt });
}

// Lets the ask in flight settle, then moves the clock one interval on.
async function tick(ms = 3000): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

beforeEach(() => {
  vi.useFakeTimers();
  fetch.mockClear();
  vi.mocked(postChatDefault).mockReset().mockResolvedValue(undefined);
  answer = { space: "1.0" };
  readAt = "1.0";
});

afterEach(() => {
  vi.useRealTimers();
});

describe("following the space", () => {
  it("keeps a saved default ahead of a delayed poll and follows a later change from another window", async () => {
    const { chatDefault, followSpace } = changes();
    const space = "spc_here";
    const choice = { agent: "codex", agentModel: "test-model" } as const;
    expect(chatDefault.get()).toBeUndefined();
    answer.chatDefault = { space, choice: null };
    const stop = followSpace(vi.fn());
    await tick(0);
    const stale = Promise.withResolvers<SpaceChangesResponse>();
    fetch.mockReturnValueOnce(stale.promise);
    await tick();
    await chatDefault.set(choice);
    expect(postChatDefault).toHaveBeenCalledWith({ space, choice });
    stale.resolve(answer);
    await tick(0);
    expect(chatDefault.get()).toEqual({ space, choice });
    answer.chatDefault = { space, choice: { model: "local/text" } };
    await tick();
    expect(chatDefault.get()).toEqual(answer.chatDefault);
    stop();
  });

  it("serializes saves, retains the last success on refusal and rejects unregistered spaces", async () => {
    const { chatDefault, followSpace } = changes();
    const space = "spc_here";
    answer.chatDefault = { space, choice: null };
    const stop = followSpace(vi.fn());
    await tick(0);
    const pending = Promise.withResolvers<void>();
    vi.mocked(postChatDefault).mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error("Disconnected"));
    const first = chatDefault.set({ model: "local/text" });
    const second = chatDefault.set({ agent: "codex" });
    await tick(0);
    expect(postChatDefault).toHaveBeenCalledOnce();
    pending.resolve();
    await first;
    await expect(second).rejects.toThrow("Disconnected");
    expect(chatDefault.get()?.choice).toEqual({ model: "local/text" });
    await chatDefault.set(null);
    expect(chatDefault.get()?.choice).toBeNull();
    delete answer.chatDefault;
    await tick();
    expect(chatDefault.get()).toBeNull();
    await expect(chatDefault.set({ agent: "codex" })).rejects.toThrow("current space");
    expect(postChatDefault).toHaveBeenCalledTimes(3);
    stop();
  });

  it("leaves a different space's default alone when an earlier save finishes", async () => {
    const { chatDefault, followSpace } = changes();
    answer.chatDefault = { space: "first", choice: null };
    const stop = followSpace(vi.fn());
    await tick(0);
    const pending = Promise.withResolvers<void>();
    vi.mocked(postChatDefault).mockReturnValueOnce(pending.promise);
    const saving = chatDefault.set({ agent: "codex" });
    await tick(0);
    answer.chatDefault = { space: "second", choice: null };
    await tick();
    pending.resolve();
    await saving;
    expect(chatDefault.get()).toEqual(answer.chatDefault);
    stop();
  });

  it("follows Flow availability independently of Claude chat and the space tree", async () => {
    const { claudeFlow, followSpace } = changes();
    const update = vi.fn();
    claudeFlow.subscribe(update);
    answer.claudeSubscription = true;
    const stop = followSpace(vi.fn());
    await tick(0);
    expect(claudeFlow.get()).toBe(false);
    answer.claudeFlow = true;
    await tick();
    await tick();
    delete answer.claudeFlow;
    await tick();
    expect(update.mock.calls).toEqual([[false], [true], [false]]);
    stop();
  });

  it("updates unchanged connections when a model choice changes and clears the list on disconnect", async () => {
    const { agentModels, followSpace } = changes();
    const update = vi.fn();
    agentModels.subscribe(update);
    const models = [{ id: "one", name: "One" }];
    answer.codex = true;
    answer.agentModels = { codex: { models } };
    const stop = followSpace(vi.fn());
    await tick(0);
    expect(agentModels.get()?.codex?.models).toEqual(models);
    answer.agentModels = structuredClone(answer.agentModels);
    await tick();
    expect(update).toHaveBeenCalledTimes(2);
    answer.agentModels = { codex: { models, enabled: [] } };
    await tick();
    expect(agentModels.get()?.codex?.enabled).toEqual([]);
    delete answer.codex;
    delete answer.agentModels;
    await tick();
    expect(agentModels.get()).toBeUndefined();
    stop();
  });

  it("follows turns independently of the tree, and a failed poll never signals completion", async () => {
    const { turns, followSpace } = changes();
    const active = { chat: "thread", turn: "first", phase: "starting" as const, listed: 0, read: 0, staged: 0 };
    answer.turns = [active];
    const stop = followSpace(vi.fn());
    await tick(0);
    expect(turns.get("thread")).toEqual(active);
    fetch.mockRejectedValueOnce(new Error("offline"));
    await tick();
    expect(turns.get("thread")).toEqual(active);
    answer.turns = [];
    await tick();
    expect(turns.get("thread")).toBeUndefined();
    answer.turns = [{ ...active, turn: "second" }];
    await tick();
    expect(turns.get("thread")?.turn).toBe("second");
    delete answer.turns;
    await tick();
    expect(turns.get("thread")).toBeUndefined();
    stop();
  });
  it("offers Codex independently of Claude billing and keeps the same choices between unchanged polls", async () => {
    const { chatAgents, followSpace } = changes();
    const update = vi.fn();
    chatAgents.subscribe(update);
    const stop = followSpace(vi.fn());
    await tick(0);
    answer.claudeCode = true;
    answer.codex = true;
    await tick();
    const choices = chatAgents.get();
    expect(choices).toEqual(["claude-code", "codex"]);
    await tick();
    fetch.mockRejectedValueOnce(new Error("offline"));
    await tick();
    expect(chatAgents.get()).toBe(choices);
    delete answer.claudeCode;
    answer.claudeSubscription = true;
    await tick();
    expect(chatAgents.get()).toEqual(["claude-subscription", "codex"]);
    answer.claudeCode = true;
    await tick();
    expect(chatAgents.get()).toEqual(["codex"]);
    delete answer.codex;
    await tick();
    expect(chatAgents.get()).toEqual([]);
    delete answer.claudeCode;
    delete answer.claudeSubscription;
    await tick();
    expect(update).toHaveBeenCalledTimes(5);
    stop();
  });
  it("follows pending paths and recoveries without a tree change, retaining the last review while offline", async () => {
    const { reviews, followSpace } = changes();
    const changed = vi.fn();
    reviews.subscribe(changed);
    const pending = { id: "a", setId: "set", version: 1, paths: ["a.md"], jobs: 0, recoveries: 0 };
    answer.reviews = [pending];
    const stop = followSpace(vi.fn());
    await tick(0);
    expect(reviews.owner("a.md")).toBe("a");
    answer.reviews = [{ ...pending }];
    await tick();
    fetch.mockRejectedValueOnce(new Error("offline"));
    await tick();
    expect(changed).toHaveBeenCalledTimes(2);
    expect(reviews.thread("a")).toEqual(pending);

    answer.reviews = [{ ...pending, setId: undefined, paths: [], recoveries: 1 }];
    reviews.refresh();
    await tick(0);
    expect(reviews.owner("a.md")).toBeUndefined();
    expect(reviews.thread("a")?.recoveries).toBe(1);
    answer.reviews = undefined;
    await tick();
    expect(reviews.enabled()).toBe(false);
    expect(reviews.thread("a")).toBeUndefined();
    stop();
  });

  it("uses the same poll for the sandbox and clears it on return to the kept view", async () => {
    const following = changes();
    const render = vi.fn();
    following.sandbox.subscribe(render);
    expect(fetch).not.toHaveBeenCalled();
    answer = { space: "1.0", sandbox: "default" };
    const stop = following.followSpace(vi.fn());
    await tick(0);
    await tick();
    fetch.mockRejectedValueOnce(new Error("offline"));
    await tick();
    expect(render.mock.calls).toEqual([[undefined], ["default"]]);

    answer = { space: "1.0" };
    window.dispatchEvent(new Event("focus"));
    await tick(0);
    expect(render.mock.calls).toEqual([[undefined], ["default"], [undefined]]);
    stop();
  });

  it.each([undefined, "default"])("only switches views after the first successful poll in %s", async (sandbox) => {
    const following = changes();
    const changed = vi.fn();
    const unsubscribe = following.onViewChange(changed);
    fetch.mockRejectedValueOnce(new Error("offline"));
    answer.sandbox = sandbox;
    const stop = following.followSpace(vi.fn());
    await tick(0);
    await tick();
    answer.codex = true;
    answer.reviews = [];
    await tick();
    expect(changed).not.toHaveBeenCalled();
    answer.sandbox = "other";
    await tick();
    await tick();
    expect(changed).toHaveBeenCalledOnce();
    answer.sandbox = undefined;
    await tick();
    expect(changed).toHaveBeenCalledTimes(2);
    unsubscribe();
    answer.sandbox = "default";
    await tick();
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
  });

  it("announces a change once, when the space moves past the version its tree was read at", async () => {
    const changed = vi.fn();
    const stop = changes().followSpace(changed);
    await tick(0);
    expect(changed).not.toHaveBeenCalled();

    answer = { space: "1.1" };
    await tick();
    expect(changed).toHaveBeenCalledTimes(1);
    // Still unread: the refresh it caused hasn't landed, and it isn't asked for twice.
    await tick();
    expect(changed).toHaveBeenCalledTimes(1);

    readAt = "1.1";
    answer = { space: "1.2" };
    await tick();
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
  });

  it("says nothing before the tree has been read", async () => {
    readAt = undefined;
    answer = { space: "1.5" };
    const changed = vi.fn();
    const stop = changes().followSpace(changed);
    await tick();
    expect(changed).not.toHaveBeenCalled();
    stop();
  });

  it("retries only the failed tree refresh on reconnect even if the stamp stayed the same", async () => {
    const following = changes();
    const refresh = vi.fn();
    const graph = vi.fn();
    const stop = following.followSpace(refresh);
    const stopGraph = following.followSpace(graph);
    await tick(0);
    answer = { space: "1.1" };
    await tick();
    expect(refresh).toHaveBeenCalledOnce();
    following.retrySpace(refresh);
    fetch.mockRejectedValueOnce(new Error("offline"));
    await tick();
    window.dispatchEvent(new Event("online"));
    await tick(0);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(graph).toHaveBeenCalledOnce();
    stop();
    stopGraph();
  });

  it("stops asking once nothing is followed", async () => {
    const stop = changes().followSpace(vi.fn());
    await tick();
    const asked = fetch.mock.calls.length;
    stop();
    await tick();
    await tick();
    expect(fetch.mock.calls.length).toBe(asked);
  });

  it("asks nothing while the page is hidden, and at once when it shows again", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const changed = vi.fn();
    const stop = changes().followSpace(changed);
    await tick();
    expect(fetch).not.toHaveBeenCalled();

    visibility.mockReturnValue("visible");
    answer = { space: "1.1" };
    document.dispatchEvent(new Event("visibilitychange"));
    await tick(0);
    expect(changed).toHaveBeenCalledTimes(1);
    stop();
    visibility.mockRestore();
  });

  it("resumes on the first fresh poll, ignoring a late pre-hide response and a failed return", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const { turns, followSpace, reviews } = changes();
    const resumed = vi.fn();
    turns.onResume(resumed);
    const late = Promise.withResolvers<SpaceChangesResponse>();
    fetch.mockReturnValueOnce(late.promise).mockRejectedValueOnce(new Error("offline"));
    const stop = followSpace(vi.fn());
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await tick(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    late.resolve({
      space: "1.0",
      turns: [{ chat: "thread", turn: "past", phase: "starting", listed: 0, read: 0, staged: 0 }],
      reviews: [],
    });
    await tick(0);
    expect(resumed).not.toHaveBeenCalled();
    expect(turns.busy("thread")).toBe(false);
    expect(reviews.enabled()).toBe(false);
    await tick();
    expect(resumed).toHaveBeenCalledOnce();
    await tick();
    expect(resumed).toHaveBeenCalledOnce();
    stop();
    visibility.mockRestore();
  });
});

describe("following a library", () => {
  it("names the library, and tells once when it moves past the version its listings were read at", async () => {
    const changed = vi.fn();
    let listedAt = "4.0";
    answer = { space: "1.0", library: "4.0" };
    const stop = changes().followLibrary("footage", () => listedAt, changed);
    await tick(0);
    expect(fetch).toHaveBeenLastCalledWith("footage", [], false);
    expect(changed).not.toHaveBeenCalled();

    answer = { space: "1.0", library: "4.1" };
    await tick();
    expect(changed).toHaveBeenCalledTimes(1);
    await tick();
    expect(changed).toHaveBeenCalledTimes(1);

    listedAt = "4.1";
    await tick();
    expect(changed).toHaveBeenCalledTimes(1);
    stop();
  });

  // The race this guards: a library followed mid-interval that waited for
  // the next tick could take a change made meanwhile for its starting point.
  it("asks at once when a library starts being followed, whatever the interval", async () => {
    const following = changes();
    const stopSpace = following.followSpace(vi.fn());
    await tick(1000);
    fetch.mockClear();
    const stop = following.followLibrary("footage", () => "4.0", vi.fn());
    await tick(0);
    expect(fetch).toHaveBeenCalledWith("footage", [], false);
    stop();
    stopSpace();
  });

  it("runs an ask wanted while one is out as soon as it is back", async () => {
    let release: (value: SpaceChangesResponse) => void = () => {};
    fetch.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const following = changes();
    const stopSpace = following.followSpace(vi.fn());
    const stop = following.followLibrary("footage", () => "4.0", vi.fn());
    expect(fetch).toHaveBeenCalledTimes(1);

    release({ space: "1.0" });
    await tick(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenLastCalledWith("footage", [], false);
    stop();
    stopSpace();
  });
});

describe("following files", () => {
  it("asks about a follower's paths with the trees, and tells it what came back for them", async () => {
    const onRevisions = vi.fn();
    const stop = changes().followFiles({ paths: () => ["a.md", "lib:x/b.md", "c.md"], onRevisions });
    answer = { space: "1.0", files: { "a.md": "r1", "lib:x/b.md": null, "other.md": "r9" } };

    await tick();

    expect(fetch).toHaveBeenLastCalledWith(undefined, ["a.md", "lib:x/b.md", "c.md"], false);
    // c.md, which the server said nothing about, is left out; other.md was never asked about.
    expect(onRevisions).toHaveBeenLastCalledWith(
      new Map<string, string | null>([
        ["a.md", "r1"],
        ["lib:x/b.md", null],
      ]),
    );
    stop();
  });

  it("asks about a path two followers share once, and stops asking once neither follows", async () => {
    const following = changes();
    const stopFirst = following.followFiles({ paths: () => ["a.md"], onRevisions: vi.fn() });
    const stopSecond = following.followFiles({ paths: () => ["a.md", "b.md"], onRevisions: vi.fn() });
    await tick();
    expect(fetch).toHaveBeenLastCalledWith(undefined, ["a.md", "b.md"], false);

    stopFirst();
    stopSecond();
    const asked = fetch.mock.calls.length;
    await tick();
    expect(fetch.mock.calls.length).toBe(asked);
  });
});

describe("following the skills", () => {
  it("asks for their version only while followed, and tells once when it moves past the one read", async () => {
    const following = changes();
    const stopSpace = following.followSpace(vi.fn());
    await tick();
    expect(fetch).toHaveBeenLastCalledWith(undefined, [], false);

    let read: string | undefined = "s1";
    const changed = vi.fn();
    const stop = following.followSkills(() => read, changed);
    answer = { space: "1.0", skills: "s1" };
    await tick(0);
    expect(fetch).toHaveBeenLastCalledWith(undefined, [], true);
    expect(changed).not.toHaveBeenCalled();

    answer = { space: "1.0", skills: "s2" };
    await tick();
    expect(changed).toHaveBeenCalledTimes(1);
    await tick();
    expect(changed).toHaveBeenCalledTimes(1);

    read = "s2";
    stop();
    await tick();
    expect(fetch).toHaveBeenLastCalledWith(undefined, [], false);
    stopSpace();
  });
});
