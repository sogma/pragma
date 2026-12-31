// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import type { LayoutResponse } from "../../../web/core/apiClient.ts";
import { must } from "../../../web/lib/dom.ts";
import { awaitLayout } from "../../../web/view/layoutWait.ts";

const LAYOUT: LayoutResponse = {
  groups: [],
  focusedGroup: 0,
  recent: [],
  collapsedFolders: [],
  expandedFolders: [],
  foldedBookmarkGroups: [],
};

/** The wait on a page of the app's shape, driven by hand: `tell` is what the
 * read says of itself, `answer` the layout coming in. */
function setup() {
  const scrim = must<HTMLElement>("#workspace-scrim");
  let tell: (failure: string | undefined) => void = () => {};
  let answer: () => void = () => {};
  const layout = awaitLayout(scrim, (waiting) => {
    tell = waiting;
    return new Promise((resolve) => (answer = () => resolve(LAYOUT)));
  });
  return { scrim, layout, tell: (failure?: string) => tell(failure), answer: () => answer() };
}

const inert = () => [...document.querySelectorAll<HTMLElement>("*")].filter((part) => part.inert).map(({ id }) => id);

beforeEach(() => {
  document.body.innerHTML = `
    <header id="app-header"><div id="header-left"></div><div id="header-tabs"></div></header>
    <div id="workspace"><div id="workspace-scrim" hidden></div><nav id="rail"></nav><main id="editor"></main></div>`;
});

describe("awaitLayout", () => {
  it("draws and locks nothing for a layout that comes at once", async () => {
    const { scrim, layout, answer } = setup();
    expect(scrim.hidden).toBe(true);
    expect(inert()).toEqual([]);
    answer();
    await expect(layout).resolves.toBe(LAYOUT);
    expect(scrim.hidden).toBe(true);
    expect(scrim.childElementCount).toBe(0);
  });

  it("locks the page under a word about the wait, and undoes both as the layout comes", async () => {
    const { scrim, layout, tell, answer } = setup();
    tell();
    expect(scrim.hidden).toBe(false);
    expect(must('[role="status"]', scrim).textContent).toBe(
      "Still loading your tabs. Pragma is taking a while to answer.",
    );
    expect(inert()).toEqual(["header-left", "header-tabs", "rail", "editor"]);

    answer();
    await layout;
    expect(scrim.hidden).toBe(true);
    expect(scrim.childElementCount).toBe(0);
    expect(inert()).toEqual([]);
  });

  it("says why the last ask failed, reading a reason out again only when it changes", () => {
    const { scrim, tell } = setup();
    tell();
    tell("Pragma isn't answering.");
    const card = must('[role="alert"]', scrim);
    expect(card.textContent).toBe("Couldn't load your tabs. Trying again…Pragma isn't answering.");
    expect(scrim.childElementCount).toBe(1);

    tell("Pragma isn't answering.");
    expect(scrim.firstElementChild).toBe(card);

    tell("The layout can't be read.");
    expect(scrim.childElementCount).toBe(1);
    expect(must(".inline-error-message", scrim).textContent).toBe("The layout can't be read.");
  });
});
