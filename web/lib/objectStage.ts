// Draws a canvas's 3D objects, live while one is changed and once more for the
// picture the canvas keeps. It holds the window's one WebGL context for them,
// since a browser drops the oldest of many, and it loads only when an object
// is first changed: a canvas at rest shows pictures and needs none of this.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { GroundShadow, ObjectLight, ObjectSetup, ObjectView } from "../../src/protocol/canvasObject.ts";
import { LIGHT_SETUPS, type LightSetup } from "./lightSetups.ts";
import { checkModel, MAX_TEXTURE_PIXELS, UnreadableModel } from "./modelFile.ts";

/** What one object is drawn from, its model aside. */
export interface ObjectLook {
  view: ObjectView;
  light: ObjectLight;
  groundShadow?: GroundShadow;
  /** The layer's turn on the canvas, which its light doesn't follow. */
  rotation?: number;
}

/** A model that is ready to draw. */
export interface ObjectModel {
  dispose(): void;
}

export interface ObjectStage {
  /** Rejects with a sentence that names the file when it can't be opened. */
  load(bytes: ArrayBuffer, name: string): Promise<ObjectModel>;
  /** Draws into `target`, `side` pixels a side, in this frame. */
  draw(target: HTMLCanvasElement, model: ObjectModel, look: ObjectLook, side: number): void;
  /** A PNG of the object, `side` pixels a side. */
  picture(model: ObjectModel, look: ObjectLook, side: number): Promise<Blob>;
  /** Gives back the memory a drawing took, keeping the models. */
  rest(): void;
  /** Whether the browser took the context away, which ends this stage. */
  lost(): boolean;
  dispose(): void;
}

// The camera's room around the sphere the model fits in, as a share of it.
const SPARE = 1.06;
const DEGREES = Math.PI / 180;
// How far in from the box's edge a ground shadow fades out, as a share of it.
const FADE = 0.07;
// How soft the shadows on the object itself are. They keep to this whatever
// the ground shadow's softness is, so switching that one off changes only it.
const OWN_SOFTNESS = 40;
const KEY_POWER = 3.2;
// How high the key light stands at the least: from beneath the ground it would
// light the object through it.
const LOWEST_KEY = 0.12;
// The ground and the objects are drawn apart, each on a layer of its own. The
// light and its shadows see both.
const GROUND = 0;
const OBJECTS = 1;
// How many upright strips a model's outline is kept in: enough that the ground
// it finds is off by less than the gap left under the object.
const STRIPS = 2048;

function roomOf({ room, boxes }: LightSetup): THREE.Scene {
  const scene = new THREE.Scene();
  const walls = new THREE.MeshBasicMaterial({ color: room, side: THREE.BackSide });
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(14, 14, 14), walls));
  for (const [color, power, at, size] of boxes) {
    const lit = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power) });
    const box = new THREE.Mesh(new THREE.BoxGeometry(...size), lit);
    box.position.set(...at);
    scene.add(box);
  }
  return scene;
}

interface Placed extends ObjectModel {
  /** Holds the model, its middle at the origin and its reach 1. */
  holder: THREE.Group;
  /** The height of its lowest point as it leans `roll` radians. */
  floor(roll: number): number;
}

// The lowest and the highest point in each upright strip of a model seen from
// the front. One of these is its lowest however it leans, so a drag never goes
// through every vertex again to find the ground.
function outlineOf({ min, max }: THREE.Box3) {
  const lowest = Array.from({ length: STRIPS }, () => ({ x: 0, y: Number.POSITIVE_INFINITY }));
  const highest = Array.from({ length: STRIPS }, () => ({ x: 0, y: Number.NEGATIVE_INFINITY }));
  const across = STRIPS / (max.x - min.x || 1);
  return {
    add({ x, y }: { x: number; y: number }): void {
      const strip = Math.max(0, Math.min(STRIPS - 1, Math.floor((x - min.x) * across)));
      if (y < lowest[strip].y) Object.assign(lowest[strip], { x, y });
      if (y > highest[strip].y) Object.assign(highest[strip], { x, y });
    },
    /** The points held, from `middle` and `scale` times as far. */
    points: (middle: THREE.Vector3, scale: number) =>
      [...lowest, ...highest]
        .filter(({ y }) => Number.isFinite(y))
        .map(({ x, y }) => ({ x: (x - middle.x) * scale, y: (y - middle.y) * scale })),
  };
}

