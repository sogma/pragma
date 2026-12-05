// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFolderCrumbs, type FolderCrumb, type FolderCrumbsOptions } from "../../../web/lib/folderCrumbs.ts";

// jsdom lays nothing out: the trail's widths are faked below, and a resize is
// the test calling the observer itself, its frame coming at once.
let notify: (() => void) | undefined;
globalThis.ResizeObserver = class {
  constructor(callback: () => void) {
    notify = callback;
  }
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
  callback(0);
  return 0;
});
vi.stubGlobal("cancelAnimationFrame", () => {});

afterEach(() => {
  document.body.replaceChildren();
});

const trail = (...paths: string[]): FolderCrumb[] =>
  paths.map((path) => ({ path, name: path.slice(path.lastIndexOf("/") + 1) }));

const options = (overrides: Partial<FolderCrumbsOptions> = {}): FolderCrumbsOptions => ({
  go: () => undefined,
  goLabel: (name) => `Zoom out to ${name}`,
  ...overrides,
});

// Eight pixels a character: a crumb capped at 8em, the shown folder at its
// whole width with its icon, a separator and the "…" their own.
function laidOut(element: HTMLElement, room: () => number): void {
  const width = (child: Element): number => {
    const text = child.textContent ?? "";
    if (child.classList.contains("folder-crumb-separator")) return 12;
    if (text === "…") return 16;
    if (child.classList.contains("folder-crumb-current")) return text.length * 8 + 26;
    return Math.min(text.length * 8 + 8, 104);
  };
  Object.defineProperty(element, "clientWidth", { get: room });
  Object.defineProperty(element, "scrollWidth", {
    get: () => [...element.children].reduce((sum, child) => sum + width(child), 0),
  });
}

// What the trail shows, in order: each crumb's text, the shown folder in
// brackets, separators left out.
function shown(element: HTMLElement): string[] {
  return [...element.children]
    .filter((child) => !child.classList.contains("folder-crumb-separator"))
    .map((child) =>
      child.classList.contains("folder-crumb-current") ? `[${child.textContent}]` : (child.textContent ?? ""),
    );
}

