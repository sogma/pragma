import { describe, expect, it } from "vitest";
import type { ThreadSummary } from "../../../src/protocol/api.ts";
import { createThreadList } from "../../../web/services/threadList.ts";

const summary = (id: string, scope = ""): ThreadSummary => ({ id, scope, title: id, created: 1, updated: 1 });

describe("the thread list", () => {
  it("lists a thread a turn is sent from as started until a read lists it", () => {
    const list = createThreadList(() => 42);
    list.setWorking({ thread: "new", scope: "projects/a" });
    expect(list.get().started).toEqual([{ thread: "new", scope: "projects/a", at: 42 }]);

    // A read from before the host kept it leaves it started while it works.
    list.setThreads([summary("old")]);
    expect(list.get().started.map(({ thread }) => thread)).toEqual(["new"]);

    list.setWorking(undefined);
    expect(list.get().started.map(({ thread }) => thread)).toEqual(["new"]);
    list.setThreads([summary("new", "projects/a"), summary("old")]);
    expect(list.get().started).toEqual([]);
  });

  it("drops a started thread no read lists once its turn is over", () => {
    const list = createThreadList();
    list.setWorking({ thread: "lost", scope: "" });
    list.setWorking(undefined);
    list.setThreads([]);
    expect(list.get().started).toEqual([]);
  });

  it("never lists a kept thread as started", () => {
    const list = createThreadList();
    list.setThreads([summary("kept")]);
    list.setWorking({ thread: "kept", scope: "" });
    expect(list.get().working).toEqual({ thread: "kept", scope: "" });
    expect(list.get().started).toEqual([]);
  });

  it("marks a thread unread only while another shows, and reads it once shown", () => {
    const list = createThreadList();
    list.setShowing("a");
    list.markUnread("a");
    expect(list.get().unread.size).toBe(0);

    list.markUnread("b");
    expect([...list.get().unread]).toEqual(["b"]);
    list.setShowing("b");
    expect(list.get().showing).toBe("b");
    expect(list.get().unread.size).toBe(0);
  });

  it("keeps a thread that shows folded unread until it opens", () => {
    const list = createThreadList();
    list.markUnread("a");
    list.setShowing("a", true);
    expect(list.get().showing).toBe("a");
    expect([...list.get().unread]).toEqual(["a"]);

    list.setShowing("a");
    expect(list.get().unread.size).toBe(0);
    list.setShowing("a", true);
    list.markUnread("a");
    expect([...list.get().unread]).toEqual(["a"]);
  });
});
