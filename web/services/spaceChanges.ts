// Follows the space, the library the Libraries panel has open, the files
// open in tabs and the space's skills, for changes this window did not make:
// another program, another device, an agent. It asks on a short interval
// while the page is in view, and at once when it comes back, rather than
// holding a connection open: an ask is one small read, through any proxy.
import type { ChatDefault, SpaceChangesResponse } from "../../src/protocol/api.ts";
import { isFlowFile } from "../../src/protocol/types.ts";
import { fetchSpaceChanges, postChatDefault } from "../core/apiClient.ts";
import type { ChatAgent } from "../core/chatAgents.ts";
import * as spaceTree from "../core/spaceTree.ts";
import { Emitter } from "../lib/emitter.ts";
import { type ChatReviews, createChatReviews } from "./chatReviews.ts";
import { type ChatTurns, createChatTurns } from "./chatTurns.ts";

const ASK_EVERY_MS = 3000;

export interface SpaceChanges {
  readonly sandbox: Pick<Emitter<string | undefined>, "subscribe">;
  onViewChange(listener: () => void): () => void;
  readonly chatAgents: Pick<Emitter<readonly ChatAgent[]>, "get" | "subscribe">;
  readonly claudeFlow: Pick<Emitter<boolean>, "get" | "subscribe">;
  readonly agentModels: Pick<Emitter<SpaceChangesResponse["agentModels"]>, "get" | "subscribe">;
  /** Undefined until the first poll, null outside a registered space. */
  readonly chatDefault: {
    get(): ChatDefault | null | undefined;
    subscribe(listener: () => void): () => void;
    set(choice: ChatDefault["choice"]): Promise<void>;
  };
  readonly agentSetup: Pick<Emitter<boolean>, "get" | "subscribe">;
  readonly turns: ChatTurns;
  readonly reviews: ChatReviews;
  /** Calls `onChanged` whenever the space's version moves past the one its
   * tree was last read at. Returns the way to stop following. */
  followSpace(onChanged: () => void): () => void;
  /** A failed tree read leaves the same version eligible on the next poll. */
  retrySpace(onChanged: () => void): void;
  /** The same for library `id`, against the version `readAt` names: the one
   * the follower's own copy of the library was read at. */
  followLibrary(id: string, readAt: () => string | undefined, onChanged: () => void): () => void;
  /** Asks about `follower`'s files with every ask. */
  followFiles(follower: FileFollower): () => void;
  /** The same as `followLibrary`, for the skills in `.agents/skills/`. */
  followSkills(readAt: () => string | undefined, onChanged: () => void): () => void;
}

/** Files asked about along with the trees, by rooted path. */
export interface FileFollower {
  /** The paths to ask about, read as each ask goes out. */
  paths(): readonly string[];
  /** Each path's revision now, or null for one gone; a path the server
   * could say nothing about is left out. */
  onRevisions(revisions: ReadonlyMap<string, string | null>): void;
}

export interface SpaceChangesDeps {
  fetch: typeof fetchSpaceChanges;
  /** The version the space's current tree was read at. */
  treeChanges: () => string | undefined;
}

interface Follower {
  readAt: () => string | undefined;
  onChanged: () => void;
  // Only one notification per copy and version while a refresh is in flight.
  told?: string;
}

function tell(follower: Follower, version: string | undefined): void {
  const read = follower.readAt();
  if (read === undefined || version === undefined || version === read) return;
  const pair = `${read}\n${version}`;
  if (follower.told === pair) return;
  follower.told = pair;
  follower.onChanged();
}

