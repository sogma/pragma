// What the page shows while the layout it is built from is long in coming
// (services/savedLayout.ts): why, on the workspace's own lock. The controls
// under it have nothing behind them until the page is built.
import type { LayoutResponse } from "../core/apiClient.ts";
import { el } from "../lib/dom.ts";
import { createInlineError } from "../lib/inlineError.ts";
import { readSavedLayout } from "../services/savedLayout.ts";

/** Resolves with the saved layout, locking the page and saying why only once
 * the wait is long enough to notice. */
export async function awaitLayout(scrim: HTMLElement, read = readSavedLayout): Promise<LayoutResponse> {
  // The scrim swallows clicks on the workspace alone, and no keys.
  const locked = document.querySelectorAll<HTMLElement>("#app-header > *, #workspace > :not(#workspace-scrim)");
  const lock = (on: boolean) => {
    scrim.hidden = !on;
    for (const part of locked) part.inert = on;
  };
  let said: string | undefined;
  const layout = await read((failure) => {
    const text = failure ?? "Still loading your tabs. Pragma is taking a while to answer.";
    // A card drawn again would be read out again, at every retry.
    if (text === said) return;
    said = text;
    const card =
      failure === undefined
        ? el("div", "inline-notice", text)
        : createInlineError({ title: "Couldn't load your tabs. Trying again…", message: failure });
    if (failure === undefined) card.setAttribute("role", "status");
    card.classList.add("layout-wait");
    scrim.replaceChildren(card);
    lock(true);
  });
  if (said !== undefined) {
    scrim.replaceChildren();
    lock(false);
  }
  return layout;
}