// The model turned about its middle, scaled so nothing in it reaches further
// than 1: no turn takes it out of its box.
function place(model: THREE.Object3D): Placed | undefined {
  const box = new THREE.Box3().setFromObject(model, true);
  if (box.isEmpty()) return undefined;
  const middle = box.getCenter(new THREE.Vector3());
  const corner = new THREE.Vector3();
  const outline = outlineOf(box);
  let reach = 0;
  model.traverse((each) => {
    if (!(each instanceof THREE.Mesh)) return;
    each.castShadow = each.receiveShadow = true;
    const instances = each instanceof THREE.InstancedMesh ? each.count : 0;
    const positions = each.geometry.getAttribute("position");
    if (!positions || instances) {
      // A box's corners stand in for vertices that are drawn many times.
      const own = new THREE.Box3().setFromObject(each);
      reach = Math.max(reach, own.getCenter(corner).distanceTo(middle) + own.getSize(corner).length() / 2);
      for (const x of [own.min.x, own.max.x]) for (const y of [own.min.y, own.max.y]) outline.add({ x, y });
      return;
    }
    for (let at = 0; at < positions.count; at++) {
      each.getVertexPosition(at, corner).applyMatrix4(each.matrixWorld);
      outline.add(corner);
      reach = Math.max(reach, corner.distanceToSquared(middle) ** 0.5);
    }
  });
  if (!(reach > 0) || !Number.isFinite(reach)) return undefined;
  model.traverse((each) => each.layers.set(OBJECTS));
  model.position.sub(middle);
  const holder = new THREE.Group();
  holder.scale.setScalar(1 / reach);
  holder.add(model);
  const points = outline.points(middle, 1 / reach);
  return {
    holder,
    floor(roll) {
      const [cos, sin] = [Math.cos(roll), Math.sin(roll)];
      return points.reduce((low, { x, y }) => Math.min(low, y * cos - x * sin), Number.POSITIVE_INFINITY);
    },
    dispose: () => disposeOf(model),
  };
}

function texturesOf(model: THREE.Object3D): Set<THREE.Texture> {
  const textures = new Set<THREE.Texture>();
  model.traverse((each) => {
    if (!(each instanceof THREE.Mesh)) return;
    for (const material of [each.material].flat() as THREE.Material[])
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
  });
  return textures;
}

function disposeOf(model: THREE.Object3D): void {
  for (const texture of texturesOf(model)) {
    texture.dispose();
    if (texture.image instanceof ImageBitmap) texture.image.close();
  }
  model.traverse((each) => {
    if (!(each instanceof THREE.Mesh)) return;
    each.geometry.dispose();
    for (const material of [each.material].flat() as THREE.Material[]) material.dispose();
  });
}

/** A part of an object's box, in pixels from its top left corner. */
type Part = Record<"x" | "y" | "width" | "height", number>;

/** A picture is drawn in tiles `tileSide` wide, so what the graphics card
 * holds doesn't grow with it. */
