// @vitest-environment jsdom
import * as THREE from "three";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_LIGHT } from "../../../src/protocol/canvasObject.ts";
import { createObjectStage, type SolidLook } from "../../../web/lib/objectStage.ts";
import { EXTRUSION } from "../../support/extrusion.ts";

// Count the shadow maps Three would rebuild, independently of how fast
// the browser draws them. The meshes, lights and cameras are real.
const built: THREE.DirectionalLightShadow[] = [];
vi.mock("three", async (original) => ({
  ...(await original<typeof THREE>()),
  WebGLRenderer: class {
    capabilities = { maxTextureSize: 4096, getMaxAnisotropy: () => 1 };
    shadowMap = {};
    setPixelRatio() {}
    setClearColor() {}
    setSize() {}
    setViewport() {}
    clear() {}
    clearDepth() {}
    dispose() {}
    forceContextLoss() {}
    render(scene: THREE.Scene) {
      const { shadow } = scene.getObjectByProperty("isDirectionalLight", true) as THREE.DirectionalLight;
      if (shadow.autoUpdate || shadow.needsUpdate) built.push(shadow);
      shadow.needsUpdate = false;
    }
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  built.length = 0;
});

it("shares each shadow across the probe, tiles and zooms until its shape, pose or light moves", async () => {
  vi.spyOn(THREE.PMREMGenerator.prototype, "fromScene").mockReturnValue(new THREE.WebGLCubeRenderTarget(1));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
    getImageData: () => ({ data: [] }),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((accept) => accept(new Blob()));
  const stage = createObjectStage({ tileSide: 32 });
  const flat = { width: 80, height: 80 };
  const shape = (x: number) =>
    stage.solid({
      ...flat,
      loops: [
        [
          { x: -40, y: -40 },
          { x, y: -40 },
          { x, y: 40 },
          { x: -40, y: 40 },
        ],
      ],
    });
  const first = shape(40);
  const next = shape(20);
  let look: SolidLook = { ...EXTRUSION, flat, light: DEFAULT_LIGHT, color: "#ffffff" };
  const { box } = await stage.pictureSolid(first, look);
  expect(box.width).toBeGreaterThan(32);
  expect(built).toHaveLength(2);
  const [ground, own] = built.splice(0);
  expect(ground).not.toBe(own);

  stage.rest();
  stage.detail({ solid: first, look }, { box, x: 0, y: 0, width: 32, height: 32, across: 64, down: 64 });
  expect(built).toHaveLength(0);
  const target = document.createElement("canvas");
  const draw = (change: Partial<SolidLook>, solid = first) => {
    look = { ...look, ...change };
    stage.drawSolid(target, solid, look, 1);
    return built.splice(0).map((map) => (map === ground ? "ground" : "object"));
  };
  const both = ["ground", "object"];
  expect(draw({ color: "#cc2222", shine: 10 })).toEqual([]);
  expect(draw({ groundShadow: { amount: 80, softness: 40 } })).toEqual([]);
  expect(draw({ groundShadow: { amount: 80, softness: 0 } })).toEqual(["ground"]);
  expect(draw({ depth: 30 })).toEqual(both);
  expect(draw({ edge: "flat" })).toEqual(both);
  expect(draw({ flat: { width: 120, height: 80 } })).toEqual(both);
  expect(draw({ view: { ...look.view, turn: 30 } })).toEqual(both);
  expect(draw({ view: { ...look.view, roll: 10 } })).toEqual(both);
  expect(draw({ view: { ...look.view, tilt: 45 } })).toEqual(both);
  expect(draw({ light: { ...look.light, right: 20 } })).toEqual(both);
  expect(draw({ rotation: 90 })).toEqual(both);
  expect(draw({ groundShadow: undefined }, next)).toEqual(["object"]);
  expect(draw({ groundShadow: { amount: 80, softness: 0 } }, next)).toEqual(["ground"]);

  const disposeGround = vi.spyOn(ground, "dispose");
  const disposeOwn = vi.spyOn(own, "dispose");
  first.dispose();
  next.dispose();
  stage.dispose();
  expect(disposeGround).toHaveBeenCalledOnce();
  expect(disposeOwn).toHaveBeenCalledOnce();
});
