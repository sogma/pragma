// TODO(0.7.3): remove with src/server/canvasConversion.ts.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { findSpaceId, globalSpaceStorageDir, loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import { type CanvasLayer, newCanvasHtml, parseCanvasFile } from "../../src/protocol/canvasFile.ts";
import { convertCanvas } from "../../src/server/canvasConversion.ts";
import { contentFiles } from "../../src/server/contentFiles.ts";
import { historyVersion, historyVersions, writeDocument } from "../../src/server/history.ts";
import { createSpaceApiRoutes } from "../../src/server/routes.ts";
import { isolateConfig, tempSpace } from "../support/isolation.ts";

const PATH = "poster.canvas.html";
const adjustment = (id: string, look: object) =>
  ({ kind: "adjustment", id, name: id, opacity: 1, ...look }) as CanvasLayer;

// The new form of each layer with the start tag an older canvas gave it.
const LAYERS: [CanvasLayer, now: string, old: string][] = [
  [adjustment("gray", { filter: "grayscale", amount: 100 }), 'data-settings="100%"', 'data-filter="grayscale(100%)"'],
  [adjustment("sepia", { filter: "sepia", amount: 20 }), 'data-settings="20%"', 'data-filter="sepia(20%)"'],
  [adjustment("invert", { filter: "invert", amount: 50 }), 'data-settings="50%"', 'data-filter="invert(50%)"'],
  [
    adjustment("light", { filter: "brightness-contrast", brightness: 110, contrast: 125 }),
    'data-settings="110% 125%"',
    'data-filter="brightness(110%) contrast(125%)"',
  ],
  [
    adjustment("look", { filter: "lut", lut: "orthochromatic" }),
    'data-look="orthochromatic"',
    'data-lut="orthochromatic"',
  ],
  [adjustment("file", { filter: "lut", lut: "luts/a.cube" }), 'data-src="luts/a.cube"', 'data-lut="luts/a.cube"'],
  [
    {
      kind: "text",
      id: "title",
      name: "Title",
      opacity: 1,
      text: "data-kind",
      x: 1,
      y: 2,
      size: 20,
      lineHeight: 1.2,
      color: "#ffffff",
      align: "left",
    },
    'data-type="text"',
    'data-kind="text"',
  ],
  [
    { kind: "solid", id: "ground", name: "Ground", opacity: 1, color: "#224466" } as CanvasLayer,
    'data-type="solid"',
    'data-kind="solid"',
  ],
  [{ id: "sun", name: "Sun", opacity: 1, src: "sun.png", x: 0, y: 0 }, "", ""],
];
const NOW = newCanvasHtml({ name: "Poster", width: 40, height: 30, layers: LAYERS.map(([layer]) => layer) }, PATH);
const OLD = older(NOW);

function older(html: string): string {
  let old = html
    .replace('data-format-version="0.5"', 'data-format-version="1.0"')
    .replace('li[data-type="text"]', 'li[data-kind="text"]');
  for (const [layer, now, was] of LAYERS) {
    const at = old.lastIndexOf("<li", old.indexOf(`data-name="${layer.name}"`));
    const end = old.indexOf("style=", at);
    const tag = old.slice(at, end).replace(now, was);
    const kind = layer.kind === "adjustment" ? 'data-kind="adjustment"' : `data-kind="${layer.kind}"`;
    old = old.slice(0, at) + tag.replace(/data-type="[^"]*"/, kind) + old.slice(end);
  }
  return old;
}
const list = (items: string, version = "1.0") =>
  `<html data-format="canvas" data-format-version="${version}"><body><ol data-role="layers" data-width="9" data-height="9">${items}</ol></body></html>`;