export function createObjectStage({ tileSide = 2048 } = {}): ObjectStage {
  const canvas = document.createElement("canvas");
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(1);
  // A new canvas is 300 by 150, wide enough to pass for a square that fits.
  renderer.setSize(1, 1, false);
  renderer.setClearColor(0x000000, 0);
  renderer.autoClear = false;
  // The film-like curves wash a model's colors out.
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.VSMShadowMap;
  let lost = false;
  canvas.addEventListener("webglcontextlost", () => {
    lost = true;
  });
  const tile = Math.min(tileSide, renderer.capabilities.maxTextureSize);

  const environments = new THREE.PMREMGenerator(renderer);
  const rooms = new Map<ObjectSetup, THREE.WebGLRenderTarget>();
  const scene = new THREE.Scene();
  const key = new THREE.DirectionalLight();
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.blurSamples = 16;
  key.shadow.normalBias = 0.02;
  Object.assign(key.shadow.camera, { left: -2.2, right: 2.2, top: 2.2, bottom: -2.2, near: 0.1, far: 12 });
  key.layers.enableAll();
  key.shadow.camera.layers.enableAll();
  scene.add(key, key.target);

  // Where the box's lower left corner lies from the drawing's, and the box's
  // side, in pixels: a low light's shadow runs past the box, and fades out at
  // its edge. Fading the whole drawing would take a wide model's corners too.
  const box = { value: new THREE.Vector3() };
  const shade = new THREE.ShadowMaterial();
  shade.onBeforeCompile = (shader) => {
    shader.uniforms.box = box;
    shader.fragmentShader = `uniform vec3 box;\n${shader.fragmentShader.replace(
      "#include <fog_fragment>",
      `vec2 at = (gl_FragCoord.xy + box.xy) / box.z;
      vec2 edge = smoothstep(vec2(0.0), vec2(${FADE}), at) * smoothstep(vec2(0.0), vec2(${FADE}), 1.0 - at);
      gl_FragColor.a *= edge.x * edge.y;`,
    )}`;
  };
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), shade);
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  const camera = new THREE.PerspectiveCamera();

  function environmentOf(name: ObjectSetup): THREE.Texture {
    const held = rooms.get(name);
    if (held) return held.texture;
    const room = roomOf(LIGHT_SETUPS[name]);
    const made = environments.fromScene(room, 0.03);
    disposeOf(room);
    rooms.set(name, made);
    return made.texture;
  }

  const rollOf = ({ roll = 0 }: ObjectView) => roll * DEGREES;

  // The light is set as seen on the canvas, so it holds still while the
  // object, its camera or its layer turns.
  function light({ light, view, rotation = 0 }: ObjectLook): void {
    const setup = LIGHT_SETUPS[light.setup];
    scene.environment = environmentOf(light.setup);
    scene.environmentIntensity = light.fill / 100;
    key.color.set(setup.key);
    key.intensity = (light.key / 100) * KEY_POWER;
    const [right, up] = [light.right * DEGREES, light.up * DEGREES];
    const from = new THREE.Vector3(Math.sin(right) * Math.cos(up), Math.sin(up), Math.cos(right) * Math.cos(up))
      .applyAxisAngle(new THREE.Vector3(0, 0, 1), rotation * DEGREES)
      .applyAxisAngle(new THREE.Vector3(1, 0, 0), -view.tilt * DEGREES);
    from.y = Math.max(from.y, LOWEST_KEY);
    key.position.copy(from.normalize().multiplyScalar(6));
  }

  function look({ view }: ObjectLook, { holder }: Placed): void {
    // It leans first and turns after, so a turn is always about an upright axis.
    holder.rotation.set(0, view.turn * DEGREES, -rollOf(view), "XYZ");
    // The lens is in millimeters on a frame 24 mm high.
    const half = Math.atan(12 / view.lens);
    const distance = SPARE / Math.sin(half);
    const tilt = view.tilt * DEGREES;
    camera.fov = (2 * half) / DEGREES;
    camera.near = distance / 20;
    camera.far = distance + 20;
    camera.position.set(0, Math.sin(tilt) * distance, Math.cos(tilt) * distance);
    // Looking straight down or up, the top of the picture is the object's back.
    camera.up.set(0, Math.cos(tilt), -Math.sin(tilt));
    camera.lookAt(0, 0, 0);
  }

  // The part of the box `width` by `height` whose top left corner is at `x`,
  // `y`, drawn in the drawing's lower left corner. The ground goes first and
  // the object over it: the object stands on it, so none of it is behind.
  function drawPart(model: Placed, { groundShadow, view }: ObjectLook, side: number, part: Part): void {
    const { x, y, width, height } = part;
    camera.setViewOffset(side, side, x, y, width, height);
    box.value.set(x, side - y - height, side);
    renderer.setViewport(0, 0, width, height);
    renderer.clear();
    const pass = (layer: number, softness: number) => {
      key.shadow.radius = 1 + (softness / 100) * 14;
      ground.visible = layer === GROUND;
      camera.layers.set(layer);
      renderer.render(scene, camera);
    };
    if (groundShadow && view.tilt > 0) {
      shade.opacity = groundShadow.amount / 100;
      ground.position.y = model.floor(rollOf(view)) - 0.002;
      pass(GROUND, groundShadow.softness);
      renderer.clearDepth();
    }
    pass(OBJECTS, OWN_SOFTNESS);
  }

  function ready(model: Placed, wanted: ObjectLook, wide: number): void {
    if (lost) throw new Error("The 3D drawing stopped.");
    // Grown in steps, as each new size is new memory on the graphics card.
    const size = Math.max(wide, Math.min(tile, Math.ceil(wide / 256) * 256));
    if (canvas.width < size) renderer.setSize(size, size, false);
    light(wanted);
    look(wanted, model);
    scene.add(model.holder);
  }

  return {
    async load(bytes, name) {
      const { textures } = checkModel(bytes, name);
      const manager = new THREE.LoadingManager();
      // The file names nothing outside itself by now. This holds should the
      // check miss one: a texture in the file's own bytes is a `blob:` address
      // the loader makes, and anything else loads as empty.
      manager.setURLModifier((url) => (/^(?:data|blob):/i.test(url) ? url : "data:,"));
      const unread = () => new UnreadableModel(`“${name}” can't be read as a 3D model.`);
      const loaded = await new GLTFLoader(manager).parseAsync(bytes, "").catch(() => {
        throw unread();
      });
      // The loader draws a model whose texture failed in plain white, and says
      // so nowhere, so each one the file names is asked for.
      const read = await Promise.all(
        Array.from({ length: textures }, (_, at) =>
          (loaded.parser.getDependency("texture", at) as Promise<THREE.Texture | null>).catch(() => null),
        ),
      );
      const refuse = (why: string): never => {
        disposeOf(loaded.scene);
        for (const each of read) each?.dispose();
        throw new UnreadableModel(`“${name}” ${why}`);
      };
      if (read.some((texture) => !texture)) refuse("has a texture that can't be read.");
      const images = new Set(
        [...texturesOf(loaded.scene)].map(({ image }) => image as { width: number; height: number }),
      );
      const pixels = [...images].reduce((sum, { width, height }) => sum + width * height, 0);
      if (pixels > MAX_TEXTURE_PIXELS)
        refuse(
          `has ${Math.round(pixels / 1e6)} megapixels of textures. Pragma opens up to ${MAX_TEXTURE_PIXELS / 1e6}.`,
        );
      // The file's own lights would add to the canvas's. One may hold meshes,
      // so it is put out rather than taken away.
      loaded.scene.traverse((each) => {
        if (each instanceof THREE.Light) each.intensity = 0;
      });
      loaded.scene.updateMatrixWorld(true);
      const model = place(loaded.scene);
      if (!model) return refuse("holds no 3D shape to draw.");
      return model;
    },
    draw(target, model, wanted, side) {
      const placed = model as Placed;
      ready(placed, wanted, side);
      drawPart(placed, wanted, side, { x: 0, y: 0, width: side, height: side });
      if (target.width !== side) target.width = target.height = side;
      const context = target.getContext("2d");
      if (context) {
        context.globalCompositeOperation = "copy";
        context.drawImage(canvas, 0, canvas.height - side, side, side, 0, 0, side, side);
      }
      placed.holder.removeFromParent();
    },
    async picture(model, wanted, side) {
      const placed = model as Placed;
      const whole = document.createElement("canvas");
      whole.width = whole.height = side;
      const context = whole.getContext("2d");
      if (!context) throw new Error("The picture is too large to draw.");
      ready(placed, wanted, Math.min(side, tile));
      for (let y = 0; y < side; y += tile) {
        for (let x = 0; x < side; x += tile) {
          const [width, height] = [Math.min(tile, side - x), Math.min(tile, side - y)];
          drawPart(placed, wanted, side, { x, y, width, height });
          context.drawImage(canvas, 0, canvas.height - height, width, height, x, y, width, height);
        }
      }
      placed.holder.removeFromParent();
      if (lost) throw new Error("The 3D drawing stopped.");
      const made = await new Promise<Blob | null>((resolve) => whole.toBlob(resolve, "image/png"));
      whole.width = whole.height = 0;
      if (!made) throw new Error("The picture couldn't be made.");
      return made;
    },
    rest: () => renderer.setSize(1, 1, false),
    lost: () => lost,
    dispose() {
      for (const room of rooms.values()) room.dispose();
      environments.dispose();
      shade.dispose();
      ground.geometry.dispose();
      key.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
