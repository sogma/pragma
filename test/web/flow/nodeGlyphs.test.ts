import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, URL as NodeURL } from "node:url";
import { describe, expect, it } from "vitest";
import { BUILT_IN_NODES } from "../../../src/protocol/flowRegistry.ts";
import { BUTTON_ICONS, ICON_KEYWORDS } from "../../../web/flow/buttonIcons.ts";

// jsdom replaces the global URL, which takes no file: address.
const root = fileURLToPath(new NodeURL("../../..", import.meta.url));
const css = (file: string) => readFileSync(path.join(root, "web/styles", file), "utf8");

// Each node type a rule gives a glyph, to the icon token it names.
const glyphs = new Map<string, string>();
for (const [, selectors, body] of css("flow/node-icons.css").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const token = /--node-glyph:\s*var\((--icon-[\w-]+)\)/.exec(body)?.[1];
  if (!token) continue;
  for (const [, type] of selectors.matchAll(/\[data-node-type="(\w+)"\]/g)) glyphs.set(type, token);
}

describe("a node's glyph", () => {
  it("is set for every built-in node type", () => {
    expect(Object.keys(BUILT_IN_NODES).filter((type) => !glyphs.has(type))).toEqual([]);
  });

  it("names an icon the icon sheet defines", () => {
    const icons = css("icons.css");
    expect([...new Set(glyphs.values())].filter((token) => !icons.includes(`${token}:`))).toEqual([]);
  });
});

describe("the toolkit button icon catalog", () => {
  it("offers each icon once and names only masks in the icon sheet", () => {
    const names = Object.values(BUTTON_ICONS).flat();
    const icons = css("icons.css");
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((name) => !icons.includes(`--icon-${name}: url(`))).toEqual([]);
    expect(Object.keys(ICON_KEYWORDS).filter((name) => !names.includes(name))).toEqual([]);
  });
});
