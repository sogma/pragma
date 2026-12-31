import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { bundled } from "../../src/config/bundled.ts";
import { everyLayer, isImageLayer, parseCanvasFile } from "../../src/protocol/canvasFile.ts";
import { scaffoldSpace } from "../../src/protocol/scaffoldSpace.ts";
import { tempDir } from "../support/isolation.ts";

let target: string;

beforeEach(() => {
  target = tempDir("pragma-scaffold-");
});

describe("scaffoldSpace", () => {
  it("copies the template space's worked examples", async () => {
    await scaffoldSpace(target);

    expect((await readdir(target)).sort()).toEqual([
      ".agents",
      "AGENTS.md",
      "README.md",
      "_presets.json",
      "_tags.json",
      "presets",
      "projects",
    ]);
    expect(await readdir(path.join(target, ".agents/skills"))).toEqual(["find-in-context"]);
    expect((await readdir(path.join(target, "presets/templates"))).sort()).toEqual([
      "Daily Note.md",
      "Project",
      "README.md",
    ]);
    expect(await readdir(path.join(target, "presets/sizes"))).toEqual(["Print.table.html"]);
    expect((await readdir(path.join(target, "projects/getting-started"))).sort()).toEqual([
      "AGENTS.md",
      "README.md",
      "images",
      "poster.canvas.html",
      "retitle-poster.flow.html",
      "rewrite-selection.flow.html",
      "rewrite.class.html",
      "sample-scene.md",
      "story-dials.applet.html",
      "story-expander.flow.html",
      "writing-prompts.table.html",
    ]);
    expect((await readdir(path.join(target, "projects/getting-started/images"))).sort()).toEqual([
      "birds.svg",
      "sky.jpg",
      "sun.png",
    ]);
    expect((await readdir(path.join(target, "projects"))).sort()).toEqual(["getting-started", "translation"]);
    expect((await readdir(path.join(target, "projects/translation"))).sort()).toEqual([
      "AGENTS.md",
      "README.md",
      "_properties.json",
      "brochure.md",
      "glossary.table.html",
      "jobs.class.html",
      "memory.table.html",
      "passages.table.html",
      "queries.table.html",
      "style-guide.md",
      "tools",
    ]);
    expect((await readdir(path.join(target, "projects/translation/tools"))).sort()).toEqual([
      "add-to-glossary.flow.html",
      "add-to-memory.flow.html",
      "choose-translation.flow.html",
      "find-matches.flow.html",
      "format-matches.applet.html",
      "match-memory.flow.html",
      "review.flow.html",
      "translate-passages.flow.html",
      "translate.flow.html",
    ]);
  });

  it("ships the starter poster with matching digests for all three linked images", async () => {
    await scaffoldSpace(target);
    const folder = path.join(target, "projects/getting-started");
    const poster = parseCanvasFile(await readFile(path.join(folder, "poster.canvas.html"), "utf8"));
    const images = everyLayer(poster?.layers ?? []).filter(isImageLayer);
    expect(images).toHaveLength(3);
    for (const image of images) {
      const bytes = await readFile(path.join(folder, image.src));
      expect(image.srcDigest, image.src).toBe(createHash("sha256").update(bytes).digest("hex"));
    }
  });

  it("leaves the worked examples out, and what pointed at them, when asked", async () => {
    await scaffoldSpace(target, { examples: false });

    expect((await readdir(target)).sort()).toEqual([
      ".agents",
      "AGENTS.md",
      "README.md",
      "_presets.json",
      "_tags.json",
      "presets",
      "projects",
    ]);
    expect(await readdir(path.join(target, "projects"))).toEqual([]);
    expect((await readdir(path.join(target, "presets/templates"))).sort()).toEqual([
      "Daily Note.md",
      "Project",
      "README.md",
    ]);
    expect(await readdir(path.join(target, "presets/sizes"))).toEqual(["Print.table.html"]);
    expect(await readFile(path.join(target, "_tags.json"), "utf8")).toBe('{\n  "tags": []\n}\n');
    expect(await readFile(path.join(target, "AGENTS.md"), "utf8")).toBe(
      await readFile(path.join(bundled.space, "AGENTS.md"), "utf8"),
    );

    // Every link the README keeps lands on something the space has.
    const readme = await readFile(path.join(target, "README.md"), "utf8");
    const links = [...readme.matchAll(/\]\(([^)]+)\)/g)].map(([, href]) => href);
    for (const href of links) expect(existsSync(path.join(target, decodeURI(href))), href).toBe(true);
    expect(readme).not.toContain("projects/getting-started");
    expect(readme).toContain("## Where to go from here");
    expect(readme.endsWith("\n")).toBe(true);
  });

  it("copies the README word for word when the examples come along", async () => {
    await scaffoldSpace(target);

    expect(await readFile(path.join(target, "README.md"), "utf8")).toBe(
      await readFile(path.join(bundled.space, "README.md"), "utf8"),
    );
    expect(await readFile(path.join(target, "_tags.json"), "utf8")).toBe(
      await readFile(path.join(bundled.space, "_tags.json"), "utf8"),
    );
  });

  it("refuses a directory that already holds a README", async () => {
    await writeFile(path.join(target, "README.md"), "mine\n");

    await expect(scaffoldSpace(target)).rejects.toThrow("already exists");
  });

  it("refuses one whose README is spelled in another case", async () => {
    await writeFile(path.join(target, "readme.md"), "mine\n");

    await expect(scaffoldSpace(target)).rejects.toThrow("readme.md already exists");
  });
});
