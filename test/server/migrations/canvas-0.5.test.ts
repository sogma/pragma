// TODO(0.7.3): remove with the migration and its fixtures/canvas-0.5 folder.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assert, expect, it } from "vitest";
import {
  findSpaceId,
  globalSpaceStorageDir,
  loadGlobalConfig,
  saveGlobalConfig,
} from "../../../src/config/loadConfig.ts";
import { parseCanvasFileAtVersion } from "../../../src/protocol/canvasFile.ts";
import { historyVersion, historyVersions } from "../../../src/server/history.ts";
import { canvasMigration } from "../../../src/server/migrations/canvas-0.5.ts";
import { createSpaceApiRoutes } from "../../../src/server/routes.ts";
import { isolateConfig, tempSpace } from "../../support/isolation.ts";

const { migrate } = canvasMigration;
const list = (items: string, version = "1.0") =>
  `<html data-format="canvas" data-format-version="${version}"><body><ol data-role="layers" data-width="9" data-height="9">${items}</ol></body></html>`;

function updated(html: string): string {
  const result = migrate(html);
  assert(result.kind === "updated");
  expect(migrate(result.content)).toEqual({ kind: "unchanged" });
  return result.content;
}

const poster = (name: string) =>
  readFileSync(new URL(`./fixtures/canvas-0.5/${name}.canvas.html`, import.meta.url), "utf8");

it("matches the shipped poster byte for byte across the format change", () => {
  expect(canvasMigration.id).toBe("canvas-0.5");
  expect(canvasMigration.matches("art/poster.canvas.html")).toBe(true);
  expect(canvasMigration.matches("art/poster.html")).toBe(false);
  expect(updated(poster("legacy"))).toBe(poster("expected"));
});

it.each([
  ['data-filter="grayscale(100%)"', 'data-type="grayscale" data-settings="100%"'],
  ['data-filter="sepia(20%)"', 'data-type="sepia" data-settings="20%"'],
  ['data-filter="invert(50%)"', 'data-type="invert" data-settings="50%"'],
  ['data-filter="brightness(110%) contrast(125%)"', 'data-type="brightness-contrast" data-settings="110% 125%"'],
  ['data-lut="orthochromatic"', 'data-type="lut" data-look="orthochromatic"'],
  ['data-lut="panchromatic"', 'data-type="lut" data-look="panchromatic"'],
  ['data-lut="luts/a.cube"', 'data-type="lut" data-src="luts/a.cube"'],
  ['data-levels="rgb(12 1.35 243 0 255)"', 'data-type="levels" data-settings="rgb(12 1.35 243 0 255)"'],
  [
    'data-curves="rgb(0 0, 64 48, 192 208, 255 255)"',
    'data-type="curves" data-settings="rgb(0 0, 64 48, 192 208, 255 255)"',
  ],
])("moves an adjustment's %s into its new attributes", (before, after) => {
  const next = updated(list(`<li data-kind="adjustment" ${before}></li>`));
  expect(next).toBe(list(`<li ${after}></li>`, "0.5"));
  expect(parseCanvasFileAtVersion(next, "0.5")?.problems).toEqual([]);
});

it("reads layers inside groups, a LUT that names none and a canvas with no version", () => {
  const old = list(
    '<li data-kind="group"><ol><li data-kind="adjustment" data-lut="" data-name="Look"></li></ol></li>',
  ).replace(' data-format-version="1.0"', "");
  expect(updated(old)).toBe(
    list('<li data-type="group"><ol><li data-type="lut" data-name="Look"></li></ol></li>', "0.5"),
  );
});

it("converts layers added by an older editor to a 0.5 canvas without editing text", () => {
  const mixed = list(
    '<li data-type="grayscale" data-settings="100%"></li><li data-kind="solid" data-color="#112233"></li>' +
      '<li data-kind="text" data-size="20">data-kind</li>',
    "0.5",
  );
  expect(updated(mixed)).toBe(mixed.replaceAll("data-kind=", "data-type="));
});

it("keeps an undrawable layer's values so the rest of the canvas stays editable", () => {
  const next = updated(list('<li data-kind="adjustment" data-name="Edge" data-vignette="lots"></li>'));
  expect(next).toContain('data-type="vignette" data-name="Edge" data-settings="lots"');
  expect(parseCanvasFileAtVersion(next, "0.5")).toMatchObject({ undrawn: ["Edge"], readOnly: undefined });
});

it("marks only the standalone Solid color adjustment as unsupported", () => {
  const tint = '<li data-kind="adjustment" data-name="Tint" data-solid-color="#3366cc"></li>';
  const image = '<li data-src="sky.png" data-adjust="solid-color(#ffffff)"></li>';
  const next = updated(list(tint + image));
  const kept = '<li data-type="solid-color" data-name="Tint" data-settings="#3366cc"></li>';
  expect(next).toBe(list(kept + image, "0.5"));
  expect(parseCanvasFileAtVersion(next, "0.5")).toMatchObject({
    readOnly: undefined,
    undrawn: ["Tint"],
    layers: [
      { kind: "unsupported", markup: kept },
      { src: "sky.png", adjustments: [{ filter: "solid-color", color: "#ffffff" }] },
    ],
  });
});

