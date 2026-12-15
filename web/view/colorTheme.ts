// Settings → Appearance → Theme: the row naming the theme, the page of tiles
// it opens, and the root's `data-color-theme`, which web/styles/themes.css's
// overlays key off. One place, as theme.ts is for the color scheme: the
// stored pick and the attribute have to move together.
//
// Each tile carries the attribute too, and tokens.css makes any element that
// does a token scope of its own, so a tile draws its theme whatever theme the
// window wears.
import { el, must } from "../lib/dom.ts";
import { COLOR_THEMES, type ColorTheme, type Setting } from "../services/settings.ts";

const NAMES: Record<ColorTheme, string> = {
  default: "Default",
  focus: "Focus",
  paper: "Paper",
  cyber: "Cyber",
  pastel: "Pastel",
  bubblegum: "Bubblegum",
};

export interface ColorThemeControlDeps {
  openSettingsSubpage: (id: string) => void;
}

/** Applies the stored theme now and keeps the row, the tiles and the root's
 * attribute in step with it from then on. */
export function wireColorThemeControl(
  root: HTMLElement,
  colorTheme: Setting<ColorTheme>,
  deps: ColorThemeControlDeps,
): void {
  const row = must<HTMLButtonElement>("#setting-color-theme", root);
  const value = must<HTMLElement>("#setting-color-theme-value", root);
  const tiles = COLOR_THEMES.map((name) => {
    const tile = buildTile(name);
    tile.addEventListener("click", () => colorTheme.set(name));
    return tile;
  });
  const group = must<HTMLElement>("#color-theme-tiles", root);
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Theme");
  group.append(...tiles);
  row.addEventListener("click", () => deps.openSettingsSubpage("color-theme"));

  colorTheme.subscribe((picked) => {
    document.documentElement.setAttribute("data-color-theme", picked);
    value.textContent = NAMES[picked];
    tiles.forEach((tile, index) => {
      tile.setAttribute("aria-pressed", String(COLOR_THEMES[index] === picked));
    });
  });
}

function bar(width: number | undefined, modifier?: string): HTMLElement {
  const element = el("span", modifier ? `theme-tile-bar ${modifier}` : "theme-tile-bar");
  if (width !== undefined) element.style.width = `${width}%`;
  return element;
}

function line(...parts: HTMLElement[]): HTMLElement {
  const element = el("span", "theme-tile-line");
  element.append(...parts);
  return element;
}

// A sidebar with the open file's row, and a page with a heading, selected
// words and a link: each of the colours a theme sets that tells it apart.
function buildTile(name: ColorTheme): HTMLButtonElement {
  const side = el("span", "theme-tile-side");
  side.append(bar(70), bar(undefined, "is-current"), bar(55), bar(80), bar(45));
  const selection = el("span", "theme-tile-selection");
  selection.style.width = "40%";
  selection.append(bar(55), bar(30));
  const main = el("span", "theme-tile-main");
  main.append(
    bar(undefined, "is-heading"),
    bar(92),
    line(bar(22), selection, bar(18)),
    bar(84),
    line(bar(30), bar(26, "is-link")),
  );
  const preview = el("span", "theme-tile-preview");
  preview.dataset.colorTheme = name;
  preview.setAttribute("aria-hidden", "true");
  preview.append(side, main);

  const check = el("span", "theme-tile-check");
  check.setAttribute("aria-hidden", "true");
  const label = el("span", "theme-tile-name", NAMES[name]);
  label.append(check);

  const tile = el("button", "theme-tile");
  tile.type = "button";
  tile.append(preview, label);
  return tile;
}