describe("converting a canvas", () => {
  it("turns every layer into the current format and leaves every other byte", () => {
    expect(OLD).not.toMatch(/data-type|data-settings|data-look/);
    expect(convertCanvas(OLD)).toBe(NOW);
    expect(convertCanvas(NOW)).toBe(NOW);
  });

  it.each([
    ["levels", "rgb(12 1.35 243 0 255)"],
    ["curves", "rgb(0 0, 64 48, 192 208, 255 255)"],
  ])("moves the values of %s as written", (type, value) => {
    const next = convertCanvas(list(`<li data-kind="adjustment" data-${type}="${value}"></li>`));
    expect(next).toContain(`<li data-type="${type}" data-settings="${value}"></li>`);
    expect(parseCanvasFile(next ?? "")?.problems).toEqual([]);
  });

  it("reads layers inside groups, a LUT that names none and a canvas with no version", () => {
    const old = list(
      '<li data-kind="group"><ol><li data-kind="adjustment" data-lut="" data-name="Look"></li></ol></li>',
    ).replace(' data-format-version="1.0"', "");
    const next = convertCanvas(old);
    expect(next).toContain('<html data-format="canvas" data-format-version="0.5">');
    expect(next).toContain('<li data-type="group"><ol><li data-type="lut" data-name="Look"></li></ol></li>');
  });

  it("converts a layer 0.7.0 added to a canvas in the current format", () => {
    const mixed = list(
      '<li data-type="grayscale" data-settings="100%"></li><li data-kind="solid" data-color="#112233"></li>',
      "0.5",
    );
    expect(convertCanvas(mixed)).toBe(mixed.replace("data-kind", "data-type"));
  });

  it("keeps a layer's values it can't draw, so the rest stays editable", () => {
    const next = convertCanvas(list('<li data-kind="adjustment" data-name="Edge" data-vignette="lots"></li>')) ?? "";
    expect(next).toContain('data-type="vignette" data-name="Edge" data-settings="lots"');
    expect(parseCanvasFile(next)).toMatchObject({ undrawn: ["Edge"], readOnly: undefined });
  });

  it.each([
    ["an adjustment that says none", list('<li data-kind="adjustment"></li>')],
    ["an adjustment that says two", list('<li data-kind="adjustment" data-lut="a.cube" data-film="1"></li>')],
    ["a filter it doesn't know", list('<li data-kind="adjustment" data-filter="blur(2px)"></li>')],
    ["a canvas with no list", '<html data-format="canvas" data-format-version="1.0"><body></body></html>'],
  ])("can't convert %s", (_, html) => expect(convertCanvas(html)).toBeUndefined());

  it("leaves a newer canvas and other documents alone", () => {
    const newer = list('<li data-kind="text">Hi</li>', "0.6");
    expect(convertCanvas(newer)).toBe(newer);
    const table = '<html data-format="table"><li data-kind="text"></li></html>';
    expect(convertCanvas(table)).toBe(table);
  });
});

const NOTHING = { converted: [], unkept: [], left: [], waiting: [] };

