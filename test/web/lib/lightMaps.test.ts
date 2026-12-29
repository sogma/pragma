import { readFileSync } from "node:fs";
import * as THREE from "three";
import { afterEach, expect, it, vi } from "vitest";
import { lightManifest } from "../../../scripts/lightManifest.ts";
import { DEFAULT_LIGHT, OBJECT_SETUPS } from "../../../src/protocol/canvasObject.ts";
import { createLightMaps } from "../../../web/lib/lightMaps.ts";

const directory = "web/lib/lighting";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("ships reflections for the room definitions and Three revision in use", () => {
  const stored = JSON.parse(readFileSync(`${directory}/manifest.json`, "utf8"));
  expect(lightManifest(), "Run node scripts/bake-lights.mjs to regenerate the light maps.").toEqual(stored);
});

it("shares each preset's first load and uses its filtered mip levels without computing a room", async () => {
  const fetchMap = vi.fn(
    async (url: URL) => new Response(readFileSync(`${directory}/${url.pathname.split("/").pop()}`)),
  );
  vi.stubGlobal("fetch", fetchMap);
  const generate = vi.spyOn(THREE.PMREMGenerator.prototype, "fromScene");
  const maps = createLightMaps({} as THREE.WebGLRenderer);
  const dispose = [];
  for (const setup of OBJECT_SETUPS) {
    const light = { ...DEFAULT_LIGHT, setup };
    expect(maps.lightReady(light)).toBe(false);
    await Promise.all([maps.prepareLight(light), maps.prepareLight(light)]);
    expect(maps.lightReady(light)).toBe(true);
    const texture = maps.environmentOf(light);
    expect(texture.isPMREMTexture).toBe(true);
    expect(texture.isRenderTargetTexture).toBe(true);
    const mipmaps = [256, 128, 64, 32, 16, 8].map((side) => ({ width: side, height: side }));
    expect(texture.image).toMatchObject(Array.from({ length: 6 }, () => ({ mipmaps })));
    expect(maps.environmentOf({ ...light, fill: 50, keyColor: "#abcdef" })).toBe(texture);
    dispose.push(vi.spyOn(texture, "dispose"));
  }
  expect(fetchMap).toHaveBeenCalledTimes(OBJECT_SETUPS.length);
  expect(generate).not.toHaveBeenCalled();
  maps.dispose();
  for (const release of dispose) expect(release).toHaveBeenCalledOnce();
});

it("computes custom fills and unavailable maps once each and releases the least recently used room", async () => {
  const fetchMap = vi.fn(async () => new Response("broken"));
  vi.stubGlobal("fetch", fetchMap);
  const generate = vi
    .spyOn(THREE.PMREMGenerator.prototype, "fromScene")
    .mockImplementation(() => new THREE.WebGLCubeRenderTarget(1));
  const maps = createLightMaps({} as THREE.WebGLRenderer);
  const light = { ...DEFAULT_LIGHT, fillColor: "#ffffff" };
  await maps.prepareLight(light);
  const custom = maps.environmentOf(light);
  expect(fetchMap).not.toHaveBeenCalled();
  await maps.prepareLight(DEFAULT_LIGHT);
  expect(maps.lightReady(DEFAULT_LIGHT)).toBe(true);
  const local = maps.environmentOf(DEFAULT_LIGHT);
  expect(local).not.toBe(custom);
  await maps.prepareLight(DEFAULT_LIGHT);
  expect(maps.environmentOf(DEFAULT_LIGHT)).toBe(local);
  expect(generate).toHaveBeenCalledTimes(2);
  expect(fetchMap).toHaveBeenCalledOnce();
  const first = vi.spyOn(generate.mock.results[0].value, "dispose");
  for (let i = 0; i < 7; i++) maps.environmentOf({ ...light, fillColor: `#00000${i}` });
  expect(first).toHaveBeenCalledOnce();
  maps.dispose();
});
