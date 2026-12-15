// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Emitter } from "../../../web/lib/emitter.ts";
import { type ColorTheme, parseColorTheme, type Setting } from "../../../web/services/settings.ts";
import { wireColorThemeControl } from "../../../web/view/colorTheme.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  document.documentElement.removeAttribute("data-color-theme");
  localStorage.clear();
});

// The Appearance row and the Theme page, as in index.html.
function setup(pick: ColorTheme) {
  document.body.innerHTML = `
    <button id="setting-color-theme" type="button"><span id="setting-color-theme-value"></span></button>
    <div id="color-theme-tiles"></div>`;
  const stored = new Emitter<ColorTheme>(pick);
  const colorTheme: Setting<ColorTheme> = {
    get: () => stored.get(),
    set: (value) => stored.set(value),
    subscribe: (listener) => stored.subscribe(listener),
  };
  const openSettingsSubpage = vi.fn();
  wireColorThemeControl(document.body, colorTheme, { openSettingsSubpage });
  const tiles = () => [...document.querySelectorAll<HTMLButtonElement>(".theme-tile")];
  const tile = (name: string) => {
    const found = tiles().find((button) => button.querySelector(".theme-tile-name")?.textContent === name);
    if (!found) throw new Error(`no tile named ${name}`);
    return found;
  };
  const pressed = () => tiles().filter((button) => button.getAttribute("aria-pressed") === "true");
  const named = () => document.getElementById("setting-color-theme-value")?.textContent;
  const shown = () => document.documentElement.getAttribute("data-color-theme");
  return { colorTheme, openSettingsSubpage, tiles, tile, pressed, named, shown };
}

describe("wireColorThemeControl", () => {
  it("shows the stored theme on the root, the row and its tile", () => {
    const { tile, pressed, named, shown } = setup("focus");
    expect(shown()).toBe("focus");
    expect(named()).toBe("Focus");
    expect(pressed()).toEqual([tile("Focus")]);
  });

  it("puts a picked tile's theme on the root and keeps it", () => {
    const { colorTheme, tile, pressed, named, shown } = setup("default");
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
    const { openSettingsSubpage } = setup("default");
    document.getElementById("setting-color-theme")?.click();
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

      const { shown } = setup(parseColorTheme(stored));
      expect(shown()).toBe(painted);
    },
  );
});
