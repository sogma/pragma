// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { ContextPicksRequestBody, ContextPicksResponse } from "../../../src/protocol/api.ts";
import { NO_GUIDES } from "../../../web/lib/videoGuides.ts";
import { NO_LOOK } from "../../../web/lib/videoLut.ts";
import {
  contextCanvasMode,
  contextCardMode,
  contextChatModel,
  contextGalleryLayout,
  contextView,
} from "../../../web/services/contextPicks.ts";

// The server's side, answered by hand: each context's read, and each change
// sent, which lands when released.
const api = vi.hoisted(() => ({
  reads: [] as string[],
  answer: new Map<string, (kept: ContextPicksResponse) => void>(),
  sent: [] as ContextPicksRequestBody[],
  release: [] as (() => void)[],
}));

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../web/core/apiClient.ts")>()),
  fetchContextPicks: (context: string) => {
    api.reads.push(context);
    return new Promise<ContextPicksResponse>((resolve) => api.answer.set(context, resolve));
  },
  postContextPicks: (change: ContextPicksRequestBody) => {
    api.sent.push(change);
    return new Promise<void>((resolve) => api.release.push(resolve));
  },
}));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const NO_CHAT = { galleryLayout: null, canvasMode: null, chatModel: null, chatEffort: null };

// Each test asks for contexts of its own: the pairs live for the session.
describe("each context's guides and look", () => {
  it("are read from the server once, shared by every surface seen in the context, none until then", async () => {
    const view = contextView("reads");
    expect(contextView("reads")).toBe(view);
    expect(api.reads.filter((context) => context === "reads")).toHaveLength(1);
    expect([view.guides.get(), view.look.get()]).toEqual([NO_GUIDES, NO_LOOK]);

    api.answer.get("reads")?.({
      guides: { frames: ["2.39"], protection: 0.07 },
      look: { lut: "panchromatic", on: true },
      cardMode: null,
      ...NO_CHAT,
    });
    await settle();
    expect(view.guides.get()).toEqual({ ...NO_GUIDES, frames: ["2.39"], protection: 0.07 });
    expect(view.look.get()).toEqual({ lut: "panchromatic", on: true });
  });

  it("read as none where the server keeps none or what it keeps is unknown", async () => {
    const view = contextView("unknown");
    api.answer.get("unknown")?.({ guides: null, look: { lut: "sepia", on: true }, cardMode: null, ...NO_CHAT });
    await settle();
    expect([view.guides.get(), view.look.get()]).toEqual([NO_GUIDES, NO_LOOK]);
  });

  it("keep a pick made while the read loads, and send each pick for its own context", async () => {
    const view = contextView("picked");
    view.guides.set({ ...NO_GUIDES, title: true });
    api.answer.get("picked")?.({
      guides: { frames: ["9:16"] },
      look: { lut: "panchromatic", on: true },
      cardMode: null,
      ...NO_CHAT,
    });
    await settle();
    expect(view.guides.get()).toEqual({ ...NO_GUIDES, title: true });
    // The look wasn't picked, so the read brings it.
    expect(view.look.get()).toEqual({ lut: "panchromatic", on: true });
    expect(api.sent.at(-1)).toEqual({ context: "picked", guides: { ...NO_GUIDES, title: true } });
    // Another context's are their own.
    expect(contextView("elsewhere").guides.get()).toEqual(NO_GUIDES);
  });

  it("send a run of picks in order, only the latest once one is on its way", async () => {
    const view = contextView("run");
    api.sent.length = 0;
    api.release.length = 0;
    for (const protection of [0.01, 0.02, 0.03]) view.guides.set({ ...NO_GUIDES, protection });
    expect(api.sent.map((change) => (change.guides as { protection: number }).protection)).toEqual([0.01]);
    api.release[0]();
    await settle();
    expect(api.sent.map((change) => (change.guides as { protection: number }).protection)).toEqual([0.01, 0.03]);
    expect(view.guides.get().protection).toBe(0.03);
  });

  it("try a look in one context without touching another's, and drop the try with a pick", () => {
    const tried = contextView("tried").look;
    const other = contextView("untried").look;
    tried.tryLook("orthochromatic");
    expect([tried.get(), tried.trying?.()]).toEqual([{ lut: "orthochromatic", on: true }, true]);
    expect([other.get(), other.trying?.()]).toEqual([NO_LOOK, false]);

    tried.set({ lut: "panchromatic", on: true });
    expect([tried.get(), tried.trying?.(), tried.kept?.()]).toEqual([
      { lut: "panchromatic", on: true },
      false,
      { lut: "panchromatic", on: true },
    ]);
  });

  it("try no look over the kept one, which shows again as the try ends", () => {
    const look = contextView("plain").look;
    look.set({ lut: "panchromatic", on: true });
    const heard: unknown[] = [];
    look.subscribe((shown) => heard.push(shown));
    heard.length = 0;

    look.tryLook(null);
    expect([look.get(), look.trying?.(), look.kept?.()]).toEqual([NO_LOOK, true, { lut: "panchromatic", on: true }]);
    look.endTry();
    expect([look.get(), look.trying?.()]).toEqual([{ lut: "panchromatic", on: true }, false]);
    expect(heard).toEqual([NO_LOOK, { lut: "panchromatic", on: true }]);
    // Nothing tried, ending tells no one.
    look.endTry();
    expect(heard).toHaveLength(2);
  });
});

