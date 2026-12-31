// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, URL as NodeURL } from "node:url";
import { describe, expect, it } from "vitest";
import { COLOR_THEMES } from "../../web/services/settings.ts";

// The logo's own colours fall short of 3:1 on light surfaces. Each theme
// must keep the palette legible in both schemes.
const stylesDir = fileURLToPath(new NodeURL("../../web/styles", import.meta.url));
// Led by a newline, so a block that opens the file is found like any other.
const css = `\n${readFileSync(path.join(stylesDir, "tokens.css"), "utf8")}`;
const controlsCss = `\n${readFileSync(path.join(stylesDir, "control-tokens.css"), "utf8")}`;
const sliderCss = readFileSync(path.join(stylesDir, "slider-row.css"), "utf8");
const entry = readFileSync(path.join(stylesDir, "../style.css"), "utf8");
const themesCss = [...entry.matchAll(/@import "\.\/styles\/(theme[\w-]*\.css)" layer\(base\);/g)]
  .map(([, file]) => `\n${readFileSync(path.join(stylesDir, file), "utf8")}`)
  .join("");
const SURFACES = ["--bg-primary", "--bg-secondary", "--bg-hover", "--bg-panel", "--bg-menu"];
const PALETTE = ["green", "cyan", "blue", "yellow", "orange", "red", "crimson"];
const THEMES = [...new Set([...themesCss.matchAll(/data-color-theme="([\w-]+)"/g)].map(([, name]) => name))];

function tokenBlock(opening: string, source = css): Map<string, string> {
  const start = source.indexOf(`\n${opening},\n`);
  if (start === -1) throw new Error(`no token block opens with ${opening}`);
  const body = source.slice(start, source.indexOf("\n}", start));
  return new Map([...body.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)].map(([, name, value]) => [name, value.trim()]));
}

const DARK = 'html[data-theme="dark"]';
const light = new Map([...tokenBlock(":root"), ...tokenBlock(":root", controlsCss)]);
const dark = new Map([...light, ...tokenBlock(DARK), ...tokenBlock(DARK, controlsCss)]);
// A theme may leave out either part.
function part(scheme: string, theme: string): Map<string, string> {
  const opening = `html[data-theme="${scheme}"][data-color-theme="${theme}"]`;
  return themesCss.includes(`\n${opening},\n`) ? tokenBlock(opening, themesCss) : new Map();
}
const themes: Record<string, Map<string, string>> = {
  light,
  dark,
  ...Object.fromEntries(
    THEMES.flatMap((theme) => [
      [`${theme} light`, new Map([...light, ...part("light", theme)])],
      [`${theme} dark`, new Map([...dark, ...part("dark", theme)])],
    ]),
  ),
};

