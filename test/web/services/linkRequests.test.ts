// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LinkRequest } from "../../../src/protocol/api.ts";
import { setLinkSpaces } from "../../../web/core/pragmaLinks.ts";
import { openExternalLink } from "../../../web/lib/externalLinks.ts";
import { takeLinkRequests } from "../../../web/services/linkRequests.ts";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// The main process's side: what each take hands over, in turn, and the word
// that another link has come.
function bridgeHolding(...requests: (LinkRequest | null)[]) {
  let waiting: (() => void) | undefined;
  const bridge = {
    takeLink: vi.fn(async () => requests.shift() ?? null),
    onLinkWaiting: vi.fn((callback: () => void) => {
      waiting = callback;
      return () => {
        waiting = undefined;
      };
    }),
  };
  return { bridge, tellWaiting: () => waiting?.() };
}

function setup(...requests: (LinkRequest | null)[]) {
  const { bridge, tellWaiting } = bridgeHolding(...requests);
  const deps = { tabs: { openSpacePath: vi.fn(async () => undefined) }, switchSpace: vi.fn(), notify: vi.fn() };
  const taking = takeLinkRequests(bridge, deps);
  return { bridge, tellWaiting, deps, taking };
}

describe("taking what a Pragma link asks of the window", () => {
  it("sends desktop space changes through the same save guard as the switcher", async () => {
    const { deps } = setup({ switchSpace: "/spaces/new" });
    await settle();
    expect(deps.switchSpace).toHaveBeenCalledWith("/spaces/new");
    expect(deps.tabs.openSpacePath).not.toHaveBeenCalled();
  });

  it("takes a waiting link as the window comes up, opening its file beside the current tab", async () => {
    const { deps } = setup({ open: { path: "projects/a.md", folder: false } });
    await settle();
    expect(deps.tabs.openSpacePath).toHaveBeenCalledWith("projects/a.md", { place: "tab" });
  });

  it("opens a folder as its folder, and asks nothing more for the space itself", async () => {
    const { deps, tellWaiting } = setup(
      { open: { path: "lib:refs/Lina", folder: true } },
      { open: { path: "", folder: true } },
    );
    await settle();
    expect(deps.tabs.openSpacePath).toHaveBeenCalledWith("lib:refs/Lina/", { place: "tab" });
    tellWaiting();
    await settle();
    expect(deps.tabs.openSpacePath).toHaveBeenCalledTimes(1);
  });

  it("says why a refused link opens nothing", async () => {
    const { deps } = setup({ refusal: 'No space named "Elsewhere" on this computer' });
    await settle();
    expect(deps.notify).toHaveBeenCalledWith('No space named "Elsewhere" on this computer');
    expect(deps.tabs.openSpacePath).not.toHaveBeenCalled();
  });

  // A link that comes while the window shows is word to take again.
  it("takes again whenever another link has come, and stops when disposed", async () => {
    const { bridge, deps, tellWaiting, taking } = setup(null, { open: { path: "b.md", folder: false } });
    await settle();
    expect(deps.tabs.openSpacePath).not.toHaveBeenCalled();
    tellWaiting();
    await settle();
    expect(deps.tabs.openSpacePath).toHaveBeenCalledWith("b.md", { place: "tab" });
    taking.dispose();
    tellWaiting();
    expect(bridge.takeLink).toHaveBeenCalledTimes(2);
  });

  it("does nothing when the take fails", async () => {
    const deps = { tabs: { openSpacePath: vi.fn(async () => undefined) }, switchSpace: vi.fn(), notify: vi.fn() };
    const failing = {
      takeLink: vi.fn(async (): Promise<LinkRequest | null> => Promise.reject(new Error("gone"))),
      onLinkWaiting: vi.fn(() => () => undefined),
    };
    takeLinkRequests(failing, deps);
    await settle();
    expect(failing.takeLink).toHaveBeenCalledOnce();
    expect(deps.tabs.openSpacePath).not.toHaveBeenCalled();
    expect(deps.notify).not.toHaveBeenCalled();
  });
});

