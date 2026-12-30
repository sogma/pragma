// @vitest-environment jsdom
import * as THREE from "three";
import { type GLTF, GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_LIGHT } from "../../../src/protocol/canvasObject.ts";
import { createObjectStage, type SolidLook } from "../../../web/lib/objectStage.ts";
import { createSolid } from "../../../web/lib/solidBody.ts";
import { EXTRUSION } from "../../support/extrusion.ts";
import { glb } from "../../support/glb.ts";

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
    render(scene: THREE.Scene, camera: THREE.Camera) {
      const light = scene.getObjectByProperty("isDirectionalLight", true) as THREE.DirectionalLight;
      if (!light.layers.test(camera.layers)) return;
      const { shadow } = light;
      if (shadow.autoUpdate || shadow.needsUpdate) built.push(shadow);
      shadow.needsUpdate = false;
    }
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  built.length = 0;
});

function setup() {
  vi.spyOn(THREE.PMREMGenerator.prototype, "fromScene").mockReturnValue(new THREE.WebGLCubeRenderTarget(1));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
    getImageData: () => ({ data: [] }),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((accept) => accept(new Blob()));
  const flat = { width: 80, height: 80 };
  const shape = (x: number) => ({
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
  return { flat, shape };
}

it("shows a shared model's base colors and alpha, then restores its own materials for a lit layer", async () => {
  setup();
  vi.stubGlobal("ImageBitmap", class {});
  const map = new THREE.Texture(document.createElement("canvas"));
  const normalMap = new THREE.Texture(document.createElement("canvas"));
  const masked = new THREE.MeshPhysicalMaterial({
    color: "#406080",
    map,
    normalMap,
    side: THREE.DoubleSide,
    vertexColors: true,
    alphaTest: 0.3,
    metalness: 1,
  });
  const glass = new THREE.MeshStandardMaterial({
    color: "#996644",
    transparent: true,
    opacity: 0.4,
    depthWrite: false,
  });
  const original = [masked, glass];
  const box = new THREE.Mesh(new THREE.BoxGeometry(), original);
  const shared = new THREE.Mesh(new THREE.BoxGeometry(), masked);
  const scene = new THREE.Group().add(box, shared);
  vi.spyOn(GLTFLoader.prototype, "parseAsync").mockResolvedValue({ scene } as GLTF);
  const stage = createObjectStage({ tileSide: 32 });
  const model = await stage.load(glb().buffer, "boxes.glb");
  const look = { view: EXTRUSION.view, groundShadow: EXTRUSION.groundShadow, light: DEFAULT_LIGHT };
  const unlit = { ...look, unlit: true };
  stage.draw(document.createElement("canvas"), model, unlit, 64);
  expect(built).toHaveLength(1);
  const [first, second] = box.material;
  expect(first).toBe(shared.material);
  expect(first).toBeInstanceOf(THREE.MeshBasicMaterial);
  expect(first).toMatchObject({
    color: masked.color,
    side: THREE.DoubleSide,
    vertexColors: true,
    alphaTest: 0.3,
    toneMapped: false,
  });
  expect(first.map).toBe(map);
  expect(second).toBeInstanceOf(THREE.MeshBasicMaterial);
  expect(second).toMatchObject({ color: glass.color, transparent: true, opacity: 0.4, depthWrite: false });

  const region = { box: { width: 64, height: 64 }, x: 0, y: 0, width: 32, height: 32, across: 64, down: 64 };
  stage.detail({ model, look }, region);
  expect(built).toHaveLength(2);
  expect(box.material).toBe(original);
  expect(shared.material).toBe(masked);
  expect(masked.normalMap).toBe(normalMap);
  await stage.picture(model, unlit, 64);
  expect(box.material[0]).toBe(first);
  expect(box.material[1]).toBe(second);
  expect(built).toHaveLength(2);

  const disposed = [map, normalMap, masked, glass, first, second].map((each) => vi.spyOn(each, "dispose"));
  model.dispose();
  for (const dispose of disposed) expect(dispose).toHaveBeenCalledOnce();
  stage.dispose();
});

it("adjusts the sampled roughness per layer without changing the shared model or recompiling", async () => {
  setup();
  vi.stubGlobal("ImageBitmap", class {});
  const roughnessMap = new THREE.Texture(document.createElement("canvas"));
  const coat = new THREE.MeshPhysicalMaterial({ roughness: 0.8, roughnessMap, clearcoat: 0.4 });
  const metal = new THREE.MeshStandardMaterial({ roughness: 0.2, metalness: 1 });
  const box = new THREE.Mesh(new THREE.BoxGeometry(), [coat, metal]);
  const scene = new THREE.Group().add(box);
  vi.spyOn(GLTFLoader.prototype, "parseAsync").mockResolvedValue({ scene } as GLTF);
  const stage = createObjectStage();
  const model = await stage.load(glb().buffer, "paint.glb");
  const target = document.createElement("canvas");
  const look = { view: EXTRUSION.view, light: DEFAULT_LIGHT };
  stage.draw(target, model, look, 64);

  const versions = box.material.map((each) => each.version);
  const [finish, other] = box.material.map((material) => {
    const shader = {
      uniforms: {},
      fragmentShader: THREE.ShaderLib.physical.fragmentShader,
    } as THREE.WebGLProgramParametersWithUniforms;
    material.onBeforeCompile(shader, new THREE.WebGLRenderer());
    expect(shader.fragmentShader).toMatch(/#include <roughnessmap_fragment>\s+roughnessFactor = .*modelFinish/);
    return shader.uniforms.modelFinish.value as THREE.Vector2;
  });
  expect(other).toBe(finish);
  expect(finish.toArray()).toEqual([1, 0]);
  stage.draw(target, model, { ...look, shine: 75 }, 64);
  expect(finish.toArray()).toEqual([0.25, 0]);
  const region = { box: { width: 64, height: 64 }, x: 0, y: 0, width: 32, height: 32, across: 64, down: 64 };
  stage.detail({ model, look: { ...look, shine: -25 } }, region);
  expect(finish.toArray()).toEqual([0.75, 0.25]);
  await stage.picture(model, { ...look, shine: -100 }, 64);
  expect(finish.toArray()).toEqual([0, 1]);
  stage.draw(target, model, { ...look, unlit: true, shine: 75 }, 64);
  expect(box.material[0]).toBeInstanceOf(THREE.MeshBasicMaterial);
  stage.draw(target, model, { ...look, shine: 100 }, 64);
  expect(finish.toArray()).toEqual([0, 0]);
  stage.draw(target, model, look, 64);
  expect(finish.toArray()).toEqual([1, 0]);
  expect(box.material.map((each) => each.version)).toEqual(versions);
  expect(coat).toMatchObject({ roughness: 0.8, clearcoat: 0.4 });
  expect(coat.roughnessMap).toBe(roughnessMap);
  expect(metal).toMatchObject({ roughness: 0.2, metalness: 1 });
  model.dispose();
  stage.dispose();
});

it("holds the front still and keeps both faces in view at the widest lens", () => {
  const { flat, shape } = setup();
  const stage = createObjectStage();
  const target = document.createElement("canvas");
  const solid = createSolid(shape(40), 1);
  const front: THREE.Vector3[] = [];
  vi.spyOn(THREE.WebGLRenderer.prototype, "render").mockImplementation((scene, camera) => {
    scene.updateMatrixWorld();
    camera.updateMatrixWorld();
    scene.traverse((mesh) => {
      if (!(mesh instanceof THREE.Mesh) || mesh.geometry !== solid.front) return;
      for (const { x, y } of solid.mesh.hull) {
        const point = new THREE.Vector3(x, y, 0).applyMatrix4(mesh.matrixWorld).project(camera);
        expect(Math.max(...point.toArray().map(Math.abs))).toBeLessThan(1);
        if (mesh.scale.z > 0) front.push(point);
      }
    });
  });
  const draw = (turn: number, depth: number) => {
    const view = { turn, tilt: 20, roll: 17, lens: 8 };
    const look = {
      ...EXTRUSION,
      flat,
      depth,
      view,
      bevel: 0,
      color: "#ffffff",
      light: DEFAULT_LIGHT,
      groundShadow: undefined,
    };
    const box = stage.drawSolid(target, solid, look, 1);
    expect(front).toHaveLength(4);
    return front.splice(0).flatMap(({ x, y }) => [(x * box.width) / 2, (y * box.height) / 2]);
  };
  for (const turn of [-32, 90, 110, 180]) {
    const shallow = draw(turn, 1);
    expect(draw(turn, 400)).toEqual(shallow.map((at) => expect.closeTo(at, 6)));
  }
  solid.dispose();
  stage.dispose();
});

it("shares each shadow across the probe, tiles and zooms until its shape, pose or light moves", async () => {
  const { flat, shape } = setup();
  const stage = createObjectStage({ tileSide: 32 });
  const first = stage.solid(shape(40));
  const next = stage.solid(shape(20));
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
  expect(draw({ unlit: true, depth: 40 })).toEqual(["ground"]);
  expect(draw({ unlit: undefined })).toEqual(["object"]);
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
