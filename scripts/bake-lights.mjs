import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { chromium } from "@playwright/test";
import { build } from "esbuild";
import { LIGHT_SETUPS } from "../web/lib/lightSetups.ts";
import { lightManifest } from "./lightManifest.ts";

// Delta-code the half-float bits in three planes (G, R-G, B-G). Nearby
// pixels and channels are similar enough for gzip to compress the differences.
function pack(rgba) {
  const pixels = rgba.length / 4;
  const deltas = new Uint16Array(3 * pixels);
  let g = 0;
  let r = 0;
  let b = 0;
  for (let i = 0; i < pixels; i++) {
    if (rgba[4 * i + 3] !== 0x3c00) throw new Error("Only opaque rooms can omit alpha");
    const green = rgba[4 * i + 1];
    const red = rgba[4 * i] - green;
    const blue = rgba[4 * i + 2] - green;
    deltas[i] = green - g;
    deltas[pixels + i] = red - r;
    deltas[2 * pixels + i] = blue - b;
    g = green;
    r = red;
    b = blue;
  }
  return gzipSync(deltas, { level: 9 });
}

function bake(setups) {
  const { WebGLRenderer, PMREMGenerator, makeLightRoom } = globalThis.lighting;
  const renderer = new WebGLRenderer({ alpha: true, antialias: true });
  const gl = renderer.getContext();
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  if (!info || !gl.getParameter(info.UNMASKED_RENDERER_WEBGL).includes("SwiftShader")) {
    throw new Error("Baking requires SwiftShader for consistent output");
  }
  const generator = new PMREMGenerator(renderer);
  const rooms = {};
  for (const setup of setups) {
    const target = makeLightRoom(generator, setup);
    const levels = target.texture.mipmaps;
    if (levels.length !== 6 || target.width !== 256) throw new Error("Unexpected PMREM layout");
    const pixels = levels.reduce((total, { width, height }) => total + width * height, 0);
    const rgba = new Float32Array(6 * pixels * 4);
    let offset = 0;
    // Three's readback selects mip zero. Read each bound mip directly,
    // keeping the native face and row order of a render-target texture.
    for (let face = 0; face < 6; face++) {
      for (const [level, { width, height }] of levels.entries()) {
        renderer.setRenderTarget(target, face, level);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, rgba, offset);
        if (gl.getError() !== gl.NO_ERROR) throw new Error(`Cannot read ${setup} face ${face} mip ${level}`);
        offset += width * height * 4;
      }
    }
    rooms[setup] = new Uint16Array(new Float16Array(rgba).buffer);
    renderer.setRenderTarget(null);
    target.dispose();
  }
  generator.dispose();
  renderer.dispose();
  return rooms;
}

const { outputFiles } = await build({
  stdin: {
    resolveDir: import.meta.dirname,
    contents: `export { WebGLRenderer, PMREMGenerator } from "three";
               export { makeLightRoom } from "../web/lib/lightRoom.ts";`,
  },
  globalName: "lighting",
  bundle: true,
  write: false,
});
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  const page = await browser.newPage();
  await page.addScriptTag({ content: outputFiles[0].text });
  const rooms = await page.evaluate(bake, Object.keys(LIGHT_SETUPS));
  const dir = join(import.meta.dirname, "../web/lib/lighting");
  mkdirSync(dir, { recursive: true });
  for (const [setup, rgba] of Object.entries(rooms)) {
    writeFileSync(join(dir, `${setup}.bin`), pack(rgba));
  }
  writeFileSync(join(dir, "manifest.json"), `${JSON.stringify(lightManifest(), null, 2)}\n`);
} finally {
  await browser.close();
}