describe("createFolderCrumbs", () => {
  it("draws each folder above as a way back, and the shown one last under its icon", () => {
    const go = vi.fn();
    const crumbs = createFolderCrumbs(options({ go }));
    crumbs.show(trail("projects", "projects/translation"), { glyph: "folder", scope: true });
    expect(shown(crumbs.element)).toEqual(["projects", "[translation]"]);
    expect(crumbs.element.querySelectorAll(".folder-crumb-separator")).toHaveLength(1);

    const above = crumbs.element.querySelector<HTMLButtonElement>(".folder-crumb");
    expect(above?.dataset.tooltip).toBe("Zoom out to projects");
    above?.click();
    expect(go).toHaveBeenCalledWith("projects");

    const icon = crumbs.element.querySelector<HTMLElement>(".folder-crumb-current [data-entry-icon]");
    expect(icon?.dataset.entryIcon).toBe("folder");
    expect(icon?.hasAttribute("data-scope")).toBe(true);
    // A name cut short shows whole on hover.
    expect(crumbs.element.querySelector<HTMLElement>(".folder-crumb-name")?.dataset.tooltipOverflow).toBe("");
  });

  it("folds the middle folders from the top down, then the top one, before the shown name gives way", () => {
    let room = 1000;
    const crumbs = createFolderCrumbs(options());
    laidOut(crumbs.element, () => room);
    const folders = trail("projects", "projects/clients", "projects/clients/north", "projects/clients/north/final");
    crumbs.show(folders, { glyph: "folder" });
    expect(shown(crumbs.element)).toEqual(["projects", "clients", "north", "[final]"]);

    room = 250;
    notify?.();
    expect(shown(crumbs.element)).toEqual(["projects", "…", "north", "[final]"]);
    room = 200;
    notify?.();
    expect(shown(crumbs.element)).toEqual(["projects", "…", "[final]"]);
    room = 100;
    notify?.();
    expect(shown(crumbs.element)).toEqual(["…", "[final]"]);
    // Nothing is left to fold: the shown name is cut short by its own style.
    room = 20;
    notify?.();
    expect(shown(crumbs.element)).toEqual(["…", "[final]"]);

    room = 1000;
    notify?.();
    expect(shown(crumbs.element)).toEqual(["projects", "clients", "north", "[final]"]);
  });

  it("takes the … to the folder just above the shown one, naming the folders it holds", () => {
    const go = vi.fn();
    let room = 180;
    const crumbs = createFolderCrumbs(options({ go }));
    laidOut(crumbs.element, () => room);
    crumbs.show(trail("projects", "projects/clients", "projects/clients/final"), { glyph: "folder" });
    const more = () =>
      [...crumbs.element.querySelectorAll<HTMLButtonElement>(".folder-crumb")].find((c) => c.textContent === "…");

    expect(shown(crumbs.element)).toEqual(["projects", "…", "[final]"]);
    expect(more()?.getAttribute("aria-label")).toBe("Zoom out to clients");
    expect(more()?.dataset.tooltip).toBe("Zoom out to clients");
    more()?.click();
    expect(go).toHaveBeenCalledWith("projects/clients");

    room = 60;
    notify?.();
    expect(shown(crumbs.element)).toEqual(["…", "[final]"]);
    expect(more()?.dataset.tooltip).toBe("Zoom out to clients\nprojects / clients");
  });

  it("keeps what it drew when shown the same trail again", () => {
    const crumbs = createFolderCrumbs(options());
    crumbs.show(trail("a", "a/b"), { glyph: "folder" });
    const first = crumbs.element.querySelector(".folder-crumb");
    crumbs.show(trail("a", "a/b"), { glyph: "folder" });
    expect(crumbs.element.querySelector(".folder-crumb")).toBe(first);
    crumbs.show(trail("a", "a/c"), { glyph: "folder" });
    expect(crumbs.element.querySelector(".folder-crumb")).not.toBe(first);
  });

  it("takes a drop into each crumb's folder, marked while one it accepts is over it", () => {
    const drop = vi.fn();
    const room = 180;
    const crumbs = createFolderCrumbs(options({ dragOver: (event) => event.preventDefault(), drop }));
    laidOut(crumbs.element, () => room);
    crumbs.show(trail("projects", "projects/clients", "projects/clients/final"), { glyph: "folder" });
    const [top, more] = crumbs.element.querySelectorAll<HTMLElement>(".folder-crumb");
    const current = crumbs.element.querySelector<HTMLElement>(".folder-crumb-current");

    top.dispatchEvent(new Event("dragover", { cancelable: true }));
    expect(top.classList.contains("drag-over")).toBe(true);
    const inside = top.appendChild(document.createElement("span"));
    top.dispatchEvent(new MouseEvent("dragleave", { relatedTarget: inside }));
    expect(top.classList.contains("drag-over")).toBe(true);
    top.dispatchEvent(new MouseEvent("dragleave", { relatedTarget: document.body }));
    expect(top.classList.contains("drag-over")).toBe(false);
    top.dispatchEvent(new Event("dragover", { cancelable: true }));
    top.dispatchEvent(new Event("drop"));
    expect(top.classList.contains("drag-over")).toBe(false);
    more.dispatchEvent(new Event("drop"));
    current?.dispatchEvent(new Event("drop"));
    expect(drop.mock.calls.map(([, path]) => path)).toEqual(["projects", "projects/clients", "projects/clients/final"]);

    const refused = createFolderCrumbs(options({ dragOver: () => undefined, drop }));
    refused.show(trail("a", "a/b"), { glyph: "folder" });
    const crumb = refused.element.querySelector<HTMLElement>(".folder-crumb");
    crumb?.dispatchEvent(new Event("dragover", { cancelable: true }));
    expect(crumb?.classList.contains("drag-over")).toBe(false);
  });
});
