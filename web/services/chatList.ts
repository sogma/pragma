// The chats the right sidebar's chat panel knows of: the space's kept chats as
// it last read them, the one it shows, the one a reply is on its way to, and
// those a reply reached out of sight. The panel keeps it; the Threads view
// draws from it and never fetches, so the two never disagree. Both name and
// draw a chat's context, and open its menu, by what this module exports.
import type { ChatSummary } from "../../src/protocol/api.ts";
import { type EntryIcon, folderTitle, pathTitle } from "../core/paths.ts";
import { entryIconAt, rootIconAt } from "../core/spaceTree.ts";
import { Emitter } from "../lib/emitter.ts";

/** The menu a right-click on a listed chat opens. */
export const CHAT_ROW_MENU = "chat.row";

/** Each context by its folder's name, or by its path where two share one. */
export function contextNames(scopes: readonly string[]): Map<string, string> {
  const titles = scopes.map((scope) => folderTitle(scope));
  return new Map(
    scopes.map((scope, at) => [
      scope,
      titles.filter((title) => title === titles[at]).length > 1 ? pathTitle(scope) : titles[at],
    ]),
  );
}

/** A context's icon: the space's in its own colors, a library's at its root,
 * else its folder's as the tree draws it. */
export const scopeIconAt = (scope: string): EntryIcon =>
  scope === "" ? { glyph: "space-color" } : (rootIconAt(scope) ?? entryIconAt(scope, "directory"));

/** What a chat placed here from a folder gone since says of where it began. */
export const cameFrom = (folder: string) => `from ${folderTitle(folder)}`;

/** A chat by its id and the scope it was sent in. */
export interface ChatPlace {
  readonly chat: string;
  readonly scope: string;
}

export interface ChatListState {
  /** Newest first. */
  readonly chats: readonly ChatSummary[];
  /** Chats a turn was sent from that no read has listed yet, newest first:
   * the host keeps a chat once it is asked something. */
  readonly started: readonly (ChatPlace & { readonly at: number })[];
  /** The chat the right sidebar shows. */
  readonly showing: string;
  readonly working: ChatPlace | undefined;
  /** Chats a reply reached while another showed, this session. */
  readonly unread: ReadonlySet<string>;
}

export interface ChatList {
  get(): ChatListState;
  reset(): void;
  subscribe(listener: (state: ChatListState) => void): () => void;
  /** A fresh read of the kept chats. A started chat it doesn't list stays
   * only while its reply is on the way: a turn that failed before the host
   * kept it leaves no chat behind. */
  setChats(chats: readonly ChatSummary[]): void;
  /** Showing a chat reads it. */
  setShowing(chat: string): void;
  /** A turn sent from `place`, its reply on the way until `setWorking(undefined)`. */
  setWorking(place: ChatPlace | undefined): void;
  markUnread(chat: string): void;
}

export function createChatList(now: () => number = Date.now): ChatList {
  const empty: ChatListState = {
    chats: [],
    started: [],
    showing: "",
    working: undefined,
    unread: new Set(),
  };
  const state = new Emitter(empty);
  const update = (patch: Partial<ChatListState>) => state.set({ ...state.get(), ...patch });
  const kept = (chat: string) => state.get().chats.some((summary) => summary.id === chat);

  return {
    get: () => state.get(),
    reset: () => state.set(empty),
    subscribe: (listener) => state.subscribe(listener),
    setChats(chats) {
      const ids = new Set(chats.map((summary) => summary.id));
      const { started, working } = state.get();
      update({ chats, started: started.filter((place) => !ids.has(place.chat) && place.chat === working?.chat) });
    },
    setShowing(chat) {
      const { showing, unread } = state.get();
      if (chat === showing && !unread.has(chat)) return;
      update({ showing: chat, unread: new Set([...unread].filter((id) => id !== chat)) });
    },
    setWorking(place) {
      if (!place) return update({ working: undefined });
      const started = state.get().started.filter((held) => held.chat !== place.chat);
      update({
        working: place,
        started: kept(place.chat) ? started : [{ ...place, at: now() }, ...started],
      });
    },
    markUnread(chat) {
      const { showing, unread } = state.get();
      if (chat === showing || unread.has(chat)) return;
      update({ unread: new Set([...unread, chat]) });
    },
  };
}

/** The app's own list, unless a test hands in another. */
export const chatList = createChatList();
