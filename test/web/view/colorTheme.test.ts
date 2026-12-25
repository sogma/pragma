// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { must } from "../../../web/lib/dom.ts";
import { Emitter } from "../../../web/lib/emitter.ts";
import { type ColorTheme, parseColorTheme } from "../../../web/services/settings.ts";
import { wireColorThemeControl } from "../../../web/view/colorTheme.ts";
import { settingsMarkup } from "../support/settingsMarkup.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("data-color-theme");
  localStorage.clear();
});

const shown = () => document.documentElement.getAttribute("data-color-theme");

function start(pick: ColorTheme) {
  const colorTheme = new Emitter<ColorTheme>(pick);
  const openSettingsSubpage = vi.fn();
  const bind = wireColorThemeControl(colorTheme, { openSettingsSubpage });
  return { colorTheme, openSettingsSubpage, bind };
}

function setup(pick: ColorTheme) {
  const wired = start(pick);
  const { panel } = settingsMarkup();
  wired.bind(panel);
  const row = must<HTMLButtonElement>("#setting-color-theme", panel);
  const tiles = () => [...panel.querySelectorAll<HTMLButtonElement>(".theme-tile")];
  const tile = (name: string) => {
    const found = tiles().find((button) => button.querySelector(".theme-tile-name")?.textContent === name);
    if (!found) throw new Error(`no tile named ${name}`);
    return found;
  };
  const pressed = () => tiles().filter((button) => button.getAttribute("aria-pressed") === "true");
  const named = () => must("#setting-color-theme-value", row).textContent;
  return { ...wired, row, tiles, tile, pressed, named };
}

describe("wireColorThemeControl", () => {
  it("applies changes before Appearance opens and selects the latest theme on first open", () => {
    const { bind, colorTheme } = start("paper");
    expect(shown()).toBe("paper");
    colorTheme.set("focus");
    expect(shown()).toBe("focus");
    const { panel } = settingsMarkup();
    bind(panel);
    expect(must("#setting-color-theme-value", panel).textContent).toBe("Focus");
    expect(must('.theme-tile[aria-pressed="true"] .theme-tile-name', panel).textContent).toBe("Focus");
  });

  it("shows the stored theme on the root, the row and its tile", () => {
    const { tile, pressed, named } = setup("focus");
    expect(shown()).toBe("focus");
    expect(named()).toBe("Focus");
    expect(pressed()).toEqual([tile("Focus")]);
  });

  it("puts a picked tile's theme on the root and keeps it", () => {
    const { colorTheme, tile, pressed, named } = setup("default");
    expect(shown()).toBe("default");
    tile("Focus").click();
    expect(colorTheme.get()).toBe("focus");
    expect(shown()).toBe("focus");
    expect(named()).toBe("Focus");
    tile("Default").click();
    expect(shown()).toBe("default");
    expect(pressed()).toEqual([tile("Default")]);
  });

  it("draws each tile in its own theme, which the root's never reaches", () => {
    const { tiles } = setup("focus");
    const previews = tiles().map((button) => button.querySelector<HTMLElement>(".theme-tile-preview"));
    expect(previews.map((preview) => preview?.dataset.colorTheme)).toEqual([
      "default",
      "focus",
      "paper",
      "cyber",
      "pastel",
      "bubblegum",
    ]);
  });

  it("opens the Theme page from its row", () => {
    const { row, openSettingsSubpage } = setup("default");
    row.click();
    expect(openSettingsSubpage).toHaveBeenCalledWith("color-theme");
  });
});

describe("parseColorTheme", () => {
  it("reads an absent or unknown value as Default", () => {
    expect(parseColorTheme(null)).toBe("default");
    expect(parseColorTheme("midnight")).toBe("default");
    expect(parseColorTheme("focus")).toBe("focus");
    expect(parseColorTheme("paper")).toBe("paper");
    expect(parseColorTheme("cyber")).toBe("cyber");
    expect(parseColorTheme("pastel")).toBe("pastel");
    expect(parseColorTheme("bubblegum")).toBe("bubblegum");
  });
});

describe("index.html's first-paint script", () => {
  // Node's URL: under jsdom the global one is jsdom's, which Node's fs
  // refuses.
  const html = readFileSync(new NodeURL("../../../web/index.html", import.meta.url), "utf8");
  const firstPaint = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";

  it.each([null, "default", "focus", "paper", "cyber", "pastel", "bubblegum"])(
    "paints the stored theme %j as Settings sets it",
    (stored) => {
      if (stored !== null) localStorage.setItem("pragma:color-theme", stored);
      vi.stubGlobal("matchMedia", () => ({ matches: false }));
      new Function(firstPaint)();
      const painted = document.documentElement.getAttribute("data-color-theme");
      document.documentElement.removeAttribute("data-color-theme");

      start(parseColorTheme(stored));
      expect(shown()).toBe(painted);
    },
  );
});
