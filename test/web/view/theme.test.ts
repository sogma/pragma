// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { must } from "../../../web/lib/dom.ts";
import { Emitter } from "../../../web/lib/emitter.ts";
import type { Theme } from "../../../web/services/settings.ts";
import { wireThemeControl } from "../../../web/view/theme.ts";
import { fakeContextMenu } from "../support/fakeContextMenu.ts";
import { settingsMarkup } from "../support/settingsMarkup.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("data-theme");
});

function start(pick: Theme, systemDark: boolean, bridge?: { setNativeTheme: (theme: Theme) => Promise<void> }) {
  const listeners: (() => void)[] = [];
  const query = {
    matches: systemDark,
    addEventListener: (_type: string, listener: () => void) => listeners.push(listener),
  };
  const matchMedia = vi.fn(() => query);
  vi.stubGlobal("matchMedia", matchMedia);
  const switchSystem = (dark: boolean) => {
    query.matches = dark;
    for (const listener of listeners) listener();
  };

  const theme = new Emitter<Theme>(pick);
  const contextMenu = fakeContextMenu();
  const bind = wireThemeControl(theme, contextMenu, bridge);
  const shown = () => document.documentElement.getAttribute("data-theme");
  return { theme, contextMenu, bind, shown, matchMedia, switchSystem };
}

function setup(...args: Parameters<typeof start>) {
  const wired = start(...args);
  const { panel } = settingsMarkup();
  wired.bind(panel);
  const button = must<HTMLButtonElement>("#setting-theme", panel);
  // What the picker names, and the row its menu checks.
  const named = () => button.querySelector(".picker-choice.current")?.textContent;
  const choose = (label: string) => {
    button.click();
    wired.contextMenu.pick(label);
  };
  return { ...wired, button, named, choose };
}

describe("wireThemeControl", () => {
  it("follows the OS and preference before Appearance opens, then shows the latest pick", () => {
    const bridge = { setNativeTheme: vi.fn(async (_theme: Theme) => {}) };
    const { bind, theme, switchSystem, shown } = start("system", true, bridge);
    expect(shown()).toBe("dark");
    switchSystem(false);
    expect(shown()).toBe("light");
    theme.set("dark");
    expect(shown()).toBe("dark");
    expect(bridge.setNativeTheme).toHaveBeenLastCalledWith("dark");
    bridge.setNativeTheme.mockClear();

    const { panel } = settingsMarkup();
    bind(panel);
    expect(must("#setting-theme", panel).getAttribute("aria-label")).toBe("Color scheme: Dark");
    expect(bridge.setNativeTheme).not.toHaveBeenCalled();
  });

  it("resolves System Default to the OS's mode and follows the OS as it switches", () => {
    const { button, matchMedia, switchSystem, shown, named } = setup("system", true);
    expect(matchMedia).toHaveBeenCalledWith("(prefers-color-scheme: dark)");
    expect(named()).toBe("System Default");
    expect(button.getAttribute("aria-label")).toBe("Color scheme: System Default");
    expect(shown()).toBe("dark");
    switchSystem(false);
    expect(shown()).toBe("light");
    switchSystem(true);
    expect(shown()).toBe("dark");
  });

  it.each(["light", "dark"] as const)("keeps a picked %s whatever the OS does", (pick) => {
    const { named, switchSystem, shown } = setup(pick, pick === "light");
    expect(named()).toBe(pick === "light" ? "Light" : "Dark");
    expect(shown()).toBe(pick);
    switchSystem(pick !== "light");
    expect(shown()).toBe(pick);
  });

  it("offers the three schemes in its menu, the stored one checked", () => {
    const { button, contextMenu } = setup("light", true);
    button.click();
    expect(contextMenu.labels()).toEqual(["System Default", "Light", "Dark"]);
    const context = { tab: { kind: "empty" as const }, pane: undefined };
    expect(contextMenu.rows().map((row) => row.checked?.(context, undefined))).toEqual([false, true, false]);
    expect(contextMenu.opened[0]).toMatchObject({ anchor: button, ariaLabel: "Color scheme", picker: true });
  });

  it("stores and applies a pick from the menu", () => {
    const { theme, shown, named, choose } = setup("light", true);
    choose("System Default");
    expect(theme.get()).toBe("system");
    expect(shown()).toBe("dark");
    expect(named()).toBe("System Default");
    choose("Light");
    expect(theme.get()).toBe("light");
    expect(shown()).toBe("light");
  });

  // The pick itself, so under System Default the desktop window's
  // prefers-color-scheme keeps following the OS.
  it("hands the desktop window the pick, not the scheme it resolves to", () => {
    const bridge = { setNativeTheme: vi.fn(async (_theme: Theme) => {}) };
    const { choose } = setup("system", true, bridge);
    expect(bridge.setNativeTheme).toHaveBeenLastCalledWith("system");
    choose("Light");
    expect(bridge.setNativeTheme).toHaveBeenLastCalledWith("light");
  });

  it("shows a change made outside the picker", () => {
    const { named, theme, shown } = setup("system", false);
    theme.set("dark");
    expect(named()).toBe("Dark");
    expect(shown()).toBe("dark");
  });
});
