import { describe, expect, it } from "vitest";
import type { ChatSummary } from "../../../src/protocol/api.ts";
import { createChatList } from "../../../web/services/chatList.ts";

const summary = (id: string, scope = ""): ChatSummary => ({ id, scope, title: id, created: 1, updated: 1 });

describe("the chat list", () => {
  it("lists a chat a turn is sent from as started until a read lists it", () => {
    const list = createChatList(() => 42);
    list.setWorking({ chat: "new", scope: "projects/a" });
    expect(list.get().started).toEqual([{ chat: "new", scope: "projects/a", at: 42 }]);

    // A read from before the host kept it leaves it started while it works.
    list.setChats([summary("old")]);
    expect(list.get().started.map(({ chat }) => chat)).toEqual(["new"]);

    list.setWorking(undefined);
    expect(list.get().started.map(({ chat }) => chat)).toEqual(["new"]);
    list.setChats([summary("new", "projects/a"), summary("old")]);
    expect(list.get().started).toEqual([]);
  });

  it("drops a started chat no read lists once its turn is over", () => {
    const list = createChatList();
    list.setWorking({ chat: "lost", scope: "" });
    list.setWorking(undefined);
    list.setChats([]);
    expect(list.get().started).toEqual([]);
  });

  it("never lists a kept chat as started", () => {
    const list = createChatList();
    list.setChats([summary("kept")]);
    list.setWorking({ chat: "kept", scope: "" });
    expect(list.get().working).toEqual({ chat: "kept", scope: "" });
    expect(list.get().started).toEqual([]);
  });

  it("marks a chat unread only while another shows, and reads it once shown", () => {
    const list = createChatList();
    list.setShowing("a");
    list.markUnread("a");
    expect(list.get().unread.size).toBe(0);

    list.markUnread("b");
    expect([...list.get().unread]).toEqual(["b"]);
    list.setShowing("b");
    expect(list.get().showing).toBe("b");
    expect(list.get().unread.size).toBe(0);
  });
});