function hexOf(tokens: Map<string, string>, name: string): string {
  const value = tokens.get(name);
  const alias = value?.match(/^var\((--[\w-]+)\)$/)?.[1];
  if (alias) return hexOf(tokens, alias);
  if (!value?.match(/^#[0-9a-f]{3}([0-9a-f]{3})?$/i)) throw new Error(`${name} is not a hex colour: ${value}`);
  return value.length === 4 ? `#${[...value.slice(1)].map((digit) => digit + digit).join("")}` : value;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((index) => {
    const channel = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}

const sorted = (names: Iterable<string>) => [...new Set(names)].sort();

describe("the pragma palette", () => {
  it("loads a base layer overlay for every non-default theme in Settings", () => {
    expect(sorted(THEMES)).toEqual(sorted(COLOR_THEMES.filter((name) => name !== "default")));
  });

  for (const [theme, tokens] of Object.entries(themes)) {
    it(`clears 3:1 against every surface in the ${theme} theme`, () => {
      const short = PALETTE.flatMap((hue) =>
        SURFACES.map((surface) => ({
          hue,
          surface,
          ratio: contrast(hexOf(tokens, `--pragma-${hue}`), hexOf(tokens, surface)),
        }))
          .filter(({ ratio }) => ratio < 3)
          .map(({ hue, surface, ratio }) => `${hue} on ${surface}: ${ratio.toFixed(2)}`),
      );

      expect(short).toEqual([]);
    });
  }

  // Text, unlike the palette: the name of a pending file wears its color.
  it("clears 4.5:1 with each pending color on the sidebar, in every theme", () => {
    const short = Object.entries(themes).flatMap(([theme, tokens]) =>
      ["create", "edit", "delete"]
        .map((kind) => ({
          kind,
          ratio: contrast(hexOf(tokens, `--pending-${kind}`), hexOf(tokens, "--bg-panel")),
        }))
        .filter(({ ratio }) => ratio < 4.5)
        .map(({ kind, ratio }) => `${kind} in ${theme}: ${ratio.toFixed(2)}`),
    );
    expect(short).toEqual([]);
  });

  // The thread header's bar: its text, and its marks for a turn under way and
  // an unread reply.
  it("reads on the inverted fill in every theme, text at 4.5:1 and the accent at 3:1", () => {
    const short = Object.entries(themes).flatMap(([theme, tokens]) =>
      [
        { name: "--bg-primary", least: 4.5 },
        { name: "--tooltip-accent", least: 3 },
      ]
        .map((ink) => ({ ...ink, ratio: contrast(hexOf(tokens, ink.name), hexOf(tokens, "--tooltip-bg")) }))
        .filter(({ ratio, least }) => ratio < least)
        .map(({ name, ratio }) => `${name} in ${theme}: ${ratio.toFixed(2)}`),
    );
    expect(short).toEqual([]);
  });

  // On is the state a switch must not leave in doubt, in any theme. Off is
  // held to it in the dark ones, where the knob is a grey.
  it("clears 3:1 with a switch's knob on its track", () => {
    const short = Object.entries(themes).flatMap(([theme, tokens]) =>
      [
        { knob: "--toggle-knob-on", track: "--toggle-track-on" },
        ...(theme.endsWith("dark") ? [{ knob: "--toggle-knob", track: "--toggle-track" }] : []),
      ]
        .map(({ knob, track }) => ({ knob, ratio: contrast(hexOf(tokens, knob), hexOf(tokens, track)) }))
        .filter(({ ratio }) => ratio < 3)
        .map(({ knob, ratio }) => `${knob} in ${theme}: ${ratio.toFixed(2)}`),
    );
    expect(short).toEqual([]);
  });

  // A track's color can be any hue, so its marker is held to a luminance.
  it("leaves a slider marker in its track's color 3:1 on a field, in every theme", () => {
    const bound = (name: string) => Number(sliderCss.match(new RegExp(`--marker-${name}: ([\\d.]+);`))?.[1]);
    const short = Object.entries(themes).flatMap(([theme, tokens]) =>
      ["--bg-primary", "--bg-field-focus"]
        .map((field) => {
          const ground = luminance(hexOf(tokens, field)) + 0.05;
          const ratio = theme.endsWith("dark") ? (bound("least") + 0.05) / ground : ground / (bound("most") + 0.05);
          return { field, ratio };
        })
        .filter(({ ratio }) => !(ratio >= 3))
        .map(({ field, ratio }) => `${field} in ${theme}: ${ratio.toFixed(2)}`),
    );
    expect(short).toEqual([]);
  });

  // Without one the marker has no valid color and isn't drawn.
  it("gives every slider track a color for its marker", () => {
    const rules = [...sliderCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector, body }));
    const tracks = sorted([...sliderCss.matchAll(/\[data-track="([\w-]+)"\]/g)].map(([, name]) => name));
    const sets = (track: string, property: string) =>
      rules.some(({ selector, body }) => selector.includes(`"${track}"`) && body.includes(`${property}:`));

    expect(tracks).toContain("hue");
    expect(tracks.filter((track) => !sets(track, "--track-color") || !sets(track, "--slider-track"))).toEqual([]);
  });

  it("has a token for each of its colours, and none besides", () => {
    expect(sorted([...css.matchAll(/--pragma-([\w-]+):/g)].map(([, name]) => name))).toEqual(sorted(PALETTE));
  });

  it("gives each view a palette colour", () => {
    const views = [...css.matchAll(/^\s*--view-([\w-]+): var\(--pragma-([\w-]+)\);/gm)];

    expect(views.map(([, view]) => view).sort()).toEqual([
      "bookmarks",
      "library",
      "search",
      "source-control",
      "space",
      "threads",
      "websites",
    ]);
    expect(views.filter(([, , hue]) => !PALETTE.includes(hue)).map(([line]) => line.trim())).toEqual([]);
  });

  it("is read in web/styles by the names it defines only", () => {
    const views = new Set([...css.matchAll(/--view-([\w-]+):/g)].map(([, name]) => name));
    const stray = readdirSync(stylesDir, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".css"))
      .flatMap((file) =>
        [...readFileSync(path.join(stylesDir, file), "utf8").matchAll(/var\(--(pragma|view)-([\w-]+)\)/g)]
          .filter(([, family, name]) => !(family === "pragma" ? PALETTE.includes(name) : views.has(name)))
          .map(([read]) => `${file}: ${read}`),
      );

    expect(stray).toEqual([]);
  });
});
