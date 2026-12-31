// The context panel, first in the right sidebar's Tools tab: document-scoped
// native controls that are deliberately not a toolkit, Publish/Update and, on
// a published index.md, Update Page Order. It sits above the toolkit accordion
// rather than below it, so a running toolkit's result stays against its
// buttons and never pushes Publish down.
//
// The panel renders from what it is handed, never from a remembered path, so
// a tab switch cannot leave the previous document's button behind.

import type { PublishDocumentResponse, PublishOrderResponse } from "../../src/protocol/api.ts";
import { isNamed } from "../../src/protocol/entryName.ts";
import { isPrivate } from "../../src/protocol/frontmatter.ts";
import { basenameOf } from "../../src/protocol/rootedPath.ts";
import { PublishDocumentError, postPublishOrder } from "../core/apiClient.ts";
import type { SiteRoot } from "../core/spaceTree.ts";
import { markExternalLink } from "../lib/externalLinks.ts";
import { createOutcomeLine, type OutcomeLine } from "../lib/outcomeLine.ts";
import type { FileNotices } from "../services/fileNotices.ts";

export interface ContextPanelDeps {
  element: HTMLDivElement;
  findSiteRoot(filePath: string): SiteRoot | undefined;
  /** Publishes `filePath` and folds what the server wrote back into any open
   * copy of it (services/documentPublish.ts). Rejects with a
   * PublishDocumentError carrying the message to show. */
  publish(filePath: string): Promise<PublishDocumentResponse>;
  /** Sends the order of the pages in the folder of `filePath`, an index.md,
   * to its site; the order route unless a test stands in. Rejects as
   * `publish` does. */
  publishOrder?(filePath: string): Promise<PublishOrderResponse>;
  /** The live properties of `filePath`, or undefined once it is no longer the
   * open document. Publishing is slow enough that the tab can change under
   * it, and the panel must not render a result over whatever is open now. */
  livePropertiesFor(filePath: string): Record<string, unknown> | undefined;
  // A publish's notes, counted on the file's status bar until it publishes
  // again (services/fileNotices.ts).
  notices: Pick<FileNotices, "begin" | "add">;
  /** A first publish can create its section's `index.md` on disk, and add a
   * `date` the open document's properties panel has yet to show. Called
   * after the live properties are updated. */
  onPublished(): void;
  /** Brings the Tools tab back into view: a publish can fail after the
   * user moved to another tab. */
  reveal(): void;
}

export interface ContextPanel {
  render(filePath: string | undefined, properties: Record<string, unknown> | undefined): void;
}

export function createContextPanel(deps: ContextPanelDeps): ContextPanel {
  const { element, findSiteRoot, livePropertiesFor, notices, onPublished } = deps;

  // The published URL comes only from this session's publish responses, never
  // from frontmatter: a stored `url` (older spaces still carry one) goes stale
  // when the domain changes or an ancestor moves.
  const publishedUrls = new Map<string, string>();

  // Reuses the buttons and status line in place on both outcomes. Only a
  // successful publish re-renders the panel, which is what flips the label to
  // Update and shows the new link.
  //
  // Both buttons wait while either runs: an order sent while a first publish
  // is adding a page would name a different set of pages than the site holds.
  async function publish(filePath: string, buttons: HTMLButtonElement[], status: OutcomeLine): Promise<void> {
    setDisabled(buttons, true);
    const result = await status.run(() => deps.publish(filePath));
    if (!result) {
      setDisabled(buttons, false);
      return;
    }
    notices.begin(filePath, "publish");
    for (const { level, text } of result.notes) {
      notices.add(filePath, "publish", { level, kind: "publish", label: filePath, content: text, count: 1 });
    }

    publishedUrls.set(filePath, result.url);

    // The open copy's properties already carry the new `id`, which is
    // what flips the label to Update.
    const properties = livePropertiesFor(filePath);
    if (properties) render(filePath, properties);
    onPublished();
  }

  function render(filePath: string | undefined, properties: Record<string, unknown> | undefined): void {
    element.innerHTML = "";
    element.hidden = true;
    // A note not read, or whose frontmatter doesn't parse, has no properties
    // to say whether it is private.
    if (!filePath || !properties || isPrivate(properties)) return;

    const site = findSiteRoot(filePath);
    if (!site) return;

    element.hidden = false;

    const title = document.createElement("div");
    title.className = "section-label inspector-section-title";
    title.textContent = site.siteName;
    element.appendChild(title);

    const existingId = typeof properties.id === "string" ? properties.id : undefined;
    const existingUrl = publishedUrls.get(filePath);

    const button = document.createElement("button");
    button.type = "button";
    button.className = "action-button context-panel-button";
    button.textContent = existingId ? "Update" : "Publish";

    const statusEl = document.createElement("div");
    statusEl.className = "context-panel-status";
    const status = createOutcomeLine(statusEl, {
      fallback: "Failed to publish.",
      showsMessage: (error) => error instanceof PublishDocumentError,
      reveal: deps.reveal,
    });
    if (existingUrl) {
      const link = markExternalLink(document.createElement("a"));
      link.href = existingUrl;
      link.textContent = existingUrl;
      status.show("Published: ", link);
    }

    const buttons = [button];
    if (existingId && isNamed(basenameOf(filePath), "index.md")) {
      const orderButton = document.createElement("button");
      orderButton.type = "button";
      orderButton.className = "action-button context-panel-button";
      orderButton.textContent = "Update Page Order";
      orderButton.addEventListener("click", () => void publishOrder(filePath, buttons, status));
      buttons.push(orderButton);
    }
    button.addEventListener("click", () => void publish(filePath, buttons, status));

    element.append(...buttons, statusEl);
  }

  async function publishOrder(filePath: string, buttons: HTMLButtonElement[], status: OutcomeLine): Promise<void> {
    setDisabled(buttons, true);
    await status.run(() => (deps.publishOrder ?? postPublishOrder)(filePath), {
      title: "Couldn't update the page order",
      result: ({ pages }) => [
        pages < 2
          ? "Nothing to order: fewer than two pages in this folder are published."
          : `Page order updated for ${pages} pages.`,
      ],
    });
    setDisabled(buttons, false);
  }

  return { render };
}

function setDisabled(buttons: HTMLButtonElement[], disabled: boolean): void {
  for (const button of buttons) button.disabled = disabled;
}