export function createSpaceChanges(deps: SpaceChangesDeps): SpaceChanges {
  const sandbox = new Emitter<string | undefined>(undefined);
  const viewChanges = new Set<() => void>();
  let receivedView = false;
  const chatAgents = new Emitter<readonly ChatAgent[]>([]);
  const claudeFlow = new Emitter(false);
  const agentModels = new Emitter<SpaceChangesResponse["agentModels"]>(undefined);
  const chatDefault = new Emitter<ChatDefault | null | undefined>(undefined);
  let savedDefault = 0;
  let saving = Promise.resolve();
  function setChatDefault(choice: ChatDefault["choice"]) {
    const space = chatDefault.get()?.space;
    const save = saving.then(async () => {
      if (!space || space !== chatDefault.get()?.space) throw new Error("Reopen Settings in the current space.");
      const next = { space, choice };
      await postChatDefault(next);
      if (space !== chatDefault.get()?.space) return;
      savedDefault++;
      chatDefault.set(next);
    });
    saving = save.catch(() => undefined);
    return save;
  }
  const agentSetup = new Emitter(false);
  const turns = createChatTurns();
  const reviews = createChatReviews(() => void ask());
  const space = new Set<Follower>();
  const libraries = new Map<string, Set<Follower>>();
  const files = new Set<FileFollower>();
  const skills = new Set<Follower>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let asking: symbol | undefined;
  let askAgain = false;

  const following = () => space.size > 0 || libraries.size > 0 || files.size > 0 || skills.size > 0;

  // An ask wanted while one is out runs as soon as it is back, so a tree
  // just followed learns where it starts without waiting a whole interval.
  async function ask(): Promise<void> {
    if (asking) {
      askAgain = true;
      return;
    }
    if (!following() || document.visibilityState === "hidden") return;
    const ticket = Symbol();
    asking = ticket;
    // The panel opens one library at a time, and an ask names one.
    const [library] = libraries.keys();
    const asked = new Map([...files].map((follower) => [follower, follower.paths()] as const));
    const updateTurns = turns.beginPoll();
    const beforeSave = savedDefault;
    try {
      const versions = await deps.fetch(library, [...new Set([...asked.values()].flat())], skills.size > 0);
      if (asking !== ticket) return;
      // The first successful poll identifies the view the page opened in.
      if (versions.sandbox !== sandbox.get()) {
        sandbox.set(versions.sandbox);
        if (receivedView) for (const listener of viewChanges) listener();
      }
      receivedView = true;
      if (!!versions.agentSetup !== agentSetup.get()) agentSetup.set(!!versions.agentSetup);
      const agents: ChatAgent[] = [];
      if (versions.claudeCode && !versions.claudeSubscription) agents.push("claude-code");
      if (versions.claudeSubscription && !versions.claudeCode) agents.push("claude-subscription");
      if (versions.codex) agents.push("codex");
      const previous = chatAgents.get();
      if (agents.length !== previous.length || agents.some((agent, i) => agent !== previous[i])) chatAgents.set(agents);
      if (JSON.stringify(versions.agentModels) !== JSON.stringify(agentModels.get()))
        agentModels.set(versions.agentModels);
      if (!!versions.claudeFlow !== claudeFlow.get()) claudeFlow.set(!!versions.claudeFlow);
      // A poll already in flight when Settings saved can still carry the previous choice.
      const next = versions.chatDefault ?? null;
      if (beforeSave === savedDefault && JSON.stringify(next) !== JSON.stringify(chatDefault.get()))
        chatDefault.set(next);
      updateTurns(versions.turns);
      reviews.update(versions.reviews);
      for (const follower of space) tell(follower, versions.space);
      for (const follower of skills) tell(follower, versions.skills);
      if (library !== undefined) for (const follower of libraries.get(library) ?? []) tell(follower, versions.library);
      for (const [follower, paths] of asked) {
        if (!files.has(follower)) continue;
        const revisions = new Map<string, string | null>();
        for (const path of paths) {
          // The pane holds a pending Flow for review. Opening its executable
          // graph is refused until the user decides the thread.
          if (isFlowFile(path) && reviews.owner(path)) continue;
          const revision = versions.files?.[path];
          if (revision !== undefined) revisions.set(path, revision);
        }
        follower.onRevisions(revisions);
      }
    } catch {
      // A failed ask is the next one's to make up.
    } finally {
      if (asking === ticket) {
        asking = undefined;
        if (askAgain) {
          askAgain = false;
          void ask();
        }
      }
    }
  }

  function startOrStop(): void {
    if (following() && timer === undefined) timer = setInterval(() => void ask(), ASK_EVERY_MS);
    else if (!following() && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  function follow(followers: Set<Follower>, follower: Follower, forget: () => void): () => void {
    followers.add(follower);
    startOrStop();
    void ask();
    return () => {
      followers.delete(follower);
      if (followers.size === 0) forget();
      startOrStop();
    };
  }

  // What changed while the window was away shows as it comes back.
  const askNow = () => void ask();
  window.addEventListener("focus", askNow);
  window.addEventListener("online", askNow);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") return askNow();
    asking = undefined;
    askAgain = false;
    turns.suspend();
  });
  if (document.visibilityState === "hidden") turns.suspend();

  return {
    sandbox,
    onViewChange(listener) {
      viewChanges.add(listener);
      return () => viewChanges.delete(listener);
    },
    chatAgents,
    claudeFlow,
    agentModels,
    chatDefault: {
      get: () => chatDefault.get(),
      subscribe: (listener) => chatDefault.subscribe(listener),
      set: setChatDefault,
    },
    agentSetup,
    turns,
    reviews,
    followSpace: (onChanged) => follow(space, { readAt: deps.treeChanges, onChanged }, () => undefined),
    retrySpace(onChanged) {
      for (const follower of space) if (follower.onChanged === onChanged) follower.told = undefined;
    },
    followLibrary(id, readAt, onChanged) {
      const followers = libraries.get(id) ?? new Set<Follower>();
      libraries.set(id, followers);
      return follow(followers, { readAt, onChanged }, () => {
        if (libraries.get(id) === followers) libraries.delete(id);
      });
    },
    followSkills: (readAt, onChanged) => follow(skills, { readAt, onChanged }, () => undefined),
    followFiles(follower) {
      files.add(follower);
      startOrStop();
      return () => {
        files.delete(follower);
        startOrStop();
      };
    },
  };
}

export const spaceChanges = createSpaceChanges({ fetch: fetchSpaceChanges, treeChanges: spaceTree.treeChanges });
