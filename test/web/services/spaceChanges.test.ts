// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceChangesResponse, ThreadReviewSummary } from "../../../src/protocol/api.ts";
import { createSpaceChanges } from "../../../web/services/spaceChanges.ts";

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
  answer = { space: "1.0" };
  readAt = "1.0";
});

afterEach(() => {
  vi.useRealTimers();
});

describe("following the space", () => {
  it("offers shared models before permission and applies approval ahead of a stale poll", async () => {
    const feed = changes();
    const onChange = vi.fn();
    feed.onViewChange(onChange);
    answer = { space: "1", agentSpace: "one", pendingAgents: ["codex"], agentModels: { codex: { models: [] } } };
    const stop = feed.followSpace(vi.fn());
    await tick(0);
    expect(feed.pendingAgents.get()).toEqual(["codex"]);
    expect(feed.chatAgents.get()).toEqual(["codex"]);
    expect(feed.flowAgents.get()).toEqual(["codex"]);
    const old = answer;
    const late = Promise.withResolvers<SpaceChangesResponse>();
    fetch.mockReturnValueOnce(late.promise);
    await tick();
    answer = { space: "2", agentSpace: "one", sandbox: "default", codex: true, flowAgents: ["codex"] };
    await feed.refreshAgents();
    expect(onChange).toHaveBeenCalledOnce();
    late.resolve(old);
    await tick(0);
    expect(onChange).toHaveBeenCalledOnce();
    expect(feed.pendingAgents.get()).toEqual([]);
    expect(feed.chatAgents.get()).toEqual(["codex"]);
    expect(feed.flowAgents.get()).toEqual(["codex"]);
    stop();
  });

  it("reports a changed global text model and effort without waiting for a tree change", async () => {
    const { textDefault, followSpace } = changes();
    const update = vi.fn();
    textDefault.subscribe(update);
    answer.textDefault = "local/text";
    const stop = followSpace(vi.fn());
    await tick(0);
    await tick();
    answer.textDefaultEffort = "high";
    await tick();
    answer.textDefault = "/acp/codex/default";
    await tick();
    answer.textDefault = null;
    await tick();
    expect(update.mock.calls).toEqual([
      [undefined],
      [{ model: "local/text", effort: null }],
      [{ model: "local/text", effort: "high" }],
      [{ model: "/acp/codex/default", effort: "high" }],
      [{ model: null, effort: "high" }],
    ]);
    stop();
  });

  it("follows Flow connections and the current approval scope independently of chat and the tree", async () => {
    const { flowAgents, agentSpace, followSpace } = changes();
    const update = vi.fn();
    flowAgents.subscribe(update);
    answer.claudeSubscription = true;
    answer.agentSpace = "one";
    const stop = followSpace(vi.fn());
    await tick(0);
    expect(flowAgents.get()).toEqual([]);
    expect(agentSpace.get()).toBe("one");
    answer.flowAgents = ["claude-subscription", "codex", "antigravity"];
    await tick();
    await tick();
    delete answer.flowAgents;
    delete answer.agentSpace;
    await tick();
    expect(update.mock.calls).toEqual([[[]], [["claude-subscription", "codex", "antigravity"]], [[]]]);
    expect(agentSpace.get()).toBeUndefined();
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
    const active = {
      thread: "thread",
      turn: "first",
      phase: "starting" as const,
      listed: 0,
      read: 0,
      staged: 0,
      written: 0,
    };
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
  it("follows the agents that need reconnecting", async () => {
    const { chatAgents, expiredAgents, followSpace } = changes();
    const update = vi.fn();
    expiredAgents.subscribe(update);
    const stop = followSpace(vi.fn());
    answer.expiredAgents = ["claude-subscription"];
    await tick(0);
    await tick();
    expect(chatAgents.get()).toEqual([]);
    delete answer.expiredAgents;
    answer.claudeSubscription = true;
    await tick();
    expect(update.mock.calls).toEqual([[[]], [["claude-subscription"]], [[]]]);
    stop();
  });

  it("offers Codex and Antigravity independently of Claude billing and keeps choices between unchanged polls", async () => {
    const { chatAgents, flowAgents, followSpace } = changes();
    const update = vi.fn();
    chatAgents.subscribe(update);
    const stop = followSpace(vi.fn());
    await tick(0);
    answer.claudeCode = true;
    answer.codex = true;
    answer.antigravity = true;
    await tick();
    const choices = chatAgents.get();
    expect(choices).toEqual(["claude-code", "codex", "antigravity"]);
    expect(flowAgents.get()).toEqual([]);
    await tick();
    fetch.mockRejectedValueOnce(new Error("offline"));
    await tick();
    expect(chatAgents.get()).toBe(choices);
    delete answer.claudeCode;
    answer.claudeSubscription = true;
    await tick();
    expect(chatAgents.get()).toEqual(["claude-subscription", "codex", "antigravity"]);
    answer.claudeCode = true;
    await tick();
    expect(chatAgents.get()).toEqual(["codex", "antigravity"]);
    delete answer.codex;
    await tick();
    expect(chatAgents.get()).toEqual(["antigravity"]);
    delete answer.antigravity;
    await tick();
    expect(chatAgents.get()).toEqual([]);
    delete answer.claudeCode;
    delete answer.claudeSubscription;
    await tick();
    expect(update).toHaveBeenCalledTimes(6);
    stop();
  });
  it("follows pending paths and recoveries without a tree change, retaining the last review while offline", async () => {
    const { reviews, followSpace } = changes();
    const changed = vi.fn();
    reviews.subscribe(changed);
    const pending: ThreadReviewSummary = {
      id: "a",
      setId: "set",
      version: 1,
      changes: [{ path: "a.md", kind: "edit" }],
      jobs: 0,
      recoveries: 0,
    };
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

    answer.reviews = [{ ...pending, setId: undefined, changes: [], recoveries: 1 }];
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
      turns: [{ thread: "thread", turn: "past", phase: "starting", listed: 0, read: 0, staged: 0, written: 0 }],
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