describe("a space opened with older canvases", () => {
  let root: string;
  const text = (name: string) => readFileSync(path.join(root, name), "utf8");
  const open = (space = root) => createSpaceApiRoutes(space, undefined, { ownMachine: true });
  const told = async (app: ReturnType<typeof open>) =>
    (await app.request("/api/canvas/conversion", { method: "POST" })).json();

  beforeEach(() => {
    isolateConfig();
    root = tempSpace("pragma-canvas-conversion-");
  });

  it("converts them before it answers, keeps the earlier version and says so once", async () => {
    const broken = list('<li data-kind="adjustment"></li>');
    writeFileSync(path.join(root, PATH), OLD);
    writeFileSync(path.join(root, "broken.canvas.html"), broken);
    writeFileSync(path.join(root, "current.canvas.html"), NOW);

    const app = open();
    const read = await app.request(`/api/file?path=${PATH}`);
    expect(await read.text()).toContain("data-type");
    expect(text(PATH)).toBe(NOW);
    expect(text("broken.canvas.html")).toBe(broken);
    expect(await historyVersions(root, "current.canvas.html")).toEqual([]);
    const kept = await Promise.all((await historyVersions(root, PATH)).map(({ id }) => historyVersion(root, PATH, id)));
    expect(JSON.stringify(kept)).toContain(JSON.stringify(OLD).slice(1, -1));

    expect(await told(app)).toEqual({ ...NOTHING, converted: [PATH], left: ["broken.canvas.html"] });
    expect(await told(app)).toEqual(NOTHING);

    writeFileSync(path.join(root, "broken.canvas.html"), OLD);
    expect(await told(open())).toEqual({ ...NOTHING, converted: ["broken.canvas.html"] });
    expect(text("broken.canvas.html")).toBe(NOW);
  });

  it("retries a space it couldn't list", async () => {
    const listing = vi.spyOn(contentFiles, "list").mockRejectedValueOnce(new Error("unreadable folder"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => listing.mockRestore());
    onTestFinished(() => warn.mockRestore());

    expect(await told(open())).toEqual(NOTHING);
    expect(warn).toHaveBeenCalledOnce();
    writeFileSync(path.join(root, PATH), OLD);
    expect(await told(open())).toEqual({ ...NOTHING, converted: [PATH] });
  });

  it("keeps unreported updates across a retry and drops warnings the retry resolved", async () => {
    writeFileSync(path.join(root, PATH), OLD);
    const broken = path.join(root, "broken.canvas.html");
    writeFileSync(broken, list('<li data-kind="adjustment"></li>'));
    await open().request("/api/space/info");
    expect(text(PATH)).toBe(NOW);

    writeFileSync(broken, NOW);
    await open().request("/api/space/info");
    expect(await told(open())).toEqual({ ...NOTHING, converted: [PATH] });
    expect(await told(open())).toEqual(NOTHING);
  });

  it("keeps the exact earlier version even right after an edit, and only that one", async () => {
    writeFileSync(path.join(root, PATH), "before the edit");
    await writeDocument(root, path.join(root, PATH), OLD, { source: "edit" });
    expect(await told(open())).toMatchObject({ converted: [PATH], unkept: [] });
    const versions = await historyVersions(root, PATH);
    expect(versions).toHaveLength(2);
    expect(await historyVersion(root, PATH, versions[0].id)).toMatchObject({ content: OLD });
  });

  it("names the canvases History kept nothing of", async () => {
    saveGlobalConfig({ ...loadGlobalConfig(), keepHistory: false });
    writeFileSync(path.join(root, PATH), OLD);
    expect(await told(open())).toMatchObject({ converted: [PATH], unkept: [PATH] });
  });

  it("leaves older canvases alone while the user's setting is off, and says which wait", async () => {
    const setting = "/api/older-files-settings";
    const app = open(tempSpace());
    const set = (body: unknown) => app.request(setting, { method: "POST", body: JSON.stringify(body) });
    expect(await (await app.request(setting)).json()).toEqual({ convertOlderFiles: true });
    expect((await set({ convertOlderFiles: "no" })).status).toBe(400);
    expect((await set({ convertOlderFiles: false })).status).toBe(204);
    expect(await (await app.request(setting)).json()).toEqual({ convertOlderFiles: false });

    expect(await told(open())).toEqual(NOTHING);
    writeFileSync(path.join(root, "broken.canvas.html"), list('<li data-kind="adjustment"></li>'));
    writeFileSync(path.join(root, PATH), OLD);
    expect(await told(open())).toEqual({ ...NOTHING, left: ["broken.canvas.html"], waiting: [PATH] });
    expect(text(PATH)).toBe(OLD);

    expect((await set({ convertOlderFiles: true })).status).toBe(204);
    expect(loadGlobalConfig()).not.toHaveProperty("convertOlderFiles");
    expect(await told(open())).toMatchObject({ converted: [PATH], waiting: [] });
    expect(text(PATH)).toBe(NOW);
  });

  it.each([
    { state: "older", html: OLD, converted: [PATH] },
    { state: "current", html: NOW, converted: [] },
  ])("checks each space once when its canvas is $state", async ({ html, converted }) => {
    writeFileSync(path.join(root, PATH), html);
    expect(await told(open())).toEqual({ ...NOTHING, converted });
    expect(text(PATH)).toBe(NOW);
    const id = findSpaceId(loadGlobalConfig(), root) as string;
    const file = path.join(globalSpaceStorageDir(id), "migrations.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ completed: ["canvas-0.5"] });

    const listing = vi.spyOn(contentFiles, "list");
    onTestFinished(() => listing.mockRestore());
    writeFileSync(path.join(root, PATH), OLD);
    expect(await told(open())).toEqual(NOTHING);
    expect(listing).not.toHaveBeenCalled();
    expect(text(PATH)).toBe(OLD);

    const other = tempSpace();
    writeFileSync(path.join(other, PATH), OLD);
    expect(await told(open(other))).toEqual({ ...NOTHING, converted: [PATH] });
  });
});