describe("each context's card mode", () => {
  it("comes with the context's read, none until a card is switched, and is sent for its own context", async () => {
    const mode = contextCardMode("cards");
    expect(contextCardMode("cards")).toBe(mode);
    expect(contextView("cards").guides.get()).toEqual(NO_GUIDES);
    expect(api.reads.filter((context) => context === "cards")).toHaveLength(1);
    expect(mode.get()).toBeUndefined();

    api.answer.get("cards")?.({ guides: null, look: null, cardMode: "edit", ...NO_CHAT });
    await settle();
    expect(mode.get()).toBe("edit");
    mode.set("read");
    expect(api.sent.at(-1)).toEqual({ context: "cards", cardMode: "read" });
    expect(contextCardMode("other cards").get()).toBeUndefined();
  });

  it("reads as none where what the server keeps is no mode", async () => {
    const mode = contextCardMode("odd cards");
    api.answer.get("odd cards")?.({ guides: null, look: null, cardMode: "design" as "read", ...NO_CHAT });
    await settle();
    expect(mode.get()).toBeUndefined();
  });
});

describe("each context's gallery layout", () => {
  it("comes with the context's read, none until one is picked, and is sent for its own context", async () => {
    const gallery = contextGalleryLayout("gallery");
    expect(contextGalleryLayout("gallery")).toBe(gallery);
    expect(api.reads.filter((context) => context === "gallery")).toHaveLength(1);
    expect(gallery.layout.get()).toBeUndefined();
    let read = false;
    void gallery.read.then(() => {
      read = true;
    });
    await settle();
    expect(read).toBe(false);

    api.answer.get("gallery")?.({ guides: null, look: null, cardMode: null, ...NO_CHAT, galleryLayout: "cards" });
    await settle();
    expect([read, gallery.layout.get()]).toEqual([true, "cards"]);
    gallery.layout.set("tiles-large");
    expect(api.sent.at(-1)).toEqual({ context: "gallery", galleryLayout: "tiles-large" });
    expect(contextGalleryLayout("other gallery").layout.get()).toBeUndefined();
  });

  it("reads as none where what the server keeps is no layout", async () => {
    const gallery = contextGalleryLayout("odd gallery");
    api.answer.get("odd gallery")?.({
      guides: null,
      look: null,
      cardMode: null,
      ...NO_CHAT,
      galleryLayout: "tiles" as "cards",
    });
    await gallery.read;
    expect(gallery.layout.get()).toBeUndefined();
  });
});

describe("each context's canvas mode", () => {
  it("comes with the context's read, undefined where none was kept, and sends only the mode", async () => {
    const canvas = contextCanvasMode("canvas");
    expect(canvas.mode.get()).toBeUndefined();
    api.answer.get("canvas")?.({ guides: null, look: null, cardMode: null, ...NO_CHAT, canvasMode: "infinite" });
    await canvas.read;
    expect(canvas.mode.get()).toBe("infinite");
    canvas.mode.set("fixed");
    expect(api.sent.at(-1)).toEqual({ context: "canvas", canvasMode: "fixed" });
    expect(contextCanvasMode("other canvas").mode.get()).toBeUndefined();
  });

  it("reads as none where what the server keeps is no mode", async () => {
    const canvas = contextCanvasMode("odd canvas");
    api.answer.get("odd canvas")?.({
      guides: null,
      look: null,
      cardMode: null,
      ...NO_CHAT,
      canvasMode: "endless" as "infinite",
    });
    await canvas.read;
    expect(canvas.mode.get()).toBeUndefined();
  });
});

describe("each context's chat model", () => {
  it("comes with the context's read, blank where none was kept, and sends only the field picked", async () => {
    const chat = contextChatModel("chat");
    expect(api.reads.filter((context) => context === "chat")).toHaveLength(1);
    expect(chat.state.get()).toBe("loading");
    expect([chat.model.get(), chat.effort.get()]).toEqual(["", ""]);
    // An effort picked while the read loads stands; the model it brings shows.
    chat.effort.set("low");
    api.answer.get("chat")?.({
      guides: null,
      look: null,
      cardMode: null,
      galleryLayout: null,
      canvasMode: null,
      chatModel: "lmstudio/qwen/q",
      chatEffort: "high",
    });
    await settle();
    expect(chat.state.get()).toBe("ready");
    expect([chat.model.get(), chat.effort.get()]).toEqual(["lmstudio/qwen/q", "low"]);
    expect(api.sent.at(-1)).toEqual({ context: "chat", chatEffort: "low" });

    chat.model.set("");
    expect(api.sent.at(-1)).toEqual({ context: "chat", chatModel: "" });
    expect(contextChatModel("other thread").model.get()).toBe("");
  });

  it("sends an effort that is no level as the model's own", () => {
    const chat = contextChatModel("odd chat");
    chat.effort.set("max");
    expect(api.sent.at(-1)).toEqual({ context: "odd chat", chatEffort: "" });
  });
});