describe("opening a Pragma link in the browser", () => {
  const current = { id: "spc_1", label: "My Notes", name: "notes", path: "/notes" };
  const deps = { tabs: { openSpacePath: vi.fn(async () => undefined) }, switchSpace: vi.fn(), notify: vi.fn() };

  afterEach(() => {
    document.body.replaceChildren();
    history.replaceState(null, "", "/");
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  function browser() {
    setLinkSpaces({ current, spaces: [current], recent: [] });
    return takeLinkRequests(undefined, deps);
  }

  function follow(href: string, middle = false) {
    const link = document.createElement("a");
    link.href = href;
    const label = document.createElement("strong");
    link.append(label);
    document.body.append(link);
    const click = new MouseEvent(middle ? "auxclick" : "click", {
      bubbles: true,
      cancelable: true,
      button: middle ? 1 : 0,
    });
    label.dispatchEvent(click);
    return click.defaultPrevented;
  }

  it("opens a browser bookmark on startup and follows later address changes until disposed", () => {
    history.replaceState(null, "", "/#/My%20Notes/Plan%20%231%20%25.md");
    const taking = browser();
    expect(deps.tabs.openSpacePath).toHaveBeenCalledWith("Plan #1 %.md", { place: "tab" });
    const visit = (hash: string) => {
      history.replaceState(null, "", hash);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    };
    visit("#/notes/lib:refs/Some%20folder/");
    expect(deps.tabs.openSpacePath).toHaveBeenLastCalledWith("lib:refs/Some folder/", { place: "tab" });
    visit("#heading");
    expect(deps.notify).not.toHaveBeenCalled();
    visit("#/Elsewhere/Plan.md");
    visit("#/notes/a/%2e%2e/b.md");
    expect(deps.notify).toHaveBeenCalledTimes(2);
    expect(deps.switchSpace).not.toHaveBeenCalled();
    taking.dispose();
    visit("#/notes/c.md");
    expect(deps.tabs.openSpacePath).toHaveBeenCalledTimes(2);
  });

  it("only handles browser URLs under this origin's share prefix", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const taking = browser();
    expect(follow(`${location.origin}/#/My%20Notes/One.md`)).toBe(true);
    openExternalLink(`${location.origin}/#/notes/Two.md`);
    expect(deps.tabs.openSpacePath.mock.calls).toEqual([
      ["One.md", { place: "tab" }],
      ["Two.md", { place: "tab" }],
    ]);
    openExternalLink("https://elsewhere.lan/#/notes/Two.md");
    openExternalLink(`${location.origin}/other/#/notes/Two.md`);
    expect(open).toHaveBeenCalledTimes(2);
    taking.dispose();
  });

  it("opens rendered and editor links in Pragma tabs, including library folders", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const taking = browser();
    expect(follow("pragma://My%20Notes/Some%20File.md")).toBe(true);
    expect(follow("pragma://notes/lib:refs/Plans/", true)).toBe(true);
    openExternalLink("PRAGMA://spc_1/b.md");
    expect(follow("pragma://notes")).toBe(true);
    expect(deps.tabs.openSpacePath.mock.calls).toEqual([
      ["Some File.md", { place: "tab" }],
      ["lib:refs/Plans/", { place: "tab" }],
      ["b.md", { place: "tab" }],
    ]);
    expect(open).not.toHaveBeenCalled();
    taking.dispose();
    openExternalLink("pragma://notes/b.md");
    expect(open).toHaveBeenCalledOnce();
  });

  it("refuses a different space or a malformed raw URL without handing it to the system", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const taking = browser();
    openExternalLink("pragma://Elsewhere/a.md");
    expect(deps.notify).toHaveBeenCalledWith('Space "Elsewhere" is unavailable here.');
    expect(follow("pragma://notes/a/%2e%2e/b.md")).toBe(true);
    expect(deps.notify).toHaveBeenCalledTimes(2);
    expect(deps.tabs.openSpacePath).not.toHaveBeenCalled();
    expect(deps.switchSpace).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    taking.dispose();
  });
});
