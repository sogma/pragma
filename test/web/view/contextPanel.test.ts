// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { PublishDocumentResponse } from "../../../src/protocol/api.ts";
import { withSetupNeed } from "../../../src/protocol/setupNeed.ts";
import { PublishDocumentError } from "../../../web/core/apiClient.ts";
import { type ContextPanelDeps, createContextPanel } from "../../../web/view/contextPanel.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const RESPONSE: PublishDocumentResponse = {
  id: "doc_1",
  url: "https://site.example/post",
  pushed: "2026-09-23T10:00:00Z",
  notes: [],
  writeBacks: [],
};

function setup(
  publish: ContextPanelDeps["publish"],
  properties: Record<string, unknown> = {},
  {
    path = "blog/post.md",
    publishOrder = vi.fn(),
  }: { path?: string; publishOrder?: ContextPanelDeps["publishOrder"] } = {},
) {
  const element = document.createElement("div");
  // On the page: an outcome lands only on a line that is.
  document.body.replaceChildren(element);
  const onPublished = vi.fn();
  const notices = { begin: vi.fn(), add: vi.fn() };
  const reveal = vi.fn();
  const panel = createContextPanel({
    element,
    findSiteRoot: () => ({ siteDir: "blog", siteName: "Blog" }),
    publish,
    publishOrder,
    livePropertiesFor: () => properties,
    notices,
    onPublished,
    reveal,
  });
  panel.render(path, properties);
  return { element, panel, onPublished, notices, reveal };
}

describe("context panel publish", () => {
  it("offers nothing on a private note, nor on one whose properties can't be read, which may be private", () => {
    const { element, panel } = setup(vi.fn());
    expect(element.hidden).toBe(false);
    for (const properties of [{ visibility: "private" }, undefined]) {
      panel.render("blog/post.md", properties);
      expect(element.hidden).toBe(true);
      expect(element.childElementCount).toBe(0);
    }
  });

  // The publish folds the write-back into the open copy; the panel only
  // re-renders from it, which is what flips the label.
  it("re-renders from the open document's properties once the publish has folded its id in", async () => {
    const properties: Record<string, unknown> = {};
    const { element, onPublished } = setup(async () => {
      properties.id = "doc_1";
      return RESPONSE;
    }, properties);

    element.querySelector("button")?.click();
    await tick();

    expect(onPublished).toHaveBeenCalledOnce();
    expect(element.querySelector("button")?.textContent).toBe("Update");
    expect(element.textContent).toContain("https://site.example/post");
  });

  it("counts a publish's notes on the file's status bar, in place of the last publish's", async () => {
    const notes = [
      { level: "warn" as const, text: "cover.png is too big, so it was left out" },
      { level: "info" as const, text: "Published as a draft" },
    ];
    const { element, notices } = setup(async () => ({ ...RESPONSE, notes }));
    element.querySelector("button")?.click();
    await tick();

    expect(notices.begin).toHaveBeenCalledWith("blog/post.md", "publish");
    expect(notices.add.mock.calls).toEqual(
      notes.map(({ level, text }) => [
        "blog/post.md",
        "publish",
        { level, kind: "publish", label: "blog/post.md", content: text, count: 1 },
      ]),
    );
  });

  // A publish takes a while, and the user may have moved to another tab.
  it("shows why a publish was refused, revealing itself, and clears it when tried again", async () => {
    let attempt = 0;
    const { element, onPublished, reveal } = setup(async () => {
      if (attempt++ === 0) throw new PublishDocumentError("blog/post.md has a save conflict.");
      return new Promise<never>(() => {});
    });

    element.querySelector("button")?.click();
    await tick();

    expect(onPublished).not.toHaveBeenCalled();
    expect(element.textContent).toContain("blog/post.md has a save conflict.");
    expect(element.querySelector(".context-panel-status .inline-error")).not.toBeNull();
    expect(element.querySelector("button")?.disabled).toBe(false);
    expect(element.querySelector(".setting-link")).toBeNull();
    expect(reveal).toHaveBeenCalledTimes(1);

    element.querySelector("button")?.click();
    expect(element.textContent).not.toContain("save conflict");
  });

  it("says only that a publish failed when the error carries no message written to be shown", async () => {
    const { element } = setup(async () => {
      throw new TypeError("Cannot read properties of undefined");
    });

    element.querySelector("button")?.click();
    await tick();

    expect(element.querySelector(".context-panel-status")?.textContent).toBe("Failed to publish.");
  });

  it("links a publish refused for want of a publisher key to that publisher's settings", async () => {
    const { element } = setup(async () => {
      const refused = new PublishDocumentError('"Sogma" has no API key. Set one in Settings > Publishing.');
      throw withSetupNeed(refused, { kind: "publisherKey", publisher: "sogma" });
    });

    element.querySelector("button")?.click();
    await tick();

    expect(element.textContent).toContain('"Sogma" has no API key.');
    expect(element.querySelector(".setting-link")?.textContent).toBe("Go to Publishing settings");
  });
});

describe("context panel page order", () => {
  const never = () => new Promise<never>(() => {});
  const labels = (element: HTMLElement) => [...element.querySelectorAll("button")].map((button) => button.textContent);

  it("offers Update Page Order only on an index.md that is published", () => {
    const published = { id: "doc_1" };
    expect(labels(setup(never, published, { path: "blog/guide/index.md" }).element)).toEqual([
      "Update",
      "Update Page Order",
    ]);
    expect(labels(setup(never, published, { path: "blog/guide/Index.md" }).element)).toEqual([
      "Update",
      "Update Page Order",
    ]);
    expect(labels(setup(never, published, { path: "blog/guide/intro.md" }).element)).toEqual(["Update"]);
    expect(labels(setup(never, {}, { path: "blog/guide/index.md" }).element)).toEqual(["Publish"]);
  });

  it("sends the folder's order, holding both buttons until it is done, and says how many pages it ordered", async () => {
    let finish: (value: { pages: number }) => void = () => {};
    const publishOrder = vi.fn(() => new Promise<{ pages: number }>((resolve) => (finish = resolve)));
    const { element } = setup(never, { id: "doc_1" }, { path: "blog/guide/index.md", publishOrder });
    const [update, order] = element.querySelectorAll("button");

    order.click();
    expect(publishOrder).toHaveBeenCalledWith("blog/guide/index.md");
    expect([update.disabled, order.disabled]).toEqual([true, true]);

    finish({ pages: 3 });
    await tick();
    expect([update.disabled, order.disabled]).toEqual([false, false]);
    expect(element.querySelector(".context-panel-status")?.textContent).toBe("Page order updated for 3 pages.");
  });

  it("says there was nothing to order when fewer than two pages are published", async () => {
    const publishOrder = vi.fn(async () => ({ pages: 1 }));
    const { element } = setup(never, { id: "doc_1" }, { path: "blog/guide/index.md", publishOrder });

    element.querySelectorAll("button")[1].click();
    await tick();

    expect(element.querySelector(".context-panel-status")?.textContent).toContain("Nothing to order");
  });

  it("titles a refused order so it reads apart from a refused publish", async () => {
    const publishOrder = vi.fn(async () => {
      throw new PublishDocumentError("The site has a different set of pages in this section than this folder.");
    });
    const { element } = setup(never, { id: "doc_1" }, { path: "blog/guide/index.md", publishOrder });

    element.querySelectorAll("button")[1].click();
    await tick();

    expect(element.querySelector(".inline-error-title")?.textContent).toBe("Couldn't update the page order");
    expect(element.textContent).toContain("different set of pages");
  });
});