it.each([
  ["a layer with two types", list('<li data-kind="solid" data-type="text"></li>')],
  [
    "an adjustment with conflicting settings",
    list('<li data-kind="adjustment" data-settings="20%" data-filter="sepia(50%)"></li>'),
  ],
  ["an adjustment that says none", list('<li data-kind="adjustment"></li>')],
  ["an adjustment that says two", list('<li data-kind="adjustment" data-lut="a.cube" data-film="1"></li>')],
  ["a mixed Solid color adjustment", list('<li data-kind="adjustment" data-solid-color="#3366cc" data-lut=""></li>')],
  [
    "an unknown filter after a valid layer",
    list('<li data-kind="solid"></li><li data-kind="adjustment" data-filter="blur(2px)"></li>'),
  ],
  ["a canvas with no list", '<html data-format="canvas" data-format-version="1.0"><body></body></html>'],
])("refuses the whole file for %s", (_, html) => {
  expect(migrate(html)).toEqual({ kind: "unsupported", reason: expect.stringMatching(/\S/) });
});

it("leaves a newer canvas and other documents alone", () => {
  expect(migrate(list('<li data-kind="text">Hi</li>', "0.6"))).toEqual({ kind: "unchanged" });
  expect(migrate('<html data-format="table"><li data-kind="text"></li></html>')).toEqual({ kind: "unchanged" });
});

const open = (root: string) => createSpaceApiRoutes(root, undefined, { ownMachine: true });
const take = async (app: ReturnType<typeof open>) =>
  (await app.request("/api/space/migrations", { method: "POST" })).json();
const name = "poster.canvas.html";

it("updates the poster before the first read and reports its migration once per space", async () => {
  isolateConfig();
  for (const root of [tempSpace(), tempSpace()]) {
    const file = path.join(root, name);
    writeFileSync(file, poster("legacy"));
    const app = open(root);
    const read = await app.request(`/api/file?path=${name}`);
    expect(await read.json()).toMatchObject({ content: poster("expected") });
    const versions = await historyVersions(root, name);
    expect(versions).toHaveLength(1);
    expect(await historyVersion(root, name, versions[0].id)).toMatchObject({ content: poster("legacy") });
    expect(await take(app)).toEqual({
      reports: [{ id: "canvas-0.5", ...canvasMigration.display, converted: [name], left: [], unkept: [] }],
    });
    expect(await take(app)).toEqual({ reports: [] });
    const id = findSpaceId(loadGlobalConfig(), root);
    assert(id);
    const state = JSON.parse(readFileSync(path.join(globalSpaceStorageDir(id), "migrations.json"), "utf8"));
    expect(state.completed).toContain("canvas-0.5");
    writeFileSync(file, poster("legacy"));
    expect(await take(open(root))).toEqual({ reports: [] });
    expect(readFileSync(file, "utf8")).toBe(poster("legacy"));
  }
});

it("skips older and unsupported canvases until migration is enabled and the space reopens", async () => {
  isolateConfig();
  const root = tempSpace();
  writeFileSync(path.join(root, "broken.canvas.html"), list('<li data-kind="adjustment"></li>'));
  writeFileSync(path.join(root, name), poster("legacy"));
  saveGlobalConfig({ ...loadGlobalConfig(), convertOlderFiles: false });
  expect(await take(open(root))).toEqual({ reports: [] });
  expect(readFileSync(path.join(root, name), "utf8")).toBe(poster("legacy"));
  saveGlobalConfig({ ...loadGlobalConfig(), convertOlderFiles: true });
  expect(await take(open(root))).toMatchObject({
    reports: [
      { converted: [name], left: [{ path: "broken.canvas.html", reason: expect.stringMatching(/adjustment/) }] },
    ],
  });
  expect(readFileSync(path.join(root, name), "utf8")).toBe(poster("expected"));
});

it("keeps unreported updates across retries and clears resolved warnings", async () => {
  isolateConfig();
  const root = tempSpace();
  const broken = path.join(root, "broken.canvas.html");
  writeFileSync(broken, list('<li data-kind="adjustment"></li>'));
  writeFileSync(path.join(root, name), poster("legacy"));
  await open(root).request("/api/space/info");
  expect(readFileSync(path.join(root, name), "utf8")).toBe(poster("expected"));
  writeFileSync(broken, poster("expected"));
  await open(root).request("/api/space/info");
  expect(await take(open(root))).toMatchObject({ reports: [{ converted: [name], left: [] }] });
  expect(await take(open(root))).toEqual({ reports: [] });
});
